/**
 * The order the Trust Task types are registered in, and the order setupTrustTasksInbound registers its handlers in.
 *
 * Every built-in type is registered once, as a side effect of loading ceremony.ts: the relationship exchange's own
 * types first, then Keyring's own types (builtinTasks.ts). The inbound side then registers its Credo message handlers
 * in a fixed order, the v1 carriage last (fakes that keep only the last registered handler rely on that). This test
 * records both on one fresh module registry and checks them against the order as written.
 */
jest.mock('../../vrc/exchange/relationship', () => ({
  RCE_PROTOCOL_VERSION: 4,
  getOrCreateRelationshipDid: jest.fn(async () => 'did:peer:my-rel'),
  getConnectedWitnessConnectionId: jest.fn(() => undefined),
  issueRCardForAcceptedExchange: jest.fn(async () => undefined),
}))

const SPEC = 'https://trusttasks.org/spec/'

/** Loads ceremony.ts on a fresh module registry, recording every registry registration made while it loads. */
function loadCeremony() {
  const registered: { typeUri: string; request: boolean; response: boolean; requiresDiscovery?: boolean }[] = []
  let ceremony: typeof import('../ceremony') | undefined
  let messages: typeof import('../messages/TrustTaskMessage') | undefined
  let tsp: typeof import('../messages/TspEnvelopeMessage') | undefined
  let credo: typeof import('@credo-ts/core') | undefined
  let didcomm: typeof import('@credo-ts/didcomm') | undefined
  jest.isolateModules(() => {
    const { trustTaskRegistry } = require('../registry') as typeof import('../registry')
    const register = trustTaskRegistry.register.bind(trustTaskRegistry)
    jest.spyOn(trustTaskRegistry, 'register').mockImplementation((registration) => {
      registered.push({
        typeUri: registration.typeUri,
        request: typeof registration.handleRequest === 'function',
        response: typeof registration.handleResponse === 'function',
        requiresDiscovery: registration.orchestration?.requiresDiscovery,
      })
      return register(registration)
    })
    ceremony = require('../ceremony')
    messages = require('../messages/TrustTaskMessage')
    tsp = require('../messages/TspEnvelopeMessage')
    // The same Credo the ceremony loaded on this registry, so the fake agent's tokens are the ones it resolves.
    credo = require('@credo-ts/core')
    didcomm = require('@credo-ts/didcomm')
  })
  return { registered, ceremony: ceremony!, messages: messages!, tsp: tsp!, credo: credo!, didcomm: didcomm! }
}

function makeRecordingAgent({ credo, didcomm }: Pick<ReturnType<typeof loadCeremony>, 'credo' | 'didcomm'>) {
  const { EventEmitter, InjectionSymbols } = credo
  const { DidCommFeatureRegistry, DidCommMessageHandlerRegistry } = didcomm
  const timeline: string[] = []
  const registrations = new Map<unknown, { useFactory: (c: unknown) => unknown }>()
  const singletons = new Map<unknown, unknown>()
  const container = {
    isRegistered: (token: unknown) => registrations.has(token) || singletons.has(token),
    register: (token: unknown, provider: { useFactory: (c: unknown) => unknown }) => registrations.set(token, provider),
    resolve: (token: unknown): unknown => {
      if (singletons.has(token)) return singletons.get(token)
      const registration = registrations.get(token)
      if (registration) {
        const instance = registration.useFactory(container)
        singletons.set(token, instance)
        return instance
      }
      throw new Error(`fake container cannot resolve ${String(token)}`)
    },
  }
  singletons.set(InjectionSymbols.StorageService, { save: jest.fn(), findByQuery: jest.fn(async () => []) })
  singletons.set(EventEmitter, { emit: jest.fn() })
  singletons.set(DidCommFeatureRegistry, new DidCommFeatureRegistry())
  const handlers: { supportedMessages: unknown[] }[] = []
  singletons.set(DidCommMessageHandlerRegistry, {
    registerMessageHandler: (handler: { supportedMessages: unknown[] }) => {
      handlers.push(handler)
      timeline.push(`handler:${handlers.length - 1}`)
    },
  })
  const agent = {
    context: {},
    config: { logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() } },
    dependencyManager: { container, resolve: container.resolve },
    events: {
      on: (event: string) => {
        timeline.push(`on:${event}`)
      },
    },
  }
  return { agent: agent as never, timeline, handlers }
}

describe('Trust Task registration order', () => {
  it('registers every built-in type while ceremony.ts loads, in the order written', () => {
    const { registered, ceremony } = loadCeremony()

    // The registrations are made by loading the module: nothing was called on it.
    expect(typeof ceremony.setupTrustTasksInbound).toBe('function')
    expect(registered).toEqual([
      // The relationship exchange (ceremony.ts).
      { typeUri: `${SPEC}vrc/relationships/propose/0.1`, request: true, response: true, requiresDiscovery: undefined },
      { typeUri: `${SPEC}trust-task-discovery/0.1`, request: true, response: true, requiresDiscovery: false },
      { typeUri: `${SPEC}vrc/relationships/issue/0.1`, request: true, response: true, requiresDiscovery: undefined },
      { typeUri: expect.stringMatching(/witness/), request: true, response: true, requiresDiscovery: undefined },
      // Keyring's own types (builtinTasks.ts).
      { typeUri: expect.stringMatching(/continuity/), request: true, response: true, requiresDiscovery: false },
      { typeUri: expect.stringMatching(/approver/), request: true, response: true, requiresDiscovery: false },
      { typeUri: expect.stringMatching(/step-down/), request: true, response: false, requiresDiscovery: false },
      { typeUri: expect.stringMatching(/removed/), request: true, response: false, requiresDiscovery: false },
      { typeUri: expect.stringMatching(/confirm/), request: true, response: true, requiresDiscovery: false },
      { typeUri: expect.stringMatching(/guardian.*0\.1$/), request: true, response: false, requiresDiscovery: false },
      { typeUri: expect.stringMatching(/guardian.*0\.2$/), request: true, response: false, requiresDiscovery: false },
    ])
    // The exact type URIs, in order, so a swap of two of Keyring's own types fails as well.
    const approverRoleSpec = jest.requireActual('../approverRoleSpec') as typeof import('../approverRoleSpec')
    const continuitySpec = jest.requireActual(
      '../../vrc/contacts/continuitySpec'
    ) as typeof import('../../vrc/contacts/continuitySpec')
    const confirmItsYouSpec = jest.requireActual('../confirmItsYouSpec') as typeof import('../confirmItsYouSpec')
    expect(registered.slice(4).map((r) => r.typeUri)).toEqual([
      continuitySpec.TYPE_URI,
      approverRoleSpec.TYPE_URI,
      approverRoleSpec.STEP_DOWN_TYPE_URI,
      approverRoleSpec.REMOVED_TYPE_URI,
      confirmItsYouSpec.TYPE_URI,
      approverRoleSpec.GUARDIAN_EVIDENCE_TYPE_URI,
      approverRoleSpec.GUARDIAN_EVIDENCE_V2_TYPE_URI,
    ])
  })

  it('setupTrustTasksInbound registers its handlers in a fixed order, the v1 carriage last, and no event listener', () => {
    const { ceremony, messages, tsp, credo, didcomm } = loadCeremony()
    const { agent, timeline, handlers } = makeRecordingAgent({ credo, didcomm })
    ceremony.setupTrustTasksInbound(agent)

    const names = handlers.map((handler) =>
      handler.supportedMessages
        .map((message) => {
          if (message === messages.TrustTaskMessage) return 'TrustTaskMessage(v1)'
          if (message === tsp.TspEnvelopeMessage) return 'TspEnvelopeMessage'
          if (message === didcomm.DidCommProblemReportMessage) return 'ProblemReport'
          return (message as { name?: string }).name ?? '?'
        })
        .join('+')
    )
    expect(names).toEqual([
      // setupNoPersonChat: the generic problem report.
      'ProblemReport',
      // The v2 binding, then the TSP envelope, then the v1 binding, the latest.
      'TrustTaskEnvelopeV2Message',
      'TspEnvelopeMessage',
      'TrustTaskMessage(v1)',
    ])
    expect(names[names.length - 1]).toBe('TrustTaskMessage(v1)')
    expect(timeline.filter((entry) => entry.startsWith('on:'))).toEqual([])
  })
})
