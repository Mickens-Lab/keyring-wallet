/**
 * Who one of the owner's own agents belongs to. Its own small module: the "Belongs to" line and the agent screens
 * both read it, and neither has to import the other.
 *
 * @module connected-agents/ownAgentOwner
 */
import type { AgentConnection } from './types'

/**
 * The owner of one of the owner's own agents (backlog 7, OWN-VDC; Plan §6, "read from the VDC's issuer, resolved to
 * the persona's name"): the stored grant's `issuer`, the persona that signed it, by its name. Where the record has no
 * stored grant, its `issuer` is not a string, or the issuer is not one of this phone's personas (no name), the record's
 * `ownerPersonaDid`; an issuer that is another of the phone's personas than `ownerPersonaDid` names that persona, since
 * the grant is what that persona signed.
 */
export function ownAgentOwner(
  record: Pick<AgentConnection, 'ownerPersonaDid' | 'vdcGrant'>,
  ownerName: (did: string) => string
): string {
  const issuer = record.vdcGrant?.issuer
  return (typeof issuer === 'string' && ownerName(issuer)) || ownerName(record.ownerPersonaDid)
}
