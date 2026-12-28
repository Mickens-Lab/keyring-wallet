/**
 * The exchange host: what the relationship-credential exchange asks of whatever runs it. On a phone that is the
 * app (./appHost.ts, installed at agent setup): its stored preferences, its biometric prompt and hardware key, and its
 * toasts. The exchange code reads them only through here, so it runs without React or any UI.
 *
 * With no host installed, the default asks for nothing: every preference off, no signature, no notice.
 */
import type { Agent } from '@credo-ts/core'

import type { BuildEvidenceResult } from '../../../hardware-signing'
import type { BiometricConfirmationResult } from '../vrc-biometric'

/** The person's settings the exchange reads, each at the moment it needs it. */
export interface ExchangePreferences {
  /** Sign the relationship credential with the phone's hardware key too, after the person confirms. */
  hardwareSigning: boolean
  /** Have a witness check the exchange. */
  witnessing: boolean
  /** Confirm that the two phones are near each other. */
  locality: boolean
  /** Report the relationship to the witness. */
  witnessReporting: boolean
}

/** What a credential is being signed for: whose exchange, on which connection. */
export interface CredentialSigningContext {
  agent: Agent
  connectionId: string
  /** The other person's name as this side knows it, for the prompt. */
  counterpartyName: string
}

/** The result of asking the person and signing with the hardware key. */
export interface CredentialSignature {
  /** The person's answer, and the hardware signature when there is one. */
  biometric: BiometricConfirmationResult
  /** The evidence block built from the hardware signature; absent when the person did not confirm with one. */
  evidence?: BuildEvidenceResult
}

/** Something the person should be told about their exchange. */
export type ExchangeEvent =
  /** The credential went out without the hardware signature: the person's check was skipped. */
  | { type: 'issued-without-attestation' }
  /** The credential went out without a witness: the witness's check did not complete. */
  | { type: 'issued-without-witness'; reason: 'witness-did-not-complete' }
  /** The credential went out without a witness: the other person was not on the witness. */
  | { type: 'issued-without-witness'; reason: 'counterparty-not-on-witness'; counterpartyLabel: string }

export interface ExchangeHost {
  preferences(): Promise<ExchangePreferences>
  /** Ask the person, sign `payload` with the hardware key, and build the evidence block from that signature. */
  signForCredential(payload: string, ctx: CredentialSigningContext): Promise<CredentialSignature>
  notify(event: ExchangeEvent): void
}

/** The default host: nothing is preferred, nothing is signed, nobody is told. */
export const noopExchangeHost: ExchangeHost = {
  preferences: async () => ({ hardwareSigning: false, witnessing: false, locality: false, witnessReporting: false }),
  signForCredential: async () => ({
    biometric: { success: false, reason: 'not_available', timestamp: new Date().toISOString() },
  }),
  notify: () => undefined,
}

let host: ExchangeHost = noopExchangeHost

/** Install the host the exchange uses from now on (the app does it at agent setup). */
export function setExchangeHost(next: ExchangeHost): void {
  host = next
}

export function getExchangeHost(): ExchangeHost {
  return host
}

/** Whether a host other than the do-nothing default has been installed. */
export function isExchangeHostInstalled(): boolean {
  return host !== noopExchangeHost
}
