/**
 * A community badge is never offered to or sent in a proof: the filter every proof path goes through
 * (badgesNotInProofs). It recognises the copy the Wallet keeps of a badge, takes it out of what a request is offered,
 * and leaves a request only a badge would have answered as the library leaves one nothing answers.
 */
import {
  ClaimFormat,
  JsonTransformer,
  W3cCredentialRecord,
  type DcqlQueryResult,
  type DifPexCredentialsForRequest,
} from '@credo-ts/core'

import { resetCardStanding } from '../../trust-tasks/module/vtiCardStanding'
import { GenericRecordsCommunityStore, type VtiMembership } from '../../trust-tasks/module/VtiCommunityStore'
import { CREDENTIAL_EXCHANGE_ISSUE, receiveIssue } from '../../trust-tasks/module/vtiInbox'
import { syncCardsToWallet } from '../../trust-tasks/module/vtiWalletCards'
import { dcqlWithoutBadges, isBadgeRecord, pexWithoutBadges, withoutBadgeRecords } from '../badgesNotInProofs'
import { BADGES_IN_WALLET } from '../badgesSwitch'

import { fakeAgent, membershipCard } from '../../../../__tests__/helpers/cardVault'
import { BADGE_COMMUNITY, BADGE_PERSONA, badgeCredential } from '../../trust-tasks/__tests__/fixtures/badgeCredential'

jest.mock('@bifold/credo-tsp-adapter', () => ({}))

const SHIPPED_IN_WALLET = { ...BADGES_IN_WALLET }
beforeEach(() => resetCardStanding())
afterEach(() => {
  Object.assign(BADGES_IN_WALLET, SHIPPED_IN_WALLET)
  // The store announces each write on a timer (communityChanged): let them fire before the next test.
  return new Promise((resolve) => setTimeout(resolve, 0))
})

const recordOf = (credential: Record<string, unknown>, id?: string) =>
  new W3cCredentialRecord({ id, credentialInstances: [{ credential: credential as never }] })

/** A credential that is not a badge, with a badge's fields about it: the same subject, issuer, name and evidence. */
const lookalike = (type: string[], subject: Record<string, unknown> = {}) => ({
  ...badgeCredential({ id: 'urn:uuid:11111111-2222-4333-8444-555555555555' }),
  type,
  credentialSubject: { id: BADGE_PERSONA, ...subject },
})
const achievement = (badgeCredential().credentialSubject as { achievement: Record<string, unknown> }).achievement

const badge = recordOf(badgeCredential(), 'badge-record')
const other = recordOf(lookalike(['VerifiableCredential', 'CourseCredential'], { course: 'Helping' }), 'other-record')
const another = recordOf(membershipCard, 'membership-record')

describe('a badge record is recognised', () => {
  const member: VtiMembership = {
    communityDid: BADGE_COMMUNITY,
    personaDid: BADGE_PERSONA,
    role: 'member',
    vmc: membershipCard,
    grantedAt: '2026-11-01T09:00:00Z',
    via: 'vetting',
  }

  /** A phone that was given a badge: the copies `syncCardsToWallet` made of its cards, as the Wallet holds them. */
  async function walletAfterABadge(credential: Record<string, unknown>): Promise<W3cCredentialRecord[]> {
    const { agent } = fakeAgent()
    const store = new GenericRecordsCommunityStore(agent)
    const w3c: W3cCredentialRecord[] = []
    ;(agent as unknown as Record<string, unknown>).w3cCredentials = {
      getAll: async () => [...w3c],
      store: async ({ record }: { record: W3cCredentialRecord }) => void w3c.push(record),
      deleteById: async (id: string) => {
        const at = w3c.findIndex((r) => r.id === id)
        if (at >= 0) w3c.splice(at, 1)
      },
    }
    await store.saveMembership(member)
    const issue = {
      id: 'urn:uuid:0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f',
      type: CREDENTIAL_EXCHANGE_ISSUE,
      from: BADGE_COMMUNITY,
      body: { credential_response: { credential } },
    }
    await receiveIssue(store, BADGE_PERSONA, issue as never, { checkCard: async () => undefined })
    await syncCardsToWallet(agent, store, {
      now: Date.parse('2026-11-17T09:00:00Z'),
      linkedAgents: undefined,
      identities: { listPersonas: async () => [] } as never,
    })
    return w3c
  }

  it.each([
    ['off', false],
    ['on', true],
  ])('the copy the Wallet keeps of a community badge is one, with badges in the Wallet %s', async (_name, on) => {
    BADGES_IN_WALLET.on = on
    const wallet = await walletAfterABadge(badgeCredential())
    // Control: the Wallet holds the membership card and the badge, and only the badge is taken for one.
    expect(wallet).toHaveLength(2)
    expect(wallet.map(isBadgeRecord).sort()).toEqual([false, true])
    expect(withoutBadgeRecords(wallet).map((r) => r.credentialInstances[0].credential)).toEqual([membershipCard])
  })

  it('a copy of a badge whose achievement is not named as a community names its own is one too', async () => {
    const elsewhere = badgeCredential()
    ;(elsewhere.credentialSubject as { achievement: { id: string } }).achievement.id = 'https://badges.example/a/7'
    const wallet = await walletAfterABadge(elsewhere)
    expect(wallet).toHaveLength(2)
    expect(wallet.filter(isBadgeRecord)).toHaveLength(1)
  })

  it('a badge record read back from storage is still one', () => {
    const readBack = JsonTransformer.fromJSON(JsonTransformer.toJSON(badge), W3cCredentialRecord)
    expect(readBack).not.toBe(badge)
    expect(isBadgeRecord(readBack)).toBe(true)
  })

  it('a record holding a badge as any of its copies is one', () => {
    const several = new W3cCredentialRecord({
      credentialInstances: [{ credential: membershipCard as never }, { credential: badgeCredential() as never }],
    })
    expect(isBadgeRecord(several)).toBe(true)
  })

  it('a badge not kept as JSON is one too, read as its record reads it', () => {
    // A record that keeps a compact JWT, as the library gives its credential back.
    const kept = {
      type: 'W3cCredentialRecord',
      credentialInstances: [{ credential: 'eyJhbGciOiJFZERTQSJ9.e30.c2ln' }],
      firstCredential: { claimFormat: ClaimFormat.JwtVc, jsonCredential: badgeCredential() },
    }
    expect(isBadgeRecord(kept)).toBe(true)
    expect(
      isBadgeRecord({ ...kept, firstCredential: { ...kept.firstCredential, jsonCredential: membershipCard } })
    ).toBe(false)
  })

  it('a credential with similar fields is not a badge, and is kept', () => {
    const kept = [
      other,
      another,
      // An achievement, without the Open Badge type.
      recordOf(lookalike(['VerifiableCredential', 'AchievementCredential'], { achievement })),
      // The Open Badge type, without an achievement.
      recordOf(lookalike(['VerifiableCredential', 'OpenBadgeCredential'], { course: 'Helping' })),
      // A credential kept as a compact JWT, and records of other kinds.
      new W3cCredentialRecord({ credentialInstances: [{ credential: 'eyJhbGciOiJFZERTQSJ9.e30.c2ln' as never }] }),
      { type: 'SdJwtVcRecord', id: 'sd-jwt', credentialInstances: [{ compactSdJwtVc: 'eyJ.e30.c2ln~' }] },
      { type: 'MdocRecord', id: 'mdoc' },
    ]
    expect(kept.map(isBadgeRecord)).toEqual(kept.map(() => false))
    expect(withoutBadgeRecords([badge, ...kept])).toEqual(kept)
    expect([undefined, null, 'badge', 7, []].map(isBadgeRecord)).toEqual([false, false, false, false, false])
  })

  it('what was chosen is read through the record each choice names', () => {
    const chosen = [{ record: badge }, { record: other }]
    expect(withoutBadgeRecords(chosen, (item) => item.record)).toEqual([{ record: other }])
  })
})

const ldp = (credentialRecord: W3cCredentialRecord) => ({ claimFormat: ClaimFormat.LdpVc as const, credentialRecord })
const entry = (inputDescriptorId: string, ...records: W3cCredentialRecord[]) => ({
  inputDescriptorId,
  name: undefined,
  purpose: undefined,
  verifiableCredentials: records.map(ldp),
})
/** The first credential of each descriptor a requirement needs: how the library chooses when it is left to. */
const firstOfEach = (offered: DifPexCredentialsForRequest) =>
  offered.requirements.flatMap((requirement) =>
    requirement.submissionEntry
      .slice(0, requirement.needsCount)
      .map((e) => e.verifiableCredentials[0]?.credentialRecord.id)
  )

describe('what a Presentation Exchange request is offered', () => {
  it('has no badge, and keeps every other credential', () => {
    const offered: DifPexCredentialsForRequest = {
      areRequirementsSatisfied: true,
      name: 'A request',
      requirements: [
        { rule: 'pick', needsCount: 1, submissionEntry: [entry('a', badge, other)], isRequirementSatisfied: true },
        { rule: 'pick', needsCount: 1, submissionEntry: [entry('b', another)], isRequirementSatisfied: true },
      ],
    }
    const before = JSON.stringify(offered)
    expect(pexWithoutBadges(offered)).toEqual({
      areRequirementsSatisfied: true,
      name: 'A request',
      requirements: [
        { rule: 'pick', needsCount: 1, submissionEntry: [entry('a', other)], isRequirementSatisfied: true },
        { rule: 'pick', needsCount: 1, submissionEntry: [entry('b', another)], isRequirementSatisfied: true },
      ],
    })
    // What the library gave is not changed under it.
    expect(JSON.stringify(offered)).toBe(before)
  })

  it('a request only a badge would answer is left as the library leaves one nothing answers', () => {
    const onlyABadge: DifPexCredentialsForRequest = {
      areRequirementsSatisfied: true,
      requirements: [
        { rule: 'pick', needsCount: 1, submissionEntry: [entry('a', badge)], isRequirementSatisfied: true },
        { rule: 'pick', needsCount: 1, submissionEntry: [entry('b', another)], isRequirementSatisfied: true },
      ],
    }
    // The library's answer for the same request when the Wallet holds nothing for `a`.
    const noMatchingCredential: DifPexCredentialsForRequest = {
      areRequirementsSatisfied: false,
      requirements: [
        { rule: 'pick', needsCount: 1, submissionEntry: [entry('a')], isRequirementSatisfied: false },
        { rule: 'pick', needsCount: 1, submissionEntry: [entry('b', another)], isRequirementSatisfied: true },
      ],
    }
    expect(pexWithoutBadges(onlyABadge)).toEqual(noMatchingCredential)
  })

  it('a requirement for all of its descriptors is not met when a badge was all one of them had', () => {
    const offered: DifPexCredentialsForRequest = {
      areRequirementsSatisfied: true,
      requirements: [
        {
          rule: 'all',
          needsCount: 2,
          submissionEntry: [entry('a', other), entry('b', badge)],
          isRequirementSatisfied: true,
        },
      ],
    }
    expect(pexWithoutBadges(offered)).toEqual({
      areRequirementsSatisfied: false,
      requirements: [
        { rule: 'all', needsCount: 2, submissionEntry: [entry('a', other), entry('b')], isRequirementSatisfied: false },
      ],
    })
  })

  it('a requirement to pick is met by the descriptors still answered, and they come first', () => {
    const offered: DifPexCredentialsForRequest = {
      areRequirementsSatisfied: true,
      requirements: [
        {
          rule: 'pick',
          needsCount: 1,
          submissionEntry: [entry('a', badge), entry('b', other)],
          isRequirementSatisfied: true,
        },
      ],
    }
    // Control: left to choose from what it was given, the library would take the badge.
    expect(firstOfEach(offered)).toEqual(['badge-record'])
    const cleaned = pexWithoutBadges(offered)
    expect(cleaned.areRequirementsSatisfied).toBe(true)
    expect(cleaned.requirements[0].submissionEntry).toEqual([entry('b', other)])
    expect(firstOfEach(cleaned)).toEqual(['other-record'])
  })

  it('a requirement to pick more than are still answered is not met, and shows which are not', () => {
    const offered: DifPexCredentialsForRequest = {
      areRequirementsSatisfied: true,
      requirements: [
        {
          rule: 'pick',
          needsCount: 2,
          submissionEntry: [entry('a', badge), entry('b', other)],
          isRequirementSatisfied: true,
        },
      ],
    }
    expect(pexWithoutBadges(offered)).toEqual({
      areRequirementsSatisfied: false,
      requirements: [
        {
          rule: 'pick',
          needsCount: 2,
          submissionEntry: [entry('b', other), entry('a')],
          isRequirementSatisfied: false,
        },
      ],
    })
  })

  it('a request never met stays unmet, and one with no badge comes back as it was given', () => {
    const unmet: DifPexCredentialsForRequest = {
      areRequirementsSatisfied: false,
      requirements: [
        { rule: 'pick', needsCount: 1, submissionEntry: [entry('a', badge, other)], isRequirementSatisfied: true },
      ],
    }
    expect(pexWithoutBadges(unmet).areRequirementsSatisfied).toBe(false)
    const noBadge: DifPexCredentialsForRequest = {
      areRequirementsSatisfied: true,
      requirements: [
        { rule: 'pick', needsCount: 1, submissionEntry: [entry('a', other)], isRequirementSatisfied: true },
      ],
    }
    expect(pexWithoutBadges(noBadge)).toBe(noBadge)
    expect(pexWithoutBadges(undefined)).toBeUndefined()
  })
})

const valid = (record: W3cCredentialRecord, index: number) => ({
  success: true,
  input_credential_index: index,
  record,
  claims: { success: true, valid_claim_sets: [{ output: {} }] },
})
const matched = (id: string, ...records: W3cCredentialRecord[]) => ({
  success: true,
  credential_query_id: id,
  valid_credentials: records.map(valid),
  failed_credentials: undefined,
})
const query = (id: string) => ({ id, format: 'ldp_vc', meta: { type_values: [['VerifiableCredential']] } })
const dcql = (result: Record<string, unknown>) => result as unknown as DcqlQueryResult
const recordsOf = (result: DcqlQueryResult, id: string) => {
  const match = result.credential_matches[id] as { success: boolean; valid_credentials?: { record: { id: string } }[] }
  return match.success ? (match.valid_credentials ?? []).map((c) => c.record.id) : []
}

describe('what a DCQL query is offered', () => {
  it('has no badge, and keeps every other credential', () => {
    const offered = dcql({
      credentials: [query('a'), query('b')],
      can_be_satisfied: true,
      credential_matches: { a: matched('a', badge, other), b: matched('b', another) },
    })
    const cleaned = dcqlWithoutBadges(offered)
    expect(recordsOf(cleaned, 'a')).toEqual(['other-record'])
    expect(recordsOf(cleaned, 'b')).toEqual(['membership-record'])
    expect(cleaned.can_be_satisfied).toBe(true)
    // What the library gave is not changed under it.
    expect(recordsOf(offered, 'a')).toEqual(['badge-record', 'other-record'])
  })

  it('a query only a badge would answer is one nothing matched, and the request cannot be met', () => {
    const offered = dcql({
      credentials: [query('a'), query('b')],
      can_be_satisfied: true,
      credential_matches: { a: matched('a', badge), b: matched('b', another) },
    })
    const cleaned = dcqlWithoutBadges(offered)
    expect(cleaned.credential_matches.a).toMatchObject({ success: false, credential_query_id: 'a' })
    expect(cleaned.credential_matches.a.valid_credentials).toBeUndefined()
    expect(recordsOf(cleaned, 'b')).toEqual(['membership-record'])
    expect(cleaned.can_be_satisfied).toBe(false)
  })

  it('a set is met by an option whose queries all still match, and not by one a badge was all of', () => {
    const offered = dcql({
      credentials: [query('a'), query('b'), query('c')],
      credential_sets: [
        { options: [['a'], ['b']], required: true, matching_options: [['a'], ['b']] },
        { options: [['c']], required: false, matching_options: [['c']] },
      ],
      can_be_satisfied: true,
      credential_matches: { a: matched('a', badge), b: matched('b', other), c: matched('c', badge) },
    })
    const cleaned = dcqlWithoutBadges(offered)
    expect(cleaned.credential_sets).toEqual([
      { options: [['a'], ['b']], required: true, matching_options: [['b']] },
      { options: [['c']], required: false, matching_options: undefined },
    ])
    // The set that is not required does not hold the request back; the required one still has an option.
    expect(cleaned.can_be_satisfied).toBe(true)

    const onlyBadges = dcql({
      credentials: [query('a'), query('b')],
      credential_sets: [{ options: [['a'], ['b']], required: true, matching_options: [['a'], ['b']] }],
      can_be_satisfied: true,
      credential_matches: { a: matched('a', badge), b: matched('b', badge) },
    })
    expect(dcqlWithoutBadges(onlyBadges)).toMatchObject({
      can_be_satisfied: false,
      credential_sets: [{ matching_options: undefined }],
    })
  })

  it('a query never met stays unmet, and one with no badge comes back as it was given', () => {
    const unmet = dcql({
      credentials: [query('a')],
      can_be_satisfied: false,
      credential_matches: { a: matched('a', badge, other) },
    })
    expect(dcqlWithoutBadges(unmet).can_be_satisfied).toBe(false)
    const noBadge = dcql({
      credentials: [query('a')],
      can_be_satisfied: true,
      credential_matches: { a: matched('a', other) },
    })
    expect(dcqlWithoutBadges(noBadge)).toBe(noBadge)
    expect(dcqlWithoutBadges(undefined)).toBeUndefined()
  })
})
