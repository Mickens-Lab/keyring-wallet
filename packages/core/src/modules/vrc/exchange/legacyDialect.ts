/**
 * The relationship DID announcement as it is received (`vrc:relationshipDid:… vrc:rceVersion:N`, a basic message every
 * peer sends), and the legacy dialect it starts for a peer below RCE v4: the counterparty's relationship DID stored,
 * then the VRC offered over issue-credential, directly or after the legacy witness. A v4 peer's announcement opens
 * the Trust Task exchange instead (trust-tasks/ceremony.ts, maybeOpenRelationshipExchange).
 *
 * Moved here from vrc-manager.ts (setupVrcConnectionHandler's basic-message handler) unchanged.
 *
 * @module vrc/exchange/legacyDialect
 */
import { Agent } from '@credo-ts/core'
import { DidCommOutOfBandRole } from '@credo-ts/didcomm'
import type { DidCommBasicMessageRecord } from '@credo-ts/didcomm'

import { exchangeStateFor, registeredForExchange } from './agentState'
import { getExchangeHost } from './host'
import { issueVrcCredential } from './legacyOffer'
import { currentWitnessState, parseLegacyRelationshipAnnouncement, RCE_PROTOCOL_VERSION } from './relationship'
import { storeVrcForWitnessedExchange, witnessedVRCManager } from './witnessLegacy'
import { RelationshipDidRepository } from '../repositories/RelationshipDidRepository'
import { createVrcLogger } from '../vrc-logging'
import { witnessStatusStore, vrcFlowStore } from '../witnessStatusStore'
import { lateStepStore } from '../lateStep'
import { maybeOpenRelationshipExchange } from '../../trust-tasks/ceremony'

const WITNESS_BACKGROUND_TIMEOUT_MS = 15000 // 15 seconds — if no session-challenge arrives, counterparty is not on the witness

/**
 * A received basic message, read as the relationship DID announcement: anything without the marker is left alone.
 */
export async function handleLegacyRelationshipAnnouncement(
  agent: Agent,
  record: DidCommBasicMessageRecord,
  content: string
): Promise<void> {
  // This agent's own exchange state (./agentState.ts): the same maps for the same agent, every time.
  const { sessionChallengeTimeouts, pendingWitnessedVrcs, pendingVrcIssuanceAfterWitness } = exchangeStateFor(agent)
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
          const witnessState = currentWitnessState(agent)

          // CRITICAL: Validate witness connection before using it
          // This prevents using stale connection IDs from a previous witness session
          let isWitnessValid = false
          const witnessValidationCallback = registeredForExchange('witnessValidation', agent)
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

            getExchangeHost(agent).notify({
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
            await getExchangeHost(agent).preferences()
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
            issueLogger.info(`v4 pair — witness ceremony rides the trust-task session; legacy witness flow stands down`)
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
            issueLogger.info(`[VRC Flow] Setting 'preparing-offer' (non-witnessed) | Previous status: ${currentStatus}`)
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
