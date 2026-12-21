/**
 * The contact's "Confirm it's you" request to this phone, as a card on the contact's page (confirmItsYou.ts).
 *
 * The card mirrors the request's own state, read from the record Confirm it's you already keeps (the contact's
 * prompt), and it follows the request's expiry: Confirm or "No, that wasn't me", each behind the phone's own lock,
 * exactly as the global sheet (ConfirmItsYouModal) answers it; both read the same prompt, so answering either clears
 * both. It says when it was received, and while open how long is left. Once answered, what was sent; once past its
 * time, "This request has expired" and nothing to press.
 *
 * A settled card folds to one line: a request answered or expired is one line when the page is opened again, and a
 * tap opens the record. One answered here stays open while its card stays mounted, so the answer just given is seen
 * in full.
 *
 * A request this phone sent is not drawn here: the contact page's Safety row (ConfirmItsYouRow) says where it stands.
 *
 * Shown only while the "Confirm it's you" switch is on and neither its own nor the SEDI/KERI remote off is set
 * (isConfirmItsYouEnabled), read at every render: the card itself is gated, not only the list that holds it.
 *
 * @module trust-tasks/screens/ConfirmRequestCard
 */
import { useAgent } from '@bifold/react-hooks'
import React, { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet, View } from 'react-native'

import Button, { ButtonType } from '../../../components/buttons/Button'
import { ThemedText } from '../../../components/texts/ThemedText'
import { useTheme } from '../../../contexts/theme'
import { testIdWithKey } from '../../../utils/testable'
import { answerConfirmRequest, namedLock, pastDue, type ConfirmPrompt, type ConfirmTheOwner } from '../confirmItsYou'
import type { ConfirmDecision } from '../confirmItsYouSpec'
import { isConfirmItsYouEnabled } from '../module/confirmItsYouFlag'
import { confirmOwner, ownerLockKind } from '../module/ownerConfirm'
import { releaseWarn } from '../module/releaseLog'

export const ConfirmRequestCardIds = {
  theirs: 'ConfirmRequestTheirs',
  status: 'ConfirmRequestStatus',
  itsMe: 'ConfirmRequestItsMe',
  notMe: 'ConfirmRequestNotMe',
  said: 'ConfirmRequestSaid',
  /** The request settled and folded to one line. */
  theirLine: 'ConfirmRequestTheirLine',
  hide: 'ConfirmRequestHide',
  received: 'ConfirmRequestReceived',
  expiresTheirs: 'ConfirmRequestExpiresTheirs',
} as const

/** What the card shows: the contact's request to this phone, and when this phone answered it. */
export type ConfirmRequestEntry = { prompt: ConfirmPrompt; answeredAt?: string }

/** Where the contact's request stands on this phone. */
export type TheirStatus = 'open' | 'answered' | 'expired'

/** Answered once this phone answered; else open until its time is past (pastDue, the module's own), then expired. */
export function theirStatusOf(
  prompt: Pick<ConfirmPrompt, 'open' | 'expiresAt' | 'answered'>,
  now = Date.now()
): TheirStatus {
  if (!prompt.open && prompt.answered) return 'answered'
  return prompt.open && !pastDue(prompt.expiresAt, now) ? 'open' : 'expired'
}

/** The phone owner's check; replaceable in tests only (as ConfirmItsYouModal's is). */
let ownerCheckForTests: ConfirmTheOwner | null = null
/** Tests only. */
export const setConfirmRequestOwnerCheckForTests = (check: ConfirmTheOwner | null) => {
  ownerCheckForTests = check
}
const ownerCheck: ConfirmTheOwner = (reason) => (ownerCheckForTests ?? confirmOwner)(reason)

const timeOf = (iso: string | undefined) =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
const minutesLeft = (expiresAt: string, now = Date.now()) =>
  Math.max(1, Math.ceil((Date.parse(expiresAt) - now) / 60000))

/** Settled: nothing left to do on it, so it folds to one line. Answered or expired. */
export function settledEntry(entry: ConfirmRequestEntry, now = Date.now()): boolean {
  return theirStatusOf(entry.prompt, now) !== 'open'
}

interface Props {
  entry: ConfirmRequestEntry
  connectionId: string
  /** The contact's name, as their page shows it. */
  name: string
  /** Called after this card changed the request (answered), so its holder reads it again. */
  onChanged?: () => void
}

const ConfirmRequestCard: React.FC<Props> = ({ entry, connectionId, name, onChanged }) => {
  const { t } = useTranslation()
  const { agent } = useAgent()
  const { ColorPalette } = useTheme()
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | undefined>()
  const [sentNow, setSentNow] = useState<{ decision: ConfirmDecision; at: string; lock?: string } | undefined>()
  // Read once, when the card is first drawn: one settled then starts folded; one that settles on screen stays open.
  const [open, setOpen] = useState(() => !settledEntry(entry))

  const answer = useCallback(
    async (decision: ConfirmDecision, asker: string) => {
      if (!agent || busy) return
      setBusy(true)
      setSaid(undefined)
      const words = { asker, interpolation: { escapeValue: false } }
      try {
        // Read at answer time, as the sheet does: an unknown kind is left out of the answer (namedLock).
        const lockNow = await ownerLockKind()
        const result = await answerConfirmRequest(
          agent,
          connectionId,
          decision,
          ownerCheck,
          t(decision === 'itsMe' ? 'ConfirmItsYou.ItsMeReason' : 'ConfirmItsYou.NotMeReason', words),
          lockNow
        )
        releaseWarn(`[VTI] confirm request answer (card): ${result}`)
        const named = namedLock(lockNow)
        if (result === 'sent') {
          setSentNow({ decision, at: new Date().toISOString(), ...(named ? { lock: named } : {}) })
          onChanged?.()
        } else if (result === 'unavailable') setSaid(t('ConfirmItsYou.NoLock'))
        else if (result === 'failed') setSaid(t('ConfirmItsYou.Failed'))
        else if (result === 'gone' || result === 'off') onChanged?.()
        // 'cancelled': the person backed out at the lock prompt; the request simply stays.
      } catch (error) {
        releaseWarn(`[VTI] confirm answer not sent (${(error as Error)?.name ?? 'error'})`)
        setSaid(t('ConfirmItsYou.Failed'))
      } finally {
        setBusy(false)
      }
    },
    [agent, busy, connectionId, onChanged, t]
  )

  if (!isConfirmItsYouEnabled()) return null

  const styles = StyleSheet.create({
    card: {
      backgroundColor: ColorPalette.grayscale.white,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: ColorPalette.grayscale.lightGrey,
      padding: 14,
      gap: 8,
      marginHorizontal: 12,
      marginVertical: 8,
    },
    good: { borderWidth: 2, borderColor: ColorPalette.semantic.success },
    quiet: { backgroundColor: ColorPalette.grayscale.veryLightGrey },
    kind: { color: ColorPalette.brand.primary, fontWeight: 'bold' },
    muted: { color: ColorPalette.grayscale.mediumGrey },
    error: { color: ColorPalette.semantic.error },
    line: { marginHorizontal: 12, marginVertical: 4, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
    hide: { alignSelf: 'flex-end', minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
    hideText: { color: ColorPalette.brand.primary, fontWeight: 'bold' },
  })

  const said_ = said ? (
    <ThemedText style={styles.error} testID={testIdWithKey(ConfirmRequestCardIds.said)}>
      {said}
    </ThemedText>
  ) : null
  // One line for a settled card; a tap opens the whole card as the record.
  const folded = (testID: string, text: React.ReactNode) => (
    <Pressable
      style={styles.line}
      onPress={() => setOpen(true)}
      accessibilityRole="button"
      accessibilityHint={t('ConfirmItsYou.ShowRecord')}
      testID={testIdWithKey(testID)}
    >
      <ThemedText style={styles.muted}>{text}</ThemedText>
    </Pressable>
  )
  // On an opened settled card: fold it back to its line.
  const hide = () => (
    <Pressable
      style={styles.hide}
      onPress={() => setOpen(false)}
      accessibilityRole="button"
      hitSlop={8}
      testID={testIdWithKey(ConfirmRequestCardIds.hide)}
    >
      <ThemedText style={styles.hideText}>{t('ConfirmItsYou.HideRecord')}</ThemedText>
    </Pressable>
  )
  const kindLine = (who: string, style?: object) => (
    <ThemedText style={[styles.kind, style]}>
      {t('ConfirmItsYou.Title', { name: who, interpolation: { escapeValue: false } })}
    </ThemedText>
  )

  // The contact asked this phone.
  const { prompt } = entry
  const asker = prompt.asker || name
  const words = { asker, interpolation: { escapeValue: false } }
  const status: TheirStatus = sentNow ? 'answered' : theirStatusOf(prompt)
  const received = { ...words, received: timeOf(prompt.receivedAt) }
  if (!open) {
    // The answer just given here first: until the reload lands, the record still reads open (no decision, no time),
    // and folding then must never fall through to "you confirmed" after a "not me".
    const decision = sentNow?.decision ?? prompt.answered
    const time = timeOf(sentNow?.at ?? entry.answeredAt)
    const key =
      status === 'expired'
        ? 'ConfirmItsYou.TheirLineExpired'
        : decision === 'notMe'
          ? time
            ? 'ConfirmItsYou.TheirLineNotMe'
            : 'ConfirmItsYou.YouToldNotMe'
          : time
            ? 'ConfirmItsYou.TheirLineItsMe'
            : 'ConfirmItsYou.YouToldItsMe'
    return folded(ConfirmRequestCardIds.theirLine, t(key, { ...received, time }))
  }
  const theirs = (style: object | undefined, body: React.ReactNode) => (
    <View style={[styles.card, style]} testID={testIdWithKey(ConfirmRequestCardIds.theirs)}>
      {kindLine(asker, status === 'expired' ? styles.muted : undefined)}
      {prompt.receivedAt ? (
        <ThemedText style={styles.muted} testID={testIdWithKey(ConfirmRequestCardIds.received)}>
          {t('ConfirmItsYou.ReceivedAt', received)}
        </ThemedText>
      ) : null}
      {body}
      {status !== 'open' ? hide() : null}
    </View>
  )

  if (status === 'open')
    return theirs(
      undefined,
      <>
        <ThemedText variant="bold" testID={testIdWithKey(ConfirmRequestCardIds.status)}>
          {t('ConfirmItsYou.PromptTitle', words)}
        </ThemedText>
        <ThemedText>{t('ConfirmItsYou.AnswerOnlyForYou', words)}</ThemedText>
        <ThemedText style={styles.muted} testID={testIdWithKey(ConfirmRequestCardIds.expiresTheirs)}>
          {t('ConfirmItsYou.ExpiresIn', { count: minutesLeft(prompt.expiresAt) })}
        </ThemedText>
        {said_}
        <Button
          title={t('ConfirmItsYou.ItsMe')}
          buttonType={ButtonType.Primary}
          onPress={() => void answer('itsMe', asker)}
          disabled={busy}
          testID={testIdWithKey(ConfirmRequestCardIds.itsMe)}
        />
        <Button
          title={t('ConfirmItsYou.NotMe')}
          buttonType={ButtonType.Secondary}
          onPress={() => void answer('notMe', asker)}
          disabled={busy}
          testID={testIdWithKey(ConfirmRequestCardIds.notMe)}
        />
        <ThemedText style={styles.muted}>{t('ConfirmItsYou.PinInstead')}</ThemedText>
      </>
    )

  if (status === 'answered') {
    const decision = sentNow?.decision ?? prompt.answered
    const when = sentNow?.at ?? entry.answeredAt
    return theirs(
      decision === 'itsMe' ? styles.good : undefined,
      <>
        <ThemedText variant="bold" testID={testIdWithKey(ConfirmRequestCardIds.status)}>
          {t(decision === 'itsMe' ? 'ConfirmItsYou.YouToldItsMe' : 'ConfirmItsYou.YouToldNotMe', words)}
        </ThemedText>
        {when ? (
          <ThemedText>
            {t(sentNow?.lock ? 'ConfirmItsYou.SentSigned' : 'ConfirmItsYou.SentSignedNoLock', {
              ...words,
              ...(sentNow?.lock ? { method: t(`ConfirmItsYou.Lock.${sentNow.lock}`) } : {}),
              time: timeOf(when),
            })}
          </ThemedText>
        ) : null}
        <ThemedText style={styles.muted}>
          {t(decision === 'itsMe' ? 'ConfirmItsYou.SentItsMeAfter' : 'ConfirmItsYou.SentNotMeAfter', words)}
        </ThemedText>
      </>
    )
  }

  return theirs(
    styles.quiet,
    <>
      <ThemedText variant="bold" testID={testIdWithKey(ConfirmRequestCardIds.status)}>
        {t('ConfirmItsYou.ExpiredPromptTitle')}
      </ThemedText>
      <ThemedText style={styles.muted}>{t('ConfirmItsYou.ExpiredPromptBody', words)}</ThemedText>
    </>
  )
}

export default ConfirmRequestCard
