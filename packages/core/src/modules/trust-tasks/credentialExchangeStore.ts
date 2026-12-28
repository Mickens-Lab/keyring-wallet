import { EventEmitter } from 'events'

import type { CredentialExchangeCandidate } from './credentialExchangeMatch'

/**
 * Credential Exchange Query Store
 *
 * Mirrors `modules/vrc/witnessStatusStore.ts`'s `vrcFlowStore.proposalPrompts`
 * pattern (a Trust Task arrives, a consent prompt is surfaced, the user's
 * answer resolves it) for `credential-exchange/query` — a verifier asking to
 * see a credential, rather than a peer proposing a relationship. Kept as its
 * own store rather than folded into `vrcFlowStore`: this is not VRC-specific,
 * and a wallet may hold prompts from more than one verifier connection at
 * once, so entries are keyed by the QUERY DOCUMENT's own id, not by
 * connectionId (unlike `RelationshipProposalPrompt`, where one connection has
 * at most one pending proposal at a time).
 */
export interface CredentialExchangeQueryPrompt {
  /** The query document's own `id` — how the answer is correlated back. */
  queryId: string
  connectionId: string
  verifierLabel: string
  /** The verifier's stated reason for asking (payload.purpose, REQUIRED). */
  purpose: string
  /**
   * Every credential that answers the query, as the prompt shows them; empty
   * when none does (the prompt says so, and nothing can be sent).
   */
  candidates: CredentialExchangeCandidate[]
  /**
   * The person must pick one before Share: more than one answers, or one
   * answers only because the query names no particular kind of credential.
   * Otherwise the single candidate is shown as the one that is sent.
   */
  choiceRequired: boolean
}

class CredentialExchangeStore extends EventEmitter {
  private queryPrompts: Map<string, CredentialExchangeQueryPrompt> = new Map()
  /**
   * Who can answer each prompt, by query id: a token for the agent the query came to (the ceremony passes that
   * agent's exchange state). The prompts are process-wide and the agent's pending queries are not: when a NEW agent
   * replaces the old one in this process (a failed restart, a shutdown and clear), the old one's prompts can no longer
   * be answered, and are abandoned rather than left asking.
   */
  private owners: Map<string, object> = new Map()

  /**
   * Surface a credential-exchange query for user consent ('queryPrompt' event). `owner`, when given, is the token of
   * the agent that holds the query and can answer it (see {@link abandonQueryPromptsNotFor}).
   */
  setQueryPrompt(prompt: CredentialExchangeQueryPrompt, owner?: object): void {
    this.queryPrompts.set(prompt.queryId, prompt)
    if (owner) this.owners.set(prompt.queryId, owner)
    else this.owners.delete(prompt.queryId)
    this.emit('queryPrompt', prompt)
  }

  getQueryPrompt(queryId: string): CredentialExchangeQueryPrompt | undefined {
    return this.queryPrompts.get(queryId)
  }

  /** The token of the agent a prompt was surfaced for; undefined when it was given none, or there is no prompt. */
  queryPromptOwner(queryId: string): object | undefined {
    return this.owners.get(queryId)
  }

  /** The first pending prompt, if any — what a global consent modal renders. */
  getAnyQueryPrompt(): CredentialExchangeQueryPrompt | undefined {
    return this.queryPrompts.values().next().value
  }

  clearQueryPrompt(queryId: string): void {
    this.queryPrompts.delete(queryId)
    this.owners.delete(queryId)
    this.emit('queryPromptCleared', { queryId })
  }

  /**
   * Abandon every prompt surfaced for an agent other than the one `owner` stands for: that agent is gone, and an
   * answer would reach one that never received the query. Each is cleared ('queryPromptCleared'), nothing is sent.
   * A prompt given no owner is kept. Returns the query ids abandoned.
   */
  abandonQueryPromptsNotFor(owner: object): string[] {
    const abandoned = [...this.owners].filter(([, by]) => by !== owner).map(([queryId]) => queryId)
    for (const queryId of abandoned) this.clearQueryPrompt(queryId)
    return abandoned
  }
}

export const credentialExchangeStore = new CredentialExchangeStore()
