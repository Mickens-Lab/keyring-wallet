/**
 * What the relationship ceremony (ceremony.ts) and Keyring's own Trust Task types (builtinTasks.ts) both use: the
 * log prefix, the Trust Task service, the carriage a document takes to a peer (with the TSP switch it reads), the send,
 * and the challenge-bound presentation for a witness session. Moved here from ceremony.ts unchanged, so neither of
 * those two files imports the other for them; ceremony.ts re-exports every name, and its importers are unchanged.
 *
 * Imports neither ceremony.ts nor builtinTasks.ts.
 *
 * @module trust-tasks/ceremonyShared
 */

import type { Agent } from '@credo-ts/core'
import { ClaimFormat, JsonTransformer, W3cPresentation } from '@credo-ts/core'

import { createDidCommV1Carriage } from './module/DidCommV1Carriage'
import { createDidCommV2Carriage } from './module/DidCommV2Carriage'
import { createTspCarriage } from './module/TspCarriage'
import { peerReadsTsp } from './module/contactTspCapability'
import { TrustTasksModule } from './module/TrustTasksModule'
import { TrustTasksService } from './services/TrustTasksService'

export const LOG_PREFIX = '[TrustTasks:Ceremony]'

/**
 * Wallet-to-wallet TSP carriage: whether this phone may send a Trust Task document as a TSP envelope. On as shipped;
 * the wallet app applies its own setting at start-up. It decides only what THIS phone may send: a send uses TSP only to
 * a contact that has said it reads TSP envelopes (contactTspCapability.ts), and the binding otherwise. The envelope's
 * handler is registered whatever this says (setupTrustTasksInbound).
 * A wallet-to-wallet TSP carriage does not wait on ecosystem interop.
 */
export const TSP_CARRIAGE_ON_BY_DEFAULT = true

/** Set to true in a release to stop every TSP send, whatever was set: documents take the binding. Never turns it on. */
export const TSP_SEND_REMOTE_OFF: { off: boolean } = { off: false }

let tspCarriageEnabled = TSP_CARRIAGE_ON_BY_DEFAULT

export function setTspCarriageEnabled(enabled: boolean): void {
  tspCarriageEnabled = enabled
}

export function isTspCarriageEnabled(): boolean {
  return tspCarriageEnabled && !TSP_SEND_REMOTE_OFF.off
}

export type TrustTaskCarriageKind = 'didcomm-v1' | 'didcomm-v2' | 'tsp'

/**
 * The carriage a document takes to a peer, per connection:
 *
 * | TSP developer flag | connection | carriage |
 * |---|---|---|
 * | on  | v1 or v2 | TSP envelope, delivered on that connection |
 * | off | v2 | DIDComm v2 binding |
 * | off | v1 | DIDComm v1 binding |
 *
 * TSP is an envelope, not a connection type: it rides whichever DIDComm
 * version the connection speaks (the envelope
 * and keys were measured over v2 in tsp-reference/ref-19). Without the flag
 * the connection's own DIDComm version decides — a v2 record exists only
 * because the peer produced or accepted a v2 invitation. None of this
 * rewrites a document: carriages are byte-identical for it (ref-16). The
 * choice is not read from a `TSPTransport` service in the peer's DID document here.
 */
export async function selectCarriage(agent: Agent, connectionId: string): Promise<TrustTaskCarriageKind> {
  if (isTspCarriageEnabled() && (await peerReadsTsp(agent, connectionId))) return 'tsp'
  const connection = await agent.modules.didcomm.connections.getById(connectionId)
  return connection.didcommVersion === 'v2' ? 'didcomm-v2' : 'didcomm-v1'
}

/** Resolve (registering on first use) the module's service from an agent. */
export function getTrustTasksService(agent: Agent): TrustTasksService {
  const container = agent.dependencyManager.container
  if (!container.isRegistered(TrustTasksService)) {
    new TrustTasksModule().register(agent.dependencyManager)
  }
  return container.resolve(TrustTasksService)
}

/**
 * Build a signed Verifiable Presentation wrapping the signed VRC, bound to a
 * witness session's {challenge, domain}. Mirrors the legacy witnessed flow's
 * construction: the VP @context follows the wrapped credential's data model,
 * and the VP proof stays Ed25519Signature2018 until the witness dual-verifies
 * Data Integrity presentations (docs/CRYPTO_SUITE_FOLLOWUP.md).
 */
export async function buildChallengeBoundVp(
  agent: Agent,
  signedVcJson: Record<string, unknown>,
  verificationMethodId: string,
  challenge: string,
  domain: string
): Promise<Record<string, unknown>> {
  const holderDid = verificationMethodId.split('#')[0]
  const contexts: unknown[] = Array.isArray(signedVcJson['@context'])
    ? (signedVcJson['@context'] as unknown[])
    : [signedVcJson['@context']]
  const vpContext = contexts.includes('https://www.w3.org/ns/credentials/v2')
    ? 'https://www.w3.org/ns/credentials/v2'
    : 'https://www.w3.org/2018/credentials/v1'
  const vpUnsigned = JsonTransformer.fromJSON(
    {
      '@context': [vpContext],
      type: ['VerifiablePresentation'],
      holder: holderDid,
      verifiableCredential: [signedVcJson],
    },
    W3cPresentation
  )
  // proofPurpose deliberately omitted: credo 0.6 types it as a string but the
  // runtime needs a ProofPurpose instance — omitting lets vc build an
  // AuthenticationProofPurpose from challenge + domain (same note as the
  // legacy witnessed-vrc-manager).
  const signedVp = await agent.w3cCredentials.signPresentation({
    format: ClaimFormat.LdpVp,
    presentation: vpUnsigned,
    verificationMethod: verificationMethodId,
    proofType: 'Ed25519Signature2018',
    challenge,
    domain,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  return JsonTransformer.toJSON(signedVp) as Record<string, unknown>
}

/**
 * Pack a document onto a carriage and send it over a connection —
 * binding-0.2 (DIDComm-v1) by default, or the real TSP envelope carriage
 * when {@link setTspCarriageEnabled} has opted in.
 */
export async function sendTrustTaskDocument(
  agent: Agent,
  connectionId: string,
  document: Record<string, unknown>
): Promise<void> {
  const kind = await selectCarriage(agent, connectionId)
  const carriage =
    kind === 'didcomm-v2'
      ? createDidCommV2Carriage(agent)
      : kind === 'tsp'
        ? createTspCarriage(agent)
        : createDidCommV1Carriage(agent)
  await carriage.send(document, { connectionId })
}

export interface InboundContext {
  connectionId: string
  senderDid: string
  recipientDid: string
}
