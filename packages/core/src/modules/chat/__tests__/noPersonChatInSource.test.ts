/**
 * A tripwire: this app has no conversation with a person, and no code for one. The DIDComm chat between two phones
 * (its two message types, its handlers, its send path, its per-contact record) was deleted; this test fails if any
 * of it is named again in live source, in the framework or in the app. So was the code that read a stored plain
 * message as chat: the rule that counted one as unread, the choice of a chat to open by its newest unread message, and
 * the notification row for one. So were two things only a conversation with a person had: disappearing messages (a
 * chat's timer, the sweep that deleted a message when its time came, the rule that kept its text out of a toast) and
 * the unsent text kept for a chat (its draft, and the wait for it before the app locked).
 *
 * What stays, and is not looked for here: the chat with an agent. It keeps the event store (ChatEventRecord, fold)
 * and names `keyring/chat/1.0` as the envelope it exchanges with the agent over the agent's own carrier. The event
 * format still names a timer and an expiry (chatEvent.ts), which the agent chat takes and drops.
 */
import fs from 'fs'
import path from 'path'

const CORE_SRC = path.resolve(__dirname, '../../..')
const APP = path.resolve(CORE_SRC, '../../../app')

/** A name of the deleted code, or the address its DIDComm messages were typed under. */
const GONE: [string, RegExp][] = [
  ['the DIDComm chat message types', /\/chat\/1\.0\/(event|capability)\b/],
  ['ChatEventMessage', /\bChatEventMessage\b/],
  ['ChatCapabilityMessage', /\bChatCapabilityMessage\b/],
  ['the chat handlers', /\b(setupChatInbound|receiveChatEventMessage|setupChatCapability|receiveChatProblemReport)\b/],
  ['the capability check', /\b(counterpartySpeaksChat|CHAT_MIN_RCE_VERSION)\b/],
  ['the per-contact chat record', /\bChatPeer(Record|Repository)\b/],
  ['the send path', /\b(sendChatText|sendChatPhoto|setChatTimer|sendCapabilityNoticeIfNeeded)\b/],
  ['the unread rule for a plain message', /\bisUnreadChatMessage\b/],
  ['the choice of a chat by its newest unread message', /\b(newestUnreadConnection|newestUnreadAcross)\b/],
  ['the notification row for a plain message', /\bNotificationType\.BasicMessage\b/],
  ["a chat's timer for disappearing messages", /\b(TIMER_CHOICES|timerOf|currentTimer|nextTimerVersion|hidesText)\b/],
  [
    'the sweep that deleted disappearing messages',
    /\b(useChatExpirySweep|sweepExpired|expiredIds|recordExpired|forgetExpired|effectiveExpiresInMs)\b/,
  ],
  [
    "a chat's unsent draft",
    /\b(afterChatDrafts|flushChatDrafts|saveDraft|loadDraft|clearDraft|saveChatDraft|loadChatDraft|clearChatDraft)\b/,
  ],
]

const isTest = (file: string) => /(__tests__|__mocks__|\.test\.)/.test(file)
function liveSource(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'android', 'ios', 'build', 'lib'].includes(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !isTest(full)) out.push(full)
    }
  }
  walk(root)
  return out
}

/** The app root's own source files (App.tsx, index.js, the container files): where a handler would be wired back. */
const appRoot = fs
  .readdirSync(APP, { withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(ts|tsx|js|jsx)$/.test(entry.name) && !/\.config\.js$/.test(entry.name))
  .map((entry) => path.join(APP, entry.name))

const files = [...liveSource(CORE_SRC), ...liveSource(path.join(APP, 'src')), ...appRoot]

describe('no code for a conversation with a person', () => {
  test('the scan read the source: the framework and the app, and the file that turns such messages away', () => {
    expect(files.filter((file) => file.startsWith(CORE_SRC)).length).toBeGreaterThan(800)
    expect(files.filter((file) => file.startsWith(APP)).length).toBeGreaterThan(20)
    expect(files).toContain(path.join(CORE_SRC, 'modules/chat/noPersonChat.ts'))
    for (const name of ['App.tsx', 'index.js', 'container-imp.ts']) expect(files).toContain(path.join(APP, name))
    // The patterns match what they are meant to (the same scan over a line that names one of each).
    const control = [
      "type = 'https://keyring.example/chat/1.0/event'",
      'new ChatEventMessage({ event })',
      'new ChatCapabilityMessage({ rceVersion })',
      'setupChatInbound(agent)',
      'await counterpartySpeaksChat(agent, connectionId)',
      'new ChatPeerRecord({ connectionId })',
      "await sendChatText(agent, connectionId, 'hi')",
      'if (isUnreadChatMessage(message)) unread += 1',
      'return newestUnreadAcross(basicMessages, chatEvents)',
      '<NotificationListItem notificationType={NotificationType.BasicMessage} notification={item} />',
      'const timer = timerOf(events)',
      'useChatExpirySweep(agent)',
      'lockShutdownRef.current = { agent, done: afterChatDrafts(shutdownAndClearAgentIfExists) }',
    ]
    GONE.forEach(([, pattern], index) => expect(pattern.test(control[index])).toBe(true))
  })

  test.each(GONE)('%s is named nowhere in live source', (_what, pattern) => {
    const hits = files.filter((file) => pattern.test(fs.readFileSync(file, 'utf8')))
    expect(hits.map((file) => path.relative(path.resolve(CORE_SRC, '../../..'), file))).toEqual([])
  })
})
