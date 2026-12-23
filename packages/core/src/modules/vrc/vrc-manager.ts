import { Agent, W3cCredentialRepository } from '@credo-ts/core'
import {
  DidCommBasicMessageEventTypes,
  DidCommBasicMessageRecord,
  DidCommBasicMessageRole,
  DidCommConnectionEventTypes,
  DidCommConnectionRecord,
  DidCommCredentialEventTypes,
  DidCommCredentialRole,
  DidCommCredentialState,
  DidCommDidExchangeState,
  DidCommEventTypes,
  DidCommOutOfBandRole,
} from '@credo-ts/didcomm'
import type {
  CreateOutOfBandInvitationConfig,
  DidCommConnectionStateChangedEvent as ConnectionStateChangedEvent,
  DidCommCredentialStateChangedEvent as CredentialStateChangedEvent,
} from '@credo-ts/didcomm'

// First among the local imports: this file re-exports from it, and a module cycle through the imports after it (the UI
// hub) can read those re-exports while this file is still loading.
import { getExchangeHost, isExchangeHostInstalled } from './exchange/host'
import {
  buildVrcCredential,
  currentWitnessState,
  getOrCreateRelationshipDid,
  getVrcJsonLdProofOptions,
  issueRCardCredential,
  parseLegacyRelationshipAnnouncement,
  prepareVrcCredentialWithEvidence,
  RCE_PROTOCOL_VERSION,
  setRelationshipDidOnConnection,
} from './exchange/relationship'
import { domain } from '../../constants'
import { isWitnessCredential } from './credentialTypes'
import { RelationshipDidRepository } from './repositories/RelationshipDidRepository'
import { createVrcLogger } from './vrc-logging'
import { requestBiometricWithHardwareSigning } from './vrc-biometric'
import { prepareHardwareKeyForSigning } from './vrc-hardware-signing'
import { logIssuedVrcJson } from './vrc-credential-log'
import { createEvidenceBuilder } from './services/EvidenceBuilder'
import type { WitnessSession } from './context/WitnessConnectionProvider'
import { WitnessedVRCManager } from './witnessed-vrc-manager'
import { witnessStatusStore, vrcFlowStore, type VrcFlowErrorType } from './witnessStatusStore'
import {
  handleLateStepMessage,
  isLiveHold,
  keepHold,
  type KeptHold,
  LATE_HOLD_METADATA_KEY,
  LATE_STEP_MS,
  lateStepMessageOf,
  lateStepStore,
  minutesOf,
  noteQueueStatus,
  queueWaitMs,
} from './lateStep'
import { watchPersonMessages } from '../agent-chat/noPersonChat'
import {
  canMintV2Invitation,
  deliverAfterAcceptance,
  maybeOpenRelationshipExchange,
  resumeInterruptedExchanges,
} from '../trust-tasks/ceremony'

// The relationship helpers moved to ./exchange/relationship (no React, no UI); re-exported here for existing callers.
export {
  buildLegacyIssuerObject,
  buildVrcCredential,
  getConnectedWitnessConnectionId,
  getOrCreateRelationshipDid,
  getVrcJsonLdProofOptions,
  isLocalityConfirmationPreferred,
  isWitnessingPreferred,
  issueRCardForAcceptedExchange,
  parseLegacyRelationshipAnnouncement,
  prepareVrcCredentialWithEvidence,
  RCE_PROTOCOL_VERSION,
  registerWitnessStateGetter,
  selectVrcEvidenceContextUrl,
  setRelationshipDidOnConnection,
  validateRelationshipCredential,
} from './exchange/relationship'
export type {
  LegacyRelationshipAnnouncement,
  RelationshipCredentialValidation,
  VrcProfile,
} from './exchange/relationship'

const WITNESS_BACKGROUND_TIMEOUT_MS = 15000 // 15 seconds — if no session-challenge arrives, counterparty is not on the witness

async function logIssuedCredentialSnapshot(
  agent: Agent,
  record: {
    id: string
    role: string
    credentials?: Array<{ credentialRecordType: string; credentialRecordId: string }>
  },
  side: 'INVITER' | 'RECEIVER'
) {
  try {
    const w3cCredRef = record.credentials?.find((c) => c.credentialRecordType === 'w3c')
    if (!w3cCredRef) return
    const w3cRecords = await agent.w3cCredentials.getAll()
    const w3cRecord = w3cRecords.find((r) => r.id === w3cCredRef.credentialRecordId)
    if (!w3cRecord) return
    const encoded = w3cRecord.encoded as any
    const first = w3cRecord.firstCredential as any
    const raw =
      encoded && typeof encoded.toJSON === 'function'
        ? encoded.toJSON()
        : encoded && typeof encoded === 'object'
          ? encoded
          : first && typeof first.toJSON === 'function'
            ? first.toJSON()
            : first
    if (!raw || typeof raw !== 'object') return
    logIssuedVrcJson(side, record.id, w3cCredRef.credentialRecordId, raw)
  } catch {
    /* best-effort diagnostic dump */
  }
}

/**
 * Map to track pending session-challenge timeouts
 * Key: connectionId, Value: timeout handle
 */
const sessionChallengeTimeouts = new Map<string, NodeJS.Timeout>()

/**
 * Track connections where we've already initiated credential offers
 * to prevent duplicate offers in bidirectional exchange.
 */
const connectionCredentialOffers = new Map<string, 'pending' | 'offered' | 'failed'>()

/**
 * Helper function to issue a VRC credential
 * Includes biometric confirmation before signing (when enabled via preferences)
 * Reads useHardwareAttestation preference directly from AsyncStorage since this
 * function is called from agent event handlers without access to React context.
 *
 * @param preparedCredential - Optional pre-built credential (from witnessed exchange flow).
 *                             If provided, skips biometric confirmation since it was already done.
 */
async function issueVrcCredential(
  agent: Agent,
  connectionRecord: DidCommConnectionRecord,
  myRelationshipDid: string,
  counterpartyRelationshipDid: string,
  preparedCredential?: any,
  biometricAlreadySkipped?: boolean
): Promise<{ biometricSkipped: boolean }> {
  const logger = createVrcLogger(agent, { module: 'vrc', side: 'INVITER', component: 'issueVrcCredential' })

  // Check connection offer lock to prevent duplicate credential offers
  // Allow retry when previous attempt failed — only block if pending or already offered
  const connectionId = connectionRecord.id
  const existingOfferStatus = connectionCredentialOffers.get(connectionId)
  if (existingOfferStatus === 'pending' || existingOfferStatus === 'offered') {
    logger.debug(`Skipping duplicate credential offer | Connection: ${connectionId} | Status: ${existingOfferStatus}`)
    return { biometricSkipped: false }
  }
  connectionCredentialOffers.set(connectionId, 'pending')

  // v4 pairs: the VRC rides the trust-task issue leg, and consent is the
  // accepted proposal — the legacy VRC offer is suppressed so the user is not
  // asked twice and the credential is not delivered twice. The RCard is a VDS
  // with no task yet and still travels the legacy leg.
  const relationshipRepositoryForGate = agent.dependencyManager.resolve(RelationshipDidRepository)
  const relationshipRecordForGate = connectionRecord.theirDid
    ? await relationshipRepositoryForGate.findByConnectionDid(agent.context, connectionRecord.theirDid)
    : null
  if (relationshipRecordForGate?.counterpartyRceVersion === undefined) {
    // The peer's RCE version is not yet known — its relationshipDid
    // announcement hasn't arrived (the connection-complete trigger can win
    // that race). Guessing here is wrong in both directions: a v4 peer would
    // get a stray legacy VRC offer and lose its RCard ("v1" skip). Defer —
    // the announcement-triggered call decides the dialect, and every peer
    // (v1 included) sends the announcement.
    logger.info(`Peer RCE version unknown yet — deferring issuance | Connection: ${connectionId}`)
    connectionCredentialOffers.delete(connectionId)
    return { biometricSkipped: false }
  }
  if (RCE_PROTOCOL_VERSION >= 4 && relationshipRecordForGate.counterpartyRceVersion >= 4) {
    logger.info(`v4 pair — VRC rides the trust-task issue leg; issuing RCard only | Connection: ${connectionId}`)
    connectionCredentialOffers.set(connectionId, 'offered')
    try {
      await issueRCardCredential(agent, connectionRecord, myRelationshipDid, counterpartyRelationshipDid)
    } catch (rcardError) {
      logger.warn(`RCard issuance failed (non-blocking): ${(rcardError as Error).message}`)
    }
    return { biometricSkipped: false }
  }

  let credential: any
  let biometricSkipped = biometricAlreadySkipped ?? false

  // If preparedCredential is provided (from witnessed exchange), use it directly
  // This skips biometric confirmation since it was already done during witness flow
  if (preparedCredential) {
    logger.info(`Using prepared credential from witnessed exchange (biometrics already done)`)
    credential = preparedCredential
    logger.info(`Credential already has evidence: ${!!credential.evidence}`)
  } else {
    const prepared = await prepareVrcCredentialWithEvidence(
      agent,
      connectionRecord,
      myRelationshipDid,
      counterpartyRelationshipDid
    )
    credential = prepared.credential
    biometricSkipped = biometricSkipped || prepared.biometricSkipped
  }

  logger.info(`Step 4: Offering credential [connection=${connectionRecord.id}]`)

  try {
    // Capability-gated proof options: DI-capable peers (RCE v3) get
    // DataIntegrityProof/eddsa-rdfc-2022, older peers keep Ed25519Signature2018
    // (docs/CRYPTO_SUITE_FOLLOWUP.md, Decision 6).
    const proofOptions = await getVrcJsonLdProofOptions(agent, counterpartyRelationshipDid)
    logger.info(
      `Offering with proofType=${proofOptions.proofType}${proofOptions.cryptosuite ? `/${proofOptions.cryptosuite}` : ''}`
    )
    await agent.modules.didcomm.credentials.offerCredential({
      connectionId: connectionRecord.id,
      protocolVersion: 'v2',
      credentialFormats: {
        jsonld: {
          credential,
          options: proofOptions,
        },
      },
    } as any)

    connectionCredentialOffers.set(connectionId, 'offered')
    logger.info(`✓ Credential offer sent | Connection: ${connectionRecord.id}`)
  } catch (error) {
    connectionCredentialOffers.set(connectionId, 'failed')
    logger.error(`Failed to offer credential | Connection: ${connectionId}: ${(error as Error).message}`, error)
    throw error
  }

  // Issue the RelationshipCard (contact card) alongside the VRC. Best-effort:
  // the RCard is an optional VDS per the DTG spec, so a failure here must not
  // break the relationship exchange.
  try {
    await issueRCardCredential(agent, connectionRecord, myRelationshipDid, counterpartyRelationshipDid)
  } catch (rcardError) {
    logger.warn(`RCard issuance failed (non-blocking): ${(rcardError as Error).message}`)
  }

  if (biometricSkipped) {
    getExchangeHost().notify({ type: 'issued-without-attestation' })
  }

  return { biometricSkipped }
}

/**
 * Callback for witness session updates
 * This will be set by the WitnessConnectionProvider
 */
let witnessSessionCallback: ((session: WitnessSession) => void) | undefined

/**
 * Register callback for witness session updates
 * Called by WitnessConnectionProvider to receive session-challenge messages
 *
 * @param callback Function to call when session-challenge is received
 */
export function registerWitnessSessionCallback(callback: (session: WitnessSession) => void): void {
  witnessSessionCallback = callback
}

/**
 * Callback for witness notifications
 * This will be set by the app to show toast notifications
 */
let witnessNotificationCallback: ((message: string, type: 'success' | 'error' | 'info') => void) | undefined

/**
 * Register callback for witness notifications
 * Called by app to show toast notifications for witness events
 *
 * @param callback Function to call when witness notification should be shown
 */
export function registerWitnessNotificationCallback(
  callback: (message: string, type: 'success' | 'error' | 'info') => void
): void {
  witnessNotificationCallback = callback
}

/**
 * Callback for witness connection detection from announcement message
 * This will be set by the WitnessConnectionProvider
 */
let witnessConnectionDetectedCallback:
  | ((connectionId: string, announcement: { name: string; did: string; eventName?: string | null }) => void)
  | undefined

/**
 * Register callback for witness connection detection
 * Called by WitnessConnectionProvider to be notified when a witness announces itself
 *
 * @param callback Function to call when witness-announcement is received
 */
export function registerWitnessConnectionDetectedCallback(
  callback: (connectionId: string, announcement: { name: string; did: string; eventName?: string | null }) => void
): void {
  witnessConnectionDetectedCallback = callback
}

/**
 * Callback for validating witness connection
 * This will be set by the WitnessConnectionProvider
 */
let witnessValidationCallback: (() => Promise<boolean>) | undefined

/**
 * Register callback for validating witness connection
 * Called by WitnessConnectionProvider to allow vrc-manager to validate witness before use
 *
 * @param callback Function to call to validate witness connection
 */
export function registerWitnessValidationCallback(callback: () => Promise<boolean>): void {
  witnessValidationCallback = callback
}

/**
 * Singleton instance of WitnessedVRCManager
 */
const witnessedVRCManager = new WitnessedVRCManager()

/**
 * Storage for pending VRC credentials awaiting witnessed exchange
 * Maps connection ID to VRC credential data
 */
interface PendingVrcData {
  connectionId: string
  myRelationshipDid: string
  myVerificationMethodId: string
  counterpartyRelationshipDid: string
  credential: any
  storedAt: Date
}

const pendingWitnessedVrcs = new Map<string, PendingVrcData>()

/**
 * Storage for pending VRC issuance after witness completion
 * Maps connection ID to VRC issuance data
 * Used to defer VRC issuance until WitnessCredential is received
 *
 * NOTE: The `credential` field stores the already-prepared VRC with evidence
 * so we can reuse it and avoid asking for biometric confirmation twice.
 */
interface PendingVrcIssuance {
  connectionId: string
  myRelationshipDid: string
  counterpartyRelationshipDid: string
  credential?: any // Pre-built credential with evidence (from storeVrcForWitnessedExchange)
  biometricSkipped?: boolean
  useWitnessing?: boolean // Whether the user had witnessing enabled for this exchange
  enableReporting?: boolean // Whether the user had reporting enabled for this exchange
  storedAt: Date
}

const pendingVrcIssuanceAfterWitness = new Map<string, PendingVrcIssuance>()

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
async function storeVrcForWitnessedExchange(
  agent: Agent,
  connectionId: string,
  myRelationshipDid: string,
  counterpartyRelationshipDid: string,
  counterpartyName?: string
): Promise<{ credential: any; biometricSkipped: boolean }> {
  const logger = createVrcLogger(agent, { module: 'witness', component: 'storeVrcForWitnessedExchange' })
  let biometricSkipped = false

  // The hardware-attestation preference, read through the exchange host
  const { hardwareSigning: useHardwareAttestation } = await getExchangeHost().preferences()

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

      const witnessState = currentWitnessState()
      witnessStatusStore.addStatus(vrcData.connectionId, {
        connectionId: vrcData.connectionId,
        status: 'vp-submitted',
        witnessName: witnessState.connectedWitness?.name || 'Witness',
      })

      // Create and submit VP with session challenge
      // Determine reportingDid based on both global setting AND stored settings for this exchange
      const witnessStateForVp = currentWitnessState()

      // The global reporting setting, read through the exchange host
      const { witnessReporting: globalReportingEnabled } = await getExchangeHost().preferences()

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
      if (witnessNotificationCallback) {
        witnessNotificationCallback('✅ Credential submitted to witness', 'success')
      }
    } catch (error) {
      logger.error(`Failed to create/submit VP for ${vrcData.connectionId}: ${(error as Error).message}`, error)

      const witnessState = currentWitnessState()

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
              if (witnessNotificationCallback) {
                witnessNotificationCallback('Credential submitted to witness', 'success')
              }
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
 * A VRC connection completed: set the overlay going, pre-warm the signing key, and send the counterparty our
 * relationship DID (the announcement that opens the exchange). Run at once, or later from a hold released when
 * both people are here (lateStep.ts).
 */
async function announceRelationshipDid(
  agent: Agent,
  connectionRecord: DidCommConnectionRecord,
  logger: ReturnType<typeof createVrcLogger>
): Promise<void> {
  // Ensure flow status is set for overlay - connection is complete, now exchanging DIDs
  // This maintains the overlay during the DID exchange phase before credential issuance
  const currentStatus = vrcFlowStore.getStatus(connectionRecord.id)
  if (currentStatus === 'idle' || currentStatus === 'connecting') {
    logger.info(`Setting 'connecting' status for completed connection (DID exchange phase)`)
    vrcFlowStore.setStatus(connectionRecord.id, 'connecting', false)
  }

  // Pre-warm hardware key and attestation cache while connection completes.
  // This front-loads the heavy Apple/Google server calls so that when VRC
  // signing happens, only the biometric prompt is needed (~2-5s vs 20-45s).
  prepareHardwareKeyForSigning(agent).catch((err) => {
    logger.warn(`Hardware key pre-warm failed (non-blocking): ${(err as Error).message}`)
  })

  // SECURITY: Only use theirDid as counterparty identifier - must be present
  if (!connectionRecord.theirDid) {
    logger.warn(
      `Connection ${connectionRecord.id} has no theirDid - cannot create relationship DID. This is a security requirement.`
    )
    return
  }

  const counterpartyConnectionDid = connectionRecord.theirDid
  logger.debug(`Counterparty DID: ${counterpartyConnectionDid}`)

  // Get or create relationship DID for this counterparty
  const relationshipDid = await getOrCreateRelationshipDid(
    agent,
    counterpartyConnectionDid,
    connectionRecord.id || undefined
  )

  // Store in local metadata for our own reference
  await setRelationshipDidOnConnection(agent, connectionRecord.id, relationshipDid)

  // Send relationshipDid to counterparty via basic message with retry.
  // The HTTP outbound transport can be temporarily inactive (especially on
  // slow devices or during dev hot-reload), so we retry with backoff.
  const maxRetries = 3
  // The rceVersion marker announces our RCE protocol version so the peer
  // can issue us a VC 2.0 credential; old peers simply ignore the suffix.
  const message = `This is my relationship DID: vrc:relationshipDid:${relationshipDid} vrc:rceVersion:${RCE_PROTOCOL_VERSION}`
  let sent = false

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await agent.modules.didcomm.basicMessages.sendMessage(connectionRecord.id, message)
      sent = true
      break
    } catch (sendError) {
      logger.warn(`Relationship DID send attempt ${attempt}/${maxRetries} failed: ${(sendError as Error).message}`)
      if (attempt < maxRetries) {
        await new Promise<void>((resolve) => setTimeout(resolve, 2000 * attempt))
      }
    }
  }

  if (sent) {
    logger.info(`✓ RelationshipDid set and sent: ${relationshipDid} | Connection: ${connectionRecord.id}`)
  } else {
    logger.error(`✗ RelationshipDid stored locally but failed to send after ${maxRetries} attempts`)
    // Nothing left this phone, so the flow ends here, as an error the overlay says at once. Left "connecting", the
    // chat would show "Sent N min ago… this continues when they open it" for a message that was never sent, and the
    // exchange would wait forever (a mailbox send refused, 2026-11-21).
    if (vrcFlowStore.getStatus(connectionRecord.id) === 'connecting')
      vrcFlowStore.clearFlow(connectionRecord.id, 'error')
  }

  logger.debug(`RelationshipDid stored for counterparty: ${counterpartyConnectionDid}`)
}

/** Holds kept on connections across a restart (lateStep.ts): held again, with the announcement still to send. */
async function restoreLateHolds(agent: Agent): Promise<void> {
  const connections = await agent.modules.didcomm.connections.getAll()
  for (const connection of connections) {
    const kept = connection.metadata.get(LATE_HOLD_METADATA_KEY) as KeptHold | null
    if (!isLiveHold(kept)) continue
    const logger = createVrcLogger(agent, { module: 'vrc', side: 'INVITER', component: 'ConnectionHandler' })
    const reason = kept.reason ?? 'connected'
    lateStepStore.hold({ connectionId: connection.id, reason, waitedMs: kept.waitedMs ?? LATE_STEP_MS })
    if (reason === 'accepted' && kept.exchangeId) {
      const exchangeId = kept.exchangeId
      lateStepStore.defer(connection.id, async () =>
        deliverAfterAcceptance(agent, connection.id, exchangeId, Boolean(kept.upgrade))
      )
    } else {
      lateStepStore.defer(connection.id, () => announceRelationshipDid(agent, connection, logger))
    }
    logger.info(`Restored a held exchange on ${connection.id} (${reason}): waiting for both people`)
  }
}

/**
 * Set up automatic relationship DID creation and communication for VRC connections
 * This should be called during wallet initialization
 *
 * SECURITY: Only responds to connections with theirDid set (cryptographically verifiable)
 *
 * @param agent an Agent instance
 */
export function setupVrcConnectionHandler(agent: Agent) {
  agent.config.logger.info('[VRC] Setting up automatic VRC connection handler')
  if (!isExchangeHostInstalled()) {
    agent.config.logger.warn(
      '[VRC] No exchange host is installed: hardware signing, witnessing and locality are off, and nobody is told when a credential goes out without them'
    )
  }

  // How long the message being processed waited on the mediator: each pickup
  // status names when its oldest queued message arrived (lateStep.ts, IN-448).
  agent.events.on(DidCommEventTypes.DidCommMessageProcessed, ({ payload }: any) => {
    const message = payload?.message as { type?: string; oldestReceivedTime?: Date } | undefined
    if (message?.type?.endsWith('/messagepickup/2.0/status')) noteQueueStatus(message.oldestReceivedTime)
  })

  // A step held for both people survives a restart: hold it again, with the relationship DID still to send.
  restoreLateHolds(agent).catch((e: Error) =>
    agent.config.logger.warn(`[VRC:LateStep] restoring holds failed: ${e.message}`)
  )

  // Re-drive any Trust Task exchange interrupted by a restart. The messages
  // that drive the ceremony are consumed exactly once, so a kill mid-exchange
  // otherwise leaves the connection wedged forever with no VRC (see
  // resumeInterruptedExchanges). Fire-and-forget: setup must not block on storage.
  {
    resumeInterruptedExchanges(agent).catch((e: Error) =>
      agent.config.logger.warn(`[VRC] Trust-task resume sweep failed: ${e.message}`)
    )
  }

  // Set up basic message handler to receive relationshipDid from counterparty AND witness protocol messages
  // One handler for both BasicMessage events: 1.0 on v1 connections and 2.0 on
  // v2 connections, which Credo emits as a SEPARATE event with the same
  // { message, basicMessageRecord } payload (tsp-reference/ref-15 finding 2).
  const onBasicMessageStateChanged = async ({ payload }: any) => {
    const record = payload.basicMessageRecord as DidCommBasicMessageRecord

    // Only process received messages
    if (record.role !== DidCommBasicMessageRole.Receiver) return

    const content = record.content

    // First, check if this is a witness protocol message (JSON format)
    // This takes priority to intercept before chat display
    try {
      const parsed = JSON.parse(content)

      // Handle witness protocol messages
      if (parsed.type) {
        // A ready-check, its answer, or a stop from the other phone (lateStep.ts): handled, never shown in chat.
        const lateStep = lateStepMessageOf(parsed)
        if (lateStep) {
          if (record.connectionId) await handleLateStepMessage(agent, record.connectionId, lateStep)
          return
        }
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
          if (witnessNotificationCallback) {
            witnessNotificationCallback(`🔐 Connected to witness: ${announcement.name}`, 'success')
          }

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
          if (witnessSessionCallback) {
            witnessSessionCallback(session)
          } else {
            witnessLogger.warn('No witness session callback registered - session will not be stored')
          }

          // Show toast notification
          if (witnessNotificationCallback) {
            witnessNotificationCallback('✅ Joined witness session', 'success')
          }

          // Get witness connection ID from state
          const witnessState = currentWitnessState()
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
            const witnessState = currentWitnessState()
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
                  witnessLogger.info(
                    `User chose to proceed without witness (${errorCode}) for ${pendingVrc.connectionId}`
                  )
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
              if (witnessNotificationCallback) {
                witnessNotificationCallback(`⚠️ Witness: ${errorMessage}`, 'error')
              }
            }

            witnessLogger.debug(`Event time window error (${errorCode}) handled - not showing in chat`)
            return // Don't show in chat
          }

          // Generic witness error — auto-fallback to regular exchange
          const witnessState = currentWitnessState()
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

            getExchangeHost().notify({ type: 'issued-without-witness', reason: 'witness-did-not-complete' })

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
            if (witnessNotificationCallback) {
              witnessNotificationCallback(`⚠️ Witness: ${parsed.error}`, 'error')
            }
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
      }
    } catch (_error) {
      // Not a JSON message, continue to VRC relationshipDid handling
    }

    // Check if this is a VRC relationshipDid message (with or without prefix)
    if (!content.includes('vrc:relationshipDid:')) return

    const logger = createVrcLogger(agent, { module: 'vrc', side: 'INVITER', component: 'BasicMessageHandler' })

    const announcement = parseLegacyRelationshipAnnouncement(content)
    if (!announcement) {
      // That it was malformed and how long it was: its words are not logged, whatever they are.
      logger.warn(`Received malformed relationshipDid message (${content.length} characters)`)
      return
    }
    const { relationshipDid: counterpartyRelationshipDid, counterpartyRceVersion } = announcement

    logger.info(`Received relationshipDid via message: ${counterpartyRelationshipDid} (RCE v${counterpartyRceVersion})`)

    // v4+ peers speak the Trust Task dialect: the deterministic proposer opens
    // the formal exchange. A static import: the ceremony takes the relationship
    // helpers from ./exchange/relationship, not from this module. (Never a
    // dynamic import() here: it becomes a Metro split-bundle fetch in dev
    // builds, which fails at runtime, "Could not load bundle".)
    if (record.connectionId) {
      const open = () =>
        maybeOpenRelationshipExchange(
          agent,
          record.connectionId as string,
          counterpartyRceVersion,
          RCE_PROTOCOL_VERSION
        ).catch((e: Error) => logger.warn(`Trust-task exchange open failed: ${e.message}`))
      // Held for both people (lateStep.ts): the ceremony opens once they are, not into an empty room.
      if (!lateStepStore.defer(record.connectionId as string, open)) void open()
    }

    // Store in persistent repository using counterpartyConnectionDid as key
    if (record.connectionId) {
      try {
        const connection = await agent.modules.didcomm.connections.getById(record.connectionId)
        const counterpartyConnectionDid = connection.theirDid

        if (!counterpartyConnectionDid) {
          logger.warn(`Connection ${record.connectionId} has no theirDid - cannot store relationshipDid`)
          return
        }

        const repository = agent.dependencyManager.resolve(RelationshipDidRepository)
        await repository.updateCounterpartyRelationshipDid(
          agent.context,
          counterpartyConnectionDid,
          counterpartyRelationshipDid,
          counterpartyRceVersion
        )

        logger.info(
          `Stored counterparty relationshipDid persistently for counterpartyConnectionDid ${counterpartyConnectionDid}`
        )

        // Check if we should trigger credential issuance
        // This handles the case where the message arrives after the connection handler has already timed out
        const outOfBandId = connection.outOfBandId
        if (outOfBandId) {
          const outOfBandRecord = await agent.modules.didcomm.oob.findById(outOfBandId)
          if (!outOfBandRecord) return

          const goalCode = outOfBandRecord.outOfBandInvitation?.goalCode
          const isBidirectional = goalCode === 'relationship.credential.bidirectional'
          const isUnidirectional = goalCode === 'relationship.credential'
          const side = outOfBandRecord.role === DidCommOutOfBandRole.Sender ? 'INVITER' : 'RECEIVER'

          // Respect mode flag:
          // - Bidirectional: Both sides issue in parallel
          // - Unidirectional: Only INVITER issues (serial)
          const shouldIssue = isBidirectional || (isUnidirectional && side === 'INVITER')

          if (shouldIssue) {
            const mode = isBidirectional ? 'bidirectional/parallel' : 'unidirectional/serial'
            const issueLogger = createVrcLogger(agent, { module: 'vrc', side, component: 'MessageHandler' })
            issueLogger.info(
              `Triggering ${mode} credential issuance from message handler for connection ${record.connectionId}`
            )

            // Get my relationshipDid. The connection handler may still be
            // mid-creation when the peer's message lands (observed as a ~25 ms
            // race in e2e that silently killed this side's issuance and left the
            // peer waiting until flow timeout), so poll briefly rather than
            // aborting. Deliberately NOT getOrCreateRelationshipDid here: its
            // find-then-create is not concurrency-safe and a parallel call could
            // mint a second, divergent DID for the same counterparty.
            const repository = agent.dependencyManager.resolve(RelationshipDidRepository)
            let myRelationshipDid: string | undefined
            for (let attempt = 0; attempt < 20 && !myRelationshipDid; attempt++) {
              if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 250))
              const myRecord = await repository.findByConnectionDid(agent.context, counterpartyConnectionDid)
              myRelationshipDid = myRecord?.myRelationshipDid
            }

            if (!myRelationshipDid) {
              issueLogger.error(
                `No myRelationshipDid found for counterpartyConnectionDid ${counterpartyConnectionDid} (gave up after 5s)`
              )
              return
            }

            // Check if witness is available for witnessed exchange
            const witnessState = currentWitnessState()

            // CRITICAL: Validate witness connection before using it
            // This prevents using stale connection IDs from a previous witness session
            let isWitnessValid = false
            if (witnessState.connectedWitness && witnessValidationCallback) {
              issueLogger.info(`Validating witness connection: ${witnessState.connectedWitness.name}`)
              isWitnessValid = await witnessValidationCallback()
              if (!isWitnessValid) {
                issueLogger.warn(`Witness connection is stale - showing error dialog (no silent fallback)`)

                // Show error dialog instead of silent fallback
                // User must explicitly choose to proceed without witness or reconnect
                vrcFlowStore.setError(connection.id, {
                  type: 'stale-witness',
                  witnessName: witnessState.connectedWitness.name,
                  contactName: connection.theirLabel,
                  message: 'Your witness connection has expired',
                  // No retry for stale witness - user needs to reconnect via UI
                  onProceedWithout: async () => {
                    // User chose to proceed without witness
                    vrcFlowStore.clearError(connection.id)
                    issueLogger.info(`User chose to proceed without witness (stale) for ${connection.id}`)

                    // Set flow status for overlay (non-witnessed)
                    vrcFlowStore.setStatus(connection.id, 'preparing-offer', false)
                    await issueVrcCredential(agent, connection, myRelationshipDid, counterpartyRelationshipDid)
                    issueLogger.info(`✓ Direct credential issuance complete (stale witness)`)
                  },
                })

                // Add status to chat
                witnessStatusStore.addStatus(connection.id, {
                  connectionId: connection.id,
                  status: 'error',
                  witnessName: witnessState.connectedWitness.name,
                  errorMessage: 'Witness connection expired - please reconnect',
                })

                return // Don't proceed - wait for user action
              }
            }

            // Auto-fallback: issue VRC directly when the counterparty is not on the witness.
            // No error dialog — the overlay transitions smoothly and a toast explains what happened.
            const autoFallbackWithoutWitness = async (connId: string, wName: string) => {
              pendingWitnessedVrcs.delete(connId)
              const pendingIssuance = pendingVrcIssuanceAfterWitness.get(connId)
              pendingVrcIssuanceAfterWitness.delete(connId)

              issueLogger.info(`Witness unavailable for ${connId} — auto-fallback to direct issuance`)

              getExchangeHost().notify({
                type: 'issued-without-witness',
                reason: 'counterparty-not-on-witness',
                counterpartyLabel: connection.theirLabel || 'Contact',
              })

              vrcFlowStore.setStatus(connId, 'witness-fallback', false)
              await new Promise<void>((resolve) => setTimeout(resolve, 2000))

              vrcFlowStore.setStatus(connId, 'preparing-offer', false)
              try {
                await issueVrcCredential(
                  agent,
                  connection,
                  myRelationshipDid,
                  counterpartyRelationshipDid,
                  pendingIssuance?.credential,
                  pendingIssuance?.biometricSkipped
                )
                issueLogger.info(`✓ VRC issued (auto-fallback) for ${connId}`)
              } catch (issueError) {
                issueLogger.error(`Failed to issue VRC after witness fallback: ${(issueError as Error).message}`)
              }

              witnessStatusStore.addStatus(connId, {
                connectionId: connId,
                status: 'witness-skipped',
                witnessName: wName,
                errorMessage: `Witness verification skipped — ${connection.theirLabel || 'contact'} was not connected to "${wName}"`,
              })
            }

            // Helper: fire witness session-request with a timeout that shows the dialog
            const startWitnessExchangeWithTimeout = (connId: string, wName: string) => {
              vrcFlowStore.setStatus(connId, 'witness-active', true)

              const existingTimeout = sessionChallengeTimeouts.get(connId)
              if (existingTimeout) {
                clearTimeout(existingTimeout)
              }

              const timeoutHandle = setTimeout(async () => {
                const pendingVrc = pendingWitnessedVrcs.get(connId)
                if (pendingVrc) {
                  issueLogger.warn(`Session-challenge timeout for ${connId} — auto-fallback without witness`)
                  await autoFallbackWithoutWitness(connId, wName)
                }
                sessionChallengeTimeouts.delete(connId)
              }, WITNESS_BACKGROUND_TIMEOUT_MS)

              sessionChallengeTimeouts.set(connId, timeoutHandle)
              issueLogger.info(`Set ${WITNESS_BACKGROUND_TIMEOUT_MS / 1000}s timeout for session-challenge`)

              witnessedVRCManager
                .executeWitnessedExchange(agent, connId, witnessState)
                .then(() => {
                  issueLogger.info(`✓ Witness session-request sent for ${connId}`)
                })
                .catch(async (witnessError: Error) => {
                  issueLogger.warn(`Witness session-request failed: ${witnessError.message}`)

                  const t = sessionChallengeTimeouts.get(connId)
                  if (t) {
                    clearTimeout(t)
                    sessionChallengeTimeouts.delete(connId)
                  }

                  pendingWitnessedVrcs.delete(connId)
                  const pendingIssuance = pendingVrcIssuanceAfterWitness.get(connId)
                  pendingVrcIssuanceAfterWitness.delete(connId)

                  try {
                    vrcFlowStore.setStatus(connId, 'preparing-offer', false)
                    await issueVrcCredential(
                      agent,
                      connection,
                      myRelationshipDid,
                      counterpartyRelationshipDid,
                      pendingIssuance?.credential,
                      pendingIssuance?.biometricSkipped
                    )
                    issueLogger.info(`✓ VRC issued after witness failure for ${connId}`)
                  } catch (issueError) {
                    issueLogger.error(`Failed to issue VRC after witness failure: ${(issueError as Error).message}`)
                  }

                  witnessStatusStore.addStatus(connId, {
                    connectionId: connId,
                    status: 'witness-skipped',
                    witnessName: wName,
                    errorMessage: 'Witness verification skipped — could not reach witness',
                  })
                })
            }

            // Read both useWitnessing and enableReporting preferences, through the exchange host
            const { witnessing: useWitnessing, witnessReporting: enableReporting } =
              await getExchangeHost().preferences()
            const witnessConnected = witnessState.connectedWitness && isWitnessValid

            // Three-way flow decision:
            // 1. Full witness flow: useWitnessing=true → wait for VWC
            // 2. Reporting-only: useWitnessing=false, enableReporting=true → submit VP, issue VRC directly
            // 3. No witness: everything else → regular VRC directly
            //
            // v4 pairs run the witness ceremony as TRUST TASKS (per-party
            // sessions inside the relationship exchange — see
            // trust-tasks/witnessCeremony.ts), so the legacy witnessed flow
            // must stand down or the pair would be witnessed twice and hold
            // two VWCs. Known gap: the task
            // dialect does not carry the reporting edge yet, so v4 pairs
            // skip witness-reporting until it does.
            // Use the counterpartyRceVersion parsed from the triggering message
            // itself (in scope from above), not a repository re-read: the DB
            // write for it (updateCounterpartyRelationshipDid, above) is a no-op
            // when my own RelationshipDidRecord hasn't been created yet, which
            // races with this same handler (see the ~25ms race noted above) and
            // silently drops the version, making a genuine v4 pair read back as
            // v1 and skip this gate.
            const v4Pair = RCE_PROTOCOL_VERSION >= 4 && counterpartyRceVersion >= 4
            if (v4Pair && witnessConnected) {
              issueLogger.info(
                `v4 pair — witness ceremony rides the trust-task session; legacy witness flow stands down`
              )
            }
            const shouldUseWitness = useWitnessing && witnessConnected && !v4Pair
            const shouldUseReporting = !useWitnessing && enableReporting && witnessConnected && !v4Pair

            issueLogger.info(
              `Flow decision | useWitnessing=${useWitnessing} | enableReporting=${enableReporting} | witnessConnected=${witnessConnected} | shouldUseWitness=${shouldUseWitness} | shouldUseReporting=${shouldUseReporting}`
            )

            if (shouldUseWitness) {
              // Witnessed flow: attempt witness first, VRC issued AFTER witness completes.
              // If the counterparty is not on the witness, a timeout shows a dialog
              // giving the user agency to retry or proceed without witness.
              issueLogger.info(
                `Witness connected: ${witnessState.connectedWitness?.name ?? 'Unknown'} — starting witness flow (useWitnessing=${useWitnessing}, enableReporting=${enableReporting}), VRC issued after completion`
              )

              try {
                const { credential: preparedCredential, biometricSkipped: bioSkipped } =
                  await storeVrcForWitnessedExchange(
                    agent,
                    connection.id,
                    myRelationshipDid,
                    counterpartyRelationshipDid,
                    connection.theirLabel || 'Contact'
                  )

                pendingVrcIssuanceAfterWitness.set(connection.id, {
                  connectionId: connection.id,
                  myRelationshipDid,
                  counterpartyRelationshipDid,
                  credential: preparedCredential,
                  biometricSkipped: bioSkipped,
                  useWitnessing,
                  enableReporting,
                  storedAt: new Date(),
                })

                const witnessName = witnessState.connectedWitness?.name || 'Witness'

                witnessStatusStore.addStatus(connection.id, {
                  connectionId: connection.id,
                  status: 'session-requested',
                  witnessName,
                })

                startWitnessExchangeWithTimeout(connection.id, witnessName)
              } catch (error) {
                const errorMessage = (error as Error).message
                issueLogger.error(`Failed during witnessed flow: ${errorMessage}`, error)

                // Clear any pending timeout
                const timeoutHandle = sessionChallengeTimeouts.get(connection.id)
                if (timeoutHandle) {
                  clearTimeout(timeoutHandle)
                  sessionChallengeTimeouts.delete(connection.id)
                }

                // Fall back to direct issuance on any error (network, credential build, etc.)
                issueLogger.info(`Falling back to direct issuance: ${errorMessage}`)
                vrcFlowStore.setStatus(connection.id, 'preparing-offer', false)
                try {
                  await issueVrcCredential(agent, connection, myRelationshipDid, counterpartyRelationshipDid)
                  issueLogger.info(`✓ Direct credential issuance complete (fallback)`)
                } catch (directError) {
                  const directMessage = (directError as Error).message
                  issueLogger.error(`Direct fallback also failed: ${directMessage}`, directError)
                  vrcFlowStore.setError(connection.id, {
                    type: 'network-error',
                    contactName: connection.theirLabel,
                    message: directMessage,
                  })
                }
              }
            } else if (shouldUseReporting) {
              // Reporting-only flow: contact witness to record edge, but do NOT wait for VWC.
              // Issue VRC directly after VP submission (no pending issuance waiting for VWC).
              issueLogger.info(
                `Witness connected: ${witnessState.connectedWitness?.name ?? 'Unknown'} — starting reporting-only flow (useWitnessing=${useWitnessing}, enableReporting=${enableReporting}), VRC issued directly after VP submission`
              )

              try {
                const { credential: preparedCredential, biometricSkipped: bioSkipped } =
                  await storeVrcForWitnessedExchange(
                    agent,
                    connection.id,
                    myRelationshipDid,
                    counterpartyRelationshipDid,
                    connection.theirLabel || 'Contact'
                  )

                // Set flow status for overlay (reporting mode)
                vrcFlowStore.setStatus(connection.id, 'witness-active', true)

                const witnessName = witnessState.connectedWitness?.name || 'Witness'

                witnessStatusStore.addStatus(connection.id, {
                  connectionId: connection.id,
                  status: 'session-requested',
                  witnessName,
                })

                // Submit VP without storing pending issuance (don't wait for VWC)
                // The session-request will be sent via witnessedVRCManager.executeWitnessedExchange
                // which passes witness:false and reportsDid to the witness
                witnessedVRCManager
                  .executeWitnessedExchange(agent, connection.id, witnessState)
                  .then(() => {
                    issueLogger.info(`✓ Reporting VP submitted for ${connection.id}`)
                  })
                  .catch(async (reportError: Error) => {
                    issueLogger.warn(`Reporting VP submission failed for ${connection.id}: ${reportError.message}`)
                  })

                // Issue VRC directly without waiting for VWC
                // Use a short delay to allow VP submission to complete
                issueLogger.info(`Issuing VRC directly (reporting-only mode) for ${connection.id}`)
                vrcFlowStore.setStatus(connection.id, 'preparing-offer', false)
                await issueVrcCredential(
                  agent,
                  connection,
                  myRelationshipDid,
                  counterpartyRelationshipDid,
                  preparedCredential,
                  bioSkipped
                )
                issueLogger.info(`✓ Direct credential issuance complete (reporting-only)`)
              } catch (error) {
                const errorMessage = (error as Error).message
                issueLogger.error(`Failed during reporting-only flow: ${errorMessage}`, error)

                // Fall back to direct issuance on any error (network, credential build, etc.)
                issueLogger.info(`Falling back to direct issuance: ${errorMessage}`)
                vrcFlowStore.setStatus(connection.id, 'preparing-offer', false)
                try {
                  await issueVrcCredential(agent, connection, myRelationshipDid, counterpartyRelationshipDid)
                  issueLogger.info(`✓ Direct credential issuance complete (fallback)`)
                } catch (directError) {
                  const directMessage = (directError as Error).message
                  issueLogger.error(`Direct fallback also failed: ${directMessage}`, directError)
                  vrcFlowStore.setError(connection.id, {
                    type: 'network-error',
                    contactName: connection.theirLabel,
                    message: directMessage,
                  })
                }
              }
            } else {
              // NO WITNESS: Issue VRC directly (standard flow)
              issueLogger.info(`No witness connected - issuing VRC directly`)
              // Set flow status for overlay (non-witnessed)
              const currentStatus = vrcFlowStore.getStatus(connection.id)
              issueLogger.info(
                `[VRC Flow] Setting 'preparing-offer' (non-witnessed) | Previous status: ${currentStatus}`
              )
              vrcFlowStore.setStatus(connection.id, 'preparing-offer', false)
              try {
                await issueVrcCredential(agent, connection, myRelationshipDid, counterpartyRelationshipDid)
                issueLogger.info(`✓ Direct credential issuance complete`)
              } catch (directError) {
                const errorMessage = (directError as Error).message
                issueLogger.error(`Direct VRC issuance failed: ${errorMessage}`, directError)

                vrcFlowStore.setError(connection.id, {
                  type: 'network-error',
                  contactName: connection.theirLabel,
                  message: errorMessage,
                })
              }
            }
          }
        }
      } catch (error) {
        logger.error(`Failed to store counterparty relationshipDid: ${(error as Error).message}`, error)
      }
    }
  }
  agent.events.on(DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged, onBasicMessageStateChanged)
  agent.events.on(DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged, onBasicMessageStateChanged)
  // This app has no conversation with a person: what is left of a plain message once the handler above has had the
  // protocol ones (a person's words) is deleted as it is stored. Registered after it, and it reads the same rule.
  watchPersonMessages(agent)

  // Set up global credential state change listener for both logging and request handling
  agent.events.on(
    DidCommCredentialEventTypes.DidCommCredentialStateChanged,
    async ({ payload }: CredentialStateChangedEvent) => {
      const record = payload.credentialExchangeRecord

      // Auto-accept WitnessCredentials (user already initiated witness flow) and
      // RelationshipCards (contact card accompanying an already-accepted relationship).
      // RelationshipCredentials remain manual (user should consciously accept contact)
      if (record.state === DidCommCredentialState.OfferReceived && record.role === DidCommCredentialRole.Holder) {
        // Hold the offer out of the chat/notifications until classified: an
        // R-Card (auto-accepted plumbing) would otherwise render as an
        // actionable offer for the ~1 s getFormatData takes. Cleared below on
        // every non-R-Card path BEFORE any acceptOffer, so this in-memory
        // record is never written back over a state credo has since advanced.
        record.metadata.set('offerClassifying', { since: Date.now() })
        await agent.modules.didcomm.credentials.update(record)
        let released = false
        const release = async () => {
          if (released) return
          released = true
          record.metadata.delete('offerClassifying')
          await agent.modules.didcomm.credentials.update(record)
        }
        try {
          const vwcAutoLogger = createVrcLogger(agent, { module: 'vrc', component: 'VWCAutoAccept' })

          const formatData = await agent.modules.didcomm.credentials.getFormatData(record.id)

          // Check for JSON-LD credential (includes WitnessCredentials)
          const offer = formatData?.offer as any
          const jsonldOffer = offer?.jsonld || offer?.ldProof || offer?.dataIntegrity

          if (jsonldOffer) {
            const credential = jsonldOffer.credential

            if (credential?.type) {
              const types = Array.isArray(credential.type) ? credential.type : [credential.type]

              // Auto-accept WitnessCredentials. Pass the full credential (not
              // just its type array) so isWitnessCredential can also check
              // credentialSubject.predicate for the new VSC shape.
              // The separate `isWitnessCredential(types)`
              // call main had is redundant once the credential is passed; the
              // `types` binding stays because the RelationshipCard check below
              // still uses it.
              if (isWitnessCredential(credential)) {
                vwcAutoLogger.info(`✓ Auto-accepting WitnessCredential offer: ${record.id}`)

                await release()
                await agent.modules.didcomm.credentials.acceptOffer({
                  credentialExchangeRecordId: record.id,
                })

                vwcAutoLogger.info(`✓ WitnessCredential offer accepted automatically`)
              }

              // Auto-accept RelationshipCards (contact card VDS). Tag the exchange
              // record first so the chat UI can hide it synchronously.
              if (types.includes('RelationshipCard')) {
                vwcAutoLogger.info(`✓ Auto-accepting RelationshipCard offer: ${record.id}`)

                record.metadata.set('rcardExchange', { autoAccepted: true })
                record.metadata.delete('offerClassifying')
                released = true // the rcardExchange tag keeps it hidden for good
                await agent.modules.didcomm.credentials.update(record)

                // Let the exchange overlay narrate the card exchange (a trailing
                // "exchanging contact cards" beat) — never a completion gate.
                if (record.connectionId) {
                  vrcFlowStore.markRcardReceivePending(record.connectionId)
                }

                await agent.modules.didcomm.credentials.acceptOffer({
                  credentialExchangeRecordId: record.id,
                })

                vwcAutoLogger.info(`✓ RelationshipCard offer accepted automatically`)
              }
            }
          }
          // RelationshipCredentials remain manual - user must accept: release
          // the hold so the offer renders for them.
          await release()
        } catch (error) {
          // Log but don't fail - this is auto-accept logic. Best-effort release
          // (a no-op once an accept was attempted, see above).
          agent.config.logger.error(`[VRC] VWC/RCard auto-accept failed: ${(error as Error).message}`)
          try {
            await release()
          } catch {
            /* leave as is */
          }
        }
      }

      // Route WitnessCredentials to display in counterparty's chat
      if (record.state === DidCommCredentialState.Done && record.role === DidCommCredentialRole.Holder) {
        try {
          const vwcLogger = createVrcLogger(agent, { module: 'vrc', component: 'VWCRouting' })
          vwcLogger.debug(`Credential done | Exchange: ${record.id} | Credentials: ${record.credentials.length}`)

          // Find the W3C credential reference in the exchange record
          const w3cCredRef = record.credentials.find(
            (c: { credentialRecordType: string; credentialRecordId: string }) => c.credentialRecordType === 'w3c'
          )

          if (!w3cCredRef) {
            vwcLogger.debug(`Not a W3C credential, skipping routing check`)
            return
          }

          vwcLogger.debug(`Found W3C credential reference: ${w3cCredRef.credentialRecordId}`)

          // Get the actual W3C credential record using the credentialRecordId
          const w3cRecords = await agent.w3cCredentials.getAll()
          const w3cRecord = w3cRecords.find((r) => r.id === w3cCredRef.credentialRecordId)

          if (!w3cRecord?.encoded) {
            vwcLogger.warn(`W3C credential record not found: ${w3cCredRef.credentialRecordId}`)
            return
          }

          const credential = w3cRecord.encoded as any
          vwcLogger.debug(`Credential types: ${(credential.type || []).join(', ')}`)

          // Check if this is a WitnessCredential — pass the full credential
          // (not just its type array) so isWitnessCredential can also check
          // credentialSubject.predicate for the new VSC shape.
          if (isWitnessCredential(credential)) {
            vwcLogger.info(`✓ Detected WitnessCredential received: ${w3cRecord.id}`)

            // Extract counterparty's relationship DID from credentialSubject.id
            const counterpartyRelationshipDid = credential.credentialSubject?.id

            if (counterpartyRelationshipDid) {
              vwcLogger.info(`VWC about counterparty: ${counterpartyRelationshipDid}`)

              // Look up connection by counterparty's relationship DID
              const repository = agent.dependencyManager.resolve(RelationshipDidRepository)
              const records = await repository.findByQuery(agent.context, {
                counterpartyRelationshipDid,
              })

              const relationshipRecord = records[0]
              if (relationshipRecord?.connectionId) {
                vwcLogger.info(`Routing VWC to connection: ${relationshipRecord.connectionId}`)

                // Get witness info
                const witnessState = currentWitnessState()

                // Store routing metadata on the W3C credential record
                w3cRecord.metadata.set('witnessCredentialRouting', {
                  displayInConnectionId: relationshipRecord.connectionId,
                  witnessName: witnessState.connectedWitness?.name,
                  witnessedAt: new Date().toISOString(),
                })

                // Persist the metadata update (W3cCredentialRepository imported
                // statically at module top — a dynamic import() here failed on
                // the dev build as an on-demand Metro lazy chunk mid-witnessed
                // exchange, dropping the VWC routing metadata).
                const w3cCredentialRepository = agent.dependencyManager.resolve(W3cCredentialRepository)
                await w3cCredentialRepository.update(agent.context, w3cRecord)

                vwcLogger.info(`✓ VWC routing metadata stored for connection ${relationshipRecord.connectionId}`)

                witnessStatusStore.addStatus(relationshipRecord.connectionId, {
                  connectionId: relationshipRecord.connectionId,
                  status: 'witness-complete',
                  witnessName: witnessState.connectedWitness?.name || 'Witness',
                })

                vwcLogger.info(`✓ Witness completion status emitted for connection ${relationshipRecord.connectionId}`)

                // NOW issue the pending VRC after witness attestation is complete
                // This ensures the VRC credential offer appears at the END of the chat
                const pendingIssuance = pendingVrcIssuanceAfterWitness.get(relationshipRecord.connectionId)
                if (pendingIssuance) {
                  // Only set 'preparing-offer' status on the Inviter side (who has pending VRC to issue)
                  // The Holder does not have a pending issuance, so they shouldn't see this overlay
                  const currentStatus = vrcFlowStore.getStatus(relationshipRecord.connectionId)
                  vwcLogger.info(
                    `[VRC Flow] Setting 'preparing-offer' (after witness) | Previous status: ${currentStatus}`
                  )
                  vrcFlowStore.setStatus(relationshipRecord.connectionId, 'preparing-offer', true)

                  vwcLogger.info(
                    `Found pending VRC issuance for connection ${relationshipRecord.connectionId} - issuing now`
                  )
                  vwcLogger.info(`  Has prepared credential: ${!!pendingIssuance.credential}`)
                  try {
                    // Get the connection record
                    const connection = await agent.modules.didcomm.connections.getById(relationshipRecord.connectionId)

                    // Issue the VRC now that witness is complete
                    // Pass the prepared credential (with evidence) to avoid asking for biometrics twice
                    await issueVrcCredential(
                      agent,
                      connection,
                      pendingIssuance.myRelationshipDid,
                      pendingIssuance.counterpartyRelationshipDid,
                      pendingIssuance.credential,
                      pendingIssuance.biometricSkipped
                    )

                    vwcLogger.info(
                      `✓ VRC issued after witness completion for connection ${relationshipRecord.connectionId}`
                    )

                    // Clean up the pending issuance
                    pendingVrcIssuanceAfterWitness.delete(relationshipRecord.connectionId)
                  } catch (issuanceError) {
                    vwcLogger.error(`Failed to issue pending VRC: ${(issuanceError as Error).message}`, issuanceError)
                    // Keep the pending data for potential retry
                  }
                } else {
                  vwcLogger.debug(`No pending VRC issuance for connection ${relationshipRecord.connectionId}`)
                }
              } else {
                vwcLogger.warn(`No connection found for counterparty relationship DID: ${counterpartyRelationshipDid}`)
              }
            } else {
              vwcLogger.warn(`VWC has no credentialSubject.id - cannot route`)
            }
          }
        } catch (error) {
          // Log but don't fail - this is routing logic
          agent.config.logger.warn(`[VRC] VWC routing failed: ${(error as Error).message}`)
        }
      }

      // Only handle VRC-related credentials (check connection's OOB record for VRC goalCode)
      if (!record.connectionId) return

      try {
        const connection = await agent.modules.didcomm.connections.getById(record.connectionId)
        if (!connection.outOfBandId) return

        const outOfBandRecord = await agent.modules.didcomm.oob.findById(connection.outOfBandId)
        if (!outOfBandRecord) return

        const goalCode = outOfBandRecord.outOfBandInvitation?.goalCode
        const isVrcConnection =
          goalCode === 'relationship.credential' || goalCode === 'relationship.credential.bidirectional'

        if (!isVrcConnection) return

        // Skip RCard exchanges: they piggyback on the VRC connection but must not
        // drive the exchange-flow overlay states (offer-sent / offer-received).
        // The one signal they DO feed the overlay: the inbound card completing
        // (the peer's name becomes resolvable) ends the trailing
        // "exchanging contact cards" beat.
        if (record.metadata.get('rcardExchange')) {
          if (
            record.state === DidCommCredentialState.Done &&
            record.role === DidCommCredentialRole.Holder &&
            record.connectionId
          ) {
            vrcFlowStore.markRcardReceiveComplete(record.connectionId)
          }
          return
        }
        try {
          const formatData = await agent.modules.didcomm.credentials.getFormatData(record.id)
          const offer = (formatData?.offer as any)?.jsonld ?? (formatData?.offer as any)?.ldProof
          const offeredTypes = offer?.credential?.type
          if (Array.isArray(offeredTypes) && offeredTypes.includes('RelationshipCard')) return
        } catch (_error) {
          // Format data unavailable — treat as a regular (VRC) exchange
        }

        // Determine side based on role
        const side = record.role === DidCommCredentialRole.Holder ? 'RECEIVER' : 'INVITER'
        const credLogger = createVrcLogger(agent, { module: 'vrc', side, component: 'CredentialStateHandler' })

        credLogger.info(
          `Credential state: ${record.state} | Role: ${record.role} | Connection: ${record.connectionId} | Exchange: ${record.id}`
        )

        // NOTE: We do NOT manually call acceptRequest() here because Credo's auto-accept
        // (autoAcceptCredentials: ContentApproved) handles it automatically.
        // Manual acceptance would cause duplicate issue-credential messages.

        // Log specific state transitions and track exchange progress for overlay
        if (record.state === DidCommCredentialState.OfferReceived && record.role === DidCommCredentialRole.Holder) {
          credLogger.info(`Credential offer received for connection ${record.connectionId}`)
          credLogger.debug(`Credential exchange record ID: ${record.id}`)
          if (record.connectionId) {
            const currentStatus = vrcFlowStore.getStatus(record.connectionId)

            // Don't tear the progress dialog down while OUR OWN side is still
            // working. The witness states were guarded already, but the v4
            // ceremony also passes through 'preparing-offer' and
            // 'sharing-witness-record' — an inbound credential landing in one of
            // those hid the dialog, and the ceremony's next status brought it
            // back (the flicker seen on slower hardware, 2026-08-25). In the
            // trust-task dialect nothing here is user-actionable (the credential
            // is auto-stored), so the dialog stays until we've sent ours; legacy
            // still clears, because there the user has an offer to accept.
            const inWitnessFlow = currentStatus === 'witness-active' || currentStatus === 'witness-fallback'
            const ownDeliveryPending =
              vrcFlowStore.getDialect(record.connectionId) === 'trust-tasks' &&
              !vrcFlowStore.hasSentOfferFlag(record.connectionId)
            if (inWitnessFlow || ownDeliveryPending) {
              credLogger.info(
                `[VRC Flow] Received offer but own side still active (${currentStatus}) — keeping overlay, marking received`
              )
              vrcFlowStore.markOfferReceived(record.connectionId)
            } else {
              credLogger.info(`[VRC Flow] Setting 'offer-received' | Previous status: ${currentStatus}`)
              vrcFlowStore.setStatus(
                record.connectionId,
                'offer-received',
                vrcFlowStore.isWitnessedFlow(record.connectionId)
              )
            }
          }
        } else if (record.state === DidCommCredentialState.OfferSent && record.role === DidCommCredentialRole.Issuer) {
          credLogger.info(`Credential offer sent for connection ${record.connectionId}`)
          credLogger.debug(`Credential exchange record ID: ${record.id}`)
          if (record.connectionId) {
            const currentStatus = vrcFlowStore.getStatus(record.connectionId)
            credLogger.info(`[VRC Flow] Setting 'offer-sent' | Previous status: ${currentStatus}`)
            vrcFlowStore.setStatus(record.connectionId, 'offer-sent', vrcFlowStore.isWitnessedFlow(record.connectionId))
          }
        } else if (
          record.state === DidCommCredentialState.RequestSent &&
          record.role === DidCommCredentialRole.Holder
        ) {
          credLogger.info(`Credential request sent for exchange ${record.id}`)
        } else if (
          record.state === DidCommCredentialState.CredentialReceived &&
          record.role === DidCommCredentialRole.Holder
        ) {
          credLogger.info(`Credential received for exchange ${record.id}`)
        } else if (record.state === DidCommCredentialState.Done) {
          credLogger.info(`✓ Credential exchange completed successfully for exchange ${record.id}`)
          await logIssuedCredentialSnapshot(agent, record as any, side)
        }
      } catch (_error) {
        // Silently ignore - this is just logging
      }
    }
  )

  agent.events.on(
    DidCommConnectionEventTypes.DidCommConnectionStateChanged,
    async ({ payload }: ConnectionStateChangedEvent) => {
      const { connectionRecord } = payload

      // Set 'connecting' status at early DID exchange states for VRC connections
      // This enables the overlay to show "Establishing connection..." from the very beginning
      const earlyStates = [
        DidCommDidExchangeState.InvitationReceived,
        DidCommDidExchangeState.RequestSent,
        DidCommDidExchangeState.RequestReceived,
        DidCommDidExchangeState.ResponseSent,
        DidCommDidExchangeState.ResponseReceived,
      ]

      if (earlyStates.includes(connectionRecord.state as DidCommDidExchangeState)) {
        // Check if this is a VRC connection (not a witness connection)
        if (connectionRecord.outOfBandId) {
          try {
            const outOfBandRecord = await agent.modules.didcomm.oob.findById(connectionRecord.outOfBandId)
            if (outOfBandRecord) {
              const goalCode = outOfBandRecord.outOfBandInvitation?.goalCode
              const isVrcConnection =
                goalCode === 'relationship.credential' || goalCode === 'relationship.credential.bidirectional'

              // Only set 'connecting' for VRC peer connections, not witness connections
              const isWitnessConnection = connectionRecord.metadata?.get('witnessConnection') != null

              if (isVrcConnection && !isWitnessConnection) {
                // Check if we haven't already set a more advanced status
                const currentStatus = vrcFlowStore.getStatus(connectionRecord.id)
                if (currentStatus === 'idle') {
                  agent.config.logger.info(
                    `[VRC] Setting 'connecting' status for early DID exchange state: ${connectionRecord.state}`
                  )
                  vrcFlowStore.setStatus(connectionRecord.id, 'connecting', false)
                }
              }
            }
          } catch (error) {
            // Silently ignore - this is just for overlay status
            agent.config.logger.debug(`[VRC] Could not check OOB record for early state: ${(error as Error).message}`)
          }
        }
      }

      // Only handle completed connections for the main VRC flow
      const isCompleted = connectionRecord.state === DidCommDidExchangeState.Completed
      if (!isCompleted) return

      // Check if this is a VRC connection by fetching the OOB record
      if (!connectionRecord.outOfBandId) return

      try {
        const outOfBandRecord = await agent.modules.didcomm.oob.findById(connectionRecord.outOfBandId)
        if (!outOfBandRecord) return

        const goalCode = outOfBandRecord.outOfBandInvitation?.goalCode
        const isVrcConnection =
          goalCode === 'relationship.credential' || goalCode === 'relationship.credential.bidirectional'

        if (!isVrcConnection) {
          // DIDComm v2 has no handshake: accepting an invitation creates only OUR
          // record, and the inviter (a witness, say) learns we exist from our first
          // authenticated message. VRC invitations send the relationship DID right
          // away; any other v2 invitation we accepted gets a trust ping so the
          // inviter's connection materializes and its own follow-up (the witness
          // announcement) can reach us.
          if (connectionRecord.didcommVersion === 'v2' && outOfBandRecord.role === DidCommOutOfBandRole.Receiver) {
            try {
              await agent.modules.didcomm.connections.sendPing(connectionRecord.id, { responseRequested: false })
              agent.config.logger.info(
                `[TrustTasks:v2FirstContact] trust ping sent as first contact on v2 connection ${connectionRecord.id}`
              )
            } catch (pingError) {
              agent.config.logger.warn(
                `[TrustTasks:v2FirstContact] first-contact ping failed on ${connectionRecord.id}: ${(pingError as Error).message}`
              )
            }
          }
          return
        }

        // Determine side: If we created the OOB invitation, we're INVITER; otherwise RECEIVER
        const side = outOfBandRecord.role === DidCommOutOfBandRole.Sender ? 'INVITER' : 'RECEIVER'
        const logger = createVrcLogger(agent, { module: 'vrc', side, component: 'ConnectionHandler' })

        logger.info(`Connection completed: ${connectionRecord.id}`)
        logger.debug(`Connection OOB ID: ${connectionRecord.outOfBandId}, goalCode: ${goalCode}`)

        // Found late (the other phone acted LATE_STEP_MS or more ago): nothing goes out until both people are
        // here, or the ceremony runs on into a step the other person left long ago (IN-448, lateStep.ts).
        const waited = queueWaitMs()
        if (waited >= LATE_STEP_MS) {
          logger.info(`Connection completed ${minutesOf(waited)} min after the other phone acted: held for both people`)
          lateStepStore.hold({ connectionId: connectionRecord.id, reason: 'connected', waitedMs: waited })
          lateStepStore.defer(connectionRecord.id, () => announceRelationshipDid(agent, connectionRecord, logger))
          await keepHold(agent, connectionRecord.id, waited).catch((e: Error) =>
            logger.warn(`Could not keep the hold across a restart: ${e.message}`)
          )
          return
        }

        await announceRelationshipDid(agent, connectionRecord, logger)
        logger.debug(`Connection handler complete - credential issuance will be triggered by message handler`)
      } catch (error) {
        const side = 'RECEIVER'
        const errorLogger = createVrcLogger(agent, { module: 'vrc', side, component: 'ConnectionHandler' })
        errorLogger.error(`Failed to auto-set relationship DID: ${(error as Error).message}`, error)
      }
    }
  )

  agent.config.logger.info('[VRC] VRC connection handler setup complete (includes global credential state listener)')
}

/**
 * Create a connection invitation that will automatically issue a Verifiable Relationship Credential (VRC)
 * when the connection is established. Supports both unidirectional and bidirectional modes.
 *
 * @param agent an Agent instance
 * @param walletName the name of the wallet issuing the credential
 * @param mode 'unidirectional' or 'bidirectional' - default is bidirectional
 * @returns a connection record with invitation URL
 */
export const createRelationshipInvitation = async (
  agent: Agent | undefined,
  walletName: string,
  mode: 'unidirectional' | 'bidirectional' = 'bidirectional'
) => {
  if (!agent) {
    throw new Error('Agent not initialized')
  }

  agent.config.logger.info(`[VRC] createRelationshipInvitation called (${mode} mode)`, { walletName })

  // Create the OOB invitation with appropriate goal code
  const goalCode = mode === 'bidirectional' ? 'relationship.credential.bidirectional' : 'relationship.credential'
  agent.config.logger.info(`[VRC] Creating out-of-band invitation with goalCode: ${goalCode}`)

  // DIDComm v2: an Out-of-Band 2.0 invitation on did:peer:2, only when this phone has a
  // v2 mailbox to route it through (canMintV2Invitation, ceremony.ts says why each condition holds). Otherwise the v1
  // invitation it has always been.
  const mint = await canMintV2Invitation(agent)
  // A v2 invitation is minted through this phone's mailbox, on a fresh contact DID that names it
  // (trust-tasks/module/walletMailbox.ts). Credo's v2 create reads it as `ourDid`, which its public config type does
  // not declare, so the config is a typed variable rather than a literal. v2 only once that DID exists: a mailbox
  // closed in between leaves nothing for a v2 invitation to name, and the invitation is v1. No routing for either:
  // v1 keeps the default mediator exactly as before.
  const { mintContactDid, walletMailboxOf } =
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
    require('../trust-tasks/module/walletMailbox') as typeof import('../trust-tasks/module/walletMailbox')
  const mailbox = mint.v2 ? walletMailboxOf(agent) : undefined
  const ourDid = mailbox ? await mintContactDid(agent, mailbox) : undefined
  const didCommVersion = ourDid ? ('v2' as const) : ('v1' as const)
  if (didCommVersion === 'v1')
    agent.config.logger.info(`[VRC] minting a v1 invitation: ${mint.v2 ? 'the mailbox closed' : mint.why}`)
  else agent.config.logger.info("[VRC] creating an out-of-band/2.0 invitation through this phone's mailbox")
  const invitationConfig: CreateOutOfBandInvitationConfig & { ourDid?: string } = {
    didCommVersion,
    routing: undefined,
    ...(ourDid ? { ourDid } : {}),
    label: walletName,
    goalCode,
    goal:
      mode === 'bidirectional'
        ? 'Establish connection and exchange relationship credentials'
        : 'Establish connection and issue relationship credential',
  }
  const record = await agent.modules.didcomm.oob.createInvitation(invitationConfig)

  if (!record) {
    throw new Error('Could not create relationship invitation')
  }

  agent.config.logger.info(`[VRC] OOB invitation created successfully - Record ID: ${record.id}`)

  const invitationUrl = record.outOfBandInvitation.toUrl({ domain })
  agent.config.logger.info(`[VRC] Invitation URL generated`)
  agent.config.logger.info('[VRC] createRelationshipInvitation completed successfully')

  return {
    record,
    invitation: record.outOfBandInvitation,
    invitationUrl,
  }
}
