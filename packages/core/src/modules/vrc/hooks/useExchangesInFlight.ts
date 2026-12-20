/**
 * The relationship exchanges that have started on this phone and not finished: a step held for both people, or a
 * flow still running (this phone working, or waiting on the other one). Contacts lists them, since a connection has
 * no row there until its relationship exists, and the exchange screen is otherwise reached only straight from a scan.
 *
 * Both stores are in memory: after the app restarts, a held step comes back with its kept hold, and a flow that was
 * waiting does not.
 *
 * @module vrc/hooks/useExchangesInFlight
 */
import { useMemo, useSyncExternalStore } from 'react'

import { lateStepStore } from '../lateStep'
import { vrcFlowStore } from '../witnessStatusStore'

import { flowOverlayShown } from './useVrcFlow'

export interface ExchangeInFlight {
  connectionId: string
  /** 'held': a step waits for both people to be here. 'working': the exchange is running or waiting on the other phone. */
  kind: 'held' | 'working'
}

/** The list as the stores have it now: held steps first, then the running flows that are not also held. */
export function exchangesInFlight(): ExchangeInFlight[] {
  const held = lateStepStore.heldConnections()
  const working = vrcFlowStore.connectionsWithStatus().filter((id) => !held.includes(id) && flowOverlayShown(id))
  return [
    ...held.map((connectionId) => ({ connectionId, kind: 'held' as const })),
    ...working.map((connectionId) => ({ connectionId, kind: 'working' as const })),
  ]
}

const subscribe = (listener: () => void) => {
  lateStepStore.on('change', listener)
  vrcFlowStore.on('flowUpdate', listener)
  return () => {
    lateStepStore.off('change', listener)
    vrcFlowStore.off('flowUpdate', listener)
  }
}

// A string, so the snapshot is the same value while the list is: useSyncExternalStore compares by identity.
const snapshot = () =>
  exchangesInFlight()
    .map((exchange) => `${exchange.kind} ${exchange.connectionId}`)
    .join('\n')

export function useExchangesInFlight(): ExchangeInFlight[] {
  const key = useSyncExternalStore(subscribe, snapshot)
  return useMemo(
    () =>
      key
        ? key.split('\n').map((line) => {
            const at = line.indexOf(' ')
            return { kind: line.slice(0, at) as ExchangeInFlight['kind'], connectionId: line.slice(at + 1) }
          })
        : [],
    [key]
  )
}
