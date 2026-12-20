/**
 * What waits for an answer, above the Wallet's credentials: credential offers and proof requests, each opening the
 * screen that answers it. Translations render as their keys.
 */
import { useCredentialByState, useProofByState } from '@bifold/react-hooks'
import { DidCommCredentialState, DidCommProofState } from '@credo-ts/didcomm'
import { useNavigation } from '@react-navigation/native'
import { fireEvent, render } from '@testing-library/react-native'
import React from 'react'

import WaitingForYouList from '../../src/components/misc/WaitingForYouList'
import {
  addExcludedNotificationConnectionId,
  clearExcludedNotificationConnectionIds,
} from '../../src/hooks/notifications'
import { waitingForYou, walletTabBadge } from '../../src/hooks/useWaitingForYou'
import { Screens, Stacks } from '../../src/types/navigators'
import { BasicAppContext } from '../helpers/app'

const record = (id: string, connectionId: string, at: number, tags: Record<string, unknown> = {}) =>
  ({ id, connectionId, createdAt: new Date(at), metadata: { get: (key: string) => tags[key] } }) as any

/** What the agent holds: offers received and proof requests received, as the two hooks give them by state. */
const holding = (offers: object[], requests: object[]) => {
  ;(useCredentialByState as jest.Mock).mockImplementation((state: string) =>
    state === DidCommCredentialState.OfferReceived ? offers : []
  )
  ;(useProofByState as jest.Mock).mockImplementation((state: string | string[]) =>
    state === DidCommProofState.RequestReceived ? requests : []
  )
}

const list = () =>
  render(
    <BasicAppContext>
      <WaitingForYouList />
    </BasicAppContext>
  )

const readNavigation = useNavigation
const navigate = () => readNavigation().getParent()?.navigate as jest.Mock

describe('Waiting for you, above the Wallet', () => {
  const credentialByState = (useCredentialByState as jest.Mock).getMockImplementation()
  const proofByState = (useProofByState as jest.Mock).getMockImplementation()

  beforeEach(() => {
    jest.clearAllMocks()
    clearExcludedNotificationConnectionIds()
  })

  // The shared mock goes back to what the other suites expect of it.
  afterAll(() => {
    ;(useCredentialByState as jest.Mock).mockImplementation(credentialByState as never)
    ;(useProofByState as jest.Mock).mockImplementation(proofByState as never)
    clearExcludedNotificationConnectionIds()
  })

  test('with nothing waiting there is nothing there', () => {
    holding([], [])
    expect(list().queryByTestId('com.ariesbifold:id/WaitingForYou')).toBeNull()
  })

  test('an offer and a proof request each have a row that opens the screen that answers it', () => {
    holding([record('cred-1', 'conn-a', 2000)], [record('proof-1', 'conn-b', 1000)])
    const tree = list()
    expect(tree.getByText('Credentials.WaitingForYou')).toBeTruthy()

    fireEvent.press(tree.getByTestId('com.ariesbifold:id/WaitingOffer'))
    expect(navigate()).toHaveBeenLastCalledWith(Stacks.ConnectionStack, {
      screen: Screens.Connection,
      params: { credentialId: 'cred-1' },
    })
    fireEvent.press(tree.getByTestId('com.ariesbifold:id/WaitingRequest'))
    expect(navigate()).toHaveBeenLastCalledWith(Stacks.ConnectionStack, {
      screen: Screens.Connection,
      params: { proofId: 'proof-1' },
    })
  })

  test('newest first, offers and requests together', () => {
    const waiting = waitingForYou(
      [record('cred-old', 'c', 1000), record('cred-new', 'c', 4000)],
      [record('proof-mid', 'c', 3000)]
    )
    expect(waiting.map((item) => `${item.kind}:${item.id}`)).toEqual([
      'offer:cred-new',
      'request:proof-mid',
      'offer:cred-old',
    ])
  })

  test('the Wallet tab counts them, and says so; with nothing waiting it has no badge', () => {
    const t = (key: string, options?: Record<string, unknown>) => (options ? `${key}(${options.count})` : key)
    expect(walletTabBadge(0, t)).toEqual({ badge: undefined, label: 'TabStack.Wallet' })
    expect(walletTabBadge(2, t)).toEqual({ badge: 2, label: 'TabStack.Wallet, TabStack.WaitingForAnswer(2)' })
  })

  // What the notifications leave out is left out here too. The row test above is the control: untagged, from a
  // connection that is not excluded, both show.
  test('leaves out what the app handles itself and what comes from an excluded connection', () => {
    addExcludedNotificationConnectionId('conn-witness')
    const waiting = waitingForYou(
      [
        record('card', 'conn-a', 1, { rcardExchange: { autoAccepted: true } }),
        record('classifying', 'conn-a', 2, { offerClassifying: { since: 1 } }),
        record('from-witness', 'conn-witness', 3),
        record('real', 'conn-a', 4),
      ],
      [record('proof-from-witness', 'conn-witness', 5), record('proof-real', 'conn-b', 6)]
    )
    expect(waiting.map((item) => item.id)).toEqual(['proof-real', 'real'])
  })
})
