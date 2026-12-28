/**
 * How far a relationship exchange has got, as data: the statuses a connection's flow moves through, the record the
 * flow store keeps of it, and what the progress dialog shows for it (its words, its bar, the wait on the other phone,
 * the confirmation, the two ways an exchange does not finish), with its timeouts as deadlines.
 *
 * Nothing here imports React, React Native or any UI, and nothing here starts a timer or reads a clock: every
 * function takes the time it is asked about (`now`, milliseconds since the epoch) and returns a new value.
 * `vrcFlowStore` (../witnessStatusStore.ts) keeps one {@link ExchangeFlowRecord} per connection through
 * {@link nextFlow}; the progress dialog's hook (../hooks/useVrcFlow.ts) keeps one {@link OverlayState} through
 * {@link nextOverlay}, and runs one timer, at {@link overlayDeadline}, that tells it the time has come.
 *
 * Moved here from the store and the hook, unchanged in what it shows and when.
 *
 * @module vrc/exchange/exchangeState
 */

/**
 * Where a connection's exchange stands:
 * - 'idle': No active flow
 * - 'connecting': DID exchange in progress
 * - 'discovering': (trust-task dialect) capability query sent, awaiting the
 *   peer's supportedTypes — one mediated round trip, so a real wait
 * - 'proposed': (trust-task dialect) relationship proposal sent, awaiting the
 *   peer's consent — another mediated round trip. Both exist so the progress
 *   dialog can move during waits that previously sat on 'preparing-offer' for
 *   20-30s with nothing to show (device logs 2026-08-26).
 * - 'witness-active': Witness verification in progress
 * - 'witness-fallback': Witness unavailable, falling back to direct issuance
 * - 'biometric-fallback': Biometric failed/cancelled, issuing without hardware attestation
 * - 'preparing-offer': Witness complete, preparing credential offer
 * - 'sharing-witness-record': (trust-task dialect) sending the counterparty our
 *   witness-record bundle for verification
 * - 'offer-sent': Credential offer sent by Issuer (overlay should clear on Inviter side)
 * - 'offer-received': Credential offer received by Holder (overlay should clear on Receiver side)
 */
export type VrcFlowStatus =
  | 'idle'
  | 'connecting'
  | 'discovering'
  | 'proposed'
  | 'witness-active'
  | 'witness-fallback'
  | 'biometric-fallback'
  | 'preparing-offer'
  | 'sharing-witness-record'
  | 'offer-sent'
  | 'offer-received'

/** Every status, in the order an exchange usually meets them. */
export const FLOW_STATUSES: readonly VrcFlowStatus[] = [
  'idle',
  'connecting',
  'discovering',
  'proposed',
  'preparing-offer',
  'biometric-fallback',
  'witness-active',
  'witness-fallback',
  'sharing-witness-record',
  'offer-sent',
  'offer-received',
]

/**
 * Which exchange dialect is driving a connection's flow — the overlay words
 * the same status machine differently for the Trust Task ceremony (no
 * "offers": a consent, a witness verification, a signed credential exchange,
 * a witness-record share) than for the legacy offer/accept flow.
 */
export type VrcFlowDialect = 'legacy' | 'trust-tasks'

/**
 * Why a flow was stood down without completing: declined (by either person),
 * cancelled (a withdrawn request, a dismissed error), or an error. A flow
 * cleared with none of these ended because it completed. The overlay reads it
 * so a decline never says "Relationship confirmed".
 */
export type VrcFlowEnd = 'declined' | 'cancelled' | 'error'

// ---------------------------------------------------------------------------------------------------------------
// What each status means

// The statuses in which this phone, not the other one, is doing the work.
const LOCAL_WORK_STATUSES: ReadonlySet<VrcFlowStatus> = new Set<VrcFlowStatus>([
  'preparing-offer',
  'biometric-fallback',
  'witness-active',
  'witness-fallback',
  'sharing-witness-record',
])

/** Whether, in this status, this phone (not the other one) is doing the work. */
export const isLocalWorkStatus = (status: VrcFlowStatus): boolean => LOCAL_WORK_STATUSES.has(status)

/**
 * Statuses that wait on a message from the other phone rather than on our
 * own work. A peer whose app is closed answers only when they open it, so a
 * timeout here means "still waiting", never "failed"; and the hard timeout
 * counts only our own work, not time spent here.
 */
const PEER_WAIT_STATUSES: ReadonlySet<VrcFlowStatus> = new Set<VrcFlowStatus>([
  'connecting',
  'discovering',
  'proposed',
  'offer-sent',
])
export const isPeerWaitStatus = (status: VrcFlowStatus): boolean => PEER_WAIT_STATUSES.has(status)

// Milestones: how far along the exchange each flow status represents. The
// same status can recur ('preparing-offer' runs before AND after the witness
// ceremony), so the overlay applies these monotonically — the bar only advances.
export const STATUS_PROGRESS: Readonly<Record<VrcFlowStatus, number>> = {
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
}
// The trailing contact-card beat sits past every send milestone.
export const RCARD_TRAILING_PROGRESS = 0.92

/** The bar's milestone for a status. */
export const progressForStatus = (status: VrcFlowStatus): number => STATUS_PROGRESS[status] ?? 0.15

/**
 * The milestone ladder, sorted — the bar creeps slowly toward (never past)
 * the next rung while the flow waits on protocol round trips, so a static
 * multi-second wait doesn't read as a hang.
 */
export const PROGRESS_MILESTONES: readonly number[] = [
  ...new Set([...Object.values(STATUS_PROGRESS), RCARD_TRAILING_PROGRESS, 1]),
].sort((a, b) => a - b)

/** With no new step for this long, a non-witnessed flow's own work has stalled. */
export const FLOW_TIMEOUT_MS_NON_WITNESSED = 60000
/** Witnessed flows need more time (attestation + witness round-trip). */
export const FLOW_TIMEOUT_MS_WITNESSED = 120000
/** Our own work, all steps together, took too long (a wait on the other phone does not count). */
export const FLOW_HARD_TIMEOUT_MS = 180000
// After the VRC exchange completes, the overlay lingers up to this long
// narrating the (best-effort, fire-and-forget) R-Card exchange, then clears
// regardless — the card finishing later still resolves the name in the
// background; the overlay must never be hostage to it.
export const RCARD_TRAILING_GRACE_MS = 30000

/** How long a step may go without a next one before the overlay says so. */
export const stallTimeoutMs = (witnessed: boolean): number =>
  witnessed ? FLOW_TIMEOUT_MS_WITNESSED : FLOW_TIMEOUT_MS_NON_WITNESSED

/**
 * The overlay's words for a flow status, as a locale key (`Chat.Flow`); the dialect and witnessing pick the wording.
 * A key, not text: the hook translates it at render, so the overlay follows the app's language.
 */
export function flowStatusKey(flowStatus: VrcFlowStatus, trustTasks: boolean, isWitnessed: boolean): string {
  switch (flowStatus) {
    case 'connecting':
      return 'Chat.Flow.Connecting'
    case 'witness-active':
      return trustTasks
        ? 'Chat.Flow.VerifyingWithWitness'
        : isWitnessed
          ? 'Chat.Flow.WitnessVerifying'
          : 'Chat.Flow.Reporting'
    case 'witness-fallback':
      return 'Chat.Flow.WitnessFallback'
    case 'biometric-fallback':
      return 'Chat.Flow.BiometricFallback'
    case 'discovering':
      return 'Chat.Flow.Discovering'
    case 'proposed':
      return 'Chat.Flow.Proposed'
    case 'preparing-offer':
      // Trust-task dialect: there is no "offer" — the first pass prepares
      // and signs our relationship credential (the biometric prompt lands
      // here); after the witness ceremony it is sent on the exchange.
      return trustTasks
        ? isWitnessed
          ? 'Chat.Flow.WitnessedSendingCredential'
          : 'Chat.Flow.PreparingCredential'
        : isWitnessed
          ? 'Chat.Flow.WitnessedPreparingOffer'
          : 'Chat.Flow.PreparingOffer'
    case 'sharing-witness-record':
      return 'Chat.Flow.SharingWitnessRecord'
    case 'offer-sent':
      return trustTasks ? 'Chat.Flow.WaitingForCredential' : 'Chat.Flow.WaitingForCounterparty'
    default:
      return 'Chat.Flow.InProgress'
  }
}

/** The overlay's words when it is not showing a status. */
export const OVERLAY_KEYS = {
  tookTooLong: 'Chat.Flow.TookTooLong',
  didNotComplete: 'Chat.Flow.DidNotComplete',
  exchangingCards: 'Chat.Flow.ExchangingCards',
} as const

// ---------------------------------------------------------------------------------------------------------------
// The store's record of one connection's flow

/**
 * What the flow store keeps for one connection. A field is set only once something set it: a record can carry a
 * dialect, an R-Card mark or how the last flow ended without a status (no flow under way).
 */
export interface ExchangeFlowRecord {
  /** The flow's status; absent when no flow is on record ('idle'). */
  readonly status?: VrcFlowStatus
  /** When the current status began (the waiting dialog says how long it has waited). */
  readonly since?: number
  /** Once witnessed, the flow stays witnessed until it is cleared. */
  readonly witnessed?: true
  /** This side received the other person's credential (bidirectional completion). */
  readonly offerReceived?: true
  /** This side delivered its own credential (bidirectional completion). */
  readonly offerSent?: true
  readonly dialect?: VrcFlowDialect
  // The inbound R-Card (the peer's contact card, what names them locally).
  // Tracked separately from the VRC completion flags above: the R-Card
  // is best-effort and never gates isExchangeComplete — the overlay only uses
  // this for a trailing "exchanging contact cards" beat after the VRC is done.
  readonly rcard?: 'pending' | 'complete'
  /** How the last flow ended, when it did not complete; forgotten when a new one starts. */
  readonly ended?: VrcFlowEnd
}

/**
 * What can happen to a connection's flow record:
 * - `status`: the exchange moved to `status`. Any status may follow any other (the code that runs the exchange moves
 *   it, statuses recur across passes, and the two dialects take different paths); the bar's monotonic milestones,
 *   not the record, keep the progress from going backwards. A status starts a new flow's record afresh in one way
 *   only: it forgets how the last one ended.
 * - `offer-received`: the other person's credential arrived without the status changing (during a witness flow).
 * - `rcard-pending`: their contact card is on its way. REFUSED once it has landed: a late duplicate does not
 *   make a stored card pending again.
 * - `rcard-complete`: their contact card is stored.
 * - `dialect`: which dialect drives the flow.
 * - `clear`: the flow is stood down; `ended` says why when it did not complete. Only `ended` survives it.
 */
export type ExchangeFlowEvent =
  | { type: 'status'; status: VrcFlowStatus; witnessed?: boolean }
  | { type: 'offer-received' }
  | { type: 'rcard-pending' }
  | { type: 'rcard-complete' }
  | { type: 'dialect'; dialect: VrcFlowDialect }
  | { type: 'clear'; ended?: VrcFlowEnd }

/** No record: no flow, nothing marked. */
export const NO_FLOW: ExchangeFlowRecord = Object.freeze({})

/** Whether a record holds nothing (the store keeps no entry for it). */
export const isEmptyFlow = (flow: ExchangeFlowRecord): boolean => Object.keys(flow).length === 0

/**
 * The record after `event`, at `now`. A refused event returns `flow` itself (the same object), so a caller can tell
 * that nothing happened; every accepted event returns a new record.
 */
export function nextFlow(flow: ExchangeFlowRecord, event: ExchangeFlowEvent, now: number): ExchangeFlowRecord {
  switch (event.type) {
    case 'status': {
      const { ended: _ended, ...rest } = flow
      return {
        ...rest,
        status: event.status,
        since: flow.status !== event.status ? now : flow.since,
        ...(event.witnessed || event.status === 'witness-active' ? { witnessed: true as const } : {}),
        // Bidirectional completion: once each way, for the rest of the flow.
        ...(event.status === 'offer-received' ? { offerReceived: true as const } : {}),
        ...(event.status === 'offer-sent' ? { offerSent: true as const } : {}),
      }
    }
    case 'offer-received':
      return { ...flow, offerReceived: true }
    case 'rcard-pending':
      if (flow.rcard === 'complete') return flow
      return { ...flow, rcard: 'pending' }
    case 'rcard-complete':
      return { ...flow, rcard: 'complete' }
    case 'dialect':
      return { ...flow, dialect: event.dialect }
    case 'clear':
      return event.ended ? { ended: event.ended } : NO_FLOW
  }
}

/**
 * Whether the bidirectional VRC exchange is complete: we have both sent AND received a credential. This handles
 * the parties receiving in different orders:
 * - Party A (scanner): sends first, receives second → ends at 'offer-received'
 * - Party B (QR display): receives first, sends second → ends at 'offer-sent'
 */
export const isExchangeComplete = (flow: ExchangeFlowRecord): boolean =>
  flow.offerReceived === true && flow.offerSent === true

// ---------------------------------------------------------------------------------------------------------------
// The progress dialog

/** What the progress dialog reads of a connection's flow, as the store has it now. */
export interface ExchangeFlowView {
  status: VrcFlowStatus
  witnessed: boolean
  trustTasks: boolean
  offerReceived: boolean
  exchangeComplete: boolean
  /** An inbound R-Card was expected and has not landed yet. */
  rcardPending: boolean
  ended?: VrcFlowEnd
}

/**
 * Whether a flow, as the store has it, shows the overlay. Not the overlay's timeline — its timers, a dismissed
 * wait, the trailing beat for the contact card — which {@link OverlayState} keeps.
 */
export function overlayShown(flow: Pick<ExchangeFlowView, 'status' | 'offerReceived' | 'exchangeComplete'>): boolean {
  // Clear overlay when:
  // - 'idle': No active flow
  // - 'offer-received': User has received an offer they can act on
  // - 'offer-sent' AND hasReceivedOffer: Bidirectional exchange complete
  //   (This handles the case where party receives first, sends second - e.g., QR displayer)
  // - isExchangeComplete: Both sent and received offers
  return !(
    flow.status === 'idle' ||
    flow.status === 'offer-received' ||
    (flow.status === 'offer-sent' && flow.offerReceived) ||
    flow.exchangeComplete
  )
}

/** What the dialog shows. */
export interface OverlayView {
  inProgress: boolean
  /** A locale key (`Chat.Flow`), or '' for no words. */
  statusKey: string
  timedOut: boolean
  /** A wait on the other phone outlasted the stall timeout: not a failure, their phone may be closed. */
  waitingOnPeer: boolean
  /** Milestone-driven bar target in [0, 1]. */
  progressFraction: number
  /** The flow just completed: the bar snaps to 100%. */
  progressComplete: boolean
  /** The success beat: the relationship is confirmed, the dialog waits for the person to go on. */
  confirmed: boolean
}

/** A deadline: when it falls due, and when it was set (two due at once go in the order they were set). */
export interface OverlayDeadline {
  at: number
  setAt: number
}

/** The stall deadline, with the timeout it was set for (witnessed or not, as the flow was when it was set). */
export interface StallDeadline extends OverlayDeadline {
  afterMs: number
}

/**
 * The dialog's state: what it shows, and what it keeps to decide what it shows next. Made by {@link openOverlay},
 * moved by {@link nextOverlay}.
 */
export interface OverlayState extends OverlayView {
  /** The status the user dismissed the waiting dialog at; the dialog stays hidden until the flow leaves it. */
  waitDismissedAt: VrcFlowStatus | null
  /** The status the dialog last saw: a new one ends any wait the user was told about. */
  lastStatus: VrcFlowStatus
  /** This showing of the dialog has started (a bar is running): the end of the flow is a success to confirm. */
  progressStarted: boolean
  /** The furthest milestone the bar has reached: it never moves back. */
  maxFraction: number
  /** When our own work began (the hard timeout); null while waiting on the other phone. */
  workStartedAt: number | null
  /** The stall deadline: a step that has had no next one by then is shown as stalled. */
  stall: StallDeadline | null
  /** The contact-card beat's deadline: the dialog stops waiting for the card then. */
  grace: OverlayDeadline | null
  /** The contact-card beat's grace has passed, in this showing. */
  graceExpired: boolean
  /** The last time the stall deadline found our own work stalled (the hook logs it). */
  lastStall: { status: VrcFlowStatus; afterMs: number; at: number } | null
}

/**
 * What can happen to the dialog:
 * - `check`: the store's flow changed (or the dialog asks what it is, when it opens). Always accepted.
 * - `tick`: time passed; whatever deadline is due by `now` falls due, in order. REFUSED when none is.
 * - `dismiss-timeout`: the person dismissed a timeout or failure (the hook then clears the flow).
 * - `dismiss-confirmation`: the person went on from the confirmation (the hook then clears the flow).
 * - `dismiss-waiting`: the person hid the waiting dialog, the flow kept. REFUSED unless `status` (the flow's, now)
 *   waits on the other phone.
 */
export type OverlayEvent =
  | { type: 'check'; flow: ExchangeFlowView }
  | { type: 'tick'; flow: ExchangeFlowView }
  | { type: 'dismiss-timeout' }
  | { type: 'dismiss-confirmation' }
  | { type: 'dismiss-waiting'; status: VrcFlowStatus }

const CLOSED: OverlayState = Object.freeze({
  inProgress: false,
  statusKey: '',
  timedOut: false,
  waitingOnPeer: false,
  progressFraction: 0,
  progressComplete: false,
  confirmed: false,
  waitDismissedAt: null,
  lastStatus: 'idle',
  progressStarted: false,
  maxFraction: 0,
  workStartedAt: null,
  stall: null,
  grace: null,
  graceExpired: false,
  lastStall: null,
})

/**
 * The dialog when it opens on a connection: the flow already under way shows in its first frame, with its words
 * and its milestone. With no flow (or none to show), the dialog is closed.
 */
export function openOverlay(flow?: ExchangeFlowView): OverlayState {
  if (!flow || !overlayShown(flow)) return CLOSED
  return {
    ...CLOSED,
    inProgress: true,
    statusKey: flowStatusKey(flow.status, flow.trustTasks, flow.witnessed),
    progressFraction: progressForStatus(flow.status),
  }
}

/** What the dialog shows, without what it keeps. */
export function overlayView(state: OverlayState): OverlayView {
  const { inProgress, statusKey, timedOut, waitingOnPeer, progressFraction, progressComplete, confirmed } = state
  return { inProgress, statusKey, timedOut, waitingOnPeer, progressFraction, progressComplete, confirmed }
}

/** Whether two views show the same. */
export function sameOverlayView(a: OverlayView, b: OverlayView): boolean {
  return (
    a.inProgress === b.inProgress &&
    a.statusKey === b.statusKey &&
    a.timedOut === b.timedOut &&
    a.waitingOnPeer === b.waitingOnPeer &&
    a.progressFraction === b.progressFraction &&
    a.progressComplete === b.progressComplete &&
    a.confirmed === b.confirmed
  )
}

/** Whether our own work, all of it since it began, has taken {@link FLOW_HARD_TIMEOUT_MS} or more by `now`. */
export function workTimedOut(state: Pick<OverlayState, 'workStartedAt'>, now: number): boolean {
  return state.workStartedAt !== null && now - state.workStartedAt >= FLOW_HARD_TIMEOUT_MS
}

/** Whether a deadline has fallen due by `now` (at it, not only after). */
export const isDue = (deadline: OverlayDeadline | null, now: number): boolean => deadline !== null && now >= deadline.at

/** Which of the dialog's deadlines are due by `now`, the first due first. */
export function expired(state: OverlayState, now: number): Array<'stall' | 'grace'> {
  const due: Array<{ which: 'stall' | 'grace'; deadline: OverlayDeadline }> = []
  if (state.stall && isDue(state.stall, now)) due.push({ which: 'stall', deadline: state.stall })
  if (state.grace && isDue(state.grace, now)) due.push({ which: 'grace', deadline: state.grace })
  return due
    .sort((a, b) => a.deadline.at - b.deadline.at || a.deadline.setAt - b.deadline.setAt)
    .map(({ which }) => which)
}

/** When the dialog next needs to be told the time (a `tick`), or undefined when nothing waits on the clock. */
export function overlayDeadline(state: OverlayState): number | undefined {
  const times = [state.stall?.at, state.grace?.at].filter((at): at is number => at !== undefined)
  return times.length ? Math.min(...times) : undefined
}

function sameDeadline(a: OverlayDeadline | null, b: OverlayDeadline | null): boolean {
  if (a === null || b === null) return a === b
  return a.at === b.at && a.setAt === b.setAt && (a as StallDeadline).afterMs === (b as StallDeadline).afterMs
}

function sameState(a: OverlayState, b: OverlayState): boolean {
  return (
    sameOverlayView(a, b) &&
    a.waitDismissedAt === b.waitDismissedAt &&
    a.lastStatus === b.lastStatus &&
    a.progressStarted === b.progressStarted &&
    a.maxFraction === b.maxFraction &&
    a.workStartedAt === b.workStartedAt &&
    sameDeadline(a.stall, b.stall) &&
    sameDeadline(a.grace, b.grace) &&
    a.graceExpired === b.graceExpired &&
    a.lastStall === b.lastStall
  )
}

/** The dialog as it was before this showing, apart from what stays on screen until the flow says otherwise. */
const RESET_SHOWING = {
  progressStarted: false,
  maxFraction: 0,
  workStartedAt: null,
  graceExpired: false,
} as const

/** The dialog after the store's flow is read, at `now`. */
function check(state: OverlayState, flow: ExchangeFlowView, now: number): OverlayState {
  let s: OverlayState = state
  const shown = overlayShown(flow)

  // The VRC exchange is done, but the peer's R-Card (their contact card —
  // what names them) may still be in flight: the overlay lingers with a
  // trailing beat, ending the moment the card lands or the grace passes.
  // Only within an overlay session already showing (progressStarted) —
  // a later R-Card event must not resurrect a dismissed overlay.
  const showRcardTrailing =
    !shown && flow.status !== 'idle' && s.progressStarted && flow.rcardPending && !s.graceExpired

  // A new status ends any wait the user was told about or dismissed.
  if (flow.status !== s.lastStatus) {
    s = {
      ...s,
      lastStatus: flow.status,
      waitingOnPeer: false,
      waitDismissedAt: s.waitDismissedAt !== flow.status ? null : s.waitDismissedAt,
    }
  }
  const peerWait = isPeerWaitStatus(flow.status)

  if (shown && peerWait && s.waitDismissedAt === flow.status) {
    // Dismissed while waiting on the other phone: stay hidden, keep the
    // flow, and arm no timer — nothing here can fail.
    return { ...s, stall: null, inProgress: false }
  }

  if (shown) {
    // A new overlay session never opens on the last one's confirmation.
    if (!s.progressStarted) s = { ...s, confirmed: false }
    if (peerWait) {
      // The hard timeout counts our own work only; a wait on a closed
      // phone can last hours and must not count against what follows.
      s = { ...s, workStartedAt: null }
    } else {
      if (!s.workStartedAt) s = { ...s, workStartedAt: now }
      if (workTimedOut(s, now)) {
        // The stall deadline already set stays set.
        return { ...s, inProgress: true, timedOut: true, statusKey: OVERLAY_KEYS.tookTooLong }
      }
    }
    // Advance the milestone bar — monotonically, since some statuses
    // recur across passes and the bar must never move backwards.
    const maxFraction = Math.max(s.maxFraction, progressForStatus(flow.status))
    s = {
      ...s,
      progressComplete: false,
      inProgress: true,
      statusKey: flowStatusKey(flow.status, flow.trustTasks, flow.witnessed),
      progressStarted: true,
      maxFraction,
      progressFraction: maxFraction,
    }
  } else if (showRcardTrailing) {
    // Trailing beat: VRC done, R-Card still in flight. Keep the overlay up
    // with honest wording; a one-shot grace deadline bounds the wait so a
    // lost card can never hang the dialog.
    const maxFraction = Math.max(s.maxFraction, RCARD_TRAILING_PROGRESS)
    s = {
      ...s,
      progressComplete: false,
      inProgress: true,
      timedOut: false, // the VRC part finished — a stale stall-timeout no longer applies
      statusKey: OVERLAY_KEYS.exchangingCards,
      maxFraction,
      progressFraction: maxFraction,
      grace: s.grace ?? { at: now + RCARD_TRAILING_GRACE_MS, setAt: now },
    }
  } else {
    // Flow completed — if bar was running, fill to 100% then clear
    s = { ...s, grace: null }
    // A flow stood down without completing — declined by either person,
    // cancelled, or an error (clearFlow's `ended`) — is never a success,
    // however far the bar had got: a decline read as "Relationship
    // confirmed", and stayed.
    if (flow.ended === 'error') {
      // The flow failed on this phone: a send the mailbox or the network refused, a delivery that could not
      // start. Said at once, with the words the stall timeout uses, instead of the overlay vanishing or the
      // "waiting for the other phone" card standing in for a message that never left (2026-11-21). Dismiss
      // clears it, as it clears the timeout.
      return {
        ...s,
        ...RESET_SHOWING,
        stall: null,
        confirmed: false,
        waitingOnPeer: false,
        waitDismissedAt: null,
        progressComplete: false,
        inProgress: true,
        timedOut: true,
        statusKey: OVERLAY_KEYS.didNotComplete,
      }
    }
    if (s.progressStarted && !flow.ended) {
      // Success beat: snap the bar to 100%, then hold with the confirmation
      // (Chat renders the wording + a way through to Contacts) so the dialog
      // does not simply vanish. A waiting dialog the user dismissed hid the
      // overlay; the success beat shows it again. No auto-dismiss: the
      // confirmation is the one moment the user is asked to act, and a timer
      // was yanking it away mid-reach (device 2026-08-29).
      s = { ...s, progressComplete: true, timedOut: false, statusKey: '', confirmed: true, inProgress: true }
    } else {
      s = {
        ...s,
        ...RESET_SHOWING,
        confirmed: false,
        waitingOnPeer: false,
        waitDismissedAt: null,
        inProgress: false,
        statusKey: '',
        progressFraction: 0,
        progressComplete: false,
        timedOut: false,
      }
    }
  }

  // Set the stall deadline for the step on screen: a later read of the flow sets it again from then.
  if (shown) {
    const afterMs = stallTimeoutMs(flow.witnessed)
    s = { ...s, stall: { at: now + afterMs, setAt: now, afterMs } }
  }
  return s
}

/** The stall deadline fell due, with the flow as the store has it now. */
function stallDue(state: OverlayState, flow: ExchangeFlowView, now: number): OverlayState {
  const stall = state.stall
  const s: OverlayState = { ...state, stall: null }
  if (!stall || !overlayShown(flow)) return s
  if (isPeerWaitStatus(flow.status)) {
    // Their phone has not answered yet. Nothing has failed and
    // nothing is resent (a resend would only tell the network we are
    // still trying); Chat says who we are waiting for.
    return { ...s, waitingOnPeer: true }
  }
  return {
    ...s,
    timedOut: true,
    statusKey: OVERLAY_KEYS.didNotComplete,
    lastStall: { status: flow.status, afterMs: stall.afterMs, at: now },
  }
}

/**
 * The dialog after `event`, at `now`. A refused event, or one that changes nothing, returns `state` itself (the
 * same object).
 */
export function nextOverlay(state: OverlayState, event: OverlayEvent, now: number): OverlayState {
  let next: OverlayState
  switch (event.type) {
    case 'check':
      next = check(state, event.flow, now)
      break
    case 'tick': {
      next = state
      // One deadline at a time: what falls due can set the other again (a read of the flow sets a new stall).
      for (let due = expired(next, now)[0]; due; due = expired(next, now)[0]) {
        next =
          due === 'stall'
            ? stallDue(next, event.flow, now)
            : check({ ...next, grace: null, graceExpired: true }, event.flow, now)
      }
      break
    }
    case 'dismiss-timeout':
      next = {
        ...state,
        ...RESET_SHOWING,
        grace: null,
        confirmed: false,
        timedOut: false,
        waitingOnPeer: false,
        waitDismissedAt: null,
        inProgress: false,
        statusKey: '',
        progressFraction: 0,
        progressComplete: false,
      }
      break
    case 'dismiss-confirmation':
      next = {
        ...state,
        ...RESET_SHOWING,
        confirmed: false,
        inProgress: false,
        statusKey: '',
        progressFraction: 0,
        progressComplete: false,
      }
      break
    case 'dismiss-waiting':
      if (!isPeerWaitStatus(event.status)) return state
      next = { ...state, waitDismissedAt: event.status, waitingOnPeer: false, inProgress: false }
      break
  }
  return sameState(state, next) ? state : next
}
