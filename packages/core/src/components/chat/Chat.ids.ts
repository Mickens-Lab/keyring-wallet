/** The testIDs of the chat screen's message actions: the contract the e2e drivers and the tests hold against. Values never change meaning; add, never rename. */
export const ChatIds = {
  // The reactions shown under a message.
  reactions: 'ChatMessageReactions',
  // The composer's field (the pill). Send has no id of ours: its handle is gifted-chat's GC_SEND_TOUCHABLE on the
  // touchable (MessageInput renderSend).
  composerField: 'ChatComposerField',
  // A day's marker ("Today", "Wed 15 Oct"): above its first message, and floating at the top while scrolling.
  dayPill: 'ChatDayPill',
} as const
