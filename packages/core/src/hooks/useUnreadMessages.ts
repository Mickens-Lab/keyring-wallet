import type { ChatEventRecord } from '../modules/agent-chat/records/ChatEventRecord'
import { isUnreadChatEvent } from '../modules/agent-chat/seen'
import { isConnectionExcludedFromNotifications } from './notifications'

/**
 * Whether a chat event counts as unread: a received message not yet seen, from a connection not left out of
 * notifications. The one rule an agent's unread count and a tapped notification's wait both use, so the two never
 * disagree. (Only an agent's chat stores chat events: this app has no conversation with a person.)
 */
export function isUnreadKeyringChatEvent(record: ChatEventRecord): boolean {
  return !isConnectionExcludedFromNotifications(record.connectionId) && isUnreadChatEvent(record)
}
