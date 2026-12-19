/**
 * An offer that waits for an answer has no conversation to show it: the Wallet lists it above its credentials, and
 * lists nothing when none waits. In a file of its own, so the shared hooks it sets are not left changed for another
 * suite's tests.
 */
import { AnonCredsCredentialMetadataKey } from '@credo-ts/anoncreds'
import { useCredentialByState, useProofByState } from '@bifold/react-hooks'
import { DidCommCredentialExchangeRecord, DidCommCredentialRole, DidCommCredentialState } from '@credo-ts/didcomm'
import { render } from '@testing-library/react-native'
import React from 'react'

import ListCredentials from '../../src/screens/ListCredentials'
import { BasicAppContext } from '../helpers/app'

// eslint-disable-next-line @typescript-eslint/no-empty-function
jest.mock('react-native-localize', () => {})

const held = new DidCommCredentialExchangeRecord({
  role: DidCommCredentialRole.Holder,
  threadId: '1',
  state: DidCommCredentialState.Done,
  createdAt: new Date('2020-01-01T00:00:00'),
  protocolVersion: 'v1',
})
held.metadata.set(AnonCredsCredentialMetadataKey, {
  schemaId: 'Ui6HA36FvN83cEtmYYHxrn:2:unverified_person:0.1.0',
  credentialDefinitionId: 'xxxxxxxxxxxxxxxxxx:3:CL:11111:default',
})
held.credentials.push({ credentialRecordType: 'anoncreds', credentialRecordId: '' })

const offer = new DidCommCredentialExchangeRecord({
  role: DidCommCredentialRole.Holder,
  threadId: '9',
  state: DidCommCredentialState.OfferReceived,
  createdAt: new Date('2020-01-03T00:00:00'),
  protocolVersion: 'v1',
})

const holding = (credentials: DidCommCredentialExchangeRecord[]) => {
  ;(useCredentialByState as jest.Mock).mockImplementation((state: string) =>
    credentials.filter((credential) => credential.state === state)
  )
  ;(useProofByState as jest.Mock).mockImplementation(() => [])
}

const wallet = () =>
  render(
    <BasicAppContext>
      <ListCredentials />
    </BasicAppContext>
  )

describe('the Wallet and what waits for an answer', () => {
  // The control: only a credential already held.
  test('with nothing waiting, the Wallet lists its credentials and nothing above them', async () => {
    holding([held])
    const tree = wallet()
    expect(await tree.findAllByText('Person', { exact: false })).toHaveLength(1)
    expect(tree.queryByTestId('com.ariesbifold:id/WaitingForYou')).toBeNull()
  })

  test('an offer that waits for an answer is listed above the credentials', async () => {
    holding([held, offer])
    const tree = wallet()
    expect(await tree.findByTestId('com.ariesbifold:id/WaitingOffer')).toBeTruthy()
    expect(await tree.findAllByText('Person', { exact: false })).toHaveLength(1)
  })
})
