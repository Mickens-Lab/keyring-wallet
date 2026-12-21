/**
 * The "Confirm it's you" requests on one connection, as the records Confirm it's you already keeps: this phone's
 * requests to the contact (confirmAsksOn, newest first) and the contact's request to this phone (the live prompt, else
 * the kept CONFIRM_PROMPT record).
 *
 * Read again on every Confirm it's you event for this connection, and on a clock at the soonest expiry, since no
 * event says a request ran out of time. Also read again when the screen comes back into view and when the app comes
 * back to the front: a safety net only, so a missed event can never leave a card stale until the screen is left
 * (278.19, where the event fired before the answer was kept; confirmItsYou now fires it after). With the switch off
 * (or either remote off) nothing is read.
 *
 * @module trust-tasks/screens/useConfirmRecords
 */
import { useAgent } from '@bifold/react-hooks'
import { useIsFocused } from '@react-navigation/native'
import { useCallback, useEffect, useState } from 'react'
import { AppState } from 'react-native'

import {
  CONFIRM_PROMPT,
  confirmAsksOn,
  confirmEvents,
  confirmPromptStore,
  confirmStatusOf,
  type ConfirmAsk,
  type ConfirmPrompt,
} from '../confirmItsYou'
import { isConfirmItsYouEnabled } from '../module/confirmItsYouFlag'

import { theirStatusOf } from './ConfirmRequestCard'

/** The contact's request as this phone keeps it, with the time it was answered when the record says. */
export type Theirs = { prompt: ConfirmPrompt; answeredAt?: string }

async function theirsOn(
  agent: { genericRecords: { findAllByQuery: (query: Record<string, string>) => Promise<{ content: unknown }[]> } },
  connectionId: string
): Promise<Theirs | undefined> {
  const live = confirmPromptStore.get(connectionId)
  if (live) return { prompt: live }
  const [record] = (await agent.genericRecords.findAllByQuery({ recordType: CONFIRM_PROMPT, connectionId })) ?? []
  const kept = record?.content as ConfirmPrompt | undefined
  if (!kept?.connectionId || !kept.expiresAt) return undefined
  return { prompt: kept, ...(kept.answeredAt ? { answeredAt: kept.answeredAt } : {}) }
}

/** The soonest time a card changes on its own: a waiting request or an open prompt running out. */
function nextDue(asks: ConfirmAsk[], theirs: Theirs | undefined, now = Date.now()): number | undefined {
  const times = [
    ...asks.filter((ask) => confirmStatusOf(ask, now) === 'waiting').map((ask) => Date.parse(ask.expiresAt)),
    ...(theirs && theirStatusOf(theirs.prompt, now) === 'open' ? [Date.parse(theirs.prompt.expiresAt)] : []),
  ].filter((at) => Number.isFinite(at) && at > now)
  return times.length > 0 ? Math.min(...times) : undefined
}

export interface ConfirmRecords {
  /** The switch, as read at this render. */
  on: boolean
  asks: ConfirmAsk[]
  theirs: Theirs | undefined
  /** Reads the records again (after a card changed a request). */
  reload: () => void
  /** Counts up when a time runs out, so what is drawn from the records is drawn again. */
  tick: number
}

export function useConfirmRecords(connectionId: string | undefined): ConfirmRecords {
  const { agent } = useAgent()
  const on = isConfirmItsYouEnabled()
  const [asks, setAsks] = useState<ConfirmAsk[]>([])
  const [theirs, setTheirs] = useState<Theirs | undefined>()
  const [tick, setTick] = useState(0)

  const load = useCallback(async () => {
    if (!agent || !connectionId) return
    setAsks(await confirmAsksOn(agent, connectionId).catch(() => []))
    setTheirs(await theirsOn(agent as never, connectionId).catch(() => undefined))
  }, [agent, connectionId])

  useEffect(() => {
    if (!on) return
    void load()
    const refresh = (event: { connectionId?: string }) => {
      if (event?.connectionId === connectionId) void load()
    }
    const names = ['asked', 'answered', 'prompt', 'promptCleared'] as const
    for (const event of names) confirmEvents.on(event, refresh)
    return () => {
      for (const event of names) confirmEvents.off(event, refresh)
    }
  }, [on, load, connectionId])

  // The safety net: back in view (a screen opened over this one was closed), or the app back to the front.
  const focused = useIsFocused()
  useEffect(() => {
    if (on && focused) void load()
  }, [on, focused, load])
  useEffect(() => {
    if (!on) return
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void load()
    })
    return () => subscription.remove()
  }, [on, load])

  // A clock, not only events: no answer may ever come, and the card must still change when the time is up.
  useEffect(() => {
    if (!on) return
    const due = nextDue(asks, theirs)
    if (due === undefined) return
    const timer = setTimeout(() => setTick((n) => n + 1), Math.min(due - Date.now() + 50, 30000))
    return () => clearTimeout(timer)
  }, [on, asks, theirs, tick])

  const reload = useCallback(() => void load(), [load])
  return { on, asks, theirs, reload, tick }
}

export default useConfirmRecords
