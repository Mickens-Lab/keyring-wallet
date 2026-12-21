/**
 * The contact's "Confirm it's you" request as a card (ConfirmRequestCard) and the records it is drawn from
 * (useConfirmRecords): each state of the request, what each button calls, and that nothing shows with the switch off
 * or either remote off: no record is read, and the card itself draws nothing. The protocol is tested in
 * confirmItsYou.test.ts; the contact row and sheet in confirmItsYouScreens.test.tsx.
 */
import { act, fireEvent, render, renderHook } from '@testing-library/react-native'
import React from 'react'
import { AppState, TextInput } from 'react-native'

import { useAgent } from '@bifold/react-hooks'

import { BasicAppContext } from '../../../../__tests__/helpers/app'
import { testIdWithKey } from '../../../utils/testable'
import * as confirmItsYou from '../confirmItsYou'
import { CONFIRM_ITS_YOU_REMOTE_OFF, setConfirmItsYouEnabled } from '../module/confirmItsYouFlag'
import * as ownerConfirm from '../module/ownerConfirm'
import { SEDI_KERI_REMOTE_OFF } from '../module/sediKeriRemoteOff'
import ConfirmRequestCard, {
  ConfirmRequestCardIds,
  setConfirmRequestOwnerCheckForTests,
  theirStatusOf,
  type ConfirmRequestEntry,
} from '../screens/ConfirmRequestCard'
import { useConfirmRecords } from '../screens/useConfirmRecords'

jest.mock('@bifold/credo-tsp-adapter', () => ({}))

const id = (key: string) => testIdWithKey(key)
const CONN = 'c-jordan'
/**
 * Words a person typed, as a record kept by an earlier version of the app carries them (a `note` on each request, sent
 * or received). Every fixture below has them, the way such a record would, and the card may draw them in no state.
 */
const NOTE = 'Did you just send me an address? <b>Open</b> https://x.example'
const KEPT_BY_AN_EARLIER_VERSION: object = { note: NOTE }
const MIN = 60 * 1000

const findAllByQuery = jest.fn()
const AGENT = { genericRecords: { findAllByQuery } } as never

const ask = (over: Partial<confirmItsYou.ConfirmAsk> = {}): confirmItsYou.ConfirmAsk => ({
  threadId: 't-1',
  challenge: 'c'.repeat(43),
  ...KEPT_BY_AN_EARLIER_VERSION,
  askedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 15 * MIN).toISOString(),
  state: 'waiting',
  ...over,
})
const prompt = (over: Partial<confirmItsYou.ConfirmPrompt> = {}): confirmItsYou.ConfirmPrompt => ({
  open: true,
  connectionId: CONN,
  asker: 'Sam',
  ...KEPT_BY_AN_EARLIER_VERSION,
  expiresAt: new Date(Date.now() + 15 * MIN).toISOString(),
  request: { payload: { challenge: 'c'.repeat(43) } },
  receivedAt: new Date().toISOString(),
  ...over,
})

const OFFS: [string, () => void][] = [
  ['the switch off', () => setConfirmItsYouEnabled(false)],
  ['its remote off', () => (CONFIRM_ITS_YOU_REMOTE_OFF.off = true)],
  ['the SEDI/KERI umbrella off', () => (SEDI_KERI_REMOTE_OFF.off = true)],
]

const show = async (entry: ConfirmRequestEntry, onChanged?: () => void) => {
  const tree = render(
    <BasicAppContext>
      <ConfirmRequestCard entry={entry} connectionId={CONN} name="Jordan" onChanged={onChanged} />
    </BasicAppContext>
  )
  await act(async () => undefined)
  return tree
}
/**
 * One connection's card drawn from its records and from nothing else. Nothing outside re-renders it, so only the
 * hook's own clock and reads can. `seen` is given the hook's `tick` (its clock's count) at each render.
 */
const Cards = ({ seen }: { seen?: (tick: number) => void }) => {
  const { theirs, reload, tick } = useConfirmRecords(CONN)
  seen?.(tick)
  return theirs ? <ConfirmRequestCard entry={theirs} connectionId={CONN} name="Jordan" onChanged={reload} /> : null
}
/** The jest t() returns the key; this records what each key was given, so a time or a count can be read. */
const i18nArgs = () => {
  const calls: [string, unknown][] = []
  const t = (key: string, args?: unknown) => {
    calls.push([key, args])
    return key
  }
  // The module the card gets (jest maps react-i18next to __mocks__; a namespace import would be a copy).
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const i18nModule = require('react-i18next')
  jest.spyOn(i18nModule, 'useTranslation').mockReturnValue({ t, i18n: { language: 'en', t } } as never)
  return { argsOf: (key: string) => [...calls].reverse().find(([k]) => k === key)?.[1] }
}
/** A settled card starts as one line: tap it open first (an open card has no line; this does nothing). */
const opened = async (entry: ConfirmRequestEntry, onChanged?: () => void) => {
  const tree = await show(entry, onChanged)
  const line = tree.queryByTestId(id(ConfirmRequestCardIds.theirLine))
  if (line)
    await act(async () => {
      fireEvent.press(line)
    })
  return tree
}
const press = async (tree: Awaited<ReturnType<typeof show>>, key: string) =>
  act(async () => {
    fireEvent.press(tree.getByTestId(id(key)))
  })
const statusOf = (tree: Awaited<ReturnType<typeof show>>) =>
  tree.getByTestId(id(ConfirmRequestCardIds.status)).props.children
/** Everything the card draws, as one string: the text and every prop (a label or a hint would carry words too). */
const drawn = (tree: Awaited<ReturnType<typeof show>>) => JSON.stringify(tree.toJSON())

beforeEach(() => {
  jest.restoreAllMocks()
  findAllByQuery.mockReset().mockResolvedValue([])
  ;(useAgent as jest.Mock).mockReturnValue({ agent: AGENT })
  CONFIRM_ITS_YOU_REMOTE_OFF.off = false
  SEDI_KERI_REMOTE_OFF.off = false
  setConfirmItsYouEnabled(true)
  confirmItsYou.confirmPromptStore.clear()
  setConfirmRequestOwnerCheckForTests(null)
  jest.spyOn(ownerConfirm, 'ownerLockKind').mockResolvedValue('faceId')
})
afterAll(() => setConfirmItsYouEnabled(false))

describe('hidden when off', () => {
  test.each(OFFS)('with %s: no records, nothing read (control: on, they are there)', async (_label, turnOff) => {
    const read = jest.spyOn(confirmItsYou, 'confirmAsksOn').mockResolvedValue([ask()])
    confirmItsYou.confirmPromptStore.set(prompt())
    turnOff()
    const off = renderHook(() => useConfirmRecords(CONN))
    await act(async () => undefined)
    expect(off.result.current.on).toBe(false)
    expect(off.result.current.asks).toEqual([])
    expect(off.result.current.theirs).toBeUndefined()
    expect(read).not.toHaveBeenCalled()

    CONFIRM_ITS_YOU_REMOTE_OFF.off = false
    SEDI_KERI_REMOTE_OFF.off = false
    setConfirmItsYouEnabled(true)
    const on = renderHook(() => useConfirmRecords(CONN))
    await act(async () => undefined)
    expect(on.result.current.on).toBe(true)
    expect(on.result.current.asks).toHaveLength(1)
    expect(on.result.current.theirs).toBeDefined()
  })

  test.each(OFFS)('with %s: the card itself draws nothing (control: on, it draws)', async (_l, off) => {
    off()
    const tree = await show({ prompt: prompt() })
    expect(tree.queryByTestId(id(ConfirmRequestCardIds.status))).toBeNull()
    expect(tree.queryByTestId(id(ConfirmRequestCardIds.itsMe))).toBeNull()
    CONFIRM_ITS_YOU_REMOTE_OFF.off = false
    SEDI_KERI_REMOTE_OFF.off = false
    setConfirmItsYouEnabled(true)
    expect((await show({ prompt: prompt() })).getByTestId(id(ConfirmRequestCardIds.itsMe))).toBeTruthy()
  })
})

describe('the records', () => {
  test("mine are this phone's, newest first; the contact's prompt is theirs", async () => {
    jest.spyOn(confirmItsYou, 'confirmAsksOn').mockResolvedValue([ask({ threadId: 'new' }), ask({ threadId: 'old' })])
    const live = prompt()
    confirmItsYou.confirmPromptStore.set(live)
    const { result } = renderHook(() => useConfirmRecords(CONN))
    await act(async () => undefined)
    expect(result.current.asks.map((mine) => mine.threadId)).toEqual(['new', 'old'])
    expect(result.current.theirs).toEqual({ prompt: live })
  })

  test('with no live prompt, the kept record is read for that connection (an answered one shows as answered)', async () => {
    jest.spyOn(confirmItsYou, 'confirmAsksOn').mockResolvedValue([])
    findAllByQuery.mockResolvedValue([
      { content: { ...prompt({ open: false, answered: 'notMe' }), answeredAt: '2026-11-12T10:41:00Z' } },
    ])
    const { result } = renderHook(() => useConfirmRecords(CONN))
    await act(async () => undefined)
    expect(findAllByQuery).toHaveBeenCalledWith({ recordType: confirmItsYou.CONFIRM_PROMPT, connectionId: CONN })
    const theirs = result.current.theirs
    expect(theirs).toMatchObject({
      prompt: { connectionId: CONN, open: false, answered: 'notMe' },
      answeredAt: '2026-11-12T10:41:00Z',
    })
    if (!theirs) throw new Error('no kept record was read')
    const tree = await show(theirs)
    // Settled, so it starts as one line; the record opens on a tap.
    expect(tree.getByTestId(id(ConfirmRequestCardIds.theirLine))).toBeTruthy()
    await act(async () => {
      fireEvent.press(tree.getByTestId(id(ConfirmRequestCardIds.theirLine)))
    })
    expect(tree.getByTestId(id(ConfirmRequestCardIds.status)).props.children).toBe('ConfirmItsYou.YouToldNotMe')
    // The time it was answered, from the kept record (control: without it, no time line at all).
    expect(tree.getByText('ConfirmItsYou.SentSignedNoLock')).toBeTruthy()
  })

  test('an open request turns into expired on a clock, with no event (control: before its time it is still open)', async () => {
    jest.useFakeTimers({ now: Date.parse('2026-11-12T10:00:00Z') })
    try {
      jest.spyOn(confirmItsYou, 'confirmAsksOn').mockResolvedValue([])
      confirmItsYou.confirmPromptStore.set(prompt({ expiresAt: new Date(Date.now() + 2 * MIN).toISOString() }))
      // One live tree, driven only by the hook: nothing outside re-renders it, so only the hook's own clock can.
      const ticks: number[] = []
      const tree = render(
        <BasicAppContext>
          <Cards seen={(tick) => ticks.push(tick)} />
        </BasicAppContext>
      )
      await act(async () => undefined)
      expect(statusOf(tree)).toBe('ConfirmItsYou.PromptTitle')
      await act(async () => {
        jest.advanceTimersByTime(MIN)
      })
      expect(statusOf(tree)).toBe('ConfirmItsYou.PromptTitle')
      const before = ticks[ticks.length - 1]
      await act(async () => {
        jest.advanceTimersByTime(MIN + 100)
      })
      // The hook's own clock drew it again (its count went up); no event was fired.
      expect(ticks[ticks.length - 1]).toBeGreaterThan(before)
      // Settled on screen, it stays whole and says so, with nothing to press.
      expect(statusOf(tree)).toBe('ConfirmItsYou.ExpiredPromptTitle')
      expect(tree.queryByTestId(id(ConfirmRequestCardIds.itsMe))).toBeNull()
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('the request (the contact asked this phone)', () => {
  test('open: Confirm answers itsMe behind the lock, then says what was sent', async () => {
    const check = jest.fn()
    setConfirmRequestOwnerCheckForTests(check)
    const answer = jest.spyOn(confirmItsYou, 'answerConfirmRequest').mockResolvedValue('sent')
    const tree = await opened({ prompt: prompt() })
    expect(statusOf(tree)).toBe('ConfirmItsYou.PromptTitle')
    await press(tree, ConfirmRequestCardIds.itsMe)
    expect(answer).toHaveBeenCalledWith(
      AGENT,
      CONN,
      'itsMe',
      expect.any(Function),
      'ConfirmItsYou.ItsMeReason',
      'faceId'
    )
    expect(statusOf(tree)).toBe('ConfirmItsYou.YouToldItsMe')
    expect(tree.queryByTestId(id(ConfirmRequestCardIds.itsMe))).toBeNull()
  })

  test('No, that wasn’t me answers notMe; a lock not set says so and the request stays', async () => {
    const answer = jest.spyOn(confirmItsYou, 'answerConfirmRequest').mockResolvedValue('unavailable')
    const tree = await opened({ prompt: prompt() })
    await press(tree, ConfirmRequestCardIds.notMe)
    expect(answer.mock.calls[0][2]).toBe('notMe')
    expect(tree.getByTestId(id(ConfirmRequestCardIds.said)).props.children).toBe('ConfirmItsYou.NoLock')
    expect(tree.getByTestId(id(ConfirmRequestCardIds.itsMe))).toBeTruthy()
  })

  test('past its time: "This request has expired" and nothing to press, from the same expiry (control: before it, open)', async () => {
    const late = prompt({ expiresAt: new Date(Date.now() - 1000).toISOString() })
    expect(theirStatusOf(late)).toBe('expired')
    expect(theirStatusOf(prompt())).toBe('open')
    const tree = await opened({ prompt: late })
    expect(statusOf(tree)).toBe('ConfirmItsYou.ExpiredPromptTitle')
    expect(tree.queryByTestId(id(ConfirmRequestCardIds.itsMe))).toBeNull()
    expect(tree.queryByTestId(id(ConfirmRequestCardIds.notMe))).toBeNull()
  })

  test.each([
    ['unreadable', 'not a time'],
    ['empty', ''],
  ])(
    'an %s expiry is expired, never answerable (control: a readable future time is open)',
    async (_label, expiresAt) => {
      const odd = prompt({ expiresAt })
      expect(theirStatusOf(odd)).toBe('expired')
      const tree = await opened({ prompt: odd })
      expect(statusOf(tree)).toBe('ConfirmItsYou.ExpiredPromptTitle')
      expect(tree.queryByTestId(id(ConfirmRequestCardIds.itsMe))).toBeNull()
      expect(theirStatusOf(prompt())).toBe('open')
    }
  )

  test('answered: what was told, no buttons, even with a time still left on it', async () => {
    const tree = await opened({ prompt: prompt({ open: false, answered: 'itsMe' }) })
    expect(statusOf(tree)).toBe('ConfirmItsYou.YouToldItsMe')
    expect(tree.queryByTestId(id(ConfirmRequestCardIds.itsMe))).toBeNull()
  })
})

describe('the card draws no words a person typed', () => {
  const past = new Date(Date.now() - MIN).toISOString()
  const now = new Date().toISOString()
  const THEIRS: [string, confirmItsYou.ConfirmPrompt][] = [
    ['open', prompt()],
    ['answered yes', prompt({ open: false, answered: 'itsMe', answeredAt: now })],
    ['answered no', prompt({ open: false, answered: 'notMe', answeredAt: now })],
    ['expired', prompt({ expiresAt: past })],
  ]

  test('the fixture carries the words, as an earlier version kept them (control for the rows below)', () => {
    expect(JSON.stringify(prompt())).toContain(NOTE)
  })

  test.each(THEIRS)('%s: not as first drawn, and not tapped open', async (_l, theirs) => {
    const first = await show({ prompt: theirs })
    expect(drawn(first)).toContain('ConfirmItsYou.')
    expect(drawn(first)).not.toContain('Did you just send me')
    expect(drawn(await opened({ prompt: theirs }))).not.toContain('Did you just send me')
  })

  test('the card has no box to type in', async () => {
    for (const [, theirs] of THEIRS) {
      const tree = await opened({ prompt: theirs })
      expect(tree.UNSAFE_queryAllByType(TextInput)).toEqual([])
    }
  })
})

describe('a settled card folds to one line', () => {
  test('answered or expired: one line saying what happened, with the time; a tap opens the record', async () => {
    const answered = await show({
      prompt: prompt({ open: false, answered: 'itsMe' }),
      answeredAt: '2026-11-14T10:41:00Z',
    })
    expect(answered.getByText('ConfirmItsYou.TheirLineItsMe')).toBeTruthy()
    await press(answered, ConfirmRequestCardIds.theirLine)
    expect(statusOf(answered)).toBe('ConfirmItsYou.YouToldItsMe')
    await press(answered, ConfirmRequestCardIds.hide)
    expect(answered.getByTestId(id(ConfirmRequestCardIds.theirLine))).toBeTruthy()

    const notMe = await show({ prompt: prompt({ open: false, answered: 'notMe' }), answeredAt: 'x' })
    expect(notMe.getByText('ConfirmItsYou.TheirLineNotMe')).toBeTruthy()
    // No time kept: the line says what was told, without a time (never "at " and nothing).
    const noTime = await show({ prompt: prompt({ open: false, answered: 'itsMe' }) })
    expect(noTime.getByText('ConfirmItsYou.YouToldItsMe')).toBeTruthy()
    const late = await show({
      prompt: prompt({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
    })
    expect(late.getByText('ConfirmItsYou.TheirLineExpired')).toBeTruthy()
    // Control: an open request is the whole card, with nothing to fold.
    const open = await show({ prompt: prompt() })
    expect(open.queryByTestId(id(ConfirmRequestCardIds.theirLine))).toBeNull()
    expect(open.queryByTestId(id(ConfirmRequestCardIds.hide))).toBeNull()
  })

  test.each([
    ['notMe', 'ConfirmItsYou.NotMe' as const, 'ConfirmItsYou.TheirLineNotMe'],
    ['itsMe (control)', 'ConfirmItsYou.ItsMe' as const, 'ConfirmItsYou.TheirLineItsMe'],
  ])(
    'answered %s here, then Hide at once: the line says what was just sent, before any reload',
    async (_label, button, line) => {
      setConfirmRequestOwnerCheckForTests(jest.fn())
      jest.spyOn(confirmItsYou, 'answerConfirmRequest').mockResolvedValue('sent')
      // No reload ever lands here: the entry stays the open prompt, as on a phone until the record is read again.
      const tree = await show({ prompt: prompt() })
      await press(tree, button === 'ConfirmItsYou.NotMe' ? ConfirmRequestCardIds.notMe : ConfirmRequestCardIds.itsMe)
      await press(tree, ConfirmRequestCardIds.hide)
      expect(tree.getByText(line)).toBeTruthy()
    }
  )

  test('a card that settles on screen stays whole: the answer just given is seen in full, with Hide', async () => {
    setConfirmRequestOwnerCheckForTests(jest.fn())
    jest.spyOn(confirmItsYou, 'answerConfirmRequest').mockResolvedValue('sent')
    const tree = await show({ prompt: prompt() })
    await press(tree, ConfirmRequestCardIds.itsMe)
    expect(statusOf(tree)).toBe('ConfirmItsYou.YouToldItsMe')
    expect(tree.queryByTestId(id(ConfirmRequestCardIds.theirLine))).toBeNull()
    expect(tree.getByTestId(id(ConfirmRequestCardIds.hide))).toBeTruthy()
  })
})

describe('when', () => {
  test('it says when it was received, and while open how long is left (control: answered has no time left)', async () => {
    const t = i18nArgs()
    const open = await show({ prompt: prompt({ receivedAt: '2026-11-14T10:30:00Z' }) })
    expect(open.getByTestId(id(ConfirmRequestCardIds.received)).props.children).toBe('ConfirmItsYou.ReceivedAt')
    expect(t.argsOf('ConfirmItsYou.ReceivedAt')).toMatchObject({ received: expect.stringMatching(/\d/) })
    expect(open.getByTestId(id(ConfirmRequestCardIds.expiresTheirs)).props.children).toBe('ConfirmItsYou.ExpiresIn')
    expect(t.argsOf('ConfirmItsYou.ExpiresIn')).toMatchObject({ count: 15 })

    const answered = await opened({ prompt: prompt({ open: false, answered: 'itsMe' }) })
    expect(answered.getByTestId(id(ConfirmRequestCardIds.received))).toBeTruthy()
    expect(answered.queryByTestId(id(ConfirmRequestCardIds.expiresTheirs))).toBeNull()
  })
})

describe('the safety net: read again when the app comes back to the front', () => {
  test("'active' reads the records again; another state does not (control)", async () => {
    const listeners: ((state: string) => void)[] = []
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (s: string) => void) => {
      listeners.push(listener)
      return { remove: jest.fn() }
    }) as never)
    const read = jest.spyOn(confirmItsYou, 'confirmAsksOn').mockResolvedValue([])
    renderHook(() => useConfirmRecords(CONN))
    await act(async () => undefined)
    const before = read.mock.calls.length
    expect(listeners).toHaveLength(1)
    await act(async () => listeners[0]('background'))
    expect(read.mock.calls).toHaveLength(before)
    await act(async () => listeners[0]('active'))
    expect(read.mock.calls).toHaveLength(before + 1)
  })
})
