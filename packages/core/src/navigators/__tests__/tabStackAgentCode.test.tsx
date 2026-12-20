/**
 * The REAL tab stack, drawn, with a link opened from outside waiting in the store (IN-1283). What runs beside the tabs
 * (inboxes, sweeps, notices) and the stacks inside them are stood in for; the component and its handling of the link are
 * its own. Nothing else draws it, so a mistake in it (a name used before it is set, a missing import) showed nowhere.
 *
 * Also here, since this is the one place the component is drawn: which tabs it registers (no Messages tab), and where
 * a tapped message notification's link (`keyring://messages`) goes: Contacts.
 */
import { act, render } from '@testing-library/react-native'
import React from 'react'
import Toast from 'react-native-toast-message'

import { BasicAppContext } from '../../../__tests__/helpers/app'
import { DispatchAction } from '../../contexts/reducers/store'
import {
  AGENT_CODE_BUSY_KEY,
  AGENT_CODE_HELD_MS,
  connectOpened,
  heldAgentCode,
  openAgentCode,
  takeAgentCode,
} from '../../modules/connected-agents/agentCode'
import { setAgentConnectEnabled } from '../../modules/connected-agents/agentConnectFlag'
import { setHcpEnabled } from '../../modules/connected-agents/hcp/hcpFlag'
import { MESSAGES_LINK } from '../../modules/trust-tasks/module/vtiLinks'
import { Screens, Stacks, TabStacks } from '../../types/navigators'
import { openMessageWake, type MessageWakeDeps } from '../../utils/messageWake'
import { testIdWithKey } from '../../utils/testable'
import TabStack from '../TabStack'

jest.mock('@bifold/credo-tsp-adapter', () => ({}))
jest.mock('../ContactStack', () => mockStubFn())
jest.mock('../CredentialStack', () => mockStubFn())
jest.mock('../MyAgentStack', () => mockStubFn())
jest.mock('../SettingStack', () => mockStubFn())
jest.mock('../../modules/vrc/components/QRCodeExchangeSlider', () => mockStubFn())
jest.mock('../../components/InAppMessageNotifier', () => mockStubFn())
function mockStubFn() {
  return { __esModule: true, default: () => null }
}
jest.mock('@react-navigation/bottom-tabs', () => {
  const R = jest.requireActual('react')
  return {
    ...jest.requireActual('@react-navigation/bottom-tabs'),
    createBottomTabNavigator: () => ({
      Navigator: ({ children }: { children: unknown }) => R.createElement(R.Fragment, null, children),
      // Each tab the component registers, as it is drawn: its route name and its tab's test id.
      Screen: ({
        name,
        options,
      }: {
        name: string
        options?: { tabBarTestID?: string; tabBarBadge?: number; tabBarAccessibilityLabel?: string }
      }) => {
        mockTabs.push({
          name,
          testID: options?.tabBarTestID,
          badge: options?.tabBarBadge,
          label: options?.tabBarAccessibilityLabel,
        })
        return null
      },
    }),
  }
})
let mockTabs: { name: string; testID?: string; badge?: number; label?: string }[] = []
// Unread messages from the owner's agents, as the tabs read them (agentUnread.test.tsx tests the count itself).
let mockAgentUnreadTotal = 0
jest.mock('../../modules/connected-agents/chat/agentUnread', () => ({
  ...jest.requireActual('../../modules/connected-agents/chat/agentUnread'),
  useAgentUnread: () => ({ byAgent: {}, total: mockAgentUnreadTotal }),
}))
// The wake itself is not run here (messageWake*.test.tsx run it): what the component hands it is read instead.
jest.mock('../../utils/messageWake', () => ({
  ...jest.requireActual('../../utils/messageWake'),
  openMessageWake: jest.fn(async () => 'list'),
}))
// The navigation the tab stack gets, the same one the tests read.
const mockNavigation = { navigate: jest.fn(), getParent: () => undefined }
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('../../../__mocks__/@react-navigation/native'),
  useNavigation: () => mockNavigation,
}))
const mockDispatch = jest.fn()
let mockDeepLink: string | undefined
let mockUnlocked = true
jest.mock('../../contexts/store', () => {
  const actual = jest.requireActual('../../contexts/store')
  return {
    ...actual,
    useStore: () => [
      {
        ...actual.defaultState,
        deepLink: mockDeepLink,
        authentication: { ...actual.defaultState.authentication, didAuthenticate: mockUnlocked },
      },
      mockDispatch,
    ],
  }
})
jest.mock('@bifold/react-hooks', () => ({
  ...jest.requireActual('@bifold/react-hooks'),
  useAgent: () => ({ agent: mockAgent }),
  // The Wallet tab counts what waits for an answer (hooks/useWaitingForYou): nothing here, and no agent provider.
  useCredentialByState: () => [],
  useProofByState: () => [],
}))
const mockAgent = { config: { logger: { warn: jest.fn() } }, modules: {}, context: {} }
jest.mock('../../modules/chat/expiry', () => ({ useChatExpirySweep: () => undefined }))
jest.mock('../../modules/chat/retention', () => ({ useChatRetentionSweep: () => undefined }))
jest.mock('../../modules/trust-tasks/module/vtaAgent', () => ({
  vtaAgent: {
    subscribe: () => () => undefined,
    getState: () => ({ link: { kind: 'notLinked' } }),
    restore: jest.fn(async () => undefined),
    foregrounded: jest.fn(async () => undefined),
    backgrounded: jest.fn(),
    presencePort: jest.fn(),
    presenceFailed: jest.fn(),
  },
}))
jest.mock('../../modules/trust-tasks/module/vtaPresence', () => ({
  isLinkOnline: () => false,
  useAgentPresence: () => undefined,
}))
jest.mock('../../modules/trust-tasks/module/waitingRequests', () => ({
  myAgentTabBadge: () => ({}),
  useWaitingRequestsCount: () => 0,
}))
jest.mock('../../modules/trust-tasks/screens/SiblingNoticeHost', () => ({ SiblingNoticeHost: () => null }))
jest.mock('../../modules/trust-tasks/screens/StepUpAskHost', () => ({ StepUpAskHost: () => null }))
jest.mock('../../modules/trust-tasks/screens/VtaStatus', () => ({ VtaOfflineBanner: () => null }))
jest.mock('../../modules/trust-tasks/module/vtiCardVault', () => ({ useVtiCardVault: () => undefined }))
jest.mock('../../modules/trust-tasks/module/vtiWalletCards', () => ({ useVtiWalletCards: () => undefined }))
jest.mock('../../modules/trust-tasks/module/vtiCardRenewal', () => ({ useVtiCardRenewal: () => undefined }))
jest.mock('../../modules/trust-tasks/screens/cardAgentNames', () => ({ useCardAgentNames: () => undefined }))
jest.mock('../../modules/trust-tasks/screens/communityCardDisplay', () => ({}))
jest.mock('../../modules/trust-tasks/module/vtiJoinWatch', () => ({ useVtiJoinWatch: () => undefined }))
jest.mock('../../modules/trust-tasks/module/vtiPersonaInbox', () => ({ useVtiPersonaInbox: () => undefined }))
jest.mock('../../modules/trust-tasks/hiddenVettingModules', () => ({ logHiddenVettingSeams: () => undefined }))
jest.mock('../../modules/trust-tasks/module/vtiIdentityListeners', () => ({ useVtiIdentityListeners: () => undefined }))
jest.mock('../../modules/trust-tasks/module/lookAtOtherAgents', () => ({ useLookAtOtherAgents: () => undefined }))
jest.mock('../../modules/trust-tasks/screens/refusedCardNotice', () => ({ useVtiRefusedCardNotice: () => undefined }))
jest.mock('../../modules/trust-tasks/screens/joinedNotice', () => ({ useVtiJoinedNotice: () => undefined }))
jest.mock('../../modules/trust-tasks/screens/vetterNotice', () => ({
  useVtiVetterEndedNotice: () => undefined,
  useVtiVetterGrantedNotice: () => undefined,
}))
jest.mock('../../modules/trust-tasks/screens/removedNotice', () => ({ useVtiRemovedNotice: () => undefined }))
jest.mock('../../modules/trust-tasks/screens/turnedDownNotice', () => ({ useVtiTurnedDownNotice: () => undefined }))
jest.mock('../../modules/trust-tasks/module/savedCommunityNames', () => ({ useSavedCommunityNames: () => undefined }))
jest.mock('../../modules/trust-tasks/screens/useCommunity', () => ({ useChosenCommunityDid: () => undefined }))
jest.mock('../../hooks/useUnreadMessages', () => ({ useUnreadMessages: () => ({ totalUnread: 0 }) }))

const KEY = `did:key:z6Mk${'h'.repeat(44)}`
const HCP = `https://link.trustoverip.org/t#_from=${KEY}&_id=3f2b8c1a-6d4e-4f5a-9b7c-8d9e0f1a2b3c&_type=%2Fvti%2Fflow%2Fhcp-connect%2F0.1`
const CLEARED = { type: DispatchAction.ACTIVE_DEEP_LINK, payload: [undefined] }
let shown: jest.SpyInstance
const show = async () => {
  const tree = render(
    <BasicAppContext>
      <TabStack />
    </BasicAppContext>
  )
  await act(async () => undefined)
  return tree
}

beforeEach(() => {
  setAgentConnectEnabled(true)
  setHcpEnabled(true)
  takeAgentCode()
  mockDeepLink = undefined
  mockUnlocked = true
  mockTabs = []
  ;(openMessageWake as jest.Mock).mockClear()
  mockDispatch.mockClear()
  mockNavigation.navigate.mockClear()
  shown = jest.spyOn(Toast, 'show').mockImplementation(() => undefined)
})
afterEach(() => shown.mockRestore())
afterAll(() => {
  takeAgentCode()
  setHcpEnabled(false)
  setAgentConnectEnabled(false)
})

it('draws', async () => {
  expect((await show()).toJSON()).toBeDefined()
})

it('an agent code: opens the AI agents tab with it, and the link is done with', async () => {
  mockDeepLink = HCP
  await show()
  expect(mockNavigation.navigate.mock.calls).toEqual([
    [Stacks.TabStack, { screen: TabStacks.MyAgentStack, params: { screen: Screens.AiAgents } }],
  ])
  expect(heldAgentCode()?.code).toBe(HCP)
  expect(mockDispatch).toHaveBeenCalledWith(CLEARED)
  expect(shown).not.toHaveBeenCalled()
})

it('an agent code while one is being connected: says so, opens nothing, and the link is done with', async () => {
  const close = connectOpened()
  mockDeepLink = HCP
  await show()
  expect(mockNavigation.navigate).not.toHaveBeenCalled()
  expect(shown).toHaveBeenCalledWith(expect.objectContaining({ text1: AGENT_CODE_BUSY_KEY }))
  expect(mockDispatch).toHaveBeenCalledWith(CLEARED)
  close()
})

it('an agent code while the wallet is locked: waits for the unlock', async () => {
  mockUnlocked = false
  mockDeepLink = HCP
  const tree = await show()
  expect(mockNavigation.navigate).not.toHaveBeenCalled()
  expect(mockDispatch).not.toHaveBeenCalledWith(CLEARED)
  mockUnlocked = true
  tree.rerender(
    <BasicAppContext>
      <TabStack />
    </BasicAppContext>
  )
  await act(async () => undefined)
  expect(heldAgentCode()?.code).toBe(HCP)
})

it('locking forgets a code that waited too long', async () => {
  const tree = await show()
  openAgentCode(HCP, { navigate: jest.fn() }, 'person', Date.now() - AGENT_CODE_HELD_MS - 60_000)
  tree.unmount()
  expect(heldAgentCode()).toBeUndefined()
})

it('CONTROL: with agent connect off, the same link is not opened as one', async () => {
  setAgentConnectEnabled(false)
  mockDeepLink = HCP
  await show()
  expect(heldAgentCode()).toBeUndefined()
  expect(mockNavigation.navigate).not.toHaveBeenCalled()
})

describe('the tabs', () => {
  it('registers Contacts, QR Code, Wallet, AI agents and Settings, and no Messages tab', async () => {
    await show()
    // Drawn more than once; the set of tabs is what is registered.
    const tabs = [...new Map(mockTabs.map((tab) => [tab.name, tab.testID])).entries()]
    expect(tabs).toEqual([
      [TabStacks.ContactStack, testIdWithKey('Contacts')],
      [TabStacks.ConnectStack, testIdWithKey('QR Code')],
      [TabStacks.CredentialStack, testIdWithKey('Wallet')],
      [TabStacks.MyAgentStack, testIdWithKey('MyAgent')],
      [TabStacks.SettingStack, testIdWithKey('Settings')],
    ])
    // The name the Messages tab had, when there was one.
    expect(tabs.map(([name]) => name)).not.toContain('Tab Message Stack')
    expect(tabs.map(([, testID]) => testID)).not.toContain(testIdWithKey('Message'))
  })

  it("the Contacts tab counts the agents' unread messages, and says so (control: none unread, no badge)", async () => {
    const contacts = () => [...mockTabs].reverse().find((tab) => tab.name === TabStacks.ContactStack)
    await show()
    expect(contacts()).toMatchObject({ badge: undefined, label: 'TabStack.Contacts' })

    mockTabs = []
    mockAgentUnreadTotal = 2
    try {
      await show()
      expect(contacts()?.badge).toBe(2)
      expect(contacts()?.label).toContain('TabStack.Contacts')
      expect(contacts()?.label).toContain('MessagesList.Unread')
      // Only Contacts carries it.
      expect(mockTabs.filter((tab) => tab.name !== TabStacks.ContactStack && tab.badge === 2)).toEqual([])
    } finally {
      mockAgentUnreadTotal = 0
    }
  })
})

describe('a tapped message notification (keyring://messages)', () => {
  it('Contacts is the list it lands on, a connection is opened as a contact, and there is no chat to choose', async () => {
    mockDeepLink = MESSAGES_LINK
    await show()
    expect(mockDispatch).toHaveBeenCalledWith(CLEARED)
    expect(openMessageWake).toHaveBeenCalledTimes(1)
    const deps = (openMessageWake as jest.Mock).mock.calls[0][0] as MessageWakeDeps
    expect(mockNavigation.navigate).not.toHaveBeenCalled()

    deps.openList()
    expect(mockNavigation.navigate.mock.calls).toEqual([[Stacks.TabStack, { screen: TabStacks.ContactStack }]])
    // Nothing chooses "the newest unread chat": with nothing asked of this phone, the tap stays on Contacts.
    expect(deps.newestUnread).toBeUndefined()

    // A connection the wake decides to open (someone asks something, or has just answered an invitation) goes
    // through openContact: with no relationship on file yet, the exchange with them.
    mockNavigation.navigate.mockClear()
    deps.openChat('conn-1')
    await act(async () => undefined)
    expect(mockNavigation.navigate.mock.calls).toEqual([
      [Stacks.ContactStack, { screen: Screens.Exchange, params: { connectionId: 'conn-1' } }],
    ])
  })

  it('CONTROL: with no link waiting, nothing is navigated and no wake is run', async () => {
    await show()
    expect(mockNavigation.navigate).not.toHaveBeenCalled()
    expect(openMessageWake).not.toHaveBeenCalled()
  })
})
