/**
 * setupVrcConnectionHandler (../../vrc-manager.ts) sets up the exchange's listeners from the files they live in
 * (./connectionEvents.ts, ./credentialEvents.ts, ./legacyDialect.ts, ./witnessLegacy.ts) in one fixed order, with the
 * two restart sweeps between the first listener and the rest. Credo calls a type's listeners in the order they were
 * registered, so the order is part of the behaviour: the person-message delete (agent-chat/noPersonChat.ts) runs after
 * the exchange's own basic-message listener, which is one function for the v1 and the v2 event.
 *
 * CONTROL: the order is read from a timeline the fake agent writes as each call happens, and a listener is named by
 * the function it is, so a swap of two registrations, or two functions where there was one, changes what is read.
 */
import {
  DidCommBasicMessageEventTypes,
  DidCommConnectionEventTypes,
  DidCommCredentialEventTypes,
  DidCommEventTypes,
} from '@credo-ts/didcomm'

import { resumeInterruptedExchanges } from '../../../trust-tasks/ceremony'
import { setupVrcConnectionHandler } from '../../vrc-manager'

jest.mock('../../../trust-tasks/ceremony', () => ({
  canMintV2Invitation: jest.fn(),
  deliverAfterAcceptance: jest.fn(),
  maybeOpenRelationshipExchange: jest.fn(async () => undefined),
  resumeInterruptedExchanges: jest.fn(async () => undefined),
}))
// The Trust Task service is the ceremony's, mocked above; its runtime is not what this suite is about.
jest.mock('../../../trust-tasks/services/TrustTasksService', () => ({
  TrustTasksService: class {},
  KEYRING_CONSUME_CHECKS: {},
  respondWith: jest.fn(),
  rejectWith: jest.fn(),
  extendedCode: jest.fn(),
}))
jest.mock('../../vrc-hardware-signing', () => ({
  prepareHardwareKeyForSigning: jest.fn(async () => undefined),
}))

/** A fake agent that writes every listener registration, and the first step of each sweep, to one timeline. */
function fakeAgent() {
  const timeline: string[] = []
  const names = new Map<unknown, string>()
  const nameOf = (fn: unknown) => {
    if (!names.has(fn)) names.set(fn, `listener ${names.size + 1}`)
    return names.get(fn) as string
  }
  const agent = {
    config: { logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } },
    events: {
      on: jest.fn((type: string, fn: unknown) => timeline.push(`on ${type}: ${nameOf(fn)}`)),
      off: jest.fn(),
    },
    context: {},
    dependencyManager: { resolve: () => ({ findByConnectionDid: async () => null }) },
    modules: {
      didcomm: {
        connections: {
          // restoreLateHolds' first step, taken as it is called
          getAll: jest.fn(async () => {
            timeline.push('restore the held exchanges')
            return []
          }),
        },
      },
    },
  }
  ;(resumeInterruptedExchanges as jest.Mock).mockImplementation(async () => {
    timeline.push('resume the interrupted exchanges')
  })
  return { agent: agent as never, timeline }
}

const BASIC_V1 = DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged
const BASIC_V2 = DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged

describe('setupVrcConnectionHandler wires the exchange in a fixed order', () => {
  test('the listeners and the sweeps, in the order they are set up', () => {
    const f = fakeAgent()
    setupVrcConnectionHandler(f.agent)

    expect(f.timeline).toEqual([
      `on ${DidCommEventTypes.DidCommMessageProcessed}: listener 1`,
      'restore the held exchanges',
      'resume the interrupted exchanges',
      // the exchange's own basic-message listener, one function for both events
      `on ${BASIC_V1}: listener 2`,
      `on ${BASIC_V2}: listener 2`,
      // the person-message delete, after it (agent-chat/noPersonChat.ts)
      `on ${BASIC_V1}: listener 3`,
      `on ${BASIC_V2}: listener 3`,
      `on ${DidCommCredentialEventTypes.DidCommCredentialStateChanged}: listener 4`,
      `on ${DidCommConnectionEventTypes.DidCommConnectionStateChanged}: listener 5`,
    ])
  })
})
