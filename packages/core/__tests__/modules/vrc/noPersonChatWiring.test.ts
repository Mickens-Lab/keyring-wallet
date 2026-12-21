/**
 * The real connection handler (setupVrcConnectionHandler) on a fake agent: once it is set up, a plain message a
 * person sent is deleted as it is stored, on a v1 and on a v2 connection, and a message the exchange travels as is
 * left for the handler. This is the wiring; what counts as a person's message is held in
 * src/modules/agent-chat/__tests__/noPersonChat.test.ts.
 */
import { DidCommBasicMessageEventTypes, DidCommBasicMessageRole } from '@credo-ts/didcomm'

import { setupVrcConnectionHandler } from '../../../src/modules/vrc/vrc-manager'

jest.mock('../../../src/modules/trust-tasks/ceremony', () => ({
  resumeInterruptedExchanges: jest.fn(async () => undefined),
  maybeOpenRelationshipExchange: jest.fn(async () => undefined),
  deliverAfterAcceptance: jest.fn(),
}))
// The Trust Task service is the ceremony's, mocked above; its runtime is not what this suite is about.
jest.mock('../../../src/modules/trust-tasks/services/TrustTasksService', () => ({
  TrustTasksService: class {},
  KEYRING_CONSUME_CHECKS: {},
  respondWith: jest.fn(),
  rejectWith: jest.fn(),
  extendedCode: jest.fn(),
}))
jest.mock('../../../src/modules/vrc/vrc-hardware-signing', () => ({
  prepareHardwareKeyForSigning: jest.fn(async () => undefined),
}))

function fakeAgent() {
  const handlers = new Map<string, Array<(e: unknown) => unknown>>()
  const deleteById = jest.fn(async () => undefined)
  const agent = {
    config: { logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } },
    events: {
      on: (type: string, fn: (e: unknown) => unknown) => handlers.set(type, [...(handlers.get(type) ?? []), fn]),
      off: jest.fn(),
    },
    context: {},
    dependencyManager: { resolve: () => ({ findByConnectionDid: async () => null }) },
    modules: {
      didcomm: {
        basicMessages: { sendMessage: jest.fn(async () => undefined), deleteById },
        connections: {
          getById: jest.fn(async () => undefined),
          findById: jest.fn(async () => undefined),
          getAll: jest.fn(async () => []),
          update: jest.fn(async () => undefined),
        },
        oob: { findById: jest.fn(async () => undefined) },
      },
    },
  }
  const emit = async (type: string, payload: unknown) => {
    for (const fn of handlers.get(type) ?? []) await fn({ payload })
  }
  /** Every argument of every line the handler logged, as one string. */
  const logged = () =>
    JSON.stringify(Object.values(agent.config.logger).flatMap((level) => (level as jest.Mock).mock.calls))
  return { agent: agent as never, deleteById, emit, handlers, logged }
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve))
}
const stored = (id: string, content: string, role = DidCommBasicMessageRole.Receiver) => ({
  basicMessageRecord: { id, role, content, connectionId: 'conn-1' },
})

describe('setupVrcConnectionHandler and a plain message from a person', () => {
  test.each([
    ['v1', DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged],
    ['v2', DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged],
  ])('on a %s connection it is deleted as it is stored', async (_version, type) => {
    const f = fakeAgent()
    setupVrcConnectionHandler(f.agent)
    await settle()
    await f.emit(type, stored('m-1', 'are you there?'))
    await settle()
    expect(f.deleteById.mock.calls).toEqual([['m-1']])
  })

  // The control: the same event with what the exchange travels as, and with what this phone sent.
  test('a protocol message and a sent message are not deleted', async () => {
    const f = fakeAgent()
    setupVrcConnectionHandler(f.agent)
    await settle()
    const type = DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged
    await f.emit(type, stored('m-2', JSON.stringify({ type: 'a-protocol-step-this-build-does-not-know' })))
    await f.emit(type, stored('m-3', 'vrc:ping'))
    await f.emit(type, stored('m-4', 'hello', DidCommBasicMessageRole.Sender))
    await settle()
    expect(f.deleteById).not.toHaveBeenCalled()
  })

  test("each of the two events has two listeners: the exchange's own and the delete", async () => {
    const f = fakeAgent()
    setupVrcConnectionHandler(f.agent)
    await settle()
    for (const type of [
      DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged,
      DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged,
    ]) {
      expect(f.handlers.get(type)).toHaveLength(2)
    }
  })

  // A message that names the relationship DID marker and has no DID is a malformed announcement. The handler says
  // so in a log line; whatever else the message said is not in it.
  describe('a malformed relationship DID announcement', () => {
    const MALFORMED = 'vrc:relationshipDid: meet me by the red door at noon vrc:rceVersion:5'

    test('is logged as malformed, with its length and none of its words', async () => {
      const f = fakeAgent()
      setupVrcConnectionHandler(f.agent)
      await settle()
      await f.emit(DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged, stored('m-5', MALFORMED))
      await settle()

      const lines = f.logged()
      expect(lines).toContain(`Received malformed relationshipDid message (${MALFORMED.length} characters)`)
      for (const word of ['meet', 'red door', 'noon']) expect(lines).not.toContain(word)
    })

    test('control: a well-formed announcement is logged with its DID', async () => {
      const f = fakeAgent()
      setupVrcConnectionHandler(f.agent)
      await settle()
      await f.emit(
        DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged,
        stored('m-6', 'This is my relationship DID: vrc:relationshipDid:did:peer:4peer vrc:rceVersion:5')
      )
      await settle()

      expect(f.logged()).toContain('Received relationshipDid via message: did:peer:4peer (RCE v5)')
    })
  })
})
