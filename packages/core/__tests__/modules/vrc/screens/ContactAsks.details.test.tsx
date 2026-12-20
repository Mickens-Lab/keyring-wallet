/**
 * What a contact asks of this phone waits on that contact's page until it is answered: "Is this you?" and "asks you
 * to confirm". Both were cards in the conversation with the contact; the page is where they are now. A merged
 * contact has several connections, and a request on any of them is on the one page.
 */
import { act, render, waitFor, within } from '@testing-library/react-native'
import React from 'react'
import { container } from 'tsyringe'
import { useAgent, useBasicMessages, useConnections } from '@bifold/react-hooks'

import ContactDetails from '../../../../src/modules/vrc/screens/ContactDetails'
import { ContainerProvider } from '../../../../src/container-api'
import { MainContainer } from '../../../../src/container-impl'
import { useOpenIDCredentials } from '../../../../src/modules/openid/context/OpenIDCredentialRecordProvider'
import {
  CONFIRM_PROMPT,
  confirmEvents,
  confirmPromptStore,
  type ConfirmPrompt,
} from '../../../../src/modules/trust-tasks/confirmItsYou'
import { setConfirmItsYouEnabled } from '../../../../src/modules/trust-tasks/module/confirmItsYouFlag'
import * as ownerConfirm from '../../../../src/modules/trust-tasks/module/ownerConfirm'
import { ConfirmChatCardIds } from '../../../../src/modules/trust-tasks/screens/ConfirmChatCard'
import { CONTACT_LINK } from '../../../../src/modules/vrc/contacts/contactLinks'
import { continuityPromptStore } from '../../../../src/modules/vrc/contacts/continuity'
import { testIdWithKey } from '../../../../src/utils/testable'
import { memoryGenericRecords } from '../fixtures/memoryGenericRecords'
import { ALICE_AGAIN, ALICE_FIRST, BOB, SEVERAL_RELATIONSHIPS } from '../fixtures/severalRelationships'

jest.mock('@bifold/react-hooks')
jest.mock('@bifold/credo-tsp-adapter', () => ({}))
jest.mock('react-native-vector-icons/MaterialCommunityIcons', () => 'Icon')
jest.mock('../../../../src/modules/openid/context/OpenIDCredentialRecordProvider')
const mockRelationships = new Map([
  ['conn-first', ALICE_FIRST.id],
  ['conn-again', ALICE_AGAIN.id],
  ['conn-bob', BOB.id],
])
jest.mock('../../../../src/modules/vrc/contacts/useContactFacts', () => ({
  ...jest.requireActual('../../../../src/modules/vrc/contacts/useContactFacts'),
  useConnectionRelationships: () => mockRelationships,
}))
jest.mock('../../../../src/hooks/useUnreadMessages', () => ({
  useUnreadMessages: () => ({ unreadByConnection: {}, totalUnread: 0 }),
}))

const mockUseAgent = useAgent as jest.MockedFunction<typeof useAgent>
const mockUseOpenIDCredentials = useOpenIDCredentials as jest.MockedFunction<typeof useOpenIDCredentials>

const Container: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ContainerProvider value={new MainContainer(container.createChildContainer()).init()}>{children}</ContainerProvider>
)

const id = (key: string) => testIdWithKey(key)
const MIN = 60 * 1000
const connections = [
  { id: 'conn-first', createdAt: new Date('2026-01-05T10:00:00.000Z') },
  { id: 'conn-again', createdAt: new Date('2026-03-05T10:00:00.000Z') },
  { id: 'conn-bob', createdAt: new Date('2026-10-01T10:00:00.000Z') },
]
const merged = {
  id: 'link-1',
  content: { issuerDid: ALICE_AGAIN.id, contactId: ALICE_FIRST.id, confirmation: 'user' },
  tags: { recordType: CONTACT_LINK, issuerDid: ALICE_AGAIN.id, contactId: ALICE_FIRST.id, confirmation: 'user' },
}
const isThisYou = (connectionId: string) => ({
  connectionId,
  asker: 'Alice',
  earlier: 'Alice (work)',
  request: {},
  challenge: 'c',
  receivedAt: new Date().toISOString(),
})
const confirmAsk = (over: Partial<ConfirmPrompt> = {}): ConfirmPrompt => ({
  open: true,
  connectionId: 'conn-first',
  asker: 'Alice',
  note: 'Did you call me?',
  expiresAt: new Date(Date.now() + 15 * MIN).toISOString(),
  request: {},
  receivedAt: new Date().toISOString(),
  ...over,
})
/** The record Confirm it's you keeps for a contact's request, as the page reads it when no prompt is live. */
const kept = (prompt: ConfirmPrompt) => ({
  id: `prompt-${prompt.connectionId}`,
  content: prompt as unknown as Record<string, unknown>,
  tags: { recordType: CONFIRM_PROMPT, connectionId: prompt.connectionId },
})

let store: ReturnType<typeof memoryGenericRecords>
const open = (issuer: { id: string; name: string }) =>
  render(
    <ContactDetails
      route={{ params: { contact: { issuer } } } as any}
      navigation={{ getParent: () => ({ navigate: jest.fn() }), pop: jest.fn() } as any}
    />,
    { wrapper: Container }
  )
const safety = (tree: ReturnType<typeof open>) => within(tree.getByTestId(id('ContactSafety')))
/** Lets the page's reads (its connection, its links, the kept requests) land. */
const settled = async () => {
  for (let i = 0; i < 5; i++) await act(async () => undefined)
}

describe("what a contact asks of this phone, on the contact's page", () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => null)
    jest.spyOn(ownerConfirm, 'ownerLockKind').mockResolvedValue('faceId')
    continuityPromptStore.clear()
    confirmPromptStore.clear()
    setConfirmItsYouEnabled(true)
    store = memoryGenericRecords()
    ;(useConnections as jest.Mock).mockReturnValue({ records: connections, loading: false })
    ;(useBasicMessages as jest.Mock).mockReturnValue({ records: [] })
    mockUseAgent.mockReturnValue({
      agent: {
        config: { logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } },
        dependencyManager: {
          resolve: () => ({
            findByCounterpartyRelationshipDid: async (_context: unknown, did: string) =>
              ({
                [ALICE_AGAIN.id]: { connectionId: 'conn-again' },
                [ALICE_FIRST.id]: { connectionId: 'conn-first' },
                [BOB.id]: { connectionId: 'conn-bob' },
              })[did] ?? null,
          }),
        },
        genericRecords: store,
      },
    } as any)
    mockUseOpenIDCredentials.mockReturnValue({ openIdState: { w3cCredentialRecords: SEVERAL_RELATIONSHIPS } } as any)
  })
  afterEach(() => {
    jest.restoreAllMocks()
    continuityPromptStore.clear()
    confirmPromptStore.clear()
  })
  afterAll(() => setConfirmItsYouEnabled(false))

  test('"Is this you?" from this contact is on their page (control: not on another contact\'s)', async () => {
    continuityPromptStore.set(isThisYou('conn-first'))
    const alice = open(ALICE_FIRST)
    await waitFor(() => expect(alice.getByTestId(id('ContinuityRequestCard'))).toBeTruthy())
    await settled()
    alice.unmount()

    const bob = open(BOB)
    await waitFor(() => expect(safety(bob)).toBeTruthy())
    await settled()
    expect(bob.queryByTestId(id('ContinuityRequestCard'))).toBeNull()
  })

  test("a merged contact's page has a request that came on any of its connections", async () => {
    store.records.push(merged)
    continuityPromptStore.set(isThisYou('conn-again'))
    // Opened from the first exchange: the second is reached only through the merge.
    const tree = open(ALICE_FIRST)
    await waitFor(() => expect(tree.getByTestId(id('ContinuityRequestCard'))).toBeTruthy())
    await settled()
  })

  test('"asks you to confirm" that waits for an answer is at the top, with its answers, and not under Safety', async () => {
    confirmPromptStore.set(confirmAsk())
    const tree = open(ALICE_FIRST)
    await waitFor(() => expect(tree.getByTestId(id(ConfirmChatCardIds.theirs))).toBeTruthy())
    await settled()
    expect(tree.getByTestId(id(ConfirmChatCardIds.itsMe))).toBeTruthy()
    expect(tree.getByTestId(id(ConfirmChatCardIds.notMe))).toBeTruthy()
    expect(safety(tree).queryByTestId(id(ConfirmChatCardIds.theirs))).toBeNull()
    expect(safety(tree).queryByTestId(id(ConfirmChatCardIds.theirLine))).toBeNull()
  })

  test('one already answered when the page opens is a line under Safety, and nothing at the top', async () => {
    const answeredAt = new Date().toISOString()
    store.records.push(kept(confirmAsk({ open: false, answered: 'itsMe', answeredAt })))
    const tree = open(ALICE_FIRST)
    await waitFor(() => expect(safety(tree).getByTestId(id(ConfirmChatCardIds.theirLine))).toBeTruthy())
    await settled()
    // Under Safety only: once on the page, and no full card anywhere.
    expect(tree.getAllByTestId(id(ConfirmChatCardIds.theirLine))).toHaveLength(1)
    expect(tree.queryByTestId(id(ConfirmChatCardIds.theirs))).toBeNull()
  })

  test('one answered while the page is up stays at the top, and is not also listed under Safety', async () => {
    const prompt = confirmAsk()
    confirmPromptStore.set(prompt)
    const tree = open(ALICE_FIRST)
    await waitFor(() => expect(tree.getByTestId(id(ConfirmChatCardIds.theirs))).toBeTruthy())
    await settled()

    // Answered (as the prompt at the root does it): the live prompt goes, the kept record says what was sent.
    await act(async () => {
      confirmPromptStore.take('conn-first')
      store.records.push(kept({ ...prompt, open: false, answered: 'itsMe', answeredAt: new Date().toISOString() }))
      confirmEvents.emit('promptCleared', { connectionId: 'conn-first' })
    })
    await waitFor(() => expect(tree.queryByTestId(id(ConfirmChatCardIds.itsMe))).toBeNull())
    await settled()
    // Still the one card, where it was answered.
    expect(tree.getAllByTestId(id(ConfirmChatCardIds.theirs))).toHaveLength(1)
    expect(safety(tree).queryByTestId(id(ConfirmChatCardIds.theirLine))).toBeNull()
    expect(safety(tree).queryByTestId(id(ConfirmChatCardIds.theirs))).toBeNull()
  })

  test('with "Confirm it\'s you" off, neither place shows a request', async () => {
    setConfirmItsYouEnabled(false)
    confirmPromptStore.set(confirmAsk())
    const tree = open(ALICE_FIRST)
    await waitFor(() => expect(tree.getByText('Alice Smith')).toBeTruthy())
    await settled()
    expect(tree.queryByTestId(id(ConfirmChatCardIds.theirs))).toBeNull()
    expect(tree.queryByTestId(id(ConfirmChatCardIds.theirLine))).toBeNull()
  })
})
