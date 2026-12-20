/**
 * Waiting for you on Messages: room offers in one stack, soonest first by each room's end with undated offers last,
 * two cards and then a count.
 */
import { fireEvent, render } from '@testing-library/react-native'
import React from 'react'

import { BasicAppContext } from '../../../../__tests__/helpers/app'
import type { RoomOffer } from '../../../modules/rooms/types'
import { testIdWithKey } from '../../../utils/testable'
import { WaitingForYou, WaitingForYouIds, waitingOrder, type WaitingItem } from '../WaitingForYou'

const A = 'did:webvh:QmCommunityA:vtc.example.org'
const NOW = Date.now()
const iso = (ms: number) => new Date(ms).toISOString()
const DAY = 24 * 3600_000

const offer = (offerId: string, endsInDays?: number) =>
  ({
    offerId,
    roomId: offerId,
    roomName: `Room ${offerId}`,
    communityDid: A,
    communityName: 'First VTC',
    tier: 'basic',
    verbs: [],
    ...(endsInDays !== undefined ? { validUntil: iso(NOW + endsInDays * DAY) } : {}),
  }) as unknown as RoomOffer

const mockState: { offers: RoomOffer[] } = { offers: [] }
jest.mock('../../../modules/rooms/useRoomOffersCount', () => ({ useRoomOffersWaiting: () => mockState.offers }))

const id = (key: string) => testIdWithKey(key)
const show = () =>
  render(
    <BasicAppContext>
      <WaitingForYou onOpenOffer={jest.fn()} />
    </BasicAppContext>
  )

beforeEach(() => {
  mockState.offers = []
})

describe('the order', () => {
  test('soonest first by its room’s end; undated offers last, as they came', () => {
    const items: WaitingItem[] = [
      { kind: 'offer', offer: offer('undated-1') },
      { kind: 'offer', offer: offer('ends-60', 60) },
      { kind: 'offer', offer: offer('undated-2') },
      { kind: 'offer', offer: offer('ends-2', 2) },
    ]
    expect(waitingOrder(items).map((i) => i.offer.offerId)).toEqual(['ends-2', 'ends-60', 'undated-1', 'undated-2'])
  })
})

describe('the stack', () => {
  test('two cards, then how many more; tapped, all of them and Show fewer', () => {
    mockState.offers = [offer('w'), offer('x'), offer('y'), offer('z')]
    const tree = show()
    const cards = () => tree.queryAllByTestId(id('RoomOfferCard')).length
    expect(cards()).toBe(2)
    expect(tree.getByTestId(id(WaitingForYouIds.fold))).toHaveTextContent(/MessagesList\.WaitingMore/)
    fireEvent.press(tree.getByTestId(id(WaitingForYouIds.fold)))
    expect(cards()).toBe(4)
    expect(tree.getByTestId(id(WaitingForYouIds.fold))).toHaveTextContent(/MessagesList\.WaitingShowFewer/)
  })

  test('two waiting: both cards and no count (control)', () => {
    mockState.offers = [offer('x'), offer('y')]
    const tree = show()
    expect(tree.queryByTestId(id(WaitingForYouIds.fold))).toBeNull()
  })

  test('nothing waiting: nothing at all', () => {
    expect(show().queryByTestId(id(WaitingForYouIds.stack))).toBeNull()
  })
})
