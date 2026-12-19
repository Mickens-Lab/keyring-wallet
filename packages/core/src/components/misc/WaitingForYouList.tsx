/**
 * Above the Wallet's credentials: what waits for an answer. One row for each credential offer and proof request,
 * saying what it is and who sent it, opening the screen that answers it. Nothing when nothing waits.
 *
 * @module components/misc/WaitingForYouList
 */
import { useNavigation } from '@react-navigation/native'
import React from 'react'
import { useTranslation } from 'react-i18next'
import { StyleSheet, TouchableOpacity, View } from 'react-native'
import Icon from 'react-native-vector-icons/MaterialCommunityIcons'

import { useTheme } from '../../contexts/theme'
import { useConnectionDisplayName } from '../../hooks/connections'
import { useWaitingForYou, type WaitingForYou } from '../../hooks/useWaitingForYou'
import { Screens, Stacks } from '../../types/navigators'
import { testIdWithKey } from '../../utils/testable'
import { ThemedText } from '../texts/ThemedText'

const styles = StyleSheet.create({
  list: { gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  row: {
    minHeight: 56,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  words: { flex: 1 },
})

const WaitingRow: React.FC<{ item: WaitingForYou }> = ({ item }) => {
  const { t } = useTranslation()
  const { ColorPalette } = useTheme()
  const navigation = useNavigation()
  const from = useConnectionDisplayName(item.connectionId)
  const what = item.kind === 'offer' ? t('CredentialOffer.NewCredentialOffer') : t('ProofRequest.NewProofRequest')
  return (
    <TouchableOpacity
      style={[
        styles.row,
        { borderColor: ColorPalette.brand.primary, backgroundColor: ColorPalette.brand.secondaryBackground },
      ]}
      onPress={() => {
        // The screen that answers it, over the tabs: where a notice for it opened.
        const nav = navigation.getParent() ?? navigation
        ;(nav as unknown as { navigate: (name: string, params?: object) => void }).navigate(Stacks.ConnectionStack, {
          screen: Screens.Connection,
          params: item.kind === 'offer' ? { credentialId: item.id } : { proofId: item.id },
        })
      }}
      testID={testIdWithKey(item.kind === 'offer' ? 'WaitingOffer' : 'WaitingRequest')}
      accessibilityRole="button"
      accessibilityLabel={from ? `${what}, ${from}` : what}
    >
      <View style={styles.words}>
        <ThemedText variant="bold">{what}</ThemedText>
        {Boolean(from) && <ThemedText variant="labelSubtitle">{from}</ThemedText>}
      </View>
      <Icon name="chevron-right" size={24} color={ColorPalette.brand.primary} />
    </TouchableOpacity>
  )
}

const WaitingForYouList: React.FC = () => {
  const { t } = useTranslation()
  const waiting = useWaitingForYou()
  if (waiting.length === 0) return null
  return (
    <View style={styles.list} testID={testIdWithKey('WaitingForYou')}>
      <ThemedText variant="headingFour" accessibilityRole="header">
        {t('Credentials.WaitingForYou')}
      </ThemedText>
      {waiting.map((item) => (
        <WaitingRow key={`${item.kind}:${item.id}`} item={item} />
      ))}
    </View>
  )
}

export default WaitingForYouList
