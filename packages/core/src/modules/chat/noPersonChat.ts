/**
 * This fork has no conversation with a person. A phone on another Keyring build can still write to one of this
 * phone's contacts, so what arrives is turned away here and never kept.
 *
 * 0. The relationship handshake says RCE v5, not v6 (`RCE_PROTOCOL_VERSION` in vrc/vrc-manager.ts): a new contact on
 *    a build with chat never takes this phone for one that speaks chat, and sends plain BasicMessages from the start.
 *    The rest is for a contact that learned v6 from an earlier build of this app, and for those plain messages.
 * 1. `keyring/chat/1.0` events and the chat capability notice are not handled: no handler is registered for either
 *    type, so the DIDComm dispatcher answers each with its generic "message type is not supported" problem report,
 *    threaded to the message's id. That is what a build from before chat answers, and a build with chat reads it as
 *    "this contact does not speak chat": it stops sending chat events to this phone, sends the words again as a plain
 *    BasicMessage, and sends plain ones from then on (`receiveChatProblemReport` in notice.ts, on that phone).
 * 2. A plain BasicMessage from a person is deleted as soon as it is stored. BasicMessages stay as a transport: the
 *    relationship exchange, the witness and the late-step checks travel as them, and those are told apart by the one
 *    rule every other reader uses (`isProtocolMessage`: a JSON payload with a type, or a `vrc:` line). Only what that
 *    rule calls chat is deleted.
 * 3. A generic problem report gets a handler that does nothing. Without one the dispatcher treats the report itself
 *    as an unsupported message; the handler this replaces (notice.ts) also resent a refused message of this phone's
 *    as plain text, and this phone sends no message to a person.
 *
 * The person is told nothing and neither is the sender: nothing is shown, and no reply is written. What the phone
 * already holds from before (earlier chats) is not touched here.
 *
 * An agent's chat is not DIDComm chat: it travels over the agent's own carrier and is stored by the agents' code, so
 * none of this reaches it.
 *
 * @module chat/noPersonChat
 */
import type { Agent } from '@credo-ts/core'
import {
  DidCommBasicMessageEventTypes,
  DidCommBasicMessageRole,
  DidCommMessageHandlerRegistry,
  DidCommProblemReportMessage,
  type DidCommBasicMessageRecord,
} from '@credo-ts/didcomm'

import { isProtocolMessage } from '../../utils/protocolMessage'

const LOG_PREFIX = '[Chat:none]'

/** What was done with one stored BasicMessage, for tests and logs. */
export type PersonMessageVerdict = 'kept-sent' | 'kept-protocol' | 'discarded' | 'already-gone' | 'not-deleted'

/**
 * A stored BasicMessage: deleted when it is a person's (received, and not protocol traffic), left alone otherwise.
 * Never throws: a message that could not be deleted is logged by kind and stays.
 */
export async function discardPersonMessage(
  agent: Agent,
  record: Pick<DidCommBasicMessageRecord, 'id' | 'role' | 'content'>
): Promise<PersonMessageVerdict> {
  if (record.role !== DidCommBasicMessageRole.Receiver) return 'kept-sent'
  if (isProtocolMessage(record.content)) return 'kept-protocol'
  try {
    await agent.modules.didcomm.basicMessages.deleteById(record.id)
  } catch (error) {
    // The same event can come twice for one record (stored, then updated): the second finds it gone.
    if ((error as Error | undefined)?.name === 'RecordNotFoundError') return 'already-gone'
    // The kind only: an error's words can carry the record.
    agent.config.logger.warn(
      `${LOG_PREFIX} a message from a person was not deleted (${(error as Error | undefined)?.name ?? 'error'})`
    )
    return 'not-deleted'
  }
  // No connection, no words: only that it happened.
  agent.config.logger.info(`${LOG_PREFIX} a message from a person was discarded: this app has no conversations`)
  return 'discarded'
}

/**
 * The handler half (points 1 and 3 of the module's description). Called once after agent initialization, where the
 * chat handlers were registered before; registration is an explicit call, never an import side effect.
 */
export function setupNoPersonChat(agent: Agent): void {
  const registry = agent.dependencyManager.container.resolve(DidCommMessageHandlerRegistry)
  registry.registerMessageHandler({
    supportedMessages: [DidCommProblemReportMessage],
    handle: async () => undefined,
  })
}

/**
 * The stored-message half (point 2): delete a person's plain message as it is stored, on v1 and v2 connections (Credo
 * emits a separate event for each, with the same payload). Called once where the relationship exchange starts its own
 * listener for the same two events (`setupVrcConnectionHandler`), so the two readers of a plain message sit together.
 */
export function watchPersonMessages(agent: Agent): void {
  const onStored = ({ payload }: { payload: { basicMessageRecord: DidCommBasicMessageRecord } }) =>
    void discardPersonMessage(agent, payload.basicMessageRecord)
  agent.events.on(DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged, onStored as never)
  agent.events.on(DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged, onStored as never)
}
