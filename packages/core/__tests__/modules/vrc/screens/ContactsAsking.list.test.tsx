/**
 * Contacts carries the way in to a contact's request that waits for an answer, above the contacts it already lists,
 * and nothing extra when there is none (ContactGroupingParity.list.test.tsx holds the list to its old look).
 */
import { act, render, waitFor } from '@testing-library/react-native'
import React from 'react'

// The list first, as ContactGroupingParity.list.test.tsx has it: loaded after the mocked provider, the list is handed
// another copy of the mock than this file sets.
import ListContacts from '../../../../src/modules/vrc/screens/ListContacts'
import { useOpenIDCredentials } from '../../../../src/modules/openid/context/OpenIDCredentialRecordProvider'
import { continuityPromptStore } from '../../../../src/modules/vrc/contacts/continuity'
import { BasicAppContext } from '../../../helpers/app'
import { SEVERAL_RELATIONSHIPS } from '../fixtures/severalRelationships'

// eslint-disable-next-line @typescript-eslint/no-empty-function
jest.mock('react-native-localize', () => {})
jest.useFakeTimers({ legacyFakeTimers: true })
jest.mock('../../../../src/modules/openid/context/OpenIDCredentialRecordProvider', () => ({
  ...jest.requireActual('../../../../src/modules/openid/context/OpenIDCredentialRecordProvider'),
  useOpenIDCredentials: jest.fn(),
}))

const mockUseOpenIDCredentials = useOpenIDCredentials as jest.MockedFunction<typeof useOpenIDCredentials>

test("Contacts shows a contact's waiting request above its contacts, and nothing there without one", async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => null)
  continuityPromptStore.clear()
  mockUseOpenIDCredentials.mockReturnValue({ openIdState: { w3cCredentialRecords: SEVERAL_RELATIONSHIPS } } as any)
  const tree = render(
    <BasicAppContext>
      <ListContacts />
    </BasicAppContext>
  )
  await waitFor(() => expect(tree.getByText('Bob Jones')).toBeTruthy())
  // The control: no request, no bars.
  expect(tree.queryByTestId('com.ariesbifold:id/ContactsAsking')).toBeNull()

  act(() =>
    continuityPromptStore.set({
      connectionId: 'conn-bob',
      asker: 'Bob Jones',
      earlier: 'Bob',
      request: {},
      challenge: 'c',
      receivedAt: new Date().toISOString(),
    })
  )
  expect(tree.getByTestId('com.ariesbifold:id/ContactAsking')).toBeTruthy()
  // The contacts are still there under it.
  expect(tree.getByText('Bob Jones')).toBeTruthy()

  act(() => continuityPromptStore.clear())
})
