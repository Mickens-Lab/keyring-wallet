/**
 * A person's message raises no in-app toast: this fork has no conversation with a person to open, so the notifier
 * toasts only for an agent's chat (InAppMessageNotifier.tsx). Run on one event bus with the real notifier mounted:
 * a received BasicMessage, and a keyring/chat message the real inbound handler stores on a contact's connection,
 * both show nothing.
 *
 * The control is the same kind of stored event on an agent's chat, which does toast: the notifier is mounted and
 * listening on this bus, so the silence above is its decision and not a notifier that hears nothing. What is left of
 * the preview rule (a message that may disappear never shows its text, rich-messaging-plan.md §4.6) is pinned on the
 * agent's chat, the only chat that toasts.
 */
import { useAgent } from '@bifold/react-hooks'
import { EventEmitter, InjectionSymbols } from '@credo-ts/core'
import {
  DidCommBasicMessageEventTypes,
  DidCommBasicMessageRecord,
  DidCommBasicMessageRole,
  DidCommMessageHandlerRegistry,
} from '@credo-ts/didcomm'
import { act, render } from '@testing-library/react-native'
import React from 'react'
import Toast from 'react-native-toast-message'

import InAppMessageNotifier from '../../src/components/InAppMessageNotifier'
import { CHAT_PROFILE } from '../../src/modules/chat/chatEvent'
import { receiveChatEventMessage } from '../../src/modules/chat/inbound'
import { ChatEventMessage } from '../../src/modules/chat/messages/ChatEventMessage'
import { ChatEventRecord } from '../../src/modules/chat/records/ChatEventRecord'
import { setAgentConnectEnabled } from '../../src/modules/connected-agents/agentConnectFlag'
import { agentChatConnectionId } from '../../src/modules/connected-agents/chat/chatIdentity'
import { AgentConnectionStore } from '../../src/modules/connected-agents/store'
import { agentRecord } from '../../src/modules/connected-agents/testing/fixtures'
import { setActiveChatConnectionId } from '../../src/utils/activeChatTracker'
import { memoryGenericRecords } from '../modules/vrc/fixtures/memoryGenericRecords'

type Listener = (event: { type: string; payload: unknown }) => void
const listeners = new Map<string, Set<Listener>>()
const bus = {
  emit: (_ctx: unknown, event: { type: string; payload: unknown }) =>
    listeners.get(event.type)?.forEach((listener) => listener(event)),
  on: (type: string, listener: Listener) => listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
  off: (type: string, listener: Listener) => listeners.get(type)?.delete(listener),
}

let stored: ChatEventRecord[] = []
let unreadable = false
const storage = {
  save: async (_ctx: unknown, record: ChatEventRecord) => void stored.push(record),
  findByQuery: async (_ctx: unknown, _cls: unknown, query: Record<string, string>) => {
    if (unreadable) throw new Error('storage unavailable')
    return stored.filter((r) =>
      Object.entries(query).every(([k, v]) => (r.getTags() as unknown as Record<string, unknown>)[k] === v)
    )
  },
}
const registrations = new Map<unknown, { useFactory: (c: unknown) => unknown }>()
const singletons = new Map<unknown, unknown>([
  [InjectionSymbols.StorageService, storage],
  [EventEmitter, bus],
  [DidCommMessageHandlerRegistry, { registerMessageHandler: () => undefined }],
])
const container = {
  isRegistered: (token: unknown) => registrations.has(token) || singletons.has(token),
  register: (token: unknown, provider: { useFactory: (c: unknown) => unknown }) => registrations.set(token, provider),
  resolve: (token: unknown): unknown => {
    if (singletons.has(token)) return singletons.get(token)
    const registration = registrations.get(token)
    if (!registration) throw new Error(`cannot resolve ${String(token)}`)
    const instance = registration.useFactory(container)
    singletons.set(token, instance)
    return instance
  },
}
let agent: Record<string, unknown>

// A person's DIDComm connection, and an agent's chat (`agent-chat:<record id>`, chatIdentity.ts).
const CONTACT = 'conn-1'
const AGENT_ID = 'did:key:z6MkScout'
const AGENT_CHAT = agentChatConnectionId(AGENT_ID)

let n = 0
// Event ids claim a time at the epoch: jestSetup pins Date.now to 2024-01-01, and an event whose id claims more
// than a day past it is refused as from the future (#579).
const eventId = () => `0000000000${String(++n).padStart(16, '0')}`
/** A keyring/chat event from the contact, through the real inbound handler, which stores it and emits on the bus. */
const arrivesFromContact = (event: Record<string, unknown>) =>
  receiveChatEventMessage(agent as never, {
    message: new ChatEventMessage({ event: { profile: CHAT_PROFILE, eventId: eventId(), ...event } as never }),
    connection: { id: CONTACT } as never,
    senderKey: {},
  })
/** A stored chat event, saved as the repository saves one: on the bus, for whoever listens. */
const saved = (connectionId: string, props: Partial<ConstructorParameters<typeof ChatEventRecord>[0]> = {}) => {
  const record = new ChatEventRecord({
    connectionId,
    role: 'received',
    eventId: eventId(),
    eventType: 'message',
    content: { format: 'text/plain', text: 'see you at noon' },
    ...props,
  })
  stored.push(record)
  bus.emit(agent.context, { type: 'RecordSaved', payload: { record } })
  return record
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
const toasted = () => (Toast.show as jest.Mock).mock.calls.map(([options]) => options)

beforeEach(async () => {
  jest.clearAllMocks()
  jest.spyOn(Toast, 'show').mockImplementation(() => undefined)
  agent = {
    context: {},
    events: bus,
    genericRecords: memoryGenericRecords(),
    config: { logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() } },
    dependencyManager: { container, resolve: container.resolve },
    // A contact the old notifier would have named: were a person's message toasted again, it would find a name.
    modules: { didcomm: { connections: { findById: async () => ({ id: CONTACT, theirLabel: 'Ana' }) } } },
    w3cCredentials: { getAll: async () => [] },
  }
  ;(useAgent as jest.Mock).mockReturnValue({ agent })
  await new AgentConnectionStore(agent as never).put(agentRecord({ id: AGENT_ID, agentDid: AGENT_ID, name: 'Scout' }))
  stored = []
  unreadable = false
  setActiveChatConnectionId(undefined)
  setAgentConnectEnabled(true)
  render(<InAppMessageNotifier />)
})
afterEach(() => {
  setAgentConnectEnabled(false)
  listeners.clear()
})

describe("a person's message: no toast", () => {
  test.each([
    ['DIDComm v1', DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged],
    ['DIDComm v2', DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged],
  ])('a received BasicMessage from a contact (%s)', async (_label, type) => {
    const record = new DidCommBasicMessageRecord({
      connectionId: CONTACT,
      role: DidCommBasicMessageRole.Receiver,
      content: 'see you at noon',
      sentTime: new Date().toISOString(),
    })
    bus.emit(agent.context, { type, payload: { basicMessageRecord: record } })
    await settle()
    expect(Toast.show).not.toHaveBeenCalled()
  })

  test("a received keyring/chat message on a contact's connection, stored by the real inbound handler", async () => {
    expect(
      await arrivesFromContact({ type: 'message', content: { format: 'text/plain', text: 'see you at noon' } })
    ).toBe('stored')
    await settle()
    // It was stored and said so on this bus (the notifier heard it): the silence is the notifier's.
    expect(stored.map((record) => [record.connectionId, record.role, record.eventType])).toEqual([
      [CONTACT, 'received', 'message'],
    ])
    expect(Toast.show).not.toHaveBeenCalled()
  })

  test("CONTROL: the same stored event on an agent's chat does toast, and only that one", async () => {
    saved(CONTACT)
    saved(AGENT_CHAT)
    await settle()
    expect(toasted()).toEqual([expect.objectContaining({ text1: 'Scout', text2: 'see you at noon' })])
  })
})

describe("the agent's chat: what a toast may show", () => {
  test('sent with a timer: "New message", and its text nowhere in the toast', async () => {
    saved(AGENT_CHAT, { content: { format: 'text/plain', text: 'the door code is 4512' }, expiresIn: 3600 })
    await settle()
    expect(toasted()).toEqual([expect.objectContaining({ text1: 'Scout', text2: 'Chat.NewMessage' })])
    expect(JSON.stringify(toasted())).not.toContain('4512')
  })

  test("the chat's records cannot be read: never the text", async () => {
    unreadable = true
    saved(AGENT_CHAT, { content: { format: 'text/plain', text: 'the door code is 4512' } })
    await settle()
    expect(toasted()).toEqual([expect.objectContaining({ text2: 'Chat.NewMessage' })])
    expect(JSON.stringify(toasted())).not.toContain('4512')
  })

  test('never for a reaction, nor for what this phone sent', async () => {
    saved(AGENT_CHAT, { eventType: 'reaction', content: undefined })
    saved(AGENT_CHAT, { role: 'sent' })
    await settle()
    expect(Toast.show).not.toHaveBeenCalled()
  })
})
