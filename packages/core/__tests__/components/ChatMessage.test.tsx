import { render } from '@testing-library/react-native'
import React from 'react'
import { MessageProps } from 'react-native-gifted-chat'

import { ChatMessage, ExtendedChatMessage } from '../../src/components/chat/ChatMessage'
import { Role } from '../../src/types/chat'
import { ChatIds } from '../../src/components/chat/Chat.ids'
import { testIdWithKey } from '../../src/utils/testable'

const user = {
  _id: Role.me,
}
const currentMessage: ExtendedChatMessage = {
  _id: '1',
  user,
  renderEvent: jest.fn(),
  text: 'test',
  createdAt: new Date('2024-01-01T00:00:00.000Z'),
}
const props: MessageProps<ExtendedChatMessage> = {
  user,
  currentMessage: currentMessage,
  position: 'left',
}

describe('ChatMessage', () => {
  // Set timezone to UTC for consistent date formatting across environments
  const originalTZ = process.env.TZ

  beforeAll(() => {
    process.env.TZ = 'UTC'
  })

  afterAll(() => {
    process.env.TZ = originalTZ
  })

  beforeEach(() => {
    jest.clearAllMocks()
  })

  test('a sent bubble renders correctly', () => {
    const tree = render(<ChatMessage messageProps={props} />)

    expect(tree).toMatchSnapshot()
  })
})

describe('chat lines and replies', () => {
  const chatItem = (overrides: Partial<ExtendedChatMessage>): MessageProps<ExtendedChatMessage> => ({
    user,
    position: 'left',
    currentMessage: {
      _id: 'item',
      user: { _id: Role.them },
      renderEvent: () => <></>,
      text: '',
      createdAt: new Date('2026-10-25T12:00:00.000Z'),
      ...overrides,
    },
  })

  test('a line about the chat itself is its words, not a bubble', () => {
    const tree = render(
      <ChatMessage messageProps={chatItem({ kind: 'system', text: 'Ana set messages to disappear after 1 hour' })} />
    )
    expect(tree.getByText('Ana set messages to disappear after 1 hour')).toBeTruthy()
  })

  test('a reply quotes its original, or says it expired, or that it is not on this phone, or nothing yet', () => {
    const quote = (replyTo: ExtendedChatMessage['replyTo']) =>
      render(<ChatMessage messageProps={chatItem({ text: 'the answer', inReplyTo: 'orig', replyTo })} />)
    expect(quote({ text: 'the question' }).getByText('the question')).toBeTruthy()
    expect(quote({ expired: true }).getByText('Chat.ReplyExpired')).toBeTruthy()
    expect(quote({ unavailable: true }).getByText('Chat.ReplyUnavailable')).toBeTruthy()
    const reading = quote({ unread: true })
    expect(reading.queryByText('Chat.ReplyExpired')).toBeNull()
    expect(reading.queryByText('Chat.ReplyUnavailable')).toBeNull()
  })
})

// The day's marker is gifted-chat's to draw (Chat.tsx renderDay, above each day's first message); a message draws
// none of its own, or the day shows twice (272's second date line, and the doubled pill a simulator run caught).
describe('a message names no day of its own', () => {
  const at = (iso: string, overrides: Partial<ExtendedChatMessage> = {}): ExtendedChatMessage => ({
    _id: iso,
    user: { _id: Role.them },
    renderEvent: () => <></>,
    text: 'hello',
    createdAt: new Date(iso),
    ...overrides,
  })
  const show = (message: ExtendedChatMessage, previousMessage?: ExtendedChatMessage) =>
    render(<ChatMessage messageProps={{ user, position: 'left', currentMessage: message, previousMessage }} />)

  test.each([
    ['a bubble', {}],
    ['a line about the chat itself', { kind: 'system' as const, text: 'Timer set' }],
  ])('%s on a new day: no pill and no date line', (_what, overrides) => {
    const tree = show(at('2026-10-16T09:00:00.000Z', overrides), at('2026-10-15T16:01:00.000Z'))
    expect(tree.queryByTestId(testIdWithKey(ChatIds.dayPill))).toBeNull()
    expect(tree.queryByText(/October 1[56], 2026|\d{4} \d{1,2}:\d{2} [AP]M/)).toBeNull()
  })
})
