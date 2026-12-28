/**
 * @jest-environment node
 *
 * The exchange's state is kept per Credo agent (../agentState.ts): two agents in one process get separate maps and
 * separate registered callbacks and hosts, so neither reads the other's state or calls the other's callbacks.
 * CONTROL: the same agent gets the same state back every time, and an agent with no registration of its own reads
 * the process default (what the app registers, with no agent).
 */
import type { Agent } from '@credo-ts/core'

import { exchangeStateFor, registerForExchange, registeredForExchange } from '../agentState'
import { getExchangeHost, isExchangeHostInstalled, noopExchangeHost, setExchangeHost } from '../host'
import type { ExchangeHost } from '../host'
import {
  currentWitnessState,
  getConnectedWitnessConnectionId,
  isWitnessingPreferred,
  registerWitnessStateGetter,
} from '../relationship'

// The state is keyed on the agent object alone; nothing here reads the agent.
const makeAgent = () => ({}) as unknown as Agent

const witnessState = (connectionId: string, name: string) => ({
  connectedWitness: { connectionId, name } as never,
})

const hostPreferring = (witnessing: boolean): ExchangeHost => ({
  ...noopExchangeHost,
  preferences: async () => ({ hardwareSigning: false, witnessing, locality: false, witnessReporting: false }),
})

afterEach(() => {
  // Clear the process defaults this file registers.
  setExchangeHost(noopExchangeHost)
  registerForExchange('witnessStateGetter', undefined)
})

describe('exchange state per agent', () => {
  it('CONTROL: the same agent gets the same state back', () => {
    const agent = makeAgent()
    const first = exchangeStateFor(agent)
    first.connectionCredentialOffers.set('conn-1', 'offered')
    expect(exchangeStateFor(agent)).toBe(first)
    expect(exchangeStateFor(agent).connectionCredentialOffers.get('conn-1')).toBe('offered')
  })

  it('gives two agents separate maps', () => {
    const alice = makeAgent()
    const bob = makeAgent()
    expect(exchangeStateFor(alice)).not.toBe(exchangeStateFor(bob))

    exchangeStateFor(alice).connectionCredentialOffers.set('conn-1', 'pending')
    exchangeStateFor(alice).pendingProposals.set('conn-1', {
      document: { id: 'p1' },
      context: { connectionId: 'conn-1', senderDid: 'did:a', recipientDid: 'did:b' },
    })
    exchangeStateFor(alice).inFlightVrcDeliveries.add('conn-1:ex-1')
    exchangeStateFor(alice).proposeSentAt.set('ex-1', 1)

    expect(exchangeStateFor(bob).connectionCredentialOffers.has('conn-1')).toBe(false)
    expect(exchangeStateFor(bob).pendingProposals.has('conn-1')).toBe(false)
    expect(exchangeStateFor(bob).inFlightVrcDeliveries.has('conn-1:ex-1')).toBe(false)
    expect(exchangeStateFor(bob).proposeSentAt.has('ex-1')).toBe(false)
    // and Alice's are still hers
    expect(exchangeStateFor(alice).connectionCredentialOffers.get('conn-1')).toBe('pending')
  })

  it('calls each agent its own registered callback, not the last one registered', () => {
    const alice = makeAgent()
    const bob = makeAgent()
    const aliceGetter = jest.fn(() => witnessState('witness-a', 'A'))
    const bobGetter = jest.fn(() => witnessState('witness-b', 'B'))
    registerWitnessStateGetter(aliceGetter, alice)
    registerWitnessStateGetter(bobGetter, bob)

    expect(getConnectedWitnessConnectionId(alice)).toBe('witness-a')
    expect(getConnectedWitnessConnectionId(bob)).toBe('witness-b')
    expect(currentWitnessState(alice).connectedWitness?.name).toBe('A')
    expect(aliceGetter).toHaveBeenCalledTimes(2)
    expect(bobGetter).toHaveBeenCalledTimes(1)
  })

  it('gives each agent its own exchange host', async () => {
    const alice = makeAgent()
    const bob = makeAgent()
    const aliceHost = hostPreferring(true)
    const bobHost = hostPreferring(false)
    setExchangeHost(aliceHost, alice)
    setExchangeHost(bobHost, bob)

    expect(getExchangeHost(alice)).toBe(aliceHost)
    expect(getExchangeHost(bob)).toBe(bobHost)
    expect(await isWitnessingPreferred(alice)).toBe(true)
    expect(await isWitnessingPreferred(bob)).toBe(false)
    // A host installed for one agent is not the process default.
    expect(getExchangeHost()).toBe(noopExchangeHost)
    expect(isExchangeHostInstalled()).toBe(false)
  })

  it('CONTROL: an agent with no registration of its own reads the process default, as the app registers it', async () => {
    const app = makeAgent()
    const sdkAgent = makeAgent()
    expect(registeredForExchange('witnessStateGetter', app)).toBeUndefined()
    expect(currentWitnessState(app)).toEqual({})
    expect(getExchangeHost(app)).toBe(noopExchangeHost)

    const appHost = hostPreferring(true)
    setExchangeHost(appHost)
    registerWitnessStateGetter(() => witnessState('witness-app', 'App'))
    expect(getExchangeHost(app)).toBe(appHost)
    expect(isExchangeHostInstalled(app)).toBe(true)
    expect(await isWitnessingPreferred(app)).toBe(true)
    expect(getConnectedWitnessConnectionId(app)).toBe('witness-app')
    // With no agent given, the default too (the UI's own reads).
    expect(getConnectedWitnessConnectionId()).toBe('witness-app')

    // An agent's own registration wins over the default, for that agent only.
    registerWitnessStateGetter(() => witnessState('witness-sdk', 'SDK'), sdkAgent)
    expect(getConnectedWitnessConnectionId(sdkAgent)).toBe('witness-sdk')
    expect(getConnectedWitnessConnectionId(app)).toBe('witness-app')
  })
})
