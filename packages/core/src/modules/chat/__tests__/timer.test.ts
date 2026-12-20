import { JsonTransformer } from '@credo-ts/core'

import { expiredIds, forgetExpired, MAX_EXPIRED_KEPT, recordExpired } from '../expired'
import { ChatEventRecord } from '../records/ChatEventRecord'
import { nextTimerVersion, timerOf } from '../timer'

const mockRecords: ChatEventRecord[] = []
const mockUpdate = jest.fn(async (_ctx: unknown, _record: ChatEventRecord) => undefined)
jest.mock('../ChatModule', () => ({
  getChatEventRepository: () => ({
    findByConnection: async (_ctx: unknown, connectionId: string) =>
      mockRecords.filter((r) => r.connectionId === connectionId),
    findEvent: async (_ctx: unknown, connectionId: string, role: string, eventId: string) =>
      mockRecords.find((r) => r.connectionId === connectionId && r.role === role && r.eventId === eventId) ?? null,
    save: async (_ctx: unknown, record: ChatEventRecord) => {
      mockRecords.push(record)
    },
    update: mockUpdate,
  }),
}))

const mockStore = new Map<string, unknown>()
jest.mock('../../../services/storage', () => ({
  PersistentStorage: {
    fetchValueForKey: async (k: string) => mockStore.get(k),
    storeValueForKey: async (k: string, v: unknown) => void mockStore.set(k, v),
    removeValueForKey: async (k: string) => void mockStore.delete(k),
  },
}))

const agent = { context: {} } as never

const T0 = new Date('2026-10-25T12:00:00.000Z')
const WEEK = 604800

const timerEvent = (eventId: string, version: number, expiresIn: number, role: 'sent' | 'received' = 'received') =>
  new ChatEventRecord({ connectionId: 'c1', role, eventId, eventType: 'timer', timer: { expiresIn, version } })
const received = (eventId: string, expiresIn?: number) =>
  new ChatEventRecord({
    connectionId: 'c1',
    role: 'received',
    eventId,
    eventType: 'message',
    content: { format: 'text/plain', text: 'hi' },
    ...(expiresIn ? { expiresIn } : {}),
  })

beforeEach(() => {
  mockRecords.length = 0
  mockStore.clear()
  jest.clearAllMocks()
  jest.useFakeTimers({ now: T0 })
})
afterEach(() => jest.useRealTimers())

describe('the chat timer', () => {
  test('a chat never set has no timer', () => {
    expect(timerOf([received('01JB0000000000000000000001')])).toBeNull()
  })

  test('the highest version wins, ties broken by eventId, whatever order the events arrived in', () => {
    const a = timerEvent('01JB0000000000000000000001', 2, 3600, 'sent')
    const b = timerEvent('01JB0000000000000000000002', 3, 86400)
    const c = timerEvent('01JB0000000000000000000003', 3, WEEK)
    for (const order of [
      [a, b, c],
      [c, b, a],
      [b, a, c],
    ]) {
      expect(timerOf(order)).toEqual({ expiresIn: WEEK, version: 3, eventId: c.eventId, setBy: 'received' })
    }
    expect(nextTimerVersion([a, b, c])).toBe(4)
  })

  test('turning it off is a timer of 0, which wins like any other change', () => {
    expect(
      timerOf([timerEvent('01JB0000000000000000000001', 1, WEEK), timerEvent('01JB0000000000000000000002', 2, 0)])
        ?.expiresIn
    ).toBe(0)
  })
})

// When a received message's clock starts on this phone is the expiry sweep's (expiry.test.ts); here, that the stored
// time comes back a Date.
describe("a timed message's clock", () => {
  test('expiresAt survives a storage round trip as a Date', () => {
    const m = received('01JB0000000000000000000001', WEEK)
    m.expiresAt = new Date(T0.getTime() + WEEK * 1000)
    const back = JsonTransformer.deserialize(JsonTransformer.serialize(m), ChatEventRecord)
    expect(back.expiresAt).toBeInstanceOf(Date)
    expect(back.expiresAt?.getTime()).toBe(m.expiresAt.getTime())
  })
})

describe('expired originals', () => {
  test('are remembered per chat, newest kept, and forgotten when the chat is cleared', async () => {
    await recordExpired('c1', ['A', 'B'])
    await recordExpired('c1', ['B', 'C'])
    expect([...(await expiredIds(agent, 'c1'))]).toEqual(['A', 'B', 'C'])
    expect((await expiredIds(agent, 'c2')).size).toBe(0)
    await recordExpired(
      'c1',
      Array.from({ length: MAX_EXPIRED_KEPT }, (_, i) => `X${i}`)
    )
    const kept = await expiredIds(agent, 'c1')
    expect(kept.size).toBe(MAX_EXPIRED_KEPT)
    expect(kept.has('A')).toBe(false)
    await forgetExpired('c1')
    expect((await expiredIds(agent, 'c1')).size).toBe(0)
  })
})
