/**
 * A contact's request that waits for this phone's person ("Is this you?", "asks you to confirm") has a bar at the top
 * of Contacts, which opens that contact's page: the way in once the prompt was put off, with no conversation to hold
 * it. Translations render as their keys.
 */
import { useNavigation } from '@react-navigation/native'
import { act, fireEvent, render } from '@testing-library/react-native'
import React from 'react'

import {
  confirmEvents,
  confirmPromptStore,
  type ConfirmPrompt,
} from '../../../../src/modules/trust-tasks/confirmItsYou'
import { setConfirmItsYouEnabled } from '../../../../src/modules/trust-tasks/module/confirmItsYouFlag'
import ContactsAsking from '../../../../src/modules/vrc/components/ContactsAsking'
import {
  continuityPromptStore,
  PROMPT_KEPT_FOR,
  type ContinuityPrompt,
} from '../../../../src/modules/vrc/contacts/continuity'
import { ASKING_CLOCK_MS, contactsAsking } from '../../../../src/modules/vrc/hooks/useContactsAsking'
import { openContact } from '../../../../src/modules/vrc/utils/openContact'
import { BasicAppContext } from '../../../helpers/app'

jest.mock('@bifold/credo-tsp-adapter', () => ({}))
jest.mock('../../../../src/modules/vrc/utils/openContact', () => ({ openContact: jest.fn(async () => undefined) }))

const A = 'conn-a'
const B = 'conn-b'
const MIN = 60 * 1000
const BARS = 'com.ariesbifold:id/ContactsAsking'
const BAR = 'com.ariesbifold:id/ContactAsking'

const isThisYou = (over: Partial<ContinuityPrompt> = {}): ContinuityPrompt => ({
  connectionId: A,
  asker: 'Sam',
  earlier: 'Sam (work)',
  request: {},
  challenge: 'c',
  receivedAt: new Date().toISOString(),
  ...over,
})
const confirmAsk = (over: Partial<ConfirmPrompt> = {}): ConfirmPrompt => ({
  open: true,
  connectionId: B,
  asker: 'Jordan',
  note: 'Did you call me?',
  expiresAt: new Date(Date.now() + 15 * MIN).toISOString(),
  request: {},
  receivedAt: new Date().toISOString(),
  ...over,
})
/** As confirmItsYou does it: the store first, then the event. */
const confirmArrives = (prompt: ConfirmPrompt) => {
  confirmPromptStore.set(prompt)
  confirmEvents.emit('prompt', { connectionId: prompt.connectionId })
}

const bars = () =>
  render(
    <BasicAppContext>
      <ContactsAsking />
    </BasicAppContext>
  )

/** The shared mock the bars navigate with: `useNavigation` is a manual mock here, a plain function and no hook. */
const readNavigation = useNavigation

describe("contacts' requests that wait for an answer, at the top of Contacts", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    continuityPromptStore.clear()
    confirmPromptStore.clear()
    setConfirmItsYouEnabled(true)
  })
  afterEach(() => {
    jest.useRealTimers()
    continuityPromptStore.clear()
    confirmPromptStore.clear()
  })
  afterAll(() => setConfirmItsYouEnabled(false))

  test('with no request there is nothing there', () => {
    const tree = bars()
    expect(tree.queryByTestId(BARS)).toBeNull()
    expect(contactsAsking()).toEqual([])
  })

  test('"Is this you?" has a bar that opens the asking contact, and goes once it is answered', () => {
    const tree = bars()
    act(() => continuityPromptStore.set(isThisYou()))
    expect(tree.getByText('Relationship.ContinuityBar')).toBeTruthy()

    fireEvent.press(tree.getByTestId(BAR))
    expect(openContact).toHaveBeenCalledTimes(1)
    const [, connectionId, navigate] = (openContact as jest.Mock).mock.calls[0]
    expect(connectionId).toBe(A)
    // Over the tabs: the navigator above the list's own.
    expect(navigate).toBe(readNavigation().getParent()?.navigate)

    act(() => void continuityPromptStore.take(A))
    expect(tree.queryByTestId(BARS)).toBeNull()
  })

  test('"asks you to confirm" has a bar that opens the asking contact, and goes once it is answered', () => {
    const tree = bars()
    act(() => confirmArrives(confirmAsk()))
    expect(tree.getByText('ConfirmItsYou.PromptTitle')).toBeTruthy()

    fireEvent.press(tree.getByTestId(BAR))
    expect((openContact as jest.Mock).mock.calls[0][1]).toBe(B)

    act(() => {
      confirmPromptStore.take(B)
      confirmEvents.emit('promptCleared', { connectionId: B })
    })
    expect(tree.queryByTestId(BARS)).toBeNull()
  })

  test('a request already waiting when Contacts opens is listed', () => {
    continuityPromptStore.set(isThisYou())
    confirmPromptStore.set(confirmAsk())
    const tree = bars()
    expect(tree.getAllByTestId(BAR)).toHaveLength(2)
    expect(contactsAsking().map((ask) => `${ask.kind} ${ask.connectionId}`)).toEqual([
      `continuity ${A}`,
      `confirm ${B}`,
    ])
  })

  test('a confirm request that runs out of time goes on a clock, with no event (control: before its time it is there)', () => {
    jest.useFakeTimers()
    const tree = bars()
    act(() =>
      confirmArrives(confirmAsk({ expiresAt: new Date(Date.now() + 2 * ASKING_CLOCK_MS + 1000).toISOString() }))
    )
    act(() => void jest.advanceTimersByTime(ASKING_CLOCK_MS))
    expect(tree.getByTestId(BAR)).toBeTruthy()

    act(() => void jest.advanceTimersByTime(2 * ASKING_CLOCK_MS))
    expect(tree.queryByTestId(BARS)).toBeNull()
  })

  test('"Is this you?" that lapses goes on the same clock, with no event (control: before its time it is there)', () => {
    jest.useFakeTimers()
    // Received a day ago, less two ticks of the clock and a second.
    const receivedAt = new Date(Date.now() - PROMPT_KEPT_FOR + 2 * ASKING_CLOCK_MS + 1000).toISOString()
    const tree = bars()
    act(() => continuityPromptStore.set(isThisYou({ receivedAt })))
    act(() => void jest.advanceTimersByTime(ASKING_CLOCK_MS))
    expect(tree.getByTestId(BAR)).toBeTruthy()

    act(() => void jest.advanceTimersByTime(2 * ASKING_CLOCK_MS))
    expect(tree.queryByTestId(BARS)).toBeNull()
  })

  test('with "Confirm it\'s you" off, a confirm request has no bar ("Is this you?" still has its own)', () => {
    setConfirmItsYouEnabled(false)
    continuityPromptStore.set(isThisYou())
    confirmPromptStore.set(confirmAsk())
    const tree = bars()
    expect(tree.getAllByTestId(BAR)).toHaveLength(1)
    expect(tree.getByText('Relationship.ContinuityBar')).toBeTruthy()
  })
})
