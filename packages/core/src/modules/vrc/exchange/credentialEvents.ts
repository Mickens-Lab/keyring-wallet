/**
 * The relationship exchange's credential-state listener: it auto-accepts a WitnessCredential or RelationshipCard
 * offer, routes a received WitnessCredential to its conversation and issues the VRC that waited on it, and moves
 * the exchange overlay on a VRC connection's offer states.
 *
 * Moved here from vrc-manager.ts (setupVrcConnectionHandler) unchanged; setupVrcConnectionHandler registers it.
 *
 * @module vrc/exchange/credentialEvents
 */
import { Agent, W3cCredentialRepository } from '@credo-ts/core'
import { DidCommCredentialRole, DidCommCredentialState } from '@credo-ts/didcomm'
import type { DidCommCredentialStateChangedEvent as CredentialStateChangedEvent } from '@credo-ts/didcomm'

import { exchangeStateFor } from './agentState'
import { issueVrcCredential } from './legacyOffer'
import { currentWitnessState } from './relationship'
import { isWitnessCredential } from '../credentialTypes'
import { RelationshipDidRepository } from '../repositories/RelationshipDidRepository'
import { logIssuedVrcJson } from '../vrc-credential-log'
import { createVrcLogger } from '../vrc-logging'
import { witnessStatusStore, vrcFlowStore } from '../witnessStatusStore'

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

/** The listener for DidCommCredentialStateChanged, for `agent`. */
export function credentialStateListener(agent: Agent) {
  // This agent's own exchange state (./agentState.ts): the same maps for the same agent, every time.
  const { pendingVrcIssuanceAfterWitness } = exchangeStateFor(agent)
  return async ({ payload }: CredentialStateChangedEvent) => {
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
              const witnessState = currentWitnessState(agent)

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
      } else if (record.state === DidCommCredentialState.RequestSent && record.role === DidCommCredentialRole.Holder) {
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
}
