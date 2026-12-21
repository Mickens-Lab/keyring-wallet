/**
 * How many messages from the owner's agents are unread, for the agent's row in Contacts and the count on the Contacts
 * tab. The Messages tab and its badge said this before; with no Messages tab, an agent's message that came while its
 * toast was missed would otherwise show on no row and no tab.
 *
 * Counted by the rule the chat itself clears: a received message not yet seen (`isUnreadKeyringChatEvent`), in the
 * chat of an agent the Contacts list shows (`agentContacts`). An agent with no row there (expired, revoked, removed,
 * still pairing) counts for nothing, so the tab never carries a count no row can clear. With agent connect off,
 * nothing is read and the count is zero.
 *
 * Read from the phone's own records and stored chat events; nothing is asked of the VTA.
 *
 * @module connected-agents/chat/agentUnread
 */
import { useAgent } from '@bifold/react-hooks'
import type { Agent } from '@credo-ts/core'
import { useEffect, useMemo, useState } from 'react'

import { isUnreadKeyringChatEvent } from '../../../hooks/useUnreadMessages'
import { useAllChatEvents } from '../../agent-chat/chatEventsStore'
import type { ChatEventRecord } from '../../agent-chat/records/ChatEventRecord'
import { isAgentConnectEnabled } from '../agentConnectFlag'
import { agentContacts } from '../status'
import { AgentConnectionStore } from '../store'
import type { AgentConnection } from '../types'

import { chatConnectionOf } from './useAgentChat'

export interface AgentUnread {
  /** Unread messages by agent record id; an agent with none is absent. */
  byAgent: Record<string, number>
  total: number
}

const NONE: AgentUnread = { byAgent: {}, total: 0 }

/** The counts, from the agents' records and every chat's stored events (undefined until read: nothing is unread). */
export function agentUnread(
  records: readonly AgentConnection[],
  events: ReadonlyMap<string, ChatEventRecord[]> | undefined,
  now: number
): AgentUnread {
  if (!events) return NONE
  const byId = new Map(records.map((record) => [record.id, record]))
  const byAgent: Record<string, number> = {}
  let total = 0
  for (const { agentId } of agentContacts(records, now)) {
    const record = byId.get(agentId)
    if (!record) continue
    const unread = (events.get(chatConnectionOf(record)) ?? []).filter(isUnreadKeyringChatEvent).length
    if (unread === 0) continue
    byAgent[agentId] = unread
    total += unread
  }
  return total === 0 ? NONE : { byAgent, total }
}

/**
 * The counts, kept current: the records are read again whenever the stored chat events change (a message arriving, a
 * chat marking its messages seen), which is also when the count can change.
 */
export function useAgentUnread(): AgentUnread {
  const { agent } = useAgent()
  const on = isAgentConnectEnabled()
  const events = useAllChatEvents()
  const [records, setRecords] = useState<AgentConnection[]>([])
  useEffect(() => {
    if (!agent || !on) return
    let live = true
    void new AgentConnectionStore(agent as unknown as Agent).list().then(
      (read) => live && setRecords(read),
      // A read that fails leaves the last records: the count is then at worst the last one known.
      () => undefined
    )
    return () => {
      live = false
    }
  }, [agent, on, events])
  return useMemo(() => (on ? agentUnread(records, events, Date.now()) : NONE), [on, records, events])
}

/**
 * The Contacts tab's count and what a screen reader says for the tab: "Contacts" alone with nothing unread, and no
 * badge; with something, the count and "Contacts, 2 unread messages".
 */
export function contactsTabBadge(
  count: number,
  t: (key: string, options?: Record<string, unknown>) => string
): { badge: number | undefined; label: string } {
  return count > 0
    ? { badge: count, label: `${t('TabStack.Contacts')}, ${t('MessagesList.Unread', { count })}` }
    : { badge: undefined, label: t('TabStack.Contacts') }
}
