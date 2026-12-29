/**
 * The relationship-credential exchange's state, kept per Credo agent: the maps and sets it keeps between messages
 * (offers under way, VRCs waiting on a witness, proposals waiting on the person, witness responses awaited) and the
 * callbacks and host registered for it. Two agents in one process (a headless SDK, or a test with two parties) each
 * get their own, so neither reads the other's state or calls the other's callbacks.
 *
 * Each agent's state is made on first use and goes with the agent (a WeakMap: nothing here keeps an agent alive).
 *
 * A registration (the exchange host, a witness callback, the encounter-consent handler) can be made for one agent or,
 * with no agent given, as the process default. An agent reads its own registration when it has one, else the default.
 * The app has one agent and registers with no agent, so for it nothing changed.
 *
 * Only types are imported here, so any module can import this one without a cycle.
 */
import type { Agent } from '@credo-ts/core'

import type { WitnessConnectionState, WitnessSession } from '../context/WitnessConnectionProvider'
import type { ExchangeHost } from './host'

/** Where a credential offer on a connection stands. */
export type OfferStatus = 'pending' | 'offered' | 'failed'

/** A VRC kept for a witnessed exchange, to be wrapped in a VP once the witness's session challenge arrives. */
export interface PendingVrcData {
  connectionId: string
  myRelationshipDid: string
  myVerificationMethodId: string
  counterpartyRelationshipDid: string
  credential: any
  storedAt: Date
}

/**
 * A VRC whose issuance waits for the witness to finish. `credential` is the already-prepared VRC with evidence, so it
 * is reused and the person is not asked to confirm twice.
 */
export interface PendingVrcIssuance {
  connectionId: string
  myRelationshipDid: string
  counterpartyRelationshipDid: string
  credential?: any // Pre-built credential with evidence (from storeVrcForWitnessedExchange)
  biometricSkipped?: boolean
  useWitnessing?: boolean // Whether the user had witnessing enabled for this exchange
  enableReporting?: boolean // Whether the user had reporting enabled for this exchange
  storedAt: Date
}

/** Who a trust-task document came from and to, on which connection. */
export interface ExchangeInboundContext {
  connectionId: string
  senderDid: string
  recipientDid: string
}

/** A received trust-task document waiting on the person's answer. */
export interface PendingTaskDocument {
  document: Record<string, unknown>
  context: ExchangeInboundContext
}

/** A witness ceremony waiting on one response on its thread. */
export interface WitnessResponseWaiter {
  expectedType: string
  resolve: (doc: Record<string, unknown>) => void
  timer: ReturnType<typeof setTimeout>
}

export type WitnessAnnouncement = { name: string; did: string; eventName?: string | null }
export type WitnessNotificationCallback = (message: string, type: 'success' | 'error' | 'info') => void
/** The answer to a proposal that came to a shared-connect code this phone showed (key `enc:` + the code's `_id`). */
export type EncounterConsentHandler = (agent: Agent, key: string, accept: boolean) => Promise<void>

/** What a caller registers for the exchange: for one agent, or as the process default. */
export interface ExchangeRegistrations {
  /** What the exchange asks of whatever runs it (./host.ts). */
  host?: ExchangeHost
  /** Told of the witness's session challenge. */
  witnessSession?: (session: WitnessSession) => void
  /** Shows a notice about a witness event. */
  witnessNotification?: WitnessNotificationCallback
  /** Told when a witness announces itself on a connection. */
  witnessConnectionDetected?: (connectionId: string, announcement: WitnessAnnouncement) => void
  /** Checks that the connected witness can still be used. */
  witnessValidation?: () => Promise<boolean>
  /** The witness connection state. */
  witnessStateGetter?: () => WitnessConnectionState
  /** Answers a proposal that came to a shared-connect code. */
  encounterConsent?: EncounterConsentHandler
}

export interface ExchangeAgentState {
  // legacyOffer.ts, legacyDialect.ts, witnessLegacy.ts, credentialEvents.ts (set up by vrc-manager.ts)
  /** Session-challenge timeouts, by connection id. */
  sessionChallengeTimeouts: Map<string, NodeJS.Timeout>
  /** VRC offers already started, by connection id: a second trigger on the same connection is not a second offer. */
  connectionCredentialOffers: Map<string, OfferStatus>
  /** VRCs waiting on the witness's session challenge, by connection id. */
  pendingWitnessedVrcs: Map<string, PendingVrcData>
  /** VRC issuance waiting for the witness to finish, by connection id. */
  pendingVrcIssuanceAfterWitness: Map<string, PendingVrcIssuance>

  // exchange/relationship.ts
  /** Relationship DID creations under way, by counterparty DID: concurrent callers share the first one. */
  relationshipDidCreations: Map<string, Promise<string>>
  /** R-Card offers already started, by connection id. */
  connectionRCardOffers: Map<string, OfferStatus>

  // trust-tasks/ceremony.ts
  /**
   * When this agent sent each proposal, in this run, by exchange id: how late an acceptance came (lateStep.ts).
   * In memory and per agent, so it starts empty for a NEW agent object that replaces the old one in this process (a
   * failed restart, a shutdown and clear), as it does after the app restarts. Left that way on purpose: an
   * acceptance with no send time here is judged by queueWaitMs() alone, the same as after a restart.
   */
  proposeSentAt: Map<string, number>
  /** Proposals waiting on the person's consent, by connection id. */
  pendingProposals: Map<string, PendingTaskDocument>
  /** VRC deliveries under way, by `connectionId:exchangeId`. */
  inFlightVrcDeliveries: Set<string>

  // trust-tasks/builtinTasks.ts
  /** Credential-exchange queries waiting on the person's consent, by query document id. */
  pendingCredentialExchangeQueries: Map<string, PendingTaskDocument>

  // trust-tasks/witnessCeremony.ts
  /** Witness ceremonies waiting on a response, by thread id (= session id). */
  pendingWitnessResponses: Map<string, WitnessResponseWaiter>

  /** What was registered for this agent alone. */
  registrations: ExchangeRegistrations
}

const states = new WeakMap<Agent, ExchangeAgentState>()

/** What was registered with no agent given: what every agent without its own registration reads. */
const processDefaults: ExchangeRegistrations = {}

function emptyState(): ExchangeAgentState {
  return {
    sessionChallengeTimeouts: new Map(),
    connectionCredentialOffers: new Map(),
    pendingWitnessedVrcs: new Map(),
    pendingVrcIssuanceAfterWitness: new Map(),
    relationshipDidCreations: new Map(),
    connectionRCardOffers: new Map(),
    proposeSentAt: new Map(),
    pendingProposals: new Map(),
    inFlightVrcDeliveries: new Set(),
    pendingCredentialExchangeQueries: new Map(),
    pendingWitnessResponses: new Map(),
    registrations: {},
  }
}

/** This agent's exchange state: the same object every time for the same agent, made on first use. */
export function exchangeStateFor(agent: Agent): ExchangeAgentState {
  let state = states.get(agent)
  if (!state) {
    state = emptyState()
    states.set(agent, state)
  }
  return state
}

/** Register `value` under `key` for `agent`, or as the process default when no agent is given. */
export function registerForExchange<K extends keyof ExchangeRegistrations>(
  key: K,
  value: ExchangeRegistrations[K],
  agent?: Agent
): void {
  const target = agent ? exchangeStateFor(agent).registrations : processDefaults
  target[key] = value
}

/** What is registered under `key` for `agent`: its own registration if it has one, else the process default. */
export function registeredForExchange<K extends keyof ExchangeRegistrations>(
  key: K,
  agent?: Agent
): ExchangeRegistrations[K] {
  const own = agent ? states.get(agent)?.registrations[key] : undefined
  return own ?? processDefaults[key]
}
