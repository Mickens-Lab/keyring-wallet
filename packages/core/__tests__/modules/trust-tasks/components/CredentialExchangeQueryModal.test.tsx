/**
 * The credential request sheet shows which credential would be shared before anything is: its name, its issuer, its
 * issue date and the claims the query names. With several candidates, or a query naming no particular kind of
 * credential, nothing is chosen for the person: Share stays off until they tap one, and sends the one tapped. With
 * none, the sheet says so and can only be closed. Decline sends nothing.
 */
import { W3cCredentialRecord } from '@credo-ts/core'
import { act, fireEvent, render } from '@testing-library/react-native'
import React from 'react'

import { useAgent } from '@bifold/react-hooks'

import CredentialExchangeQueryModal from '../../../../src/modules/trust-tasks/components/CredentialExchangeQueryModal'
import { credentialExchangeSummary } from '../../../../src/modules/trust-tasks/components/credentialExchangeSummary'
import type { CredentialExchangeCandidate } from '../../../../src/modules/trust-tasks/credentialExchangeMatch'
import {
  credentialExchangeStore,
  CredentialExchangeQueryPrompt,
} from '../../../../src/modules/trust-tasks/credentialExchangeStore'
import { exchangeStateFor } from '../../../../src/modules/vrc/exchange/agentState'
import { testIdWithKey } from '../../../../src/utils/testable'
import { BasicAppContext } from '../../../helpers/app'

const mockRespond = jest.fn(async () => undefined)
jest.mock('../../../../src/modules/trust-tasks/ceremony', () => ({
  respondToCredentialExchangeQuery: (...a: unknown[]) => mockRespond(...(a as [])),
}))
jest.mock('@bifold/react-hooks')

const candidate = (
  id: string,
  credential: Record<string, unknown>,
  extra: Partial<CredentialExchangeCandidate> = {}
): CredentialExchangeCandidate => ({
  id,
  record: { id },
  credentialJson: {
    '@context': ['https://www.w3.org/ns/credentials/v2'],
    type: ['VerifiableCredential', 'MembershipCredential'],
    credentialSubject: { id: 'did:example:me' },
    ...credential,
  },
  requestedClaims: [],
  generic: false,
  ...extra,
})

const club = candidate(
  'rec-club',
  {
    name: 'Chess club membership',
    issuer: { id: 'did:example:club', name: 'Chess Club' },
    validFrom: '2026-03-14T10:00:00Z',
  },
  { requestedClaims: [{ path: ['credentialSubject', 'level'], value: 'Gold' }] }
)
const library = candidate('rec-library', {
  type: ['VerifiableCredential', 'LibraryCardCredential'],
  issuer: 'did:example:library',
  issuanceDate: '2025-01-02T00:00:00Z',
})

const QUERY_ID = 'query-1'
const setPrompt = (over: Partial<CredentialExchangeQueryPrompt>) =>
  credentialExchangeStore.setQueryPrompt({
    queryId: QUERY_ID,
    connectionId: 'conn-1',
    verifierLabel: 'Real Verifier Inc.',
    purpose: 'Prove membership',
    candidates: [club],
    choiceRequired: false,
    ...over,
  })

const show = () =>
  render(
    <BasicAppContext>
      <CredentialExchangeQueryModal />
    </BasicAppContext>
  )

const textOf = (tree: ReturnType<typeof render>, key: string) => tree.getByTestId(testIdWithKey(key)).props.children
const press = async (tree: ReturnType<typeof render>, key: string) =>
  act(async () => fireEvent.press(tree.getByTestId(testIdWithKey(key))))
const shareDisabled = (tree: ReturnType<typeof render>) =>
  tree.getByTestId(testIdWithKey('CredentialExchangeQueryShare')).props.accessibilityState?.disabled === true

const AGENT = {}

beforeEach(() => {
  ;(useAgent as jest.Mock).mockReturnValue({ agent: AGENT })
  mockRespond.mockClear()
})
afterEach(() => credentialExchangeStore.clearQueryPrompt(QUERY_ID))

describe('one credential answers', () => {
  test('the sheet shows it before anything is shared: name, issuer, issue date and the claims asked for', () => {
    setPrompt({})
    const tree = show()
    expect(tree.getByTestId(testIdWithKey('CredentialExchangeQueryWillShare'))).toBeTruthy()
    expect(textOf(tree, 'CredentialExchangeQueryPurpose')).toBe('Prove membership')
    expect(textOf(tree, 'CredentialExchangeQueryName-0')).toBe('Chess club membership')
    expect(textOf(tree, 'CredentialExchangeQueryIssuer-0')).toBe('Chess Club')
    expect(String(textOf(tree, 'CredentialExchangeQueryIssued-0'))).toMatch(/2026/)
    expect(tree.getByText('credentialSubject.level: Gold')).toBeTruthy()
  })

  test('Share sends that credential', async () => {
    setPrompt({})
    const tree = show()
    expect(shareDisabled(tree)).toBe(false)
    await press(tree, 'CredentialExchangeQueryShare')
    expect(mockRespond).toHaveBeenCalledWith(AGENT, QUERY_ID, true, 'rec-club')
  })

  test('an issuer with no name is shown by its identifier, and a type stands in for a missing name', () => {
    setPrompt({ candidates: [library] })
    const tree = show()
    expect(textOf(tree, 'CredentialExchangeQueryName-0')).toBe('Library card credential')
    expect(textOf(tree, 'CredentialExchangeQueryIssuer-0')).toBe('did:example:library')
    expect(String(textOf(tree, 'CredentialExchangeQueryIssued-0'))).toMatch(/2025/)
  })
})

describe('a prompt the agent on screen cannot answer', () => {
  test('one surfaced for another agent (since replaced) is abandoned: the sheet does not ask', () => {
    credentialExchangeStore.setQueryPrompt(
      {
        queryId: QUERY_ID,
        connectionId: 'conn-1',
        verifierLabel: 'Real Verifier Inc.',
        purpose: 'Prove membership',
        candidates: [club],
        choiceRequired: false,
      },
      exchangeStateFor({} as never)
    )
    const tree = show()
    expect(tree.queryByTestId(testIdWithKey('CredentialExchangeQueryPurpose'))).toBeNull()
    expect(credentialExchangeStore.getQueryPrompt(QUERY_ID)).toBeUndefined()
    expect(mockRespond).not.toHaveBeenCalled()
  })

  test('CONTROL: one surfaced for the agent on screen stays, and Share answers it', async () => {
    credentialExchangeStore.setQueryPrompt(
      {
        queryId: QUERY_ID,
        connectionId: 'conn-1',
        verifierLabel: 'Real Verifier Inc.',
        purpose: 'Prove membership',
        candidates: [club],
        choiceRequired: false,
      },
      exchangeStateFor(AGENT as never)
    )
    const tree = show()
    expect(textOf(tree, 'CredentialExchangeQueryPurpose')).toBe('Prove membership')
    await press(tree, 'CredentialExchangeQueryShare')
    expect(mockRespond).toHaveBeenCalledWith(AGENT, QUERY_ID, true, 'rec-club')
  })
})

describe('a credential with no name of its own', () => {
  const unnamedJson = {
    '@context': ['https://www.w3.org/ns/credentials/v2'],
    type: ['VerifiableCredential'],
    issuer: 'did:example:someone',
    credentialSubject: { id: 'did:example:me' },
  }

  test("is named in the reader's language, not with a fixed English word", () => {
    setPrompt({ candidates: [candidate('rec-unnamed', { type: ['VerifiableCredential'], issuer: 'did:example:x' })] })
    const tree = show()
    expect(textOf(tree, 'CredentialExchangeQueryName-0')).toBe('CredentialExchangeQuery.UnnamedCredential')
  })

  test("read through the Wallet's display, its generic English name is not taken as a name", () => {
    const record = new W3cCredentialRecord({ credentialInstances: [{ credential: unnamedJson as never }], tags: {} })
    const summary = credentialExchangeSummary({
      id: record.id,
      record,
      credentialJson: unnamedJson,
      requestedClaims: [],
      generic: false,
    })
    expect(summary.name).toBeUndefined()
    expect(summary.issuer).toBe('did:example:someone')
  })

  test('control: a credential with a name of its own keeps it, through the display too', () => {
    const named = { ...unnamedJson, name: 'Gym pass' }
    const record = new W3cCredentialRecord({ credentialInstances: [{ credential: named as never }], tags: {} })
    expect(
      credentialExchangeSummary({ id: record.id, record, credentialJson: named, requestedClaims: [], generic: false })
        .name
    ).toBe('Gym pass')
  })
})

describe('several credentials answer', () => {
  test('each is listed with its details, nothing is chosen, and Share is off until one is tapped', async () => {
    setPrompt({ candidates: [club, library], choiceRequired: true })
    const tree = show()
    expect(tree.getByTestId(testIdWithKey('CredentialExchangeQueryChoose'))).toBeTruthy()
    expect(textOf(tree, 'CredentialExchangeQueryName-0')).toBe('Chess club membership')
    expect(textOf(tree, 'CredentialExchangeQueryName-1')).toBe('Library card credential')
    expect(tree.queryByTestId(testIdWithKey('CredentialExchangeQuerySelected'))).toBeNull()
    expect(shareDisabled(tree)).toBe(true)

    await press(tree, 'CredentialExchangeQueryShare')
    expect(mockRespond).not.toHaveBeenCalled()
  })

  test('Share sends the one tapped; tapping another moves the choice', async () => {
    setPrompt({ candidates: [club, library], choiceRequired: true })
    const tree = show()
    await press(tree, 'CredentialExchangeQueryCandidate-0')
    expect(
      tree.getByTestId(testIdWithKey('CredentialExchangeQueryCandidate-0')).props.accessibilityState
    ).toMatchObject({
      selected: true,
    })
    await press(tree, 'CredentialExchangeQueryCandidate-1')
    expect(
      tree.getByTestId(testIdWithKey('CredentialExchangeQueryCandidate-0')).props.accessibilityState
    ).toMatchObject({
      selected: false,
    })
    expect(shareDisabled(tree)).toBe(false)

    await press(tree, 'CredentialExchangeQueryShare')
    expect(mockRespond).toHaveBeenCalledWith(AGENT, QUERY_ID, true, 'rec-library')
  })
})

describe('a query naming only VerifiableCredential', () => {
  test('shows the one credential that would go out, and still asks for the choice', async () => {
    setPrompt({ candidates: [{ ...club, generic: true }], choiceRequired: true })
    const tree = show()
    expect(textOf(tree, 'CredentialExchangeQueryChoose')).toBe('CredentialExchangeQuery.ChooseAny')
    expect(textOf(tree, 'CredentialExchangeQueryName-0')).toBe('Chess club membership')
    expect(shareDisabled(tree)).toBe(true)

    await press(tree, 'CredentialExchangeQueryCandidate-0')
    await press(tree, 'CredentialExchangeQueryShare')
    expect(mockRespond).toHaveBeenCalledWith(AGENT, QUERY_ID, true, 'rec-club')
  })
})

describe('no credential answers', () => {
  test('the sheet says so, has no Share, and Close sends nothing', async () => {
    setPrompt({ candidates: [], choiceRequired: false })
    const tree = show()
    expect(textOf(tree, 'CredentialExchangeQueryNoMatch')).toBe('CredentialExchangeQuery.NoMatch')
    expect(tree.queryByTestId(testIdWithKey('CredentialExchangeQueryShare'))).toBeNull()
    await press(tree, 'CredentialExchangeQueryClose')
    expect(mockRespond).toHaveBeenCalledWith(AGENT, QUERY_ID, false, undefined)
  })
})

describe('Decline', () => {
  test.each([
    ['one credential', { candidates: [club], choiceRequired: false }],
    ['several, one tapped', { candidates: [club, library], choiceRequired: true }],
  ])('with %s, sends nothing and names no credential', async (_what, over) => {
    setPrompt(over)
    const tree = show()
    if (over.choiceRequired) await press(tree, 'CredentialExchangeQueryCandidate-1')
    await press(tree, 'CredentialExchangeQueryDecline')
    expect(mockRespond).toHaveBeenCalledTimes(1)
    expect(mockRespond).toHaveBeenCalledWith(AGENT, QUERY_ID, false, undefined)
  })
})
