/**
 * Keyring's own Trust Task types, and the credential exchange: the types this wallet takes that are not the
 * relationship exchange itself (which is ceremony.ts).
 *
 *  - `registerKeyringTrustTasks` registers continuity, the approver role (offer, step-down, removed), Confirm it's you
 *    and the Guardian card (both versions) into the open registry. ceremony.ts calls it from its own
 *    `registerBuiltinTrustTasks`, right after the exchange's types, while ceremony.ts loads.
 *  - The credential exchange (`credential-exchange/query`, answered with `credential-exchange/present`) is not a
 *    registry entry: ceremony.ts's inbound dispatch calls `handleInboundCredentialExchangeQuery` for a query, and the
 *    prompt's answer comes back through `respondToCredentialExchangeQuery`, which ceremony.ts re-exports.
 *
 * @module trust-tasks/builtinTasks
 */

import type { Agent } from '@credo-ts/core'
import * as credentialExchangePresent from '@openvtc/trust-tasks/credential-exchange/present/0.1/payload'
import * as credentialExchangeQuery from '@openvtc/trust-tasks/credential-exchange/query/0.1/payload'
import { DcqlService, utils } from '@credo-ts/core'

import * as continuitySpec from '../vrc/contacts/continuitySpec'
import { handleContinuityRequest, handleContinuityResponse } from '../vrc/contacts/continuity'
import * as approverRoleSpec from './approverRoleSpec'
import { handleRoleOfferRequest, handleRoleOfferResponse, handleRoleRemoved, handleRoleStepDown } from './approverRole'
import * as confirmItsYouSpec from './confirmItsYouSpec'
import { handleConfirmRequest, handleConfirmResponse } from './confirmItsYou'
import { withoutBadgeRecords } from '../badges/badgesNotInProofs'
import {
  credentialExchangeCandidates,
  credentialExchangeChoiceRequired,
  dcqlValidRecordIds,
  type CredentialExchangeCandidate,
} from './credentialExchangeMatch'
import { exchangeStateFor } from '../vrc/exchange/agentState'
import { credentialExchangeStore } from './credentialExchangeStore'
import { signDocumentProof } from './documentProof'
import type { TrustTaskRegistry } from './registry'
import type { TrustTasksService } from './services/TrustTasksService'
// Last: ceremony.ts imports this file, and these are used only inside functions, after both have loaded.
import { LOG_PREFIX, buildChallengeBoundVp, getTrustTasksService, sendTrustTaskDocument } from './ceremony'
import type { InboundContext } from './ceremony'

/**
 * Register Keyring's own types (private authority) into the open registry. Called only from ceremony.ts's
 * `registerBuiltinTrustTasks`, after the exchange's own types and behind its guard against a second call. The registry
 * is ceremony.ts's, passed in, so this file does not load registry.ts ahead of the place ceremony.ts loads it.
 */
export function registerKeyringTrustTasks(trustTaskRegistry: TrustTaskRegistry): void {
  // Keyring's own type (private authority): one phone asks the other to confirm two relationships are one person.
  trustTaskRegistry.register({
    typeUri: continuitySpec.TYPE_URI,
    spec: continuitySpec.SPEC as never,
    responseSpec: continuitySpec.RESPONSE_SPEC as never,
    orchestration: { requiresDiscovery: false },
    handleRequest: handleContinuityRequest,
    handleResponse: handleContinuityResponse,
  })

  // Keyring's own type (private authority): one person asks a contact to be their trusted approver. Its handlers do
  // nothing while the trusted-approvers switch is off.
  trustTaskRegistry.register({
    typeUri: approverRoleSpec.TYPE_URI,
    spec: approverRoleSpec.SPEC as never,
    responseSpec: approverRoleSpec.RESPONSE_SPEC as never,
    orchestration: { requiresDiscovery: false },
    handleRequest: handleRoleOfferRequest,
    handleResponse: handleRoleOfferResponse,
  })

  // Keyring's own type (private authority): an approver tells the person they no longer approve for them. One way,
  // nothing answers it; its handler does nothing while the trusted-approvers switch is off.
  trustTaskRegistry.register({
    typeUri: approverRoleSpec.STEP_DOWN_TYPE_URI,
    spec: approverRoleSpec.STEP_DOWN_SPEC as never,
    orchestration: { requiresDiscovery: false },
    handleRequest: handleRoleStepDown,
  })

  // Keyring's own type (private authority): the person tells an approver it took them off its agent's approvers, which
  // ends the approver's listening after a step-down. One way; its handler does nothing while the switch is off.
  trustTaskRegistry.register({
    typeUri: approverRoleSpec.REMOVED_TYPE_URI,
    spec: approverRoleSpec.REMOVED_SPEC as never,
    orchestration: { requiresDiscovery: false },
    handleRequest: handleRoleRemoved,
  })

  // Keyring's own type (private authority): one person asks a contact to confirm, with their phone's lock, that a call
  // or message in their name is really them. Its handlers do nothing while the Confirm it's you switch is off.
  trustTaskRegistry.register({
    typeUri: confirmItsYouSpec.TYPE_URI,
    spec: confirmItsYouSpec.SPEC as never,
    responseSpec: confirmItsYouSpec.RESPONSE_SPEC as never,
    orchestration: { requiresDiscovery: false },
    handleRequest: handleConfirmRequest,
    handleResponse: handleConfirmResponse,
  })

  // Keyring's own type (private authority): an approver's phone sends its state Guardian card after a yes. One way,
  // nothing answers it; its handler does nothing unless both trusted approvers and state-verified approvers are on.
  // Loaded on arrival, so the Guardian check (sedi/guardian) is not loaded with this module.
  // Both versions: 0.1 (a K0 card, as 278.18 sends it) and 0.2 (a K1 card, with its host or Social Authorization).
  for (const [typeUri, spec] of [
    [approverRoleSpec.GUARDIAN_EVIDENCE_TYPE_URI, approverRoleSpec.GUARDIAN_EVIDENCE_SPEC],
    [approverRoleSpec.GUARDIAN_EVIDENCE_V2_TYPE_URI, approverRoleSpec.GUARDIAN_EVIDENCE_V2_SPEC],
  ] as const)
    trustTaskRegistry.register({
      typeUri,
      spec: spec as never,
      orchestration: { requiresDiscovery: false },
      handleRequest: (...args: Parameters<typeof import('./guardianEvidence').handleGuardianEvidence>) =>
        // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
        (require('./guardianEvidence') as typeof import('./guardianEvidence')).handleGuardianEvidence(...args),
    })
}

/*
 * Pending credential-exchange queries awaiting the user's consent, keyed by
 * the QUERY DOCUMENT's own id (not connectionId — unlike a relationship
 * proposal, a wallet can plausibly hold open queries from more than one
 * verifier connection at once), per agent
 * (exchangeStateFor(agent).pendingCredentialExchangeQueries).
 */

/**
 * Verifier asks to see a credential (`credential-exchange/query`): validate
 * through the pipeline, find every credential the wallet holds that answers
 * the DCQL query, and surface them for USER CONSENT: the prompt shows each
 * one, and the person picks the one that is sent. A query nothing answers is
 * shown too, as one nothing answers, so the person knows it came and that
 * nothing goes out. No `#response`/error variant exists for this spec (see
 * the payload's own doc comment): an unanswered query or a declined prompt
 * both simply produce no `credential-exchange/present` reply.
 */
export async function handleInboundCredentialExchangeQuery(
  agent: Agent,
  service: TrustTasksService,
  document: Record<string, unknown>,
  context: InboundContext
): Promise<void> {
  const logger = agent.config.logger
  const outcome = await service.consume(agent.context, {
    spec: credentialExchangeQuery.SPEC as never,
    document,
    myDid: context.recipientDid,
    senderDid: context.senderDid,
    connectionId: context.connectionId,
    // Defer the answer to the user: a handler returning nothing is an
    // 'accepted' outcome with no reply on the wire (mirrors handleInboundPropose).
    handler: async () => undefined,
  })

  if (outcome.kind === 'rejected') {
    logger.warn(
      `${LOG_PREFIX} credential-exchange query rejected: ${JSON.stringify((outcome as { error?: { payload?: unknown } }).error?.payload)}`
    )
    return
  }

  const payload = (document as { payload: credentialExchangeQuery.CredentialExchangeQueryPayload }).payload
  let match: Awaited<ReturnType<typeof matchDcqlQuery>>
  try {
    match = await matchDcqlQuery(agent, payload.dcql_query as never)
  } catch (e) {
    // A DCQL-matching failure should never look like a silent, opaque
    // Credo-level "Error handling message" with no explanation — log it
    // clearly through this module's own conventions instead.
    logger.error(`${LOG_PREFIX} credential-exchange query matching failed: ${(e as Error).message}`)
    return
  }
  if (match.length === 0) {
    logger.info(
      `${LOG_PREFIX} credential-exchange query has no satisfying credential — shown as one nothing answers (query ${document.id})`
    )
  }

  const connection = await agent.modules.didcomm.connections.getById(context.connectionId)
  const queryId = String(document.id)
  exchangeStateFor(agent).pendingCredentialExchangeQueries.set(queryId, { document, context })
  credentialExchangeStore.setQueryPrompt(
    {
      queryId,
      connectionId: context.connectionId,
      verifierLabel: connection.theirLabel ?? 'Unknown Verifier',
      purpose: payload.purpose,
      candidates: match,
      choiceRequired: credentialExchangeChoiceRequired(match),
    },
    // This agent holds the query: a prompt left showing after another agent replaces it is abandoned.
    exchangeStateFor(agent)
  )
  logger.info(
    `${LOG_PREFIX} credential-exchange query received — ${match.length} candidate(s), awaiting user consent (query ${document.id})`
  )
}

/**
 * Every one of the wallet's own credentials that answers a DCQL query, none
 * when it holds none. Confirms satisfiability via Credo's `DcqlService`
 * (needs only the bare DCQL query object — no OID4VP authorization-request
 * envelope; this Trust Task carries the query verbatim, so none exists), then
 * reads the concrete records directly from `agent.w3cCredentials` rather than
 * through Credo's `openid4vc` module's holder-selection helper: until
 * 2026-12-05 the app's module list (`app/src/utils/bc-agent-modules.ts`) did
 * not register that module at all, so `agent.modules.openid4vc` was
 * `undefined` on a phone, and this flow has no reason to depend on it — it
 * exists for the OID4VP request/response pipeline this exchange deliberately
 * doesn't use (see `respondToCredentialExchangeQuery`'s own doc comment).
 * Which records answer, and how, is `credentialExchangeCandidates`
 * (credentialExchangeMatch.ts): every one, never only the first, so the
 * person sees and picks the one that is sent. A record is a candidate only
 * when DCQL's own check accepts it as well (`dcqlValidRecordIds`).
 */
async function matchDcqlQuery(agent: Agent, dcqlQuery: unknown): Promise<CredentialExchangeCandidate[]> {
  const dcqlService = agent.dependencyManager.container.resolve(DcqlService)
  const queryResult = await dcqlService.getCredentialsForRequest(agent.context, dcqlQuery as never)
  if (!queryResult.can_be_satisfied) return []

  // A community badge is never offered to or sent in a proof: a query only a badge matches has no match.
  const allCredentials = withoutBadgeRecords(await agent.w3cCredentials.getAll())
  // Offered only when both checks accept it: DCQL read every record (badges too) and can disagree with our matcher,
  // so a candidate DCQL rejects is dropped, and a badge DCQL accepts is never a candidate to begin with.
  const dcqlValid = dcqlValidRecordIds(queryResult)
  return credentialExchangeCandidates(allCredentials, dcqlQuery).filter((candidate) => dcqlValid.has(candidate.id))
}

/**
 * The user's answer to a pending credential-exchange query.
 *
 * Share: build a challenge-bound VP wrapping the matched credential (the
 * SAME construction the witness ceremony uses for its own VP — a plain W3C
 * Data-Integrity presentation, not Credo's OID4VP/DCQL presentation
 * pipeline, which this exchange has no need of: the spec's own payload
 * doc says a JSON *object* `vp_token` is exactly "a W3C Data-Integrity VP
 * whose proof carries the same nonce and domain"), then send it as
 * `credential-exchange/present` on the query's own thread. Decline: nothing
 * is sent — there is no error/response variant for this spec.
 *
 * Share sends only the credential the person chose (`credentialId`, a
 * candidate's record id, as the prompt showed it), and only while it still
 * answers the query: with no choice, or a choice that no longer answers,
 * nothing is sent.
 */
export async function respondToCredentialExchangeQuery(
  agent: Agent,
  queryId: string,
  accept: boolean,
  credentialId?: string
): Promise<void> {
  const logger = agent.config.logger
  const state = exchangeStateFor(agent)
  const { pendingCredentialExchangeQueries } = state
  const pending = pendingCredentialExchangeQueries.get(queryId)
  const owner = credentialExchangeStore.queryPromptOwner(queryId)
  pendingCredentialExchangeQueries.delete(queryId)
  credentialExchangeStore.clearQueryPrompt(queryId)
  if (!pending) {
    if (owner && owner !== state) {
      // The prompt was still showing when a new agent replaced the one the query came to; that one held it.
      logger.warn(
        `${LOG_PREFIX} credential-exchange query ${queryId} came to an agent no longer running: prompt abandoned, nothing sent`
      )
    } else {
      logger.warn(`${LOG_PREFIX} no pending credential-exchange query ${queryId}`)
    }
    return
  }
  const { document, context } = pending

  if (!accept) {
    logger.info(`${LOG_PREFIX} credential-exchange query declined by user (query ${queryId})`)
    return
  }

  if (!credentialId) {
    logger.warn(
      `${LOG_PREFIX} credential-exchange query shared with no credential chosen — nothing sent (query ${queryId})`
    )
    return
  }

  const payload = (document as { payload: credentialExchangeQuery.CredentialExchangeQueryPayload }).payload
  const match = (await matchDcqlQuery(agent, payload.dcql_query as never)).find(
    (candidate) => candidate.id === credentialId
  )
  if (!match) {
    // Re-checked at answer time: the credential the person chose may no
    // longer be available (deleted meanwhile) or no longer answer the query.
    logger.warn(`${LOG_PREFIX} the chosen credential no longer answers the query at answer time (query ${queryId})`)
    return
  }

  const connection = await agent.modules.didcomm.connections.getById(context.connectionId)
  if (!connection.did || !connection.theirDid) return

  const didDocument = await agent.dids.resolveDidDocument(connection.did)
  const embeddedId = (entries?: unknown[]) =>
    (entries ?? []).find((entry) => typeof entry === 'object' && entry !== null) as { id: string } | undefined
  const rawVerificationMethodId =
    didDocument.verificationMethod?.[0]?.id ??
    embeddedId(didDocument.assertionMethod)?.id ??
    embeddedId(didDocument.authentication)?.id
  if (!rawVerificationMethodId) throw new Error(`no verification method on ${connection.did}`)
  // did:peer numalgo 4 documents (connection.did here) embed a RELATIVE
  // verification method id (e.g. "#key-1") — unlike the did:peer:0 numalgo 0
  // relationship DIDs this file signs under elsewhere, whose resolved id is
  // already fully qualified. Confirmed live: signing under the bare
  // fragment silently never completed (no error, no signature) rather than
  // throwing, so this needs qualifying before use as a verificationMethod
  // reference.
  const verificationMethodId = rawVerificationMethodId.startsWith('#')
    ? `${connection.did}${rawVerificationMethodId}`
    : rawVerificationMethodId

  const vp = await buildChallengeBoundVp(
    agent,
    match.credentialJson,
    verificationMethodId,
    payload.nonce,
    connection.theirDid
  )

  const service = getTrustTasksService(agent)
  const presentDocument: Record<string, unknown> = {
    id: utils.uuid(),
    type: credentialExchangePresent.TYPE_URI,
    threadId: document.threadId ?? document.id,
    issuer: connection.did,
    recipient: connection.theirDid,
    issuedAt: new Date().toISOString(),
    payload: { vp_token: vp },
  }
  const signed = await signDocumentProof(agent, presentDocument, connection.did)
  await service.retain(agent.context, signed, 'request', context.connectionId)
  await sendTrustTaskDocument(agent, context.connectionId, signed)
  logger.info(`${LOG_PREFIX} credential-exchange present sent (query ${queryId})`)
}
