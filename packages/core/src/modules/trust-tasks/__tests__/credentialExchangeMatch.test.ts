/**
 * Which of the Wallet's credentials answer a `credential-exchange/query` (credentialExchangeMatch.ts): every one that
 * does, in the Wallet's order, each with the claims the query names; a query naming only `VerifiableCredential` marks
 * its candidates as needing the person's choice. Community badges are taken out before this reads the records (the
 * ceremony's own tests hold that, in ceremonyCredentialExchange.test.ts).
 */
import { ClaimFormat } from '@credo-ts/core'

import {
  credentialExchangeCandidates,
  credentialExchangeChoiceRequired,
  dcqlValidRecordIds,
  valuesAtClaimPath,
} from '../credentialExchangeMatch'

const VC = 'https://www.w3.org/2018/credentials#VerifiableCredential'
const MEMBERSHIP = 'https://example.org/vocab#MembershipCredential'
const LICENCE = 'https://example.org/vocab#LicenceCredential'

const record = (
  id: string,
  expandedTypes: string[],
  subject: Record<string, unknown> = {},
  claimFormat: ClaimFormat = ClaimFormat.LdpVc
) => ({
  id,
  firstCredential: {
    '@context': ['https://www.w3.org/ns/credentials/v2'],
    type: ['VerifiableCredential', expandedTypes[expandedTypes.length - 1]?.split('#')[1] ?? 'Thing'],
    issuer: `did:example:${id}`,
    credentialSubject: { id: 'did:example:me', ...subject },
    claimFormat,
  },
  getTags: () => ({ expandedTypes }),
})

const query = (typeValues: string[][], extra: Record<string, unknown> = {}) => ({
  credentials: [{ id: 'q1', format: 'ldp_vc', meta: { type_values: typeValues }, ...extra }],
})

const ids = (candidates: { id: string }[]) => candidates.map((c) => c.id)

describe('the candidates for a query', () => {
  test('every credential that answers is a candidate, in the order given, not only the first', () => {
    const records = [record('m1', [VC, MEMBERSHIP]), record('l1', [VC, LICENCE]), record('m2', [VC, MEMBERSHIP])]
    const candidates = credentialExchangeCandidates(records, query([[VC, MEMBERSHIP]]))
    expect(ids(candidates)).toEqual(['m1', 'm2'])
    expect(candidates.every((c) => !c.generic)).toBe(true)
    expect(credentialExchangeChoiceRequired(candidates)).toBe(true)
  })

  test('one credential answering a query that names its kind needs no choice', () => {
    const candidates = credentialExchangeCandidates(
      [record('m1', [VC, MEMBERSHIP]), record('l1', [VC, LICENCE])],
      query([[VC, MEMBERSHIP]])
    )
    expect(ids(candidates)).toEqual(['m1'])
    expect(candidates[0].credentialJson).toMatchObject({ issuer: 'did:example:m1' })
    expect(credentialExchangeChoiceRequired(candidates)).toBe(false)
  })

  test('a query naming only VerifiableCredential matches every credential, each marked generic', () => {
    const candidates = credentialExchangeCandidates(
      [record('m1', [VC, MEMBERSHIP]), record('l1', [VC, LICENCE])],
      query([[VC]])
    )
    expect(ids(candidates)).toEqual(['m1', 'l1'])
    expect(candidates.map((c) => c.generic)).toEqual([true, true])
  })

  test('with a generic query, even a single credential needs the person to choose it', () => {
    const candidates = credentialExchangeCandidates([record('m1', [VC, MEMBERSHIP])], query([[VC]]))
    expect(ids(candidates)).toEqual(['m1'])
    expect(credentialExchangeChoiceRequired(candidates)).toBe(true)
  })

  test('an empty type set names no kind either: generic', () => {
    const candidates = credentialExchangeCandidates([record('m1', [VC, MEMBERSHIP])], query([[]]))
    expect(candidates.map((c) => c.generic)).toEqual([true])
  })

  test('a credential answering a specific set as well as a generic one is not generic', () => {
    const candidates = credentialExchangeCandidates(
      [record('m1', [VC, MEMBERSHIP]), record('l1', [VC, LICENCE])],
      query([[VC], [VC, MEMBERSHIP]])
    )
    expect(candidates.map((c) => [c.id, c.generic])).toEqual([
      ['m1', false],
      ['l1', true],
    ])
    expect(credentialExchangeChoiceRequired(candidates)).toBe(true)
  })

  test('nothing answers: no candidates, so nothing can be shared', () => {
    expect(credentialExchangeCandidates([record('l1', [VC, LICENCE])], query([[VC, MEMBERSHIP]]))).toEqual([])
    expect(credentialExchangeCandidates([], query([[VC]]))).toEqual([])
    expect(credentialExchangeChoiceRequired([])).toBe(false)
  })

  test('only JSON-LD credentials with a record id answer', () => {
    const jwt = record('j1', [VC, MEMBERSHIP], {}, ClaimFormat.JwtVc)
    const noId = { ...record('x', [VC, MEMBERSHIP]), id: undefined }
    expect(credentialExchangeCandidates([jwt, noId, record('m1', [VC, MEMBERSHIP])], query([[VC]]))).toHaveLength(1)
  })

  test('a query with no ldp_vc credential query, or no type_values, answers nothing', () => {
    const records = [record('m1', [VC, MEMBERSHIP])]
    expect(
      credentialExchangeCandidates(records, { credentials: [{ id: 'q', format: 'jwt_vc_json', meta: {} }] })
    ).toEqual([])
    expect(credentialExchangeCandidates(records, { credentials: [{ id: 'q', format: 'ldp_vc', meta: {} }] })).toEqual(
      []
    )
    expect(credentialExchangeCandidates(records, undefined)).toEqual([])
  })
})

describe('the claims a query names', () => {
  const alice = record('m1', [VC, MEMBERSHIP], { name: 'Alice', roles: ['member', 'editor'], level: 3 })
  const bob = record('m2', [VC, MEMBERSHIP], { level: 1 })

  test('a candidate must hold every named claim, and carries what it holds', () => {
    const candidates = credentialExchangeCandidates(
      [alice, bob],
      query([[VC, MEMBERSHIP]], {
        claims: [{ path: ['credentialSubject', 'name'] }, { path: ['credentialSubject', 'roles'] }],
      })
    )
    expect(ids(candidates)).toEqual(['m1'])
    expect(candidates[0].requestedClaims).toEqual([
      { path: ['credentialSubject', 'name'], value: 'Alice' },
      { path: ['credentialSubject', 'roles'], value: 'member, editor' },
    ])
  })

  test('a claim with values matches only one of them', () => {
    const q = query([[VC, MEMBERSHIP]], { claims: [{ path: ['credentialSubject', 'level'], values: [1] }] })
    expect(ids(credentialExchangeCandidates([alice, bob], q))).toEqual(['m2'])
  })

  test('a claim held as a list answers when one of its elements is a value the query lists', () => {
    const tagged = record('t1', [VC, MEMBERSHIP], { tags: ['x'], roles: ['member', 'editor'] })
    const one = query([[VC, MEMBERSHIP]], { claims: [{ path: ['credentialSubject', 'tags'], values: ['x'] }] })
    expect(ids(credentialExchangeCandidates([tagged], one))).toEqual(['t1'])
    const several = query([[VC, MEMBERSHIP]], {
      claims: [{ path: ['credentialSubject', 'roles'], values: ['editor'] }],
    })
    expect(ids(credentialExchangeCandidates([tagged], several))).toEqual(['t1'])
    // Control: a list holding none of the values does not answer.
    const other = query([[VC, MEMBERSHIP]], { claims: [{ path: ['credentialSubject', 'tags'], values: ['y'] }] })
    expect(credentialExchangeCandidates([tagged], other)).toEqual([])
  })

  test('claim values compare strictly: no conversion between text, numbers and lists of them', () => {
    const numbers = record('n1', [VC, MEMBERSHIP], { level: 1, levels: [1], code: '1' })
    const asText = (path: string) =>
      query([[VC, MEMBERSHIP]], { claims: [{ path: ['credentialSubject', path], values: ['1'] }] })
    expect(credentialExchangeCandidates([numbers], asText('level'))).toEqual([])
    expect(credentialExchangeCandidates([numbers], asText('levels'))).toEqual([])
    expect(ids(credentialExchangeCandidates([numbers], asText('code')))).toEqual(['n1'])
  })

  test('claim_sets: one set held is enough, and its claims are the ones listed', () => {
    const q = query([[VC, MEMBERSHIP]], {
      claims: [
        { id: 'n', path: ['credentialSubject', 'name'] },
        { id: 'l', path: ['credentialSubject', 'level'] },
      ],
      claim_sets: [['n'], ['l']],
    })
    const candidates = credentialExchangeCandidates([alice, bob], q)
    expect(candidates.map((c) => [c.id, c.requestedClaims.map((r) => r.path.join('.'))])).toEqual([
      ['m1', ['credentialSubject.name']],
      ['m2', ['credentialSubject.level']],
    ])
  })

  test('no claims named: no requested claims, and the type decides', () => {
    expect(credentialExchangeCandidates([alice], query([[VC, MEMBERSHIP]]))[0].requestedClaims).toEqual([])
  })

  test('paths read array positions, every position (null), and across a list of subjects', () => {
    const json = { credentialSubject: [{ name: 'A' }, { name: 'B' }], list: [10, 20] }
    expect(valuesAtClaimPath(json, ['credentialSubject', 'name'])).toEqual(['A', 'B'])
    expect(valuesAtClaimPath(json, ['list', 1])).toEqual([20])
    expect(valuesAtClaimPath(json, ['list', null])).toEqual([10, 20])
    expect(valuesAtClaimPath(json, ['missing'])).toEqual([])
  })
})

describe("the records Credo's DCQL check accepts", () => {
  test('the ids of every valid credential of every credential query', () => {
    const result = {
      can_be_satisfied: true,
      credential_matches: {
        q1: { success: true, valid_credentials: [{ record: { id: 'a' } }, { record: { id: 'b' } }] },
        q2: { success: true, valid_credentials: [{ record: { id: 'c' } }] },
        q3: { success: false, failed_credentials: [{ record: { id: 'd' } }] },
      },
    }
    expect([...dcqlValidRecordIds(result)].sort()).toEqual(['a', 'b', 'c'])
  })

  test('a result with no matches, or not a result at all, accepts nothing', () => {
    expect(dcqlValidRecordIds({ can_be_satisfied: false, credential_matches: {} }).size).toBe(0)
    expect(dcqlValidRecordIds(undefined).size).toBe(0)
    expect(dcqlValidRecordIds({ credential_matches: { q1: { valid_credentials: [{ record: {} }, null] } } }).size).toBe(
      0
    )
  })
})
