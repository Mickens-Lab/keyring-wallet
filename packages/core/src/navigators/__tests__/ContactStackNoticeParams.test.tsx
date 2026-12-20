/**
 * A toast for an agent's message opens its chat in Contacts through the tab route's params (`openChatOf` in
 * InAppMessageNotifier.tsx), and every tab unmounts on blur. Kept on the tab, those params would open the chat again
 * each time Contacts was rebuilt, on every return to the tab, even after Back. The stack drops them once it has acted
 * on them, as the Messages and My Agent stacks do. Only as the tab: the same stack pushed over the tabs keeps its route.
 *
 * With the real navigators, not the app's mocks: what is under test is how they replay a route.
 */
import { act, render } from '@testing-library/react-native'
import React, { useEffect } from 'react'
import { Text } from 'react-native'

import { setAgentConnectEnabled } from '../../modules/connected-agents/agentConnectFlag'
import { Screens, Stacks, TabStacks } from '../../types/navigators'
import ContactStack from '../ContactStack'

jest.unmock('@react-navigation/native')
jest.unmock('@react-navigation/core')
jest.unmock('@react-navigation/stack')
jest.unmock('@react-navigation/bottom-tabs')

let mockMounts: string[] = []
// A declaration, so the mocks below, which load before any `const` here, can call it.
function mockScreen(name: string) {
  const Screen: React.FC = () => {
    useEffect(() => {
      mockMounts.push(name)
    }, [])
    return <Text>{name}</Text>
  }
  return Screen
}
// A declaration too, for the same reason.
function mockNothing() {
  return { __esModule: true, default: () => null }
}
jest.mock('../../modules/vrc/screens/ListContacts', () => ({ __esModule: true, default: mockScreen('Contacts') }))
jest.mock('../../screens/agents/AgentChatScreen', () => ({ __esModule: true, default: mockScreen('AgentChat') }))
jest.mock('../../screens/agents/AgentDetailsScreen', () => ({ __esModule: true, default: mockScreen('AgentDetails') }))
jest.mock('../../modules/vrc/screens/ContactDetails', () => ({
  __esModule: true,
  default: mockScreen('ContactDetails'),
}))
jest.mock('../../screens/Chat', () => mockNothing())
jest.mock('../../modules/vrc/screens/Exchange', () => mockNothing())
jest.mock('../../modules/vrc/components/WitnessHeaderButton', () => mockNothing())
jest.mock('../../screens/CredentialDetails', () => mockNothing())
jest.mock('../../screens/ProofDetails', () => mockNothing())
jest.mock('../../screens/RenameContact', () => mockNothing())
jest.mock('../../screens/JSONDetails', () => mockNothing())
jest.mock('../../modules/vrc/screens/WhatAreContacts', () => mockNothing())
jest.mock('../../modules/vrc/screens/WhatAreConnections', () => mockNothing())
jest.mock('../../modules/vrc/screens/WitnessConnections', () => mockNothing())
jest.mock('../../modules/openid/screens/OpenIDCredentialDetails', () => mockNothing())
jest.mock('../../components/buttons/HeaderHome', () => mockNothing())
jest.mock('../../components/tour/AttachTourStep', () => ({
  AttachTourStep: ({ children }: { children: React.ReactNode }) => children,
}))
// The wrapper is left out: the probes need none of the agent-connect services.
jest.mock('../inConnectedAgentsRoot', () => ({ inConnectedAgentsRoot: (Screen: unknown) => Screen }))
jest.mock('../defaultStackOptions', () => ({ useDefaultStackOptions: () => ({}) }))
jest.mock('../../contexts/theme', () => ({ useTheme: () => ({}) }))
jest.mock('../../container-api', () => ({ TOKENS: { OBJECT_SCREEN_CONFIG: 'screens' }, useServices: () => [{}] }))

const { createBottomTabNavigator } = jest.requireActual('@react-navigation/bottom-tabs')
const { createNavigationContainerRef, NavigationContainer } = jest.requireActual('@react-navigation/native')
const { createStackNavigator } = jest.requireActual('@react-navigation/stack')

const Tabs = createBottomTabNavigator()
const Root = createStackNavigator()
// The tab's own route name, as TabStack.tsx registers it: the stack drops a notice's params only under that name.
const CONTACTS = TabStacks.ContactStack
const WALLET = 'WalletTab'
const Wallet = mockScreen('Wallet')

// As the app: a root stack over tabs that unmount on blur (TabStack.tsx), with the real ContactStack in one, and the
// same stack again over the tabs (MainStack's `Stacks.ContactStack`).
const TabStack: React.FC = () => (
  <Tabs.Navigator initialRouteName={CONTACTS} screenOptions={{ unmountOnBlur: true }}>
    <Tabs.Screen name={CONTACTS} component={ContactStack} />
    <Tabs.Screen name={WALLET} component={Wallet} />
  </Tabs.Navigator>
)

type Nav = ReturnType<typeof createNavigationContainerRef>

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })

const open = async () => {
  const nav = createNavigationContainerRef() as Nav
  render(
    <NavigationContainer ref={nav}>
      <Root.Navigator screenOptions={{ headerShown: false }}>
        <Root.Screen name="TabStack" component={TabStack} />
        <Root.Screen name={Stacks.ContactStack} component={ContactStack} />
      </Root.Navigator>
    </NavigationContainer>
  )
  await settle()
  return nav
}

// The route openChatOf sends from a toast's tap.
const notice = async (nav: Nav, screen: Screens, params: object) => {
  act(() =>
    (nav as unknown as { navigate: (name: string, params: object) => void }).navigate('TabStack', {
      screen: CONTACTS,
      params: { screen, initial: false, params },
    })
  )
  await settle()
}

const tabsState = (nav: Nav) =>
  nav.getRootState().routes[0].state as NonNullable<ReturnType<Nav['getRootState']>['routes'][0]['state']>

// A press on a tab: a navigate that merges, so the tab keeps what its route carries.
const tapTab = async (nav: Nav, name: string) => {
  act(() => nav.dispatch({ type: 'NAVIGATE', payload: { name, merge: true }, target: tabsState(nav).key }))
  await settle()
}

const awayAndBack = async (nav: Nav, times = 1) => {
  for (let i = 0; i < times; i++) {
    await tapTab(nav, WALLET)
    await tapTab(nav, CONTACTS)
  }
}

const mounted = (name: string) => mockMounts.filter((screen) => screen === name).length
const top = (nav: Nav) => nav.getCurrentRoute()?.name

const CHAT = { agentId: 'a1', name: 'Agent one' }

beforeEach(() => {
  mockMounts = []
  // The stack registers the agent's chat only with agent connect on, read once as it mounts.
  setAgentConnectEnabled(true)
})
afterEach(() => setAgentConnectEnabled(false))

describe("a toast's tap opens an agent's chat in Contacts once", () => {
  test('the chat opens above Contacts, once; three returns to the tab land on Contacts', async () => {
    const nav = await open()
    await notice(nav, Screens.AgentChat, CHAT)
    expect(top(nav)).toBe(Screens.AgentChat)
    const opened = mounted('AgentChat')

    await awayAndBack(nav, 3)
    expect(top(nav)).toBe(Screens.Contacts)
    expect(mounted('AgentChat')).toBe(opened)
  })

  test('Back, then a return to the tab: Contacts, and the chat does not open again', async () => {
    const nav = await open()
    await notice(nav, Screens.AgentChat, CHAT)
    act(() => nav.goBack())
    await settle()
    expect(top(nav)).toBe(Screens.Contacts)
    const opened = mounted('AgentChat')

    await awayAndBack(nav)
    expect(top(nav)).toBe(Screens.Contacts)
    expect(mounted('AgentChat')).toBe(opened)
  })

  test('a later toast still opens: what is dropped is the one acted on', async () => {
    const nav = await open()
    await notice(nav, Screens.AgentChat, CHAT)
    await awayAndBack(nav)
    expect(top(nav)).toBe(Screens.Contacts)

    await notice(nav, Screens.AgentChat, { agentId: 'a2', name: 'Agent two' })
    expect(top(nav)).toBe(Screens.AgentChat)
    expect(nav.getCurrentRoute()?.params).toEqual({ agentId: 'a2', name: 'Agent two' })
  })

  test('with no toast, returns to the tab open nothing (control)', async () => {
    const nav = await open()
    await awayAndBack(nav, 3)
    expect(top(nav)).toBe(Screens.Contacts)
    expect(mounted('AgentChat')).toBe(0)
  })

  test("the same stack over the tabs keeps its route: a contact's page opened there still has its params", async () => {
    const nav = await open()
    const contact = { issuer: { id: 'did:example:sam', name: 'Sam' } }
    act(() =>
      (nav as unknown as { navigate: (name: string, params: object) => void }).navigate(Stacks.ContactStack, {
        screen: Screens.ContactDetails,
        params: { contact },
      })
    )
    await settle()
    expect(top(nav)).toBe(Screens.ContactDetails)
    expect(nav.getCurrentRoute()?.params).toEqual({ contact })
    // Its own route, the one over the tabs, still names the screen it was opened for.
    const over = nav.getRootState().routes.find((route: { name: string }) => route.name === Stacks.ContactStack)
    expect((over?.params as { screen?: string } | undefined)?.screen).toBe(Screens.ContactDetails)
  })
})
