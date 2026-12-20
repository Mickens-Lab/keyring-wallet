/**
 * The contact's "Confirm it's you" request to this phone, on the contact's page: the same card that answers it
 * anywhere (ConfirmChatCard, behind the phone's own lock), read from the record Confirm it's you keeps.
 *
 * The page draws it in two places, and a request shows in exactly one of them:
 *  - `place="top"`: a request that waits for an answer, and for as long as the page stays up after that, so the card
 *    answered (or run out of time) in front of the person stays where they saw it, in full;
 *  - `place="safety"`: one already settled when the page opened: a record, one line that opens.
 * `seenOpen` is the page's own note of the requests its top has shown open; both places read it, so the one answered
 * at the top does not also appear below.
 *
 * Nothing with the switch off (read at every render, here and in the card), or with no request on this connection.
 *
 * @module trust-tasks/screens/TheirConfirmRequest
 */
import React from 'react'

import ConfirmChatCard, { theirStatusOf } from './ConfirmChatCard'
import { useConfirmRecords } from './useConfirmRecords'

interface Props {
  connectionId: string
  /** The contact's name, as their page shows it. */
  name: string
  place: 'top' | 'safety'
  seenOpen: Set<string>
}

const TheirConfirmRequest: React.FC<Props> = ({ connectionId, name, place, seenOpen }) => {
  const { on, theirs, reload } = useConfirmRecords(connectionId)
  if (!on || !theirs) return null
  // One per request: a new request from the same contact is a new card, with none of the last one's state.
  const key = `${connectionId}-${theirs.prompt.receivedAt}`
  const open = theirStatusOf(theirs.prompt) === 'open'
  if (place === 'top') {
    if (open) seenOpen.add(key)
    if (!seenOpen.has(key)) return null
  } else if (open || seenOpen.has(key)) return null
  return (
    <ConfirmChatCard
      key={key}
      entry={{ side: 'theirs', prompt: theirs.prompt, ...(theirs.answeredAt ? { answeredAt: theirs.answeredAt } : {}) }}
      connectionId={connectionId}
      name={name}
      onChanged={reload}
    />
  )
}

export default TheirConfirmRequest
