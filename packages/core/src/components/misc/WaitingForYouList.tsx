/**
 * Above the Wallet's credentials: what waits for this person. One row for each credential offer and proof request,
 * saying what it is and who sent it, opening the screen that answers it; and, under their own heading, one for each
 * answer to a proof request this phone sent that has not been looked at, opening what was received. Nothing when
 * nothing waits.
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
  const what =
    item.kind === 'offer'
      ? t('CredentialOffer.NewCredentialOffer')
      : item.kind === 'request'
        ? t('ProofRequest.NewProofRequest')
        : t('Credentials.AnswerReceived')
  const testID = item.kind === 'offer' ? 'WaitingOffer' : item.kind === 'request' ? 'WaitingRequest' : 'WaitingAnswer'
  return (
    <TouchableOpacity
      style={[
        styles.row,
        { borderColor: ColorPalette.brand.primary, backgroundColor: ColorPalette.brand.secondaryBackground },
      ]}
      onPress={() => {
        // Over the tabs, where a notice for it opened: the screen that answers it, or for an answer what was received
        // (opening it marks the answer seen, and it leaves this list).
        const nav = (navigation.getParent() ?? navigation) as unknown as {
          navigate: (name: string, params?: object) => void
        }
        if (item.kind === 'answer')
          nav.navigate(Stacks.ContactStack, {
            screen: Screens.ProofDetails,
            params: { recordId: item.id, isHistory: true },
          })
        else
          nav.navigate(Stacks.ConnectionStack, {
            screen: Screens.Connection,
            params: item.kind === 'offer' ? { credentialId: item.id } : { proofId: item.id },
          })
      }}
      testID={testIdWithKey(testID)}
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
  // To answer first; then what came back for this phone's own requests, under its own heading.
  const toAnswer = waiting.filter((item) => item.kind !== 'answer')
  const answers = waiting.filter((item) => item.kind === 'answer')
  return (
    <View style={styles.list} testID={testIdWithKey('WaitingForYou')}>
      {toAnswer.length > 0 && (
        <ThemedText variant="headingFour" accessibilityRole="header">
          {t('Credentials.WaitingForYou')}
        </ThemedText>
      )}
      {toAnswer.map((item) => (
        <WaitingRow key={`${item.kind}:${item.id}`} item={item} />
      ))}
      {answers.length > 0 && (
        <ThemedText variant="headingFour" accessibilityRole="header">
          {t('Credentials.AnswersToYou')}
        </ThemedText>
      )}
      {answers.map((item) => (
        <WaitingRow key={`${item.kind}:${item.id}`} item={item} />
      ))}
    </View>
  )
}

export default WaitingForYouList
