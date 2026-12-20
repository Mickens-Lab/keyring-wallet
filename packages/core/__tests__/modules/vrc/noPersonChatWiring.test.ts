/**
 * The real connection handler (setupVrcConnectionHandler) on a fake agent: once it is set up, a plain message a
 * person sent is deleted as it is stored, on a v1 and on a v2 connection, and a message the exchange travels as is
 * left for the handler. This is the wiring; what counts as a person's message is held in
 * src/modules/chat/__tests__/noPersonChat.test.ts.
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
  return { agent: agent as never, deleteById, emit, handlers }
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
})
