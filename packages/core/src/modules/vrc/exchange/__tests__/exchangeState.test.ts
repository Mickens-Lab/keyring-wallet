/**
 * @jest-environment node
 *
 * exchange/exchangeState.ts: the exchange's progress as data. Each event's transitions, the events it refuses (the
 * same object back), the deadlines at their boundary (due AT the deadline, with a control one millisecond inside),
 * and the values the progress dialog shows, against the constants the dialog has always used.
 *
 * It loads with React, React Native, the toast and i18n made to throw when anything loads them. CONTROL: under the
 * same mocks the hook (hooks/useVrcFlow.ts) does not load, so the throwing modules do bite.
 */
jest.mock('react', () => {
  throw new Error('react was loaded')
})
jest.mock('react-native', () => {
  throw new Error('react-native was loaded')
})
jest.mock('react-native-toast-message', () => {
  throw new Error('react-native-toast-message was loaded')
})
jest.mock('react-i18next', () => {
  throw new Error('react-i18next was loaded')
})

import {
  expired,
  FLOW_HARD_TIMEOUT_MS,
  FLOW_STATUSES,
  FLOW_TIMEOUT_MS_NON_WITNESSED,
  FLOW_TIMEOUT_MS_WITNESSED,
  flowStatusKey,
  isDue,
  isEmptyFlow,
  isExchangeComplete,
  isLocalWorkStatus,
  isPeerWaitStatus,
  nextFlow,
  nextOverlay,
  NO_FLOW,
  openOverlay,
  overlayDeadline,
  overlayShown,
  overlayView,
  PROGRESS_MILESTONES,
  progressForStatus,
  RCARD_TRAILING_GRACE_MS,
  RCARD_TRAILING_PROGRESS,
  stallTimeoutMs,
  STATUS_PROGRESS,
  workTimedOut,
  type ExchangeFlowView,
  type OverlayState,
  type VrcFlowStatus,
} from '../exchangeState'

const T0 = 1_700_000_000_000

/** A flow as the dialog reads it: under way, nothing marked, unless `over` says otherwise. */
const flow = (status: VrcFlowStatus, over: Partial<ExchangeFlowView> = {}): ExchangeFlowView => ({
  status,
  witnessed: false,
  trustTasks: false,
  offerReceived: false,
  exchangeComplete: false,
  rcardPending: false,
  ...over,
})

const check = (s: OverlayState, f: ExchangeFlowView, now: number) => nextOverlay(s, { type: 'check', flow: f }, now)
const tick = (s: OverlayState, f: ExchangeFlowView, now: number) => nextOverlay(s, { type: 'tick', flow: f }, now)

describe('loads without React, React Native or any UI', () => {
  test('CONTROL: the hook, which imports React, does not load under the same mocks', () => {
    expect(() =>
      jest.isolateModules(() => {
        require('../../hooks/useVrcFlow')
      })
    ).toThrow(/(react|react-native|react-i18next) was loaded/)
  })
})

describe('what each status means, as the dialog has always shown it', () => {
  test('the milestones are the ones the bar has always used', () => {
    expect(STATUS_PROGRESS).toEqual({
      idle: 0,
      connecting: 0.1,
      discovering: 0.18,
      proposed: 0.26,
      'preparing-offer': 0.35,
      'biometric-fallback': 0.35,
      'witness-active': 0.55,
      'witness-fallback': 0.55,
      'sharing-witness-record': 0.75,
      'offer-sent': 0.85,
      'offer-received': 0.9,
    })
    expect(RCARD_TRAILING_PROGRESS).toBe(0.92)
    expect(PROGRESS_MILESTONES).toEqual([0, 0.1, 0.18, 0.26, 0.35, 0.55, 0.75, 0.85, 0.9, 0.92, 1])
    for (const status of FLOW_STATUSES) expect(progressForStatus(status)).toBe(STATUS_PROGRESS[status])
    expect(new Set(FLOW_STATUSES).size).toBe(Object.keys(STATUS_PROGRESS).length)
  })

  test('the timeouts are the ones the dialog has always used', () => {
    expect(FLOW_TIMEOUT_MS_NON_WITNESSED).toBe(60000)
    expect(FLOW_TIMEOUT_MS_WITNESSED).toBe(120000)
    expect(FLOW_HARD_TIMEOUT_MS).toBe(180000)
    expect(RCARD_TRAILING_GRACE_MS).toBe(30000)
    expect(stallTimeoutMs(false)).toBe(60000)
    expect(stallTimeoutMs(true)).toBe(120000)
  })

  test('which statuses wait on the other phone, and which are this phone at work', () => {
    expect(FLOW_STATUSES.filter(isPeerWaitStatus)).toEqual(['connecting', 'discovering', 'proposed', 'offer-sent'])
    expect(FLOW_STATUSES.filter(isLocalWorkStatus)).toEqual([
      'preparing-offer',
      'biometric-fallback',
      'witness-active',
      'witness-fallback',
      'sharing-witness-record',
    ])
  })

  test.each([
    ['connecting', false, false, 'Chat.Flow.Connecting'],
    ['witness-active', true, false, 'Chat.Flow.VerifyingWithWitness'],
    ['witness-active', false, true, 'Chat.Flow.WitnessVerifying'],
    ['witness-active', false, false, 'Chat.Flow.Reporting'],
    ['preparing-offer', true, true, 'Chat.Flow.WitnessedSendingCredential'],
    ['preparing-offer', true, false, 'Chat.Flow.PreparingCredential'],
    ['preparing-offer', false, true, 'Chat.Flow.WitnessedPreparingOffer'],
    ['preparing-offer', false, false, 'Chat.Flow.PreparingOffer'],
    ['offer-sent', true, false, 'Chat.Flow.WaitingForCredential'],
    ['offer-sent', false, false, 'Chat.Flow.WaitingForCounterparty'],
    ['idle', false, false, 'Chat.Flow.InProgress'],
  ] as const)('%s (trust tasks %s, witnessed %s) reads %s', (status, trustTasks, witnessed, key) => {
    expect(flowStatusKey(status, trustTasks, witnessed)).toBe(key)
  })

  test('when the dialog shows a flow at all', () => {
    expect(overlayShown(flow('idle'))).toBe(false)
    expect(overlayShown(flow('offer-received'))).toBe(false)
    expect(overlayShown(flow('offer-sent'))).toBe(true)
    expect(overlayShown(flow('offer-sent', { offerReceived: true }))).toBe(false)
    expect(overlayShown(flow('preparing-offer', { exchangeComplete: true }))).toBe(false)
    expect(overlayShown(flow('preparing-offer'))).toBe(true)
  })
})

describe("the store's record of a flow (nextFlow)", () => {
  test('a status starts a record, with when it began; the same status again keeps that time', () => {
    const a = nextFlow(NO_FLOW, { type: 'status', status: 'connecting' }, T0)
    expect(a).toEqual({ status: 'connecting', since: T0 })
    const b = nextFlow(a, { type: 'status', status: 'connecting' }, T0 + 5)
    expect(b).not.toBe(a)
    expect(b.since).toBe(T0)
    expect(nextFlow(b, { type: 'status', status: 'proposed' }, T0 + 9).since).toBe(T0 + 9)
  })

  test('any status may follow any other', () => {
    for (const from of FLOW_STATUSES) {
      const start = nextFlow(NO_FLOW, { type: 'status', status: from }, T0)
      for (const to of FLOW_STATUSES) {
        const after = nextFlow(start, { type: 'status', status: to }, T0 + 1)
        expect(after).not.toBe(start)
        expect(after.status).toBe(to)
      }
    }
  })

  test('witnessed stays once set, and witness-active sets it', () => {
    const a = nextFlow(NO_FLOW, { type: 'status', status: 'preparing-offer', witnessed: true }, T0)
    expect(nextFlow(a, { type: 'status', status: 'offer-sent' }, T0).witnessed).toBe(true)
    expect(nextFlow(NO_FLOW, { type: 'status', status: 'witness-active' }, T0).witnessed).toBe(true)
    expect(nextFlow(NO_FLOW, { type: 'status', status: 'preparing-offer' }, T0).witnessed).toBeUndefined()
  })

  test('both ways delivered is a complete exchange, in either order', () => {
    const sentFirst = nextFlow(
      nextFlow(NO_FLOW, { type: 'status', status: 'offer-sent' }, T0),
      { type: 'status', status: 'offer-received' },
      T0
    )
    expect(isExchangeComplete(sentFirst)).toBe(true)
    const receivedFirst = nextFlow(
      nextFlow(NO_FLOW, { type: 'offer-received' }, T0),
      { type: 'status', status: 'offer-sent' },
      T0
    )
    expect(isExchangeComplete(receivedFirst)).toBe(true)
    // CONTROL: one way only is not.
    expect(isExchangeComplete(nextFlow(NO_FLOW, { type: 'status', status: 'offer-sent' }, T0))).toBe(false)
  })

  test('clear keeps only how the flow ended, and a new status forgets that', () => {
    let f = nextFlow(NO_FLOW, { type: 'dialect', dialect: 'trust-tasks' }, T0)
    f = nextFlow(f, { type: 'status', status: 'proposed', witnessed: true }, T0)
    f = nextFlow(f, { type: 'rcard-pending' }, T0)
    const declined = nextFlow(f, { type: 'clear', ended: 'declined' }, T0)
    expect(declined).toEqual({ ended: 'declined' })
    expect(nextFlow(declined, { type: 'status', status: 'connecting' }, T0)).toEqual({
      status: 'connecting',
      since: T0,
    })
    const completed = nextFlow(f, { type: 'clear' }, T0)
    expect(completed).toBe(NO_FLOW)
    expect(isEmptyFlow(completed)).toBe(true)
  })

  test('REFUSED: a contact card marked pending after it was stored (the same record back)', () => {
    const stored = nextFlow(NO_FLOW, { type: 'rcard-complete' }, T0)
    expect(nextFlow(stored, { type: 'rcard-pending' }, T0)).toBe(stored)
    // CONTROL: before it is stored, pending is taken.
    const pending = nextFlow(NO_FLOW, { type: 'rcard-pending' }, T0)
    expect(pending).toEqual({ rcard: 'pending' })
    expect(nextFlow(pending, { type: 'rcard-complete' }, T0)).toEqual({ rcard: 'complete' })
  })
})

describe('the progress dialog (nextOverlay)', () => {
  test('opens closed with no flow, and on a flow under way with its words and milestone', () => {
    expect(overlayView(openOverlay())).toEqual({
      inProgress: false,
      statusKey: '',
      timedOut: false,
      waitingOnPeer: false,
      progressFraction: 0,
      progressComplete: false,
      confirmed: false,
    })
    expect(openOverlay(flow('offer-received')).inProgress).toBe(false)
    const open = openOverlay(flow('witness-active', { witnessed: true }))
    expect(overlayView(open)).toMatchObject({
      inProgress: true,
      statusKey: 'Chat.Flow.WitnessVerifying',
      progressFraction: 0.55,
    })
    // Opened, not yet started: the bar's furthest milestone is the hook's to set on its first check.
    expect(open.progressStarted).toBe(false)
  })

  test('a step of our own shows, and sets the stall deadline from now', () => {
    const s = check(openOverlay(), flow('preparing-offer'), T0)
    expect(overlayView(s)).toMatchObject({
      inProgress: true,
      statusKey: 'Chat.Flow.PreparingOffer',
      progressFraction: 0.35,
      timedOut: false,
    })
    expect(s.stall).toEqual({ at: T0 + 60000, setAt: T0, afterMs: 60000 })
    expect(s.workStartedAt).toBe(T0)
    expect(overlayDeadline(s)).toBe(T0 + 60000)
    const witnessed = check(openOverlay(), flow('witness-active', { witnessed: true }), T0)
    expect(witnessed.stall?.at).toBe(T0 + 120000)
  })

  test('the stall deadline: not due one millisecond inside it, due at it', () => {
    const s = check(openOverlay(), flow('preparing-offer'), T0)
    const at = T0 + FLOW_TIMEOUT_MS_NON_WITNESSED
    // CONTROL: just inside.
    expect(isDue(s.stall, at - 1)).toBe(false)
    expect(expired(s, at - 1)).toEqual([])
    expect(tick(s, flow('preparing-offer'), at - 1)).toBe(s)
    // At the deadline.
    expect(isDue(s.stall, at)).toBe(true)
    expect(expired(s, at)).toEqual(['stall'])
    const due = tick(s, flow('preparing-offer'), at)
    expect(overlayView(due)).toMatchObject({ inProgress: true, timedOut: true, statusKey: 'Chat.Flow.DidNotComplete' })
    expect(due.stall).toBeNull()
    expect(due.lastStall).toEqual({ status: 'preparing-offer', afterMs: 60000, at })
  })

  test('a wait on the other phone that outlasts the stall deadline is waiting, never a failure', () => {
    for (const status of ['connecting', 'discovering', 'proposed', 'offer-sent'] as const) {
      const s = check(openOverlay(), flow(status), T0)
      expect(s.workStartedAt).toBeNull()
      expect(tick(s, flow(status), T0 + 59999)).toBe(s)
      const due = tick(s, flow(status), T0 + 60000)
      expect(overlayView(due)).toMatchObject({ inProgress: true, waitingOnPeer: true, timedOut: false })
      expect(due.lastStall).toBeNull()
    }
  })

  test('a new read of the flow sets the stall deadline again from then', () => {
    let s = check(openOverlay(), flow('connecting'), T0)
    s = check(s, flow('preparing-offer'), T0 + 50000)
    expect(s.stall?.at).toBe(T0 + 110000)
    expect(tick(s, flow('preparing-offer'), T0 + 109999)).toBe(s)
    expect(tick(s, flow('preparing-offer'), T0 + 110000).timedOut).toBe(true)
  })

  test('the hard timeout counts our own work: not at one millisecond inside it, at it', () => {
    const start = check(openOverlay(), flow('preparing-offer'), T0)
    expect(workTimedOut(start, T0 + FLOW_HARD_TIMEOUT_MS - 1)).toBe(false)
    expect(workTimedOut(start, T0 + FLOW_HARD_TIMEOUT_MS)).toBe(true)

    const inside = check(start, flow('witness-active'), T0 + FLOW_HARD_TIMEOUT_MS - 1)
    expect(inside.timedOut).toBe(false)
    expect(inside.statusKey).toBe('Chat.Flow.Reporting')

    const at = check(inside, flow('witness-active'), T0 + FLOW_HARD_TIMEOUT_MS)
    expect(overlayView(at)).toMatchObject({ inProgress: true, timedOut: true, statusKey: 'Chat.Flow.TookTooLong' })
    // The stall deadline set before stays set.
    expect(at.stall).toEqual(inside.stall)
  })

  test('a wait on the other phone does not count against the hard timeout', () => {
    let s = check(openOverlay(), flow('preparing-offer'), T0)
    s = check(s, flow('proposed'), T0 + 1000)
    expect(s.workStartedAt).toBeNull()
    s = check(s, flow('preparing-offer'), T0 + 10 * FLOW_HARD_TIMEOUT_MS)
    expect(s.timedOut).toBe(false)
    expect(s.workStartedAt).toBe(T0 + 10 * FLOW_HARD_TIMEOUT_MS)
  })

  test('the bar never moves back when a status recurs', () => {
    let s = check(openOverlay(), flow('preparing-offer'), T0)
    s = check(s, flow('witness-active'), T0 + 1)
    s = check(s, flow('preparing-offer'), T0 + 2)
    expect(s.progressFraction).toBe(0.55)
    expect(s.statusKey).toBe('Chat.Flow.PreparingOffer')
  })

  test('a completed exchange confirms, and the bar fills', () => {
    let s = check(openOverlay(), flow('connecting'), T0)
    s = check(s, flow('offer-received'), T0 + 1)
    expect(overlayView(s)).toMatchObject({
      inProgress: true,
      confirmed: true,
      progressComplete: true,
      timedOut: false,
      statusKey: '',
    })
    // CONTROL: a flow that ends with nothing having shown does not confirm.
    expect(check(openOverlay(), flow('offer-received'), T0).confirmed).toBe(false)
  })

  test('the contact-card beat: shown with its own words, until the card lands or the grace passes', () => {
    let s = check(openOverlay(), flow('connecting'), T0)
    s = check(s, flow('offer-received', { rcardPending: true }), T0 + 1000)
    expect(overlayView(s)).toMatchObject({
      inProgress: true,
      statusKey: 'Chat.Flow.ExchangingCards',
      progressFraction: RCARD_TRAILING_PROGRESS,
      confirmed: false,
    })
    expect(s.grace).toEqual({ at: T0 + 1000 + RCARD_TRAILING_GRACE_MS, setAt: T0 + 1000 })
    // Another read keeps the first grace deadline.
    s = check(s, flow('offer-received', { rcardPending: true }), T0 + 2000)
    expect(s.grace?.at).toBe(T0 + 1000 + RCARD_TRAILING_GRACE_MS)

    const graceAt = T0 + 1000 + RCARD_TRAILING_GRACE_MS
    // CONTROL: just inside the grace nothing is due, and the beat stays.
    const inside = tick(s, flow('offer-received', { rcardPending: true }), graceAt - 1)
    expect(inside).toBe(s)
    expect(inside.statusKey).toBe('Chat.Flow.ExchangingCards')
    const passed = tick(inside, flow('offer-received', { rcardPending: true }), graceAt)
    expect(overlayView(passed)).toMatchObject({ inProgress: true, confirmed: true, progressComplete: true })
    expect(passed.graceExpired).toBe(true)
    expect(passed.grace).toBeNull()

    // The card landing ends the beat at once.
    expect(check(s, flow('offer-received'), T0 + 3000).confirmed).toBe(true)
  })

  test('a flow that failed here says so at once; one declined or cancelled is not a success', () => {
    let s = check(openOverlay(), flow('preparing-offer'), T0)
    s = check(s, flow('witness-active'), T0 + 1)
    const failed = check(s, flow('idle', { ended: 'error' }), T0 + 2)
    expect(overlayView(failed)).toMatchObject({
      inProgress: true,
      timedOut: true,
      statusKey: 'Chat.Flow.DidNotComplete',
      confirmed: false,
      // The bar is left where it was.
      progressFraction: 0.55,
    })
    expect(failed.stall).toBeNull()
    expect(failed.progressStarted).toBe(false)

    for (const ended of ['declined', 'cancelled'] as const) {
      const stood = check(s, flow('idle', { ended }), T0 + 2)
      expect(overlayView(stood)).toMatchObject({ inProgress: false, confirmed: false, statusKey: '' })
    }
  })

  test('dismissing the wait hides it and arms nothing while the flow stays; the next step shows it again', () => {
    const waiting = tick(check(openOverlay(), flow('proposed'), T0), flow('proposed'), T0 + 60000)
    expect(waiting.waitingOnPeer).toBe(true)
    const hidden = nextOverlay(waiting, { type: 'dismiss-waiting', status: 'proposed' }, T0 + 60001)
    expect(overlayView(hidden)).toMatchObject({ inProgress: false, waitingOnPeer: false })
    expect(hidden.waitDismissedAt).toBe('proposed')

    const reread = check(hidden, flow('proposed'), T0 + 70000)
    expect(reread.inProgress).toBe(false)
    expect(reread.stall).toBeNull()
    expect(overlayDeadline(reread)).toBeUndefined()

    const moved = check(reread, flow('preparing-offer'), T0 + 80000)
    expect(overlayView(moved)).toMatchObject({ inProgress: true, statusKey: 'Chat.Flow.PreparingOffer' })
    expect(moved.waitDismissedAt).toBeNull()
  })

  test('REFUSED: dismissing the wait outside a wait on the other phone (the same state back)', () => {
    for (const status of FLOW_STATUSES.filter((s) => !isPeerWaitStatus(s))) {
      const s = check(openOverlay(), flow(status), T0)
      expect(nextOverlay(s, { type: 'dismiss-waiting', status }, T0 + 1)).toBe(s)
    }
  })

  test('REFUSED: a tick with nothing due, and a read that changes nothing (the same state back)', () => {
    expect(tick(openOverlay(), flow('idle'), T0)).toBe(openOverlay())
    const s = check(openOverlay(), flow('preparing-offer'), T0)
    expect(check(s, flow('preparing-offer'), T0)).toBe(s)
    // CONTROL: the same read later sets the stall deadline again, so it is a change.
    expect(check(s, flow('preparing-offer'), T0 + 1)).not.toBe(s)
  })

  test('dismissing a timeout clears what it showed and the contact-card deadline', () => {
    let s = check(openOverlay(), flow('connecting'), T0)
    s = check(s, flow('offer-received', { rcardPending: true }), T0 + 1)
    const dismissed = nextOverlay(s, { type: 'dismiss-timeout' }, T0 + 2)
    expect(overlayView(dismissed)).toEqual(overlayView(openOverlay()))
    expect(dismissed.grace).toBeNull()
    expect(dismissed.progressStarted).toBe(false)
  })

  test('going on from the confirmation closes the dialog', () => {
    let s = check(openOverlay(), flow('connecting'), T0)
    s = check(s, flow('offer-received'), T0 + 1)
    const closed = nextOverlay(s, { type: 'dismiss-confirmation' }, T0 + 2)
    expect(overlayView(closed)).toEqual(overlayView(openOverlay()))
    expect(closed.progressStarted).toBe(false)
  })

  test('two deadlines due at once fall due in the order they were set', () => {
    // A stall deadline set first, then (on another read) a contact-card grace due at the same moment.
    const both: OverlayState = {
      ...check(openOverlay(), flow('preparing-offer'), T0),
      grace: { at: T0 + 60000, setAt: T0 + 30000 },
    }
    expect(expired(both, T0 + 60000)).toEqual(['stall', 'grace'])
    expect(overlayDeadline(both)).toBe(T0 + 60000)
    const reversed: OverlayState = { ...both, grace: { at: T0 + 60000, setAt: T0 - 1 } }
    expect(expired(reversed, T0 + 60000)).toEqual(['grace', 'stall'])
  })
})
