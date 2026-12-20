/**
 * The badges client's leg to each community: a task sent as the identity the phone joined it with
 * (`createCommunityTaskAsMember`), so badges open nothing new and sign as no one else. With sessions phase B on, a
 * community's ask goes over its identity's own session.
 *
 * @module badges/agentBadgesBackend
 */
import type { Agent } from '@credo-ts/core'

import { createCommunityTaskAsMember } from '../trust-tasks/module/communityTaskAsMember'

import type { BadgesBackend } from './badgeService'

export function createAgentBadgesBackend(agent: Agent, options: { mediatorDid?: string } = {}): BadgesBackend {
  return { communityTask: createCommunityTaskAsMember(agent, { ...options, reason: 'badges' }) }
}
