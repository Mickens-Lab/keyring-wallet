/**
 * @jest-environment node
 *
 * The relationship-credential exchange end to end, between two real Credo agents on real Askar stores in this one
 * process, driven only through the app's own handlers: setupVrcConnectionHandler and setupTrustTasksInbound (what
 * useBCAgentSetup.ts starts on a phone), createRelationshipInvitation and connectFromInvitation (the invite and the
 * scan), respondToRelationshipProposal (the consent sheet's call) and stopExchange (the exchange screen's Stop).
 * Nothing in the exchange is mocked: the DIDComm messages, the Trust Task documents and their proofs, the signed
 * credentials and the records they leave are all real. The agents deliver to each other in memory (the transport
 * of didcommMixedVersions.credo.test.ts), so nothing touches a network.
 *
 * Why it exists: the exchange code is about to be split out of vrc-manager.ts and ceremony.ts into a headless SDK.
 * This suite is the safety net for that work and must stay green before and after every step of it. It asserts on
 * what each side holds at the end (credentials, relationship DIDs, retained documents, the flow state the overlay
 * reads), not on which function was called, so it survives a move of the code and fails when behaviour changes.
 *
 *  1. Both sides on this build: the exchange runs as Trust Tasks and reaches the confirmed state. Each side holds the
 *     other's relationship credential and contact card, and the relationship DIDs match across the two sides.
 *     Which side proposes is read from what happened (the side asked for consent is the responder), not restated.
 *  2. The consenting side declines: both flows end declined, and no relationship credential is stored on either side.
 *  3. One side stops mid-way (Stop, while it waits for the other's consent): both flows end cancelled, and no
 *     relationship credential is stored on either side.
 *  4. A peer that announces RCE version 3 (an older build, scripted here from its wire format) gets the legacy
 *     dialect: the credential goes out as an issue-credential offer, and no Trust Task document is sent at all.
 *  Every relationship credential and contact card a side holds, in each case, is verified as a verifier would:
 *     its proof checks against its issuer's key, and that key is the issuer's own. A change that signs with another
 *     key, or signs other bytes than the ones delivered, fails the cases, not only a change of proof type.
 *  CONTROL: case 1 with the inbound `vrc/relationships/issue` handler broken is not confirmed, so case 1's checks
 *     can fail.
 *  CONTROL: a held credential and card from case 1 with one field changed do not verify, so the proof checks can
 *     fail.
 *
 * The phone's settings that need hardware or a witness are off: hardware attestation, witnessing and the locality
 * check (the stored Preferences the handlers read), and no witness connection is registered.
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
  W3cJsonLdVerifiableCredential,
  type W3cCredentialRecord,
} from '@credo-ts/core'
import {
  DidCommAutoAcceptCredential,
  DidCommCredentialRole,
  DidCommCredentialState,
  DidCommCredentialV2Protocol,
  DidCommJsonLdCredentialFormatService,
  DidCommMessageReceiver,
  DidCommModule,
  type DidCommConnectionRecord,
  type DidCommCredentialExchangeRecord,
  type DidCommInboundTransport,
  type DidCommOutboundPackage,
  type DidCommOutboundTransport,
} from '@credo-ts/didcomm'
import { agentDependencies } from '@credo-ts/node'
import * as issue from '@openvtc/trust-tasks/vrc/relationships/issue/0.1/payload'
import * as propose from '@openvtc/trust-tasks/vrc/relationships/propose/0.1/payload'
import { askarNodeJS as askar } from '@openwallet-foundation/askar-nodejs'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { LocalStorageKeys } from '../../../src/constants'
import { respondToRelationshipProposal, setupTrustTasksInbound } from '../../../src/modules/trust-tasks/ceremony'
import { EphemeralKeyManagementService } from '../../../src/modules/trust-tasks/module/EphemeralKeyManagementService'
import { resetTspCapabilityQuestions } from '../../../src/modules/trust-tasks/module/contactTspCapability'
import { EPHEMERAL_KMS_BACKEND } from '../../../src/modules/trust-tasks/module/vtaKeys'
import { trustTaskRegistry } from '../../../src/modules/trust-tasks/registry'
import { TrustTaskDocumentRepository } from '../../../src/modules/trust-tasks/services/TrustTaskDocumentRepository'
import { createVrcDocumentLoader } from '../../../src/modules/vrc/createVrcDocumentLoader'
import { appExchangeHost } from '../../../src/modules/vrc/exchange/appHost'
import { setExchangeHost } from '../../../src/modules/vrc/exchange/host'
import { stopExchange } from '../../../src/modules/vrc/lateStep'
import { AttestationStorageModule } from '../../../src/modules/vrc/module/AttestationStorageModule'
import { DataIntegritySuiteModule } from '../../../src/modules/vrc/module/DataIntegritySuiteModule'
import { RelationshipDidModule } from '../../../src/modules/vrc/module/RelationshipDidModule'
import { RelationshipDidRepository } from '../../../src/modules/vrc/repositories/RelationshipDidRepository'
import { buildRCardTemplate } from '../../../src/modules/vrc/types/rcard'
import { storeRCardTemplate } from '../../../src/modules/vrc/services/rCardCredential'
import {
  createRelationshipInvitation,
  RCE_PROTOCOL_VERSION,
  setupVrcConnectionHandler,
} from '../../../src/modules/vrc/vrc-manager'
import { vrcFlowStore } from '../../../src/modules/vrc/witnessStatusStore'
import { connectFromInvitation } from '../../../src/utils/helpers'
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

type Side = { agent: Agent; connection: DidCommConnectionRecord }

/** One phone shows a relationship invitation, the other scans it; both sides' completed connections. */
async function connect(inviter: Agent, invitee: Agent): Promise<{ inviterSide: Side; inviteeSide: Side }> {
  const { record, invitationUrl } = await createRelationshipInvitation(inviter, 'Inviter', 'bidirectional')
  const inviteeOob = await connectFromInvitation(invitationUrl, invitee as never, false, false, 'Invitee')
  const [inviteeConnection] = await invitee.modules.didcomm.connections.findAllByOutOfBandId(inviteeOob.id)
  const inviteeReady = await invitee.modules.didcomm.connections.returnWhenIsConnected(inviteeConnection.id, {
    timeoutMs: 20000,
  })
  const inviterConnection = await waitFor(
    async () => (await inviter.modules.didcomm.connections.findAllByOutOfBandId(record.id))[0],
    'the inviter has a connection'
  )
  const inviterReady = await inviter.modules.didcomm.connections.returnWhenIsConnected(inviterConnection.id, {
    timeoutMs: 20000,
  })
  return {
    inviterSide: { agent: inviter, connection: inviterReady },
    inviteeSide: { agent: invitee, connection: inviteeReady },
  }
}

// ---- reading what a side holds ---------------------------------------------------------------------------------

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

type Proof = { type?: string; verificationMethod?: string }

type Credential = {
  type?: string | string[]
  issuer?: string | { id?: string }
  credentialSubject?: { id?: string } | { id?: string }[]
  proof?: Proof | Proof[]
}

const json = (record: W3cCredentialRecord): Credential => JsonTransformer.toJSON(record.firstCredential) as Credential
const typesOf = (c: Credential): string[] => (Array.isArray(c.type) ? c.type : c.type ? [c.type] : [])
const issuerOf = (c: Credential): string | undefined => (typeof c.issuer === 'string' ? c.issuer : c.issuer?.id)
const subjectOf = (c: Credential): string | undefined =>
  (Array.isArray(c.credentialSubject) ? c.credentialSubject[0] : c.credentialSubject)?.id
const proofsOf = (c: Credential): Proof[] => (Array.isArray(c.proof) ? c.proof : c.proof ? [c.proof] : [])
const proofTypeOf = (c: Credential): string | undefined => proofsOf(c)[0]?.type

/** The credential's own proof, checked by this side's agent as any verifier would: the signature over the signed
 * content, by the key its verification method names, resolved from the issuer's DID. */
async function verify(agent: Agent, c: Credential): Promise<{ isValid: boolean; error?: string }> {
  const credential = JsonTransformer.fromJSON(c, W3cJsonLdVerifiableCredential)
  const result = await agent.w3cCredentials.verifyCredential({ credential })
  return result.isValid ? { isValid: true } : { isValid: false, error: result.error?.message ?? 'not valid' }
}

/** A held credential is signed, by a key of its issuer's own DID, over exactly the content it holds. */
async function expectSignedByIssuer(agent: Agent, c: Credential): Promise<void> {
  const issuer = issuerOf(c)
  expect(issuer).toBeTruthy()
  const proofs = proofsOf(c)
  expect(proofs.length).toBeGreaterThan(0)
  for (const proof of proofs) expect(proof.verificationMethod?.startsWith(`${issuer}#`)).toBe(true)
  expect(await verify(agent, c)).toEqual({ isValid: true })
}

/** The credentials of one type this side holds (relationship credentials, contact cards). */
async function held(agent: Agent, type: 'RelationshipCredential' | 'RelationshipCard'): Promise<Credential[]> {
  return (await agent.w3cCredentials.getAll()).map(json).filter((c) => typesOf(c).includes(type))
}

/** This side's relationship-DID record for the connection: its own DID and the one the other side gave it. */
async function relationshipOf(side: Side) {
  const repository = side.agent.dependencyManager.resolve(RelationshipDidRepository)
  return repository.findByConnectionDid(side.agent.context, side.connection.theirDid as string)
}

/** The Trust Task documents this side retained on the connection, sent and received: their type and issuer. */
async function documentsOf(side: Side): Promise<{ type: string; issuer: string }[]> {
  const repository = side.agent.dependencyManager.resolve(TrustTaskDocumentRepository)
  const all = await repository.findByQuery(side.agent.context, { connectionId: side.connection.id })
  return all.map((r) => ({ type: String(r.document.type), issuer: String(r.document.issuer) }))
}

const documentTypes = async (side: Side): Promise<string[]> => (await documentsOf(side)).map((d) => d.type)

/**
 * Case 1's whole check, kept in one place so the control can run it too: the confirmed state on both sides, each
 * holding the other's relationship credential and contact card, the relationship DIDs matching across.
 */
async function expectConfirmed(proposer: Side, responder: Side, timeoutMs = 30000): Promise<void> {
  for (const side of [proposer, responder]) {
    await waitFor(() => vrcFlowStore.isExchangeComplete(side.connection.id), 'both sides confirm', timeoutMs)
    expect(vrcFlowStore.getDialect(side.connection.id)).toBe('trust-tasks')
    expect(vrcFlowStore.flowEndedWith(side.connection.id)).toBeUndefined()
  }

  const p = await relationshipOf(proposer)
  const r = await relationshipOf(responder)
  expect(p?.myRelationshipDid).toMatch(/^did:peer:0/)
  expect(r?.myRelationshipDid).toMatch(/^did:peer:0/)
  expect(p?.myRelationshipDid).not.toBe(r?.myRelationshipDid)
  // Each side holds the DID the other one made for this relationship.
  expect(p?.counterpartyRelationshipDid).toBe(r?.myRelationshipDid)
  expect(r?.counterpartyRelationshipDid).toBe(p?.myRelationshipDid)
  expect(p?.counterpartyRceVersion).toBeGreaterThanOrEqual(4)
  expect(r?.counterpartyRceVersion).toBeGreaterThanOrEqual(4)

  for (const [me, them] of [
    [p, r],
    [r, p],
  ] as const) {
    const side = me === p ? proposer : responder
    // The other side's relationship credential: issued by its relationship DID, about this side's, data-integrity.
    const vrcs = await waitFor(async () => {
      const found = await held(side.agent, 'RelationshipCredential')
      return found.length > 0 ? found : undefined
    }, 'each side holds the other relationship credential')
    expect(vrcs).toHaveLength(1)
    expect(issuerOf(vrcs[0])).toBe(them?.myRelationshipDid)
    expect(subjectOf(vrcs[0])).toBe(me?.myRelationshipDid)
    expect(proofTypeOf(vrcs[0])).toBe('DataIntegrityProof')
    await expectSignedByIssuer(side.agent, vrcs[0])
    // And its contact card, from the same relationship DID.
    const cards = await waitFor(async () => {
      const found = await held(side.agent, 'RelationshipCard')
      return found.length > 0 ? found : undefined
    }, 'each side holds the other contact card')
    expect(cards).toHaveLength(1)
    expect(issuerOf(cards[0])).toBe(them?.myRelationshipDid)
    expect(subjectOf(cards[0])).toBe(me?.myRelationshipDid)
    await expectSignedByIssuer(side.agent, cards[0])
  }

  // The Trust Task legs ran, and each side's delivery was receipted by the other: each side keeps the receipt it
  // sent and the one it got, and the one it got is the other side's.
  for (const side of [proposer, responder]) {
    const receiptFromThem = { type: `${issue.TYPE_URI}#response`, issuer: side.connection.theirDid }
    const docs = await waitFor(async () => {
      const found = await documentsOf(side)
      return found.some((d) => d.type === receiptFromThem.type && d.issuer === receiptFromThem.issuer)
        ? found
        : undefined
    }, 'each side has the receipt for its delivery')
    expect(docs).toEqual(
      expect.arrayContaining([
        { type: propose.TYPE_URI, issuer: proposer === side ? side.connection.did : side.connection.theirDid },
        {
          type: `${propose.TYPE_URI}#response`,
          issuer: proposer === side ? side.connection.theirDid : side.connection.did,
        },
        { type: issue.TYPE_URI, issuer: side.connection.did },
        { type: issue.TYPE_URI, issuer: side.connection.theirDid },
        { type: `${issue.TYPE_URI}#response`, issuer: side.connection.did },
        receiptFromThem,
      ])
    )
  }
}

/** A connected pair of phones on this build, up to the point where the responder is asked for consent. */
async function pairUntilConsent(): Promise<{ proposer: Side; responder: Side }> {
  const alice = await makePhone('alice')
  const bob = await makePhone('bob')
  const { inviterSide, inviteeSide } = await connect(alice, bob)
  // The roles as they happened: the side asked for consent is the responder, and the other one proposed.
  const sides = [inviterSide, inviteeSide]
  const asked = await waitFor(() => {
    const found = sides.filter((side) => vrcFlowStore.getProposalPrompt(side.connection.id))
    return found.length > 0 ? found : undefined
  }, 'one side is asked for consent')
  expect(asked).toHaveLength(1)
  const [responder] = asked
  const proposer = sides.find((side) => side !== responder) as Side
  expect(vrcFlowStore.getProposalPrompt(proposer.connection.id)).toBeUndefined()
  expect(vrcFlowStore.getStatus(proposer.connection.id)).toBe('proposed')
  return { proposer, responder }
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

describe('the relationship-credential exchange between two real agents, through the app handlers', () => {
  test('this build announces an RCE version that speaks the Trust Task dialect', () => {
    // Cases 1 to 3 rest on it: both sides announce RCE_PROTOCOL_VERSION.
    expect(RCE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(4)
  })

  test('1. both on this build: consent, then each holds the other credential and card, DIDs matching', async () => {
    const { proposer, responder } = await pairUntilConsent()
    expect(vrcFlowStore.getDialect(proposer.connection.id)).toBe('trust-tasks')

    await respondToRelationshipProposal(responder.agent, responder.connection.id, true)

    await expectConfirmed(proposer, responder)
    expect(vrcFlowStore.getProposalPrompt(responder.connection.id)).toBeUndefined()
  }, 90000)

  test('2. the consenting side declines: both flows end declined, and no credential is stored', async () => {
    const { proposer, responder } = await pairUntilConsent()

    await respondToRelationshipProposal(responder.agent, responder.connection.id, false)

    await waitFor(() => vrcFlowStore.flowEndedWith(proposer.connection.id) === 'declined', 'the proposer hears no')
    expect(vrcFlowStore.flowEndedWith(responder.connection.id)).toBe('declined')
    await settle()
    for (const side of [proposer, responder]) {
      expect(vrcFlowStore.isExchangeComplete(side.connection.id)).toBe(false)
      expect(vrcFlowStore.getStatus(side.connection.id)).toBe('idle')
      expect(await held(side.agent, 'RelationshipCredential')).toHaveLength(0)
      expect(await documentTypes(side)).not.toContain(issue.TYPE_URI)
    }
    expect(vrcFlowStore.getProposalPrompt(responder.connection.id)).toBeUndefined()
  }, 90000)

  test('3. one side stops mid-way: both flows end cancelled, and no credential is stored', async () => {
    const { proposer, responder } = await pairUntilConsent()
    // The proposer waits for the other person's consent, and presses Stop.
    expect(vrcFlowStore.getStatus(proposer.connection.id)).toBe('proposed')

    await stopExchange(proposer.agent, proposer.connection.id)

    expect(vrcFlowStore.flowEndedWith(proposer.connection.id)).toBe('cancelled')
    await waitFor(
      () => vrcFlowStore.flowEndedWith(responder.connection.id) === 'cancelled',
      'the responder hears the stop'
    )
    await settle()
    for (const side of [proposer, responder]) {
      expect(vrcFlowStore.isExchangeComplete(side.connection.id)).toBe(false)
      expect(vrcFlowStore.getStatus(side.connection.id)).toBe('idle')
      expect(await held(side.agent, 'RelationshipCredential')).toHaveLength(0)
      expect(await documentTypes(side)).not.toContain(issue.TYPE_URI)
    }
  }, 90000)

  test('4. a peer that announces RCE 3 gets the legacy dialect: an issue-credential offer, no Trust Task', async () => {
    const dialects = jest.spyOn(vrcFlowStore, 'setDialect')
    const phone = await makePhone('phone')
    // An older build, scripted from what it sends: no handlers of this build, its own relationship DID, and the
    // announcement with version 3. It accepts each offer by hand, as its person would.
    const older = await makeAgent('older')
    const { inviterSide, inviteeSide } = await connect(phone, older)
    const created = await older.dids.create({
      method: 'peer',
      options: { numAlgo: PeerDidNumAlgo.InceptionKeyWithoutDoc, createKey: { type: { kty: 'OKP', crv: 'Ed25519' } } },
    } as never)
    const olderDid = created.didState.did as string
    await older.modules.didcomm.basicMessages.sendMessage(
      inviteeSide.connection.id,
      `This is my relationship DID: vrc:relationshipDid:${olderDid} vrc:rceVersion:3`
    )

    // The phone offers its relationship credential and its contact card over issue-credential.
    const offers = await waitFor(async () => {
      const found = await older.modules.didcomm.credentials.findAllByQuery({
        state: DidCommCredentialState.OfferReceived,
      })
      return found.length === 2 ? found : undefined
    }, 'the older build has two offers')
    for (const offer of offers) {
      await older.modules.didcomm.credentials.acceptOffer({ credentialExchangeRecordId: offer.id })
    }

    const phoneRecord = await relationshipOf(inviterSide)
    expect(phoneRecord?.counterpartyRelationshipDid).toBe(olderDid)
    expect(phoneRecord?.counterpartyRceVersion).toBe(3)

    // The older build holds both, issued by the phone's relationship DID, about its own.
    const vrcs = await waitFor(async () => {
      const found = await held(older, 'RelationshipCredential')
      return found.length > 0 ? found : undefined
    }, 'the older build holds the relationship credential')
    expect(vrcs).toHaveLength(1)
    expect(issuerOf(vrcs[0])).toBe(phoneRecord?.myRelationshipDid)
    expect(subjectOf(vrcs[0])).toBe(olderDid)
    // RCE 3 reads data integrity proofs.
    expect(proofTypeOf(vrcs[0])).toBe('DataIntegrityProof')
    await expectSignedByIssuer(older, vrcs[0])
    const cards = await waitFor(async () => {
      const found = await held(older, 'RelationshipCard')
      return found.length > 0 ? found : undefined
    }, 'the older build holds the contact card')
    expect(cards).toHaveLength(1)
    expect(issuerOf(cards[0])).toBe(phoneRecord?.myRelationshipDid)
    await expectSignedByIssuer(older, cards[0])

    // On the phone: both went out as issue-credential exchanges it issued, and they completed.
    const issued = await waitFor(async () => {
      const found = await phone.modules.didcomm.credentials.findAllByQuery({
        connectionId: inviterSide.connection.id,
        role: DidCommCredentialRole.Issuer,
      })
      return found.length === 2 &&
        found.every((r: DidCommCredentialExchangeRecord) => r.state === DidCommCredentialState.Done)
        ? found
        : undefined
    }, 'the phone sees both issue-credential exchanges done')
    expect(issued).toHaveLength(2)

    // The legacy dialect ran: the overlay's dialect is legacy, it says the offer went, and no Trust Task document
    // was sent or received on either side.
    expect(vrcFlowStore.getDialect(inviterSide.connection.id)).toBe('legacy')
    expect(dialects.mock.calls.filter(([, dialect]) => dialect === 'trust-tasks')).toHaveLength(0)
    expect(vrcFlowStore.hasSentOfferFlag(inviterSide.connection.id)).toBe(true)
    expect(await documentTypes(inviterSide)).toEqual([])
    expect(await held(phone, 'RelationshipCredential')).toHaveLength(0)
  }, 90000)

  test('CONTROL: with the inbound issue handler broken, case 1 is not confirmed', async () => {
    const registration = trustTaskRegistry.get(issue.TYPE_URI)
    if (!registration) throw new Error('test setup: the issue task is not registered')
    // Each side drops the other's delivery on the floor: nothing stored, no receipt.
    jest.spyOn(registration, 'handleRequest').mockImplementation(async () => undefined)

    const { proposer, responder } = await pairUntilConsent()
    await respondToRelationshipProposal(responder.agent, responder.connection.id, true)

    // A short wait: unbroken, case 1 confirms within a few seconds.
    await expect(expectConfirmed(proposer, responder, 8000)).rejects.toThrow(/timed out .* both sides confirm/)
    expect(await held(proposer.agent, 'RelationshipCredential')).toHaveLength(0)
    expect(await held(responder.agent, 'RelationshipCredential')).toHaveLength(0)
  }, 90000)

  test('CONTROL: a held credential or card with one field changed does not verify', async () => {
    const { proposer, responder } = await pairUntilConsent()
    await respondToRelationshipProposal(responder.agent, responder.connection.id, true)
    await expectConfirmed(proposer, responder)

    for (const side of [proposer, responder]) {
      for (const type of ['RelationshipCredential', 'RelationshipCard'] as const) {
        const [original] = await held(side.agent, type)
        // Unchanged, it verifies (expectConfirmed checked it); with its subject changed, the same check refuses it.
        const tampered = JSON.parse(JSON.stringify(original)) as Credential & { credentialSubject: { id?: string } }
        tampered.credentialSubject.id = 'did:example:someone-else'
        const result = await verify(side.agent, tampered)
        expect(result.isValid).toBe(false)
        await expect(expectSignedByIssuer(side.agent, tampered)).rejects.toThrow()
      }
    }
  }, 90000)
})
