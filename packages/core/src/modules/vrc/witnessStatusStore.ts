import { EventEmitter } from 'events'

import {
  isEmptyFlow,
  isExchangeComplete,
  isLocalWorkStatus,
  nextFlow,
  NO_FLOW,
  type ExchangeFlowEvent,
  type ExchangeFlowRecord,
  type VrcFlowDialect,
  type VrcFlowEnd,
  type VrcFlowStatus,
} from './exchange/exchangeState'

/**
 * Witness Status Message Store
 *
 * Stores and emits witness status messages for display in counterparty chats.
 * Provides real-time feedback during witnessed VRC exchange.
 */

export interface WitnessStatusMessage {
  id: string
  connectionId: string // Which chat to display in
  status:
    | 'session-requested'
    | 'session-joined'
    | 'vp-submitted'
    | 'witnessed'
    | 'witness-complete'
    | 'witness-skipped'
    | 'error'
  witnessName: string
  timestamp: Date
  sessionId?: string
  errorMessage?: string // For error status
}

/**
 * Error types for VRC flow operations
 * Used by WitnessErrorDialog to show appropriate UI
 */
export type VrcFlowErrorType =
  | 'witness-timeout' // Witness didn't respond within timeout
  | 'vp-submission-failed' // Failed to submit VP to witness
  | 'session-timeout' // No session-challenge received
  | 'counterparty-not-connected' // Counterparty not on same witness
  | 'biometric-cancelled' // User cancelled biometric
  | 'biometric-failed' // Biometric authentication failed
  | 'stale-witness' // Witness connection expired
  | 'network-error' // General network error
  | 'event-not-started' // Request arrived before event start time
  | 'event-ended' // Request arrived after event end time

/**
 * Error state for a VRC flow
 */
export interface VrcFlowError {
  type: VrcFlowErrorType
  message?: string
  witnessName?: string
  contactName?: string
  timestamp: Date
  /** Callback to retry the failed operation */
  onRetry?: () => Promise<void>
  /** Callback to proceed without witness (if applicable) */
  onProceedWithout?: () => Promise<void>
}

/**
 * VRC Exchange Flow Store
 *
 * Tracks the entire VRC exchange flow for overlay display, one record per connection. What the statuses mean, and
 * how each change moves a connection's record, is ./exchange/exchangeState.ts ({@link nextFlow}); this store keeps
 * the records, the errors and the proposal prompts, and tells its listeners.
 */
export type { VrcFlowDialect, VrcFlowEnd, VrcFlowStatus } from './exchange/exchangeState'
export { isLocalWorkStatus } from './exchange/exchangeState'

/**
 * A pending relationship proposal awaiting the user's consent (the trust-task
 * dialect's consent moment: accepting the proposal, not each credential).
 */
export interface RelationshipProposalPrompt {
  connectionId: string
  exchangeId: string
  counterpartyLabel: string
  /**
   * Set when the connection already exchanged: the other person asks to sign
   * the relationship cards again (`resign`), or again with a witness (`witness`).
   */
  upgrade?: 'resign' | 'witness'
  /**
   * Set when the proposal came to a code this phone showed (shared-connect, Keyring as the inviter): there is no
   * connection and no name, only the scanner's encounter DID, shortened. `connectionId` is the encounter key
   * (`enc:` + the code's `_id`), and `counterpartyLabel` is empty.
   */
  sharedConnect?: { didShort: string }
}

class VrcFlowStore extends EventEmitter {
  /**
   * Each connection's flow record, moved only by {@link nextFlow}. A connection with nothing on record has no entry.
   * A record that gains a status goes to the end, so the map's order among the flows with a status is the order
   * they started in (connectionsWithStatus breaks ties in `since` by it).
   */
  private flows: Map<string, ExchangeFlowRecord> = new Map()
  private flowErrors: Map<string, VrcFlowError> = new Map()
  private proposalPrompts: Map<string, RelationshipProposalPrompt> = new Map()

  private flow(connectionId: string): ExchangeFlowRecord {
    return this.flows.get(connectionId) ?? NO_FLOW
  }

  /** Move a connection's record by `event`. False when the event was refused (nothing changed). */
  private apply(connectionId: string, event: ExchangeFlowEvent): boolean {
    const prev = this.flow(connectionId)
    const next = nextFlow(prev, event, Date.now())
    if (next === prev) return false
    if (isEmptyFlow(next)) {
      this.flows.delete(connectionId)
    } else {
      if (prev.status === undefined && next.status !== undefined) this.flows.delete(connectionId)
      this.flows.set(connectionId, next)
    }
    return true
  }

  /** Record which dialect drives this connection's flow (overlay wording). */
  setDialect(connectionId: string, dialect: VrcFlowDialect): void {
    this.apply(connectionId, { type: 'dialect', dialect })
  }

  getDialect(connectionId: string): VrcFlowDialect {
    return this.flow(connectionId).dialect ?? 'legacy'
  }

  /** Surface a relationship proposal for user consent ('proposalPrompt' event). */
  setProposalPrompt(prompt: RelationshipProposalPrompt): void {
    this.proposalPrompts.set(prompt.connectionId, prompt)
    this.emit('proposalPrompt', prompt)
  }

  getProposalPrompt(connectionId: string): RelationshipProposalPrompt | undefined {
    return this.proposalPrompts.get(connectionId)
  }

  /** The first pending prompt, if any — what a global consent modal renders. */
  getAnyProposalPrompt(): RelationshipProposalPrompt | undefined {
    return this.proposalPrompts.values().next().value
  }

  clearProposalPrompt(connectionId: string): void {
    this.proposalPrompts.delete(connectionId)
    this.emit('proposalPromptCleared', { connectionId })
  }

  setStatus(connectionId: string, status: VrcFlowStatus, witnessed: boolean = false): void {
    this.apply(connectionId, { type: 'status', status, witnessed })
    // Clear any existing error when status changes (unless it's an error trigger)
    this.flowErrors.delete(connectionId)
    this.emit('flowUpdate', { connectionId, status })
  }

  /** When the connection's current status began: the waiting dialog says how long it has waited (IN-448). */
  getStatusSince(connectionId: string): number | undefined {
    return this.flow(connectionId).since
  }

  getStatus(connectionId: string): VrcFlowStatus {
    return this.flow(connectionId).status ?? 'idle'
  }

  /** The connections with a flow status on record, the longest in its status first. */
  connectionsWithStatus(): string[] {
    return [...this.flows]
      .filter(([, flow]) => flow.status !== undefined)
      .sort(([, a], [, b]) => (a.since ?? 0) - (b.since ?? 0))
      .map(([connectionId]) => connectionId)
  }

  isWitnessedFlow(connectionId: string): boolean {
    return this.flow(connectionId).witnessed === true
  }

  /**
   * Check if the bidirectional VRC exchange is complete.
   * The exchange is complete when we've both sent AND received an offer
   * (see {@link isExchangeComplete} for the two orders it covers).
   */
  isExchangeComplete(connectionId: string): boolean {
    return isExchangeComplete(this.flow(connectionId))
  }

  /**
   * Whether an exchange is doing its own work on this phone right now: signing
   * (the biometric prompt), a witness session, or sending a record. A flow
   * only waiting on the other phone does not count; nothing on screen depends
   * on it.
   */
  isWorkingOnThisPhone(): boolean {
    for (const flow of this.flows.values()) {
      if (flow.status !== undefined && isLocalWorkStatus(flow.status) && !isExchangeComplete(flow)) return true
    }
    return false
  }

  /**
   * Mark that we received the counterparty's offer without changing flow status.
   * Used when an offer arrives during an active witness flow so the overlay stays up.
   */
  markOfferReceived(connectionId: string): void {
    this.apply(connectionId, { type: 'offer-received' })
    this.emit('flowUpdate', { connectionId, status: this.getStatus(connectionId) })
  }

  /**
   * Check if we've already received the counterparty's offer.
   * Used to determine if overlay should clear on 'offer-sent'.
   */
  hasReceivedOfferFlag(connectionId: string): boolean {
    return this.flow(connectionId).offerReceived === true
  }

  /**
   * Has THIS side finished delivering its own credential ('offer-sent')?
   * In the trust-task dialect the counterparty's credential is auto-stored
   * with nothing for the user to act on, so its arrival must not tear the
   * progress dialog down while our own ceremony is still running — the
   * dialog would vanish and then reappear for the remaining steps (observed
   * on slower hardware, 2026-08-25). Legacy keeps clearing on 'offer-received':
   * there the user has an actionable offer and needs the dialog out of the way.
   */
  hasSentOfferFlag(connectionId: string): boolean {
    return this.flow(connectionId).offerSent === true
  }

  /** An inbound R-Card offer arrived and is being auto-accepted. Nothing happens once the card is stored. */
  markRcardReceivePending(connectionId: string): void {
    if (!this.apply(connectionId, { type: 'rcard-pending' })) return
    this.emit('flowUpdate', { connectionId, status: this.getStatus(connectionId) })
  }

  /** The peer's R-Card is stored — their real name is now resolvable. */
  markRcardReceiveComplete(connectionId: string): void {
    this.apply(connectionId, { type: 'rcard-complete' })
    this.emit('flowUpdate', { connectionId, status: this.getStatus(connectionId) })
  }

  isRcardReceiveComplete(connectionId: string): boolean {
    return this.flow(connectionId).rcard === 'complete'
  }

  /** An inbound R-Card was expected and has not landed yet. `false` when none was ever expected. */
  isRcardReceivePending(connectionId: string): boolean {
    return this.flow(connectionId).rcard === 'pending'
  }

  /**
   * Set an error state for a connection's VRC flow.
   * This triggers the WitnessErrorDialog to display.
   *
   * @param connectionId - The connection experiencing the error
   * @param error - Error details including type, message, and callbacks
   */
  setError(connectionId: string, error: Omit<VrcFlowError, 'timestamp'>): void {
    const fullError: VrcFlowError = {
      ...error,
      timestamp: new Date(),
    }
    this.flowErrors.set(connectionId, fullError)
    this.emit('flowError', { connectionId, error: fullError })
  }

  /**
   * Get the current error state for a connection
   */
  getError(connectionId: string): VrcFlowError | undefined {
    return this.flowErrors.get(connectionId)
  }

  /**
   * Check if there's an active error for any connection
   */
  hasAnyError(): boolean {
    return this.flowErrors.size > 0
  }

  /**
   * Get all connections with errors
   */
  getErrorConnections(): string[] {
    return Array.from(this.flowErrors.keys())
  }

  /**
   * Clear the error state for a connection
   */
  clearError(connectionId: string): void {
    this.flowErrors.delete(connectionId)
    this.emit('flowErrorCleared', { connectionId })
  }

  /**
   * Stand a connection's flow down. `ended` says why when it did not complete
   * (see {@link VrcFlowEnd}); leave it out only for a flow that completed, or a
   * reset whose overlay has already cleared itself.
   */
  clearFlow(connectionId: string, ended?: VrcFlowEnd): void {
    this.apply(connectionId, { type: 'clear', ended })
    const hadError = this.flowErrors.has(connectionId)
    this.flowErrors.delete(connectionId)
    if (hadError) {
      this.emit('flowErrorCleared', { connectionId })
    }
    this.emit('flowUpdate', { connectionId, status: 'idle', ...(ended ? { ended } : {}) })
  }

  /** How the last flow on this connection ended, when it was stood down without completing. */
  flowEndedWith(connectionId: string): VrcFlowEnd | undefined {
    return this.flow(connectionId).ended
  }
}

export const vrcFlowStore = new VrcFlowStore()

class WitnessStatusStore extends EventEmitter {
  private messages: Map<string, WitnessStatusMessage[]> = new Map()

  /**
   * Add a witness status message for a connection
   */
  addStatus(connectionId: string, status: Omit<WitnessStatusMessage, 'id' | 'timestamp'>): void {
    const message: WitnessStatusMessage = {
      ...status,
      id: `witness-status-${Date.now()}-${Math.random()}`,
      timestamp: new Date(),
    }

    const existing = this.messages.get(connectionId) || []
    existing.push(message)
    this.messages.set(connectionId, existing)

    this.emit('statusUpdate', { connectionId })
  }

  /**
   * Get all status messages for a connection
   */
  getStatuses(connectionId: string): WitnessStatusMessage[] {
    return this.messages.get(connectionId) || []
  }

  /**
   * Clear status messages for a connection
   */
  clearStatuses(connectionId: string): void {
    this.messages.delete(connectionId)
    this.emit('statusUpdate', { connectionId })
  }

  /**
   * Get the latest status for a connection
   */
  getLatestStatus(connectionId: string): WitnessStatusMessage | undefined {
    const statuses = this.getStatuses(connectionId)
    return statuses[statuses.length - 1]
  }
}

export const witnessStatusStore = new WitnessStatusStore()
