/**
 * The developer switch for agent connect's rooms tier, P1 (its screens, and the two "Your memories" entrances).
 * Off unless a developer turns it on, and off whenever agent
 * connect itself is off: P1 is its own tier (a P1 screen is not walked or required by the P0 gate), so a build that
 * turns agent connect on does not also show the rooms screens.
 *
 * A module-level switch, like agentConnectFlag.ts: the app sets it from its developer settings at start-up.
 *
 * In every build, store builds included, and off by default (Alberto, 2026-11-30: "we dont need to gate the room too").
 * No build value decides it.
 *
 * @module connected-agents/agentRoomsFlag
 */

import { isAgentConnectEnabled } from './agentConnectFlag'

let agentRoomsEnabled = false

/** Turn agent connect's rooms tier on or off (developer setting). It takes effect only with agent connect on. */
export function setAgentRoomsEnabled(enabled: boolean): void {
  agentRoomsEnabled = enabled
}

/** Whether agent connect's rooms tier is on: its own switch, and agent connect's. */
export function isAgentRoomsEnabled(): boolean {
  return agentRoomsEnabled && isAgentConnectEnabled()
}
