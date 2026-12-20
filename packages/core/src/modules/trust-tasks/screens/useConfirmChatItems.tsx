/**
 * The "Confirm it's you" cards for one chat (ConfirmChatCard.tsx), as items the chat lists among its messages.
 *
 * Read from the records Confirm it's you already keeps, never written to the chat: this phone's requests to the
 * contact (confirmAsksOn; the newest is a full card, older ones a quiet line each) and the contact's request to this
 * phone (the live prompt, else the kept CONFIRM_PROMPT record). So nothing here is in a chat export or backup, Clear
 * chat does not touch a request, and each card follows the request's own expiry, not the chat's timer.
 *
 * When they are read, and read again, is useConfirmRecords' (events, a clock at the soonest expiry, back in view, the
 * app back to the front). With the switch off (or either remote off) there are no items at all.
 *
 * @module trust-tasks/screens/useConfirmChatItems
 */
import React, { useMemo } from 'react'

import type { ExtendedChatMessage } from '../../../components/chat/ChatMessage'
import { Role } from '../../../types/chat'

import ConfirmChatCard, { type ConfirmChatEntry } from './ConfirmChatCard'
import { useConfirmRecords } from './useConfirmRecords'

export function useConfirmChatItems(connectionId: string | undefined, name: string): ExtendedChatMessage[] {
  const { on, asks, theirs, reload, tick } = useConfirmRecords(connectionId)

  return useMemo(() => {
    if (!on || !connectionId) return []
    const item = (id: string, createdAt: string, role: Role, entry: ConfirmChatEntry): ExtendedChatMessage => ({
      _id: id,
      text: '',
      createdAt: new Date(createdAt),
      user: { _id: role },
      confirmCard: true,
      renderEvent: () => <ConfirmChatCard entry={entry} connectionId={connectionId} name={name} onChanged={reload} />,
    })
    const items = asks.map((ask, index) =>
      item(`confirm-ask-${ask.threadId}`, ask.askedAt, Role.me, { side: 'mine', ask, newest: index === 0 })
    )
    if (theirs)
      items.push(
        item(`confirm-prompt-${connectionId}-${theirs.prompt.receivedAt}`, theirs.prompt.receivedAt, Role.them, {
          side: 'theirs',
          prompt: theirs.prompt,
          ...(theirs.answeredAt ? { answeredAt: theirs.answeredAt } : {}),
        })
      )
    return items
    // tick: re-render the cards when a time runs out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, connectionId, asks, theirs, name, reload, tick])
}

export default useConfirmChatItems
