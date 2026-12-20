/**
 * Opening a connection from somewhere else in the app, with no conversation to open: the contact's page once the
 * relationship exists, and until then the exchange with them, which says where it stands.
 *
 * @module vrc/utils/openContact
 */
import type { Agent, W3cCredentialRecord } from '@credo-ts/core'

import { Screens, Stacks, type ContactCredentialDetails } from '../../../types/navigators'

import { getContactCredentialDetailsForConnection } from './vrcNameHelper'

/** The contact a connection has become, or null while it has no relationship on file (or nothing can be read). */
export async function contactForConnection(
  agent: Agent | undefined,
  connectionId: string
): Promise<ContactCredentialDetails | null> {
  if (!agent) return null
  try {
    const w3c = await (
      agent as unknown as { w3cCredentials?: { getAll(): Promise<W3cCredentialRecord[]> } }
    ).w3cCredentials?.getAll()
    return await getContactCredentialDetailsForConnection(agent, connectionId, w3c ?? [])
  } catch {
    return null
  }
}

/** Where `openContact` goes for a connection: a route in the contacts stack. */
export type ContactRoute =
  | { screen: Screens.ContactDetails; params: { contact: ContactCredentialDetails } }
  | { screen: Screens.Exchange; params: { connectionId: string } }

export async function contactRoute(agent: Agent | undefined, connectionId: string): Promise<ContactRoute> {
  const contact = await contactForConnection(agent, connectionId)
  return contact
    ? { screen: Screens.ContactDetails, params: { contact } }
    : { screen: Screens.Exchange, params: { connectionId } }
}

/**
 * Opens the contact's page, or the exchange with them while there is no page yet. `navigate` is a navigator that
 * reaches the contacts stack (any of the app's: a navigate bubbles up to the one that has the route).
 */
export async function openContact(
  agent: Agent | undefined,
  connectionId: string,
  navigate: (name: string, params?: object) => void
): Promise<void> {
  navigate(Stacks.ContactStack, await contactRoute(agent, connectionId))
}
