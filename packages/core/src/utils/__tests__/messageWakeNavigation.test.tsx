/**
 * A tapped message notification with REAL navigators, driven the way the app
 * drives it: from inside the main stack, with the navigation the TabStack
 * component gets from useNavigation(), under an outer root stack (RootStack →
 * MainStack → TabStack → the Contacts tab's own stack; and the main stack's
 * ContactStack → a contact's page or the exchange with them). The Contacts
 * list says when it has focus (useReportMessagesListFocus), as the real one
 * does, and a connection is opened by the app's own `openContact`.
 *
 * Build 265 (VTRM-RFH2) opened nothing: the check read navigation state for
 * the focused route, and in the app's nested tree it never saw the list, even
 * while the list was on screen. The test before this one drove the wake from
 * the container's root ref, and so never ran the app's path.
 *
 * There is no conversation with a person to open in this fork: a tap for a
 * person's message settles on Contacts. What it still opens is the contact
 * who asks something of this phone, or who has just answered an invitation.
 */
import { RepositoryEventTypes } from '@credo-ts/core'
import { DidCommBasicMessageEventTypes, DidCommConnectionEventTypes } from '@credo-ts/didcomm'
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import { NavigationContainer, useNavigation, useRoute } from '@react-navigation/native'
import { createStackNavigator } from '@react-navigation/stack'
import { act, render } from '@testing-library/react-native'
import React, { useEffect, useState } from 'react'
import { Text } from 'react-native'

import * as confirmItsYou from '../../modules/trust-tasks/confirmItsYou'
import { CONFIRM_ITS_YOU_REMOTE_OFF, setConfirmItsYouEnabled } from '../../modules/trust-tasks/module/confirmItsYouFlag'
import { SEDI_KERI_REMOTE_OFF } from '../../modules/trust-tasks/module/sediKeriRemoteOff'
import { continuityPromptStore, resetContinuityLimits } from '../../modules/vrc/contacts/continuity'
import { RelationshipDidRepository } from '../../modules/vrc/repositories/RelationshipDidRepository'
import { openContact } from '../../modules/vrc/utils/openContact'
import { vrcFlowStore } from '../../modules/vrc/witnessStatusStore'
import { Screens, Stacks, TabStacks } from '../../types/navigators'
import {
  appMessageWakeDeps,
  messageWakeHold,
  messagesListFocus,
  openMessageWake,
  useReportMessagesListFocus,
  type WakeNavigation,
} from '../messageWake'

jest.unmock('@react-navigation/native')
jest.unmock('@react-navigation/core')
jest.mock('@bifold/credo-tsp-adapter', () => ({}))

/** How late the list mounts, as on a cold start (0 = at once). */
let listMountsAfterMs = 0
/** The main stack's navigation, as TabStack's handleDeepLink holds it. */
let mainNavigation: WakeNavigation | undefined

const Wallet = () => <Text testID="WalletScreen">wallet</Text>
const List = () => {
  useReportMessagesListFocus()
  return <Text testID="ContactsScreen">contacts</Text>
}
const Contacts = () => {
  const [mounted, setMounted] = useState(listMountsAfterMs === 0)
  useEffect(() => {
    if (mounted) return
    const timer = setTimeout(() => setMounted(true), listMountsAfterMs)
    return () => clearTimeout(timer)
  }, [mounted])
  return mounted ? <List /> : <Text testID="ContactsLoading">loading</Text>
}
/** The exchange with a connection that has no contact page yet. */
const Exchange = () => {
  const { connectionId } = useRoute().params as { connectionId: string }
  return <Text testID={`Exchange_${connectionId}`}>exchange</Text>
}
/** A contact's page, named here by the relationship it is for. */
const Page = () => {
  const { contact } = useRoute().params as { contact: { issuer: { id: string } } }
  return <Text testID={`Page_${contact.issuer.id}`}>page</Text>
}

const Tabs = createBottomTabNavigator()
const ContactsTabStack = createStackNavigator()
const ContactStack = createStackNavigator()
const Main = createStackNavigator()
const Root = createStackNavigator()
const ContactsTab = () => (
  <ContactsTabStack.Navigator>
    <ContactsTabStack.Screen name={Screens.Contacts} component={Contacts} />
  </ContactsTabStack.Navigator>
)
/** As TabStack.tsx: it takes the main stack's navigation with useNavigation(). It starts on another tab. */
const TabStack = () => {
  mainNavigation = useNavigation() as unknown as WakeNavigation
  return (
    <Tabs.Navigator initialRouteName={TabStacks.CredentialStack}>
      <Tabs.Screen name={TabStacks.ContactStack} component={ContactsTab} />
      <Tabs.Screen name={TabStacks.CredentialStack} component={Wallet} />
    </Tabs.Navigator>
  )
}
const Contact = () => (
  <ContactStack.Navigator>
    <ContactStack.Screen name={Screens.ContactDetails} component={Page} />
    <ContactStack.Screen name={Screens.Exchange} component={Exchange} />
  </ContactStack.Navigator>
)
const MainStack = () => (
  <Main.Navigator initialRouteName={Stacks.TabStack}>
    <Main.Screen name={Stacks.TabStack} component={TabStack} />
    <Main.Screen name={Stacks.ContactStack} component={Contact} />
  </Main.Navigator>
)
const App = () => (
  <NavigationContainer>
    <Root.Navigator>
      <Root.Screen name="MainStack" component={MainStack} />
    </Root.Navigator>
  </NavigationContainer>
)

const record = (connectionId: string, at: string) => ({
  connectionId,
  content: `hello from ${connectionId}`,
  role: 'receiver',
  createdAt: new Date(at),
  metadata: { get: () => undefined },
})

/** A received keyring/chat message, as the chat repository stores it. */
const chatMessage = (connectionId: string, at: string) => ({
  type: 'ChatEventRecord',
  connectionId,
  role: 'received',
  eventType: 'message',
  eventId: `${connectionId}-${at}`,
  createdAt: new Date(at),
  metadata: { get: () => undefined },
})

/** A connection on which this phone made the invitation, as the DID exchange moves it. */
const answered = (id: string, state = 'request-received', metadata: Record<string, unknown> = {}) => ({
  id,
  role: 'responder',
  state,
  metadata: { get: (key: string) => metadata[key] },
})

function agentWith(
  stored: ReturnType<typeof record>[],
  waiting: ReturnType<typeof record>[],
  duringPickup?: () => Promise<void>,
  connections: ReturnType<typeof answered>[] = [],
  more: {
    waiting?: ReturnType<typeof chatMessage>[]
    /** The pickup never ends once the messages are in: only their arrival can end the wait. */
    pickupHangs?: boolean
    /** Connections that have become contacts: each has a relationship on file, so a page to open. */
    contacts?: string[]
  } = {}
) {
  // The relationship records, read as openContact reads them (vrcNameHelper): a connection in them has a page.
  const relationships = {
    getAll: async () =>
      (more.contacts ?? []).map((connectionId) => ({
        connectionId,
        counterpartyRelationshipDid: `did:${connectionId}`,
      })),
  }
  // One listener set per event type, as Credo's event emitter keeps them.
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const emit = (type: string, event: unknown) => listeners.get(type)?.forEach((fn) => fn(event))
  return {
    events: {
      observable: (type: string) => ({
        subscribe: (fn: (event: unknown) => void) => {
          if (!listeners.has(type)) listeners.set(type, new Set())
          listeners.get(type)!.add(fn)
          return { unsubscribe: () => listeners.get(type)!.delete(fn) }
        },
      }),
    },
    modules: {
      didcomm: {
        mediationRecipient: { findDefaultMediator: async () => ({ connectionId: 'mediator', protocolVersion: 'v1' }) },
        messagePickup: {
          pickupMessages: jest.fn(async () => {
            await duringPickup?.()
            for (const connectionRecord of connections) {
              emit(DidCommConnectionEventTypes.DidCommConnectionStateChanged, { payload: { connectionRecord } })
            }
            for (const message of waiting) {
              stored.push(message)
              emit(DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged, {
                payload: { basicMessageRecord: message },
              })
            }
            for (const message of more.waiting ?? []) {
              emit(RepositoryEventTypes.RecordSaved, { payload: { record: message } })
            }
            if (more.pickupHangs) await new Promise<void>(() => undefined)
          }),
        },
        basicMessages: { findAllByQuery: async () => stored },
      },
    },
    context: {},
    dependencyManager: {
      resolve: (token: unknown) => {
        if (token !== RelationshipDidRepository) throw new Error(`fake agent cannot resolve ${String(token)}`)
        return relationships
      },
    },
  } as never
}

/** Every connection the tap asked to open, in order. */
let asked: string[] = []
/** The app's tap: the main stack's own navigation, the app's own wiring, the app's own openContact (TabStack.tsx). */
const tap = (agent: never) =>
  openMessageWake({
    ...appMessageWakeDeps({
      navigation: mainNavigation!,
      agent,
      names: { tabStack: Stacks.TabStack, listStack: TabStacks.ContactStack },
      openContact: (connectionId) => {
        asked.push(connectionId)
        void openContact(agent, connectionId, (name, params) => mainNavigation!.navigate(name, params))
      },
    }),
    graceMs: 0,
  })

/**
 * Resolves once the Contacts list reports it no longer has focus.
 *
 * If "a person who goes elsewhere after the list took focus is not moved" fails again (Received "chat"), suspect
 * this wait first. The flake it replaced (run 40184117411) never reproduced locally, so #578's fix rests on removing
 * the ordering assumption, not on a reproduction.
 */
const listLostFocus = () =>
  new Promise<void>((resolve) => {
    if (!messagesListFocus.focused()) return resolve()
    const unsubscribe = messagesListFocus.subscribe(() => {
      if (messagesListFocus.focused()) return
      unsubscribe()
      resolve()
    })
  })

/** Let React render between the tap's steps, as the app does; a single act() would hold every render back. */
async function settle<T>(work: Promise<T>): Promise<T> {
  let done = false
  let value: T | undefined
  void work.then((v) => {
    done = true
    value = v
  })
  for (let i = 0; i < 400 && !done; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }
  if (!done) throw new Error('the tap did not settle')
  return value as T
}

/** Let anything the tap left running (openContact's read, then its navigation) reach the screen. */
const quiet = async () => {
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
}
/** Nothing was opened: nothing asked for, and no page or exchange on screen once everything has settled. */
const nothingOpened = async (tree: ReturnType<typeof render>) => {
  await quiet()
  expect(asked).toEqual([])
  expect(tree.queryAllByTestId(/^(Exchange|Page)_/)).toHaveLength(0)
}

beforeEach(() => {
  listMountsAfterMs = 0
  mainNavigation = undefined
  asked = []
})

afterEach(() => {
  vrcFlowStore.clearProposalPrompt('new')
  vrcFlowStore.clearFlow('ada')
})

describe('a tapped message notification, driven as the app drives it', () => {
  it('it brings Contacts up from another tab', async () => {
    const tree = render(<App />)
    expect(tree.getByTestId('WalletScreen')).toBeTruthy()
    expect(await settle(tap(agentWith([], [])))).toBe('list')
    expect(tree.getByTestId('ContactsScreen')).toBeTruthy()
  })

  it('a cold-start tap, the list mounting 1.5 s late: what waits still opens (build 265 stayed put)', async () => {
    listMountsAfterMs = 1500
    const tree = render(<App />)
    const agent = agentWith([], [], undefined, [answered('new')])
    expect(await settle(tap(agent))).toBe('newContact')
    expect(await tree.findByTestId('Exchange_new')).toBeTruthy()
  })

  it('a person who goes elsewhere after the list took focus is not moved', async () => {
    const tree = render(<App />)
    const agent = agentWith(
      [],
      [],
      async () => {
        mainNavigation!.navigate(Stacks.TabStack, { screen: TabStacks.CredentialStack })
        // The person has moved once the list says it lost focus, which it does
        // when React commits the navigation, on a task of its own. A fixed
        // settle raced that commit and let the messages land first (run
        // 40184117411): wait for the list's own report, as the wake does.
        await listLostFocus()
      },
      // Someone answered an invitation meanwhile: it would open, had the person stayed (the test above).
      [answered('new')]
    )
    expect(await settle(tap(agent))).toBe('moved')
    expect(tree.getByTestId('WalletScreen')).toBeTruthy()
    await nothingOpened(tree)
    expect(messageWakeHold.isHolding()).toBe(false)
  })

  it('nothing waiting: it stays on Contacts', async () => {
    const tree = render(<App />)
    expect(await settle(tap(agentWith([], [])))).toBe('list')
    expect(tree.getByTestId('ContactsScreen')).toBeTruthy()
    await nothingOpened(tree)
  })
})

/**
 * A person's message has no conversation to open: the tap settles on Contacts, whatever is unread. (The rule that
 * chose the newest unread chat, `newestUnreadAcross`, is still exported and has its own rows in messageWake.test.ts;
 * the app's wiring gives the wake none.)
 */
describe("a tap for a person's message: nothing of theirs to open", () => {
  it('two contacts with unread BasicMessages, one stored and one waiting: it stays on Contacts', async () => {
    const tree = render(<App />)
    const agent = agentWith([record('ada', '2026-10-20T10:00:00Z')], [record('bob', '2026-10-20T10:05:00Z')])
    expect(await settle(tap(agent))).toBe('list')
    expect(tree.getByTestId('ContactsScreen')).toBeTruthy()
    await nothingOpened(tree)
  })

  it('a keyring/chat message waiting: it stays on Contacts', async () => {
    const tree = render(<App />)
    const agent = agentWith([], [], undefined, [], { waiting: [chatMessage('cal', '2026-10-20T10:05:00Z')] })
    expect(await settle(tap(agent))).toBe('list')
    expect(tree.getByTestId('ContactsScreen')).toBeTruthy()
    await nothingOpened(tree)
  })

  it('its arrival still ends the wait: the tap settles though the pickup never ends', async () => {
    const tree = render(<App />)
    const agent = agentWith([], [], undefined, [], {
      waiting: [chatMessage('cal', '2026-10-20T10:05:00Z')],
      pickupHangs: true,
    })
    expect(await settle(tap(agent))).toBe('list')
    await nothingOpened(tree)
  })
})

/**
 * Confirm it's you (Alberto, 278.18: the request was seen only once the app was opened). A tap for the wake that
 * carried the request opens the asker's page, where its card is and the sheet pops.
 */
describe("a tap for a Confirm it's you request", () => {
  const MIN = 60 * 1000
  /** The request landing during the pickup, as handleConfirmRequest lands one: into the store, then the event. */
  const requestFrom = (connectionId: string) => async () => {
    confirmItsYou.confirmPromptStore.set({
      open: true,
      connectionId,
      asker: 'Sam',
      note: 'Is this you?',
      expiresAt: new Date(Date.now() + 15 * MIN).toISOString(),
      request: { payload: { challenge: 'c'.repeat(43) } },
      receivedAt: new Date().toISOString(),
    } as confirmItsYou.ConfirmPrompt)
    confirmItsYou.confirmEvents.emit('prompt', { connectionId })
  }
  beforeEach(() => {
    CONFIRM_ITS_YOU_REMOTE_OFF.off = false
    SEDI_KERI_REMOTE_OFF.off = false
    setConfirmItsYouEnabled(true)
  })
  afterEach(() => {
    confirmItsYou.confirmPromptStore.clear()
    setConfirmItsYouEnabled(false)
  })

  it("the request arrives with the tap: the asker's page opens, and nothing for a contact with a newer message", async () => {
    const tree = render(<App />)
    const agent = agentWith([], [record('bob', '2026-10-20T10:05:00Z')], requestFrom('sam'), [], {
      contacts: ['sam', 'bob'],
    })
    expect(await settle(tap(agent))).toBe('confirm')
    expect(await tree.findByTestId('Page_did:sam')).toBeTruthy()
    expect(asked).toEqual(['sam'])
  })

  it("two open requests restored out of order (a cold start): the NEWER asker's page opens", async () => {
    const tree = render(<App />)
    const agent = agentWith(
      [],
      [],
      async () => {
        const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * MIN).toISOString()
        const base = {
          open: true,
          asker: 'x',
          note: 'Is this you?',
          expiresAt: new Date(Date.now() + 10 * MIN).toISOString(),
          request: { payload: { challenge: 'c'.repeat(43) } },
        }
        // The newer first and the older second, as a restore can insert them: the store's own order is the wrong one.
        confirmItsYou.confirmPromptStore.set({
          ...base,
          connectionId: 'sam',
          receivedAt: at(1),
        } as confirmItsYou.ConfirmPrompt)
        confirmItsYou.confirmPromptStore.set({
          ...base,
          connectionId: 'tia',
          receivedAt: at(4),
        } as confirmItsYou.ConfirmPrompt)
        confirmItsYou.confirmEvents.emit('prompt', { connectionId: 'tia' })
      },
      [],
      { contacts: ['sam', 'tia'] }
    )
    expect(await settle(tap(agent))).toBe('confirm')
    expect(await tree.findByTestId('Page_did:sam')).toBeTruthy()
    expect(asked).toEqual(['sam'])
  })

  it('with the switch off nothing of it is read: it stays on Contacts (control: on, above)', async () => {
    setConfirmItsYouEnabled(false)
    const tree = render(<App />)
    const agent = agentWith([], [record('bob', '2026-10-20T10:05:00Z')], requestFrom('sam'), [], {
      contacts: ['sam', 'bob'],
    })
    expect(await settle(tap(agent))).toBe('list')
    await nothingOpened(tree)
  })

  it('a request already past its time opens nothing (control: in time, above)', async () => {
    const tree = render(<App />)
    const agent = agentWith(
      [],
      [record('bob', '2026-10-20T10:05:00Z')],
      async () => {
        await requestFrom('sam')()
        const kept = confirmItsYou.confirmPromptStore.get('sam')!
        confirmItsYou.confirmPromptStore.set({ ...kept, expiresAt: new Date(Date.now() - MIN).toISOString() })
      },
      [],
      { contacts: ['sam', 'bob'] }
    )
    expect(await settle(tap(agent))).toBe('list')
    await nothingOpened(tree)
  })
})

/** "Is this you?": a continuity question waits on the asker's page, and a tap for the wake that carried it opens it. */
describe('a tap for a continuity question', () => {
  /** The question landing during the pickup, as handleContinuityRequest lands one: into the store, which says so. */
  const askedBy = (connectionId: string) => async () =>
    continuityPromptStore.set({
      connectionId,
      asker: 'Ana',
      earlier: 'Ana',
      request: {},
      challenge: 'c'.repeat(43),
      receivedAt: new Date().toISOString(),
    })
  afterEach(() => resetContinuityLimits())

  it("the question arrives with the tap: the asker's page opens", async () => {
    const tree = render(<App />)
    const agent = agentWith([], [record('bob', '2026-10-20T10:05:00Z')], askedBy('ana'), [], {
      contacts: ['ana', 'bob'],
    })
    expect(await settle(tap(agent))).toBe('continuity')
    expect(await tree.findByTestId('Page_did:ana')).toBeTruthy()
    expect(asked).toEqual(['ana'])
  })

  it('CONTROL: the same tap with no question: it stays on Contacts', async () => {
    const tree = render(<App />)
    const agent = agentWith([], [record('bob', '2026-10-20T10:05:00Z')], undefined, [], { contacts: ['ana', 'bob'] })
    expect(await settle(tap(agent))).toBe('list')
    await nothingOpened(tree)
  })
})

/**
 * A shared link opened later: B's answer, and maybe B's proposal, wait at the
 * mediator until A taps the wake. Where A lands decides whether A can carry
 * the exchange on.
 */
describe('a tap that brings in an answer to a shared invitation', () => {
  it('B answered the link: the exchange with B opens (no page yet), and nothing for a contact with an older message', async () => {
    const tree = render(<App />)
    const agent = agentWith([record('ada', '2026-10-20T10:00:00Z')], [], undefined, [answered('new')], {
      contacts: ['ada'],
    })
    expect(await settle(tap(agent))).toBe('newContact')
    expect(await tree.findByTestId('Exchange_new')).toBeTruthy()
    expect(asked).toEqual(['new'])
  })

  it("B's proposal came in with the answer: it stays on the list for the consent sheet", async () => {
    const tree = render(<App />)
    const agent = agentWith(
      [record('ada', '2026-10-20T10:00:00Z')],
      [],
      async () => {
        vrcFlowStore.setProposalPrompt({ connectionId: 'new', exchangeId: 'x1', counterpartyLabel: 'B' })
      },
      [answered('new')]
    )
    expect(await settle(tap(agent))).toBe('consent')
    expect(tree.getByTestId('ContactsScreen')).toBeTruthy()
    await nothingOpened(tree)
  })

  it('an exchange signing on this phone: nothing is pushed over its prompt', async () => {
    const tree = render(<App />)
    const agent = agentWith(
      [],
      [],
      async () => {
        vrcFlowStore.setStatus('ada', 'preparing-offer')
      },
      // An answer that would open (the first test here), were nothing signing.
      [answered('new')]
    )
    expect(await settle(tap(agent))).toBe('exchange')
    expect(tree.getByTestId('ContactsScreen')).toBeTruthy()
    await nothingOpened(tree)
  })

  it('a witness connection moving is not a new contact: it stays on Contacts', async () => {
    const tree = render(<App />)
    const agent = agentWith([], [record('bob', '2026-10-20T10:05:00Z')], undefined, [
      answered('witness', 'completed', { witnessConnection: { url: 'w' } }),
    ])
    expect(await settle(tap(agent))).toBe('list')
    await nothingOpened(tree)
  })
})

/**
 * Why the list reports its own focus, pinned so it stays true or says it no
 * longer is. In this tree, the main stack's state (what TabStack's
 * navigation.getState() returns) reaches the tabs but not the Contacts tab's
 * own stack, so a walk for the focused route stops at the tab while the list is
 * on screen. That is what build 265 tripped over. If a react-navigation upgrade
 * makes the nested state visible here, this fails: the focus report still
 * holds, but the reason recorded for it would then be out of date.
 */
describe('why the Contacts list reports its own focus', () => {
  const deepest = (state: unknown): string | undefined => {
    let node = state as { index?: number; routes?: { name: string; state?: unknown }[] } | undefined
    let name: string | undefined
    while (node?.routes?.length) {
      const route = node.routes[node.index ?? node.routes.length - 1]
      name = route.name
      node = route.state as typeof node
    }
    return name
  }

  it("the main stack's state stops at the tab while the list is on screen", async () => {
    const tree = render(<App />)
    await act(async () => {
      mainNavigation!.navigate(Stacks.TabStack, { screen: TabStacks.ContactStack })
    })
    for (let i = 0; i < 10; i++)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
    expect(tree.getByTestId('ContactsScreen')).toBeTruthy()
    const seen = deepest((mainNavigation as unknown as { getState(): unknown }).getState())
    expect(seen).toBe(TabStacks.ContactStack)
    expect(seen).not.toBe(Screens.Contacts)
  })
})
