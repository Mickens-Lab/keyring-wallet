/**
 * A community badge is never offered to or sent in a proof: what a DIDComm proof request is offered
 * (`retrieveCredentialsForProof`, which the ProofRequest screen draws and sends from) has no badge in it, and a
 * request only a badge would answer is read exactly as one the Wallet has nothing for.
 */
import { getCredentialsForAnonCredsProofRequest } from '@credo-ts/anoncreds'
import { ClaimFormat, DifPexCredentialsForRequest, W3cCredentialRecord } from '@credo-ts/core'
import { useAgent } from '@bifold/react-hooks'
import {
  DidCommCredentialExchangeRecord,
  DidCommCredentialRole,
  DidCommCredentialState,
  DidCommProofExchangeRecord,
  DidCommProofRole,
  DidCommProofState,
} from '@credo-ts/didcomm'
import { DeviceEventEmitter } from 'react-native'

import { EventTypes } from '../../src/constants'
import { badgeCredential } from '../../src/modules/trust-tasks/__tests__/fixtures/badgeCredential'
import { retrieveCredentialsForProof } from '../../src/utils/helpers'
import {
  anonCredsCredentialsForProofRequest,
  difPexCredentialsForRequest,
  testPresentationDefinition1,
  testW3cCredentialRecord,
} from '../screens/fixtures/w3c-proof-request'

jest.mock('@credo-ts/anoncreds', () => {
  return {
    ...jest.requireActual('@credo-ts/anoncreds'),
    getCredentialsForAnonCredsProofRequest: jest.fn(),
  }
})

const badge = new W3cCredentialRecord({
  id: 'badge-record',
  credentialInstances: [{ credential: badgeCredential() as never }],
})
const ldp = (credentialRecord: W3cCredentialRecord) => ({ claimFormat: ClaimFormat.LdpVc as const, credentialRecord })

/** The library's answer, with the `time` descriptor answered by `records`. */
const offered = (...records: W3cCredentialRecord[]): DifPexCredentialsForRequest => ({
  ...difPexCredentialsForRequest,
  areRequirementsSatisfied: records.length > 0,
  requirements: difPexCredentialsForRequest.requirements.map((requirement) =>
    requirement.submissionEntry[0].inputDescriptorId !== 'time'
      ? requirement
      : {
          ...requirement,
          isRequirementSatisfied: records.length > 0,
          submissionEntry: [{ ...requirement.submissionEntry[0], verifiableCredentials: records.map(ldp) }],
        }
  ),
})

const proof = new DidCommProofExchangeRecord({
  connectionId: '',
  state: DidCommProofState.RequestReceived,
  role: DidCommProofRole.Prover,
  threadId: '4f5659a4-1aea-4f42-8c22-9a9985b35e38',
  protocolVersion: 'v2',
})
const credExRecord = new DidCommCredentialExchangeRecord({
  createdAt: new Date('2024-02-11 20:00:18.180718'),
  id: '8eba4449-8a85-4954-b11c-e0590f39cbdb',
  role: DidCommCredentialRole.Holder,
  threadId: '1',
  state: DidCommCredentialState.Done,
  protocolVersion: 'v2',
})
const t = ((key: string) => key) as never

describe('what a DIDComm proof request is offered', () => {
  const emit = jest.spyOn(DeviceEventEmitter, 'emit')
  const errors = () => emit.mock.calls.filter(([name]) => name === EventTypes.ERROR_ADDED)

  /** What the screen is given when the library answers the request with `answer`. */
  async function retrieved({ agent }: ReturnType<typeof useAgent>, answer: DifPexCredentialsForRequest) {
    agent?.modules.didcomm.proofs.getFormatData.mockResolvedValue({
      request: { presentationExchange: { presentation_definition: testPresentationDefinition1 } },
    })
    agent?.modules.didcomm.proofs.getCredentialsForRequest.mockResolvedValue({
      proofFormats: { presentationExchange: answer },
    })
    // The same every time, a fresh copy: the mapper prunes what it is given in place.
    ;(getCredentialsForAnonCredsProofRequest as jest.Mock).mockImplementation(async () => ({
      attributes: { ...anonCredsCredentialsForProofRequest.attributes },
      predicates: { ...anonCredsCredentialsForProofRequest.predicates },
    }))
    return retrieveCredentialsForProof(agent as never, proof, [credExRecord], t)
  }
  const recordsOffered = (value: Awaited<ReturnType<typeof retrieved>>) =>
    Object.fromEntries(
      Object.entries(value?.descriptorMetadata ?? {}).map(([id, list]) => [id, list.map((m) => m.record.id)])
    )

  beforeEach(() => {
    jest.clearAllMocks()
  })

  test('a badge that answers beside another credential is not offered, and the request reads as it does without it', async () => {
    const withoutTheBadge = await retrieved(useAgent(), offered(testW3cCredentialRecord))
    // Control: this request is one the Wallet can answer.
    expect(recordsOffered(withoutTheBadge).time).toEqual([testW3cCredentialRecord.id])
    expect(withoutTheBadge?.retrievedCredentials?.attributes.time).toHaveLength(1)

    const withTheBadge = await retrieved(useAgent(), offered(badge, testW3cCredentialRecord))
    expect(recordsOffered(withTheBadge).time).toEqual([testW3cCredentialRecord.id])
    expect(withTheBadge).toEqual(withoutTheBadge)
    expect(errors()).toEqual([])
  })

  test('a request only a badge would answer reads exactly as one the Wallet has no matching credential for', async () => {
    const noMatchingCredential = await retrieved(useAgent(), offered())
    // Control: with nothing for `time`, the request is read, and that claim has no credential.
    expect(noMatchingCredential).toBeDefined()
    expect(recordsOffered(noMatchingCredential).time).toEqual([])
    expect(noMatchingCredential?.retrievedCredentials?.attributes.time).toEqual([])
    expect(noMatchingCredential?.retrievedCredentials?.attributes.email).toHaveLength(1)

    const onlyABadge = await retrieved(useAgent(), offered(badge))
    expect(onlyABadge).toEqual(noMatchingCredential)
    expect(recordsOffered(onlyABadge).time).toEqual([])
    expect(errors()).toEqual([])
  })
})
