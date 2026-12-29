/**
 * Ceremony tests — `credential-exchange/{query,present}`
 * (happy path only; `pending/*` defer-for-consent is out of scope here).
 *
 * A verifier's `credential-exchange/query` carries a bare DCQL query, no
 * `#response` variant exists, and the wallet's answer is a SEPARATE
 * `credential-exchange/present` document on the query's own thread — mirrors
 * `handleInboundPropose`/`respondToRelationshipProposal`'s consent-gate shape,
 * but keyed by the query document's own id (a wallet can hold prompts from
 * more than one verifier connection at once, unlike a relationship proposal).
 *
 * `signDocumentProof` is mocked (real crypto is covered in
 * documentProof.test.ts); DCQL matching and the challenge-bound VP
 * construction are exercised for real against a fake `DcqlService`/
 * `w3cCredentials`.
 */
import { DidCommMessageSender, DidCommMessageHandlerRegistry } from '@credo-ts/didcomm'
import { InjectionSymbols, EventEmitter, DcqlService, ClaimFormat, W3cCredentialRecord } from '@credo-ts/core'
import * as credentialExchangePresent from '@openvtc/trust-tasks/credential-exchange/present/0.1/payload'
import * as credentialExchangeQuery from '@openvtc/trust-tasks/credential-exchange/query/0.1/payload'

import { respondToCredentialExchangeQuery, setupTrustTasksInbound } from '../ceremony'
import { credentialExchangeStore } from '../credentialExchangeStore'
import { TrustTaskMessage } from '../messages/TrustTaskMessage'
import { exchangeStateFor } from '../../vrc/exchange/agentState'
import { RelationshipDidRepository } from '../../vrc/repositories/RelationshipDidRepository'
import { readOneClock } from '../../../../__tests__/helpers/oneClock'
import { badgeCredential } from './fixtures/badgeCredential'

// DCQL `type_values` matches against a stored credential's JSON-LD EXPANDED
// type IRIs (Credo's `expandedTypes` tag), not its raw compact `type` array —
// see builtinTasks.ts's `matchDcqlQuery` doc comment.
const EXPANDED_TYPES = [
  'https://www.w3.org/2018/credentials#VerifiableCredential',
  'https://example.org/dtg#DTGCredential',
  'https://example.org/dtg#RelationshipCredential',
]

const STORED_CREDENTIAL_JSON = {
  '@context': ['https://www.w3.org/ns/credentials/v2'],
  type: ['VerifiableCredential', 'DTGCredential', 'RelationshipCredential'],
  issuer: 'did:peer:0zMyRel',
  credentialSubject: { id: 'did:peer:0zPeerRel' },
  proof: {
    type: 'DataIntegrityProof',
    cryptosuite: 'eddsa-rdfc-2022',
    created: '2026-08-18T00:00:00Z',
    verificationMethod: 'did:peer:0zMyRel#key-1',
    proofPurpose: 'assertionMethod',
    proofValue: 'zStoredCredentialSig',
  },
}

const SIGNED_VP = {
  '@context': ['https://www.w3.org/ns/credentials/v2'],
  type: ['VerifiablePresentation'],
  holder: 'did:peer:4aaa',
  verifiableCredential: [STORED_CREDENTIAL_JSON],
  proof: { type: 'Ed25519Signature2018', challenge: 'stub', domain: 'stub' },
}

const STUB_PROOF = {
  type: 'DataIntegrityProof',
  cryptosuite: 'eddsa-jcs-2022',
  created: '2026-09-04T00:00:00Z',
  verificationMethod: 'did:peer:4aaa#key-1',
  proofPurpose: 'assertionMethod',
  proofValue: 'zStubForPipelineShapeOnly',
}

jest.mock('../documentProof', () => ({
  ...jest.requireActual('../documentProof'),
  signDocumentProof: jest.fn(async (_agent: unknown, document: Record<string, unknown>) => ({
    ...document,
    proof: STUB_PROOF,
  })),
}))

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { signDocumentProof: mockedSign } = require('../documentProof') as { signDocumentProof: jest.Mock }

jest.mock('../../vrc/exchange/relationship', () => ({
  RCE_PROTOCOL_VERSION: 4,
  getOrCreateRelationshipDid: jest.fn(async () => 'did:peer:0zMyRel'),
  getConnectedWitnessConnectionId: jest.fn(() => undefined),
  issueRCardForAcceptedExchange: jest.fn(async () => undefined),
}))

// ---- a minimal fake agent (DCQL-aware) --------------------------------------

function makeFakeAgent(options: {
  myDid: string
  theirDid: string
  canBeSatisfied: boolean
  /** The Wallet's credential records, in place of the one relationship credential. */
  records?: unknown[]
  /**
   * Record ids Credo's DCQL check rejects. It accepts every other record the Wallet holds, community badges included,
   * as the real check reads them all.
   */
  dcqlRejects?: string[]
}) {
  const connectionId = 'conn-1'
  const stored: unknown[] = []
  const sentMessages: TrustTaskMessage[] = []
  const relationshipRepo = { updateCounterpartyRelationshipDid: jest.fn(async () => null) }
  const registrations = new Map<unknown, { useFactory: (c: unknown) => unknown } | { instance: unknown }>()
  const singletons = new Map<unknown, unknown>()

  const container = {
    isRegistered: (token: unknown) => registrations.has(token) || singletons.has(token),
    register: (token: unknown, provider: { useFactory: (c: unknown) => unknown }) => {
      registrations.set(token, provider)
    },
    resolve: (token: unknown): unknown => {
      if (singletons.has(token)) return singletons.get(token)
      const registration = registrations.get(token)
      if (registration && 'useFactory' in registration) {
        const instance = registration.useFactory(container)
        singletons.set(token, instance)
        return instance
      }
      throw new Error(`fake container cannot resolve ${String(token)}`)
    },
  }

  singletons.set(InjectionSymbols.StorageService, {
    save: async (_ctx: unknown, record: unknown) => {
      stored.push(record)
    },
    update: async () => undefined,
    findByQuery: async (_ctx: unknown, _cls: unknown, query: Record<string, string>) =>
      stored.filter((r) =>
        Object.entries(query).every(
          ([k, v]) => ((r as { getTags: () => Record<string, unknown> }).getTags() ?? {})[k] === v
        )
      ),
  })
  singletons.set(EventEmitter, { emit: () => undefined })
  singletons.set(RelationshipDidRepository, relationshipRepo)
  singletons.set(DidCommMessageSender, {
    sendMessage: async (outbound: { message: TrustTaskMessage }) => {
      sentMessages.push(outbound.message)
    },
  })
  // matchDcqlQuery selects the concrete records directly against
  // w3cCredentials.getAll() (not Credo's openid4vc holder API — see that
  // function's doc comment for why), and keeps those DCQL accepts too. With no
  // records given, the one relationship credential is held only when the
  // query is satisfiable, matching how the real DcqlService/stored-record
  // pairing behaves.
  const currentRecords = (): unknown[] =>
    options.records
      ? options.records
      : options.canBeSatisfied
        ? [
            {
              id: 'rel-1',
              firstCredential: { ...STORED_CREDENTIAL_JSON, claimFormat: ClaimFormat.LdpVc },
              getTags: () => ({ expandedTypes: EXPANDED_TYPES }),
            },
          ]
        : []
  const rejected = new Set(options.dcqlRejects ?? [])
  const getCredentialsForRequest = jest.fn(async () => {
    const valid = currentRecords()
      .filter((record) => !rejected.has((record as { id: string }).id))
      .map((record) => ({ record }))
    return {
      can_be_satisfied: options.canBeSatisfied,
      credential_matches: options.canBeSatisfied ? { cred1: { success: true, valid_credentials: valid } } : {},
    }
  })
  singletons.set(DcqlService, { getCredentialsForRequest })

  let capturedHandler: ((ctx: unknown) => Promise<unknown>) | undefined
  singletons.set(DidCommMessageHandlerRegistry, {
    registerMessageHandler: (handler: { handle: (ctx: unknown) => Promise<unknown> }) => {
      capturedHandler = handler.handle
    },
  })

  const signPresentation = jest.fn(async () => SIGNED_VP)
  const getAll = jest.fn(async () => currentRecords())

  const agent = {
    context: {},
    config: { logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() } },
    dependencyManager: { container, registerSingleton: () => undefined },
    dids: {
      resolveDidDocument: async () => ({
        verificationMethod: [{ id: 'did:peer:4aaa#key-1', type: 'Multikey', controller: 'did:peer:4aaa' }],
      }),
    },
    w3cCredentials: {
      signPresentation,
      getAll,
    },
    modules: {
      didcomm: {
        connections: {
          getById: async () => ({
            id: connectionId,
            did: options.myDid,
            theirDid: options.theirDid,
            theirLabel: 'Real Verifier Inc.',
          }),
        },
      },
    },
  }
  return {
    agent: agent as never,
    sentMessages,
    connectionId,
    getCredentialsForRequest,
    getAll,
    signPresentation,
    capturedHandlerRef: () => capturedHandler,
  }
}

const deliver = async (
  handlerRef: () => ((ctx: unknown) => Promise<unknown>) | undefined,
  document: Record<string, unknown>,
  connection?: { id: string; did: string; theirDid: string }
) => {
  const handler = handlerRef()
  if (!handler) throw new Error('handler not registered')
  await handler({ message: new TrustTaskMessage({ document }), connection })
}

const inboundQuery = (id = 'qqqq1111-1111-4111-8111-111111111111') => ({
  id,
  type: credentialExchangeQuery.TYPE_URI,
  threadId: id,
  issuer: 'did:peer:4zzz',
  recipient: 'did:peer:4aaa',
  issuedAt: new Date().toISOString(),
  payload: {
    dcql_query: { credentials: [{ id: 'cred1', format: 'ldp_vc', meta: { type_values: [EXPANDED_TYPES] } }] },
    nonce: 'server-nonce',
    purpose: 'Prove membership',
  },
})

afterEach(() => {
  jest.clearAllMocks()
})

// The pipeline reads Date.now() and the fixtures stamp with new Date(): one clock (see the helper).
readOneClock()

describe('an inbound credential-exchange query', () => {
  test('a satisfiable query surfaces a consent prompt and sends nothing', async () => {
    const fake = makeFakeAgent({ myDid: 'did:peer:4aaa', theirDid: 'did:peer:4zzz', canBeSatisfied: true })
    setupTrustTasksInbound(fake.agent)

    await deliver(fake.capturedHandlerRef, inboundQuery(), {
      id: fake.connectionId,
      did: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
    })

    expect(fake.sentMessages).toHaveLength(0)
    expect(fake.getCredentialsForRequest).toHaveBeenCalled()
    const prompt = credentialExchangeStore.getQueryPrompt('qqqq1111-1111-4111-8111-111111111111')
    expect(prompt).toMatchObject({
      verifierLabel: 'Real Verifier Inc.',
      purpose: 'Prove membership',
      choiceRequired: false,
    })
    // The one credential that answers is on the prompt, to be shown before anything is shared.
    expect(prompt?.candidates.map((c) => c.id)).toEqual(['rel-1'])
    expect(prompt?.candidates[0].credentialJson).toMatchObject({ issuer: 'did:peer:0zMyRel' })
    credentialExchangeStore.clearQueryPrompt('qqqq1111-1111-4111-8111-111111111111')
  })

  test('an unsatisfiable query is shown as one nothing answers, and sends nothing', async () => {
    const fake = makeFakeAgent({ myDid: 'did:peer:4aaa', theirDid: 'did:peer:4zzz', canBeSatisfied: false })
    setupTrustTasksInbound(fake.agent)

    await deliver(fake.capturedHandlerRef, inboundQuery('qqqq2222-1111-4111-8111-111111111111'), {
      id: fake.connectionId,
      did: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
    })

    expect(fake.sentMessages).toHaveLength(0)
    expect(credentialExchangeStore.getQueryPrompt('qqqq2222-1111-4111-8111-111111111111')).toMatchObject({
      candidates: [],
    })
    await respondToCredentialExchangeQuery(fake.agent, 'qqqq2222-1111-4111-8111-111111111111', true, 'rel-1')
    expect(fake.sentMessages).toHaveLength(0)
    expect(fake.signPresentation).not.toHaveBeenCalled()
  })
})

describe("the user's answer", () => {
  test('Share sends credential-exchange/present on the query thread, signed', async () => {
    const fake = makeFakeAgent({ myDid: 'did:peer:4aaa', theirDid: 'did:peer:4zzz', canBeSatisfied: true })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqq3333-1111-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, inboundQuery(queryId), {
      id: fake.connectionId,
      did: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
    })

    await respondToCredentialExchangeQuery(fake.agent, queryId, true, 'rel-1')

    expect(fake.sentMessages).toHaveLength(1)
    const doc = fake.sentMessages[0].document as {
      type: string
      threadId: string
      proof: unknown
      payload: { vp_token: unknown }
    }
    expect(doc.type).toBe(credentialExchangePresent.TYPE_URI)
    expect(doc.threadId).toBe(queryId)
    expect(doc.proof).toEqual(STUB_PROOF)
    expect(doc.payload.vp_token).toEqual(SIGNED_VP)
    expect(fake.signPresentation).toHaveBeenCalledWith(
      expect.objectContaining({ challenge: 'server-nonce', domain: 'did:peer:4zzz' })
    )
    expect(mockedSign).toHaveBeenCalledWith(fake.agent, expect.anything(), 'did:peer:4aaa')
    expect(credentialExchangeStore.getQueryPrompt(queryId)).toBeUndefined()
  })

  test('Decline sends nothing and clears the prompt', async () => {
    const fake = makeFakeAgent({ myDid: 'did:peer:4aaa', theirDid: 'did:peer:4zzz', canBeSatisfied: true })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqq4444-1111-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, inboundQuery(queryId), {
      id: fake.connectionId,
      did: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
    })

    await respondToCredentialExchangeQuery(fake.agent, queryId, false)

    expect(fake.sentMessages).toHaveLength(0)
    expect(credentialExchangeStore.getQueryPrompt(queryId)).toBeUndefined()
  })

  test('answering a query id with no pending prompt is a safe no-op', async () => {
    const fake = makeFakeAgent({ myDid: 'did:peer:4aaa', theirDid: 'did:peer:4zzz', canBeSatisfied: true })
    await respondToCredentialExchangeQuery(fake.agent, 'no-such-query', true, 'rel-1')
    expect(fake.sentMessages).toHaveLength(0)
    expect((fake.agent as Logged).config.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('no pending credential-exchange query no-such-query')
    )
  })
})

type Logged = { config: { logger: { warn: jest.Mock } } }

// The prompts are process-wide and each agent's pending queries are its own: a NEW agent object replacing the old one
// in this process (a failed restart, a shutdown and clear) cannot answer what the old one received.
describe('a prompt left showing when a new agent replaces the one the query came to', () => {
  const queryId = 'qqqq5555-1111-4111-8111-111111111111'
  const receive = async () => {
    const before = makeFakeAgent({ myDid: 'did:peer:4aaa', theirDid: 'did:peer:4zzz', canBeSatisfied: true })
    setupTrustTasksInbound(before.agent)
    await deliver(before.capturedHandlerRef, inboundQuery(queryId), {
      id: before.connectionId,
      did: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
    })
    expect(credentialExchangeStore.getQueryPrompt(queryId)).toBeDefined()
    return before
  }
  afterEach(() => credentialExchangeStore.clearQueryPrompt(queryId))

  test("is abandoned when the new agent's token is given, and kept for the agent that received it", async () => {
    const before = await receive()
    const after = makeFakeAgent({ myDid: 'did:peer:4aaa', theirDid: 'did:peer:4zzz', canBeSatisfied: true })
    // CONTROL: the agent that received it keeps it.
    expect(credentialExchangeStore.abandonQueryPromptsNotFor(exchangeStateFor(before.agent))).toEqual([])
    expect(credentialExchangeStore.getQueryPrompt(queryId)).toBeDefined()

    const cleared = jest.fn()
    credentialExchangeStore.on('queryPromptCleared', cleared)
    expect(credentialExchangeStore.abandonQueryPromptsNotFor(exchangeStateFor(after.agent))).toEqual([queryId])
    credentialExchangeStore.off('queryPromptCleared', cleared)
    expect(cleared).toHaveBeenCalledWith({ queryId })
    expect(credentialExchangeStore.getQueryPrompt(queryId)).toBeUndefined()
    expect(after.sentMessages).toHaveLength(0)
    expect(before.sentMessages).toHaveLength(0)
  })

  test('answered through the new agent: nothing is sent, the prompt is cleared, and the log says why', async () => {
    const before = await receive()
    const after = makeFakeAgent({ myDid: 'did:peer:4aaa', theirDid: 'did:peer:4zzz', canBeSatisfied: true })

    await respondToCredentialExchangeQuery(after.agent, queryId, true, 'rel-1')

    expect(after.sentMessages).toHaveLength(0)
    expect(before.sentMessages).toHaveLength(0)
    expect(after.signPresentation).not.toHaveBeenCalled()
    expect(credentialExchangeStore.getQueryPrompt(queryId)).toBeUndefined()
    expect((after.agent as Logged).config.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(`credential-exchange query ${queryId} came to an agent no longer running`)
    )
  })

  test('CONTROL: answered through the agent that received it, Share sends as before', async () => {
    const before = await receive()
    await respondToCredentialExchangeQuery(before.agent, queryId, true, 'rel-1')
    expect(before.sentMessages).toHaveLength(1)
    const warned = (before.agent as Logged).config.logger.warn.mock.calls.map(([line]) => String(line))
    expect(warned.filter((line) => /no pending credential-exchange|no longer running/.test(line))).toEqual([])
  })

  test('a prompt surfaced with no owner is never abandoned', () => {
    credentialExchangeStore.setQueryPrompt({
      queryId,
      connectionId: 'conn-1',
      verifierLabel: 'Real Verifier Inc.',
      purpose: 'Prove membership',
      candidates: [],
      choiceRequired: false,
    })
    expect(credentialExchangeStore.queryPromptOwner(queryId)).toBeUndefined()
    expect(credentialExchangeStore.abandonQueryPromptsNotFor({})).toEqual([])
    expect(credentialExchangeStore.getQueryPrompt(queryId)).toBeDefined()
  })
})

// A community badge is never offered to or sent in a proof (modules/badges/badgesNotInProofs).
describe('a community badge and a credential-exchange query', () => {
  const BADGE_TYPES = [
    'https://www.w3.org/2018/credentials#VerifiableCredential',
    'https://purl.imsglobal.org/spec/vc/ob/vocab.html#OpenBadgeCredential',
  ]
  /** The copy the Wallet keeps of a badge, tagged as the Wallet tags it when it stores one. */
  const badgeRecord = () =>
    new W3cCredentialRecord({
      credentialInstances: [{ credential: badgeCredential() as never }],
      tags: { expandedTypes: BADGE_TYPES },
    })
  /** Not a badge, and matching the same query: the types a badge has, and no achievement. */
  const otherRecord = {
    id: 'other-1',
    firstCredential: { ...STORED_CREDENTIAL_JSON, claimFormat: ClaimFormat.LdpVc },
    getTags: () => ({ expandedTypes: BADGE_TYPES }),
  }
  const badgeQuery = (id: string) => ({
    ...inboundQuery(id),
    payload: {
      dcql_query: { credentials: [{ id: 'cred1', format: 'ldp_vc', meta: { type_values: [BADGE_TYPES] } }] },
      nonce: 'server-nonce',
      purpose: 'Show a badge',
    },
  })
  const connection = (fake: { connectionId: string }) => ({
    id: fake.connectionId,
    did: 'did:peer:4aaa',
    theirDid: 'did:peer:4zzz',
  })

  test('the badge record matches the query as the Wallet reads it (control)', () => {
    const record = badgeRecord()
    expect(record.firstCredential.claimFormat).toBe(ClaimFormat.LdpVc)
    expect((record.getTags() as { expandedTypes?: string[] }).expandedTypes).toEqual(BADGE_TYPES)
  })

  test('a query only a badge matches is shown as one nothing answers, and sends nothing', async () => {
    const fake = makeFakeAgent({
      myDid: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
      canBeSatisfied: true,
      records: [badgeRecord()],
    })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqq5555-1111-4111-8111-111111111111'

    await deliver(fake.capturedHandlerRef, badgeQuery(queryId), connection(fake))

    expect(fake.getAll).toHaveBeenCalled()
    expect(credentialExchangeStore.getQueryPrompt(queryId)).toMatchObject({ candidates: [] })
    expect(fake.sentMessages).toHaveLength(0)
    expect(fake.signPresentation).not.toHaveBeenCalled()
  })

  test('with a badge and another credential matching, the other is what Share presents', async () => {
    const badge = badgeRecord()
    const fake = makeFakeAgent({
      myDid: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
      canBeSatisfied: true,
      // The badge first: were it offered, it would be the first candidate.
      records: [badge, otherRecord],
    })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqq6666-1111-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, badgeQuery(queryId), connection(fake))
    const prompt = credentialExchangeStore.getQueryPrompt(queryId)
    expect(prompt).toMatchObject({ purpose: 'Show a badge', choiceRequired: false })
    expect(prompt?.candidates.map((c) => c.id)).toEqual(['other-1'])

    // Naming the badge sends nothing: it is not a candidate.
    await respondToCredentialExchangeQuery(fake.agent, queryId, true, badge.id)
    expect(fake.sentMessages).toHaveLength(0)

    const secondId = 'qqqq6666-2222-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, badgeQuery(secondId), connection(fake))
    await respondToCredentialExchangeQuery(fake.agent, secondId, true, 'other-1')

    expect(fake.sentMessages).toHaveLength(1)
    const presented = (
      fake.signPresentation.mock.calls as unknown as [{ presentation: { verifiableCredential: unknown } }][]
    )[0][0].presentation
    const types = JSON.stringify(presented.verifiableCredential)
    expect(types).toContain('RelationshipCredential')
    expect(types).not.toContain('OpenBadgeCredential')
  })

  test('a badge DCQL accepts is not offered, nor a credential DCQL rejects: nothing answers', async () => {
    const badge = badgeRecord()
    const fake = makeFakeAgent({
      myDid: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
      canBeSatisfied: true,
      records: [badge, otherRecord],
      // DCQL accepts the badge (it reads every record) and rejects the other one.
      dcqlRejects: ['other-1'],
    })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqq6666-3333-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, badgeQuery(queryId), connection(fake))

    expect(credentialExchangeStore.getQueryPrompt(queryId)).toMatchObject({ candidates: [] })
    await respondToCredentialExchangeQuery(fake.agent, queryId, true, 'other-1')
    await respondToCredentialExchangeQuery(fake.agent, queryId, true, badge.id)
    expect(fake.sentMessages).toHaveLength(0)
    expect(fake.signPresentation).not.toHaveBeenCalled()
  })

  test('a badge kept after the prompt was shown is not presented: Share sends nothing', async () => {
    const records: unknown[] = [otherRecord]
    const fake = makeFakeAgent({ myDid: 'did:peer:4aaa', theirDid: 'did:peer:4zzz', canBeSatisfied: true, records })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqq7777-1111-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, badgeQuery(queryId), connection(fake))
    expect(credentialExchangeStore.getQueryPrompt(queryId)).toBeDefined()

    // By the time the person answers, only a badge matches.
    records.splice(0, records.length, badgeRecord())
    await respondToCredentialExchangeQuery(fake.agent, queryId, true, 'other-1')

    expect(fake.sentMessages).toHaveLength(0)
    expect(fake.signPresentation).not.toHaveBeenCalled()
  })
})

// Every credential that answers is a candidate; the person's choice is what is sent.
describe('several credentials answer a credential-exchange query', () => {
  const relationshipRecord = (id: string, issuer: string) => ({
    id,
    firstCredential: { ...STORED_CREDENTIAL_JSON, issuer, claimFormat: ClaimFormat.LdpVc },
    getTags: () => ({ expandedTypes: EXPANDED_TYPES }),
  })
  const connection = (fake: { connectionId: string }) => ({
    id: fake.connectionId,
    did: 'did:peer:4aaa',
    theirDid: 'did:peer:4zzz',
  })
  const presentedIssuers = (fake: { signPresentation: jest.Mock }) =>
    (
      fake.signPresentation.mock.calls as unknown as [
        { presentation: { verifiableCredential: { issuer?: unknown }[] } },
      ][]
    ).map(([options]) => JSON.stringify(options.presentation.verifiableCredential))

  test('each is on the prompt, and the person must choose', async () => {
    const fake = makeFakeAgent({
      myDid: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
      canBeSatisfied: true,
      records: [relationshipRecord('rel-a', 'did:peer:0zIssuerA'), relationshipRecord('rel-b', 'did:peer:0zIssuerB')],
    })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqq8888-1111-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, inboundQuery(queryId), connection(fake))

    const prompt = credentialExchangeStore.getQueryPrompt(queryId)
    expect(prompt?.candidates.map((c) => c.id)).toEqual(['rel-a', 'rel-b'])
    expect(prompt?.choiceRequired).toBe(true)
    credentialExchangeStore.clearQueryPrompt(queryId)
  })

  test('Share sends the one chosen, not the first', async () => {
    const fake = makeFakeAgent({
      myDid: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
      canBeSatisfied: true,
      records: [relationshipRecord('rel-a', 'did:peer:0zIssuerA'), relationshipRecord('rel-b', 'did:peer:0zIssuerB')],
    })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqq9999-1111-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, inboundQuery(queryId), connection(fake))

    await respondToCredentialExchangeQuery(fake.agent, queryId, true, 'rel-b')

    expect(fake.sentMessages).toHaveLength(1)
    const [presented] = presentedIssuers(fake)
    expect(presented).toContain('did:peer:0zIssuerB')
    expect(presented).not.toContain('did:peer:0zIssuerA')
  })

  test('Share with no credential chosen sends nothing', async () => {
    const fake = makeFakeAgent({
      myDid: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
      canBeSatisfied: true,
      records: [relationshipRecord('rel-a', 'did:peer:0zIssuerA'), relationshipRecord('rel-b', 'did:peer:0zIssuerB')],
    })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqqaaaa-1111-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, inboundQuery(queryId), connection(fake))

    await respondToCredentialExchangeQuery(fake.agent, queryId, true)

    expect(fake.sentMessages).toHaveLength(0)
    expect(fake.signPresentation).not.toHaveBeenCalled()
    expect(credentialExchangeStore.getQueryPrompt(queryId)).toBeUndefined()
  })

  test('Share naming a credential that does not answer the query sends nothing', async () => {
    const unrelated = {
      id: 'unrelated-1',
      firstCredential: { ...STORED_CREDENTIAL_JSON, claimFormat: ClaimFormat.LdpVc },
      getTags: () => ({ expandedTypes: ['https://www.w3.org/2018/credentials#VerifiableCredential'] }),
    }
    const fake = makeFakeAgent({
      myDid: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
      canBeSatisfied: true,
      records: [relationshipRecord('rel-a', 'did:peer:0zIssuerA'), unrelated],
    })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqqbbbb-1111-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, inboundQuery(queryId), connection(fake))
    expect(credentialExchangeStore.getQueryPrompt(queryId)?.candidates.map((c) => c.id)).toEqual(['rel-a'])

    await respondToCredentialExchangeQuery(fake.agent, queryId, true, 'unrelated-1')

    expect(fake.sentMessages).toHaveLength(0)
    expect(fake.signPresentation).not.toHaveBeenCalled()
  })

  test('a credential DCQL rejects is not offered, and Share naming it sends nothing', async () => {
    const fake = makeFakeAgent({
      myDid: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
      canBeSatisfied: true,
      records: [relationshipRecord('rel-a', 'did:peer:0zIssuerA'), relationshipRecord('rel-b', 'did:peer:0zIssuerB')],
      // Our matcher accepts both; DCQL's own check accepts only rel-b.
      dcqlRejects: ['rel-a'],
    })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqqdddd-1111-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, inboundQuery(queryId), connection(fake))

    const prompt = credentialExchangeStore.getQueryPrompt(queryId)
    expect(prompt?.candidates.map((c) => c.id)).toEqual(['rel-b'])
    expect(prompt?.choiceRequired).toBe(false)

    await respondToCredentialExchangeQuery(fake.agent, queryId, true, 'rel-a')
    expect(fake.sentMessages).toHaveLength(0)
    expect(fake.signPresentation).not.toHaveBeenCalled()

    // Control: the one both checks accept is sent.
    const secondId = 'qqqqdddd-2222-4111-8111-111111111111'
    await deliver(fake.capturedHandlerRef, inboundQuery(secondId), connection(fake))
    await respondToCredentialExchangeQuery(fake.agent, secondId, true, 'rel-b')
    expect(fake.sentMessages).toHaveLength(1)
    const [presented] = presentedIssuers(fake)
    expect(presented).toContain('did:peer:0zIssuerB')
  })

  test('a query naming only VerifiableCredential asks the person to choose, even with one credential', async () => {
    const fake = makeFakeAgent({
      myDid: 'did:peer:4aaa',
      theirDid: 'did:peer:4zzz',
      canBeSatisfied: true,
      records: [relationshipRecord('rel-a', 'did:peer:0zIssuerA')],
    })
    setupTrustTasksInbound(fake.agent)
    const queryId = 'qqqqcccc-1111-4111-8111-111111111111'
    const generic = inboundQuery(queryId)
    generic.payload.dcql_query = {
      credentials: [
        {
          id: 'cred1',
          format: 'ldp_vc',
          meta: { type_values: [['https://www.w3.org/2018/credentials#VerifiableCredential']] },
        },
      ],
    }
    await deliver(fake.capturedHandlerRef, generic, connection(fake))

    const prompt = credentialExchangeStore.getQueryPrompt(queryId)
    expect(prompt?.candidates.map((c) => [c.id, c.generic])).toEqual([['rel-a', true]])
    expect(prompt?.choiceRequired).toBe(true)
    credentialExchangeStore.clearQueryPrompt(queryId)
  })
})
