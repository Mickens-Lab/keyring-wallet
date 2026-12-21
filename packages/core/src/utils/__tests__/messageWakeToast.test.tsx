/**
 * A tapped message notification, and the in-app message toast
 * (InAppMessageNotifier): a message that lands while the tap is being resolved
 * waits for it, and is not toasted when its chat is the open one once the tap
 * has settled; a message for another chat still is. Before, the toast fired
 * before the tap had settled, so the person saw a toast on top of the
 * notification they had just tapped.
 *
 * Only an agent's chat toasts in this fork, so the chats here are agents'
 * (`agent-chat:<record id>`); a person's message is silent before, during and
 * after a tap.
 */
import { RepositoryEventTypes } from '@credo-ts/core'
import { useAgent } from '@bifold/react-hooks'
import { act, render } from '@testing-library/react-native'
import React from 'react'
import Toast from 'react-native-toast-message'

import { memoryGenericRecords } from '../../../__tests__/modules/vrc/fixtures/memoryGenericRecords'
import InAppMessageNotifier from '../../components/InAppMessageNotifier'
import { ChatEventRecord } from '../../modules/agent-chat/records/ChatEventRecord'
import { setAgentConnectEnabled } from '../../modules/connected-agents/agentConnectFlag'
import { agentChatConnectionId } from '../../modules/connected-agents/chat/chatIdentity'
import { AgentConnectionStore } from '../../modules/connected-agents/store'
import { agentRecord } from '../../modules/connected-agents/testing/fixtures'
import { setActiveChatConnectionId } from '../activeChatTracker'
import { messageWakeHold, openMessageWake, type MessageWakeDeps } from '../messageWake'

jest.mock('@bifold/credo-tsp-adapter', () => ({}))
jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn(), hide: jest.fn() } }))

type Handler = (event: { payload: { record?: unknown } }) => Promise<void>
const handlers: { type: string; handler: Handler }[] = []
let agent: Record<string, unknown>
// Two agents' chats, each named by its agent's record; and a person's connection, which has no chat.
const BOB = agentChatConnectionId('did:key:z6MkBob')
const ADA = agentChatConnectionId('did:key:z6MkAda')
const PERSON = 'conn-cal'
/** A received keyring/chat message, stored: only the handlers for RecordSaved hear it, as in Credo. */
let chatEvents = 0
const deliverChat = async (connectionId: string, text: string) => {
  const record = new ChatEventRecord({
    connectionId,
    role: 'received',
    eventId: `0000000000${String(++chatEvents).padStart(16, '0')}`,
    eventType: 'message',
    content: { format: 'text/plain', text },
  })
  for (const { type, handler } of [...handlers])
    if (type === RepositoryEventTypes.RecordSaved) await handler({ payload: { record } })
}
const flush = () => new Promise((resolve) => setImmediate(resolve))

beforeEach(async () => {
  handlers.length = 0
  ;(Toast.show as jest.Mock).mockClear()
  setActiveChatConnectionId(undefined)
  agent = {
    events: {
      on: (type: string, handler: Handler) => handlers.push({ type, handler }),
      off: jest.fn(),
    },
    genericRecords: memoryGenericRecords(),
    // A name for the person's connection, were anything to ask for one.
    modules: { didcomm: { connections: { findById: async (id: string) => ({ id, theirLabel: id }) } } },
    w3cCredentials: { getAll: async () => [] },
  }
  ;(useAgent as jest.Mock).mockReturnValue({ agent })
  const agents = new AgentConnectionStore(agent as never)
  await agents.put(agentRecord({ id: 'did:key:z6MkBob', agentDid: 'did:key:z6MkBob', name: 'bob' }))
  await agents.put(agentRecord({ id: 'did:key:z6MkAda', agentDid: 'did:key:z6MkAda', name: 'ada' }))
  setAgentConnectEnabled(true)
})
afterEach(() => setAgentConnectEnabled(false))

/**
 * A tap that opens `opened` once its pickup is done, or settles on the list when there is none. The wake opens a
 * connection only for something that waits on it; a "Confirm it's you" request stands for that here. What it opens
 * is the open chat from then on (`openChat` below), which is what the notifier asks.
 */
const wakeOpening = (opened: string | undefined, during: () => Promise<void>): MessageWakeDeps => ({
  openList: () => undefined,
  pickUpNow: during,
  nextMessage: () => ({ arrived: new Promise(() => undefined), cancel: () => undefined }),
  confirmPending: () => opened,
  openChat: (id) => setActiveChatConnectionId(id),
  listFocus: { focused: () => true, blurs: () => 0, subscribe: () => () => undefined },
  sleep: async () => undefined,
  graceMs: 0,
})

const senders = () => (Toast.show as jest.Mock).mock.calls.map(([options]) => options.text1)

describe('a wake tap and the in-app toast', () => {
  it("no toast for the chat that is open once the tap settles; a toast for another agent's chat", async () => {
    render(<InAppMessageNotifier />)
    // The one event an agent's message arrives by is listened to: a stored keyring/chat event. A BasicMessage is not.
    expect(handlers.map((h) => h.type)).toEqual([RepositoryEventTypes.RecordSaved])
    await act(async () => {
      await openMessageWake(
        wakeOpening(BOB, async () => {
          // What the pickup brings, before the chat has opened.
          await deliverChat(BOB, 'hi from bob')
          await deliverChat(ADA, 'hi from ada')
          expect(Toast.show).not.toHaveBeenCalled()
        })
      )
      await flush()
    })
    expect(senders()).not.toContain('bob')
    expect(senders()).toContain('ada')
    expect(messageWakeHold.isHolding()).toBe(false)
  })

  it('a tap that settles on the list lets every waiting toast through', async () => {
    render(<InAppMessageNotifier />)
    await act(async () => {
      await openMessageWake(wakeOpening(undefined, () => deliverChat(BOB, 'hi from bob')))
      await flush()
    })
    expect(senders()).toEqual(['bob'])
  })

  it('with no tap pending, a message toasts at once, as before', async () => {
    render(<InAppMessageNotifier />)
    await act(async () => {
      await deliverChat(ADA, 'hello')
      await flush()
    })
    expect(Toast.show).toHaveBeenCalledTimes(1)
  })

  // A person's message is silent whatever the tap does: held or not, it never becomes a toast.
  it("a person's message: no toast during the tap, none once it settles, none with no tap pending", async () => {
    render(<InAppMessageNotifier />)
    await act(async () => {
      await openMessageWake(wakeOpening(undefined, () => deliverChat(PERSON, 'hi from cal')))
      await flush()
      await deliverChat(PERSON, 'and again')
      await flush()
    })
    expect(Toast.show).not.toHaveBeenCalled()
    // CONTROL: the notifier is listening, and an agent's message on it does toast.
    await act(async () => {
      await deliverChat(ADA, 'hello')
      await flush()
    })
    expect(senders()).toEqual(['ada'])
  })
})
