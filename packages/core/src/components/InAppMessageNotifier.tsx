import { RepositoryEventTypes, type BaseEvent } from '@credo-ts/core'
import { useAgent } from '@bifold/react-hooks'
import { useNavigation } from '@react-navigation/native'
import React, { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import Toast from 'react-native-toast-message'

import { isConnectionExcludedFromNotifications } from '../hooks/notifications'
import { isAgentConnectEnabled } from '../modules/connected-agents/agentConnectFlag'
import { recordIdOfChatConnection } from '../modules/connected-agents/chat/chatIdentity'
import { AgentConnectionStore } from '../modules/connected-agents/store'
import { ChatEventRecord } from '../modules/agent-chat/records/ChatEventRecord'
import { messageTextOf } from './chat/messageText'
import { getActiveChatConnectionId } from '../utils/activeChatTracker'
import { messageWakeHold } from '../utils/messageWake'
import { Screens, Stacks, TabStacks } from '../types/navigators'

/**
 * Who sent a message on `connectionId`, and where a tap on its toast opens. Only an agent's chat toasts
 * (`agent-chat:<record id>`, `chatIdentity.ts`): it is named by its agent record and opens the agent's chat over
 * Contacts, as its row there does. A message on a person's connection has no conversation to open in this fork, so
 * it gets no toast. **Decided here:** no record for the agent (it was removed), or agent connect off, means no toast
 * either, since there is no chat to open.
 */
export type MessageSender = { kind: 'agent'; name: string; agentId: string }

const resolveSender = async (agent: any, connectionId: string): Promise<MessageSender | undefined> => {
  const agentId = recordIdOfChatConnection(connectionId)
  if (agentId === undefined) return undefined
  if (!isAgentConnectEnabled()) return undefined
  try {
    const record = await new AgentConnectionStore(agent).get(agentId)
    return record ? { kind: 'agent', name: record.name, agentId } : undefined
  } catch {
    return undefined
  }
}

/** Open the chat a toast is about: the agent's chat in the Contacts tab, with Contacts kept below, as its row opens it. */
export const openChatOf = (
  navigation: { navigate: (name: string, params?: object) => void },
  sender: MessageSender
) => {
  navigation.navigate(Stacks.TabStack, {
    screen: TabStacks.ContactStack,
    params: { screen: Screens.AgentChat, initial: false, params: { agentId: sender.agentId, name: sender.name } },
  })
}

const cut = (text: string) => (text.length > 80 ? text.substring(0, 80) + '…' : text)

/**
 * Listens for an agent's incoming chat messages (received keyring/chat messages on an agent's chat) and shows an
 * in-app toast when the user is not looking at that chat.
 *
 * The toast shows the message's text, cut to 80 characters. System notifications never carry text at all
 * (KEYRING_WAKE).
 */
const InAppMessageNotifier: React.FC = () => {
  const { agent } = useAgent()
  const navigation = useNavigation<any>()
  const { t } = useTranslation()

  useEffect(() => {
    if (!agent) return

    // A keyring/chat event is stored once, when it arrives (a duplicate is never saved): only a received message
    // toasts, never a reaction, a redaction or what this phone sent.
    const handleChatEvent = async ({ payload }: BaseEvent) => {
      const record = (payload as { record?: ChatEventRecord }).record
      if (record?.type !== ChatEventRecord.type || record.role !== 'received' || record.eventType !== 'message') return
      await notify(record.connectionId, () => chatPreview(record))
    }

    const chatPreview = (record: ChatEventRecord): string =>
      cut(messageTextOf(record, { photo: t('Chat.Photo'), unsupported: t('Chat.UnsupportedAttachment') }))

    const notify = async (connectionId: string, preview: () => string) => {
      if (isConnectionExcludedFromNotifications(connectionId)) return
      if (getActiveChatConnectionId() === connectionId) return
      // A tapped message notification is being resolved: wait for it. A tap opens a person's page, never an agent's
      // chat, so what waited is shown once the tap has settled, unless its chat is open by then.
      if (messageWakeHold.isHolding()) {
        messageWakeHold.after(() => {
          if (getActiveChatConnectionId() === connectionId) return
          void showToast(connectionId, preview)
        })
        return
      }
      await showToast(connectionId, preview)
    }

    const showToast = async (connectionId: string, preview: () => string) => {
      const sender = await resolveSender(agent, connectionId)
      if (!sender) return
      const senderName = sender.name
      const text2 = preview()

      Toast.show({
        type: 'message',
        text1: senderName,
        text2,
        visibilityTime: 4000,
        topOffset: 0,
        props: {
          senderInitial: senderName.charAt(0).toUpperCase(),
        },
        onPress: () => {
          Toast.hide()
          openChatOf(navigation, sender)
        },
      })
    }

    agent.events.on(RepositoryEventTypes.RecordSaved, handleChatEvent)

    return () => {
      agent.events.off(RepositoryEventTypes.RecordSaved, handleChatEvent)
    }
  }, [agent, navigation, t])

  return null
}

export default InAppMessageNotifier
