/**
 * The legacy relationship-credential offer: the VRC offered over Credo's issue-credential protocol, with the contact
 * card (RCard) beside it, for a peer below RCE v4. For a v4 pair only the RCard goes this way; the VRC rides the
 * trust-task issue leg (trust-tasks/ceremony.ts). Called from the legacy announcement (./legacyDialect.ts), the
 * legacy witness flow (./witnessLegacy.ts) and the credential-state listener (./credentialEvents.ts).
 *
 * Moved here from vrc-manager.ts unchanged.
 *
 * @module vrc/exchange/legacyOffer
 */
import { Agent } from '@credo-ts/core'
import type { DidCommConnectionRecord } from '@credo-ts/didcomm'

import { exchangeStateFor } from './agentState'
import { getExchangeHost } from './host'
import {
  getVrcJsonLdProofOptions,
  issueRCardCredential,
  prepareVrcCredentialWithEvidence,
  RCE_PROTOCOL_VERSION,
} from './relationship'
import { RelationshipDidRepository } from '../repositories/RelationshipDidRepository'
import { createVrcLogger } from '../vrc-logging'

/**
 * Helper function to issue a VRC credential
 * Includes biometric confirmation before signing (when enabled via preferences)
 * Reads useHardwareAttestation preference directly from AsyncStorage since this
 * function is called from agent event handlers without access to React context.
 *
 * @param preparedCredential - Optional pre-built credential (from witnessed exchange flow).
 *                             If provided, skips biometric confirmation since it was already done.
 */
export async function issueVrcCredential(
  agent: Agent,
  connectionRecord: DidCommConnectionRecord,
  myRelationshipDid: string,
  counterpartyRelationshipDid: string,
  preparedCredential?: any,
  biometricAlreadySkipped?: boolean
): Promise<{ biometricSkipped: boolean }> {
  const logger = createVrcLogger(agent, { module: 'vrc', side: 'INVITER', component: 'issueVrcCredential' })

  // Check connection offer lock to prevent duplicate credential offers (in bidirectional exchange)
  // Allow retry when previous attempt failed — only block if pending or already offered
  const { connectionCredentialOffers } = exchangeStateFor(agent)
  const connectionId = connectionRecord.id
  const existingOfferStatus = connectionCredentialOffers.get(connectionId)
  if (existingOfferStatus === 'pending' || existingOfferStatus === 'offered') {
    logger.debug(`Skipping duplicate credential offer | Connection: ${connectionId} | Status: ${existingOfferStatus}`)
    return { biometricSkipped: false }
  }
  connectionCredentialOffers.set(connectionId, 'pending')

  // v4 pairs: the VRC rides the trust-task issue leg, and consent is the
  // accepted proposal — the legacy VRC offer is suppressed so the user is not
  // asked twice and the credential is not delivered twice. The RCard is a VDS
  // with no task yet and still travels the legacy leg.
  const relationshipRepositoryForGate = agent.dependencyManager.resolve(RelationshipDidRepository)
  const relationshipRecordForGate = connectionRecord.theirDid
    ? await relationshipRepositoryForGate.findByConnectionDid(agent.context, connectionRecord.theirDid)
    : null
  if (relationshipRecordForGate?.counterpartyRceVersion === undefined) {
    // The peer's RCE version is not yet known — its relationshipDid
    // announcement hasn't arrived (the connection-complete trigger can win
    // that race). Guessing here is wrong in both directions: a v4 peer would
    // get a stray legacy VRC offer and lose its RCard ("v1" skip). Defer —
    // the announcement-triggered call decides the dialect, and every peer
    // (v1 included) sends the announcement.
    logger.info(`Peer RCE version unknown yet — deferring issuance | Connection: ${connectionId}`)
    connectionCredentialOffers.delete(connectionId)
    return { biometricSkipped: false }
  }
  if (RCE_PROTOCOL_VERSION >= 4 && relationshipRecordForGate.counterpartyRceVersion >= 4) {
    logger.info(`v4 pair — VRC rides the trust-task issue leg; issuing RCard only | Connection: ${connectionId}`)
    connectionCredentialOffers.set(connectionId, 'offered')
    try {
      await issueRCardCredential(agent, connectionRecord, myRelationshipDid, counterpartyRelationshipDid)
    } catch (rcardError) {
      logger.warn(`RCard issuance failed (non-blocking): ${(rcardError as Error).message}`)
    }
    return { biometricSkipped: false }
  }

  let credential: any
  let biometricSkipped = biometricAlreadySkipped ?? false

  // If preparedCredential is provided (from witnessed exchange), use it directly
  // This skips biometric confirmation since it was already done during witness flow
  if (preparedCredential) {
    logger.info(`Using prepared credential from witnessed exchange (biometrics already done)`)
    credential = preparedCredential
    logger.info(`Credential already has evidence: ${!!credential.evidence}`)
  } else {
    const prepared = await prepareVrcCredentialWithEvidence(
      agent,
      connectionRecord,
      myRelationshipDid,
      counterpartyRelationshipDid
    )
    credential = prepared.credential
    biometricSkipped = biometricSkipped || prepared.biometricSkipped
  }

  logger.info(`Step 4: Offering credential [connection=${connectionRecord.id}]`)

  try {
    // Capability-gated proof options: DI-capable peers (RCE v3) get
    // DataIntegrityProof/eddsa-rdfc-2022, older peers keep Ed25519Signature2018
    // (docs/CRYPTO_SUITE_FOLLOWUP.md, Decision 6).
    const proofOptions = await getVrcJsonLdProofOptions(agent, counterpartyRelationshipDid)
    logger.info(
      `Offering with proofType=${proofOptions.proofType}${proofOptions.cryptosuite ? `/${proofOptions.cryptosuite}` : ''}`
    )
    await agent.modules.didcomm.credentials.offerCredential({
      connectionId: connectionRecord.id,
      protocolVersion: 'v2',
      credentialFormats: {
        jsonld: {
          credential,
          options: proofOptions,
        },
      },
    } as any)

    connectionCredentialOffers.set(connectionId, 'offered')
    logger.info(`✓ Credential offer sent | Connection: ${connectionRecord.id}`)
  } catch (error) {
    connectionCredentialOffers.set(connectionId, 'failed')
    logger.error(`Failed to offer credential | Connection: ${connectionId}: ${(error as Error).message}`, error)
    throw error
  }

  // Issue the RelationshipCard (contact card) alongside the VRC. Best-effort:
  // the RCard is an optional VDS per the DTG spec, so a failure here must not
  // break the relationship exchange.
  try {
    await issueRCardCredential(agent, connectionRecord, myRelationshipDid, counterpartyRelationshipDid)
  } catch (rcardError) {
    logger.warn(`RCard issuance failed (non-blocking): ${(rcardError as Error).message}`)
  }

  if (biometricSkipped) {
    getExchangeHost(agent).notify({ type: 'issued-without-attestation' })
  }

  return { biometricSkipped }
}
