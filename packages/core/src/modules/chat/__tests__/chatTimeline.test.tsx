/**
 * The read side of keyring/chat (rich-messaging-plan.md §5, B3a): every chat event read once and kept current, a
 * chat's events folded in order, and what counts as unread. Against a fake repository and event bus, so no
 * agent runs here.
 */
import { EventEmitter, JsonTransformer, RepositoryEventTypes } from '@credo-ts/core'
import { act, renderHook } from '@testing-library/react-native'
import { EventEmitter as NodeEventEmitter } from 'events'
import { Subject } from 'rxjs'

import { useAgent } from '@bifold/react-hooks'

import { isUnreadKeyringChatEvent } from '../../../hooks/useUnreadMessages'
import { ChatEventRecord, type ChatEventRecordProps } from '../records/ChatEventRecord'
import { chatEventsStore, READ_RETRY_DELAYS_MS, useAllChatEvents, useChatEvents } from '../chatEventsStore'
import { isUnreadChatEvent, markChatEventsSeen } from '../seen'
import { foldChatEvents, ORPHAN_MAX_AGE_MS } from '../fold'
import { deleteChatMessages } from '../history'

jest.mock('@bifold/credo-tsp-adapter', () => ({}))
jest.mock('../expired', () => ({
  expiredIds: jest.fn(async () => new Set<string>()),
  recordExpired: jest.fn(),
  forgetExpired: jest.fn(async () => undefined),
}))
// No chat media folder: deleting a chat's history has no files to remove here.
jest.mock('react-native-fs', () => ({
  DocumentDirectoryPath: '/docs',
  LibraryDirectoryPath: '/library',
  exists: async () => false,
  unlink: async () => undefined,
  readDir: async () => [],
}))

let mockRecords: ChatEventRecord[] = []
const bus: Record<string, Subject<{ payload: { record: unknown } }>> = {}
const emit = (type: string, record: unknown) => bus[type].next({ payload: { record } })
const mockRepository = {
  getAll: jest.fn(async () => mockRecords),
  findByConnection: jest.fn(async (_ctx: unknown, connectionId: string) =>
    mockRecords.filter((r) => r.connectionId === connectionId)
  ),
  update: jest.fn(async (_ctx: unknown, record: ChatEventRecord) => emit(RepositoryEventTypes.RecordUpdated, record)),
  delete: jest.fn(async (_ctx: unknown, record: ChatEventRecord) => {
    mockRecords = mockRecords.filter((r) => r.id !== record.id)
    emit(RepositoryEventTypes.RecordDeleted, record)
  }),
  deleteById: jest.fn(async (_ctx: unknown, id: string) => {
    mockRecords = mockRecords.filter((r) => r.id !== id)
    // Credo's deleteById emits only the id and type, no fields.
    emit(RepositoryEventTypes.RecordDeleted, { id, type: ChatEventRecord.type })
  }),
}
jest.mock('../ChatModule', () => ({ getChatEventRepository: () => mockRepository }))

const agent = {
  context: {},
  config: { logger: { warn: jest.fn() } },
  events: { observable: (type: string) => (bus[type] ??= new Subject()) },
  // The chat's BasicMessages, for deleting a chat's history: none here.
  dependencyManager: { resolve: () => ({ findByQuery: async () => [], delete: jest.fn() }) },
  // The chat's unsent draft (chat/draft.ts), cleared with the whole chat: none here.
  genericRecords: { findById: async () => null, delete: jest.fn() },
}

let n = 0
const event = (props: Partial<ChatEventRecordProps> & Pick<ChatEventRecordProps, 'connectionId' | 'eventType'>) =>
  new ChatEventRecord({
    role: 'received',
    eventId: `01J${String(++n).padStart(23, '0')}`,
    sentTime: new Date(Date.UTC(2026, 9, 25, 12, n)),
    ...props,
  })
const message = (connectionId: string, text: string, props: Partial<ChatEventRecordProps> = {}) =>
  event({ connectionId, eventType: 'message', content: { format: 'text/plain', text }, ...props })

/**
 * A chat's unread count, as an agent's row counts it (connected-agents/chat/agentUnread.ts): every chat's stored
 * events as the store gives them to a screen, by the one unread rule.
 */
const unreadIn = (all: ReadonlyMap<string, ChatEventRecord[]> | undefined, connectionId: string) =>
  (all?.get(connectionId) ?? []).filter(isUnreadKeyringChatEvent).length

const attach = async () => {
  await act(async () => {
    chatEventsStore.attach(agent as never)
  })
}

beforeEach(() => {
  chatEventsStore.forget()
  mockRecords = []
  Object.values(mockRepository).forEach((fn) => fn.mockClear())
  ;(useAgent as jest.Mock).mockReturnValue({ agent })
})

describe('every chat event, read once and kept current', () => {
  test('unknown until read, then each chat its own slice; a chat with none is an empty one, not unknown', async () => {
    mockRecords = [message('A', 'hello')]
    expect(chatEventsStore.chat('A')).toBeUndefined()
    await attach()
    expect(chatEventsStore.chat('A')?.map((r) => r.content?.text)).toEqual(['hello'])
    expect(chatEventsStore.chat('B')).toEqual([])
    expect(chatEventsStore.chat('B')).toBe(chatEventsStore.chat('C'))
  })

  test("a change to one chat leaves every other chat's slice the same", async () => {
    mockRecords = [message('A', 'a'), message('B', 'b')]
    await attach()
    const before = chatEventsStore.chat('A')
    await act(async () => emit(RepositoryEventTypes.RecordSaved, message('B', 'b again')))
    expect(chatEventsStore.chat('A')).toBe(before)
    expect(chatEventsStore.chat('B')).toHaveLength(2)
  })

  test('a deleted event leaves its chat, whether deleted with its record or by id alone', async () => {
    const first = message('A', 'one')
    const second = message('A', 'two')
    mockRecords = [first, second]
    await attach()
    await act(async () => mockRepository.delete({}, first))
    expect(chatEventsStore.chat('A')?.map((r) => r.id)).toEqual([second.id])
    await act(async () => mockRepository.deleteById({}, second.id))
    expect(chatEventsStore.chat('A')).toEqual([])
  })

  // Unknown hides a message's text everywhere outside its chat (hidesText), so a read that fails must not leave every
  // chat unknown without a word: it is logged, and tried again.
  test('a failed first read is logged and tried again, later each time; the chats are unknown until it succeeds', async () => {
    jest.useFakeTimers()
    try {
      mockRecords = [message('A', 'hi')]
      mockRepository.getAll.mockRejectedValueOnce(new Error('storage busy')).mockRejectedValueOnce(new Error('again'))
      await act(async () => chatEventsStore.attach(agent as never))
      expect(chatEventsStore.chat('A')).toBeUndefined()
      expect(agent.config.logger.warn).toHaveBeenLastCalledWith(
        '[chat] reading chat events failed (attempt 1): trying again in 1 s',
        expect.anything()
      )
      await act(async () => jest.advanceTimersByTime(READ_RETRY_DELAYS_MS[0]))
      expect(chatEventsStore.chat('A')).toBeUndefined()
      expect(agent.config.logger.warn).toHaveBeenLastCalledWith(
        '[chat] reading chat events failed (attempt 2): trying again in 5 s',
        expect.anything()
      )
      await act(async () => jest.advanceTimersByTime(READ_RETRY_DELAYS_MS[1]))
      expect(chatEventsStore.chat('A')?.map((r) => r.content?.text)).toEqual(['hi'])
      expect(mockRepository.getAll).toHaveBeenCalledTimes(3)
    } finally {
      // The store tells its watchers on the next tick: run it, or a later test's notice is never sent.
      act(() => jest.runOnlyPendingTimers())
      jest.useRealTimers()
    }
  })

  test('after the last try it says it gives up, and tries no more', async () => {
    jest.useFakeTimers()
    try {
      mockRepository.getAll.mockRejectedValue(new Error('storage gone'))
      await act(async () => chatEventsStore.attach(agent as never))
      for (const delay of READ_RETRY_DELAYS_MS) await act(async () => jest.advanceTimersByTime(delay))
      expect(agent.config.logger.warn).toHaveBeenLastCalledWith(
        `[chat] reading chat events failed (attempt ${READ_RETRY_DELAYS_MS.length + 1}): not trying again until the wallet reconnects`,
        expect.anything()
      )
      await act(async () => jest.advanceTimersByTime(10 * 60 * 1000))
      expect(mockRepository.getAll).toHaveBeenCalledTimes(READ_RETRY_DELAYS_MS.length + 1)
      expect(chatEventsStore.chat('A')).toBeUndefined()
    } finally {
      mockRepository.getAll.mockImplementation(async () => mockRecords)
      act(() => jest.runOnlyPendingTimers())
      jest.useRealTimers()
    }
  })

  test('an agent with no chat storage: the chats stay unknown, and the log says why', async () => {
    const warn = jest.fn()
    await act(async () => chatEventsStore.attach({ context: {}, config: { logger: { warn } } } as never))
    expect(chatEventsStore.chat('A')).toBeUndefined()
    expect(warn).toHaveBeenCalledWith('[chat] no chat storage on this agent: chats stay unknown', expect.anything())
  })

  test('an event saved while the first read runs is kept', async () => {
    let release: () => void = () => undefined
    mockRepository.getAll.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve([message('A', 'stored')])))
    )
    chatEventsStore.attach(agent as never)
    await act(async () => emit(RepositoryEventTypes.RecordSaved, message('A', 'just arrived')))
    await act(async () => release())
    expect(
      chatEventsStore
        .chat('A')
        ?.map((r) => r.content?.text)
        .sort()
    ).toEqual(['just arrived', 'stored'])
  })

  test('a lock and an unlock of the same agent: what arrives after the unlock is shown (275)', async () => {
    // Credo's own event bus, so its shutdown behaves as on a phone: Agent.shutdown fires stop$, and every observable
    // of its events ends. The unlock then initializes that same instance (useBifoldAgentSetup's restart).
    const stop$ = new Subject<boolean>()
    const events = new EventEmitter({ EventEmitterClass: NodeEventEmitter } as never, stop$)
    const restartable = { ...agent, events }
    const saved = (record: ChatEventRecord) =>
      events.emit({ contextCorrelationId: 'default' } as never, {
        type: RepositoryEventTypes.RecordSaved,
        payload: { record },
      })
    const texts = (records?: ChatEventRecord[]) => records?.map((r) => r.content?.text).sort()
    // The store tells its watchers on the next tick.
    const tick = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

    const before = message('A', 'before the lock')
    mockRecords = [before]
    ;(useAgent as jest.Mock).mockReturnValue({ agent: restartable })
    const { result, rerender } = renderHook(() => useChatEvents('A'))
    await tick()
    expect(texts(result.current)).toEqual(['before the lock'])

    // The lock: the agent is shut down and the screens have none.
    stop$.next(true)
    ;(useAgent as jest.Mock).mockReturnValue({ agent: null })
    rerender({})
    // Stored as the restarted agent picked up, before the screens had it back.
    const meanwhile = message('A', 'picked up at the unlock')
    mockRecords = [before, meanwhile]

    // The unlock: the same instance, started again.
    ;(useAgent as jest.Mock).mockReturnValue({ agent: restartable })
    rerender({})
    await tick()
    await act(async () => saved(message('A', 'after the unlock')))
    await tick()
    expect(texts(result.current)).toEqual(['after the unlock', 'before the lock', 'picked up at the unlock'])
  })

  test('a reaction whose target never came is deleted once it is older than the mediator keeps it', async () => {
    const stale = event({
      connectionId: 'A',
      eventType: 'reaction',
      target: 'missing',
      emoji: '👍',
      sentTime: new Date(Date.now() - ORPHAN_MAX_AGE_MS - 60_000),
    })
    const fresh = event({
      connectionId: 'A',
      eventType: 'reaction',
      target: 'missing',
      emoji: '👍',
      sentTime: new Date(),
    })
    mockRecords = [stale, fresh]
    await attach()
    expect(mockRepository.delete).toHaveBeenCalledTimes(1)
    expect(mockRepository.delete.mock.calls[0][1]).toBe(stale)
  })
})

describe('records as storage gives them back', () => {
  // Storage turns a record into JSON and back (AskarStorageService's recordToInstance). Built in memory, as every
  // other test here is, a record never goes through it: `sentTime` came back a string until ChatEventRecord revived
  // it as a Date, and the timeline's sort threw on every chat read from the phone.
  test('a chat read back from storage folds into the timeline, in order', () => {
    const stored = [
      message('A', 'second', { sentTime: new Date(Date.UTC(2026, 9, 25, 11)) }),
      message('A', 'first', { sentTime: new Date(Date.UTC(2026, 9, 25, 10)) }),
    ]
    const readBack = stored.map((r) => JsonTransformer.deserialize(JsonTransformer.serialize(r), ChatEventRecord))
    // Read back, not the records built here: what storage returns, with its time a Date again.
    expect(readBack[0]).not.toBe(stored[0])
    expect(readBack.every((r) => r.sentTime instanceof Date)).toBe(true)
    expect(foldChatEvents(readBack).messages.map((m) => m.content?.text)).toEqual(['first', 'second'])
  })
})

// Deleting a chat's history (history.ts, a removed contact or "delete chat") goes through the repository, so the
// chat's preview and unread count go with it at once, not at the next restart.
describe("a chat's history deleted", () => {
  test("the whole chat: its events leave the store, and its unread count with them; another chat's stay", async () => {
    mockRecords = [message('A', 'one'), message('A', 'two'), message('B', 'other')]
    const { result } = renderHook(() => ({ all: useAllChatEvents(), a: useChatEvents('A') }))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(unreadIn(result.current.all, 'A')).toBe(2)
    await act(async () => {
      await deleteChatMessages(agent as never, 'A')
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(result.current.a).toEqual([])
    expect(unreadIn(result.current.all, 'A')).toBe(0)
    expect(chatEventsStore.chat('B')).toHaveLength(1)
  })

  test('one message: it leaves the timeline with its reaction, and the rest stay', async () => {
    const gone = message('A', 'gone')
    const kept = message('A', 'kept')
    const onGone = event({ connectionId: 'A', eventType: 'reaction', target: gone.eventId, emoji: '👍' })
    mockRecords = [gone, kept, onGone]
    await attach()
    await act(async () => {
      await deleteChatMessages(agent as never, 'A', { events: [gone] })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(foldChatEvents(chatEventsStore.chat('A') ?? []).messages.map((m) => m.content?.text)).toEqual(['kept'])
    expect(chatEventsStore.chat('A')?.some((r) => r.eventType === 'reaction')).toBe(false)
  })
})

describe('a message that disappears on its timer', () => {
  // The expiry sweep (expiry.ts) deletes through deleteChatMessages, as here: the store follows the repository.
  test('its reaction, and its place as the newest message of the chat, go at once', async () => {
    const before = message('A', 'see you at noon')
    const timed = message('A', 'the door code is 4512', { expiresIn: 3600 })
    const onTimed = event({ connectionId: 'A', eventType: 'reaction', target: timed.eventId, emoji: '👍' })
    mockRecords = [before, timed, onTimed]
    await attach()
    // The newest message of the chat, as the fold orders it (this phone's time).
    const preview = () => foldChatEvents(chatEventsStore.chat('A') ?? []).messages.at(-1)?.content?.text
    expect(preview()).toBe('the door code is 4512')

    await act(async () => {
      await deleteChatMessages(agent as never, 'A', { events: [timed] })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(preview()).toBe('see you at noon')
    expect(chatEventsStore.chat('A')?.map((r) => r.eventId)).toEqual([before.eventId])
  })
})

describe('what counts as unread', () => {
  test('a received message until it is seen; never a sent one, a reaction, a redaction or a system line', () => {
    expect(isUnreadChatEvent(message('A', 'hi'))).toBe(true)
    expect(isUnreadChatEvent(message('A', 'mine', { role: 'sent' }))).toBe(false)
    expect(isUnreadChatEvent(event({ connectionId: 'A', eventType: 'reaction', target: 'x', emoji: '👍' }))).toBe(false)
    expect(isUnreadChatEvent(event({ connectionId: 'A', eventType: 'redaction', target: 'x' }))).toBe(false)
    expect(
      isUnreadChatEvent(event({ connectionId: 'A', eventType: 'timer', timer: { expiresIn: 60, version: 1 } }))
    ).toBe(false)
  })

  test('marking a chat seen writes only what was unseen, so opening it again writes nothing', async () => {
    mockRecords = [
      message('A', 'one'),
      message('A', 'two'),
      message('A', 'mine', { role: 'sent' }),
      message('B', 'other'),
    ]
    await markChatEventsSeen(agent as never, 'A')
    expect(mockRepository.update).toHaveBeenCalledTimes(2)
    expect(mockRecords.filter((r) => r.connectionId === 'A').some(isUnreadChatEvent)).toBe(false)
    expect(isUnreadChatEvent(mockRecords[3])).toBe(true)
    mockRepository.update.mockClear()
    await markChatEventsSeen(agent as never, 'A')
    expect(mockRepository.update).not.toHaveBeenCalled()
  })

  test("marking a chat's unread messages seen tells the store's watchers once, not once per message", async () => {
    mockRecords = [message('A', 'one'), message('A', 'two'), message('A', 'three')]
    await attach()
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    const told = jest.fn()
    const stop = chatEventsStore.subscribe(told)
    await act(async () => {
      await markChatEventsSeen(agent as never, 'A')
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    stop()
    expect(mockRepository.update).toHaveBeenCalledTimes(3)
    expect(told).toHaveBeenCalledTimes(1)
  })

  test('the unread counts take received chat messages, and drop them once seen', async () => {
    mockRecords = [
      message('A', 'one'),
      message('A', 'two'),
      event({ connectionId: 'A', eventType: 'reaction', target: 'x', emoji: '👍' }),
    ]
    const { result } = renderHook(() => ({ all: useAllChatEvents(), events: useChatEvents('A') }))
    // The store tells its watchers on the next tick (changes that land together are told once).
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(unreadIn(result.current.all, 'A')).toBe(2)
    await act(async () => {
      await markChatEventsSeen(agent as never, 'A')
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(unreadIn(result.current.all, 'A')).toBe(0)
  })
})
