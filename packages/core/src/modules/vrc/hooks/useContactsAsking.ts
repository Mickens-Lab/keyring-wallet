/**
 * The contacts whose request waits for this phone's person: "Is this you?" (contacts/continuity) and "asks you to
 * confirm" (trust-tasks/confirmItsYou). Contacts lists them, so one that was put off, or arrived while the app was
 * closed, has a way in from the list: each prompt comes back on its own only when the app next starts.
 *
 * Both stores hold what is still open: a continuity prompt until it is answered or lapses, a confirm request until it
 * is answered or its time is past. Either runs out with no event, so while any is listed the list is read again on a
 * clock. Confirm requests are listed only with the "Confirm it's you" switch on.
 *
 * The stores are read in an event, a timer or an effect, never while a component is drawn (a state's first value, a
 * state updater): reading the continuity store lets a lapsed prompt go, which tells its other listeners.
 *
 * @module vrc/hooks/useContactsAsking
 */
import { useEffect, useState } from 'react'

import { confirmEvents, confirmPromptStore } from '../../trust-tasks/confirmItsYou'
import { isConfirmItsYouEnabled } from '../../trust-tasks/module/confirmItsYouFlag'
import { continuityPromptStore } from '../contacts/continuity'

export interface ContactAsking {
  connectionId: string
  kind: 'continuity' | 'confirm'
  /** The asking contact, as this phone knows them on this connection. */
  asker: string
}

/** How often the list is read again while a request is on it. */
export const ASKING_CLOCK_MS = 15 * 1000

/** The list as the stores have it now: "Is this you?" first (newest first), then the confirm requests. */
export function contactsAsking(): ContactAsking[] {
  const continuity = continuityPromptStore
    .all()
    .map(({ connectionId, asker }) => ({ connectionId, kind: 'continuity' as const, asker }))
  const confirm = isConfirmItsYouEnabled()
    ? confirmPromptStore.list().map(({ connectionId, asker }) => ({ connectionId, kind: 'confirm' as const, asker }))
    : []
  return [...continuity, ...confirm]
}

const same = (a: ContactAsking[], b: ContactAsking[]) =>
  a.length === b.length &&
  a.every((ask, i) => ask.connectionId === b[i].connectionId && ask.kind === b[i].kind && ask.asker === b[i].asker)

export function useContactsAsking(): ContactAsking[] {
  // Empty at first, and read in the effect below (at once): a read here would be during the first render.
  const [asking, setAsking] = useState<ContactAsking[]>([])

  useEffect(() => {
    const refresh = () => {
      const next = contactsAsking()
      // The same list keeps its identity, so a read that changed nothing draws nothing.
      setAsking((before) => (same(before, next) ? before : next))
    }
    refresh()
    const names = ['prompt', 'promptCleared'] as const
    for (const name of names) {
      continuityPromptStore.on(name, refresh)
      confirmEvents.on(name, refresh)
    }
    return () => {
      for (const name of names) {
        continuityPromptStore.off(name, refresh)
        confirmEvents.off(name, refresh)
      }
    }
  }, [])

  const listed = asking.length > 0
  useEffect(() => {
    if (!listed) return
    const timer = setInterval(() => {
      const next = contactsAsking()
      setAsking((before) => (same(before, next) ? before : next))
    }, ASKING_CLOCK_MS)
    return () => clearInterval(timer)
  }, [listed])

  return asking
}
