/**
 * The relationship exchange's connection side: the connection-state listener (the overlay's "connecting" from the
 * first DID-exchange state, and on a completed VRC connection the relationship DID announced, or held for both
 * people when the connection was found late, lateStep.ts), the announcement itself, and the holds restored after
 * a restart.
 *
 * Moved here from vrc-manager.ts (setupVrcConnectionHandler and its helpers) unchanged; setupVrcConnectionHandler
 * registers the listener and runs the restore.
 *
 * @module vrc/exchange/connectionEvents
 */
import { Agent } from '@credo-ts/core'
import { DidCommDidExchangeState, DidCommOutOfBandRole } from '@credo-ts/didcomm'
import type {
  DidCommConnectionRecord,
  DidCommConnectionStateChangedEvent as ConnectionStateChangedEvent,
} from '@credo-ts/didcomm'

import { getOrCreateRelationshipDid, RCE_PROTOCOL_VERSION, setRelationshipDidOnConnection } from './relationship'
import { createVrcLogger } from '../vrc-logging'
import { prepareHardwareKeyForSigning } from '../vrc-hardware-signing'
import { vrcFlowStore } from '../witnessStatusStore'
import {
  isLiveHold,
  keepHold,
  type KeptHold,
  LATE_HOLD_METADATA_KEY,
  LATE_STEP_MS,
  lateStepStore,
  minutesOf,
  queueWaitMs,
} from '../lateStep'
import { deliverAfterAcceptance } from '../../trust-tasks/ceremony'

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
export async function restoreLateHolds(agent: Agent): Promise<void> {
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

/** The listener for DidCommConnectionStateChanged, for `agent`. */
export function connectionStateListener(agent: Agent) {
  return async ({ payload }: ConnectionStateChangedEvent) => {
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
}
