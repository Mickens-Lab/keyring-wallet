import { JsonTransformer } from '@credo-ts/core'

import { Alice } from '../../src/Alice'
import { Bob } from '../../src/Bob'
import { Witness } from '../../src/Witness'
import {
  buildMediatedAlice,
  buildMediatedBob,
  buildWitness,
  cleanupAgents,
  isMediatorConfigured,
  waitForCondition,
} from '../helpers/testUtils'

/**
 * The witnessed VRC exchange (WITNESSED_FLOW.md) with Alice and Bob behind a
 * DIDComm mediator, as the wallet is: neither has an inbound transport, so
 * every message either receives (the connection responses, the R-DID
 * exchange, the witness's credential offers and credentials) reaches it only
 * by message pickup from the mediator. The witness stays reachable directly
 * over HTTP on localhost, as a witness server is.
 *
 * witnessedFlow.test.ts covers the same flow with every agent on direct HTTP,
 * and its negative cases. This suite proves the flow end to end through the
 * mediator: both sides end holding a witness credential issued by the witness.
 *
 * Needs MEDIATOR_INVITATION_URL; skips without it (fails instead when
 * MEDIATOR_REQUIRED=true, as in CI).
 */

const describeIfMediator = isMediatorConfigured() ? describe : describe.skip

/** The connection on `agent` that is not `exclude`, once it is completed. */
async function otherCompletedConnectionId(agent: Alice | Bob, exclude: string): Promise<string> {
  let id: string | undefined
  await waitForCondition(async () => {
    const all = await agent.agent.modules.didcomm.connections.getAll()
    id = all.find((c) => c.id !== exclude && c.state === 'completed')?.id
    return id !== undefined
  }, 30000)
  return id!
}

/** The witness credentials `participant` holds, as JSON. */
async function heldWitnessCredentials(participant: Alice | Bob): Promise<any[]> {
  const records = await participant.agent.w3cCredentials.getAll()
  return records
    .map((r) => (r as any).firstCredential)
    .filter(Boolean)
    .map((c) => JsonTransformer.toJSON(c) as any)
    .filter((json) => json.type?.includes('WitnessCredential'))
}

describeIfMediator('Witnessed Flow through a mediator', () => {
  let alice: Alice
  let bob: Bob
  let witness: Witness

  beforeEach(async () => {
    alice = await buildMediatedAlice(0, 'witnessed-mediated')
    bob = await buildMediatedBob(0, 'witnessed-mediated')
    witness = await buildWitness(0, 'witnessed-mediated')
  }, 90000)

  afterEach(async () => {
    await cleanupAgents(alice, bob, witness)
  }, 20000)

  it('completes a witnessed VRC exchange with both participants mediated', async () => {
    // Both participants hold a granted mediation, and receive on no transport of their own.
    for (const participant of [alice, bob]) {
      const mediation = await participant.agent.modules.didcomm.mediationRecipient.findDefaultMediator()
      expect(mediation?.state).toBe('granted')
      expect(participant.agent.modules.didcomm.inboundTransports).toHaveLength(0)
    }

    // Alice and Bob connect, and exchange R-DIDs, through the mediator.
    const aliceBobConnectionId = await alice.acceptConnection(await bob.createConnectionInvitation())
    let bobAliceConnectionId: string | undefined
    await waitForCondition(async () => {
      const [record] = await bob.agent.modules.didcomm.connections.findAllByOutOfBandId(bob.outOfBandId!)
      if (record?.state === 'completed') bobAliceConnectionId = record.id
      return bobAliceConnectionId !== undefined
    }, 30000)

    // Bob's R-DID is created when his side completes; Alice's in acceptConnection, which also sends it.
    await waitForCondition(() => !!alice.getIssuerDid() && !!bob.getIssuerDid(), 30000)
    await bob.agent.modules.didcomm.basicMessages.sendMessage(
      bobAliceConnectionId!,
      JSON.stringify({ rDid: bob.getIssuerDid() })
    )
    await waitForCondition(
      () => alice.hasCounterpartyRDid() && bob.getCounterpartyRDid(bobAliceConnectionId!) !== undefined,
      30000
    )

    // Each connects to the witness.
    await alice.acceptConnection(await witness.createConnectionInvitation())
    const aliceToWitness = await otherCompletedConnectionId(alice, aliceBobConnectionId)
    const witnessToAlice = (await witness.agent.modules.didcomm.connections.getAll())[0].id

    const { connectionRecord } = await bob.agent.modules.didcomm.oob.receiveInvitationFromUrl(
      await witness.createConnectionInvitation(),
      { label: 'bob' }
    )
    await bob.agent.modules.didcomm.connections.returnWhenIsConnected(connectionRecord!.id, { timeoutMs: 30000 })
    const bobToWitness = connectionRecord!.id
    const witnessToBob = (await witness.agent.modules.didcomm.connections.getAll()).find(
      (c) => c.id !== witnessToAlice
    )!.id

    // The session, and both presentations bound to its challenge.
    const { sessionId, challenge, domain } = await witness.createWitnessedSession(witnessToAlice, witnessToBob)
    const aliceRDid = bob.getCounterpartyRDid(bobAliceConnectionId!)!
    const bobRDid = alice.getAnyCounterpartyRDid()!
    await bob.createAndSubmitPresentation(bobToWitness, aliceRDid, 'alice', challenge, domain)
    await alice.createAndSubmitPresentation(aliceToWitness, bobRDid, 'bob', challenge, domain)

    // The witness issues once it holds both (and then forgets the session); issue here if it has not.
    await waitForCondition(
      () => witness.getSessionPresentationCount(sessionId) >= 2 || witness.getSessionData(sessionId) === undefined,
      30000
    )
    if (witness.getSessionData(sessionId)) await witness.issueWitnessCredentials(sessionId)

    // The offers reach each participant through the mediator; each accepts, and stores the credential.
    await waitForCondition(async () => {
      const a = await alice.agent.modules.didcomm.credentials.getAll()
      const b = await bob.agent.modules.didcomm.credentials.getAll()
      return a.some((r) => r.state === 'offer-received') && b.some((r) => r.state === 'offer-received')
    }, 45000)
    await alice.acceptPendingCredentialOffers()
    await bob.acceptPendingCredentialOffers()
    await waitForCondition(
      async () => (await heldWitnessCredentials(alice)).length > 0 && (await heldWitnessCredentials(bob)).length > 0,
      45000
    )

    const witnessDid = witness.getIssuerDid()
    expect(witnessDid).toBeDefined()
    for (const participant of [alice, bob]) {
      const [vwc] = await heldWitnessCredentials(participant)
      expect(vwc.issuer).toBe(witnessDid)
    }
  }, 240000)
})
