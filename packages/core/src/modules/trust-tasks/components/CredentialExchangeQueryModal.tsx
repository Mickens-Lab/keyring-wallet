/**
 * CredentialExchangeQueryModal
 *
 * The trust-task dialect's consent moment for `credential-exchange/query`:
 * a verifier asks to see a credential, stating why (payload.purpose). This
 * bottom-sheet shows the request and, before anything is shared, exactly
 * which credential would go out: its card, its name, who issued it and when,
 * and the claims the query names, with what the credential holds for each.
 *
 * - One credential answers: it is shown as the one that will be shared, and
 *   Share sends it.
 * - Several answer, or the query names no particular kind of credential (only
 *   `VerifiableCredential`): none is chosen for the person. Each is listed as
 *   a choice, Share stays off until one is tapped, and tapping another moves
 *   the choice (the selected card is outlined, as in the proof request's
 *   change-credential list).
 * - None answers: the sheet says so, and its only button closes it; nothing
 *   is sent.
 *
 * On Share the wallet builds and sends `credential-exchange/present` with the
 * credential shown or chosen — on Decline, nothing is sent (the spec defines
 * no `#response`/error for `query`).
 *
 * Self-contained container: subscribes to credentialExchangeStore's
 * queryPrompt events, so it can be mounted once at the root (beside
 * RelationshipProposalModal). Uses the same bottom-sheet pattern for visual
 * consistency.
 */

import { useAgent } from '@bifold/react-hooks'
import React, { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import Button, { ButtonType } from '../../../components/buttons/Button'
import CredentialCardGen from '../../../components/misc/CredentialCardGen'
import SafeAreaModal from '../../../components/modals/SafeAreaModal'
import { ThemedText } from '../../../components/texts/ThemedText'
import { useTheme } from '../../../contexts/theme'
import { testIdWithKey } from '../../../utils/testable'
import { isOpenIDCredentialRecord } from '../../openid/credentialRecord'
import { exchangeStateFor } from '../../vrc/exchange/agentState'
import { respondToCredentialExchangeQuery } from '../ceremony'
import type { CredentialExchangeCandidate } from '../credentialExchangeMatch'
import { credentialExchangeStore, CredentialExchangeQueryPrompt } from '../credentialExchangeStore'
import { credentialExchangeSummary } from './credentialExchangeSummary'

const CredentialExchangeQueryModal: React.FC = () => {
  const { agent } = useAgent()
  const { ColorPalette, SelectedCredTheme } = useTheme()
  const { t } = useTranslation()
  const [prompt, setPrompt] = useState<CredentialExchangeQueryPrompt | undefined>(() =>
    credentialExchangeStore.getAnyQueryPrompt()
  )
  const [busy, setBusy] = useState(false)
  // The credential the person tapped, when the prompt asks them to choose. Never set for them.
  const [chosen, setChosen] = useState<string | undefined>(undefined)

  useEffect(() => {
    const refresh = () => setPrompt(credentialExchangeStore.getAnyQueryPrompt())
    credentialExchangeStore.on('queryPrompt', refresh)
    credentialExchangeStore.on('queryPromptCleared', refresh)
    return () => {
      credentialExchangeStore.off('queryPrompt', refresh)
      credentialExchangeStore.off('queryPromptCleared', refresh)
    }
  }, [])

  // A NEW agent replacing the old one in this process (a failed restart, a shutdown and clear) cannot answer the
  // old one's queries: their prompts are abandoned, not left asking. Nothing changes while the agent stays the same.
  // "Not this agent" stands for "replaced" because the app runs one agent at a time. A host running two agents at once
  // (exchange/session.ts allows one client per agent) that mounts this modal for one of them would abandon the other
  // agent's live prompts too: such a host must not mount it, or this must abandon only the agent that was replaced.
  useEffect(() => {
    if (agent) credentialExchangeStore.abandonQueryPromptsNotFor(exchangeStateFor(agent))
  }, [agent])

  // A new request starts with nothing chosen.
  const queryId = prompt?.queryId
  useEffect(() => setChosen(undefined), [queryId])

  const candidates = prompt?.candidates ?? []
  const choiceRequired = prompt?.choiceRequired ?? true
  // The credential Share sends: the only one when no choice is asked, else the one the person tapped.
  const toShare = choiceRequired
    ? candidates.find((candidate) => candidate.id === chosen)?.id
    : candidates.length === 1
      ? candidates[0].id
      : undefined

  const respond = useCallback(
    async (accept: boolean) => {
      if (!agent || !prompt || busy) return
      if (accept && !toShare) return
      setBusy(true)
      try {
        await respondToCredentialExchangeQuery(agent, prompt.queryId, accept, accept ? toShare : undefined)
      } finally {
        setBusy(false)
      }
    },
    [agent, prompt, busy, toShare]
  )

  if (!prompt) return null

  const styles = StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.5)',
      justifyContent: 'flex-end',
    },
    safeAreaView: {
      // Past a large text size, or with several credentials listed, the sheet is taller than the screen: it stops
      // at its top and scrolls, so the buttons are reached only past the credentials.
      flexShrink: 1,
      backgroundColor: ColorPalette.brand.modalPrimaryBackground,
      borderTopRightRadius: 20,
      borderTopLeftRadius: 20,
    },
    container: {
      paddingHorizontal: 24,
      paddingBottom: 24,
      paddingTop: 24,
    },
    title: {
      textAlign: 'center',
      marginBottom: 12,
    },
    body: {
      textAlign: 'center',
      marginBottom: 12,
    },
    reason: {
      marginBottom: 20,
      gap: 2,
    },
    intro: {
      marginBottom: 12,
    },
    candidate: {
      borderWidth: 1,
      borderColor: ColorPalette.grayscale.lightGrey,
      borderRadius: 15,
      padding: 12,
      gap: 10,
      marginBottom: 12,
    },
    row: { gap: 2 },
    selected: { color: ColorPalette.semantic.focus },
    noMatch: {
      textAlign: 'center',
      marginBottom: 24,
    },
    buttonSpacer: {
      height: 12,
    },
  })

  const details = (candidate: CredentialExchangeCandidate, index: number) => {
    const summary = credentialExchangeSummary(candidate)
    return (
      <>
        {isOpenIDCredentialRecord(candidate.record) ? <CredentialCardGen credential={candidate.record} /> : null}
        <ThemedText variant="bold" testID={testIdWithKey(`CredentialExchangeQueryName-${index}`)}>
          {summary.name ?? t('CredentialExchangeQuery.UnnamedCredential')}
        </ThemedText>
        <View style={styles.row}>
          <ThemedText variant="labelSubtitle">{t('CredentialExchangeQuery.Issuer')}</ThemedText>
          <ThemedText testID={testIdWithKey(`CredentialExchangeQueryIssuer-${index}`)}>{summary.issuer}</ThemedText>
        </View>
        <View style={styles.row}>
          <ThemedText variant="labelSubtitle">{t('CredentialExchangeQuery.Issued')}</ThemedText>
          <ThemedText testID={testIdWithKey(`CredentialExchangeQueryIssued-${index}`)}>
            {summary.issued ?? t('CredentialExchangeQuery.IssuedUnknown')}
          </ThemedText>
        </View>
        {candidate.requestedClaims.length > 0 ? (
          <View style={styles.row} testID={testIdWithKey(`CredentialExchangeQueryClaims-${index}`)}>
            <ThemedText variant="labelSubtitle">{t('CredentialExchangeQuery.Requested')}</ThemedText>
            {candidate.requestedClaims.map((claim) => (
              <ThemedText key={claim.path.join('.')}>
                {claim.value === undefined ? claim.path.join('.') : `${claim.path.join('.')}: ${claim.value}`}
              </ThemedText>
            ))}
          </View>
        ) : null}
      </>
    )
  }

  const generic = candidates.some((candidate) => candidate.generic)

  return (
    <SafeAreaModal visible transparent animationType="slide">
      <SafeAreaView style={styles.overlay} edges={['top']}>
        <SafeAreaView style={styles.safeAreaView} edges={['bottom']}>
          <ScrollView bounces={false} contentContainerStyle={styles.container}>
            <ThemedText variant="headingThree" style={styles.title}>
              {t('CredentialExchangeQuery.Title')}
            </ThemedText>
            <ThemedText style={styles.body}>
              {t('CredentialExchangeQuery.Asks', { name: prompt.verifierLabel })}
            </ThemedText>
            <View style={styles.reason}>
              <ThemedText variant="labelSubtitle">{t('CredentialExchangeQuery.Reason')}</ThemedText>
              <ThemedText testID={testIdWithKey('CredentialExchangeQueryPurpose')}>{prompt.purpose}</ThemedText>
            </View>
            {candidates.length === 0 ? (
              <>
                <ThemedText style={styles.noMatch} testID={testIdWithKey('CredentialExchangeQueryNoMatch')}>
                  {t('CredentialExchangeQuery.NoMatch')}
                </ThemedText>
                <Button
                  title={t('Global.Close')}
                  accessibilityLabel={t('Global.Close')}
                  testID={testIdWithKey('CredentialExchangeQueryClose')}
                  buttonType={ButtonType.Secondary}
                  onPress={() => respond(false)}
                  disabled={busy}
                />
              </>
            ) : (
              <>
                {choiceRequired ? (
                  <ThemedText style={styles.intro} testID={testIdWithKey('CredentialExchangeQueryChoose')}>
                    {t(generic ? 'CredentialExchangeQuery.ChooseAny' : 'CredentialExchangeQuery.Choose')}
                  </ThemedText>
                ) : (
                  <ThemedText style={styles.intro} testID={testIdWithKey('CredentialExchangeQueryWillShare')}>
                    {t('CredentialExchangeQuery.WillShare')}
                  </ThemedText>
                )}
                {candidates.map((candidate, index) => {
                  if (!choiceRequired)
                    return (
                      <View
                        key={candidate.id}
                        style={styles.candidate}
                        testID={testIdWithKey(`CredentialExchangeQueryCandidate-${index}`)}
                      >
                        {details(candidate, index)}
                      </View>
                    )
                  const selected = candidate.id === chosen
                  return (
                    <TouchableOpacity
                      key={candidate.id}
                      accessibilityRole="radio"
                      accessibilityState={{ selected, checked: selected }}
                      accessibilityLabel={t('CredentialExchangeQuery.SelectCredential')}
                      testID={testIdWithKey(`CredentialExchangeQueryCandidate-${index}`)}
                      onPress={() => setChosen(candidate.id)}
                      disabled={busy}
                      style={[styles.candidate, selected ? SelectedCredTheme : undefined]}
                    >
                      {selected ? (
                        <ThemedText
                          variant="bold"
                          style={styles.selected}
                          testID={testIdWithKey('CredentialExchangeQuerySelected')}
                        >
                          {t('CredentialExchangeQuery.Selected')}
                        </ThemedText>
                      ) : null}
                      {details(candidate, index)}
                    </TouchableOpacity>
                  )
                })}
                <Button
                  title={t('Global.Share')}
                  accessibilityLabel={t('Global.Share')}
                  testID={testIdWithKey('CredentialExchangeQueryShare')}
                  buttonType={ButtonType.Primary}
                  onPress={() => respond(true)}
                  disabled={busy || !toShare}
                />
                <View style={styles.buttonSpacer} />
                <Button
                  title={t('Global.Decline')}
                  accessibilityLabel={t('Global.Decline')}
                  testID={testIdWithKey('CredentialExchangeQueryDecline')}
                  buttonType={ButtonType.Secondary}
                  onPress={() => respond(false)}
                  disabled={busy}
                />
              </>
            )}
          </ScrollView>
        </SafeAreaView>
      </SafeAreaView>
    </SafeAreaModal>
  )
}

export default CredentialExchangeQueryModal
