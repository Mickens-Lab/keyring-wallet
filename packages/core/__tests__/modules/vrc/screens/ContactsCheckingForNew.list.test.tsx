/**
 * Contacts is where a tapped notification lands (utils/messageWake.ts): the list says when it has focus, which is
 * what the tap waits for, and while the app is checking for anything new it says so in a line above the contacts.
 * REAL navigators, so focus is the navigator's own and not a stand-in's.
 */
import { NavigationContainer } from '@react-navigation/native'
import { createStackNavigator } from '@react-navigation/stack'
import { act, render, waitFor } from '@testing-library/react-native'
import React from 'react'

// The list first, as ContactGroupingParity.list.test.tsx has it: loaded after the mocked provider, the list is handed
// another copy of the mock than this file sets.
import ListContacts from '../../../../src/modules/vrc/screens/ListContacts'
import { useOpenIDCredentials } from '../../../../src/modules/openid/context/OpenIDCredentialRecordProvider'
import {
  messageWakeFetching,
  messagesListFocus,
  openMessageWake,
  type MessageWakeOutcome,
} from '../../../../src/utils/messageWake'
import { testIdWithKey } from '../../../../src/utils/testable'
import { BasicAppContext } from '../../../helpers/app'
import { SEVERAL_RELATIONSHIPS } from '../fixtures/severalRelationships'

jest.unmock('@react-navigation/native')
jest.unmock('@react-navigation/core')
// eslint-disable-next-line @typescript-eslint/no-empty-function
jest.mock('react-native-localize', () => {})
jest.mock('@bifold/credo-tsp-adapter', () => ({}))
jest.mock('../../../../src/modules/openid/context/OpenIDCredentialRecordProvider', () => ({
  ...jest.requireActual('../../../../src/modules/openid/context/OpenIDCredentialRecordProvider'),
  useOpenIDCredentials: jest.fn(),
}))

const mockUseOpenIDCredentials = useOpenIDCredentials as jest.MockedFunction<typeof useOpenIDCredentials>

const CHECKING = testIdWithKey('ContactsCheckingForNew')
const Stack = createStackNavigator()
const Elsewhere: React.FC = () => null

const settle = (ms = 50) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))
const show = async () => {
  const navRef = React.createRef<any>()
  const tree = render(
    <BasicAppContext>
      <NavigationContainer ref={navRef}>
        <Stack.Navigator>
          <Stack.Screen name="Contacts" component={ListContacts} />
          <Stack.Screen name="Elsewhere" component={Elsewhere} />
        </Stack.Navigator>
      </NavigationContainer>
    </BasicAppContext>
  )
  await waitFor(() => expect(tree.getByText('Bob Jones')).toBeTruthy())
  const go = async (move: (navigation: { navigate(name: string): void; goBack(): void }) => void) => {
    act(() => move(navRef.current))
    await settle(600)
  }
  return { tree, go }
}

/**
 * A tapped notification being resolved, held at its pickup until `done()`: the app says it is checking for that long
 * (messageWakeFetching is the wake's own, and nothing else sets it). The list's focus is the real list's report.
 */
let unfinished: (() => Promise<unknown>)[] = []
const tap = () => {
  let finish: () => void = () => undefined
  let outcome: MessageWakeOutcome | undefined
  const run = openMessageWake({
    openList: () => undefined,
    pickUpNow: () => new Promise<void>((resolve) => (finish = resolve)),
    nextMessage: () => ({ arrived: new Promise<void>(() => undefined), cancel: () => undefined }),
    openChat: () => undefined,
    listFocus: messagesListFocus,
    landingMs: 100,
    graceMs: 0,
  }).then((result) => (outcome = result))
  const done = async () => {
    finish()
    await act(async () => void (await run))
    return outcome
  }
  unfinished.push(done)
  return {
    done,
    settled: async () => {
      await act(async () => void (await run))
      return outcome
    },
  }
}

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => null)
  mockUseOpenIDCredentials.mockReturnValue({ openIdState: { w3cCredentialRecords: SEVERAL_RELATIONSHIPS } } as any)
})
afterEach(async () => {
  // A test that stopped half way must not leave its tap running into the next one (one tap is resolved at a time).
  for (const done of unfinished) await done()
  unfinished = []
  jest.restoreAllMocks()
})

describe('Contacts, where a tapped notification lands', () => {
  test('while the app is checking for anything new the list says so, and not before or after', async () => {
    const { tree } = await show()
    // The control: nothing is being checked, no line.
    expect(messageWakeFetching.get()).toBe(false)
    expect(tree.queryByTestId(CHECKING)).toBeNull()

    const checking = tap()
    await settle()
    expect(messageWakeFetching.get()).toBe(true)
    expect(tree.getByTestId(CHECKING)).toHaveTextContent('MessageWake.Fetching')
    // The contacts are still there under it.
    expect(tree.getByText('Bob Jones')).toBeTruthy()

    // The tap found the list in focus (else 'notShown') and nothing to open: it stays here, and the line goes.
    expect(await checking.done()).toBe('list')
    expect(messageWakeFetching.get()).toBe(false)
    expect(tree.queryByTestId(CHECKING)).toBeNull()
    tree.unmount()
  })

  test('the list says when it has focus: while it is on screen, not once the person is elsewhere', async () => {
    const { tree, go } = await show()
    expect(messagesListFocus.focused()).toBe(true)
    const blurs = messagesListFocus.blurs()

    await go((navigation) => navigation.navigate('Elsewhere'))
    expect(messagesListFocus.focused()).toBe(false)
    expect(messagesListFocus.blurs()).toBe(blurs + 1)
    // CONTROL for the tap above: with the list out of focus, a tap never lands on it and opens nothing.
    expect(await tap().settled()).toBe('notShown')

    await go((navigation) => navigation.goBack())
    expect(messagesListFocus.focused()).toBe(true)

    tree.unmount()
    expect(messagesListFocus.focused()).toBe(false)
  })
})
