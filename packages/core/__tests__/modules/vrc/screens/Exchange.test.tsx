/**
 * The exchange on its own screen: each state the conversation's overlay had is here without the conversation, and
 * each way out leads somewhere. Translations render as their keys.
 */
import { useConnectionById, useCredentials, useProofs } from '@bifold/react-hooks'
import {
  DidCommConnectionRecord,
  DidCommCredentialState,
  DidCommDidExchangeRole,
  DidCommDidExchangeState,
  DidCommProofState,
} from '@credo-ts/didcomm'
import { useNavigation } from '@react-navigation/native'
import { act, fireEvent, render } from '@testing-library/react-native'
import React from 'react'

import * as network from '../../../../src/contexts/network'
import { FLOW_TIMEOUT_MS_NON_WITNESSED } from '../../../../src/modules/vrc/hooks/useVrcFlow'
import { setConfirmItsYouEnabled } from '../../../../src/modules/trust-tasks/module/confirmItsYouFlag'
import { continuityPromptStore } from '../../../../src/modules/vrc/contacts/continuity'
import { lateStepStore } from '../../../../src/modules/vrc/lateStep'
import Exchange from '../../../../src/modules/vrc/screens/Exchange'
import { vrcFlowStore } from '../../../../src/modules/vrc/witnessStatusStore'
import { Screens, Stacks, TabStacks } from '../../../../src/types/navigators'
import navigationContext from '../../../contexts/navigation'
import { BasicAppContext } from '../../../helpers/app'

const CONN = 'conn-exchange'
const props = { params: { connectionId: CONN } }

const connection = new DidCommConnectionRecord({
  id: CONN,
  createdAt: new Date(2024, 1, 1),
  state: DidCommDidExchangeState.Completed,
  role: DidCommDidExchangeRole.Requester,
  theirDid: 'did:example:123',
  theirLabel: 'Sam',
})

const screen = () =>
  render(
    <BasicAppContext>
      <Exchange navigation={navigationContext as any} route={props as any} />
    </BasicAppContext>
  )

/** The shared mock the screen navigates with: `useNavigation` is a manual mock here, a plain function and no hook. */
const readNavigation = useNavigation
const navigate = () => readNavigation().navigate as jest.Mock

const toContacts = [TabStacks.ContactStack, { screen: Screens.Contacts }]

/** What this phone holds from its contacts: credential exchanges and proof exchanges, as the hooks give them. */
const holding = (credentials: object[], proofs: object[] = []) => {
  ;(useCredentials as jest.Mock).mockReturnValue({ records: credentials })
  ;(useProofs as jest.Mock).mockReturnValue({ records: proofs })
}
/** An offer received from a connection, carrying the tags vrc-manager put on it (none: one the person answers). */
const offerFrom = (connectionId: string, tags: Record<string, unknown> = {}) => ({
  id: 'cred-1',
  connectionId,
  state: DidCommCredentialState.OfferReceived,
  metadata: { get: (key: string) => tags[key] },
})

describe('The exchange screen', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    // "Asks you to confirm" has its own suites (ContactAsks.details, confirmRequestCard); off here, so the screen does not
    // read its records in every test.
    setConfirmItsYouEnabled(false)
    vrcFlowStore.clearFlow(CONN)
    lateStepStore.reset()
    holding([])
    // @ts-expect-error useConnectionById is a mock here
    useConnectionById.mockReturnValue(connection)
    jest.spyOn(network, 'useNetwork').mockImplementation(() => ({
      silentAssertConnectedNetwork: () => true,
      assertNetworkConnected: () => true,
      assertInternetReachable: jest.fn(),
      assertMediatorReachable: jest.fn(),
      displayNetInfoModal: jest.fn(),
      hideNetInfoModal: jest.fn(),
    }))
  })

  afterEach(() => {
    holding([])
    vrcFlowStore.clearFlow(CONN)
    lateStepStore.reset()
    jest.useRealTimers()
  })

  test('with no exchange running it says so calmly, and leads to Contacts', () => {
    const tree = screen()
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-connected')).toBeTruthy()
    expect(tree.getByText('Exchange.Connected')).toBeTruthy()
    // Nothing of a conversation: no field to type in.
    expect(tree.queryByPlaceholderText('Chat.MessagePlaceholder')).toBeNull()
    fireEvent.press(tree.getByText('Chat.ViewContacts'))
    expect(navigate()).toHaveBeenCalledWith(...toContacts)
  })

  test('an exchange already under way is there in the first frame', () => {
    vrcFlowStore.setStatus(CONN, 'preparing-offer', false)
    const tree = screen()
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-working')).toBeTruthy()
    expect(tree.getByText('Exchange.Title')).toBeTruthy()
    expect(tree.getByText('Chat.Flow.PreparingOffer')).toBeTruthy()
  })

  test('while this phone works it shows the step, and asks both to stay only when it waits on the other phone', () => {
    const tree = screen()
    act(() => vrcFlowStore.setStatus(CONN, 'preparing-offer', false))
    expect(tree.getByText('Chat.Flow.PreparingOffer')).toBeTruthy()
    expect(tree.queryByText('LateStep.KeepOpen')).toBeNull()

    act(() => vrcFlowStore.setStatus(CONN, 'proposed', false))
    expect(tree.getByText('Chat.Flow.Proposed')).toBeTruthy()
    expect(tree.getByText('LateStep.KeepOpen')).toBeTruthy()
  })

  test('a long wait on the other phone is a wait, not a failure; waiting in the background keeps the exchange', () => {
    const tree = screen()
    act(() => vrcFlowStore.setStatus(CONN, 'proposed', false))
    act(() => {
      jest.advanceTimersByTime(FLOW_TIMEOUT_MS_NON_WITNESSED)
    })
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-waiting')).toBeTruthy()
    expect(tree.getByText('Relationship.WaitingForAnswer')).toBeTruthy()
    expect(tree.getByText('LateStep.StopExchange')).toBeTruthy()
    expect(tree.queryByText('Chat.Flow.DidNotComplete')).toBeNull()

    fireEvent.press(tree.getByText('LateStep.WaitInBackground'))
    expect(vrcFlowStore.getStatus(CONN)).toBe('proposed')
    expect(navigate()).toHaveBeenCalledWith(...toContacts)
  })

  test('a completed exchange is confirmed, and both ways on clear it', () => {
    const tree = screen()
    act(() => vrcFlowStore.setStatus(CONN, 'proposed', false))
    act(() => {
      vrcFlowStore.markRcardReceiveComplete(CONN)
      vrcFlowStore.setStatus(CONN, 'offer-received', false)
    })
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-confirmed')).toBeTruthy()
    expect(tree.getByText('Chat.RelationshipConfirmedWith')).toBeTruthy()
    expect(tree.getByText('Exchange.See')).toBeTruthy()

    fireEvent.press(tree.getByText('Chat.ViewContacts'))
    expect(navigate()).toHaveBeenCalledWith(...toContacts)
    expect(vrcFlowStore.getStatus(CONN)).toBe('idle')
    expect(tree.queryByText('Chat.RelationshipConfirmedWith')).toBeNull()
  })

  test('an exchange that failed says so, and Dismiss leads to Contacts', () => {
    const tree = screen()
    act(() => vrcFlowStore.setStatus(CONN, 'preparing-offer', false))
    act(() => vrcFlowStore.clearFlow(CONN, 'error'))
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-didNotFinish')).toBeTruthy()
    expect(tree.getByText('Chat.Flow.DidNotComplete')).toBeTruthy()

    fireEvent.press(tree.getByText('Global.Dismiss'))
    expect(navigate()).toHaveBeenCalledWith(...toContacts)
    expect(tree.queryByText('Chat.Flow.DidNotComplete')).toBeNull()
  })

  // The control for the test above: a decline is not a failure and not a confirmation.
  test('an exchange that was declined says neither failed nor confirmed', () => {
    const tree = screen()
    act(() => vrcFlowStore.setStatus(CONN, 'preparing-offer', false))
    act(() => vrcFlowStore.clearFlow(CONN, 'declined'))
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-connected')).toBeTruthy()
    expect(tree.queryByText('Chat.Flow.DidNotComplete')).toBeNull()
    expect(tree.queryByText('Chat.RelationshipConfirmedWith')).toBeNull()
  })

  test('a step that arrived late is asked here; put aside, the screen offers to finish it', () => {
    const tree = screen()
    act(() => vrcFlowStore.setStatus(CONN, 'preparing-offer', false))
    act(() => lateStepStore.hold({ connectionId: CONN, reason: 'connected', waitedMs: 12 * 60_000 }))
    // The held step takes the place of the progress.
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-held')).toBeTruthy()
    expect(tree.getByText('LateStep.CheckReady')).toBeTruthy()
    expect(tree.queryByText('Chat.Flow.PreparingOffer')).toBeNull()

    fireEvent.press(tree.getByText('LateStep.NotNow'))
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-heldLater')).toBeTruthy()
    expect(tree.getByText('LateStep.WaitingBar')).toBeTruthy()
    expect(lateStepStore.isHeld(CONN)).toBe(true)

    fireEvent.press(tree.getByText('LateStep.Finish'))
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-held')).toBeTruthy()
  })

  // A contact on a build that exchanges by offers sends the relationship card as an offer to accept. The conversation
  // showed it; opened fresh on such a connection, this screen must not say "connected" and leave no way to it.
  test('an offer from this contact that waits for an answer is shown, with the way to it', () => {
    holding([offerFrom(CONN)])
    const tree = screen()
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-needsYou')).toBeTruthy()
    expect(tree.getByText('Exchange.WaitingForYou')).toBeTruthy()
    expect(tree.queryByText('Exchange.Connected')).toBeNull()

    fireEvent.press(tree.getByText('Chat.ViewOffer'))
    expect(navigate()).toHaveBeenCalledWith(Stacks.ConnectionStack, {
      screen: Screens.Connection,
      params: { credentialId: 'cred-1' },
    })
  })

  // Another contact's offer and an offer already answered are not this screen's to show. Nor is an offer the app
  // deals with by itself: a contact card it accepts, and any fresh offer while it is still being told apart. The
  // conversation and the notifications leave those two out as well. The test above is the control for all four.
  test.each([
    ['from another contact', { ...offerFrom('conn-other') }],
    ['already accepted', { ...offerFrom(CONN), state: DidCommCredentialState.Done }],
    ['that is a contact card the app accepts', offerFrom(CONN, { rcardExchange: { autoAccepted: true } })],
    ['that is still being classified', offerFrom(CONN, { offerClassifying: { since: 1 } })],
  ])('an offer %s is not shown', (_, record) => {
    holding([record])
    const tree = screen()
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-connected')).toBeTruthy()
    expect(tree.queryByText('Chat.ViewOffer')).toBeNull()
  })

  test('an exchange is not called confirmed while its offer still waits for an answer', () => {
    holding([offerFrom(CONN)])
    const tree = screen()
    act(() => vrcFlowStore.setStatus(CONN, 'proposed', false))
    // While this phone or the other one works, the progress is what shows.
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-working')).toBeTruthy()
    act(() => {
      vrcFlowStore.markRcardReceiveComplete(CONN)
      vrcFlowStore.setStatus(CONN, 'offer-received', false)
    })
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-needsYou')).toBeTruthy()
    expect(tree.queryByText('Chat.RelationshipConfirmedWith')).toBeNull()
    expect(tree.getByText('Chat.ViewOffer')).toBeTruthy()
  })

  test('a proof request from this contact that waits for an answer is shown, with the way to it', () => {
    holding([], [{ id: 'proof-1', connectionId: CONN, state: DidCommProofState.RequestReceived }])
    const tree = screen()
    expect(tree.getByTestId('com.ariesbifold:id/Exchange-needsYou')).toBeTruthy()

    fireEvent.press(tree.getByText('Chat.ViewRequest'))
    expect(navigate()).toHaveBeenCalledWith(Stacks.ConnectionStack, {
      screen: Screens.Connection,
      params: { proofId: 'proof-1' },
    })
  })
  // The contact's page is where these are answered; a connection with no page yet opens here, so they are here too.
  test('"Is this you?" from this connection is on the screen (control: one from another connection is not)', () => {
    continuityPromptStore.clear()
    continuityPromptStore.set({
      connectionId: 'conn-other',
      asker: 'Robin',
      earlier: 'Robin (work)',
      request: {},
      challenge: 'c',
      receivedAt: new Date().toISOString(),
    })
    const tree = screen()
    expect(tree.queryByTestId('com.ariesbifold:id/ContinuityRequestCard')).toBeNull()

    act(() =>
      continuityPromptStore.set({
        connectionId: CONN,
        asker: 'Sam',
        earlier: 'Sam (work)',
        request: {},
        challenge: 'c',
        receivedAt: new Date().toISOString(),
      })
    )
    expect(tree.getByTestId('com.ariesbifold:id/ContinuityRequestCard')).toBeTruthy()
    continuityPromptStore.clear()
  })
})
