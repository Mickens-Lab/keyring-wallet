import { type Agent, W3cCredentialRecord } from '@credo-ts/core'
import {
  DidCommBasicMessageRecord,
  DidCommConnectionRecord,
  DidCommCredentialEventTypes,
  DidCommCredentialExchangeRecord,
  DidCommCredentialRole,
  DidCommCredentialState,
  DidCommProofExchangeRecord,
  DidCommProofState,
} from '@credo-ts/didcomm'
import { AnonCredsCredentialMetadataKey } from '@credo-ts/anoncreds'
import { useBasicMessagesByConnectionId, useAgent } from '@bifold/react-hooks'
import { isPresentationReceived } from '@bifold/verifier'
import { useNavigation } from '@react-navigation/native'
import { StackNavigationProp } from '@react-navigation/stack'
import React, { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Linking, View, Text } from 'react-native'
// gesture-handler touchable: RN's own touchables miss taps inside GiftedChat's
// inverted list + GestureHandlerRootView on Android with the new architecture
import { TouchableOpacity } from 'react-native-gesture-handler'

import { ChatEvent } from '../components/chat/ChatEvent'
import { ExtendedChatMessage, CallbackType, MessageIconType } from '../components/chat/ChatMessage'
import { useTheme } from '../contexts/theme'
import { useCredentialsByConnectionId } from './credentials'
import { useProofsByConnectionId } from './proofs'
import { useConnectionDisplayName } from './connections'
import { OpenIDCredentialType } from '../modules/openid/types'
import { isDTGCredential, isRCardTemplate, isRelationshipCredential } from '../modules/vrc/credentialTypes'
import { credentialDisplayRegistry } from '../modules/vrc/display/displayRegistry'
import { useOpenIDCredentials } from '../modules/openid/context/OpenIDCredentialRecordProvider'
import { witnessStatusStore, WitnessStatusMessage } from '../modules/vrc/witnessStatusStore'
import { useStore } from '../contexts/store'
import { Role } from '../types/chat'
import { RootStackParams, ContactStackParams, Screens, Stacks } from '../types/navigators'
import { getMessageEventRole, getProofEventLabel, getProofEventRole } from '../utils/helpers'
import { ThemedText } from '../components/texts/ThemedText'
import { BIOMETRIC_STATUS_MESSAGE_PREFIX } from '../modules/vrc/vrc-biometric'
import { derivePseudonym } from '../utils/pseudonym'
import { useChatEvents } from '../modules/chat/chatEventsStore'
import { withConnectedCard } from './connectedCard'
import { expiredIds } from '../modules/chat/expired'
import { timerLine } from '../components/chat/disappearing'
import { messageTextOf } from '../components/chat/messageText'
import { foldChatEvents, type ChatReaction } from '../modules/chat/fold'
import { chatMediaUri } from '../modules/chat/media/store'
import type { ChatEventRecord } from '../modules/chat/records/ChatEventRecord'

/**
 * Transforms VRC biometric status messages into user-friendly text
 * Raw format: vrc:biometric-status:{status}:{timestamp}:{reason}
 *
 * @param content The raw message content
 * @param t Translation function
 * @returns User-friendly message or null if not a biometric status message
 */
const transformBiometricStatusMessage = (content: string, t: (key: string) => string): string | null => {
  if (!content.startsWith(BIOMETRIC_STATUS_MESSAGE_PREFIX)) {
    return null
  }

  // Parse: vrc:biometric-status:{status}:{timestamp}:{reason}
  const parts = content.substring(BIOMETRIC_STATUS_MESSAGE_PREFIX.length).split(':')
  const status = parts[0]

  switch (status) {
    case 'not-verified':
      return t('VrcBiometric.StatusNotVerified')
    case 'error':
      return t('VrcBiometric.StatusError')
    default:
      return t('VrcBiometric.StatusUnknown')
  }
}

/**
 * Hook to get witness credentials routed to this connection's chat.
 * VWCs arrive from the witness but display in the counterparty's chat via routing metadata.
 */
export const useRoutedWitnessCredentials = (connectionId: string): W3cCredentialRecord[] => {
  const { agent } = useAgent()
  const [routedCreds, setRoutedCreds] = useState<W3cCredentialRecord[]>([])

  useEffect(() => {
    if (!agent || !connectionId) return

    const loadRoutedCredentials = async () => {
      try {
        const allW3cRecords = await agent.w3cCredentials.getAll()

        // Filter for credentials with routing metadata pointing to this connection
        const filtered = allW3cRecords.filter((record) => {
          const routing = record.metadata.get('witnessCredentialRouting') as any
          return routing?.displayInConnectionId === connectionId
        })

        setRoutedCreds(filtered)
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('[VRC] Error loading routed witness credentials:', error)
      }
    }

    loadRoutedCredentials()

    // Listen for credential state changes to update
    const handleCredentialChange = () => loadRoutedCredentials()
    agent.events.on(DidCommCredentialEventTypes.DidCommCredentialStateChanged, handleCredentialChange)

    // Also listen for witness status updates (routing metadata is added after credential arrives)
    const handleWitnessStatusUpdate = ({ connectionId: statusConnectionId }: { connectionId: string }) => {
      // Reload when witness-complete status is emitted for this connection
      if (statusConnectionId === connectionId) {
        // Small delay to ensure metadata is persisted before we query
        setTimeout(loadRoutedCredentials, 500)
      }
    }
    witnessStatusStore.on('statusUpdate', handleWitnessStatusUpdate)

    return () => {
      agent.events.off(DidCommCredentialEventTypes.DidCommCredentialStateChanged, handleCredentialChange)
      witnessStatusStore.off('statusUpdate', handleWitnessStatusUpdate)
    }
  }, [agent, connectionId])

  return routedCreds
}

/**
 * Hook to get witness status messages for this connection's chat.
 * Provides real-time feedback during witnessed VRC exchange.
 */
export const useWitnessStatusMessages = (connectionId: string): WitnessStatusMessage[] => {
  const [messages, setMessages] = useState<WitnessStatusMessage[]>([])

  useEffect(() => {
    if (!connectionId) return

    const updateMessages = () => {
      const statuses = witnessStatusStore.getStatuses(connectionId)
      setMessages(statuses)
    }

    // Initial load
    updateMessages()

    // Subscribe to updates
    witnessStatusStore.on('statusUpdate', updateMessages)

    return () => {
      witnessStatusStore.off('statusUpdate', updateMessages)
    }
  }, [connectionId])

  return messages
}

// The exchange's progress lives with the exchange (modules/vrc/hooks/useVrcFlow); re-exported for what still reads it here.
export {
  FLOW_HARD_TIMEOUT_MS,
  FLOW_TIMEOUT_MS_NON_WITNESSED,
  FLOW_TIMEOUT_MS_WITNESSED,
  PROGRESS_MILESTONES,
  RCARD_TRAILING_GRACE_MS,
  flowOverlayShown,
  flowStatusKey,
  isPeerWaitStatus,
  useVrcFlowInProgress,
  useWitnessFlowInProgress,
  type VrcFlowOverlayState,
} from '../modules/vrc/hooks/useVrcFlow'

/**
 * Determines the callback to be called when the button below a given chat message is pressed, if it exists.
 *
 * eg. 'View offer' -> opens the credential offer screen
 *
 * @param {DidCommCredentialExchangeRecord | DidCommProofExchangeRecord} record - The record to determine the callback type for.
 * @returns {CallbackType} The callback type for the given record.
 */
const callbackTypeForMessage = (record: DidCommCredentialExchangeRecord | DidCommProofExchangeRecord) => {
  // For credentials in OfferReceived state, show "View offer" button to accept
  // For credentials in Done state, don't set a specific callback type (will show "Full Contact details")
  if (record instanceof DidCommCredentialExchangeRecord) {
    if (record.state === DidCommCredentialState.OfferReceived) {
      return CallbackType.CredentialOffer
    }
    // Credentials in Done state return undefined - will show "Full Contact details"
    return undefined
  }

  // All proof-related checks below - only for DidCommProofExchangeRecord
  if (record instanceof DidCommProofExchangeRecord) {
    if (
      (isPresentationReceived(record) && record.isVerified !== undefined) ||
      record.state === DidCommProofState.RequestReceived ||
      (record.state === DidCommProofState.Done && record.isVerified === undefined)
    ) {
      return CallbackType.ProofRequest
    }

    if (record.state === DidCommProofState.PresentationSent || record.state === DidCommProofState.Done) {
      return CallbackType.PresentationSent
    }
  }

  return undefined
}

/**
 * Custom hook for retrieving chat messages for a given connection. This hook includes some of
 * the JSX for rendering the chat messages, including the logic for handling links in messages.
 *
 * @param {DidCommConnectionRecord} connection - The connection to retrieve chat messages for.
 * @returns {ExtendedChatMessage[]} The chat messages for the given connection.
 */
/**
 * Workaround for a stale-closure bug in @bifold/react-hooks BasicMessageProvider.
 * The subscription callback captured `state` from closure instead of using a functional
 * updater, so rapid-fire messages overwrite each other and get lost. This hook
 * supplements the subscription with periodic DB queries via the public API.
 *
 * BasicMessageProvider (and its sibling record providers) now use a functional setState
 * updater — see recordUtils.ts — so this polling fallback may no longer be necessary.
 * Left in place because it hasn't been re-verified against the fix; a candidate for
 * simplification/removal once it has.
 */
const useReliableBasicMessages = (connectionId: string | undefined): DidCommBasicMessageRecord[] => {
  const subscriptionMessages = useBasicMessagesByConnectionId(connectionId ?? '')
  const { agent } = useAgent()
  const [dbMessages, setDbMessages] = useState<DidCommBasicMessageRecord[]>([])
  const fetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const fetchFromDb = useCallback(async () => {
    if (!agent || !connectionId) return
    try {
      const records = await agent.modules.didcomm.basicMessages.findAllByQuery({ connectionId })
      setDbMessages(records)
    } catch {
      // Silently fail — subscription data is still available
    }
  }, [agent, connectionId])

  useEffect(() => {
    fetchFromDb()
  }, [fetchFromDb])

  // Re-fetch shortly after subscription updates to catch any gap
  useEffect(() => {
    if (fetchTimerRef.current) clearTimeout(fetchTimerRef.current)
    fetchTimerRef.current = setTimeout(() => fetchFromDb(), 1000)
    return () => {
      if (fetchTimerRef.current) clearTimeout(fetchTimerRef.current)
    }
  }, [subscriptionMessages.length, fetchFromDb])

  // Aggressive poll for the first 20s (every 3s), then stop
  useEffect(() => {
    let count = 0
    const interval = setInterval(() => {
      count++
      fetchFromDb()
      if (count >= 7) clearInterval(interval)
    }, 3000)
    return () => clearInterval(interval)
  }, [fetchFromDb])

  const merged = React.useMemo(() => {
    const byId = new Map<string, DidCommBasicMessageRecord>()
    for (const r of subscriptionMessages) byId.set(r.id, r)
    for (const r of dbMessages) {
      if (!byId.has(r.id)) byId.set(r.id, r)
    }
    return Array.from(byId.values())
  }, [subscriptionMessages, dbMessages])

  return merged
}

/** What a timeline needs beyond the events: how its system lines read, and which originals disappeared. */
export interface ChatTimelineOptions {
  /** The words of a system line (a timer change). Without it, a line with nothing in it. */
  systemLine?: (record: ChatEventRecord) => string
  /**
   * The eventIds of this chat's messages that disappeared on their timer, so a reply to one says so; 'unread' while
   * they are being read, when such a reply quotes nothing yet. Without it, a missing original is not on this phone.
   */
  expired?: ReadonlySet<string> | 'unread'
  /** Who a quoted original is by, as a reply shows it: this phone's person, and the contact. */
  authorNames?: { me: string; them: string }
  /** What a message with a photo and no text reads as ("📷 Photo"), here and when a reply quotes it. */
  photoLabel?: string
  /** What one whose only attachment this phone cannot show reads as ("Unsupported attachment"); never the photo label. */
  unsupportedLabel?: string
}

/**
 * One chat's events as timeline items (rich-messaging-plan.md §5): each message a text bubble carrying its event
 * id, its folded reactions and what it replies to; each system event a line carrying its event. Reactions and
 * redactions are folded in, never items. Only this chat's events are given, so a reaction aimed at another chat's
 * message never lands here.
 */
export function chatTimelineItems(
  events: ChatEventRecord[],
  textStyleFor: (role: Role) => object,
  options: ChatTimelineOptions = {}
): ExtendedChatMessage[] {
  const { systemLine, expired, photoLabel, unsupportedLabel } = options
  // A photo with no caption reads as the label, so neither its bubble nor a reply quoting it is empty. Only a photo
  // this phone kept is called one: an attachment it could not check or save says so instead.
  const textOf = (record: ChatEventRecord) =>
    messageTextOf(record, { photo: photoLabel, unsupported: unsupportedLabel })
  const { messages, reactions, systems } = foldChatEvents(events)
  const byEventId = new Map(messages.map((m) => [m.eventId, m]))
  const roleOf = (record: ChatEventRecord) => (record.role === 'sent' ? Role.me : Role.them)
  const missing = (eventId: string): NonNullable<ExtendedChatMessage['replyTo']> =>
    expired === 'unread' ? { unread: true } : expired?.has(eventId) ? { expired: true } : { unavailable: true }
  // A photo this phone kept, drawn from its file; one it could not check or save is only its label.
  const photoOf = (record: ChatEventRecord) => {
    const kept = record.attachments?.find((a) => !('unsupported' in a))
    if (!kept || 'unsupported' in kept) return undefined
    const uri = chatMediaUri(record.connectionId, kept.file)
    return uri ? { uri, size: { width: kept.width, height: kept.height } } : undefined
  }
  const items: ExtendedChatMessage[] = messages.map((record) => {
    const text = textOf(record)
    const photo = photoOf(record)
    const target = record.inReplyTo ? byEventId.get(record.inReplyTo) : undefined
    return {
      _id: record.id,
      text,
      // A photo with no caption shows only the photo; its label stays the text for previews, replies and readers.
      renderEvent: () =>
        photo && !record.content?.text ? <></> : <ThemedText style={textStyleFor(roleOf(record))}>{text}</ThemedText>,
      ...(photo ? { image: photo.uri, imageSize: photo.size } : {}),
      ...(!record.content?.text && record.attachments?.length ? { textIsLabel: true } : {}),
      createdAt: record.sentTime,
      user: { _id: roleOf(record) },
      chatEventId: record.eventId,
      reactions: reactions.get(record.eventId),
      inReplyTo: record.inReplyTo,
      replyTo: record.inReplyTo
        ? target
          ? {
              text: textOf(target),
              author: target.role === 'sent' ? options.authorNames?.me : options.authorNames?.them,
            }
          : missing(record.inReplyTo)
        : undefined,
      ...(record.expiresIn ? { expiresIn: record.expiresIn } : {}),
    }
  })
  for (const record of systems) {
    const line = systemLine?.(record) ?? ''
    items.push({
      _id: record.id,
      text: line,
      renderEvent: () => <ThemedText>{line}</ThemedText>,
      createdAt: record.sentTime,
      user: { _id: roleOf(record) },
      chatEventId: record.eventId,
      kind: 'system',
      chatEvent: record,
    })
  }
  return items
}

const reactionsKey = (reactions?: ChatReaction[]) =>
  (reactions ?? []).map((r) => `${r.author}:${r.emoji}:${r.eventId}`).join(',')
const replyKey = (m: ExtendedChatMessage) =>
  !m.replyTo ? '' : 'text' in m.replyTo ? `text:${m.replyTo.author ?? ''}:${m.replyTo.text}` : Object.keys(m.replyTo)[0]

/** Whether two timelines draw the same: the timeline is only replaced when they do not. */
export const areChatMessagesEqual = (a: ExtendedChatMessage[], b: ExtendedChatMessage[]): boolean => {
  if (a.length !== b.length) return false

  for (let i = 0; i < a.length; i++) {
    const current = a[i]
    const next = b[i]

    if (
      current._id !== next._id ||
      current.text !== next.text ||
      current.iconType !== next.iconType ||
      current.messageOpensCallbackType !== next.messageOpensCallbackType ||
      current.user?._id !== next.user?._id ||
      current.createdAt?.getTime?.() !== next.createdAt?.getTime?.() ||
      current.kind !== next.kind ||
      reactionsKey(current.reactions) !== reactionsKey(next.reactions) ||
      replyKey(current) !== replyKey(next) ||
      current.image !== next.image
    ) {
      return false
    }
  }

  return true
}

/**
 * The eventIds of a chat's originals that disappeared on their timer, read when some reply's original is missing:
 * 'unread' until then. A chat with no such reply reads nothing.
 */
export function useExpiredOriginals(
  connectionId: string | undefined,
  events: ChatEventRecord[] | undefined
): ReadonlySet<string> | 'unread' | undefined {
  const { agent } = useAgent()
  const needed = useMemo(() => {
    if (!events) return false
    const present = new Set(events.map((e) => e.eventId))
    return events.some((e) => e.inReplyTo !== undefined && !present.has(e.inReplyTo))
  }, [events])
  const [read, setRead] = useState<{ connectionId: string; ids: ReadonlySet<string> }>()
  useEffect(() => {
    if (!needed || !agent || !connectionId) return
    let live = true
    expiredIds(agent as unknown as Agent, connectionId)
      .then((ids) => live && setRead({ connectionId, ids }))
      // Unreadable: the originals are said to be not on this phone, which is still true.
      .catch(() => live && setRead({ connectionId, ids: new Set() }))
    return () => {
      live = false
    }
  }, [needed, agent, connectionId, events])
  if (!needed) return undefined
  return read && read.connectionId === connectionId ? read.ids : 'unread'
}

export const useChatMessagesByConnection = (connection: DidCommConnectionRecord): ExtendedChatMessage[] => {
  const [messages, setMessages] = useState<Array<ExtendedChatMessage>>([])
  const latestMessagesRef = useRef<Array<ExtendedChatMessage>>([])
  const { t } = useTranslation()
  const { agent } = useAgent()
  const { ChatTheme: theme, ColorPalette } = useTheme()
  const [store] = useStore()
  const reportingEnabled = store.witness?.enableReporting ?? true
  const navigation = useNavigation<StackNavigationProp<RootStackParams | ContactStackParams>>()
  const basicMessages = useReliableBasicMessages(connection?.id)
  // This chat's keyring/chat events: undefined until read, then folded into the timeline below.
  const chatEvents = useChatEvents(connection?.id)
  // Which originals disappeared on their timer, read only when a reply's original is missing.
  const expired = useExpiredOriginals(connection?.id, chatEvents)
  const credentials = useCredentialsByConnectionId(connection?.id)
  const proofs = useProofsByConnectionId(connection?.id)
  const theirLabel = useConnectionDisplayName(connection?.id)
  const {
    openIdState: { w3cCredentialRecords },
  } = useOpenIDCredentials()

  useEffect(() => {
    const transformedMessages: Array<ExtendedChatMessage> = (
      basicMessages.map((record: DidCommBasicMessageRecord) => {
        const role = getMessageEventRole(record)

        // Hide all JSON protocol messages (witness-announcement, session-challenge,
        // reporting-did-registration, etc.) from the chat UI — they are verbose protocol noise.
        try {
          const parsed = JSON.parse(record.content)
          if (parsed && typeof parsed === 'object' && parsed.type) {
            // Reporting Pseudonym registration — show as a styled event message
            if (parsed.type === 'reporting-did-registration' && typeof parsed.reportingDid === 'string') {
              const baseTextStyle = role === Role.me ? theme.rightText : theme.leftText
              const textStyle = { ...baseTextStyle, color: '#333333' }
              const dotColor = reportingEnabled ? ColorPalette.semantic.success : ColorPalette.grayscale.mediumGrey
              const statusLabel = reportingEnabled ? t('Chat.ReportingStatusOn') : t('Chat.ReportingStatusOff')
              const capturedDid: string = parsed.reportingDid
              const pseudonym = derivePseudonym(capturedDid)

              const renderStatusBadge = () => (
                <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4 }}>
                  <View
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 4,
                      backgroundColor: dotColor,
                      marginRight: 6,
                    }}
                  />
                  <ThemedText style={[textStyle, { fontSize: 14 }]}>{statusLabel}</ThemedText>
                </View>
              )

              return {
                _id: record.id,
                text: `${t('Chat.ReportingPseudonymTitle')}|${statusLabel}`,
                // Collapsed: bold title + pseudonym + live status badge
                collapsedContent: () => (
                  <View>
                    <ThemedText style={[textStyle, { fontWeight: 'bold' }]}>
                      {t('Chat.ReportingPseudonymTitle')}
                    </ThemedText>
                    <ThemedText style={[textStyle, { fontStyle: 'italic' }]}>{pseudonym}</ThemedText>
                    {renderStatusBadge()}
                  </View>
                ),
                renderEvent: () => (
                  <View>
                    <ThemedText style={[textStyle, { fontWeight: 'bold' }]}>
                      {t('Chat.ReportingPseudonymTitle')}
                    </ThemedText>
                    <ThemedText style={[textStyle, { fontStyle: 'italic' }]}>{pseudonym}</ThemedText>
                    <ThemedText style={textStyle}>
                      {t('Chat.ReportingPseudonymRegisteredSuffix', { name: theirLabel })}
                    </ThemedText>
                    {renderStatusBadge()}
                  </View>
                ),
                createdAt: record.createdAt,
                type: record.type,
                user: { _id: role },
                iconType: MessageIconType.ReportingDID,
                relationshipDid: capturedDid,
              } as ExtendedChatMessage
            }

            // All other JSON protocol messages are hidden
            return null
          }
        } catch {
          // Not JSON — continue to regular message handling below
        }

        // Hide VRC relationship DID exchange messages — verbose protocol noise
        if (record.content.includes('vrc:relationshipDid:')) {
          return null
        }

        // Check if this is a VRC biometric status message and transform it
        const biometricMessage = transformBiometricStatusMessage(record.content, t)
        const displayContent = biometricMessage || record.content

        // Regular text message handling
        // eslint-disable-next-line
        const linkRegex = /(?:https?\:\/\/\w+(?:\.\w+)+\S*)|(?:[\w\d\.\_\-]+@\w+(?:\.\w+)+)/gim
        // eslint-disable-next-line
        const mailRegex = /^[\w\d\.\_\-]+@\w+(?:\.\w+)+$/gim
        const links = displayContent.match(linkRegex) ?? []
        const handleLinkPress = (link: string) => {
          if (link.match(mailRegex)) {
            link = 'mailto:' + link
          }
          Linking.openURL(link)
        }
        const textStyle = role === Role.me ? theme.rightText : theme.leftText
        const msgText = (
          <ThemedText style={textStyle}>
            {displayContent.split(linkRegex).map((split, i) => {
              if (i < links.length) {
                const link = links[i]
                return (
                  <Fragment key={`${record.id}-${i}`}>
                    <ThemedText style={textStyle}>{split}</ThemedText>
                    <ThemedText
                      onPress={() => handleLinkPress(link)}
                      style={{ color: ColorPalette.brand.link, textDecorationLine: 'underline' }}
                      accessibilityRole={'link'}
                    >
                      {link}
                    </ThemedText>
                  </Fragment>
                )
              }
              return (
                <ThemedText key={`${record.id}-${i}`} style={textStyle}>
                  {split}
                </ThemedText>
              )
            })}
          </ThemedText>
        )

        return {
          _id: record.id,
          text: displayContent,
          renderEvent: () => msgText,
          createdAt: record.createdAt,
          type: record.type,
          user: { _id: role },
          basicMessageId: record.id,
        }
      }) as Array<ExtendedChatMessage | null>
    ).filter((msg): msg is ExtendedChatMessage => msg !== null)

    // Filter credentials: show OfferReceived (needs action) and Done (completed) states
    // Only show where user is HOLDER. Handles both AnonCreds and W3C/JSON-LD credentials.
    // Witness connection credentials get simplified display (full details in Contact Details).
    const actionableCredentials = credentials.filter((record: DidCommCredentialExchangeRecord) => {
      // Base filter: only show actionable states where user is HOLDER
      const isActionableState =
        record.state === DidCommCredentialState.Done || record.state === DidCommCredentialState.OfferReceived
      const isHolder = record.role === DidCommCredentialRole.Holder

      if (!isActionableState || !isHolder) {
        return false
      }

      // Hide RelationshipCard (contact card) exchanges — they are auto-accepted
      // protocol plumbing alongside the VRC, not user-facing chat events.
      // Detected via the metadata tag set by the auto-accept handler, or via
      // the bound W3C credential's type once the exchange is Done.
      if (record.metadata.get('rcardExchange')) {
        return false
      }
      // Held while the auto-accept handler classifies a fresh offer (an
      // R-Card would otherwise flash as an actionable offer for ~1 s).
      if (record.metadata.get('offerClassifying')) {
        return false
      }
      const w3cBinding = record.credentials.find((cred) => cred.credentialRecordType === 'w3c')
      if (w3cBinding) {
        const w3cRecord = w3cCredentialRecords.find((cred) => cred.id === w3cBinding.credentialRecordId)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const typeValue = (w3cRecord as any)?.credential?.type
        const types = Array.isArray(typeValue) ? typeValue : typeValue ? [typeValue] : []
        if (types.some((t: unknown) => t === 'RelationshipCard')) {
          return false
        }
      }

      // All credentials pass through - witness connection credentials get special handling below
      return true
    })

    transformedMessages.push(
      ...actionableCredentials.map((record: DidCommCredentialExchangeRecord) => {
        const isJsonLdCredential = record.credentials.some((cred) => cred.credentialRecordType === 'w3c')

        // Resolve the W3C credential record (if any) to check its type
        let resolvedW3cCred: any = undefined
        let isVrcCredential = false
        if (isJsonLdCredential) {
          const w3cCredRecord = record.credentials.find((cred) => cred.credentialRecordType === 'w3c')
          if (w3cCredRecord) {
            resolvedW3cCred = w3cCredentialRecords.find((cred) => cred.id === w3cCredRecord.credentialRecordId)
            if (resolvedW3cCred?.credential) {
              const credJson = resolvedW3cCred.credential
              isVrcCredential =
                isDTGCredential(credJson) || isRelationshipCredential(credJson) || isRCardTemplate(credJson)
            }
          }
        }

        let chatOfferTitleKey = 'Chat.CredentialOfferTitle'
        let chatReceivedTitleKey = 'Chat.CredentialReceivedTitle'

        if (isJsonLdCredential && resolvedW3cCred?.credential) {
          const terminology = credentialDisplayRegistry.getTerminology(resolvedW3cCred.credential as any)
          chatOfferTitleKey = terminology.chatOfferTitle
          chatReceivedTitleKey = terminology.chatReceivedTitle
        }

        let eventTitle: string
        let eventSubtitle: string | undefined

        if (record.state === DidCommCredentialState.OfferReceived) {
          eventTitle = theirLabel
          eventSubtitle = ` — ${t(chatOfferTitleKey as any)}`
        } else {
          eventTitle = t(chatReceivedTitleKey as any)
          eventSubtitle = ` ${t('Chat.CredentialFromSuffix', { name: theirLabel })}`
        }

        const handleViewDetails = () => {
          if (isVrcCredential && resolvedW3cCred?.credential) {
            // VRC credentials navigate to contact details
            const cred = resolvedW3cCred.credential as any
            const issuerId = typeof cred.issuer === 'string' ? cred.issuer : cred.issuer?.id

            if (issuerId) {
              // Contact identity via the display registry's subject path —
              // same resolution as headers/fields (RCard first, then the
              // legacy VRC issuer object from pre-RCard-separation exchanges)
              const displayInfo = credentialDisplayRegistry.getDisplayInfo(cred, {
                relatedRecords: w3cCredentialRecords,
              }).subject
              navigation.navigate(Stacks.ContactStack as any, {
                screen: Screens.ContactDetails,
                params: {
                  contact: {
                    issuer: {
                      id: issuerId,
                      name: displayInfo?.name || t('Chat.UnknownIssuer', { suffix: issuerId.slice(-8) }),
                      email: displayInfo?.email,
                      organization: displayInfo?.organization,
                    },
                  },
                },
              })
              return
            }
          } else if (isJsonLdCredential && resolvedW3cCred) {
            // W3C credential with a binding - but check if it's actually an AnonCreds
            // credential stored with a W3C binding (has AnonCreds metadata on the exchange record)
            const hasAnonCredsMetadata = !!record.metadata.get(AnonCredsCredentialMetadataKey)
            if (!hasAnonCredsMetadata && !isVrcCredential) {
              // Pure W3C/OpenID credential - navigate to OpenID details
              navigation.navigate(Screens.OpenIDCredentialDetails as any, {
                credentialId: resolvedW3cCred.id,
                type: OpenIDCredentialType.W3cCredential,
              })
              return
            }
          }
          // AnonCreds (including those with W3C bindings) or fallback
          navigation.navigate(Stacks.ContactStack as any, {
            screen: Screens.CredentialDetails,
            params: { credentialId: record.id },
          })
        }

        return {
          _id: record.id,
          text:
            record.state === DidCommCredentialState.OfferReceived
              ? `${theirLabel} — ${t(chatOfferTitleKey as any)}`
              : `${t(chatReceivedTitleKey as any)} ${t('Chat.CredentialFromSuffix', { name: theirLabel })}`,
          renderEvent: () => (
            <View>
              <ChatEvent role={Role.them} prefix="" title={eventTitle} subtitle={eventSubtitle} />
              {record.state === DidCommCredentialState.Done && (
                <TouchableOpacity onPress={handleViewDetails} style={{ marginTop: 8 }}>
                  <Text style={{ color: 'black', fontSize: 14, textDecorationLine: 'underline' }}>
                    {isVrcCredential ? t('Chat.FullContactDetails') : t('Chat.Details')}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          ),
          createdAt: record.createdAt,
          type: record.type,
          user: { _id: Role.them },
          iconType: MessageIconType.Credential,
          messageOpensCallbackType: callbackTypeForMessage(record),
          // Only set onDetails for OfferReceived — the Done state link is now inside renderEvent
          onDetails:
            record.state === DidCommCredentialState.OfferReceived
              ? () => {
                  if (navigation.getParent()) {
                    navigation.getParent()?.navigate(Stacks.ConnectionStack, {
                      screen: Screens.Connection,
                      params: { credentialId: record.id },
                    })
                  } else {
                    navigation.navigate(Stacks.ConnectionStack as any, {
                      screen: Screens.Connection,
                      params: { credentialId: record.id },
                    })
                  }
                }
              : undefined,
          onDecline:
            record.state === DidCommCredentialState.OfferReceived
              ? async () => {
                  try {
                    if (agent) {
                      const connectionId = record.connectionId ?? ''
                      const connection = await agent.modules.didcomm.connections.findById(connectionId)
                      await agent.modules.didcomm.credentials.declineOffer({ credentialExchangeRecordId: record.id })
                      if (connection) {
                        await agent.modules.didcomm.credentials.sendProblemReport({
                          credentialExchangeRecordId: record.id,
                          description: t('CredentialOffer.Declined'),
                        })
                      }
                    }
                  } catch (err: unknown) {
                    // eslint-disable-next-line no-console
                    console.warn('Failed to decline credential offer:', err)
                  }
                }
              : undefined,
        }
      })
    )

    transformedMessages.push(
      ...proofs.map((record: DidCommProofExchangeRecord) => {
        const role = getProofEventRole(record)
        const userLabel = role === Role.me ? t('Chat.UserYou') : theirLabel
        const actionLabel = t(getProofEventLabel(record) as any)

        return {
          _id: record.id,
          text: actionLabel,
          renderEvent: () => <ChatEvent role={Role.them} userLabel={userLabel} actionLabel={actionLabel} />,
          createdAt: record.createdAt,
          type: record.type,
          user: { _id: Role.them },
          iconType: MessageIconType.Proof,
          messageOpensCallbackType: callbackTypeForMessage(record),
          onDetails: () => {
            const toProofDetails = () => {
              navigation.navigate(Stacks.ContactStack as any, {
                screen: Screens.ProofDetails,
                params: {
                  recordId: record.id,
                  isHistory: true,
                  senderReview:
                    record.state === DidCommProofState.PresentationSent ||
                    (record.state === DidCommProofState.Done && record.isVerified === undefined),
                },
              })
            }
            const navMap: { [key in DidCommProofState]?: () => void } = {
              [DidCommProofState.Done]: toProofDetails,
              [DidCommProofState.PresentationSent]: toProofDetails,
              [DidCommProofState.PresentationReceived]: toProofDetails,
              [DidCommProofState.RequestReceived]: () => {
                // if we are in the contact stack, use the parent navigator
                if (navigation.getParent()) {
                  navigation.getParent()?.navigate(Stacks.ConnectionStack, {
                    screen: Screens.Connection,
                    params: { proofId: record.id },
                  })
                } else {
                  // if we are in the root stack, use the current navigator
                  navigation.navigate(Stacks.ConnectionStack as any, {
                    screen: Screens.Connection,
                    params: { proofId: record.id },
                  })
                }
              },
            }
            const nav = navMap[record.state]
            if (nav) {
              nav()
            }
          },
        }
      })
    )

    const connectedMessage = connection
      ? {
          _id: 'connected',
          text: t('Chat.Connected.Text', { name: theirLabel }),
          renderEvent: () => (
            <ChatEvent
              role={Role.them}
              prefix={t('Chat.Connected.Before')}
              title={theirLabel}
              subtitle={t('Chat.Connected.After')}
            />
          ),
          createdAt: connection.createdAt,
          user: { _id: Role.them },
          iconType: MessageIconType.Connection,
        }
      : undefined

    transformedMessages.push(
      ...chatTimelineItems(chatEvents ?? [], (role) => (role === Role.me ? theme.rightText : theme.leftText), {
        systemLine: (record) => timerLine(t, record, theirLabel),
        expired,
        authorNames: { me: t('Chat.UserYou'), them: theirLabel },
        photoLabel: t('Chat.Photo'),
        unsupportedLabel: t('Chat.UnsupportedAttachment'),
      })
    )

    const finalMessages = transformedMessages.sort((a: any, b: any) => b.createdAt - a.createdAt)

    // Witness chat: only show text messages, connected card, and reporting pseudonym card.
    // Credential/proof event bubbles are redundant noise in the witness chat.
    // Regular chats: show everything including credential/proof events.
    const isWitnessConnection = store.witness?.activeWitnessConnectionId === connection?.id
    const displayMessages = isWitnessConnection
      ? finalMessages.filter(
          (msg: ExtendedChatMessage) =>
            msg.iconType !== MessageIconType.Credential && msg.iconType !== MessageIconType.Proof
        )
      : finalMessages

    const result = connectedMessage ? withConnectedCard(displayMessages, connectedMessage) : displayMessages
    if (!areChatMessagesEqual(latestMessagesRef.current, result)) {
      latestMessagesRef.current = result
      setMessages(result)
    }
  }, [
    ColorPalette,
    agent,
    basicMessages,
    theme,
    credentials,
    t,
    navigation,
    proofs,
    theirLabel,
    connection,
    w3cCredentialRecords,
    store,
    reportingEnabled,
    chatEvents,
    expired,
  ])

  return messages
}
