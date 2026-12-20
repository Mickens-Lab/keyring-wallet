/**
 * What waits for this person's answer: credential offers and proof requests, newest first. Wallet lists them and
 * its tab counts them, now that no conversation carries them.
 *
 * Left out, as the notifications leave them out: anything from a connection excluded from notifications (a
 * witness), and the offers the app deals with by itself (a contact card, and any fresh offer while it is classified).
 *
 * @module hooks/useWaitingForYou
 */
import { useCredentialByState, useProofByState } from '@bifold/react-hooks'
import {
  DidCommCredentialExchangeRecord,
  DidCommCredentialState,
  DidCommProofExchangeRecord,
  DidCommProofState,
} from '@credo-ts/didcomm'
import { useMemo } from 'react'

import { isOfferTheAppHandles } from '../modules/vrc/utils/offerTags'

import { isConnectionExcludedFromNotifications, useExclusionVersion } from './notifications'

export type WaitingForYou =
  | { kind: 'offer'; id: string; connectionId?: string; createdAt: Date }
  | { kind: 'request'; id: string; connectionId?: string; createdAt: Date }

const excluded = (connectionId?: string) => Boolean(connectionId && isConnectionExcludedFromNotifications(connectionId))

/** The list, from the offers received and the proof requests received as the agent holds them. */
export function waitingForYou(
  offers: DidCommCredentialExchangeRecord[],
  requests: DidCommProofExchangeRecord[]
): WaitingForYou[] {
  return [
    ...offers
      .filter((offer) => !excluded(offer.connectionId) && !isOfferTheAppHandles(offer))
      .map((offer) => ({
        kind: 'offer' as const,
        id: offer.id,
        connectionId: offer.connectionId,
        createdAt: offer.createdAt,
      })),
    ...requests
      .filter((request) => !excluded(request.connectionId))
      .map((request) => ({
        kind: 'request' as const,
        id: request.id,
        connectionId: request.connectionId,
        createdAt: request.createdAt,
      })),
  ].sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime())
}

/**
 * The Wallet tab's count and what a screen reader says for the tab: "Wallet" alone with nothing waiting, and no
 * badge; with something, the count and "Wallet, 2 waiting for your answer".
 */
export function walletTabBadge(
  count: number,
  t: (key: string, options?: Record<string, unknown>) => string
): { badge: number | undefined; label: string } {
  return count > 0
    ? { badge: count, label: `${t('TabStack.Wallet')}, ${t('TabStack.WaitingForAnswer', { count })}` }
    : { badge: undefined, label: t('TabStack.Wallet') }
}

export function useWaitingForYou(): WaitingForYou[] {
  const offers = useCredentialByState(DidCommCredentialState.OfferReceived)
  const requests = useProofByState(DidCommProofState.RequestReceived)
  // Read again when a connection is excluded or let back in.
  const exclusionVersion = useExclusionVersion()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- exclusionVersion is the signal that the exclusions changed
  return useMemo(() => waitingForYou(offers, requests), [offers, requests, exclusionVersion])
}
