/**
 * Disappearing messages (rich-messaging-plan.md §4.6): whether a message's text may be shown outside its chat.
 *
 * @module components/chat/disappearing
 */

import type { ChatTimer } from '../../modules/chat/timer'

/**
 * Whether a message's text stays inside its chat (rich-messaging-plan.md §4.6, §5): it was sent with a timer, or its
 * chat has one on, or the chat's timer is not known yet (`undefined`). The rule the message toast shows a message's
 * text by.
 */
export function hidesText(chatTimer: ChatTimer | null | undefined, expiresIn: number | undefined): boolean {
  return chatTimer === undefined || (chatTimer?.expiresIn ?? 0) > 0 || (expiresIn ?? 0) > 0
}
