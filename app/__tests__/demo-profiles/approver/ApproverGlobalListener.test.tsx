import { PendingTrustTaskPrompt, trustTaskPromptStore } from '@bifold/core'
import { useAgent } from '@bifold/react-hooks'
import { render, waitFor } from '@testing-library/react-native'
import React from 'react'
import Toast from 'react-native-toast-message'

import ApproverGlobalListener from '@/demo-profiles/approver/ApproverGlobalListener'
import { TYPE_URI } from '@/demo-profiles/approver/ceremony'

jest.mock('@bifold/react-hooks')
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn(), hide: jest.fn() },
}))

const mockNavigate = jest.fn()
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ navigate: mockNavigate }),
}))

// What openContact opens (the contact's page, or the exchange while there is none) is core's own test
// (modules/vrc/utils/__tests__/openContact.test.ts). Here: that a tap asks it, for the sender, with the app's navigation.
const mockOpenContact = jest.fn()
jest.mock('@bifold/core', () => ({
  ...jest.requireActual('@bifold/core'),
  openContact: (...args: unknown[]) => mockOpenContact(...args),
}))

const mockUseAgent = useAgent as jest.MockedFunction<typeof useAgent>
const mockToastShow = Toast.show as jest.MockedFunction<typeof Toast.show>

const CONNECTION_ID = 'connection-1'
const AGENT = { w3cCredentials: { getAll: jest.fn().mockResolvedValue([]) } } as any

const PROMPT: PendingTrustTaskPrompt = {
  connectionId: CONNECTION_ID,
  typeUri: TYPE_URI,
  document: { id: 'doc-1', type: TYPE_URI, payload: { resource: 'the shared photo album' } },
  counterpartyLabel: 'Alice Smith',
  summary: 'wants access to the shared photo album',
}

/** Grabs the onPress handler from the last Toast.show(...) call and fires it, same as a real tap would. */
async function tapToast() {
  const onPress = mockToastShow.mock.calls[mockToastShow.mock.calls.length - 1][0].onPress
  onPress?.()
  await waitFor(() => expect(mockOpenContact).toHaveBeenCalled())
}

describe('ApproverGlobalListener', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    trustTaskPromptStore.clear()
    mockUseAgent.mockReturnValue({ agent: AGENT } as any)
  })

  it('toasts on an incoming approver request, naming the counterparty and what it is about', () => {
    render(<ApproverGlobalListener />)

    trustTaskPromptStore.emit('prompt', PROMPT)

    expect(mockToastShow).toHaveBeenCalledWith(expect.objectContaining({ text1: 'Alice Smith', text2: PROMPT.summary }))
  })

  it('ignores a prompt for a different task type', () => {
    render(<ApproverGlobalListener />)

    trustTaskPromptStore.emit('prompt', { ...PROMPT, typeUri: 'https://example.org/spec/some-other-type/0.1' })

    expect(mockToastShow).not.toHaveBeenCalled()
  })

  it('a tap opens the sender through openContact, which navigates with the app’s navigation', async () => {
    render(<ApproverGlobalListener />)
    trustTaskPromptStore.emit('prompt', PROMPT)

    await tapToast()

    expect(mockOpenContact).toHaveBeenCalledTimes(1)
    const [agent, connectionId, navigate] = mockOpenContact.mock.calls[0]
    expect(agent).toBe(AGENT)
    expect(connectionId).toBe(CONNECTION_ID)
    // Control: nothing has navigated until openContact does.
    expect(mockNavigate).not.toHaveBeenCalled()
    navigate('Contacts Stack', { screen: 'Exchange', params: { connectionId: CONNECTION_ID } })
    expect(mockNavigate).toHaveBeenCalledWith('Contacts Stack', {
      screen: 'Exchange',
      params: { connectionId: CONNECTION_ID },
    })
  })
})
