/**
 * How far a relationship exchange has got on this phone, for the screen that shows it: the status words, the
 * progress bar's target, the wait on the other phone, the confirmation, and the two ways an exchange does not
 * finish. Reads `vrcFlowStore`; holds only what belongs to one showing of it (its timers, a dismissed wait).
 *
 * @module vrc/hooks/useVrcFlow
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { vrcFlowStore, type VrcFlowStatus } from '../witnessStatusStore'

/**
 * Hook to detect VRC exchange flow status for loading overlay.
 *
 * Returns:
 * - inProgress: true if overlay should be shown
 * - statusText: text to display in overlay
 * - timedOut: true if the flow timed out (overlay should show error state)
 * - onDismissTimeout: callback to dismiss the timeout error and clear the flow
 *
 * Flow: connect → did peer → witness exchange (if applicable) → offer received
 * Overlay clears when credential offer is received so user can accept.
 * Shows a timeout error with dismiss option if the flow stalls for 60s (non-witnessed)
 * or 120s (witnessed).
 */
export interface VrcFlowOverlayState {
  inProgress: boolean
  statusText: string
  timedOut: boolean
  /**
   * Milestone-driven progress target in [0, 1] — non-zero when the bar should
   * be shown. Advances with the flow's actual status transitions (monotonic:
   * it never moves backwards) rather than animating a fixed timeout duration.
   */
  progressFraction: number
  /** True when the flow just completed — bar should snap to 100% before overlay clears. */
  progressComplete: boolean
  /**
   * True for a short beat after a SUCCESSFUL exchange: the dialog stays up to
   * say the relationship is confirmed and the contact is now in Contacts,
   * rather than just vanishing and leaving the user wondering.
   */
  confirmed: boolean
  /**
   * True once a wait on the OTHER phone has outlasted the flow timeout. That
   * is not a failure: their phone may simply be closed, and the exchange
   * finishes when they open Keyring and answer. Chat says so instead of
   * declaring the exchange failed.
   */
  waitingOnPeer: boolean
  onDismissTimeout: () => void
  /** Dismiss the confirmation beat early (e.g. the user tapped through). */
  onDismissConfirmation: () => void
  /**
   * Hide the waiting dialog without ending the flow: it comes back when the
   * other phone moves the exchange on.
   */
  onDismissWaiting: () => void
}

// Milestones: how far along the exchange each flow status represents. The
// same status can recur ('preparing-offer' runs before AND after the witness
// ceremony), so the hook applies these monotonically — the bar only advances.
const STATUS_PROGRESS: Record<VrcFlowStatus, number> = {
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
const RCARD_TRAILING_PROGRESS = 0.92

/**
 * The milestone ladder, sorted — the bar creeps slowly toward (never past)
 * the next rung while the flow waits on protocol round trips, so a static
 * multi-second wait doesn't read as a hang.
 */
export const PROGRESS_MILESTONES: readonly number[] = [
  ...new Set([...Object.values(STATUS_PROGRESS), RCARD_TRAILING_PROGRESS, 1]),
].sort((a, b) => a - b)

export const FLOW_TIMEOUT_MS_NON_WITNESSED = 60000
export const FLOW_TIMEOUT_MS_WITNESSED = 120000
export const FLOW_HARD_TIMEOUT_MS = 180000
// After the VRC exchange completes, the overlay lingers up to this long
// narrating the (best-effort, fire-and-forget) R-Card exchange, then clears
// regardless — the card finishing later still resolves the name in the
// background; the overlay must never be hostage to it.
export const RCARD_TRAILING_GRACE_MS = 30000
// How long the success beat stays up before the dialog clears itself.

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

/**
 * Whether a connection's flow, as the store has it, shows the overlay. Not
 * the overlay's timeline — its timers, a dismissed wait, the trailing beat for
 * the contact card — which `useVrcFlowInProgress` keeps.
 */
export function flowOverlayShown(connectionId: string): boolean {
  const flowStatus = vrcFlowStore.getStatus(connectionId)
  // Clear overlay when:
  // - 'idle': No active flow
  // - 'offer-received': User has received an offer they can act on
  // - 'offer-sent' AND hasReceivedOffer: Bidirectional exchange complete
  //   (This handles the case where party receives first, sends second - e.g., QR displayer)
  // - isExchangeComplete: Both sent and received offers
  return !(
    flowStatus === 'idle' ||
    flowStatus === 'offer-received' ||
    (flowStatus === 'offer-sent' && vrcFlowStore.hasReceivedOfferFlag(connectionId)) ||
    vrcFlowStore.isExchangeComplete(connectionId)
  )
}

/**
 * What the overlay shows for a connection the moment a screen opens on it: the
 * flow already under way is there in the first frame. Read in render; an
 * effect used to set it after the screen had painted without it (UI-smoothness
 * plan, Phase 4).
 */
function overlayAtOpen(connectionId: string): { shown: boolean; statusKey: string; fraction: number } {
  if (!connectionId || !flowOverlayShown(connectionId)) return { shown: false, statusKey: '', fraction: 0 }
  const flowStatus = vrcFlowStore.getStatus(connectionId)
  return {
    shown: true,
    statusKey: flowStatusKey(
      flowStatus,
      vrcFlowStore.getDialect(connectionId) === 'trust-tasks',
      vrcFlowStore.isWitnessedFlow(connectionId)
    ),
    fraction: STATUS_PROGRESS[flowStatus] ?? 0.15,
  }
}

export const useVrcFlowInProgress = (connectionId: string): VrcFlowOverlayState => {
  // At mount, and when another connection opens in the same screen: the flow under way is in the first frame; the
  // effect below keeps it from there.
  const [atOpen, setAtOpen] = useState(() => ({ connectionId, ...overlayAtOpen(connectionId) }))
  const [inProgress, setInProgress] = useState(atOpen.shown)
  const { t } = useTranslation()
  // A locale key (Chat.Flow), translated when returned, so the overlay follows the app's language.
  const [statusKey, setStatusKey] = useState(atOpen.statusKey)
  const [timedOut, setTimedOut] = useState(false)
  const [waitingOnPeer, setWaitingOnPeer] = useState(false)
  // The status the user dismissed the waiting dialog at; the dialog stays
  // hidden until the flow leaves it.
  const waitDismissedAtRef = useRef<VrcFlowStatus | null>(null)
  const lastStatusRef = useRef<VrcFlowStatus>('idle')
  const [progressFraction, setProgressFraction] = useState(atOpen.fraction)
  const [progressComplete, setProgressComplete] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  // Chat is not remounted when another conversation opens in it (a notification, Contacts: navigating to it updates
  // its params), so the last connection's overlay would show over the new one for a frame. Seeded again for the new
  // connection, in render, before anything paints (React applies these before committing).
  if (atOpen.connectionId !== connectionId) {
    const next = { connectionId, ...overlayAtOpen(connectionId) }
    setAtOpen(next)
    setInProgress(next.shown)
    setStatusKey(next.statusKey)
    setProgressFraction(next.fraction)
    setProgressComplete(false)
    setConfirmed(false)
    setTimedOut(false)
    setWaitingOnPeer(false)
  }
  const confirmTimerRef = useRef<NodeJS.Timeout | null>(null)
  const progressStartedRef = useRef(false)
  const maxFractionRef = useRef(0)
  const flowStartedAtRef = useRef<number | null>(null)
  const completionTimerRef = useRef<NodeJS.Timeout | null>(null)
  const rcardGraceTimerRef = useRef<NodeJS.Timeout | null>(null)
  const rcardGraceExpiredRef = useRef(false)

  const onDismissTimeout = useCallback(() => {
    if (!connectionId) return
    if (completionTimerRef.current) {
      clearTimeout(completionTimerRef.current)
      completionTimerRef.current = null
    }
    if (rcardGraceTimerRef.current) {
      clearTimeout(rcardGraceTimerRef.current)
      rcardGraceTimerRef.current = null
    }
    if (confirmTimerRef.current) {
      clearTimeout(confirmTimerRef.current)
      confirmTimerRef.current = null
    }
    setConfirmed(false)
    rcardGraceExpiredRef.current = false
    setTimedOut(false)
    setWaitingOnPeer(false)
    waitDismissedAtRef.current = null
    setInProgress(false)
    setStatusKey('')
    setProgressFraction(0)
    setProgressComplete(false)
    progressStartedRef.current = false
    maxFractionRef.current = 0
    flowStartedAtRef.current = null
    vrcFlowStore.clearFlow(connectionId)
  }, [connectionId])

  useEffect(() => {
    if (!connectionId) {
      setInProgress(false)
      setStatusKey('')
      setTimedOut(false)
      flowStartedAtRef.current = null
      return
    }

    let timeoutId: NodeJS.Timeout | null = null

    const checkStatus = () => {
      const flowStatus = vrcFlowStore.getStatus(connectionId)
      const isWitnessed = vrcFlowStore.isWitnessedFlow(connectionId)
      const shouldShowOverlay = flowOverlayShown(connectionId)
      const shouldClearOverlay = !shouldShowOverlay

      // The VRC exchange is done, but the peer's R-Card (their contact card —
      // what names them) may still be in flight: the overlay lingers with a
      // trailing beat, ending the moment the card lands or the grace passes.
      // Only within an overlay session already showing (progressStartedRef) —
      // a later R-Card event must not resurrect a dismissed overlay.
      const showRcardTrailing =
        shouldClearOverlay &&
        flowStatus !== 'idle' &&
        progressStartedRef.current &&
        vrcFlowStore.isRcardReceivePending(connectionId) &&
        !rcardGraceExpiredRef.current

      // A new status ends any wait the user was told about or dismissed.
      if (flowStatus !== lastStatusRef.current) {
        lastStatusRef.current = flowStatus
        setWaitingOnPeer(false)
        if (waitDismissedAtRef.current !== flowStatus) waitDismissedAtRef.current = null
      }
      const peerWait = isPeerWaitStatus(flowStatus)

      if (shouldShowOverlay && peerWait && waitDismissedAtRef.current === flowStatus) {
        // Dismissed while waiting on the other phone: stay hidden, keep the
        // flow, and arm no timer — nothing here can fail.
        if (timeoutId) clearTimeout(timeoutId)
        setInProgress(false)
        return
      }

      if (shouldShowOverlay) {
        // A new overlay session never opens on the last one's confirmation.
        if (!progressStartedRef.current) setConfirmed(false)
        if (peerWait) {
          // The hard timeout counts our own work only; a wait on a closed
          // phone can last hours and must not count against what follows.
          flowStartedAtRef.current = null
        } else {
          if (!flowStartedAtRef.current) {
            flowStartedAtRef.current = Date.now()
          }

          const elapsedMs = Date.now() - flowStartedAtRef.current
          if (elapsedMs >= FLOW_HARD_TIMEOUT_MS) {
            setInProgress(true)
            setTimedOut(true)
            setStatusKey('Chat.Flow.TookTooLong')
            return
          }
        }

        // Cancel any pending completion animation
        if (completionTimerRef.current) {
          clearTimeout(completionTimerRef.current)
          completionTimerRef.current = null
        }
        setProgressComplete(false)
        setInProgress(true)

        setStatusKey(flowStatusKey(flowStatus, vrcFlowStore.getDialect(connectionId) === 'trust-tasks', isWitnessed))

        // Advance the milestone bar — monotonically, since some statuses
        // recur across passes and the bar must never move backwards.
        progressStartedRef.current = true
        maxFractionRef.current = Math.max(maxFractionRef.current, STATUS_PROGRESS[flowStatus] ?? 0.15)
        setProgressFraction(maxFractionRef.current)
      } else if (showRcardTrailing) {
        // Trailing beat: VRC done, R-Card still in flight. Keep the overlay up
        // with honest wording; a one-shot grace timer bounds the wait so a
        // lost card can never hang the dialog.
        if (completionTimerRef.current) {
          clearTimeout(completionTimerRef.current)
          completionTimerRef.current = null
        }
        setProgressComplete(false)
        setInProgress(true)
        setTimedOut(false) // the VRC part finished — a stale stall-timeout no longer applies
        setStatusKey('Chat.Flow.ExchangingCards')
        maxFractionRef.current = Math.max(maxFractionRef.current, RCARD_TRAILING_PROGRESS)
        setProgressFraction(maxFractionRef.current)
        if (!rcardGraceTimerRef.current) {
          rcardGraceTimerRef.current = setTimeout(() => {
            rcardGraceTimerRef.current = null
            rcardGraceExpiredRef.current = true
            checkStatus()
          }, RCARD_TRAILING_GRACE_MS)
        }
      } else {
        // Flow completed — if bar was running, fill to 100% then clear
        if (rcardGraceTimerRef.current) {
          clearTimeout(rcardGraceTimerRef.current)
          rcardGraceTimerRef.current = null
        }
        // A flow stood down without completing — declined by either person,
        // cancelled, or an error (clearFlow's `ended`) — is never a success,
        // however far the bar had got: a decline read as "Relationship
        // confirmed", and stayed (UI-smoothness plan, Phase 0).
        const ended = vrcFlowStore.flowEndedWith(connectionId)
        if (ended === 'error') {
          // The flow failed on this phone: a send the mailbox or the network refused, a delivery that could not
          // start. Said at once, with the words the stall timeout uses, instead of the overlay vanishing or the
          // "waiting for the other phone" card standing in for a message that never left (2026-11-21). Dismiss
          // clears it, as it clears the timeout.
          if (timeoutId) clearTimeout(timeoutId)
          if (completionTimerRef.current) {
            clearTimeout(completionTimerRef.current)
            completionTimerRef.current = null
          }
          setConfirmed(false)
          setWaitingOnPeer(false)
          waitDismissedAtRef.current = null
          setProgressComplete(false)
          setInProgress(true)
          setTimedOut(true)
          setStatusKey('Chat.Flow.DidNotComplete')
          progressStartedRef.current = false
          maxFractionRef.current = 0
          flowStartedAtRef.current = null
          rcardGraceExpiredRef.current = false
          return
        }
        if (progressStartedRef.current && !ended) {
          // Success beat: snap the bar to 100%, then hold briefly with the
          // confirmation (Chat renders the wording + a way through to
          // Contacts) so the dialog does not simply vanish.
          setProgressComplete(true)
          setTimedOut(false)
          setStatusKey('')
          setConfirmed(true)
          // A waiting dialog the user dismissed hid the overlay; the success
          // beat shows it again.
          setInProgress(true)
          // No auto-dismiss. The confirmation is the one moment the user is
          // asked to act — it offers a way through to Contacts — and a timer
          // was yanking it away mid-reach (device 2026-08-29). It now waits
          // for onDismissConfirmation(), i.e. the button or an explicit
          // dismissal.
        } else {
          setConfirmed(false)
          setWaitingOnPeer(false)
          waitDismissedAtRef.current = null
          setInProgress(false)
          setStatusKey('')
          setProgressFraction(0)
          setProgressComplete(false)
          setTimedOut(false)
          progressStartedRef.current = false
          maxFractionRef.current = 0
          flowStartedAtRef.current = null
          rcardGraceExpiredRef.current = false
        }
      }

      // Set up timeout to show error state if stuck.
      // Witnessed flows need more time (attestation + witness round-trip),
      // so use 120s for witnessed, 60s for non-witnessed.
      if (shouldShowOverlay) {
        if (timeoutId) clearTimeout(timeoutId)
        const timeoutMs = isWitnessed ? FLOW_TIMEOUT_MS_WITNESSED : FLOW_TIMEOUT_MS_NON_WITNESSED
        timeoutId = setTimeout(() => {
          const currentStatus = vrcFlowStore.getStatus(connectionId)
          const currentComplete = vrcFlowStore.isExchangeComplete(connectionId)
          const currentHasReceived = vrcFlowStore.hasReceivedOfferFlag(connectionId)
          const shouldStillBeActive =
            currentStatus !== 'idle' &&
            currentStatus !== 'offer-received' &&
            !(currentStatus === 'offer-sent' && currentHasReceived) &&
            !currentComplete
          if (shouldStillBeActive && isPeerWaitStatus(currentStatus)) {
            // Their phone has not answered yet. Nothing has failed and
            // nothing is resent (a resend would only tell the network we are
            // still trying); Chat says who we are waiting for.
            setWaitingOnPeer(true)
          } else if (shouldStillBeActive) {
            // eslint-disable-next-line no-console
            console.warn(
              `[VRC Flow] Timeout after ${timeoutMs / 1000}s | Status: ${currentStatus} — showing timeout UI`
            )
            setTimedOut(true)
            setStatusKey('Chat.Flow.DidNotComplete')
          }
        }, timeoutMs)
      }
    }

    // Initial check
    checkStatus()

    // Subscribe to updates
    vrcFlowStore.on('flowUpdate', checkStatus)

    return () => {
      vrcFlowStore.off('flowUpdate', checkStatus)
      if (timeoutId) clearTimeout(timeoutId)
      if (completionTimerRef.current) {
        clearTimeout(completionTimerRef.current)
        completionTimerRef.current = null
      }
      if (rcardGraceTimerRef.current) {
        clearTimeout(rcardGraceTimerRef.current)
        rcardGraceTimerRef.current = null
      }
      if (confirmTimerRef.current) {
        clearTimeout(confirmTimerRef.current)
        confirmTimerRef.current = null
      }
      // This connection's overlay session ends with it. Kept, the next connection opened in the same screen took its
      // own idle for the end of a session whose bar had started, and showed "Relationship confirmed" over a
      // conversation where nothing was exchanged.
      progressStartedRef.current = false
      maxFractionRef.current = 0
      flowStartedAtRef.current = null
      rcardGraceExpiredRef.current = false
      waitDismissedAtRef.current = null
      lastStatusRef.current = 'idle'
    }
  }, [connectionId])

  const onDismissConfirmation = useCallback(() => {
    if (completionTimerRef.current) {
      clearTimeout(completionTimerRef.current)
      completionTimerRef.current = null
    }
    setConfirmed(false)
    setInProgress(false)
    setStatusKey('')
    setProgressFraction(0)
    setProgressComplete(false)
    progressStartedRef.current = false
    maxFractionRef.current = 0
    flowStartedAtRef.current = null
    rcardGraceExpiredRef.current = false
    if (connectionId) vrcFlowStore.clearFlow(connectionId)
  }, [connectionId])

  const onDismissWaiting = useCallback(() => {
    const status = vrcFlowStore.getStatus(connectionId)
    if (!isPeerWaitStatus(status)) return
    waitDismissedAtRef.current = status
    setWaitingOnPeer(false)
    setInProgress(false)
  }, [connectionId])

  return {
    inProgress,
    statusText: statusKey ? t(statusKey) : '',
    timedOut,
    waitingOnPeer,
    progressFraction,
    progressComplete,
    confirmed,
    onDismissTimeout,
    onDismissWaiting,
    onDismissConfirmation,
  }
}

// Keep legacy hook for backwards compatibility
export const useWitnessFlowInProgress = (connectionId: string): boolean => {
  const { inProgress } = useVrcFlowInProgress(connectionId)
  return inProgress
}
