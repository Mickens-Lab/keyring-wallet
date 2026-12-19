import { useCredentialById } from '@bifold/react-hooks'
import { DidCommCredentialExchangeRecord as CredentialRecord, DidCommCredentialState } from '@credo-ts/didcomm'
import { useNavigation } from '@react-navigation/native'
import { act, fireEvent, render } from '@testing-library/react-native'
import fs from 'fs'
import path from 'path'
import React from 'react'

import CredentialOfferAccept from '../../src/screens/CredentialOfferAccept'
import { Screens, TabStacks } from '../../src/types/navigators'
import { testIdWithKey } from '../../src/utils/testable'
// import timeTravel from '../helpers/timetravel'
import { BasicAppContext } from '../helpers/app'

const credentialId = '123'
const credentialPath = path.join(__dirname, '../fixtures/degree-credential.json')
const credential = JSON.parse(fs.readFileSync(credentialPath, 'utf8'))
const credentialRecord = new CredentialRecord(credential)
// TODO:(jl) Make a fn to revive JSON dates properly and pass to `parse`
credentialRecord.createdAt = new Date(credentialRecord.createdAt)

// @ts-expect-error useCredentialById will be replaced with a mock which does have this method
useCredentialById.mockReturnValue(credentialRecord)

describe('CredentialOfferAccept Screen', () => {
  afterEach(() => {
    jest.clearAllTimers()
    jest.useRealTimers()
  })

  test('renders correctly', () => {
    const tree = render(
      <BasicAppContext>
        <CredentialOfferAccept visible={true} credentialId={credentialId} />
      </BasicAppContext>
    )

    const doneButton = tree.queryByTestId('Done')

    expect(tree).toMatchSnapshot()
    expect(doneButton).toBeNull()
    expect(useCredentialById).toBeCalledWith(credentialId)
  })

  test('transitions to taking too delay message', async () => {
    jest.useFakeTimers()
    const tree = render(
      <BasicAppContext>
        <CredentialOfferAccept visible={true} credentialId={credentialId} />
      </BasicAppContext>
    )

    await act(async () => {
      await jest.advanceTimersByTimeAsync(11000)
    })

    const backToHomeButton = tree.getByTestId(testIdWithKey('BackToHome'))
    const doneButton = tree.queryByTestId(testIdWithKey('Done'))

    expect(backToHomeButton).not.toBeNull()
    expect(doneButton).toBeNull()

    // It leads somewhere: the Wallet, a tab the app has. It named a Home tab no navigator registers, and did nothing.
    const readNavigation = useNavigation
    const navigate = readNavigation().getParent()?.navigate as jest.Mock
    navigate.mockClear()
    fireEvent.press(backToHomeButton)
    expect(navigate).toHaveBeenCalledWith(TabStacks.CredentialStack, { screen: Screens.Credentials })
  })

  test('transitions to offer accepted', () => {
    credentialRecord.state = DidCommCredentialState.CredentialReceived

    const tree = render(
      <BasicAppContext>
        <CredentialOfferAccept visible={true} credentialId={credentialId} />
      </BasicAppContext>
    )

    const doneButton = tree.getByTestId(testIdWithKey('Done'))
    const backToHomeButton = tree.queryByTestId(testIdWithKey('BackToHome'))

    expect(tree).toMatchSnapshot()
    expect(doneButton).not.toBeNull()
    expect(backToHomeButton).toBeNull()
  })
})
