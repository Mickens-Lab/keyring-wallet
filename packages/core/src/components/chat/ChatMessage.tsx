import React, { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { View, Text } from 'react-native'
import { Bubble, IMessage, MessageProps } from 'react-native-gifted-chat'

import { useTheme } from '../../contexts/theme'
import { Role } from '../../types/chat'
import { ThemedText } from '../texts/ThemedText'
import type { ChatReaction } from '../../modules/chat/fold'
import { testIdWithKey } from '../../utils/testable'
import { ChatIds } from './Chat.ids'
import { ReactionChips } from './ReactionChips'
import { timeLabel, useDateWords, useUses24HourClock } from '../../utils/localDay'

// Date separator color as per design
const DATE_SEPARATOR_COLOR = '#888888'

export interface ChatMessageProps {
  messageProps: MessageProps<ExtendedChatMessage>
}

export interface ExtendedChatMessage extends IMessage {
  renderEvent: () => React.JSX.Element
  createdAt: Date
  /** Its current reactions, folded in (at most one per person). */
  reactions?: ChatReaction[]
  /**
   * The event it replies to, and what of it is shown: its text; that it disappeared on its timer; that it is not on
   * this phone; or nothing yet, while which originals disappeared is being read.
   */
  inReplyTo?: string
  replyTo?: { text: string; author?: string } | { expired: true } | { unavailable: true } | { unread: true }
  /** A line of the app's own among the messages (an agent's mention report), not a bubble. */
  kind?: 'system'
}

/**
 * The reactions under a message: each emoji once, with a count when both people chose it. The phone's own is
 * marked. Only reactions that are stored show here; nothing is drawn before it is sent.
 */
export const MessageReactions: React.FC<{ reactions: ChatReaction[]; isMe: boolean }> = ({ reactions, isMe }) => {
  const { t } = useTranslation()
  const counts = new Map<string, { count: number; mine: boolean }>()
  for (const reaction of reactions) {
    const entry = counts.get(reaction.emoji) ?? { count: 0, mine: false }
    counts.set(reaction.emoji, { count: entry.count + 1, mine: entry.mine || reaction.author === 'sent' })
  }
  const label = [...counts.entries()]
    .map(([emoji, { count, mine }]) =>
      mine ? t('Chat.ReactionYou', { emoji, count }) : t('Chat.ReactionThem', { emoji, count })
    )
    .join(', ')
  return (
    <ReactionChips
      chips={[...counts.entries()].map(([value, { count, mine }]) => ({ value, count, mine }))}
      isMe={isMe}
      label={label}
      testID={testIdWithKey(ChatIds.reactions)}
    />
  )
}

const MessageTime: React.FC<{ message: ExtendedChatMessage }> = ({ message }) => {
  const { ChatTheme: theme } = useTheme()
  const words = useDateWords()
  const use24h = useUses24HourClock()

  // Only the time, in the app's words and the phone's clock ("4:01 PM", "16:01"); the day pill says the day.
  const timeOnly = timeLabel(new Date(message.createdAt), words, use24h)
  const isMe = message.user._id === Role.me

  return <ThemedText style={isMe ? theme.timeStyleRight : theme.timeStyleLeft}>{timeOnly}</ThemedText>
}

/** What a reply's quote says of its original. */
const quoteOf = (replyTo: NonNullable<ExtendedChatMessage['replyTo']>, t: TFunction): string => {
  if ('text' in replyTo) return replyTo.text
  if ('expired' in replyTo) return t('Chat.ReplyExpired')
  if ('unavailable' in replyTo) return t('Chat.ReplyUnavailable')
  return ''
}

/**
 * What gifted-chat's MessageReply shows above a quote: the original's author, or, when the original is not on this
 * phone, why (there is no author to name). MessageReply prints `user.name`, or "Unknown" without one, and its own
 * English "You" whenever the quoted author's id equals the replying message's, so the id here never equals a real
 * author's.
 */
const quotedAuthor = (replyTo: NonNullable<ExtendedChatMessage['replyTo']>, t: TFunction) =>
  'text' in replyTo
    ? { _id: `quote:${replyTo.author ?? ''}`, name: replyTo.author }
    : { _id: 'quote:', name: quoteOf(replyTo, t) }

export const ChatMessage: React.FC<ChatMessageProps> = ({ messageProps }) => {
  const { ChatTheme: theme } = useTheme()
  const { t } = useTranslation()
  const message = useMemo(() => messageProps.currentMessage as ExtendedChatMessage, [messageProps])

  if (!message) {
    return null
  }

  const isMe = message.user?._id === Role.me

  // A line of the app's own among the messages (an agent's mention report): centered words, no bubble.
  if (message.kind === 'system') {
    return (
      <View>
        <View style={{ alignItems: 'center', marginVertical: 8, paddingHorizontal: 32 }}>
          <Text style={{ color: DATE_SEPARATOR_COLOR, fontSize: 14, textAlign: 'center' }}>{message.text}</Text>
        </View>
      </View>
    )
  }

  // Regular chat messages render as left/right bubbles
  return (
    <View>
      <View style={{ flexDirection: 'row', justifyContent: isMe ? 'flex-end' : 'flex-start' }}>
        <View style={{ ...theme.containerStyle }}>
          <Bubble
            {...messageProps}
            // A reply shows what it answers, through gifted-chat's own MessageReply: the original's text, or that it
            // expired, or that it is not on this phone.
            // 'unread' is a reply whose original is still being read: nothing to quote yet, so no quote (an empty one
            // would read "Unknown").
            currentMessage={
              message.replyTo && !('unread' in message.replyTo)
                ? {
                    ...message,
                    replyMessage: {
                      _id: message.inReplyTo ?? '',
                      text: 'text' in message.replyTo ? message.replyTo.text : '',
                      user: quotedAuthor(message.replyTo, t),
                    },
                  }
                : message
            }
            isUsernameVisible={false}
            renderMessageText={() => message.renderEvent()}
            containerStyle={{
              left: { margin: 0 },
              right: { margin: 0 },
            }}
            wrapperStyle={{
              left: { ...theme.leftBubble, minHeight: 0, marginLeft: 0 },
              right: { ...theme.rightBubble, minHeight: 0, marginRight: 0 },
            }}
            bottomContainerStyle={{
              left: { marginBottom: 0, paddingBottom: 0 },
              right: { marginBottom: 0, paddingBottom: 0 },
            }}
            textStyle={{
              left: { ...theme.leftText },
              right: { ...theme.rightText },
            }}
            renderTime={() => <MessageTime message={message} />}
            renderCustomView={() => null}
          />
          {message.reactions && message.reactions.length > 0 && (
            <MessageReactions reactions={message.reactions} isMe={isMe} />
          )}
        </View>
      </View>
    </View>
  )
}
