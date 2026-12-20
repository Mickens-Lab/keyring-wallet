/**
 * Above the Contacts list: one bar for each contact whose request waits for an answer ("Is this you?", "asks you to
 * confirm"), opening that contact's page, where the request is answered. Nothing when there is none.
 *
 * @module vrc/components/ContactsAsking
 */
import { useAgent } from '@bifold/react-hooks'
import { useNavigation } from '@react-navigation/native'
import React from 'react'
import { useTranslation } from 'react-i18next'
import { StyleSheet, TouchableOpacity, View } from 'react-native'

import { ThemedText } from '../../../components/texts/ThemedText'
import { useTheme } from '../../../contexts/theme'
import { testIdWithKey } from '../../../utils/testable'
import { useContactsAsking, type ContactAsking } from '../hooks/useContactsAsking'
import { openContact } from '../utils/openContact'

const styles = StyleSheet.create({
  // The Contacts list's own background, so the bars read as its top.
  list: { gap: 8, paddingHorizontal: 16, paddingTop: 8, backgroundColor: '#F5F5F5' },
  bar: { minHeight: 48, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16, justifyContent: 'center' },
  text: { color: '#FFFFFF', fontWeight: '600' },
})

const AskingBar: React.FC<{ ask: ContactAsking }> = ({ ask }) => {
  const { t } = useTranslation()
  const { agent } = useAgent()
  const { ColorPalette } = useTheme()
  const navigation = useNavigation()
  const named = { asker: ask.asker || t('ContactDetails.UnnamedContact'), interpolation: { escapeValue: false } }
  const words = t(ask.kind === 'continuity' ? 'Relationship.ContinuityBar' : 'ConfirmItsYou.PromptTitle', named)
  return (
    <TouchableOpacity
      style={[styles.bar, { backgroundColor: ColorPalette.brand.primary }]}
      onPress={() => {
        // Over the tabs, as a contact's row opens the page.
        const nav = navigation.getParent() ?? navigation
        void openContact(
          agent as never,
          ask.connectionId,
          (nav as unknown as { navigate: (name: string, params?: object) => void }).navigate
        )
      }}
      testID={testIdWithKey('ContactAsking')}
      accessibilityRole="button"
      accessibilityLabel={words}
    >
      <ThemedText style={styles.text}>{words}</ThemedText>
    </TouchableOpacity>
  )
}

const ContactsAsking: React.FC = () => {
  const asking = useContactsAsking()
  if (asking.length === 0) return null
  return (
    <View style={styles.list} testID={testIdWithKey('ContactsAsking')}>
      {asking.map((ask) => (
        <AskingBar key={`${ask.kind} ${ask.connectionId}`} ask={ask} />
      ))}
    </View>
  )
}

export default ContactsAsking
