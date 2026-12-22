/**
 * Which of the Wallet's credentials answer a `credential-exchange/query`.
 *
 * Every credential that answers the query is a candidate, not only the first: the person sees each one and chooses
 * the one that is sent (CredentialExchangeQueryModal). A credential answers a credential query of the DCQL query when
 *
 * - it is a JSON-LD credential (`ldp_vc`, the only format this exchange presents);
 * - its JSON-LD expanded types (Credo's `expandedTypes` tag) include every type of one of the query's `type_values`
 *   sets (DCQL's own rule: order-independent, extra types allowed);
 * - and, when the query names claims, it holds them: every claim, or every claim of one of `claim_sets` when the
 *   query gives sets, with one of the claim's `values` when it lists some.
 *
 * A type set naming no particular kind of credential (empty, or only `VerifiableCredential`) is answered by any
 * credential: a candidate found only through such a set is marked `generic`, and the prompt asks the person to choose
 * it even when it is the only one.
 *
 * The records given are the ones a request may be answered with: the caller has already taken out community badges
 * (modules/badges/badgesNotInProofs). The caller also keeps only the candidates Credo's DCQL check accepts
 * (`dcqlValidRecordIds`), so a credential is offered only when both checks accept it.
 *
 * @module trust-tasks/credentialExchangeMatch
 */
import { ClaimFormat, JsonTransformer } from '@credo-ts/core'

/** The type a credential of any kind has: a query naming only this asks for no kind in particular. */
export const GENERIC_CREDENTIAL_TYPES: ReadonlySet<string> = new Set([
  'https://www.w3.org/2018/credentials#VerifiableCredential',
  'VerifiableCredential',
])

type ClaimPath = (string | number | null)[]

interface DcqlClaim {
  id?: string
  path?: ClaimPath
  values?: unknown[]
}

interface DcqlCredentialQuery {
  id?: string
  format?: string
  meta?: { type_values?: string[][] }
  claims?: DcqlClaim[]
  claim_sets?: string[][]
}

/** A claim the query asks for, as the candidate holds it. */
export interface RequestedClaim {
  /** The claim's path, as the query names it (an array position as its number, any position as `*`). */
  path: string[]
  /** What the candidate holds there, as text, when it is a plain value or a list of them. */
  value?: string
}

export interface CredentialExchangeCandidate {
  /** The stored record's id: how the person's choice is named back when they share. */
  id: string
  /** The stored record, for the card the prompt shows. */
  record: unknown
  /** The credential as it is presented. */
  credentialJson: Record<string, unknown>
  /** The claims the query names, with what this credential holds for each; empty when it names none. */
  requestedClaims: RequestedClaim[]
  /** Found only through a type set naming no particular kind of credential. */
  generic: boolean
}

const object = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

/** The values at `path` in `root`: `null` is every element of an array, a number one element. */
export function valuesAtClaimPath(root: unknown, path: ClaimPath): unknown[] {
  let current: unknown[] = [root]
  for (const segment of path) {
    const next: unknown[] = []
    for (const value of current) {
      if (segment === null) {
        if (Array.isArray(value)) next.push(...value)
      } else if (typeof segment === 'number') {
        if (Array.isArray(value) && segment >= 0 && segment < value.length) next.push(value[segment])
      } else if (Array.isArray(value)) {
        // A JSON-LD property may hold one value or a list of them (`credentialSubject` most often): a name read
        // across a list reads each element.
        for (const element of value) {
          const o = object(element)
          if (o && segment in o) next.push(o[segment])
        }
      } else {
        const o = object(value)
        if (o && segment in o) next.push(o[segment])
      }
    }
    current = next
  }
  return current.filter((v) => v !== undefined)
}

const isPlain = (v: unknown): v is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof v)

const asText = (values: unknown[]): string | undefined => {
  const flat = values.flatMap((v) => (Array.isArray(v) ? v : [v]))
  if (flat.length === 0 || !flat.every(isPlain)) return undefined
  return flat.map(String).join(', ')
}

const claimHeld = (credential: Record<string, unknown>, claim: DcqlClaim): boolean => {
  if (!Array.isArray(claim.path) || claim.path.length === 0) return false
  const values = valuesAtClaimPath(credential, claim.path)
  if (values.length === 0) return false
  if (!Array.isArray(claim.values) || claim.values.length === 0) return true
  // A JSON-LD property may hold one value or a list of them: a list answers when one of its elements is a value the
  // query lists. Strict equality either way, no conversion between types.
  return values.some((v) =>
    claim.values?.some((wanted) => (Array.isArray(v) ? v.some((element) => element === wanted) : v === wanted))
  )
}

/** The claims of `query` this credential answers it with, or undefined when it does not hold them. */
const claimsAnswered = (credential: Record<string, unknown>, query: DcqlCredentialQuery): DcqlClaim[] | undefined => {
  const claims = Array.isArray(query.claims) ? query.claims : []
  if (claims.length === 0) return []
  if (Array.isArray(query.claim_sets) && query.claim_sets.length > 0) {
    for (const set of query.claim_sets) {
      const named = set.map((id) => claims.find((claim) => claim.id === id))
      if (named.every((claim): claim is DcqlClaim => claim !== undefined && claimHeld(credential, claim))) return named
    }
    return undefined
  }
  return claims.every((claim) => claimHeld(credential, claim)) ? claims : undefined
}

const isGenericTypeSet = (types: readonly string[]): boolean => types.every((t) => GENERIC_CREDENTIAL_TYPES.has(t))

const credentialQueriesOf = (dcqlQuery: unknown): DcqlCredentialQuery[] => {
  const credentials = object(dcqlQuery)?.credentials
  return (Array.isArray(credentials) ? credentials : [])
    .map((c) => object(c) as DcqlCredentialQuery | undefined)
    .filter((c): c is DcqlCredentialQuery => c !== undefined && c.format === 'ldp_vc')
}

interface StoredRecordLike {
  id?: unknown
  firstCredential?: { claimFormat?: unknown }
  getTags?: () => Record<string, unknown>
}

/** The record's credential as JSON, or undefined when it cannot be read. */
const credentialJsonOf = (record: StoredRecordLike): Record<string, unknown> | undefined => {
  try {
    return object(JsonTransformer.toJSON(record.firstCredential))
  } catch {
    return undefined
  }
}

/** Every one of `records` that answers `dcqlQuery`, in the order given. */
export function credentialExchangeCandidates(
  records: readonly unknown[],
  dcqlQuery: unknown
): CredentialExchangeCandidate[] {
  const queries = credentialQueriesOf(dcqlQuery)
  if (queries.length === 0) return []
  const candidates: CredentialExchangeCandidate[] = []
  for (const value of records) {
    const record = value as StoredRecordLike
    if (typeof record?.id !== 'string' || record.id.length === 0) continue
    let claimFormat: unknown
    try {
      claimFormat = record.firstCredential?.claimFormat
    } catch {
      continue
    }
    if (claimFormat !== ClaimFormat.LdpVc) continue
    const expandedTypes = ((record.getTags?.() ?? {}) as { expandedTypes?: unknown }).expandedTypes
    const types = Array.isArray(expandedTypes) ? expandedTypes.filter((t): t is string => typeof t === 'string') : []
    const credentialJson = credentialJsonOf(record)
    if (!credentialJson) continue

    let matched = false
    let specific = false
    const requested = new Map<string, RequestedClaim>()
    for (const query of queries) {
      const typeSets = (query.meta?.type_values ?? []).filter((set) => Array.isArray(set))
      const answeringSets = typeSets.filter((set) => set.every((t) => types.includes(t)))
      if (answeringSets.length === 0) continue
      const claims = claimsAnswered(credentialJson, query)
      if (!claims) continue
      matched = true
      if (answeringSets.some((set) => !isGenericTypeSet(set))) specific = true
      for (const claim of claims) {
        const path = (claim.path ?? []).map((segment) => (segment === null ? '*' : String(segment)))
        const key = JSON.stringify(path)
        if (!requested.has(key))
          requested.set(key, { path, value: asText(valuesAtClaimPath(credentialJson, claim.path ?? [])) })
      }
    }
    if (!matched) continue
    candidates.push({
      id: record.id,
      record: value,
      credentialJson,
      requestedClaims: [...requested.values()],
      generic: !specific,
    })
  }
  return candidates
}

/**
 * Whether the person must pick the credential before it can be shared: more than one answers, or one answers only
 * because the query names no particular kind of credential.
 */
export function credentialExchangeChoiceRequired(candidates: readonly CredentialExchangeCandidate[]): boolean {
  return candidates.length > 1 || candidates.some((candidate) => candidate.generic)
}

/**
 * The ids of the records Credo's DCQL check accepts for any of the query's credential queries
 * (`DcqlService.getCredentialsForRequest`: each `credential_matches` entry's `valid_credentials`). Read over every
 * record the Wallet holds, community badges included: the caller keeps a candidate only when it is in this set too.
 */
export function dcqlValidRecordIds(queryResult: unknown): Set<string> {
  const ids = new Set<string>()
  const matches = object(object(queryResult)?.credential_matches)
  for (const match of Object.values(matches ?? {})) {
    const valid = object(match)?.valid_credentials
    if (!Array.isArray(valid)) continue
    for (const credential of valid) {
      const id = object(object(credential)?.record)?.id
      if (typeof id === 'string' && id.length > 0) ids.add(id)
    }
  }
  return ids
}
