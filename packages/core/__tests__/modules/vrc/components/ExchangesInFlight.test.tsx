/**
 * The way back to an exchange that has started and not finished. A connection has no row in Contacts until its
 * relationship exists, so these bars are how a person reaches the exchange again after leaving its screen.
 * Translations render as their keys.
 */
import { useConnectionById } from '@bifold/react-hooks'
import { DidCommConnectionRecord, DidCommDidExchangeRole, DidCommDidExchangeState } from '@credo-ts/didcomm'
import { useNavigation } from '@react-navigation/native'
import { act, fireEvent, render } from '@testing-library/react-native'
import React from 'react'

import ExchangesInFlight from '../../../../src/modules/vrc/components/ExchangesInFlight'
import { exchangesInFlight } from '../../../../src/modules/vrc/hooks/useExchangesInFlight'
import { lateStepStore } from '../../../../src/modules/vrc/lateStep'
import { vrcFlowStore } from '../../../../src/modules/vrc/witnessStatusStore'
import { Screens, Stacks } from '../../../../src/types/navigators'
import { BasicAppContext } from '../../../helpers/app'

const A = 'conn-a'
const B = 'conn-b'

const connection = new DidCommConnectionRecord({
  id: A,
  createdAt: new Date(2024, 1, 1),
  state: DidCommDidExchangeState.Completed,
  role: DidCommDidExchangeRole.Requester,
  theirDid: 'did:example:123',
  theirLabel: 'Sam',
})

const bars = () =>
  render(
    <BasicAppContext>
      <ExchangesInFlight />
    </BasicAppContext>
  )

/** The shared mock the bars navigate with: `useNavigation` is a manual mock here, a plain function and no hook. */
const readNavigation = useNavigation
const navigate = () => readNavigation().getParent()?.navigate as jest.Mock

describe('exchanges in flight, at the top of Contacts', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    for (const id of [A, B]) vrcFlowStore.clearFlow(id)
    lateStepStore.reset()
    // @ts-expect-error useConnectionById is a mock here
    useConnectionById.mockReturnValue(connection)
  })

  afterEach(() => {
    for (const id of [A, B]) vrcFlowStore.clearFlow(id)
    lateStepStore.reset()
  })

  test('with nothing in flight there is nothing there', () => {
    const tree = bars()
    expect(tree.queryByTestId('com.ariesbifold:id/ExchangesInFlight')).toBeNull()
    expect(exchangesInFlight()).toEqual([])
  })

  test('an exchange still running has a bar, which opens the exchange with that person', () => {
    const tree = bars()
    act(() => vrcFlowStore.setStatus(A, 'offer-sent', false))
    expect(tree.getByText('Exchange.Title')).toBeTruthy()

    fireEvent.press(tree.getByTestId('com.ariesbifold:id/ExchangeInFlight'))
    expect(navigate()).toHaveBeenCalledWith(Stacks.ContactStack, {
      screen: Screens.Exchange,
      params: { connectionId: A },
    })
  })

  test('a held step has a bar that offers to finish it', () => {
    const tree = bars()
    act(() => lateStepStore.hold({ connectionId: A, reason: 'connected', waitedMs: 12 * 60_000 }))
    expect(tree.getByText('LateStep.WaitingBar · LateStep.Finish')).toBeTruthy()
    // Put aside, it is still waiting: the bar stays.
    act(() => lateStepStore.dismiss(A))
    expect(tree.getByText('LateStep.WaitingBar · LateStep.Finish')).toBeTruthy()
  })

  test('one bar for a connection that is both held and running, the held one; held ones come first', () => {
    act(() => {
      vrcFlowStore.setStatus(B, 'proposed', false)
      vrcFlowStore.setStatus(A, 'preparing-offer', false)
      lateStepStore.hold({ connectionId: A, reason: 'accepted', waitedMs: 11 * 60_000 })
    })
    expect(exchangesInFlight()).toEqual([
      { connectionId: A, kind: 'held' },
      { connectionId: B, kind: 'working' },
    ])
    expect(bars().getAllByTestId('com.ariesbifold:id/ExchangeInFlight')).toHaveLength(2)
  })

  // An exchange that finished, was stopped, or was released has nothing to go back to.
  test.each<[string, () => void]>([
    [
      'the exchange completed',
      () => (vrcFlowStore.setStatus(A, 'offer-sent'), vrcFlowStore.setStatus(A, 'offer-received')),
    ],
    ['the exchange was stopped', () => vrcFlowStore.clearFlow(A, 'cancelled')],
    ['the offer arrived for the person to accept', () => vrcFlowStore.setStatus(A, 'offer-received')],
  ])('the bar goes when %s', (_, end) => {
    const tree = bars()
    act(() => vrcFlowStore.setStatus(A, 'proposed', false))
    expect(tree.getByTestId('com.ariesbifold:id/ExchangeInFlight')).toBeTruthy()
    act(end)
    expect(tree.queryByTestId('com.ariesbifold:id/ExchangesInFlight')).toBeNull()
  })

  test('the bar goes when a held step is released', () => {
    const tree = bars()
    act(() => lateStepStore.hold({ connectionId: A, reason: 'connected', waitedMs: 12 * 60_000 }))
    expect(tree.getByTestId('com.ariesbifold:id/ExchangeInFlight')).toBeTruthy()
    act(() => {
      lateStepStore.release(A)
    })
    expect(tree.queryByTestId('com.ariesbifold:id/ExchangesInFlight')).toBeNull()
  })
})
