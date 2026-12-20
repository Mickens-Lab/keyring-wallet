/**
 * "Waiting for you" at the top of Messages: the room offers waiting for the member, as one stack. Soonest first, by
 * each room's end; offers with no date last, in the order they came. At most two cards, then a row with how many
 * more, which opens them all. All of them, or one community's under its chip; nothing at all when none wait.
 *
 * @module components/messages/WaitingForYou
 */
import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet, View } from 'react-native'
import Icon from 'react-native-vector-icons/MaterialCommunityIcons'

import { useTheme } from '../../contexts/theme'
import { RoomOfferCardItem } from '../../modules/rooms/components/RoomOfferCard'
import type { RoomOffer } from '../../modules/rooms/types'
import { useRoomOffersWaiting } from '../../modules/rooms/useRoomOffersCount'
import { testIdWithKey } from '../../utils/testable'
import { ThemedText } from '../texts/ThemedText'

/** How many cards show before the rest fold into a count. */
export const WAITING_SHOWN = 2

export const WaitingForYouIds = {
  stack: 'MessagesWaitingForYou',
  fold: 'MessagesWaitingForYouMore',
} as const

export type WaitingItem = { kind: 'offer'; offer: RoomOffer }

const dateOf = (item: WaitingItem): number | undefined => {
  const iso = item.offer.validUntil
  const ms = iso ? Date.parse(iso) : NaN
  return Number.isFinite(ms) ? ms : undefined
}

/** Soonest first by date; anything without one last, in the order it came. */
export function waitingOrder(items: readonly WaitingItem[]): WaitingItem[] {
  return items
    .map((item, i) => ({ item, i, at: dateOf(item) }))
    .sort((a, b) =>
      a.at !== undefined && b.at !== undefined
        ? a.at - b.at || a.i - b.i
        : a.at !== undefined
          ? -1
          : b.at !== undefined
            ? 1
            : a.i - b.i
    )
    .map(({ item }) => item)
}

export interface WaitingForYouProps {
  /** Only this community's (its chip); all when absent. */
  communityDid?: string
  onOpenOffer: (offerId: string) => void
}

export const WaitingForYou: React.FC<WaitingForYouProps> = ({ communityDid, onOpenOffer }) => {
  const { t } = useTranslation()
  const { ColorPalette } = useTheme()
  const offers = useRoomOffersWaiting(communityDid)
  const [expanded, setExpanded] = useState(false)

  const items = waitingOrder(offers.map((offer) => ({ kind: 'offer' as const, offer })))
  if (items.length === 0) return null
  const more = items.length - WAITING_SHOWN
  const shown = expanded || more <= 0 ? items : items.slice(0, WAITING_SHOWN)
  const styles = StyleSheet.create({
    list: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 6, gap: 8 },
    fold: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 44,
      paddingHorizontal: 12,
      borderRadius: 12,
      backgroundColor: ColorPalette.brand.secondaryBackground,
    },
    foldText: { fontSize: 15, fontWeight: '700', color: ColorPalette.brand.primary },
  })
  return (
    <View style={styles.list} testID={testIdWithKey(WaitingForYouIds.stack)}>
      {shown.map((item) => (
        <RoomOfferCardItem key={`offer ${item.offer.offerId}`} offer={item.offer} onOpen={onOpenOffer} />
      ))}
      {more > 0 ? (
        <Pressable
          style={styles.fold}
          onPress={() => setExpanded(!expanded)}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          testID={testIdWithKey(WaitingForYouIds.fold)}
        >
          <ThemedText style={styles.foldText}>
            {expanded ? t('MessagesList.WaitingShowFewer') : t('MessagesList.WaitingMore', { count: more })}
          </ThemedText>
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={22} color={ColorPalette.brand.primary} />
        </Pressable>
      ) : null}
    </View>
  )
}

export default WaitingForYou
