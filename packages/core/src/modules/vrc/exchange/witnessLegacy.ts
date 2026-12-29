/**
 * The legacy witness protocol, as the relationship exchange speaks it in basic messages of JSON: a witness announcing
 * itself, its session challenge (answered with the VRC wrapped in a VP), its errors, and the messages this phone
 * sends that come back as events. Also the VRC kept for a witnessed exchange until the challenge arrives. v4 pairs
 * are witnessed as trust tasks instead (trust-tasks/witnessCeremony.ts).
 *
 * Moved here from vrc-manager.ts (setupVrcConnectionHandler's basic-message handler and its helpers) unchanged.
 *
 * @module vrc/exchange/witnessLegacy
 */
import { Agent } from '@credo-ts/core'
import type { DidCommBasicMessageRecord } from '@credo-ts/didcomm'

import { exchangeStateFor, registeredForExchange } from './agentState'
import type { WitnessNotificationCallback } from './agentState'
import { getExchangeHost } from './host'
import { issueVrcCredential } from './legacyOffer'
import { buildVrcCredential, currentWitnessState } from './relationship'
import type { WitnessSession } from '../context/WitnessConnectionProvider'
import { createEvidenceBuilder } from '../services/EvidenceBuilder'
import { requestBiometricWithHardwareSigning } from '../vrc-biometric'
import { createVrcLogger } from '../vrc-logging'
import { WitnessedVRCManager } from '../witnessed-vrc-manager'
import { witnessStatusStore, vrcFlowStore, type VrcFlowErrorType } from '../witnessStatusStore'

/** The witness notification callback `agent` reads (its own, else the process default), read at the moment of use. */
function witnessNotificationFor(agent: Agent): WitnessNotificationCallback | undefined {
  return registeredForExchange('witnessNotification', agent)
}

/**
 * Singleton instance of WitnessedVRCManager
 */
export const witnessedVRCManager = new WitnessedVRCManager()

// VRCs waiting on the witness's session challenge (pendingWitnessedVrcs), and VRC issuance deferred until the
// WitnessCredential is received (pendingVrcIssuanceAfterWitness, whose `credential` is the already-prepared VRC with
// evidence, so the person is not asked to confirm twice): both by connection id, in exchangeStateFor(agent).

/**
 * Store VRC credential for witnessed exchange
 * This credential will be wrapped in a VP and submitted after session-challenge is received
 *
 * HARDWARE ATTESTATION: When enabled, this function will:
 * 1. Request biometric confirmation with hardware-backed signing
 * 2. Build W3C evidence block with certificate chain
 * 3. Include evidence in the VRC so the witness can see it
 *
 * The witness will check for the presence of evidence and include a
 * `hardwareAttestationIncluded` flag in the issued VWC.
 *
 * @returns The prepared credential (with evidence if applicable) for reuse after witness completion
 */
export async function storeVrcForWitnessedExchange(
  agent: Agent,
  connectionId: string,
  myRelationshipDid: string,
  counterpartyRelationshipDid: string,
  counterpartyName?: string
): Promise<{ credential: any; biometricSkipped: boolean }> {
  const logger = createVrcLogger(agent, { module: 'witness', component: 'storeVrcForWitnessedExchange' })
  const { pendingWitnessedVrcs } = exchangeStateFor(agent)
  let biometricSkipped = false

  // The hardware-attestation preference, read through the exchange host
  const { hardwareSigning: useHardwareAttestation } = await getExchangeHost(agent).preferences()

  logger.debug(`Hardware attestation preference for witnessed exchange: ${useHardwareAttestation}`)

  // Build the VRC credential
  const { credential } = await buildVrcCredential(agent, myRelationshipDid, counterpartyRelationshipDid)

  // Serialize credential content for signing (if hardware attestation is enabled)
  const vrcContentForSigning = JSON.stringify(credential)

  // Conditionally perform biometric/attestation flow (same as direct issuance)
  if (useHardwareAttestation) {
    logger.info(`[Witnessed Exchange] Requesting biometric confirmation with hardware signing...`)

    const biometricResult = await requestBiometricWithHardwareSigning(
      agent,
      counterpartyName || 'Contact',
      connectionId,
      vrcContentForSigning
    )

    logger.info(`Biometric result: ${biometricResult.reason}`)

    if (!biometricResult.success && biometricResult.reason !== 'not_available') {
      biometricSkipped = true
      logger.warn(`⚠️ Witnessed biometric ${biometricResult.reason} — proceeding without hardware attestation`)
      vrcFlowStore.setStatus(connectionId, 'biometric-fallback', false)
      await new Promise<void>((resolve) => setTimeout(resolve, 2000))
      vrcFlowStore.setStatus(connectionId, 'preparing-offer', false)
    }

    if (biometricResult.reason === 'confirmed' && biometricResult.hardwareSignature) {
      logger.info(`✅ Building W3C evidence block for witnessed exchange...`)

      const evidenceBuilder = createEvidenceBuilder(agent)
      const evidenceResult = await evidenceBuilder.buildEvidenceFromSignature(
        {
          success: true,
          signature: biometricResult.hardwareSignature,
          reason: 'signed',
        },
        biometricResult.hardwareSignature.clientDataHash
      )

      if (evidenceResult.success && evidenceResult.evidence) {
        logger.info(`✅ Evidence block built successfully for witnessed exchange`)
        logger.info(`Has attestation: ${evidenceResult.hasAttestation}`)

        credential.evidence = [evidenceResult.evidence]
        logger.info(`Added evidence block to witnessed VRC`)
      } else {
        logger.warn(`⚠️ Could not build evidence block: ${evidenceResult.error || 'unknown error'}`)
      }
    } else if (biometricResult.reason === 'not_available') {
      logger.info(`ℹ️ Biometrics not available - witnessed VRC will not have hardware attestation evidence`)
    }
  } else {
    logger.info(`Hardware attestation disabled - witnessed VRC will not have evidence block`)
  }

  // Resolve the relationship DID to get verification method ID
  const resolved = await agent.dids.resolve(myRelationshipDid)
  if (!resolved.didDocument) {
    throw new Error(`Failed to resolve DID: ${myRelationshipDid}`)
  }

  const verificationMethod = resolved.didDocument.verificationMethod?.[0]
  if (!verificationMethod) {
    throw new Error(`No verification method found in DID document for ${myRelationshipDid}`)
  }

  const myVerificationMethodId = verificationMethod.id

  // Store for later submission (now with evidence if available)
  pendingWitnessedVrcs.set(connectionId, {
    connectionId,
    myRelationshipDid,
    myVerificationMethodId,
    counterpartyRelationshipDid,
    credential,
    storedAt: new Date(),
  })

  logger.info(`Stored VRC for witnessed exchange | Connection: ${connectionId}`)
  logger.info(`Evidence included: ${!!credential.evidence}`)
  logger.debug(`Verification Method ID: ${myVerificationMethodId}`)

  return { credential, biometricSkipped }
}

/**
 * Process session-challenge from witness
 * Creates VP, signs with challenge, and submits to witness
 */
async function handleSessionChallenge(
  agent: Agent,
  session: WitnessSession,
  witnessConnectionId: string
): Promise<void> {
  const logger = createVrcLogger(agent, { module: 'witness', component: 'handleSessionChallenge' })
  const { connectionCredentialOffers, pendingWitnessedVrcs, pendingVrcIssuanceAfterWitness } = exchangeStateFor(agent)

  logger.info(`Processing session-challenge: ${session.sessionId}`)

  // Find all pending VRCs (there may be multiple if both parties requested session)
  const pendingVrcs = Array.from(pendingWitnessedVrcs.values())

  if (pendingVrcs.length === 0) {
    logger.warn('Received session-challenge but no pending VRCs found')
    return
  }

  // Process each pending VRC
  for (const vrcData of pendingVrcs) {
    try {
      logger.info(`Creating VP for VRC | Connection: ${vrcData.connectionId}`)

      const witnessState = currentWitnessState(agent)
      witnessStatusStore.addStatus(vrcData.connectionId, {
        connectionId: vrcData.connectionId,
        status: 'vp-submitted',
        witnessName: witnessState.connectedWitness?.name || 'Witness',
      })

      // Create and submit VP with session challenge
      // Determine reportingDid based on both global setting AND stored settings for this exchange
      const witnessStateForVp = currentWitnessState(agent)

      // The global reporting setting, read through the exchange host
      const { witnessReporting: globalReportingEnabled } = await getExchangeHost(agent).preferences()

      // Get the stored pending issuance to check this exchange's settings
      const pendingIssuance = pendingVrcIssuanceAfterWitness.get(vrcData.connectionId)
      const exchangeReportingEnabled = pendingIssuance?.enableReporting ?? globalReportingEnabled
      const exchangeUseWitnessing = pendingIssuance?.useWitnessing ?? true

      // Only include reportingDid if:
      // 1. Global reporting is enabled AND
      // 2. Either useWitnessing is true OR this exchange has reporting enabled
      // (reporting is included even when witness is off, to record the edge)
      const includeReporting = exchangeReportingEnabled && (exchangeUseWitnessing || exchangeReportingEnabled)
      const reportingDid = includeReporting ? witnessStateForVp.reportingDid : undefined

      if (includeReporting && reportingDid) {
        logger.info(
          `Reporting enabled - including reportingDid in VP submission (useWitnessing=${exchangeUseWitnessing})`
        )
      } else {
        logger.info(
          `Reporting disabled or no reportingDid - NOT including in VP submission (useWitnessing=${exchangeUseWitnessing}, enableReporting=${exchangeReportingEnabled})`
        )
      }

      await witnessedVRCManager.createAndSubmitVP(
        agent,
        vrcData.credential,
        vrcData.myVerificationMethodId,
        session,
        witnessConnectionId,
        reportingDid
      )

      logger.info(`✓ VP submitted for connection ${vrcData.connectionId}`)

      // Remove from pending VP tracking (VP done)
      // Note: DON'T clear the flow here — VRC issuance happens after VWC arrives
      // (via pendingVrcIssuanceAfterWitness in the VWC routing handler)
      pendingWitnessedVrcs.delete(vrcData.connectionId)

      // Show notification
      witnessNotificationFor(agent)?.('✅ Credential submitted to witness', 'success')
    } catch (error) {
      logger.error(`Failed to create/submit VP for ${vrcData.connectionId}: ${(error as Error).message}`, error)

      const witnessState = currentWitnessState(agent)

      // Check if VRC was already issued (Option A flow) — if so, just log and move on
      const vrcOfferStatus = connectionCredentialOffers.get(vrcData.connectionId)
      if (vrcOfferStatus === 'pending' || vrcOfferStatus === 'offered') {
        logger.warn(
          `VP submission failed but VRC already issued for ${vrcData.connectionId} — skipping witness silently`
        )
        pendingWitnessedVrcs.delete(vrcData.connectionId)
        vrcFlowStore.clearFlow(vrcData.connectionId)

        witnessStatusStore.addStatus(vrcData.connectionId, {
          connectionId: vrcData.connectionId,
          status: 'witness-skipped',
          witnessName: witnessState.connectedWitness?.name || 'Witness',
          errorMessage: 'Witness verification could not complete',
        })
      } else {
        // VRC not yet issued — show error dialog so user can retry or proceed
        vrcFlowStore.setError(vrcData.connectionId, {
          type: 'vp-submission-failed',
          witnessName: witnessState.connectedWitness?.name,
          message: (error as Error).message,
          onRetry: async () => {
            vrcFlowStore.clearError(vrcData.connectionId)
            try {
              await witnessedVRCManager.createAndSubmitVP(
                agent,
                vrcData.credential,
                vrcData.myVerificationMethodId,
                session,
                witnessConnectionId
              )
              pendingWitnessedVrcs.delete(vrcData.connectionId)
              witnessNotificationFor(agent)?.('Credential submitted to witness', 'success')
            } catch (retryError) {
              logger.error(`Retry failed: ${(retryError as Error).message}`)
              vrcFlowStore.setError(vrcData.connectionId, {
                type: 'vp-submission-failed',
                witnessName: witnessState.connectedWitness?.name,
                message: (retryError as Error).message,
              })
            }
          },
          onProceedWithout: async () => {
            // Clear the error so the dialog dismisses — but do NOT call clearFlow() here.
            // clearFlow() wipes the hasReceivedOffer flag, which means the overlay
            // won't know the counterparty's credential was already received and will
            // stay visible until the 60 s safety timeout.  Instead, preserve
            // hasReceivedOffer so that when our own offer-sent fires the overlay
            // evaluates (offer-sent && hasReceivedOffer) and clears immediately.
            vrcFlowStore.clearError(vrcData.connectionId)
            pendingWitnessedVrcs.delete(vrcData.connectionId)

            logger.info(`User chose to proceed without witness for ${vrcData.connectionId}`)

            let issued = true
            try {
              const connection = await agent.modules.didcomm.connections.getById(vrcData.connectionId)
              const pendingIssuance = pendingVrcIssuanceAfterWitness.get(vrcData.connectionId)
              pendingVrcIssuanceAfterWitness.delete(vrcData.connectionId)

              await issueVrcCredential(
                agent,
                connection,
                vrcData.myRelationshipDid,
                vrcData.counterpartyRelationshipDid,
                pendingIssuance?.credential,
                pendingIssuance?.biometricSkipped
              )
            } catch (issueError) {
              issued = false
              logger.error(`Failed to issue VRC directly: ${(issueError as Error).message}`)
            } finally {
              // Clean up any residual flow state after issuance attempt.
              // By this point the overlay has already cleared via offer-sent +
              // hasReceivedOffer (if the counterparty's credential was received),
              // or will clear via the normal offer-received path when it arrives.
              // An issuance that failed is said as one, never as a confirmation.
              vrcFlowStore.clearFlow(vrcData.connectionId, issued ? undefined : 'error')
            }
          },
        })

        witnessStatusStore.addStatus(vrcData.connectionId, {
          connectionId: vrcData.connectionId,
          status: 'error',
          witnessName: witnessState.connectedWitness?.name || 'Witness',
          errorMessage: `Failed to submit to witness: ${(error as Error).message}`,
        })
      }
    }
  }
}

/**
 * A received basic message of JSON with a `type`, read as the witness protocol. Returns 'not-handled' when its type
 * is none this handles, so the handlers after it see the message; any other return means it was handled here and is
 * never shown in chat.
 */
export async function handleWitnessProtocolMessage(
  agent: Agent,
  record: DidCommBasicMessageRecord,
  parsed: any
): Promise<'not-handled' | undefined> {
  // This agent's own exchange state (./agentState.ts): the same maps for the same agent, every time.
  const { sessionChallengeTimeouts, pendingWitnessedVrcs, pendingVrcIssuanceAfterWitness } = exchangeStateFor(agent)
  const witnessLogger = createVrcLogger(agent, {
    module: 'witness',
    component: 'BasicMessageHandler',
  })

  if (parsed.type === 'witness-announcement') {
    // Handle witness announcement message
    witnessLogger.info(`Received witness-announcement from connection ${record.connectionId}`)

    const announcement = parsed.witness
    if (!announcement || !announcement.name || !announcement.did) {
      witnessLogger.warn('Invalid witness-announcement: missing required fields')
      return
    }

    witnessLogger.info(`Witness announced: ${announcement.name} (${announcement.did})`)
    witnessLogger.info(`  Event: ${announcement.eventName || '(none)'}`)
    witnessLogger.info(`  Capabilities: ${announcement.capabilities?.join(', ') || '(none)'}`)
    witnessLogger.info('  Authentication: DIDComm authenticated encryption (no signature needed)')

    // Call registered callback to mark this connection as a witness
    const witnessConnectionDetectedCallback = registeredForExchange('witnessConnectionDetected', agent)
    if (witnessConnectionDetectedCallback) {
      witnessConnectionDetectedCallback(record.connectionId, {
        name: announcement.name,
        did: announcement.did,
        eventName: announcement.eventName,
      })
    } else {
      witnessLogger.warn('No witness connection detected callback registered')
    }

    // Show toast notification
    witnessNotificationFor(agent)?.(`🔐 Connected to witness: ${announcement.name}`, 'success')

    witnessLogger.debug('Witness-announcement handled - not showing in chat')
    return // Don't show in chat
  }

  if (parsed.type === 'session-challenge') {
    // Store session challenge in WitnessConnectionProvider via callback
    const session: WitnessSession = {
      sessionId: parsed.sessionId,
      challenge: parsed.challenge,
      domain: parsed.domain,
      createdAt: new Date(),
    }

    witnessLogger.info(`Received session-challenge: ${session.sessionId}`)

    // Clear any pending session-challenge timeouts for connections with pending VRCs
    // This prevents the timeout error dialog from showing since we got the challenge
    const pendingVrcs = Array.from(pendingWitnessedVrcs.values())
    pendingVrcs.forEach((vrcData) => {
      const timeoutHandle = sessionChallengeTimeouts.get(vrcData.connectionId)
      if (timeoutHandle) {
        clearTimeout(timeoutHandle)
        sessionChallengeTimeouts.delete(vrcData.connectionId)
        witnessLogger.info(`Cleared session-challenge timeout for ${vrcData.connectionId}`)
      }
    })

    // Call registered callback to update WitnessConnectionProvider
    const witnessSessionCallback = registeredForExchange('witnessSession', agent)
    if (witnessSessionCallback) {
      witnessSessionCallback(session)
    } else {
      witnessLogger.warn('No witness session callback registered - session will not be stored')
    }

    // Show toast notification
    witnessNotificationFor(agent)?.('✅ Joined witness session', 'success')

    // Get witness connection ID from state
    const witnessState = currentWitnessState(agent)
    if (witnessState.connectedWitness) {
      // Emit status for pending VRCs
      pendingVrcs.forEach((vrcData) => {
        witnessStatusStore.addStatus(vrcData.connectionId, {
          connectionId: vrcData.connectionId,
          status: 'session-joined',
          witnessName: witnessState.connectedWitness?.name || 'Witness',
          sessionId: session.sessionId,
        })
      })

      // Process the session-challenge: create VP and submit to witness
      witnessLogger.info(`Processing session-challenge with witness ${witnessState.connectedWitness.name}`)
      await handleSessionChallenge(agent, session, witnessState.connectedWitness.connectionId)
    } else {
      witnessLogger.warn('Received session-challenge but no witness connection found')
    }

    witnessLogger.debug('Session-challenge handled - not showing in chat')
    return // Don't show in chat
  }

  if (parsed.type === 'error') {
    // Handle witness error messages
    const errorCode = parsed.code as string | undefined
    const errorMessage: string = parsed.message || parsed.error || 'An error occurred'
    witnessLogger.warn(`Received witness error | code=${errorCode ?? 'none'} | message=${errorMessage}`)

    // Event time-window errors get a structured error dialog with an option
    // to proceed without witness verification.
    if (errorCode === 'event-not-started' || errorCode === 'event-ended') {
      const witnessState = currentWitnessState(agent)
      const errorType: VrcFlowErrorType = errorCode === 'event-not-started' ? 'event-not-started' : 'event-ended'

      const pendingVrcs = Array.from(pendingWitnessedVrcs.values())
      const pendingVrc = pendingVrcs[0]

      if (pendingVrc) {
        const timeoutHandle = sessionChallengeTimeouts.get(pendingVrc.connectionId)
        if (timeoutHandle) {
          clearTimeout(timeoutHandle)
          sessionChallengeTimeouts.delete(pendingVrc.connectionId)
          witnessLogger.info(`Cleared session-challenge timeout for ${pendingVrc.connectionId} (${errorCode})`)
        }
        pendingWitnessedVrcs.delete(pendingVrc.connectionId)

        vrcFlowStore.setError(pendingVrc.connectionId, {
          type: errorType,
          message: errorMessage,
          witnessName: witnessState.connectedWitness?.name,
          onProceedWithout: async () => {
            vrcFlowStore.clearError(pendingVrc.connectionId)
            const pendingIssuance = pendingVrcIssuanceAfterWitness.get(pendingVrc.connectionId)
            pendingVrcIssuanceAfterWitness.delete(pendingVrc.connectionId)
            witnessLogger.info(`User chose to proceed without witness (${errorCode}) for ${pendingVrc.connectionId}`)
            let issued = true
            try {
              const connection = await agent.modules.didcomm.connections.getById(pendingVrc.connectionId)
              vrcFlowStore.setStatus(pendingVrc.connectionId, 'preparing-offer', false)
              await issueVrcCredential(
                agent,
                connection,
                pendingVrc.myRelationshipDid,
                pendingVrc.counterpartyRelationshipDid,
                pendingIssuance?.credential,
                pendingIssuance?.biometricSkipped
              )
            } catch (issueError) {
              issued = false
              witnessLogger.error(`Failed to issue VRC without witness: ${(issueError as Error).message}`)
            } finally {
              // An issuance that failed is said as one, never as a confirmation.
              vrcFlowStore.clearFlow(pendingVrc.connectionId, issued ? undefined : 'error')
            }
          },
        })
      } else {
        witnessLogger.warn(`Received ${errorCode} but no pending VRC found — showing notification only`)
        witnessNotificationFor(agent)?.(`⚠️ Witness: ${errorMessage}`, 'error')
      }

      witnessLogger.debug(`Event time window error (${errorCode}) handled - not showing in chat`)
      return // Don't show in chat
    }

    // Generic witness error — auto-fallback to regular exchange
    const witnessState = currentWitnessState(agent)
    const wName = witnessState.connectedWitness?.name || 'Witness'

    const pendingEntries = Array.from(pendingVrcIssuanceAfterWitness.entries())
    for (const [connId, pendingIssuance] of pendingEntries) {
      witnessLogger.info(`Witness rejected VP for ${connId} — auto-fallback to regular exchange`)

      pendingWitnessedVrcs.delete(connId)
      pendingVrcIssuanceAfterWitness.delete(connId)

      const timeoutHandle = sessionChallengeTimeouts.get(connId)
      if (timeoutHandle) {
        clearTimeout(timeoutHandle)
        sessionChallengeTimeouts.delete(connId)
      }

      getExchangeHost(agent).notify({ type: 'issued-without-witness', reason: 'witness-did-not-complete' })

      vrcFlowStore.setStatus(connId, 'witness-fallback', false)
      await new Promise<void>((resolve) => setTimeout(resolve, 2000))

      vrcFlowStore.setStatus(connId, 'preparing-offer', false)
      try {
        const connection = await agent.modules.didcomm.connections.getById(connId)
        await issueVrcCredential(
          agent,
          connection,
          pendingIssuance.myRelationshipDid,
          pendingIssuance.counterpartyRelationshipDid,
          pendingIssuance.credential,
          pendingIssuance.biometricSkipped
        )
        witnessLogger.info(`✓ VRC issued (witness-error fallback) for ${connId}`)
      } catch (issueError) {
        witnessLogger.error(`Failed to issue VRC after witness error fallback: ${(issueError as Error).message}`)
      }

      witnessStatusStore.addStatus(connId, {
        connectionId: connId,
        status: 'witness-skipped',
        witnessName: wName,
        errorMessage: `Witness verification failed — credential exchanged directly`,
      })
    }

    if (pendingEntries.length === 0) {
      witnessNotificationFor(agent)?.(`⚠️ Witness: ${parsed.error}`, 'error')
    }

    witnessLogger.debug('Witness error handled - not showing in chat')
    return // Don't show in chat
  }

  if (parsed.type === 'session-request' || parsed.type === 'submit-presentation') {
    // These are messages we send, not receive - log but don't process
    witnessLogger.debug(`Ignoring outbound witness message type: ${parsed.type}`)
    return
  }

  if (parsed.type === 'reporting-did-registration') {
    // Sent by the app to register its reporting DID with the witness.
    // Silently suppress — this is a protocol message, not chat content.
    witnessLogger.debug(`Suppressing reporting-did-registration message for connection ${record.connectionId}`)
    return
  }

  // Unknown witness message type - log and continue to normal processing
  witnessLogger.debug(`Unknown witness message type: ${parsed.type} - allowing normal processing`)
  return 'not-handled'
}
