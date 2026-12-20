/**
 * Above the Contacts list: one bar for each relationship exchange that has started and not finished, opening the
 * exchange with that person. Nothing when there is none.
 *
 * @module vrc/components/ExchangesInFlight
 */
import { useNavigation } from '@react-navigation/native'
import React from 'react'
import { useTranslation } from 'react-i18next'
import { StyleSheet, TouchableOpacity, View } from 'react-native'

import { ThemedText } from '../../../components/texts/ThemedText'
import { useTheme } from '../../../contexts/theme'
import { useConnectionDisplayName } from '../../../hooks/connections'
import { Screens, Stacks } from '../../../types/navigators'
import { testIdWithKey } from '../../../utils/testable'
import { useExchangesInFlight, type ExchangeInFlight } from '../hooks/useExchangesInFlight'

const styles = StyleSheet.create({
  // The Contacts list's own background, so the bars read as its top.
  list: { gap: 8, paddingHorizontal: 16, paddingTop: 8, backgroundColor: '#F5F5F5' },
  bar: { minHeight: 48, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16, justifyContent: 'center' },
  text: { color: '#FFFFFF', fontWeight: '600' },
})

const ExchangeBar: React.FC<{ exchange: ExchangeInFlight }> = ({ exchange }) => {
  const { t } = useTranslation()
  const { ColorPalette } = useTheme()
  const navigation = useNavigation()
  const name = useConnectionDisplayName(exchange.connectionId)
  const named = { name, interpolation: { escapeValue: false } }
  const words =
    exchange.kind === 'held'
      ? `${t('LateStep.WaitingBar', named)} · ${t('LateStep.Finish')}`
      : name
        ? t('Exchange.Title', named)
        : t('Exchange.TitleUnnamed')
  return (
    <TouchableOpacity
      style={[styles.bar, { backgroundColor: ColorPalette.brand.primary }]}
      onPress={() => {
        // Over the tabs, as a scan opens it.
        const nav = navigation.getParent() ?? navigation
        ;(nav as unknown as { navigate: (name: string, params?: object) => void }).navigate(Stacks.ContactStack, {
          screen: Screens.Exchange,
          params: { connectionId: exchange.connectionId },
        })
      }}
      testID={testIdWithKey('ExchangeInFlight')}
      accessibilityRole="button"
      accessibilityLabel={words}
    >
      <ThemedText style={styles.text}>{words}</ThemedText>
    </TouchableOpacity>
  )
}

const ExchangesInFlight: React.FC = () => {
  const exchanges = useExchangesInFlight()
  if (exchanges.length === 0) return null
  return (
    <View style={styles.list} testID={testIdWithKey('ExchangesInFlight')}>
      {exchanges.map((exchange) => (
        <ExchangeBar key={exchange.connectionId} exchange={exchange} />
      ))}
    </View>
  )
}

export default ExchangesInFlight
