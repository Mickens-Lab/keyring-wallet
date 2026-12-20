/**
 * What waits for this person: credential offers and proof requests to answer, and the answers to proof requests
 * this phone sent that have not been looked at yet, newest first. Wallet lists them and its tab counts them, now
 * that no conversation carries them.
 *
 * Left out, as the notifications leave them out: anything from a connection excluded from notifications (a
 * witness), and the offers the app deals with by itself (a contact card, and any fresh offer while it is classified).
 * An answer leaves the list once its details were opened (ProofDetails marks it seen).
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

import { isConnectionExcludedFromNotifications, isUnseenProofAnswer, useExclusionVersion } from './notifications'

export type WaitingForYou =
  | { kind: 'offer'; id: string; connectionId?: string; createdAt: Date }
  | { kind: 'request'; id: string; connectionId?: string; createdAt: Date }
  | { kind: 'answer'; id: string; connectionId?: string; createdAt: Date }

const excluded = (connectionId?: string) => Boolean(connectionId && isConnectionExcludedFromNotifications(connectionId))

/** The states of a proof request this phone sent once its answer is in. */
export const ANSWERED_STATES: DidCommProofState[] = [DidCommProofState.Done, DidCommProofState.PresentationReceived]

/**
 * The list, from the offers received, the proof requests received, and the proof exchanges that are answered or done
 * (`answered`: only the answers to this phone's own requests, not yet looked at, are kept), as the agent holds them.
 */
export function waitingForYou(
  offers: DidCommCredentialExchangeRecord[],
  requests: DidCommProofExchangeRecord[],
  answered: DidCommProofExchangeRecord[] = []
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
    ...answered
      .filter((answer) => !excluded(answer.connectionId) && isUnseenProofAnswer(answer))
      .map((answer) => ({
        kind: 'answer' as const,
        id: answer.id,
        connectionId: answer.connectionId,
        createdAt: answer.createdAt,
      })),
  ].sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime())
}

/**
 * The Wallet tab's count and what a screen reader says for the tab: "Wallet" alone with nothing waiting, and no
 * badge; with something, the count and "Wallet, 2 waiting for you".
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
  const answered = useProofByState(ANSWERED_STATES)
  // Read again when a connection is excluded or let back in.
  const exclusionVersion = useExclusionVersion()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- exclusionVersion is the signal that the exclusions changed
  return useMemo(() => waitingForYou(offers, requests, answered), [offers, requests, answered, exclusionVersion])
}
