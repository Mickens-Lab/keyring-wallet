/**
 * What the credential-exchange prompt says about a candidate: its name, who issued it, and when.
 *
 * Read as the Wallet reads the credential elsewhere (`getCredentialForDisplay`: a module's own display for its kind
 * of credential, OpenID4VCI metadata, the credential's own `name`, its last type), and from the credential itself when
 * the record cannot be read that way. An issuer with no name is shown by its identifier, never as "Unknown". A
 * credential with no name of its own has none here (not the display's English "Credential"): the prompt names it in
 * the reader's language.
 */
import { W3cCredentialRecord, W3cV2CredentialRecord } from '@credo-ts/core'

import { getCredentialForDisplay } from '../../openid/display'
import { formatDate, sanitizeString } from '../../openid/utils/utils'
import type { CredentialExchangeCandidate } from '../credentialExchangeMatch'

export interface CredentialExchangeSummary {
  /** The credential's name; none when it has no name of its own (the prompt shows a translated one). */
  name?: string
  issuer: string
  /** The issue date as the Wallet writes dates, when the credential states one. */
  issued?: string
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim().length > 0 ? v : undefined)

/** The name `getCredentialForDisplay` gives a credential that has none: English, so not shown as a name. */
const DISPLAY_UNNAMED = 'Credential'

function fromCredential(credential: Record<string, unknown>): CredentialExchangeSummary {
  const types = Array.isArray(credential.type) ? credential.type.filter((t): t is string => typeof t === 'string') : []
  const lastType = types.length > 1 ? types[types.length - 1] : undefined
  const issuerJson = credential.issuer
  const issuerObject =
    issuerJson && typeof issuerJson === 'object' ? (issuerJson as Record<string, unknown>) : undefined
  const issuedRaw = text(credential.issuanceDate) ?? text(credential.validFrom)
  const issuedDate = issuedRaw ? new Date(issuedRaw) : undefined
  return {
    name: text(credential.name) ?? (lastType && !lastType.startsWith('http') ? sanitizeString(lastType) : undefined),
    issuer: text(issuerObject?.name) ?? text(issuerObject?.id) ?? text(issuerJson) ?? '',
    issued: issuedDate && !Number.isNaN(issuedDate.getTime()) ? formatDate(issuedDate) : undefined,
  }
}

export function credentialExchangeSummary(candidate: CredentialExchangeCandidate): CredentialExchangeSummary {
  const own = fromCredential(candidate.credentialJson)
  const record = candidate.record
  if (!(record instanceof W3cCredentialRecord || record instanceof W3cV2CredentialRecord)) return own
  try {
    const display = getCredentialForDisplay(record)
    const issuerName = text(display.display.issuer?.name)
    const displayName = text(display.display.name)
    return {
      name: displayName && displayName !== DISPLAY_UNNAMED ? displayName : own.name,
      issuer: issuerName && issuerName !== 'Unknown' ? issuerName : own.issuer,
      issued: text(display.metadata?.issuedAt) ?? own.issued,
    }
  } catch {
    return own
  }
}
