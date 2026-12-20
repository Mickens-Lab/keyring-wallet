/**
 * One Trust Task to a community, sent as the identity this phone joined it with. Nothing new is opened: it goes over
 * the identity's own session where that is open, and otherwise over the shared session, held as that identity while
 * the task runs (`vtiAgent.holding`), as joining and leaving a community already do.
 *
 * With no identity kept for the community, or one whose keys are not on the phone yet, nothing is asked and the
 * refusal is named (`VtiNoIdentity`, `VtiKeysNotHeld`), so a screen can say what happened: the session would
 * otherwise fail at its sign-in and read as a community that didn't answer.
 *
 * @module trust-tasks/module/communityTaskAsMember
 */
import type { Agent } from '@credo-ts/core'

import { isSessionsPerIdentityOn } from './sessionsPerIdentitySwitch'
import { canConnectAs, personaForCommunity, VtiKeysNotHeld, VtiNoIdentity } from './sharedIdentity'
import { vtiAgent, VtiNoOwnSession } from './vtiAgent'
import { GenericRecordsCommunityStore } from './VtiCommunityStore'
import { GenericRecordsIdentityStore } from './VtiIdentityStore'
import { GenericRecordsTspPeerRevisionStore } from './vtiTsp'

export type CommunityTaskAsMember = (
  communityDid: string,
  type: string,
  payload: Record<string, unknown>
) => Promise<unknown>

export interface CommunityTaskOptions {
  mediatorDid?: string
  /** What holds the shared session, as its holder names it in the logs and to a caller it keeps waiting. */
  reason: string
}

export function createCommunityTaskAsMember(agent: Agent, options: CommunityTaskOptions): CommunityTaskAsMember {
  const identityStore = new GenericRecordsIdentityStore(agent)
  const communityStore = new GenericRecordsCommunityStore(agent)
  return async (communityDid, type, payload) => {
    // The identity kept for this community, or the one its membership names when it was kept only for another
    // community (sharedIdentity). None: a named refusal the screens word, not a community that didn't answer.
    const persona = await personaForCommunity(identityStore, communityStore, communityDid)
    if (!persona) {
      // The kind only: which community is not logged (log privacy rule).
      agent.config?.logger?.warn?.(
        `[Community] no identity for the community: nothing asked (noIdentity, ${options.reason})`
      )
      throw new VtiNoIdentity(`${options.reason}: this phone holds no identity for that community`)
    }
    // Its keys not on the phone yet (an identity brought back, or kept for a second community while the first held
    // its copies in the wallet's store): the session could not open, and would say only that it failed. The agent's
    // session-open sweep borrows them (sharedIdentity).
    if (!canConnectAs(persona)) {
      agent.config?.logger?.warn?.(
        `[Community] the identity's keys are not on the phone yet: nothing asked (keysNotHeld, ${options.reason})`
      )
      throw new VtiKeysNotHeld(`${options.reason}: this identity's keys are not on this phone yet`)
    }
    // The identity's own session, where it is open: no sign-in or hold of the shared session is needed, and one
    // community's ask does not wait on another's. Only a session that turned out not to be open falls back, and that
    // is said before anything is sent: a write never goes out twice.
    if (isSessionsPerIdentityOn() && vtiAgent.ownSessionOpen(persona.did)) {
      try {
        return await vtiAgent.communityTaskAs(persona, communityDid, type, payload)
      } catch (error) {
        if (!(error instanceof VtiNoOwnSession)) throw error
      }
    }
    return vtiAgent.holding(
      agent,
      options.mediatorDid,
      persona,
      () => vtiAgent.communityTask(communityDid, type, payload),
      {
        peerRevisionStore: new GenericRecordsTspPeerRevisionStore(agent),
        reason: options.reason,
        background: false,
      }
    )
  }
}
