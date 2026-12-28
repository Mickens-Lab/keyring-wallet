/**
 * The relationship-credential exchange's own helpers, without React or any UI: the RCE version and the legacy
 * announcement it rides in, the relationship DIDs, building and validating the relationship credential, its proof
 * options, the contact card's issuance, and the preferences the exchange reads. Moved here from vrc-manager.ts, which
 * re-exports them for its existing callers. The trust-task ceremony imports them from here, so neither it nor this
 * module imports vrc-manager.ts.
 *
 * What depends on the phone (stored preferences, the biometric prompt and hardware key, the evidence block, toasts)
 * goes through the exchange host (./host.ts); the app installs its own (./appHost.ts).
 */
import { Agent, PeerDidNumAlgo } from '@credo-ts/core'
import { DidCommConnectionRecord, DidCommOutOfBandRole } from '@credo-ts/didcomm'

import type { WitnessConnectionState } from '../context/WitnessConnectionProvider'
import { RelationshipDidRepository } from '../repositories/RelationshipDidRepository'
import { buildRCardCredential, loadRCardTemplate } from '../services/rCardCredential'
import {
  DATA_INTEGRITY_PROOF_TYPE,
  EDDSA_RDFC_2022_CRYPTOSUITE_NAME,
} from '../services/EddsaRdfc2022DataIntegritySuite'
import { extractFormInputFromJCard } from '../types/rcard'
import {
  DTG_CONTEXT_URL,
  RELATIONSHIP_CONTEXT_URL,
  REGISTRY_DTG_CONTEXT_URL,
  HARDWARE_EVIDENCE_CONTEXT_URL,
} from '../types/relationshipContext'
import { selectCredentialContexts } from '../utils/selectCredentialContexts'
import { createVrcLogger } from '../vrc-logging'
import { vrcFlowStore } from '../witnessStatusStore'
import { exchangeStateFor, registerForExchange, registeredForExchange } from './agentState'
import { getExchangeHost } from './host'

/**
 * RCE (Relationship Credential Exchange) protocol version this app speaks.
 *
 * - v1: VCDM 1.1 credentials (issuanceDate/expirationDate, v1 context)
 * - v2: VCDM 2.0 credentials (validFrom/validUntil, v2 context). A peer that
 *       announces exactly v2 is no longer issued VC 2.0 credentials: the
 *       cred-spec requires DataIntegrityProof on every VC 2.0 VRC, so such a
 *       peer is treated as pre-v2 (legacy VCDM 1.1 VRC, no RCard) — see
 *       counterpartySpeaksVc20. Pre-production only: no shipped build is
 *       known to announce v2 without v3.
 * - v3: W3C Data Integrity proofs (DataIntegrityProof + eddsa-rdfc-2022)
 *       for peer-to-peer VRC/RCard issuance. v3 implies v2 (DI is only ever
 *       issued on VCDM 2.0 credentials). Verification is dual-stack forever:
 *       a v3 peer still accepts Ed25519Signature2018 proofs silently
 *       (docs/CRYPTO_SUITE_FOLLOWUP.md, Decisions 6 and 7).
 *
 * - v4: the Trust Task dialect. The relationship exchange can additionally
 *       run as Trust Task documents (`vrc/relationships/propose` and its
 *       `#response`, per the merged upstream specifications) over the
 *       binding-0.2 dedicated message type — see `modules/trust-tasks`.
 *       v4 changes nothing about credentials; both dialects write the same
 *       repository state, and peers below v4 never see a Trust Task message.
 *
 * - v5: the hardware-evidence context. A VC 2.0 VRC issued to a v5+ peer
 *       lists HARDWARE_EVIDENCE_CONTEXT_URL as its third `@context` entry (a
 *       dedicated, `@vocab`-free context for the `evidence` block) instead of
 *       the legacy DTG_CONTEXT_URL, whose `@vocab` only ever existed to make
 *       that block signable. A pre-v5 peer has no bundled copy of the new
 *       context, so it still gets the legacy entry. v5 implies v4.
 *
 * - v6: NOT spoken by this app. Other Keyring builds use it to say that they
 *       hold a conversation with a person (`keyring/chat/1.0` chat events in
 *       place of plain BasicMessages). This app has no such conversation, so
 *       it announces v5: a v6 contact then sends it plain BasicMessages, as
 *       to any v5 build, and those are not kept (modules/agent-chat/noPersonChat.ts).
 *       A contact's own v6 is read as v5: nothing here looks above 5.
 *
 * The version is announced in the relationshipDid handshake message
 * (`vrc:rceVersion:<n>`). A peer that doesn't announce one is treated as v1,
 * so exchanges with pre-VC-2.0 app versions still produce credentials the
 * old peer can validate.
 */
export const RCE_PROTOCOL_VERSION = 5

/** A parsed `vrc:relationshipDid:… vrc:rceVersion:N` legacy announcement. */
export interface LegacyRelationshipAnnouncement {
  relationshipDid: string
  counterpartyRceVersion: number
}

/**
 * Parse the legacy relationshipDid announcement out of a basic-message body.
 * Extracted so the dual-accept gate (a sub-v4
 * peer's announcement must both drive the untouched legacy dance AND suppress
 * the Trust Task dialect) is testable against real wire-format strings —
 * v3-and-below peers only ever speak this format, never the Trust Task one.
 * Returns undefined for content with no `vrc:relationshipDid:` at all, or a
 * malformed one (present but no DID captured).
 */
export function parseLegacyRelationshipAnnouncement(content: string): LegacyRelationshipAnnouncement | undefined {
  if (!content.includes('vrc:relationshipDid:')) return undefined
  const match = content.match(/vrc:relationshipDid:(did:peer:[a-zA-Z0-9]+)/)
  if (!match || !match[1]) return undefined

  // RCE protocol version announced by the peer (absent = 1, pre-VC-2.0 app)
  const versionMatch = content.match(/vrc:rceVersion:(\d+)/)
  const counterpartyRceVersion = versionMatch ? parseInt(versionMatch[1], 10) : 1

  return { relationshipDid: match[1], counterpartyRceVersion }
}

/**
 * Default expiration time for VRC credentials (in days)
 * Set via W3C VC v1 `expirationDate` field
 */
const DEFAULT_CREDENTIAL_EXPIRATION_DAYS = 7
const DEFAULT_CREDENTIAL_EXPIRATION_MS = DEFAULT_CREDENTIAL_EXPIRATION_DAYS * 24 * 60 * 60 * 1000

/**
 * Result of validating a RelationshipCredential against stored DIDs
 */
export interface RelationshipCredentialValidation {
  /** Whether the credential passes all validation checks */
  isValid: boolean
  /** Whether the issuer DID matches the stored counterparty relationship DID */
  issuerDidMatches: boolean
  /** Whether the subject DID matches our stored relationship DID */
  subjectDidMatches: boolean
  /** The expected issuer DID (from stored record) */
  expectedIssuerDid?: string
  /** The expected subject DID (our relationship DID from stored record) */
  expectedSubjectDid?: string
  /** The actual issuer DID from the credential */
  actualIssuerDid?: string
  /** The actual subject DID from the credential */
  actualSubjectDid?: string
  /** Validation error message (if any) */
  errorMessage?: string
}

/**
 * Validate a RelationshipCredential against the stored relationship DIDs
 *
 * This function checks that:
 * 1. The issuer DID in the credential matches the counterparty's relationship DID we received during connection
 * 2. The subject DID in the credential matches our relationship DID that we sent during connection
 *
 * If either doesn't match, it could indicate:
 * - A spoofing attack
 * - Data corruption
 * - A mismatch in the exchange flow
 *
 * @param agent The agent instance
 * @param connectionId The connection ID associated with this credential offer
 * @param credentialIssuerDid The issuer.id from the credential
 * @param credentialSubjectDid The credentialSubject.id from the credential
 * @returns Validation result with detailed information about any mismatches
 */
export async function validateRelationshipCredential(
  agent: Agent,
  connectionId: string,
  credentialIssuerDid: string,
  credentialSubjectDid: string
): Promise<RelationshipCredentialValidation> {
  const logger = createVrcLogger(agent, { module: 'vrc', side: 'RECEIVER', component: 'validateCredential' })

  try {
    // Get the connection to find theirDid
    const connection = await agent.modules.didcomm.connections.getById(connectionId)
    if (!connection.theirDid) {
      return {
        isValid: false,
        issuerDidMatches: false,
        subjectDidMatches: false,
        actualIssuerDid: credentialIssuerDid,
        actualSubjectDid: credentialSubjectDid,
        errorMessage: 'Connection has no theirDid - cannot validate relationship DIDs',
      }
    }

    // Get the stored relationship DID record
    const repository = agent.dependencyManager.resolve(RelationshipDidRepository)
    const record = await repository.findByConnectionDid(agent.context, connection.theirDid)

    if (!record) {
      logger.warn(`No relationship DID record found for connection ${connectionId}`)
      return {
        isValid: false,
        issuerDidMatches: false,
        subjectDidMatches: false,
        actualIssuerDid: credentialIssuerDid,
        actualSubjectDid: credentialSubjectDid,
        errorMessage: 'No relationship DID record found for this connection',
      }
    }

    // Check issuer DID (should match counterparty's relationship DID)
    const expectedIssuerDid = record.counterpartyRelationshipDid
    const issuerDidMatches = !expectedIssuerDid || credentialIssuerDid === expectedIssuerDid

    // Check subject DID (should match our relationship DID)
    const expectedSubjectDid = record.myRelationshipDid
    const subjectDidMatches = !expectedSubjectDid || credentialSubjectDid === expectedSubjectDid

    const isValid = issuerDidMatches && subjectDidMatches

    if (!isValid) {
      const mismatches: string[] = []
      if (!issuerDidMatches) {
        mismatches.push(`Issuer DID mismatch: expected ${expectedIssuerDid}, got ${credentialIssuerDid}`)
      }
      if (!subjectDidMatches) {
        mismatches.push(`Subject DID mismatch: expected ${expectedSubjectDid}, got ${credentialSubjectDid}`)
      }
      logger.warn(`Relationship credential validation failed: ${mismatches.join('; ')}`)
    } else {
      logger.info('Relationship credential validation passed')
    }

    return {
      isValid,
      issuerDidMatches,
      subjectDidMatches,
      expectedIssuerDid,
      expectedSubjectDid,
      actualIssuerDid: credentialIssuerDid,
      actualSubjectDid: credentialSubjectDid,
      errorMessage: isValid ? undefined : 'Relationship DID mismatch detected',
    }
  } catch (error) {
    logger.error(`Failed to validate relationship credential: ${(error as Error).message}`, error)
    return {
      isValid: false,
      issuerDidMatches: false,
      subjectDidMatches: false,
      actualIssuerDid: credentialIssuerDid,
      actualSubjectDid: credentialSubjectDid,
      errorMessage: `Validation error: ${(error as Error).message}`,
    }
  }
}

/**
 * The shape of a VRC chosen by the path that issues it rather than by the
 * peer's RCE announcement.
 * `suite` is informational for the builder (the signature is made by the
 * caller); it is kept here so one object describes the credential end to end.
 */
export interface VrcProfile {
  vc20: boolean
  dataIntegrity: boolean
  suite: 'eddsa-jcs-2022' | 'eddsa-rdfc-2022'
  /** Whether the credential expires (`validUntil`); false leaves the member out. */
  validUntil: boolean
  /** Whether the hardware-attestation evidence context is declared. */
  evidence: boolean
}

/**
 * Build VRC credential.
 *
 * Per the DTG spec, `issuer` is a bare DID string — the human-readable contact
 * info (name/email/org) travels in a separate RelationshipCard (RCard)
 * credential issued right after the VRC (see issueRCardCredential).
 *
 * @param agent an Agent instance
 * @param myRelationshipDid my relationship DID to use as issuer
 * @param counterpartyRelationshipDid counterparty's relationship DID to use as credentialSubject.id
 * @returns The credential object
 */
export async function buildVrcCredential(
  agent: Agent,
  myRelationshipDid: string,
  counterpartyRelationshipDid: string,
  profile?: VrcProfile
): Promise<{ credential: any }> {
  // Backdate issuance to tolerate clock skew between issuer and holder devices —
  // the holder rejects credentials whose issuanceDate is in its future.
  const CLOCK_SKEW_ALLOWANCE_MS = 5 * 60 * 1000
  const issuanceTimestamp = new Date(Date.now() - CLOCK_SKEW_ALLOWANCE_MS).toISOString()
  const expirationTimestamp = new Date(Date.now() + DEFAULT_CREDENTIAL_EXPIRATION_MS).toISOString()

  // A VC 2.0 VRC is only ever issued to a DI-capable peer (RCE v3+; see
  // counterpartySpeaksVc20), so useVc20 implies DataIntegrityProof: DI needs
  // no suite context at all (credentials/v2 already defines the
  // DataIntegrityProof terms, nothing is appended during signing —
  // docs/CRYPTO_SUITE_FOLLOWUP.md, Level 0 spike check 4).
  // An explicit profile (the shared-connect path) selects the shape by path,
  // not by the RCE version a peer announced: peers outside Keyring never announce one.
  const useVc20 = profile ? profile.vc20 : await counterpartySpeaksVc20(agent, counterpartyRelationshipDid)
  const useDi = profile ? profile.dataIntegrity : useVc20

  const useHardwareEvidenceContext = profile
    ? profile.evidence && useVc20
    : useVc20 && (await counterpartySpeaksHardwareEvidenceContext(agent, counterpartyRelationshipDid))
  // Without evidence (profile.evidence false) the credential names no evidence terms, so no third context is needed.
  const evidenceContexts = profile && !profile.evidence ? [] : [selectVrcEvidenceContextUrl(useHardwareEvidenceContext)]

  const credential: any = useVc20
    ? {
        // VCDM 2.0 shape per the DTG spec (SHOULD issue 2.0). Proof-context
        // rules live in selectCredentialContexts (shared with the RCard builder).
        //
        // Real DTG registry context, per cred-spec's `@context` array
        // requirement (exactly this IRI second, after credentials/v2) —
        // PLUS a third entry that covers the hardware-attestation `evidence`
        // block's terms (attestation, hardwareBinding, ...), which the
        // registry context does not define. For a v5+ peer that is the
        // dedicated HARDWARE_EVIDENCE_CONTEXT_URL (no @vocab; provisional
        // IRI). For an older peer, which has no bundled copy of it, it stays
        // the legacy DTG_CONTEXT_URL, whose @vocab is what made the block
        // signable. Without one of them, JSON-LD safe-mode signing
        // rejects any VC 2.0 VRC carrying real attestation evidence —
        // silent on emulators (which skip hardware attestation entirely)
        // and in every existing test (none build a credential with an
        // evidence block), only surfacing on a real-device signed
        // exchange (found 2026-09-29). Every document loader already
        // resolves both IRIs (dual-read), so already-issued/legacy
        // credentials keep verifying unchanged either way. Must be set
        // here, before hardware signing — BiometricSignatureVerifier's
        // extractSignedContent only strips evidence/proof, so the context
        // can't be appended after signing without invalidating the
        // hardware signature.
        '@context': selectCredentialContexts({ useVc20, useDi }, [REGISTRY_DTG_CONTEXT_URL, ...evidenceContexts]),
        type: ['VerifiableCredential', 'DTGCredential', 'RelationshipCredential'],
        // Bare DID string per DTG spec — contact info rides in the RCard instead
        issuer: myRelationshipDid,
        // cred-spec Base Structure / VRC section: REQUIRED, exactly one of
        // pairwise|directed|public, declaring the correlation scope of the
        // identifier in `issuer`. That identifier is the per-relationship
        // did:peer:0 minted for ONE counterparty by getOrCreateRelationshipDid
        // (fresh key per counterparty DID, never shared across
        // counterparties), so it is pairwise — the value the spec RECOMMENDS
        // for a VRC. The registry v1 context defines the term, so this is
        // signable in JSON-LD safe mode with no further context. Emitted
        // before hardware signing, so it is part of the hardware-signed bytes.
        issuerScope: 'pairwise',
        validFrom: issuanceTimestamp,
        ...(profile && !profile.validUntil ? {} : { validUntil: expirationTimestamp }),
        credentialSubject: {
          id: counterpartyRelationshipDid,
        },
      }
    : {
        // Legacy VCDM 1.1 shape — peer did not announce RCE v2 (older app version).
        // Pre-Phase-5 peers don't understand the RelationshipCard credential
        // (no RCard exchange, no bundled RCard context), so the contact info
        // still rides inside the issuer object — the exact shape their contact
        // display reads.
        '@context': selectCredentialContexts({ useVc20: false }, [DTG_CONTEXT_URL, RELATIONSHIP_CONTEXT_URL]),
        type: ['VerifiableCredential', 'DTGCredential', 'RelationshipCredential'],
        issuer: await buildLegacyIssuerObject(agent, myRelationshipDid),
        issuanceDate: issuanceTimestamp,
        validFrom: issuanceTimestamp,
        expirationDate: expirationTimestamp,
        validUntil: expirationTimestamp,
        credentialSubject: {
          id: counterpartyRelationshipDid,
        },
      }

  return { credential }
}

/**
 * Legacy VRC issuer object for pre-Phase-5 peers: `{id, name, email?,
 * organization?}` populated from the local R-Card template. Old app versions
 * read the contact display name from this object, so exchanges with them must
 * keep embedding it (new peers get a bare DID + a separate RCard instead).
 */
export async function buildLegacyIssuerObject(
  agent: Agent,
  myRelationshipDid: string
): Promise<Record<string, string>> {
  const issuer: Record<string, string> = { id: myRelationshipDid, name: 'Unknown Contact' }

  try {
    const template = await loadRCardTemplate(agent)
    if (template?.jcard) {
      const formInput = extractFormInputFromJCard(template.jcard)
      const firstName = formInput.firstName?.trim() || ''
      const lastName = formInput.lastName?.trim() || ''
      if (firstName || lastName) {
        issuer.name = `${firstName} ${lastName}`.trim()
      }
      if (formInput.email?.trim()) {
        issuer.email = formInput.email.trim()
      }
      if (formInput.organization?.trim()) {
        issuer.organization = formInput.organization.trim()
      }
    }
  } catch (error) {
    agent.config.logger.warn(`[VRC] Could not load RCard template for legacy issuer: ${(error as Error).message}`)
  }

  return issuer
}

/**
 * Whether the counterparty's stored relationshipDid handshake announced at
 * least the given RCE protocol version. Peers that never announced a version
 * are treated as v1, and lookup failures as "no" — so older peers keep
 * receiving credentials they can validate.
 */
async function counterpartyRceVersionAtLeast(
  agent: Agent,
  counterpartyRelationshipDid: string,
  minVersion: number
): Promise<boolean> {
  try {
    const repository = agent.dependencyManager.resolve(RelationshipDidRepository)
    const record = await repository.findByCounterpartyRelationshipDid(agent.context, counterpartyRelationshipDid)
    return (record?.counterpartyRceVersion ?? 1) >= minVersion
  } catch {
    return false
  }
}

/**
 * Whether we issue VCDM 2.0 credentials to this counterparty. The cred-spec
 * requires every VC 2.0 VRC proof to be a DataIntegrityProof (body.md
 * `proof.type` MUST), so a peer that announced RCE v2 only — VC 2.0 but no DI
 * — is deliberately treated like a pre-v2 peer: it receives the legacy VCDM
 * 1.1 VRC (Ed25519Signature2018, contact info in the issuer object) and no
 * RCard, both of which every v2 build still reads. No VC 2.0 document is ever
 * signed with Ed25519Signature2018. Equivalent to counterpartySpeaksDi; the
 * separate name documents the intent at each call site.
 */
function counterpartySpeaksVc20(agent: Agent, counterpartyRelationshipDid: string): Promise<boolean> {
  return counterpartyRceVersionAtLeast(agent, counterpartyRelationshipDid, 3)
}

/** RCE v3+: the counterparty can verify DataIntegrityProof/eddsa-rdfc-2022 (and so implies VC 2.0). */
function counterpartySpeaksDi(agent: Agent, counterpartyRelationshipDid: string): Promise<boolean> {
  return counterpartyRceVersionAtLeast(agent, counterpartyRelationshipDid, 3)
}

/**
 * RCE v5+: the counterparty bundles the hardware-evidence context and can
 * resolve it offline. Older peers fail to resolve an unknown context IRI, so
 * they must keep receiving the legacy DTG_CONTEXT_URL.
 */
function counterpartySpeaksHardwareEvidenceContext(
  agent: Agent,
  counterpartyRelationshipDid: string
): Promise<boolean> {
  return counterpartyRceVersionAtLeast(agent, counterpartyRelationshipDid, 5)
}

/**
 * The third VRC `@context` entry for a VC 2.0 VRC: the dedicated
 * hardware-evidence context for v5+ peers, the legacy `@vocab`-carrying DTG
 * context for everyone else (see RCE_PROTOCOL_VERSION).
 */
export function selectVrcEvidenceContextUrl(peerSpeaksHardwareEvidenceContext: boolean): string {
  return peerSpeaksHardwareEvidenceContext ? HARDWARE_EVIDENCE_CONTEXT_URL : DTG_CONTEXT_URL
}

/**
 * JSON-LD proof options for a peer-to-peer credential offer, selected by the
 * counterparty's announced RCE capability: DI-capable peers (v3+) get
 * DataIntegrityProof/eddsa-rdfc-2022, everyone else keeps
 * Ed25519Signature2018 (docs/CRYPTO_SUITE_FOLLOWUP.md, Decision 6).
 */
export async function getVrcJsonLdProofOptions(
  agent: Agent,
  counterpartyRelationshipDid: string
): Promise<{ proofType: string; cryptosuite?: string; proofPurpose: string }> {
  const useDi = await counterpartySpeaksDi(agent, counterpartyRelationshipDid)
  return useDi
    ? {
        proofType: DATA_INTEGRITY_PROOF_TYPE,
        cryptosuite: EDDSA_RDFC_2022_CRYPTOSUITE_NAME,
        proofPurpose: 'assertionMethod',
      }
    : { proofType: 'Ed25519Signature2018', proofPurpose: 'assertionMethod' }
}

/**
 * Get or create a relationship DID for interacting with a specific counterparty
 * Uses Credo's storage to persist the mapping for reuse across reconnections
 *
 * Each party generates ONE relationshipDid per relationship that serves dual purposes:
 * - As credentialSubject when receiving VRC from counterparty
 * - As issuer when issuing VRC to counterparty
 *
 * SECURITY: Only uses theirDid (cryptographically verifiable) as counterparty identifier
 *
 * @param agent an Agent instance
 * @param counterpartyConnectionDid The DID of the counterparty (from connection.theirDid)
 * @param connectionId Optional connection ID to associate with this relationship
 * @returns My relationship DID for this counterparty
 */
// In-flight creations keyed by counterparty DID: getOrCreateRelationshipDid's
// find-then-create awaits between the find and the create, so two concurrent
// callers (the connection handler, the trust-task proposer, the issuance
// trigger) could each miss the other's find and mint DIVERGENT DIDs for one
// counterparty — one announced to the peer, another baked into a credential.
// Concurrent callers now share the first caller's promise; the map is cleared
// on settle (the repository is the durable truth). The map is the agent's own
// (exchangeStateFor(agent).relationshipDidCreations, ./agentState.ts).
export async function getOrCreateRelationshipDid(
  agent: Agent,
  counterpartyConnectionDid: string,
  connectionId?: string
): Promise<string> {
  const { relationshipDidCreations } = exchangeStateFor(agent)
  const inFlight = relationshipDidCreations.get(counterpartyConnectionDid)
  if (inFlight) return inFlight
  const creation = createOrReuseRelationshipDid(agent, counterpartyConnectionDid, connectionId)
  relationshipDidCreations.set(counterpartyConnectionDid, creation)
  try {
    return await creation
  } finally {
    relationshipDidCreations.delete(counterpartyConnectionDid)
  }
}

async function createOrReuseRelationshipDid(
  agent: Agent,
  counterpartyConnectionDid: string,
  connectionId?: string
): Promise<string> {
  // Get the repository
  const repository = agent.dependencyManager.resolve(RelationshipDidRepository)

  // Try to find existing relationship DID record
  const existingRecord = await repository.findByConnectionDid(agent.context, counterpartyConnectionDid)

  if (existingRecord) {
    agent.config.logger.info(`[VRC] Reusing existing relationshipDid for counterparty ${counterpartyConnectionDid}`)
    return existingRecord.myRelationshipDid
  }

  // Create new did:peer:0 for this relationship
  agent.config.logger.info(`[VRC] Creating new relationshipDid for counterparty ${counterpartyConnectionDid}`)
  const didResult = await agent.dids.create({
    method: 'peer',
    options: {
      numAlgo: PeerDidNumAlgo.InceptionKeyWithoutDoc,
      createKey: { type: { kty: 'OKP', crv: 'Ed25519' } },
    },
  })

  const relationshipDid = didResult.didState.did
  if (!relationshipDid) {
    throw new Error('Failed to create relationship DID')
  }

  // Store the mapping
  await repository.createOrUpdate(agent.context, counterpartyConnectionDid, relationshipDid, connectionId)
  agent.config.logger.info(
    `[VRC] Created and stored relationshipDid ${relationshipDid} for counterparty ${counterpartyConnectionDid}`
  )

  return relationshipDid
}

/**
 * Set relationship DID in connection metadata for bidirectional VRC exchange
 *
 * @param agent an Agent instance
 * @param connectionId The connection ID
 * @param relationshipDid My relationship DID to communicate to counterparty
 */
export async function setRelationshipDidOnConnection(
  agent: Agent,
  connectionId: string,
  relationshipDid: string
): Promise<void> {
  const connection = await agent.modules.didcomm.connections.getById(connectionId)
  await connection.metadata.set('relationshipDid', { did: relationshipDid })
  // Note: Credo auto-persists metadata changes, no explicit update needed
}

/**
 * Build the unsigned VRC and run the hardware-attestation flow (biometric
 * prompt → evidence block) when the preference allows and hardware supports
 * it. Shared by the legacy issue-credential leg and the trust-task issue leg —
 * the credential and its evidence are identical whichever leg delivers it.
 */
export async function prepareVrcCredentialWithEvidence(
  agent: Agent,
  connectionRecord: DidCommConnectionRecord,
  myRelationshipDid: string,
  counterpartyRelationshipDid: string
): Promise<{ credential: any; biometricSkipped: boolean }> {
  const logger = createVrcLogger(agent, { module: 'vrc', side: 'INVITER', component: 'prepareVrcCredential' })
  let biometricSkipped = false

  // The hardware-attestation preference, read through the exchange host — callers are
  // agent event handlers with no access to React context/useStore()
  const { hardwareSigning: useHardwareAttestation } = await getExchangeHost(agent).preferences()

  logger.debug(`Hardware attestation preference: ${useHardwareAttestation}`)

  const buildResult = await buildVrcCredential(agent, myRelationshipDid, counterpartyRelationshipDid)
  const credential = buildResult.credential

  logger.debug(`W3C credential: issuer=${myRelationshipDid}, subject=${counterpartyRelationshipDid}`)

  const vrcContentForSigning = JSON.stringify(credential)
  logger.info(`VRC content prepared for signing (${vrcContentForSigning.length} chars)`)

  if (useHardwareAttestation) {
    logger.info(`Step 3: Requesting biometric signing for ${connectionRecord.theirLabel || 'Unknown Contact'}...`)

    const counterpartyName = connectionRecord.theirLabel || 'Unknown Contact'

    // The host asks the person and signs with the hardware key, and builds the evidence block from that signature.
    const { biometric: biometricResult, evidence: evidenceResult } = await getExchangeHost(agent).signForCredential(
      vrcContentForSigning,
      { agent, connectionId: connectionRecord.id, counterpartyName }
    )

    logger.info(`Biometric result: ${biometricResult.reason}`)

    if (!biometricResult.success && biometricResult.reason !== 'not_available') {
      biometricSkipped = true
      logger.warn(`⚠️ Biometric ${biometricResult.reason} — proceeding without hardware attestation`)
      vrcFlowStore.setStatus(connectionRecord.id, 'biometric-fallback', false)
      await new Promise<void>((resolve) => setTimeout(resolve, 2000))
      vrcFlowStore.setStatus(connectionRecord.id, 'preparing-offer', false)
    }

    if (biometricResult.reason === 'confirmed') {
      logger.info(
        `✅ Biometric confirmed [${biometricResult.hardwareSignature?.platform}/${biometricResult.hardwareSignature?.keyStorage}]`
      )

      if (biometricResult.hardwareSignature) {
        if (evidenceResult?.success && evidenceResult.evidence) {
          credential.evidence = [evidenceResult.evidence]
          logger.info(
            `✅ Evidence block added [${evidenceResult.evidence.attestation.certificateChain.length} certs, source=${evidenceResult.attestationSource || 'none'}]`
          )
        } else {
          logger.warn(`⚠️ Could not build evidence block: ${evidenceResult?.error || 'unknown error'}`)
          logger.warn(`VRC will be issued without hardware attestation evidence`)
        }
      } else {
        logger.info(`ℹ️ No hardware signature available`)
      }
    } else if (biometricResult.reason === 'not_available') {
      logger.info(`ℹ️ Biometrics not available - proceeding without biometric confirmation`)
    }
  } else {
    logger.info(`Hardware attestation disabled — skipping biometric evidence`)
  }

  return { credential, biometricSkipped }
}

/**
 * Issue a RelationshipCard (RCard) credential to the counterparty.
 *
 * The RCard is a separate exchanged VDS (type ["VerifiableCredential",
 * "RelationshipCard"]) that carries the human-readable contact info from the
 * local R-Card template — name/email/organization no longer ride inside the
 * VRC issuer object. The receiving wallet auto-accepts it (see the
 * RelationshipCard auto-accept in setupVrcConnectionHandler) and uses it as
 * the display source for the contact.
 *
 * Skipped silently when the user has no R-Card template.
 */
export async function issueRCardCredential(
  agent: Agent,
  connectionRecord: DidCommConnectionRecord,
  myRelationshipDid: string,
  counterpartyRelationshipDid: string
): Promise<void> {
  const logger = createVrcLogger(agent, { module: 'vrc', side: 'INVITER', component: 'issueRCardCredential' })

  // The connections where this agent already sent an R-Card offer, so a retried issueVrcCredential on the same
  // connection does not send a second one.
  const { connectionRCardOffers } = exchangeStateFor(agent)
  const connectionId = connectionRecord.id
  const existingStatus = connectionRCardOffers.get(connectionId)
  if (existingStatus === 'pending' || existingStatus === 'offered') {
    logger.debug(`Skipping duplicate RCard offer | Connection: ${connectionId} | Status: ${existingStatus}`)
    return
  }
  connectionRCardOffers.set(connectionId, 'pending')

  // Pre-Phase-5 peers (no RCE v2 announcement) can't handle an RCard offer:
  // they don't bundle the RCard context so verification of the issued
  // credential fails, and the unexpected offer surfaces as a second actionable
  // chat bubble. Their contact info travels in the legacy VRC issuer object.
  const useVc20 = await counterpartySpeaksVc20(agent, counterpartyRelationshipDid)
  if (!useVc20) {
    logger.info(`Peer is RCE v1 (pre-RCard app) — skipping RCard issuance | Connection: ${connectionId}`)
    connectionRCardOffers.delete(connectionId)
    return
  }

  const useDi = await counterpartySpeaksDi(agent, counterpartyRelationshipDid)
  const credential = await buildRCardCredential(agent, myRelationshipDid, counterpartyRelationshipDid, {
    useVc20,
    useDi,
  })
  if (!credential) {
    logger.info(`No R-Card template available — skipping RCard issuance | Connection: ${connectionId}`)
    connectionRCardOffers.delete(connectionId)
    return
  }

  try {
    // Capability-gated proof options (same gate as the VRC offer, Decision 6)
    const proofOptions = await getVrcJsonLdProofOptions(agent, counterpartyRelationshipDid)
    await agent.modules.didcomm.credentials.offerCredential({
      connectionId,
      protocolVersion: 'v2',
      credentialFormats: {
        jsonld: {
          credential,
          options: proofOptions,
        },
      },
    } as any)

    connectionRCardOffers.set(connectionId, 'offered')
    logger.info(`✓ RCard offer sent | Connection: ${connectionId}`)

    // Record which of our own profiles was shared with this counterparty, so
    // our ContactDetails page for them can show it.
    // Best-effort: a failure here shouldn't undo an offer already sent.
    if (connectionRecord.theirDid) {
      try {
        const sharedTemplate = await loadRCardTemplate(agent)
        if (sharedTemplate) {
          const repository = agent.dependencyManager.resolve(RelationshipDidRepository)
          await repository.updateSharedProfile(
            agent.context,
            connectionRecord.theirDid,
            sharedTemplate.id,
            sharedTemplate.label
          )
        }
      } catch (error) {
        logger.error(
          `Failed to record shared profile | Connection: ${connectionId}: ${(error as Error).message}`,
          error
        )
      }
    }
  } catch (error) {
    connectionRCardOffers.set(connectionId, 'failed')
    logger.error(`Failed to offer RCard | Connection: ${connectionId}: ${(error as Error).message}`, error)
    throw error
  }
}

/**
 * Issue the R-Card on a connection whose relationship exchange the Trust Task
 * dialect has just ACCEPTED (both relationship DIDs and the peer's RCE
 * version are on the record). Called by the ceremony from both the responder's
 * acceptance and the proposer's consumption of it.
 *
 * Why a second trigger: the legacy trigger (the peer's
 * `vrc:relationshipDid … rceVersion` basic-message announcement) can be lost
 * — observed live: the connection-complete trigger deferred ("Peer RCE version
 * unknown yet") and nothing resumed it, so the task exchange completed while
 * the R-Card never went out and the contact showed as "Unknown …DID". The
 * accepted proposal is processed reliably by both sides and carries the same
 * facts, so it triggers the R-Card too. Duplicate-safe: issueRCardCredential's
 * own per-connection lock makes whichever trigger runs second a no-op. The
 * invitation's mode flag is respected exactly as the legacy triggers do
 * (bidirectional: both sides; unidirectional: the INVITER only).
 */
export async function issueRCardForAcceptedExchange(agent: Agent, connectionId: string): Promise<void> {
  const logger = createVrcLogger(agent, { module: 'vrc', side: 'INVITER', component: 'issueRCardForAcceptedExchange' })
  const connection = await agent.modules.didcomm.connections.getById(connectionId)
  if (!connection.theirDid) return
  const repository = agent.dependencyManager.resolve(RelationshipDidRepository)
  const record = await repository.findByConnectionDid(agent.context, connection.theirDid)
  if (!record?.myRelationshipDid || !record.counterpartyRelationshipDid) {
    logger.debug(`R-Card trigger skipped — relationship DIDs incomplete | Connection: ${connectionId}`)
    return
  }

  if (connection.outOfBandId) {
    const outOfBandRecord = await agent.modules.didcomm.oob.findById(connection.outOfBandId)
    const goalCode = outOfBandRecord?.outOfBandInvitation?.goalCode
    const isBidirectional = goalCode === 'relationship.credential.bidirectional'
    const isUnidirectional = goalCode === 'relationship.credential'
    const isInviter = outOfBandRecord?.role === DidCommOutOfBandRole.Sender
    if (!(isBidirectional || (isUnidirectional && isInviter))) {
      logger.debug(`R-Card trigger skipped — invitation mode ${goalCode ?? 'unknown'} | Connection: ${connectionId}`)
      return
    }
  }

  logger.info(`Triggering R-Card issuance from the accepted relationship exchange | Connection: ${connectionId}`)
  await issueRCardCredential(agent, connection, record.myRelationshipDid, record.counterpartyRelationshipDid)
}

/**
 * Register the callback that reads the witness connection state. Called by WitnessConnectionProvider so the exchange
 * can check witness availability. With an agent, for that agent alone; with none, as the process default.
 *
 * @param callback Function to call to get current witness state
 */
export function registerWitnessStateGetter(callback: () => WitnessConnectionState, agent?: Agent): void {
  registerForExchange('witnessStateGetter', callback, agent)
}

/**
 * The currently connected witness's connection id, if any — how the
 * trust-task ceremony decides whether an exchange can run witnessed.
 */
export function getConnectedWitnessConnectionId(agent?: Agent): string | undefined {
  return registeredForExchange('witnessStateGetter', agent)?.().connectedWitness?.connectionId
}

/** The witness connection state the provider registered, or an empty state when none is registered. */
export function currentWitnessState(agent?: Agent): WitnessConnectionState {
  const witnessStateGetter = registeredForExchange('witnessStateGetter', agent)
  return witnessStateGetter ? witnessStateGetter() : {}
}

/** The user's witnessing preference (the app's host defaults it to true), for the task ceremony's gating. */
export async function isWitnessingPreferred(agent?: Agent): Promise<boolean> {
  return (await getExchangeHost(agent).preferences()).witnessing
}

/**
 * The `useLocalityConfirmation` preference, through the exchange host. The
 * app's host reads it with a default of TRUE, matching the store's own
 * default (see appHost.ts).
 */
export async function isLocalityConfirmationPreferred(agent?: Agent): Promise<boolean> {
  return (await getExchangeHost(agent).preferences()).locality
}
