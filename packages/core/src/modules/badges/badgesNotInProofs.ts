/**
 * A community badge is never offered to or sent in a proof.
 *
 * The Wallet keeps a copy of each badge a community gave (`vtiWalletCards`), among the credentials a proof request
 * reads. That copy is not one of the credentials a request can be answered with, whatever `BADGES_IN_WALLET`
 * (badgesSwitch) says: it is taken out of what a request is offered, and out of what is chosen from when an answer is
 * sent, so a choice made earlier or built by hand cannot carry one either.
 *
 * Every place that reads the Wallet's credentials for a request, or sends what was chosen, goes through this file: a
 * DIDComm proof request (`retrieveCredentialsForProof`, the ProofRequest screen), an OpenID request (`resolverProof`),
 * and a credential-exchange query (`ceremony`). A guard holds that (chat/__tests__/noPersonChatInSource.test.ts).
 *
 * With its badges taken out, a request only a badge would have answered is a request nothing answers: each function
 * gives back what the library gives when the Wallet holds no matching credential, and the screens show what they show
 * then.
 *
 * A badge is recognised as the copy is made, by `isBadgeCredential`: an Open Badge credential naming an achievement,
 * from a community or from anywhere else.
 *
 * @module badges/badgesNotInProofs
 */
import type { DcqlQueryResult, DifPexCredentialsForRequest } from '@credo-ts/core'

import { isBadgeCredential } from '../trust-tasks/module/badgeCredentials'

type Json = Record<string, unknown>

const object = (v: unknown): Json | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined

/** A credential as plain JSON: itself, or what its `toJSON` gives when it is a class instance. */
const plain = (v: unknown): Json | undefined => {
  const o = object(v)
  if (!o) return undefined
  try {
    return typeof o.toJSON === 'function' ? object((o.toJSON as () => unknown)()) : o
  } catch {
    return undefined
  }
}

/**
 * The credentials a stored record holds, as they were stored (`credentialInstances`, read raw: a record's
 * `firstCredential` validates and can throw). For a record that keeps none as JSON (a compact JWT), and for something
 * that is not a stored record but has a `firstCredential`, that credential as it reads.
 */
function credentialsOf(record: unknown): Json[] {
  const r = object(record)
  if (!r) return []
  const stored = (Array.isArray(r.credentialInstances) ? r.credentialInstances : [])
    .map((instance) => plain(object(instance)?.credential))
    .filter((credential): credential is Json => credential !== undefined)
  if (stored.length > 0) return stored
  try {
    const first = object(r.firstCredential)
    const credential = plain(first?.jsonCredential) ?? plain(first)
    return credential ? [credential] : []
  } catch {
    return []
  }
}

/** Whether a stored credential record is a badge. */
export function isBadgeRecord(record: unknown): boolean {
  return credentialsOf(record).some(isBadgeCredential)
}

/** `items` without those whose record is a badge. */
export function withoutBadgeRecords<T>(items: readonly T[], recordOf: (item: T) => unknown = (item) => item): T[] {
  return items.filter((item) => !isBadgeRecord(recordOf(item)))
}

/**
 * What a Presentation Exchange request is offered, without badges. Each requirement is judged again as the library
 * judges it: `all` needs a credential for every input descriptor, `pick` for as many as it asks; the descriptors
 * answered come first, as the library's own choice of the first of each expects.
 */
export function pexWithoutBadges<T extends DifPexCredentialsForRequest | undefined>(credentialsForRequest: T): T {
  if (!credentialsForRequest || !Array.isArray(credentialsForRequest.requirements)) return credentialsForRequest
  let taken = false
  const requirements = credentialsForRequest.requirements.map((requirement) => {
    const entries = requirement.submissionEntry.map((entry) => {
      const verifiableCredentials = withoutBadgeRecords(entry.verifiableCredentials, (c) => c.credentialRecord)
      if (verifiableCredentials.length !== entry.verifiableCredentials.length) taken = true
      return { ...entry, verifiableCredentials }
    })
    const answered = entries.filter((entry) => entry.verifiableCredentials.length > 0)
    const unanswered = entries.filter((entry) => entry.verifiableCredentials.length === 0)
    if (requirement.rule === 'all')
      return {
        ...requirement,
        submissionEntry: entries,
        isRequirementSatisfied: requirement.isRequirementSatisfied && unanswered.length === 0,
      }
    const enough = answered.length >= requirement.needsCount
    return {
      ...requirement,
      submissionEntry: enough ? answered : [...answered, ...unanswered],
      isRequirementSatisfied: requirement.isRequirementSatisfied && enough,
    }
  })
  // Nothing taken out: the library's own answer, as it gave it.
  if (!taken) return credentialsForRequest
  return {
    ...credentialsForRequest,
    requirements,
    areRequirementsSatisfied:
      credentialsForRequest.areRequirementsSatisfied && requirements.every((r) => r.isRequirementSatisfied),
  }
}

/**
 * What a DCQL query is offered, without badges. A credential query left with no credential is one nothing matched,
 * and the sets and the whole query are judged again as the library judges them: a required set needs one option whose
 * queries all matched; with no sets, every query must have matched.
 */
export function dcqlWithoutBadges<T extends DcqlQueryResult | undefined>(queryResult: T): T {
  const matchesIn = object(queryResult?.credential_matches)
  if (!queryResult || !matchesIn) return queryResult
  let taken = false
  const matches = Object.fromEntries(
    Object.entries(matchesIn).map(([id, value]) => {
      const match = value as { success?: boolean; valid_credentials?: { record?: unknown }[] }
      if (match.success !== true || !Array.isArray(match.valid_credentials)) return [id, match]
      const valid = withoutBadgeRecords(match.valid_credentials, (c) => c.record)
      if (valid.length === match.valid_credentials.length) return [id, match]
      taken = true
      return [
        id,
        valid.length > 0
          ? { ...match, valid_credentials: valid }
          : { ...match, success: false, valid_credentials: undefined },
      ]
    })
  ) as Record<string, { success?: boolean }>
  // Nothing taken out: the library's own answer, as it gave it.
  if (!taken) return queryResult
  const matched = (id: string) => matches[id]?.success === true
  const sets = queryResult.credential_sets?.map((set) => {
    const options = set.options.filter((option) => option.every(matched))
    return { ...set, matching_options: options.length > 0 ? options : undefined }
  })
  const canBeSatisfied = sets
    ? sets.every((set) => (set as { required?: boolean }).required === false || set.matching_options !== undefined)
    : (queryResult.credentials ?? []).every((query) => matched(query.id))
  return {
    ...queryResult,
    credential_matches: matches,
    ...(sets ? { credential_sets: sets } : {}),
    can_be_satisfied: queryResult.can_be_satisfied && canBeSatisfied,
  } as T
}
