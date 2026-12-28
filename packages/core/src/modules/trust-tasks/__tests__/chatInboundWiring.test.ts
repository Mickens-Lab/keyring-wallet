/**
 * setupTrustTasksInbound must NOT take chat from a person: this fork has no conversation with one
 * (agent-chat/noPersonChat.ts). No handler is registered for a keyring/chat/1.0 event or for the chat capability notice,
 * so the dispatcher answers each as a build without chat does, and the other phone stops sending them. What must
 * never happen is a handler that takes a chat event and drops it in silence. (The other half, deleting a person's
 * plain message as it is stored, is wired where the relationship exchange listens: see noPersonChatWiring.test.ts.)
 *
 * The other ceremony fakes keep only the last registered handler, so they cannot see these registrations at all.
 * This one collects every registration, so bringing the chat handlers back, or dropping the setup, fails here.
 */
import { DidCommFeatureRegistry, DidCommMessageHandlerRegistry, DidCommProblemReportMessage } from '@credo-ts/didcomm'
import { EventEmitter, InjectionSymbols } from '@credo-ts/core'

import { setTspCarriageEnabled, setupTrustTasksInbound } from '../ceremony'
import { TSP_ENVELOPE_PROTOCOL_URI } from '../module/contactTspCapability'
import { TspEnvelopeMessage } from '../messages/TspEnvelopeMessage'
import { TrustTaskMessage } from '../messages/TrustTaskMessage'

jest.mock('../../vrc/exchange/relationship', () => ({
  RCE_PROTOCOL_VERSION: 4,
  getOrCreateRelationshipDid: jest.fn(async () => 'did:peer:my-rel'),
  getConnectedWitnessConnectionId: jest.fn(() => undefined),
  issueRCardForAcceptedExchange: jest.fn(async () => undefined),
}))

function makeCollectingAgent() {
  const registered: { supportedMessages: unknown[] }[] = []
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
  const features = new DidCommFeatureRegistry()
  singletons.set(DidCommFeatureRegistry, features)
  singletons.set(DidCommMessageHandlerRegistry, {
    registerMessageHandler: (handler: { supportedMessages: unknown[] }) => {
      registered.push(handler)
    },
  })
  const agent = {
    context: {},
    config: { logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() } },
    dependencyManager: { container, resolve: container.resolve },
  }
  return { agent: agent as never, registered, features }
}

describe('setupTrustTasksInbound wiring', () => {
  it('takes no chat event and no capability notice: neither type has a handler (control: the Trust Task does)', () => {
    const { agent, registered } = makeCollectingAgent()
    setupTrustTasksInbound(agent)

    const supported = registered.flatMap((handler) => handler.supportedMessages)
    const typeUris = supported.map((message) => (message as { type: { messageTypeUri: string } }).type.messageTypeUri)
    // The chat protocol's two message types, as other Keyring builds send them: this app has no class for either.
    expect(typeUris.filter((uri) => /\/chat\/\d/.test(uri))).toEqual([])
    expect(typeUris).not.toContain('https://keyring.berkmancenter.org/chat/1.0/event')
    expect(typeUris).not.toContain('https://keyring.berkmancenter.org/chat/1.0/capability')
    expect(supported).toContain(TrustTaskMessage)
  })

  it('gives the generic problem report a handler, before the v1 carriage', () => {
    const { agent, registered } = makeCollectingAgent()
    setupTrustTasksInbound(agent)

    const reportIndex = registered.findIndex((handler) =>
      handler.supportedMessages.includes(DidCommProblemReportMessage)
    )
    const v1Index = registered.findIndex((handler) => handler.supportedMessages.includes(TrustTaskMessage))
    expect(reportIndex).toBeGreaterThanOrEqual(0)
    expect(reportIndex).toBeLessThan(v1Index)
    // Last-handler fakes keep exercising v1.
    expect(registered[registered.length - 1].supportedMessages).toContain(TrustTaskMessage)
  })
})

describe('setupTrustTasksInbound registers the TSP envelope whatever the send setting', () => {
  afterEach(() => setTspCarriageEnabled(true))

  // Before TSP was on by default, the handler was registered only with the setting on: a phone with it off had no
  // handler for an envelope, which is why a send now waits for the contact's yes (contactTspCapability.ts).
  test.each([true, false])('send setting %s: the envelope handler is registered and its protocol advertised', (on) => {
    setTspCarriageEnabled(on)
    const { agent, registered, features } = makeCollectingAgent()
    setupTrustTasksInbound(agent)
    expect(registered.flatMap((handler) => handler.supportedMessages)).toContain(TspEnvelopeMessage)
    expect(features.query({ featureType: 'protocol', match: TSP_ENVELOPE_PROTOCOL_URI } as never)).toHaveLength(1)
  })

  test('the v1 binding is still the last handler registered (fakes that keep only the last one keep testing v1)', () => {
    const { agent, registered } = makeCollectingAgent()
    setupTrustTasksInbound(agent)
    expect(registered[registered.length - 1].supportedMessages).toContain(TrustTaskMessage)
  })
})
