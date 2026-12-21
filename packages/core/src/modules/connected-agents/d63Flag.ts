/**
 * The developer switch for sign-in style pairing with a number check (the `d63` in these names).
 * Off by default, in every build. Off means today's pairing stays as it is. The default flips only
 * after it has worked on a real VTA.
 *
 * A module-level switch, like `agentConnectFlag`: the Developer screen's row sets it.
 *
 * @module connected-agents/d63Flag
 */

let d63PairingEnabled = false

/** Turn sign-in style pairing on or off (developer setting). */
export function setD63PairingEnabled(enabled: boolean): void {
  d63PairingEnabled = enabled
}

/** Whether sign-in style pairing is on. */
export function isD63PairingEnabled(): boolean {
  return d63PairingEnabled
}
