import { Agent } from '@credo-ts/core'
import {
  DidCommBasicMessageEventTypes,
  DidCommBasicMessageRecord,
  DidCommBasicMessageRole,
  DidCommConnectionEventTypes,
  DidCommCredentialEventTypes,
  DidCommEventTypes,
} from '@credo-ts/didcomm'
import type { CreateOutOfBandInvitationConfig } from '@credo-ts/didcomm'

// First among the local imports: this file re-exports from it, and a module cycle through the imports after it (the UI
// hub) can read those re-exports while this file is still loading.
import { isExchangeHostInstalled } from './exchange/host'
import { registerForExchange } from './exchange/agentState'
import type { WitnessAnnouncement, WitnessNotificationCallback } from './exchange/agentState'
// The relationship helpers moved to ./exchange/relationship (no React, no UI); re-exported here for existing callers.
// Here, where this file's import from it was, so it still loads third, before the UI hub (the comment above).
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
import { domain } from '../../constants'
import { handleWitnessProtocolMessage } from './exchange/witnessLegacy'
import type { WitnessSession } from './context/WitnessConnectionProvider'
import { handleLateStepMessage, lateStepMessageOf, noteQueueStatus } from './lateStep'
import { watchPersonMessages } from '../agent-chat/noPersonChat'
import { canMintV2Invitation, resumeInterruptedExchanges } from '../trust-tasks/ceremony'
import { connectionStateListener, restoreLateHolds } from './exchange/connectionEvents'
import { credentialStateListener } from './exchange/credentialEvents'
import { handleLegacyRelationshipAnnouncement } from './exchange/legacyDialect'

// The exchange's state between messages (offers started, VRCs waiting on a witness, session-challenge timeouts) is the
// agent's own: exchangeStateFor(agent), ./exchange/agentState.ts. So are the witness callbacks registered below, when
// registered for one agent; registered with no agent, they are the process default every agent reads.

/**
 * Register callback for witness session updates
 * Called by WitnessConnectionProvider to receive session-challenge messages
 *
 * @param callback Function to call when session-challenge is received
 * @param agent The agent it is for; none: the process default
 */
export function registerWitnessSessionCallback(callback: (session: WitnessSession) => void, agent?: Agent): void {
  registerForExchange('witnessSession', callback, agent)
}

/**
 * Register callback for witness notifications
 * Called by app to show toast notifications for witness events
 *
 * @param callback Function to call when witness notification should be shown
 * @param agent The agent it is for; none: the process default
 */
export function registerWitnessNotificationCallback(callback: WitnessNotificationCallback, agent?: Agent): void {
  registerForExchange('witnessNotification', callback, agent)
}

/**
 * Register callback for witness connection detection
 * Called by WitnessConnectionProvider to be notified when a witness announces itself
 *
 * @param callback Function to call when witness-announcement is received
 * @param agent The agent it is for; none: the process default
 */
export function registerWitnessConnectionDetectedCallback(
  callback: (connectionId: string, announcement: WitnessAnnouncement) => void,
  agent?: Agent
): void {
  registerForExchange('witnessConnectionDetected', callback, agent)
}

/**
 * Register callback for validating witness connection
 * Called by WitnessConnectionProvider to allow vrc-manager to validate witness before use
 *
 * @param callback Function to call to validate witness connection
 * @param agent The agent it is for; none: the process default
 */
export function registerWitnessValidationCallback(callback: () => Promise<boolean>, agent?: Agent): void {
  registerForExchange('witnessValidation', callback, agent)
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
  if (!isExchangeHostInstalled(agent)) {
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
        // The witness protocol's own messages (./exchange/witnessLegacy.ts): one handled there is not shown in chat.
        if ((await handleWitnessProtocolMessage(agent, record, parsed)) !== 'not-handled') return
      }
    } catch (_error) {
      // Not a JSON message, continue to VRC relationshipDid handling
    }

    // The relationship DID announcement, and the legacy dialect it starts (./exchange/legacyDialect.ts).
    await handleLegacyRelationshipAnnouncement(agent, record, content)
  }
  agent.events.on(DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged, onBasicMessageStateChanged)
  agent.events.on(DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged, onBasicMessageStateChanged)
  // This app has no conversation with a person: what is left of a plain message once the handler above has had the
  // protocol ones (a person's words) is deleted as it is stored. Registered after it, and it reads the same rule.
  watchPersonMessages(agent)

  // Set up global credential state change listener for both logging and request handling
  agent.events.on(DidCommCredentialEventTypes.DidCommCredentialStateChanged, credentialStateListener(agent))

  agent.events.on(DidCommConnectionEventTypes.DidCommConnectionStateChanged, connectionStateListener(agent))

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
