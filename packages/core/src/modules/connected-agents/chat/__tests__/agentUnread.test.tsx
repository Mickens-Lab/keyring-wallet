/**
 * Unread messages from the owner's agents, for the agent's row in Contacts and the count on the Contacts tab: only
 * agents the Contacts list shows count, only received messages not yet seen, and never a person's message, which has
 * no row and no conversation to clear it.
 */
import { renderHook, waitFor } from '@testing-library/react-native'

import {
  addExcludedNotificationConnectionId,
  clearExcludedNotificationConnectionIds,
} from '../../../../hooks/notifications'
import { ChatEventRecord } from '../../../agent-chat/records/ChatEventRecord'
import { setChatEventSeen } from '../../../agent-chat/seen'
import { setAgentConnectEnabled } from '../../agentConnectFlag'
import type { AgentConnection } from '../../types'
import { agentUnread, contactsTabBadge, useAgentUnread } from '../agentUnread'
import { agentChatConnectionId } from '../chatIdentity'

jest.mock('@bifold/credo-tsp-adapter', () => ({}))
const mockAgent = { id: 'the wallet agent' }
jest.mock('@bifold/react-hooks', () => ({ useAgent: () => ({ agent: mockAgent }) }))
let mockEvents: Map<string, ChatEventRecord[]> | undefined
jest.mock('../../../agent-chat/chatEventsStore', () => ({ useAllChatEvents: () => mockEvents }))
let mockRecords: AgentConnection[] = []
const mockList = jest.fn(async () => mockRecords)
jest.mock('../../store', () => ({
  AgentConnectionStore: class {
    list = () => mockList()
  },
}))

const NOW = Date.parse('2026-12-20T12:00:00.000Z')
const record = (id: string, over: Partial<AgentConnection> = {}): AgentConnection =>
  ({ id, name: id, handle: id, state: 'active', grantType: 'persistent', ...over }) as AgentConnection

let nextId = 0
const message = (connectionId: string, role: 'sent' | 'received', seen = false) => {
  const event = new ChatEventRecord({
    connectionId,
    role,
    eventId: `e-${++nextId}`,
    eventType: 'message',
    content: { format: 'text/plain', text: 'hello' },
  })
  if (seen) setChatEventSeen(event, new Date(NOW).toISOString())
  return event
}
const reaction = (connectionId: string) =>
  new ChatEventRecord({
    connectionId,
    role: 'received',
    eventId: `e-${++nextId}`,
    eventType: 'reaction',
    target: 'x',
    emoji: '👍',
  })
const chatOf = (id: string) => agentChatConnectionId(id)

beforeEach(() => {
  clearExcludedNotificationConnectionIds()
  mockEvents = undefined
  mockRecords = []
  mockList.mockClear()
  setAgentConnectEnabled(true)
})
afterAll(() => {
  clearExcludedNotificationConnectionIds()
  setAgentConnectEnabled(false)
})

describe('the count', () => {
  test('received and not yet seen, in the chat of an agent Contacts lists; never what was sent, seen, or a reaction', () => {
    const events = new Map([
      [
        chatOf('bea'),
        [
          message(chatOf('bea'), 'received'),
          message(chatOf('bea'), 'received'),
          message(chatOf('bea'), 'received', true),
          message(chatOf('bea'), 'sent'),
          reaction(chatOf('bea')),
        ],
      ],
      [chatOf('cy'), [message(chatOf('cy'), 'received')]],
    ])
    expect(agentUnread([record('bea'), record('cy')], events, NOW)).toEqual({ byAgent: { bea: 2, cy: 1 }, total: 3 })
  })

  // The control is the case above: a listed agent's unread message counts.
  test('an agent with no row in Contacts counts for nothing, so the tab never carries a count no row can clear', () => {
    const records = [
      record('revoked', { state: 'revoked' }),
      record('pairing', { state: 'pairing' }),
      record('expired', { grantType: 'temporary', expiresAt: new Date(NOW - 1000).toISOString() }),
      record('ended', { entryGoneAt: new Date(NOW - 1000).toISOString() } as Partial<AgentConnection>),
      record('listed'),
    ]
    const events = new Map(records.map((r) => [chatOf(r.id), [message(chatOf(r.id), 'received')]]))
    expect(agentUnread(records, events, NOW)).toEqual({ byAgent: { listed: 1 }, total: 1 })
  })

  test("a person's message is never counted: it has no row and no conversation", () => {
    const events = new Map([
      ['conn-sam', [message('conn-sam', 'received'), message('conn-sam', 'received')]],
      [chatOf('bea'), [message(chatOf('bea'), 'received')]],
    ])
    expect(agentUnread([record('bea')], events, NOW)).toEqual({ byAgent: { bea: 1 }, total: 1 })
  })

  test("an agent's chat is read by the connection its record names, when it names one", () => {
    const events = new Map([['agent-chat:older-id', [message('agent-chat:older-id', 'received')]]])
    expect(agentUnread([record('bea', { chatConnectionId: 'agent-chat:older-id' })], events, NOW).byAgent).toEqual({
      bea: 1,
    })
  })

  test('a chat left out of notifications is not counted (control: let back in, it is)', () => {
    const events = new Map([[chatOf('bea'), [message(chatOf('bea'), 'received')]]])
    addExcludedNotificationConnectionId(chatOf('bea'))
    expect(agentUnread([record('bea')], events, NOW).total).toBe(0)
    clearExcludedNotificationConnectionIds()
    expect(agentUnread([record('bea')], events, NOW).total).toBe(1)
  })

  test('before the chats are read, and with nothing unread, the count is zero', () => {
    expect(agentUnread([record('bea')], undefined, NOW)).toEqual({ byAgent: {}, total: 0 })
    expect(agentUnread([record('bea')], new Map(), NOW)).toEqual({ byAgent: {}, total: 0 })
  })
})

describe('the count, kept current', () => {
  test("reads the agents' records and counts their chats", async () => {
    mockRecords = [record('bea')]
    mockEvents = new Map([[chatOf('bea'), [message(chatOf('bea'), 'received')]]])
    const hook = renderHook(() => useAgentUnread())
    await waitFor(() => expect(hook.result.current).toEqual({ byAgent: { bea: 1 }, total: 1 }))
  })

  test('the records are read again when the stored chat events change', async () => {
    mockRecords = []
    mockEvents = new Map()
    const hook = renderHook(() => useAgentUnread())
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(1))
    expect(hook.result.current.total).toBe(0)

    // An agent connected since, and its first message arrives.
    mockRecords = [record('bea')]
    mockEvents = new Map([[chatOf('bea'), [message(chatOf('bea'), 'received')]]])
    hook.rerender({})
    await waitFor(() => expect(hook.result.current.total).toBe(1))
    expect(mockList).toHaveBeenCalledTimes(2)
  })

  test('with agent connect off nothing is read and nothing is counted (control: the first case above)', async () => {
    setAgentConnectEnabled(false)
    mockRecords = [record('bea')]
    mockEvents = new Map([[chatOf('bea'), [message(chatOf('bea'), 'received')]]])
    const hook = renderHook(() => useAgentUnread())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(hook.result.current).toEqual({ byAgent: {}, total: 0 })
    expect(mockList).not.toHaveBeenCalled()
  })
})

describe('the Contacts tab', () => {
  const t = (key: string, options?: Record<string, unknown>) => (options ? `${key}(${options.count})` : key)
  test('carries the count, and says so; with nothing unread it has no badge', () => {
    expect(contactsTabBadge(0, t)).toEqual({ badge: undefined, label: 'TabStack.Contacts' })
    expect(contactsTabBadge(2, t)).toEqual({ badge: 2, label: 'TabStack.Contacts, MessagesList.Unread(2)' })
  })
})
