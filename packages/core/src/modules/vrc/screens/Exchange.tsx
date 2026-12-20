/**
 * A relationship exchange with one contact, on a screen of its own: what the exchange is doing, the wait on the
 * other phone, a step that arrived late, the confirmation, and an exchange that did not finish. It opens after a
 * scan, where the conversation used to, and draws nothing of a conversation.
 *
 * The state is `useVrcFlowInProgress`'s and the late-step store's, as it was for the overlay the conversation
 * carried: this screen shows it, and changes none of the exchange.
 *
 * @module vrc/screens/Exchange
 */
import type { W3cCredentialRecord } from '@credo-ts/core'
import { useAgent } from '@bifold/react-hooks'
import { DidCommCredentialState, DidCommProofState } from '@credo-ts/didcomm'
import { useNavigation } from '@react-navigation/native'
import type { StackNavigationProp, StackScreenProps } from '@react-navigation/stack'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ScrollView, StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import Button, { ButtonType } from '../../../components/buttons/Button'
import { ThemedText } from '../../../components/texts/ThemedText'
import { useNetwork } from '../../../contexts/network'
import { useTheme } from '../../../contexts/theme'
import { useConnectionDisplayName } from '../../../hooks/connections'
import { useCredentialsByConnectionId } from '../../../hooks/credentials'
import { useProofsByConnectionId } from '../../../hooks/proofs'
import { ContactStackParams, RootStackParams, Screens, Stacks, TabStacks } from '../../../types/navigators'
import { testIdWithKey } from '../../../utils/testable'
import TheirConfirmRequest from '../../trust-tasks/screens/TheirConfirmRequest'
import ContinuityRequestCard from '../components/ContinuityRequestCard'
import FlowProgressBar from '../components/FlowProgressBar'
import { LateStepHeldCard, WaitingSinceCard } from '../components/LateStepCards'
import { useHeldStep, useTickingNow } from '../hooks/useLateStep'
import { isPeerWaitStatus, useVrcFlowInProgress } from '../hooks/useVrcFlow'
import { askPeerReady, lateStepStore, stopExchange } from '../lateStep'
import { isOfferTheAppHandles } from '../utils/offerTags'
import { getContactCredentialDetailsForConnection } from '../utils/vrcNameHelper'
import { vrcFlowStore } from '../witnessStatusStore'

type ExchangeProps =
  | StackScreenProps<ContactStackParams, Screens.Exchange>
  | StackScreenProps<RootStackParams, Screens.Exchange>

/** Which of the screen's states is showing; its `testID` carries it, so a test or a walk can say which one it met. */
export type ExchangeView =
  | 'held'
  | 'heldLater'
  | 'didNotFinish'
  | 'waiting'
  | 'working'
  | 'needsYou'
  | 'confirmed'
  | 'connected'

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  body: { gap: 14, alignSelf: 'stretch' },
  centered: { textAlign: 'center' },
  bar: { alignSelf: 'center' },
  ask: { gap: 8 },
  warning: { fontSize: 36, textAlign: 'center' },
})

const ExchangeScreen: React.FC<ExchangeProps> = ({ route }) => {
  if (!route?.params) {
    throw new Error('Exchange route params were not set properly')
  }
  const { connectionId } = route.params
  const { t } = useTranslation()
  const { agent } = useAgent()
  const { ColorPalette } = useTheme()
  const { assertNetworkConnected } = useNetwork()
  const navigation = useNavigation<StackNavigationProp<RootStackParams | ContactStackParams>>()
  const name = useConnectionDisplayName(connectionId)
  const named = { name, interpolation: { escapeValue: false } }
  // The "asks you to confirm" requests this screen has shown open (TheirConfirmRequest): kept for the screen's life.
  const confirmSeenOpen = useRef(new Set<string>()).current

  const flow = useVrcFlowInProgress(connectionId)
  const heldStep = useHeldStep(connectionId)
  const now = useTickingNow(Boolean(heldStep && !heldStep.dismissed) || flow.waitingOnPeer)
  const waitingSince = flow.waitingOnPeer ? vrcFlowStore.getStatusSince(connectionId) : undefined
  const [busy, setBusy] = useState(false)

  // What this contact sent that still needs an answer here. A contact on a build that exchanges by offers sends the
  // relationship card as an offer to accept, and the conversation was where it showed: without it, the way in is here.
  const credentials = useCredentialsByConnectionId(connectionId)
  const proofs = useProofsByConnectionId(connectionId)
  // Not the offers the app accepts by itself (a contact card) or is still classifying: the conversation and the
  // notifications leave those out too.
  const offers = credentials.filter(
    (record) => record.state === DidCommCredentialState.OfferReceived && !isOfferTheAppHandles(record)
  )
  const requests = proofs.filter((record) => record.state === DidCommProofState.RequestReceived)
  const needsYou = offers.length + requests.length > 0

  useEffect(() => {
    assertNetworkConnected()
  }, [assertNetworkConnected])

  useEffect(() => {
    navigation.setOptions({ title: name })
  }, [navigation, name])

  const toContacts = useCallback(() => {
    const nav = navigation.getParent() ?? navigation
    ;(nav as unknown as { navigate: (name: string, params?: object) => void }).navigate(TabStacks.ContactStack, {
      screen: Screens.Contacts,
    })
  }, [navigation])

  // A contact's page takes the whole contact, which exists once the relationship does; before that, Contacts.
  const toContact = useCallback(async () => {
    const w3c = await (
      agent as unknown as { w3cCredentials?: { getAll(): Promise<W3cCredentialRecord[]> } }
    )?.w3cCredentials
      ?.getAll()
      .catch(() => [] as W3cCredentialRecord[])
    const contact = agent ? await getContactCredentialDetailsForConnection(agent, connectionId, w3c ?? []) : null
    if (!contact) return toContacts()
    const nav = navigation.getParent() ?? navigation
    ;(nav as unknown as { navigate: (name: string, params?: object) => void }).navigate(Stacks.ContactStack, {
      screen: Screens.ContactDetails,
      params: { contact },
    })
  }, [agent, connectionId, navigation, toContacts])

  const onCheckReady = useCallback(async () => {
    if (!agent || busy) return
    setBusy(true)
    try {
      await askPeerReady(agent, connectionId)
    } catch (e) {
      agent.config.logger.warn(`[VRC:LateStep] ready-check not sent: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }, [agent, busy, connectionId])

  const onStop = useCallback(() => {
    if (!agent) return
    void stopExchange(agent, connectionId).catch((e: Error) =>
      agent.config.logger.warn(`[VRC:LateStep] stop not sent: ${e.message}`)
    )
  }, [agent, connectionId])

  // The exchange carries on without this screen: the wait is hidden until the other phone moves it on.
  const onWaitInBackground = useCallback(() => {
    flow.onDismissWaiting()
    toContacts()
  }, [flow, toContacts])

  const toAsk = useCallback(
    (params: { credentialId: string } | { proofId: string }) => {
      const nav = navigation.getParent() ?? navigation
      ;(nav as unknown as { navigate: (name: string, params?: object) => void }).navigate(Stacks.ConnectionStack, {
        screen: Screens.Connection,
        params,
      })
    },
    [navigation]
  )

  // Something to answer comes before "confirmed" and "connected": neither is the whole truth while it waits.
  const settled = !flow.inProgress || flow.confirmed
  const view: ExchangeView = heldStep
    ? heldStep.dismissed
      ? 'heldLater'
      : 'held'
    : settled
      ? needsYou
        ? 'needsYou'
        : flow.confirmed
          ? 'confirmed'
          : 'connected'
      : flow.timedOut
        ? 'didNotFinish'
        : flow.waitingOnPeer
          ? 'waiting'
          : 'working'

  let body: React.ReactNode
  switch (view) {
    case 'held':
      body = (
        <LateStepHeldCard
          name={name}
          held={heldStep!}
          now={now}
          onCheck={() => void onCheckReady()}
          onNotNow={() => lateStepStore.dismiss(connectionId)}
          onStop={() => lateStepStore.dismiss(connectionId, true)}
          busy={busy}
        />
      )
      break
    case 'heldLater':
      body = (
        <>
          <ThemedText variant="headingThree" style={styles.centered}>
            {t('LateStep.WaitingBar', named)}
          </ThemedText>
          <Button
            title={t('LateStep.Finish')}
            accessibilityLabel={t('LateStep.Finish')}
            testID={testIdWithKey('LateStepFinishBar')}
            buttonType={ButtonType.Primary}
            onPress={() => lateStepStore.reopen(connectionId)}
          />
          <Button
            title={t('Chat.ViewContacts')}
            accessibilityLabel={t('Chat.ViewContacts')}
            testID={testIdWithKey('ExchangeViewContacts')}
            buttonType={ButtonType.Secondary}
            onPress={toContacts}
          />
        </>
      )
      break
    case 'needsYou':
      body = (
        <>
          <ThemedText variant="headingThree" style={styles.centered}>
            {t('Exchange.WaitingForYou')}
          </ThemedText>
          {offers.map((record) => (
            <View key={record.id} style={styles.ask}>
              <ThemedText style={styles.centered}>{t('CredentialOffer.NewCredentialOffer')}</ThemedText>
              <Button
                title={t('Chat.ViewOffer')}
                accessibilityLabel={t('Chat.ViewOffer')}
                testID={testIdWithKey('ExchangeViewOffer')}
                buttonType={ButtonType.Primary}
                onPress={() => toAsk({ credentialId: record.id })}
              />
            </View>
          ))}
          {requests.map((record) => (
            <View key={record.id} style={styles.ask}>
              <ThemedText style={styles.centered}>{t('ProofRequest.NewProofRequest')}</ThemedText>
              <Button
                title={t('Chat.ViewRequest')}
                accessibilityLabel={t('Chat.ViewRequest')}
                testID={testIdWithKey('ExchangeViewRequest')}
                buttonType={ButtonType.Primary}
                onPress={() => toAsk({ proofId: record.id })}
              />
            </View>
          ))}
          <Button
            title={t('Chat.ViewContacts')}
            accessibilityLabel={t('Chat.ViewContacts')}
            testID={testIdWithKey('ExchangeViewContacts')}
            buttonType={ButtonType.Secondary}
            onPress={toContacts}
          />
        </>
      )
      break
    case 'confirmed':
      body = (
        <>
          <ThemedText variant="headingThree" style={styles.centered}>
            {name ? t('Chat.RelationshipConfirmedWith', named) : t('Chat.RelationshipConfirmed')}
          </ThemedText>
          {Boolean(name) && (
            <Button
              title={t('Exchange.See', named)}
              accessibilityLabel={t('Exchange.See', named)}
              testID={testIdWithKey('ExchangeSeeContact')}
              buttonType={ButtonType.Primary}
              onPress={() => {
                flow.onDismissConfirmation()
                void toContact()
              }}
            />
          )}
          <Button
            title={t('Chat.ViewContacts')}
            accessibilityLabel={t('Chat.ViewContacts')}
            testID={testIdWithKey('ExchangeViewContacts')}
            buttonType={name ? ButtonType.Secondary : ButtonType.Primary}
            onPress={() => {
              flow.onDismissConfirmation()
              toContacts()
            }}
          />
        </>
      )
      break
    case 'didNotFinish':
      body = (
        <>
          <ThemedText style={styles.warning} accessible={false}>
            ⚠
          </ThemedText>
          <ThemedText variant="headingThree" style={styles.centered}>
            {flow.statusText}
          </ThemedText>
          <Button
            title={t('Global.Dismiss')}
            accessibilityLabel={t('Global.Dismiss')}
            testID={testIdWithKey('ExchangeDismiss')}
            buttonType={ButtonType.Primary}
            onPress={() => {
              flow.onDismissTimeout()
              toContacts()
            }}
          />
        </>
      )
      break
    case 'waiting':
      body = <WaitingSinceCard name={name} since={waitingSince} now={now} onWait={onWaitInBackground} onStop={onStop} />
      break
    case 'working':
      body = (
        <>
          <ThemedText variant="headingThree" style={styles.centered}>
            {name ? t('Exchange.Title', named) : t('Exchange.TitleUnnamed')}
          </ThemedText>
          <ThemedText style={styles.centered} testID={testIdWithKey('ExchangeStatus')}>
            {flow.statusText}
          </ThemedText>
          {isPeerWaitStatus(vrcFlowStore.getStatus(connectionId)) && (
            <ThemedText variant="labelSubtitle" style={styles.centered} testID={testIdWithKey('VrcFlowKeepOpen')}>
              {t('LateStep.KeepOpen', named)}
            </ThemedText>
          )}
          {flow.progressFraction > 0 && (
            <View style={styles.bar}>
              <FlowProgressBar
                fraction={flow.progressFraction}
                color={ColorPalette.brand.primary}
                complete={flow.progressComplete}
              />
            </View>
          )}
        </>
      )
      break
    default:
      // No exchange is running on this connection: one has not started yet, or it was stopped or declined.
      body = (
        <>
          <ThemedText variant="headingThree" style={styles.centered}>
            {name ? t('Exchange.Connected', named) : t('Connection.ConnectionCompleted')}
          </ThemedText>
          <Button
            title={t('Chat.ViewContacts')}
            accessibilityLabel={t('Chat.ViewContacts')}
            testID={testIdWithKey('ExchangeViewContacts')}
            buttonType={ButtonType.Primary}
            onPress={toContacts}
          />
        </>
      )
  }

  return (
    <SafeAreaView
      edges={['bottom', 'left', 'right']}
      style={[styles.page, { backgroundColor: ColorPalette.brand.primaryBackground }]}
      testID={testIdWithKey('Exchange')}
    >
      {/* At the largest text sizes a state is taller than the page: it scrolls, and starts at the top. */}
      <ScrollView contentContainerStyle={styles.content} bounces={false}>
        {/* What this person asks of this phone ("Is this you?", "asks you to confirm") is answered on their contact
            page. A connection with no page yet opens here instead, so the same cards are here: nothing when nothing
            is asked. */}
        <ContinuityRequestCard connectionId={connectionId} />
        <TheirConfirmRequest
          connectionId={connectionId}
          name={name || t('ContactDetails.UnnamedContact')}
          place="top"
          seenOpen={confirmSeenOpen}
        />
        <View style={styles.body} testID={testIdWithKey(`Exchange-${view}`)}>
          {body}
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

/**
 * Opened for another contact on a route that is already open, the screen starts again: the last contact's wait or
 * confirmation is not this one's.
 */
const Exchange: React.FC<ExchangeProps> = (props) => (
  <ExchangeScreen key={(props.route?.params as { connectionId?: string } | undefined)?.connectionId} {...props} />
)

export default Exchange
