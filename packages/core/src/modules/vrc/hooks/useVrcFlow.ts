/**
 * How far a relationship exchange has got on this phone, for the screen that shows it: the status words, the
 * progress bar's target, the wait on the other phone, the confirmation, and the two ways an exchange does not
 * finish. Reads `vrcFlowStore`. What the dialog shows, and when, is the pure module ../exchange/exchangeState.ts;
 * this hook holds one showing's state from it and the one timer that tells it the time.
 *
 * @module vrc/hooks/useVrcFlow
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  nextOverlay,
  openOverlay,
  overlayDeadline,
  overlayShown,
  overlayView,
  sameOverlayView,
  type ExchangeFlowView,
  type OverlayEvent,
  type OverlayState,
} from '../exchange/exchangeState'
import { vrcFlowStore } from '../witnessStatusStore'

// Moved to the pure module; exported from here as before, for the screens and tests that import them from here.
export {
  FLOW_HARD_TIMEOUT_MS,
  FLOW_TIMEOUT_MS_NON_WITNESSED,
  FLOW_TIMEOUT_MS_WITNESSED,
  flowStatusKey,
  isPeerWaitStatus,
  PROGRESS_MILESTONES,
  RCARD_TRAILING_GRACE_MS,
} from '../exchange/exchangeState'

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

/** A connection's flow as the store has it now, as the pure module reads it. */
function flowView(connectionId: string): ExchangeFlowView {
  return {
    status: vrcFlowStore.getStatus(connectionId),
    witnessed: vrcFlowStore.isWitnessedFlow(connectionId),
    trustTasks: vrcFlowStore.getDialect(connectionId) === 'trust-tasks',
    offerReceived: vrcFlowStore.hasReceivedOfferFlag(connectionId),
    exchangeComplete: vrcFlowStore.isExchangeComplete(connectionId),
    rcardPending: vrcFlowStore.isRcardReceivePending(connectionId),
    ended: vrcFlowStore.flowEndedWith(connectionId),
  }
}

/**
 * Whether a connection's flow, as the store has it, shows the overlay. Not
 * the overlay's timeline — its timers, a dismissed wait, the trailing beat for
 * the contact card — which `useVrcFlowInProgress` keeps.
 */
export function flowOverlayShown(connectionId: string): boolean {
  return overlayShown({
    status: vrcFlowStore.getStatus(connectionId),
    offerReceived: vrcFlowStore.hasReceivedOfferFlag(connectionId),
    exchangeComplete: vrcFlowStore.isExchangeComplete(connectionId),
  })
}

/**
 * What the overlay shows for a connection the moment a screen opens on it: the
 * flow already under way is there in the first frame. Read in render; an
 * effect used to set it after the screen had painted without it.
 */
function overlayAtOpen(connectionId: string): { connectionId: string; machine: OverlayState } {
  return { connectionId, machine: openOverlay(connectionId ? flowView(connectionId) : undefined) }
}

/**
 * The progress dialog for one connection. Its state is ../exchange/exchangeState.ts's {@link OverlayState}, moved
 * only by `nextOverlay`; this hook feeds it the store's changes, the person's dismissals and the time (one timer, at
 * the state's next deadline), renders what it shows, and clears the store's flow when the person dismisses it.
 */
export const useVrcFlowInProgress = (connectionId: string): VrcFlowOverlayState => {
  // At mount, and when another connection opens in the same screen: the flow under way is in the first frame; the
  // effect below keeps it from there.
  const [atOpen, setAtOpen] = useState(() => overlayAtOpen(connectionId))
  const [view, setView] = useState(() => overlayView(atOpen.machine))
  const { t } = useTranslation()
  // Chat is not remounted when another conversation opens in it (a notification, Contacts: navigating to it updates
  // its params), so the last connection's overlay would show over the new one for a frame. Seeded again for the new
  // connection, in render, before anything paints (React applies these before committing).
  if (atOpen.connectionId !== connectionId) {
    const next = overlayAtOpen(connectionId)
    setAtOpen(next)
    setView(overlayView(next.machine))
  }
  // The dialog's state as of the last event; what it shows is `view`.
  const machineRef = useRef<OverlayState>(atOpen.machine)
  // The one timer: when it is due, and its handle.
  const timerRef = useRef<{ at: number; handle: ReturnType<typeof setTimeout> } | null>(null)

  const stopTimer = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current.handle)
    timerRef.current = null
  }, [])

  const apply = useCallback(
    (event: OverlayEvent, now: number) => {
      const prev = machineRef.current
      const next = nextOverlay(prev, event, now)
      if (next !== prev) {
        machineRef.current = next
        if (next.lastStall && next.lastStall !== prev.lastStall) {
          // eslint-disable-next-line no-console
          console.warn(
            `[VRC Flow] Timeout after ${next.lastStall.afterMs / 1000}s | Status: ${next.lastStall.status} — showing timeout UI`
          )
        }
        const shown = overlayView(next)
        setView((current) => (sameOverlayView(current, shown) ? current : shown))
      }

      // The one timer stays at the state's next deadline.
      const at = overlayDeadline(next)
      if (timerRef.current?.at === at) return
      stopTimer()
      if (at === undefined) return
      timerRef.current = {
        at,
        handle: setTimeout(
          () => {
            timerRef.current = null
            // The timer firing is the deadline reached, whatever the clock read says.
            apply({ type: 'tick', flow: flowView(connectionId) }, Math.max(Date.now(), at))
          },
          Math.max(0, at - Date.now())
        ),
      }
    },
    [connectionId, stopTimer]
  )

  const onDismissTimeout = useCallback(() => {
    if (!connectionId) return
    apply({ type: 'dismiss-timeout' }, Date.now())
    vrcFlowStore.clearFlow(connectionId)
  }, [connectionId, apply])

  useEffect(() => {
    // This connection's overlay session starts from what it showed when it opened. The last connection's was left
    // with it: kept, the next connection opened in the same screen took its own idle for the end of a session whose
    // bar had started, and showed "Relationship confirmed" over a conversation where nothing was exchanged.
    machineRef.current = atOpen.machine
    if (!connectionId) return

    const checkStatus = () => apply({ type: 'check', flow: flowView(connectionId) }, Date.now())

    // Initial check
    checkStatus()

    // Subscribe to updates
    vrcFlowStore.on('flowUpdate', checkStatus)

    return () => {
      vrcFlowStore.off('flowUpdate', checkStatus)
      stopTimer()
    }
  }, [connectionId, atOpen, apply, stopTimer])

  const onDismissConfirmation = useCallback(() => {
    apply({ type: 'dismiss-confirmation' }, Date.now())
    if (connectionId) vrcFlowStore.clearFlow(connectionId)
  }, [connectionId, apply])

  const onDismissWaiting = useCallback(() => {
    apply({ type: 'dismiss-waiting', status: vrcFlowStore.getStatus(connectionId) }, Date.now())
  }, [connectionId, apply])

  return {
    inProgress: view.inProgress,
    statusText: view.statusKey ? t(view.statusKey) : '',
    timedOut: view.timedOut,
    waitingOnPeer: view.waitingOnPeer,
    progressFraction: view.progressFraction,
    progressComplete: view.progressComplete,
    confirmed: view.confirmed,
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
