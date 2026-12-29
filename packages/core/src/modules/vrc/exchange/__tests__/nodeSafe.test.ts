/**
 * @jest-environment node
 *
 * exchange/relationship.ts runs without React Native or any UI: with `react-native` and `react-native-toast-message`
 * made to throw when anything loads them, the module still loads, and its pure helpers work. Whatever it needs from
 * the phone goes through the exchange host (exchange/host.ts), whose default asks for nothing. The legacy credential
 * offer (exchange/legacyOffer.ts) and the credential-state listener (exchange/credentialEvents.ts) load the same way.
 * So does the exchange session facade (exchange/session.ts), and its sessions follow the flow store. What it wraps for
 * `invite` does not load: vrc-manager.ts reaches React Native through its imports (the control below), so `invite`
 * fails here, and so do `accept`, `upgrade`, `resume` and `consent` (utils/helpers.ts and trust-tasks/ceremony.ts).
 *
 * CONTROL: under the same two throwing modules, vrc-manager.ts does not load: it imports the phone's biometric prompt
 * (through exchange/witnessLegacy.ts), and with it React Native. So the throwing modules do bite, and the first case
 * can fail.
 */
jest.mock('react-native', () => {
  throw new Error('react-native was loaded')
})
jest.mock('react-native-toast-message', () => {
  throw new Error('react-native-toast-message was loaded')
})

describe('the relationship helpers load and run without React Native or any UI', () => {
  test('exchange/relationship loads, and its pure helpers answer', async () => {
    let relationship: typeof import('../relationship') | undefined
    let host: typeof import('../host') | undefined
    jest.isolateModules(() => {
      relationship = require('../relationship')
      host = require('../host')
    })
    if (!relationship || !host) throw new Error('the modules did not load')

    expect(relationship.RCE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(4)
    expect(
      relationship.parseLegacyRelationshipAnnouncement(
        'This is my relationship DID: vrc:relationshipDid:did:peer:0z6MkTest vrc:rceVersion:3'
      )
    ).toEqual({ relationshipDid: 'did:peer:0z6MkTest', counterpartyRceVersion: 3 })
    expect(relationship.currentWitnessState()).toEqual({})
    expect(relationship.getConnectedWitnessConnectionId()).toBeUndefined()

    // With no host installed, the exchange is asked for nothing.
    expect(await relationship.isWitnessingPreferred()).toBe(false)
    expect(await relationship.isLocalityConfirmationPreferred()).toBe(false)
    expect(await host.getExchangeHost().preferences()).toEqual({
      hardwareSigning: false,
      witnessing: false,
      locality: false,
      witnessReporting: false,
    })

    // An installed host is what the helpers read.
    host.setExchangeHost({
      ...host.noopExchangeHost,
      preferences: async () => ({ hardwareSigning: false, witnessing: true, locality: true, witnessReporting: false }),
    })
    expect(await relationship.isWitnessingPreferred()).toBe(true)
    expect(await relationship.isLocalityConfirmationPreferred()).toBe(true)
  })

  test('the legacy credential offer and the credential-state listener load too', () => {
    let offer: typeof import('../legacyOffer') | undefined
    let credentialEvents: typeof import('../credentialEvents') | undefined
    jest.isolateModules(() => {
      offer = require('../legacyOffer')
      credentialEvents = require('../credentialEvents')
    })
    expect(typeof offer?.issueVrcCredential).toBe('function')
    expect(typeof credentialEvents?.credentialStateListener).toBe('function')
  })

  test('the exchange session facade loads, and its sessions follow the flow store', async () => {
    let session: typeof import('../session') | undefined
    let stores: typeof import('../../witnessStatusStore') | undefined
    jest.isolateModules(() => {
      session = require('../session')
      stores = require('../../witnessStatusStore')
    })
    if (!session || !stores) throw new Error('the modules did not load')

    const agent = {
      config: { logger: { info: () => undefined, warn: () => undefined, debug: () => undefined } },
      modules: { didcomm: { connections: { findById: async (id: string) => (id === 'conn-node' ? { id } : null) } } },
    } as never
    const client = session.createExchangeClient({ agent })
    try {
      stores.vrcFlowStore.setStatus('conn-node', 'connecting')
      stores.vrcFlowStore.setStatus('conn-other', 'connecting')
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
      expect(client.sessions().map((s) => [s.connectionId, s.state, s.dialect])).toEqual([
        ['conn-node', 'inProgress', 'legacy'],
      ])
      stores.vrcFlowStore.clearFlow('conn-node', 'declined')
      expect(client.sessions()).toEqual([])
      // What invite wraps imports the phone UI, so here it fails, and says why.
      await expect(client.invite()).rejects.toThrow(/react-native(-toast-message)? was loaded/)
    } finally {
      client.shutdown()
      stores.vrcFlowStore.clearFlow('conn-other')
    }
  })

  test('CONTROL: vrc-manager, which imports the phone UI, does not load under the same mocks', () => {
    expect(() =>
      jest.isolateModules(() => {
        require('../../vrc-manager')
      })
    ).toThrow(/react-native(-toast-message)? was loaded/)
  })
})
