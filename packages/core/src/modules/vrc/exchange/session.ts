/**
 * One object that drives and watches the relationship exchanges of one Credo agent: the shape a headless host (an SDK,
 * a test, a second agent in the same process) uses instead of the app's screens. Every method is a thin wrapper over a
 * function the app already calls, and every state is read from the same stores the screens read, the same way:
 *
 * | Here | What it calls or reads |
 * |---|---|
 * | `client.invite()` | `createRelationshipInvitation` (../vrc-manager.ts), bidirectional, as the code on the scan screen |
 * | `client.accept(link)` | `connectFromInvitation` (../../../utils/helpers.ts), as a scan of that code does |
 * | `client.upgrade(id)` | `upgradeRelationship` (../../trust-tasks/ceremony.ts) |
 * | `client.resume()` | `resumeInterruptedExchanges` (ceremony.ts), which also asks again for proposals never answered |
 * | `consent` option | answers each relationship proposal with `respondToRelationshipProposal` (ceremony.ts) |
 * | `session.stop()` | `stopExchange` (../lateStep.ts), the exchange screen's Stop |
 * | `session.askReady()` / `answerReady()` | `askPeerReady` / `answerPeerCheck` (../lateStep.ts) |
 * | `session.state` | `vrcFlowStore` through ./exchangeState.ts's dialog machine, and `lateStepStore`, as Exchange.tsx |
 * | `session.dialect` | `vrcFlowStore.getDialect` |
 *
 * Nothing here starts the exchange's handlers: the host runs `setupVrcConnectionHandler` and `setupTrustTasksInbound`
 * once per agent, as the app does at agent setup. Nothing here changes what the exchange does either: a session reads
 * what the stores say and calls what a screen would call.
 *
 * This file loads without React Native. The functions it wraps for `invite`, `accept`, `upgrade`, `resume` and
 * `consent` do not (ceremony.ts, vrc-manager.ts and utils/helpers.ts each reach React Native through their imports),
 * so they are loaded when one of those is first used, not when this file is.
 *
 * @module vrc/exchange/session
 */
import type { Agent, Logger } from '@credo-ts/core'

import { answerPeerCheck, askPeerReady, lateStepStore, stopExchange } from '../lateStep'
import { vrcFlowStore, type RelationshipProposalPrompt } from '../witnessStatusStore'
import {
  nextOverlay,
  openOverlay,
  overlayDeadline,
  overlayView,
  type ExchangeFlowView,
  type OverlayEvent,
  type OverlayState,
  type OverlayView,
  type VrcFlowEnd,
} from './exchangeState'

// ---------------------------------------------------------------------------------------------------------------
// What a host sees

/**
 * Where one exchange stands, in the exchange screen's terms (Exchange.tsx picks the same from the same reads):
 * - `inProgress`: under way, this phone or the other doing a step (the screen's "working");
 * - `waitingForThem`: a wait on the other phone outlasted the stall timeout; nothing failed (the screen's "waiting");
 * - `theyWantToFinish`: a step that came late is held until both people are here, or the other phone asks whether
 *   this person is ready (the screen's "held", and the ready-check sheet);
 * - `confirmed`: the relationship is confirmed (the screen's "confirmed");
 * - `didNotFinish`: it did not finish: `error` says why (the screen's "did not finish", and a declined or stopped
 *   exchange, which the screen shows as no exchange at all).
 */
export type ExchangeState = 'inProgress' | 'waitingForThem' | 'theyWantToFinish' | 'confirmed' | 'didNotFinish'

/**
 * Which dialect drives the exchange: `trustTask` once the Trust Task exchange has marked the flow (RCE version 4 and
 * later, on both sides), `legacy` otherwise. The store says `legacy` until that mark, so a version 4 exchange reads
 * `legacy` for its first steps.
 */
export type ExchangeDialect = 'trustTask' | 'legacy'

/**
 * Why an exchange did not finish. Emitted today:
 * - `declined`: either person declined (the flow ended `declined`);
 * - `stopped`: either person stopped it, or withdrew an upgrade (the flow ended `cancelled`);
 * - `timeout`: this phone's own step stalled, or all its steps together took too long (the dialog's timeouts). Not
 *   final: the screen keeps the exchange, and so does a session, which can still go on to `confirmed`;
 * - `failed`: the exchange code ended the flow as an error. The flow store does not say which error.
 *
 * Reserved, not emitted yet: the flow store records no more than the above, so these cannot be told apart from
 * `failed` (or, for `peer-unsupported`, from a legacy exchange) without changing the exchange code:
 * `peer-unsupported`, `invalid-credential`, `witness-refused`, `witness-unreachable`, `delivery-failed`.
 */
export type ExchangeErrorCode =
  | 'declined'
  | 'stopped'
  | 'timeout'
  | 'failed'
  | 'peer-unsupported'
  | 'invalid-credential'
  | 'witness-refused'
  | 'witness-unreachable'
  | 'delivery-failed'

/** How an exchange ended, as `settled()` gives it. */
export interface ExchangeOutcome {
  state: 'confirmed' | 'didNotFinish'
  /** Set when `state` is `didNotFinish`. */
  error?: ExchangeErrorCode
}

export interface ExchangeSession {
  /** The connection the exchange runs on. */
  readonly connectionId: string
  /** The invitation the connection came from, when it came from one. */
  readonly outOfBandId?: string
  readonly state: ExchangeState
  /** Set when `state` is `didNotFinish`. */
  readonly error?: ExchangeErrorCode
  readonly dialect: ExchangeDialect
  /** Told each time `state` (or `error`) changes. Returns the unsubscribe. */
  on(event: 'state', listener: (state: ExchangeState, session: ExchangeSession) => void): () => void
  /** Stop the exchange and tell the other phone (`stopExchange`). The session then ends `didNotFinish`, `stopped`. */
  stop(): Promise<void>
  /** In `theyWantToFinish` on a held step: ask the other phone whether its person is here (`askPeerReady`). */
  askReady(): Promise<void>
  /** In `theyWantToFinish` on the other phone's ready-check: answer it (`answerPeerCheck`). */
  answerReady(ready: boolean): Promise<void>
  /**
   * Resolves once the exchange is over: `confirmed`, or `didNotFinish` for any reason but `timeout` (see
   * {@link ExchangeErrorCode}). Rejects if the client is shut down first.
   */
  settled(): Promise<ExchangeOutcome>
}

/** A relationship proposal waiting on this person's consent, as the consent sheet shows it. */
export interface ExchangeProposal {
  connectionId: string
  /** The name the prompt carries for the other person. */
  counterpartyLabel: string
  /** Set when the connection already exchanged: the other person asks to sign again, or again with a witness. */
  upgrade?: 'resign' | 'witness'
}

/** The clock a session's timeouts run on: the time now, and one timer. */
export interface ExchangeClock {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface ExchangeClientOptions {
  agent: Agent
  /**
   * Answers each relationship proposal that reaches this agent: true accepts, anything else declines. Without it,
   * proposals wait for whoever else answers them (the app's consent sheet).
   */
  consent?: (proposal: ExchangeProposal) => boolean | Promise<boolean>
  /** The name this side gives in an invitation and when accepting one (the app passes the wallet's name). */
  label?: string
  /** Defaults to the system clock and timers. */
  clock?: ExchangeClock
  /** Defaults to the agent's logger. */
  logger?: Pick<Logger, 'warn' | 'info' | 'debug'>
}

/** What `upgrade` gives back: `upgradeRelationship`'s result, with the session when the request was sent. */
export type ExchangeUpgradeResult =
  | { kind: 'sent'; exchangeId: string; session: ExchangeSession }
  | { kind: 'noRelationship' }
  | { kind: 'noWitness' }
  | { kind: 'peerUnsupported' }

export interface ExchangeClient {
  /** A relationship invitation to show or send. The session starts when someone accepts it (`on('session')`). */
  invite(): Promise<{ invitationUrl: string; outOfBandId: string }>
  /** Accept a relationship invitation, as a scan of its code does; the session for the connection it makes. */
  accept(codeOrLink: string): Promise<ExchangeSession>
  /** Ask the other person to sign the relationship cards again on an existing connection, with a witness or not. */
  upgrade(connectionId: string, options?: { witnessed: boolean }): Promise<ExchangeUpgradeResult>
  /** Drive again the exchanges a restart interrupted, and ask again for proposals never answered. */
  resume(): Promise<void>
  /** This agent's exchanges under way (a session leaves this list once it is over). */
  sessions(): ExchangeSession[]
  /** Told of each new session on this agent: one this client started, and one the other phone started. */
  on(event: 'session', listener: (session: ExchangeSession) => void): () => void
  /** Stop watching: the sessions stop, their pending `settled()` reject. The exchanges themselves go on. */
  shutdown(): void
}

// ---------------------------------------------------------------------------------------------------------------
// The functions this wraps that do not load without React Native: loaded on first use (see the header).

function ceremony(): typeof import('../../trust-tasks/ceremony') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
  return require('../../trust-tasks/ceremony')
}

function vrcManager(): typeof import('../vrc-manager') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
  return require('../vrc-manager')
}

function helpers(): typeof import('../../../utils/helpers') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
  return require('../../../utils/helpers')
}

// ---------------------------------------------------------------------------------------------------------------
// From the stores to a state

/** A connection's flow as the store has it now, as the dialog machine reads it (useVrcFlow.ts reads the same). */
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

const ENDED: Record<VrcFlowEnd, ExchangeErrorCode> = {
  declined: 'declined',
  cancelled: 'stopped',
  error: 'failed',
}

interface Reading {
  state: ExchangeState
  error?: ExchangeErrorCode
}

/**
 * The state for a connection, from what the dialog shows (`view`) and the late-step store: Exchange.tsx's choice of
 * view, in the same order. Two of its views are not states here. "Needs you" (an offer or request on the connection
 * waits on the person) reads credential records, which belong to the host. "Connected" (the dialog closed without a
 * confirmation) is told apart here by what the store recorded: an end (`didNotFinish`), a completed exchange the
 * dialog never showed (`confirmed`: a session made after it finished), or nothing yet (`inProgress`).
 */
function exchangeStateOf(connectionId: string, view: OverlayView): Reading {
  if (lateStepStore.get(connectionId) || lateStepStore.getPeerCheck(connectionId)) return { state: 'theyWantToFinish' }
  const settled = !view.inProgress || view.confirmed
  if (settled) {
    if (view.confirmed) return { state: 'confirmed' }
    const ended = vrcFlowStore.flowEndedWith(connectionId)
    if (ended) return { state: 'didNotFinish', error: ENDED[ended] }
    if (vrcFlowStore.isExchangeComplete(connectionId)) return { state: 'confirmed' }
    return { state: 'inProgress' }
  }
  if (view.timedOut) {
    return { state: 'didNotFinish', error: vrcFlowStore.flowEndedWith(connectionId) === 'error' ? 'failed' : 'timeout' }
  }
  if (view.waitingOnPeer) return { state: 'waitingForThem' }
  return { state: 'inProgress' }
}

const isOver = (reading: Reading): boolean =>
  reading.state === 'confirmed' || (reading.state === 'didNotFinish' && reading.error !== 'timeout')

/** Whether a connection's exchange reads as over now, to a dialog opening on it. */
const overNow = (connectionId: string): boolean =>
  isOver(exchangeStateOf(connectionId, overlayView(openOverlay(flowView(connectionId)))))

const systemClock: ExchangeClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

// ---------------------------------------------------------------------------------------------------------------
// One session

class Session implements ExchangeSession {
  private machine: OverlayState
  private reading: Reading
  private timer: { at: number; handle: unknown } | null = null
  private readonly listeners = new Set<(state: ExchangeState, session: ExchangeSession) => void>()
  private readonly waiters: Array<{ resolve: (outcome: ExchangeOutcome) => void; reject: (e: Error) => void }> = []
  private outcome?: ExchangeOutcome
  private detached?: Error

  public constructor(
    private readonly agent: Agent,
    private readonly clock: ExchangeClock,
    /** Runs a host's listener: a listener that throws must not throw into the exchange code that changed a store. */
    private readonly tell: (call: () => void) => void,
    private readonly onOver: (session: Session) => void,
    public readonly connectionId: string,
    public readonly outOfBandId?: string
  ) {
    // As the dialog opens on a connection: the flow already under way, in its first frame.
    this.machine = openOverlay(flowView(connectionId))
    this.reading = exchangeStateOf(connectionId, overlayView(this.machine))
  }

  public get state(): ExchangeState {
    return this.reading.state
  }

  public get error(): ExchangeErrorCode | undefined {
    return this.reading.error
  }

  public get dialect(): ExchangeDialect {
    return vrcFlowStore.getDialect(this.connectionId) === 'trust-tasks' ? 'trustTask' : 'legacy'
  }

  public on(_event: 'state', listener: (state: ExchangeState, session: ExchangeSession) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  public stop(): Promise<void> {
    return stopExchange(this.agent, this.connectionId)
  }

  public askReady(): Promise<void> {
    return askPeerReady(this.agent, this.connectionId)
  }

  public answerReady(ready: boolean): Promise<void> {
    return answerPeerCheck(this.agent, this.connectionId, ready)
  }

  public settled(): Promise<ExchangeOutcome> {
    if (this.outcome) return Promise.resolve(this.outcome)
    if (this.detached) return Promise.reject(this.detached)
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }))
  }

  /** The stores changed for this connection (or the session just started): read them again. */
  public update(): void {
    this.apply({ type: 'check', flow: flowView(this.connectionId) })
  }

  /** Stop watching, without an outcome: pending `settled()` reject with `reason`. */
  public detach(reason: Error): void {
    this.stopTimer()
    if (this.outcome || this.detached) return
    this.detached = reason
    for (const waiter of this.waiters.splice(0)) waiter.reject(reason)
  }

  private apply(event: OverlayEvent): void {
    if (this.outcome || this.detached) return
    const now = this.clock.now()
    this.machine = nextOverlay(this.machine, event, now)
    this.schedule()
    this.read()
  }

  /** The one timer stays at the dialog's next deadline, as useVrcFlow.ts keeps it. */
  private schedule(): void {
    const at = overlayDeadline(this.machine)
    if (this.timer?.at === at) return
    this.stopTimer()
    if (at === undefined) return
    this.timer = {
      at,
      handle: this.clock.setTimeout(
        () => {
          this.timer = null
          // The timer firing is the deadline reached, whatever the clock read says.
          if (this.outcome || this.detached) return
          this.machine = nextOverlay(
            this.machine,
            { type: 'tick', flow: flowView(this.connectionId) },
            Math.max(this.clock.now(), at)
          )
          this.schedule()
          this.read()
        },
        Math.max(0, at - this.clock.now())
      ),
    }
  }

  private stopTimer(): void {
    if (this.timer) this.clock.clearTimeout(this.timer.handle)
    this.timer = null
  }

  private read(): void {
    const next = exchangeStateOf(this.connectionId, overlayView(this.machine))
    if (next.state !== this.reading.state || next.error !== this.reading.error) {
      this.reading = next
      for (const listener of [...this.listeners]) this.tell(() => listener(next.state, this))
    }
    // Also on the first read, for a session made when its exchange was already over.
    if (this.outcome || !isOver(this.reading)) return
    const { state, error } = this.reading
    this.outcome = { state: state as ExchangeOutcome['state'], ...(error ? { error } : {}) }
    this.stopTimer()
    for (const waiter of this.waiters.splice(0)) waiter.resolve(this.outcome)
    this.onOver(this)
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The client

/**
 * A client for one agent's exchanges. Two agents in one process each get their own client and see only their own
 * connections' sessions (a flow is this agent's when this agent holds its connection record).
 */
export function createExchangeClient(options: ExchangeClientOptions): ExchangeClient {
  const { agent, consent, label } = options
  const clock = options.clock ?? systemClock
  const logger = options.logger ?? agent.config.logger
  const live = new Map<string, Session>()
  // Connections whose session here is over. The store keeps an exchange's record after it ends (a confirmation, until
  // something clears it), and later changes to that record (the contact card landing, say) start no new session.
  const over = new Set<string>()
  const sessionListeners = new Set<(session: ExchangeSession) => void>()
  let shutDown = false

  const tell = (call: () => void) => {
    try {
      call()
    } catch (e) {
      logger.warn(`[VRC:ExchangeClient] a listener threw: ${(e as Error).message}`)
    }
  }

  const onOver = (session: Session) => {
    if (live.get(session.connectionId) !== session) return
    live.delete(session.connectionId)
    over.add(session.connectionId)
  }

  /** Whether this agent holds the connection, and the invitation it came from. */
  const ownConnection = async (connectionId: string): Promise<{ outOfBandId?: string } | undefined> => {
    try {
      const record = await agent.modules.didcomm.connections.findById(connectionId)
      return record ? { outOfBandId: record.outOfBandId } : undefined
    } catch {
      // An agent that has shut down, or an id that is not a connection's: not this agent's.
      return undefined
    }
  }

  /** The live session on a connection, made (and announced) if there is none. */
  const sessionFor = (connectionId: string, outOfBandId?: string): Session => {
    const existing = live.get(connectionId)
    if (existing) return existing
    const session = new Session(agent, clock, tell, onOver, connectionId, outOfBandId)
    live.set(connectionId, session)
    for (const listener of [...sessionListeners]) tell(() => listener(session))
    // The first read, as the dialog's effect makes when it mounts: after the listeners, so they see it.
    session.update()
    return session
  }

  /** A connection the stores just named: its session, once this agent is known to hold the connection. */
  const adopt = (connectionId: string) => {
    if (over.has(connectionId)) {
      if (overNow(connectionId)) return
      over.delete(connectionId)
    }
    void ownConnection(connectionId).then((owned) => {
      if (!owned || shutDown) return
      const session = live.get(connectionId)
      if (session) session.update()
      else sessionFor(connectionId, owned.outOfBandId)
    })
  }

  const onFlowUpdate = ({ connectionId, status }: { connectionId: string; status: string }) => {
    const session = live.get(connectionId)
    if (session) return session.update()
    // A flow stood down with no session watching it starts nothing.
    if (status !== 'idle') adopt(connectionId)
  }

  const onLateStepChange = (connectionId: string) => {
    const session = live.get(connectionId)
    if (session) return session.update()
    // A step held for both people sets no flow status, so the hold is how its session starts.
    if (lateStepStore.get(connectionId) || lateStepStore.getPeerCheck(connectionId)) adopt(connectionId)
  }

  const onProposalPrompt = (prompt: RelationshipProposalPrompt) => {
    if (!consent) return
    // A proposal to a shared-connect code this phone showed has no connection yet: not a session here.
    if (prompt.sharedConnect || prompt.connectionId.startsWith('enc:')) return
    void ownConnection(prompt.connectionId)
      .then(async (owned) => {
        if (!owned || shutDown) return
        const answer = await consent({
          connectionId: prompt.connectionId,
          counterpartyLabel: prompt.counterpartyLabel,
          ...(prompt.upgrade ? { upgrade: prompt.upgrade } : {}),
        })
        await ceremony().respondToRelationshipProposal(agent, prompt.connectionId, answer === true)
      })
      .catch((e: Error) =>
        logger.warn(`[VRC:ExchangeClient] the answer to a proposal on ${prompt.connectionId} failed: ${e.message}`)
      )
  }

  vrcFlowStore.on('flowUpdate', onFlowUpdate)
  lateStepStore.on('change', onLateStepChange)
  vrcFlowStore.on('proposalPrompt', onProposalPrompt)

  const assertRunning = () => {
    if (shutDown) throw new Error('This exchange client was shut down')
  }

  return {
    async invite() {
      assertRunning()
      const { record, invitationUrl } = await vrcManager().createRelationshipInvitation(
        agent,
        label ?? '',
        'bidirectional'
      )
      return { invitationUrl, outOfBandId: record.id }
    },

    async accept(codeOrLink: string) {
      assertRunning()
      const outOfBand = await helpers().connectFromInvitation(codeOrLink, agent as never, false, false, label)
      const [connection] = await agent.modules.didcomm.connections.findAllByOutOfBandId(outOfBand.id)
      if (!connection) throw new Error('Accepting the invitation made no connection')
      return sessionFor(connection.id, outOfBand.id)
    },

    async upgrade(connectionId: string, upgradeOptions = { witnessed: false }) {
      assertRunning()
      const result = await ceremony().upgradeRelationship(agent, connectionId, upgradeOptions)
      if (result.kind !== 'sent') return result
      return { kind: 'sent', exchangeId: result.exchangeId, session: sessionFor(connectionId) }
    },

    async resume() {
      assertRunning()
      await ceremony().resumeInterruptedExchanges(agent)
    },

    sessions() {
      return [...live.values()]
    },

    on(_event: 'session', listener: (session: ExchangeSession) => void) {
      sessionListeners.add(listener)
      return () => {
        sessionListeners.delete(listener)
      }
    },

    shutdown() {
      if (shutDown) return
      shutDown = true
      vrcFlowStore.off('flowUpdate', onFlowUpdate)
      lateStepStore.off('change', onLateStepChange)
      vrcFlowStore.off('proposalPrompt', onProposalPrompt)
      const reason = new Error('This exchange client was shut down')
      for (const session of live.values()) session.detach(reason)
      live.clear()
      sessionListeners.clear()
    },
  }
}
