/**
 * This fork has no conversation with a person: a plain message from one is deleted as it arrives, while the messages
 * the relationship exchange travels as are left alone; and the generic problem report gets a handler that does
 * nothing. (That no handler takes a chat event or the capability notice is held where the handlers are wired:
 * trust-tasks/__tests__/chatInboundWiring.test.ts.)
 */
import {
  DidCommBasicMessageEventTypes,
  DidCommBasicMessageRole,
  DidCommMessageHandlerRegistry,
  DidCommProblemReportMessage,
} from '@credo-ts/didcomm'

import { discardPersonMessage, setupNoPersonChat, watchPersonMessages } from '../noPersonChat'

const record = (content: string, role = DidCommBasicMessageRole.Receiver, id = 'm-1') => ({ id, role, content })

function fakeAgent(deleteById: jest.Mock = jest.fn(async () => undefined)) {
  const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() }
  const listeners = new Map<string, ((event: unknown) => void)[]>()
  const handlers: { supportedMessages: unknown[]; handle: (context: unknown) => Promise<unknown> }[] = []
  const registry = { registerMessageHandler: (handler: (typeof handlers)[number]) => void handlers.push(handler) }
  const agent = {
    config: { logger },
    modules: { didcomm: { basicMessages: { deleteById } } },
    events: {
      on: (type: string, listener: (event: unknown) => void) =>
        void listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    },
    dependencyManager: {
      container: { resolve: (token: unknown) => (token === DidCommMessageHandlerRegistry ? registry : undefined) },
    },
  }
  const logged = () => [...logger.info.mock.calls, ...logger.warn.mock.calls].map((call) => String(call[0])).join('\n')
  return { agent: agent as never, deleteById, listeners, handlers, logger, logged }
}

describe("a person's message", () => {
  test('a plain message received from a person is deleted, and nothing of it is logged', async () => {
    const fake = fakeAgent()
    expect(await discardPersonMessage(fake.agent, record('are you there?', undefined, 'm-7'))).toBe('discarded')
    expect(fake.deleteById).toHaveBeenCalledWith('m-7')
    expect(fake.logged()).not.toContain('are you there?')
    expect(fake.logged()).not.toContain('m-7')
  })

  // The control for the case above: what the exchange travels as is never touched.
  test.each([
    ['a JSON payload with a type', JSON.stringify({ type: 'vrc-ready-check', checkId: 'c-1' })],
    ['a JSON payload with an @type', JSON.stringify({ '@type': 'witness-announcement' })],
    ['the relationship DID line', 'This is my relationship DID: vrc:relationshipDid:did:peer:abc vrc:rceVersion:6'],
    ['a vrc: ping', 'vrc:ping'],
  ])('%s is protocol traffic: kept', async (_what, content) => {
    const fake = fakeAgent()
    expect(await discardPersonMessage(fake.agent, record(content))).toBe('kept-protocol')
    expect(fake.deleteById).not.toHaveBeenCalled()
  })

  test('what this phone sent is not touched', async () => {
    const fake = fakeAgent()
    expect(await discardPersonMessage(fake.agent, record('hello', DidCommBasicMessageRole.Sender))).toBe('kept-sent')
    expect(fake.deleteById).not.toHaveBeenCalled()
  })

  test('words that only look like protocol are still a person\'s: JSON with no type, and "vrc" not at the start', async () => {
    const fake = fakeAgent()
    expect(await discardPersonMessage(fake.agent, record(JSON.stringify({ hello: 'there' })))).toBe('discarded')
    expect(await discardPersonMessage(fake.agent, record('about vrc: what is it?'))).toBe('discarded')
    expect(fake.deleteById).toHaveBeenCalledTimes(2)
  })

  test('a record already gone (the event came twice) is not a failure', async () => {
    const gone = Object.assign(new Error('record not found'), { name: 'RecordNotFoundError' })
    const fake = fakeAgent(jest.fn(async () => Promise.reject(gone)))
    expect(await discardPersonMessage(fake.agent, record('hi'))).toBe('already-gone')
    expect(fake.logger.warn).not.toHaveBeenCalled()
  })

  test('a delete that fails is said by its kind only, and nothing is thrown', async () => {
    const failed = Object.assign(new Error('store closed while deleting "are you there?"'), { name: 'WalletError' })
    const fake = fakeAgent(jest.fn(async () => Promise.reject(failed)))
    expect(await discardPersonMessage(fake.agent, record('are you there?'))).toBe('not-deleted')
    expect(fake.logged()).toContain('WalletError')
    expect(fake.logged()).not.toContain('are you there?')
  })
})

describe('the two halves', () => {
  test("the watcher listens for stored plain messages, v1 and v2, and deletes a person's as it arrives", async () => {
    const fake = fakeAgent()
    watchPersonMessages(fake.agent)
    const types = [
      DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged,
      DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged,
    ]
    expect([...fake.listeners.keys()].sort()).toEqual([...types].sort())
    for (const [index, type] of types.entries()) {
      fake.listeners.get(type)![0]({ payload: { basicMessageRecord: record('hi', undefined, `m-${index}`) } })
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fake.deleteById.mock.calls.map(([id]) => id)).toEqual(['m-0', 'm-1'])
    // It registers no message handler: that half is the setup's.
    expect(fake.handlers).toEqual([])
  })

  test('the watcher leaves a protocol message it is handed alone', async () => {
    const fake = fakeAgent()
    watchPersonMessages(fake.agent)
    const stored = record(JSON.stringify({ type: 'vrc-ready-check' }))
    fake.listeners.get(DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged)![0]({
      payload: { basicMessageRecord: stored },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fake.deleteById).not.toHaveBeenCalled()
  })

  test('the setup gives the generic problem report a handler that does nothing, takes no other type, and listens to nothing', async () => {
    const fake = fakeAgent()
    setupNoPersonChat(fake.agent)
    expect(fake.handlers.map((handler) => handler.supportedMessages)).toEqual([[DidCommProblemReportMessage]])
    expect(await fake.handlers[0].handle({ message: {}, connection: { id: 'c' } })).toBeUndefined()
    expect(fake.listeners.size).toBe(0)
    expect(fake.deleteById).not.toHaveBeenCalled()
  })
})
