/**
 * @jest-environment node
 *
 * The exchange session facade (src/modules/vrc/exchange/session.ts) driving a real exchange: two real Credo agents on
 * real Askar stores in this one process, each with its own client, with the harness of relationshipExchange.credo.test.ts
 * (the same phone modules, the same in-memory transport, the handlers started as useBCAgentSetup starts them).
 * Nothing in the exchange is mocked. The client wraps the calls that test makes by hand: `invite` is
 * createRelationshipInvitation, `accept` is connectFromInvitation, the `consent` option answers through
 * respondToRelationshipProposal.
 *
 *  1. Both on this build (RCE 5 to RCE 5): one side invites, the other accepts, and each client's session ends
 *     confirmed in the Trust Task dialect, with each side holding the other's relationship credential. Each client
 *     saw one session, on its own agent's connection.
 *  2. The consenting side declines: both sessions end did-not-finish, declined.
 *  CONTROL: with consent never given (no consent option, nobody answers), neither session settles within the time
 *     case 1 takes, so case 1's settling is the exchange finishing, not the facade settling on its own.
 */

import '../../helpers/realAskar'

// One @credo-ts/core copy and one @credo-ts/askar for this suite, as in sharedConnectSpecRungs.test.ts: the TSP
// carriage reads the connection keys through @bifold/credo-tsp-adapter, which uses the root copies.
jest.mock('@credo-ts/core', () =>
  jest.requireActual(
    require.resolve('@credo-ts/core', { paths: [require('path').resolve(__dirname, '../../../../..')] })
  )
)
jest.mock('@credo-ts/askar', () =>
  jest.requireActual(
    require.resolve('@credo-ts/askar', { paths: [require('path').resolve(__dirname, '../../../../..')] })
  )
)

import { AskarKeyManagementService, AskarModule } from '@credo-ts/askar'
import {
  Agent,
  ConsoleLogger,
  DidsModule,
  JsonTransformer,
  KeyDidResolver,
  Kms,
  LogLevel,
  PeerDidNumAlgo,
  PeerDidResolver,
  W3cCredentialsModule,
} from '@credo-ts/core'
import {
  DidCommAutoAcceptCredential,
  DidCommCredentialV2Protocol,
  DidCommJsonLdCredentialFormatService,
  DidCommMessageReceiver,
  DidCommModule,
  type DidCommInboundTransport,
  type DidCommOutboundPackage,
  type DidCommOutboundTransport,
} from '@credo-ts/didcomm'
import { agentDependencies } from '@credo-ts/node'
import { askarNodeJS as askar } from '@openwallet-foundation/askar-nodejs'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { LocalStorageKeys } from '../../../src/constants'
import { setupTrustTasksInbound } from '../../../src/modules/trust-tasks/ceremony'
import { EphemeralKeyManagementService } from '../../../src/modules/trust-tasks/module/EphemeralKeyManagementService'
import { resetTspCapabilityQuestions } from '../../../src/modules/trust-tasks/module/contactTspCapability'
import { EPHEMERAL_KMS_BACKEND } from '../../../src/modules/trust-tasks/module/vtaKeys'
import { createVrcDocumentLoader } from '../../../src/modules/vrc/createVrcDocumentLoader'
import { appExchangeHost } from '../../../src/modules/vrc/exchange/appHost'
import { setExchangeHost } from '../../../src/modules/vrc/exchange/host'
import {
  createExchangeClient,
  type ExchangeClient,
  type ExchangeOutcome,
  type ExchangeSession,
} from '../../../src/modules/vrc/exchange/session'
import { AttestationStorageModule } from '../../../src/modules/vrc/module/AttestationStorageModule'
import { DataIntegritySuiteModule } from '../../../src/modules/vrc/module/DataIntegritySuiteModule'
import { RelationshipDidModule } from '../../../src/modules/vrc/module/RelationshipDidModule'
import { buildRCardTemplate } from '../../../src/modules/vrc/types/rcard'
import { storeRCardTemplate } from '../../../src/modules/vrc/services/rCardCredential'
import { setupVrcConnectionHandler } from '../../../src/modules/vrc/vrc-manager'
import { removeStoreDir } from '../../helpers/storeDir'

// ---- two phones in one process --------------------------------------------------------------------------------

/** Agents by name; `memory://<name>` reaches the one registered under it. */
const hub = new Map<string, Agent>()

class MemoryOutbound implements DidCommOutboundTransport {
  public supportedSchemes = ['memory']
  public async start(): Promise<void> {}
  public async stop(): Promise<void> {}
  public async sendMessage(outboundPackage: DidCommOutboundPackage): Promise<void> {
    const name = (outboundPackage.endpoint ?? '').replace(/^memory:\/\//, '')
    const target = hub.get(name)
    if (!target) throw new Error(`memory transport: nobody at ${outboundPackage.endpoint}`)
    const receiver = target.dependencyManager.resolve(DidCommMessageReceiver)
    // As a network would: delivered after this send returns, and a failure there is the receiver's.
    setImmediate(() => void receiver.receiveMessage(outboundPackage.payload, {}).catch(() => undefined))
  }
}

class MemoryInbound implements DidCommInboundTransport {
  public async start(): Promise<void> {}
  public async stop(): Promise<void> {}
}

const storeDir = mkdtempSync(join(tmpdir(), 'relationship-exchange-'))
const running: Agent[] = []

// The agents' own logs, on request only: VRC_EXCHANGE_LOG=1.
const logger = new ConsoleLogger(process.env.VRC_EXCHANGE_LOG ? LogLevel.Debug : LogLevel.Off)

/**
 * The modules a phone builds its agent from (app/src/utils/bc-agent-modules.ts), as far as the exchange reaches:
 * Askar with the same key-management backends, DIDComm v1 and v2 with the JSON-LD credential format and the same
 * auto-accept, the VRC document loader, the relationship-DID and attestation records, and the data-integrity suite.
 * Left out, as the exchange never reaches them: AnonCreds and Indy, OpenID, the mediator and the secure-hardware key
 * store. Endpoints are the in-memory transport's.
 */
function phoneModules(name: string) {
  const storeId = `${name}-${process.pid}-${Math.random().toString(36).slice(2)}`
  return {
    askar: new AskarModule({
      enableKms: false,
      askar,
      store: {
        id: storeId,
        key: 'test-key',
        database: { type: 'sqlite', config: { path: join(storeDir, `${storeId}.db`) } },
      },
    }),
    kms: new Kms.KeyManagementModule({
      backends: [new EphemeralKeyManagementService(), new AskarKeyManagementService()],
      defaultBackend: EPHEMERAL_KMS_BACKEND,
    }),
    didcomm: new DidCommModule({
      endpoints: [`memory://${name}`],
      useDidSovPrefixWhereAllowed: true,
      didcommVersions: ['v1', 'v2'],
      peerDidNumAlgoForV2OOB: PeerDidNumAlgo.MultipleInceptionKeyWithoutDoc,
      connections: { autoAcceptConnections: true, autoCreateConnectionOnFirstMessage: true },
      credentials: {
        autoAcceptCredentials: DidCommAutoAcceptCredential.ContentApproved,
        credentialProtocols: [
          new DidCommCredentialV2Protocol({ credentialFormats: [new DidCommJsonLdCredentialFormatService()] }),
        ],
      },
    } as never),
    dids: new DidsModule({ resolvers: [new KeyDidResolver(), new PeerDidResolver()] }),
    w3cCredentials: new W3cCredentialsModule({ documentLoader: createVrcDocumentLoader }),
    relationshipDid: new RelationshipDidModule(),
    attestationStorage: new AttestationStorageModule(),
    dataIntegritySuite: new DataIntegritySuiteModule(),
  }
}

async function makeAgent(name: string): Promise<Agent> {
  const agent = new Agent({ config: { logger }, dependencies: agentDependencies, modules: phoneModules(name) })
  agent.modules.didcomm.registerOutboundTransport(new MemoryOutbound())
  agent.modules.didcomm.registerInboundTransport(new MemoryInbound())
  await agent.initialize()
  hub.set(name, agent)
  running.push(agent)
  return agent
}

/** A phone on this build: a contact card to share, and the exchange handlers started as useBCAgentSetup starts them. */
async function makePhone(name: string): Promise<Agent> {
  const agent = await makeAgent(name)
  const template = buildRCardTemplate({ firstName: name, lastName: 'Tester', email: '', organization: '' })
  if (!(await storeRCardTemplate(template, agent))) throw new Error(`test setup: no contact card for ${name}`)
  setupVrcConnectionHandler(agent)
  setupTrustTasksInbound(agent)
  return agent
}

/** Poll until `read` gives a value (anything but undefined, null or false), or fail saying what never happened. */
async function waitFor<T>(read: () => T | Promise<T>, what: string, timeoutMs = 30000): Promise<NonNullable<T>> {
  const until = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value !== undefined && value !== null && (value as unknown) !== false) return value as NonNullable<T>
    if (Date.now() > until) throw new Error(`timed out after ${timeoutMs} ms waiting until ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const settle = (ms = 1500) => new Promise((resolve) => setTimeout(resolve, ms))

// ---- a client per phone ----------------------------------------------------------------------------------------

const clients: ExchangeClient[] = []

/** A client for `agent`, shut down after each case; `accept` answers every proposal, when given. */
function clientFor(agent: Agent, label: string, accept?: boolean): ExchangeClient {
  const client = createExchangeClient({
    agent,
    label,
    ...(accept === undefined ? {} : { consent: () => accept }),
  })
  clients.push(client)
  return client
}

/** The first session `client` is told of. */
function firstSession(client: ExchangeClient): Promise<ExchangeSession> {
  return new Promise((resolve) => {
    const off = client.on('session', (session) => {
      off()
      resolve(session)
    })
  })
}

/** Both sessions' outcomes, or a failure naming the wait when either has not settled in `timeoutMs`. */
async function settleBoth(
  a: ExchangeSession,
  b: ExchangeSession,
  timeoutMs = 30000
): Promise<[ExchangeOutcome, ExchangeOutcome]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the sessions did not settle within ${timeoutMs} ms`)), timeoutMs)
  })
  try {
    return await Promise.race([Promise.all([a.settled(), b.settled()]), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** The relationship credentials `agent` holds. */
async function relationshipCredentials(agent: Agent): Promise<Record<string, unknown>[]> {
  return (await agent.w3cCredentials.getAll())
    .map((record) => JsonTransformer.toJSON(record.firstCredential) as Record<string, unknown>)
    .filter((c) => ([] as unknown[]).concat(c.type).includes('RelationshipCredential'))
}

/** One phone invites through its client, the other accepts through its own; each side's session. */
async function inviteAndAccept(inviter: ExchangeClient, invitee: ExchangeClient) {
  const inviterSession = firstSession(inviter)
  const { invitationUrl, outOfBandId } = await inviter.invite()
  const inviteeSide = await invitee.accept(invitationUrl)
  const inviterSide = await inviterSession
  expect(inviterSide.outOfBandId).toBe(outOfBandId)
  return { inviterSide, inviteeSide }
}

// ---- lifecycle -------------------------------------------------------------------------------------------------

beforeAll(async () => {
  // jestSetup.js freezes Date.now for screen tests; real Askar stores and proofs need the real clock.
  jest.spyOn(Date, 'now').mockRestore()
  // The app's exchange host, as useBCAgentSetup installs it before the handlers: the handlers read the phone's stored
  // settings through it. Those settings: no hardware attestation, no witnessing, no locality check. Each side then
  // signs with its relationship DID alone.
  setExchangeHost(appExchangeHost)
  await AsyncStorage.setItem(
    LocalStorageKeys.Preferences,
    JSON.stringify({ useHardwareAttestation: false, useWitnessing: false, useLocalityConfirmation: false })
  )
  await AsyncStorage.setItem(LocalStorageKeys.WitnessSettings, JSON.stringify({ enableReporting: false }))
})

afterEach(async () => {
  for (const client of clients.splice(0)) client.shutdown()
  // Whatever a handler still has in flight finishes before its agent goes.
  await settle(500)
  resetTspCapabilityQuestions()
  for (const agent of running.splice(0)) await agent.shutdown()
  hub.clear()
  jest.restoreAllMocks()
  jest.spyOn(Date, 'now').mockRestore()
})

afterAll(() => removeStoreDir(storeDir))

// ---- the cases -------------------------------------------------------------------------------------------------

describe('the exchange session facade, over a real exchange between two agents', () => {
  test('1. RCE 5 to RCE 5: invite, accept, consent, and both sessions end confirmed as Trust Tasks', async () => {
    const alice = await makePhone('alice')
    const bob = await makePhone('bob')
    const aliceClient = clientFor(alice, 'Alice', true)
    const bobClient = clientFor(bob, 'Bob', true)
    const told = { alice: [] as string[], bob: [] as string[] }
    aliceClient.on('session', (s) => told.alice.push(s.connectionId))
    bobClient.on('session', (s) => told.bob.push(s.connectionId))

    const { inviterSide, inviteeSide } = await inviteAndAccept(aliceClient, bobClient)
    const outcomes = await settleBoth(inviterSide, inviteeSide)

    expect(outcomes).toEqual([{ state: 'confirmed' }, { state: 'confirmed' }])
    for (const session of [inviterSide, inviteeSide]) {
      expect(session.state).toBe('confirmed')
      expect(session.dialect).toBe('trustTask')
    }
    // Each client was told of one session, on a connection its own agent holds and the other does not.
    expect(told).toEqual({ alice: [inviterSide.connectionId], bob: [inviteeSide.connectionId] })
    expect(await alice.modules.didcomm.connections.findById(inviterSide.connectionId)).not.toBeNull()
    expect(await bob.modules.didcomm.connections.findById(inviterSide.connectionId)).toBeNull()
    expect(await bob.modules.didcomm.connections.findById(inviteeSide.connectionId)).not.toBeNull()
    expect(await alice.modules.didcomm.connections.findById(inviteeSide.connectionId)).toBeNull()
    expect(aliceClient.sessions()).toEqual([])
    expect(bobClient.sessions()).toEqual([])

    // What confirmed stands on: each side holds the other's relationship credential.
    for (const agent of [alice, bob]) {
      const held = await waitFor(async () => {
        const found = await relationshipCredentials(agent)
        return found.length > 0 ? found : undefined
      }, 'each side holds the other relationship credential')
      expect(held).toHaveLength(1)
    }
  }, 90000)

  test('2. the consenting side declines: both sessions end did-not-finish, declined', async () => {
    const alice = await makePhone('alice')
    const bob = await makePhone('bob')
    const aliceClient = clientFor(alice, 'Alice', false)
    const bobClient = clientFor(bob, 'Bob', false)

    const { inviterSide, inviteeSide } = await inviteAndAccept(aliceClient, bobClient)
    const outcomes = await settleBoth(inviterSide, inviteeSide)

    expect(outcomes).toEqual([
      { state: 'didNotFinish', error: 'declined' },
      { state: 'didNotFinish', error: 'declined' },
    ])
    expect(await relationshipCredentials(alice)).toHaveLength(0)
    expect(await relationshipCredentials(bob)).toHaveLength(0)
  }, 90000)

  test('CONTROL: with nobody to consent, neither session settles in the time case 1 takes', async () => {
    const alice = await makePhone('alice')
    const bob = await makePhone('bob')
    const aliceClient = clientFor(alice, 'Alice')
    const bobClient = clientFor(bob, 'Bob')

    const { inviterSide, inviteeSide } = await inviteAndAccept(aliceClient, bobClient)

    await expect(settleBoth(inviterSide, inviteeSide, 8000)).rejects.toThrow(/did not settle/)
    expect(inviterSide.state).not.toBe('confirmed')
    expect(inviteeSide.state).not.toBe('confirmed')
  }, 90000)
})
