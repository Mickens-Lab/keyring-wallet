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
 *
 * The second half holds the same line for "Confirm it's you" (trust-tasks/confirmItsYou.ts), the one request a person
 * sends a person: it carries no words the asker typed. The names of a typed note (its check, its cap, its words on
 * screen, its test ids, the request type that carried one) are in no live source, no language file and no test-id
 * list, and its screens have no box to type in.
 *
 * The third part holds it for member badges (modules/badges, trust-tasks/module/badgeCredentials.ts): an offer and a
 * badge card show what the community says about the badge, and no words the giver wrote. A community's answer and a
 * badge credential may carry such words (an award's note, an evidence entry's narrative); nothing reads either, no
 * screen has a place for them, and their words on screen and test ids are in no live source, language file or test-id
 * list.
 *
 * The fourth part holds one more line for member badges: a community badge is never offered to or sent in a proof.
 * Every file that reads the Wallet's credentials for a request, or sends what was chosen for one, is named here and
 * takes badges out through modules/badges/badgesNotInProofs.ts; a file that starts to do either fails here until it
 * does too.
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
    expect(files).toContain(path.join(CORE_SRC, 'modules/agent-chat/noPersonChat.ts'))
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

/** A name of the note a "Confirm it's you" request could carry, or of what drew or sent one. */
const NOTE_GONE: [string, RegExp, string][] = [
  [
    'the check and the cap of a typed note',
    /\b(noteToSend|NOTE_MAX|SHEET_COUNTER_FROM|badNote)\b/,
    'const text = noteToSend(note)',
  ],
  [
    'the words for a note',
    /ConfirmItsYou\.(NoteLabel|NoteOnlyThey|NotePlaceholder|Counter|NoteNeeded|YouAsked|TheirNote|SheetPlaceholder|ProofNote)\b/,
    "<ThemedText>{t('ConfirmItsYou.NoteLabel')}</ThemedText>",
  ],
  [
    'the test ids of a note',
    /\b(ConfirmItsYouNote|ConfirmItsYouSheetNote|ConfirmChatNote|ConfirmItsYouCounter|ConfirmItsYouAsked)\b/,
    "note: 'ConfirmItsYouNote',",
  ],
  [
    'a note read from a request or its record',
    /\b(ask|prompt|expired|payload|newest)\.note\b/,
    '<ThemedText>{prompt.note}</ThemedText>',
  ],
  [
    'the request type that carried a note',
    /person\/confirm-request\/0\.1\b/,
    "export const TYPE_URI = 'https://keyring.example/spec/person/confirm-request/0.1'",
  ],
]

/** The keys the three language files had for a note, under ConfirmItsYou. */
const NOTE_WORDS = [
  'NoteLabel',
  'NoteOnlyThey',
  'NotePlaceholder',
  'Counter',
  'NoteNeeded',
  'YouAsked',
  'TheirNote',
  'SheetPlaceholder',
  'ProofNote',
]
const NOTE_TEST_IDS =
  /"(ConfirmItsYouNote|ConfirmItsYouSheetNote|ConfirmChatNote|ConfirmItsYouCounter|ConfirmItsYouAsked)"/
const TRUST_TASKS = path.join(CORE_SRC, 'modules/trust-tasks')
/** Every screen of Confirm it's you: asking, the request on the asked phone, and both as cards on a contact's page. */
const CONFIRM_SCREENS = [
  'screens/ConfirmItsYouRow.tsx',
  'screens/ConfirmRequestCard.tsx',
  'screens/TheirConfirmRequest.tsx',
  'components/ConfirmItsYouModal.tsx',
].map((file) => path.join(TRUST_TASKS, file))
const REPO = path.resolve(CORE_SRC, '../../..')

describe('no words typed to a person: "Confirm it\'s you" carries no note', () => {
  test('the scan read the files it is about, and each pattern matches what it is meant to', () => {
    for (const file of [...CONFIRM_SCREENS, path.join(TRUST_TASKS, 'confirmItsYou.ts')]) expect(files).toContain(file)
    expect(files).toContain(path.join(TRUST_TASKS, 'confirmItsYouSpec.ts'))
    for (const [, pattern, control] of NOTE_GONE) expect(pattern.test(control)).toBe(true)
  })

  test.each(NOTE_GONE)('%s is named nowhere in live source', (_what, pattern) => {
    const hits = files.filter((file) => pattern.test(fs.readFileSync(file, 'utf8')))
    expect(hits.map((file) => path.relative(REPO, file))).toEqual([])
  })

  test('the request type is 0.2, and its payload is a challenge and an expiry', () => {
    const spec = fs.readFileSync(path.join(TRUST_TASKS, 'confirmItsYouSpec.ts'), 'utf8')
    expect(spec).toMatch(/TYPE_URI = `\$\{TYPE_FAMILY\}0\.2`/)
    expect(spec).toMatch(/required: \['challenge', 'expiresAt'\]/)
    expect(spec).not.toMatch(/\bnote\??:/)
  })

  test("no screen of Confirm it's you has a box to type in (control: a screen with one is seen)", () => {
    const box = /\bTextInput\b/
    for (const file of CONFIRM_SCREENS)
      expect([path.basename(file), box.test(fs.readFileSync(file, 'utf8'))]).toEqual([path.basename(file), false])
    expect(box.test(fs.readFileSync(path.join(TRUST_TASKS, 'screens/SignIn.tsx'), 'utf8'))).toBe(true)
  })

  test.each(['en', 'fr', 'pt-br'])(
    '%s has no words for a note under ConfirmItsYou (control: the block is read)',
    (lang) => {
      const file = path.join(CORE_SRC, `localization/${lang}/${lang}.json`)
      const words = JSON.parse(fs.readFileSync(file, 'utf8')).ConfirmItsYou as Record<string, unknown>
      expect(typeof words.ComposeBody).toBe('string')
      expect(Object.keys(words).filter((key) => NOTE_WORDS.includes(key))).toEqual([])
    }
  )

  test('the app has no words of its own for one either (control: its language files are read)', () => {
    // The app's own strings are source files (app/src/localization/<lang>/index.ts), keyed as objects.
    const own = files.filter((file) => file.startsWith(path.join(APP, 'src/localization') + path.sep))
    expect(own.length).toBeGreaterThanOrEqual(3)
    // 'Counter' is left out: a word any screen may use for something else.
    const named = new RegExp(`\\b(${NOTE_WORDS.filter((word) => word !== 'Counter').join('|')})\\b`)
    expect(named.test("NoteLabel: 'Your note',")).toBe(true)
    const hits = own.filter((file) => named.test(fs.readFileSync(file, 'utf8')))
    expect(hits.map((file) => path.relative(REPO, file))).toEqual([])
  })

  test.each(['packages/core/testids.json', 'e2e/lib/testids.json'])(
    '%s lists no test id of a note (control: it lists the Send button)',
    (manifest) => {
      const text = fs.readFileSync(path.join(REPO, manifest), 'utf8')
      expect(text).toContain('"ConfirmItsYouSend"')
      expect(NOTE_TEST_IDS.test('    "ConfirmItsYouNote": ["src/x.tsx"],')).toBe(true)
      expect(NOTE_TEST_IDS.test(text)).toBe(false)
    }
  )
})

/** A name of the note a badge's giver could write, or of what read or drew one; lines it matches; living lines it leaves alone. */
const BADGE_NOTE_GONE: [string, RegExp, string[], string[]][] = [
  [
    'the words for a badge note',
    /\b(Badges\.NoteToYou|BadgeCard\.Notes(Private)?)\b/,
    ["{t('Badges.NoteToYou')}", "{t('BadgeCard.Notes')}", "{t('BadgeCard.NotesPrivate')}"],
    // A longer key that only starts the same way is another key.
    ["{t('BadgeCard.NotesOff')}", "{t('Badges.NoteToYourself')}", "{t('Badges.OfferedToYou')}"],
  ],
  [
    'the test ids of a badge note',
    /\b(CommunityBadgeOfferNote|BadgeCardNotes|BadgesIds\.offerNote)\b|\bofferNote\s*:/,
    [
      "offerNote: 'CommunityBadgeOfferNote',",
      "testID={testIdWithKey('BadgeCardNotes')}",
      'testID={testIdWithKey(BadgesIds.offerNote)}',
    ],
    ["offer: 'CommunityBadgeOffer',", "offerExpires: 'CommunityBadgeOfferExpires',", "testIdWithKey('BadgeCardName')"],
  ],
  [
    'a note read from an offer or its award (`offer.note`, `award.note`)',
    /\b(offer|award)\??\.note\b/,
    ['{offer.note ? (', 'const note = text(award?.note, 500)', '<ThemedText>{`“${offer.note}”`}</ThemedText>'],
    ['<ThemedText style={styles.note}>', 'offer.name', 'offer.notePad'],
  ],
  [
    "a narrative read from anything but a badge's criteria (an evidence entry's is the giver's words)",
    /(?<!criteria(\)\?)?)(\.narrative\b|\[['"`]narrative['"`]\])/,
    ['const note = text(e.narrative)', 'entry?.narrative', "e['narrative']"],
    [
      'const criteria = text(object(achievement.criteria)?.narrative)',
      "/** The Achievement's `criteria.narrative`. */",
    ],
  ],
]

const BADGES = path.join(CORE_SRC, 'modules/badges')
const BADGE_CREDENTIALS = path.join(TRUST_TASKS, 'module/badgeCredentials.ts')
/** Every live file of member badges: the client, its screens, the Wallet's card, and the reader of a badge credential. */
const badgeFiles = [...files.filter((file) => file.startsWith(BADGES + path.sep)), BADGE_CREDENTIALS]
/** A file's code lines: no comment line, and no comment at a line's end. */
const codeLines = (text: string): string[] =>
  text
    .split('\n')
    .filter((line) => !/^\s*(\/\*|\*|\/\/)/.test(line))
    .map((line) => line.replace(/\s\/\/ .*$/, ''))
const NOTE_WORD = /\bnotes?\b/i

describe("no words a badge's giver wrote: an offer and a badge card carry no note", () => {
  test('the scan read the files it is about, and each pattern matches what it is meant to and nothing more', () => {
    for (const file of [
      'wire.ts',
      'types.ts',
      'fakeBadgeService.ts',
      'components/Badges.ids.ts',
      'components/CommunityBadgesSection.tsx',
      'wallet/BadgeCardDetails.tsx',
    ])
      expect(badgeFiles).toContain(path.join(BADGES, file))
    expect(files).toContain(BADGE_CREDENTIALS)
    expect(badgeFiles.length).toBeGreaterThanOrEqual(15)
    for (const [what, pattern, gone, living] of BADGE_NOTE_GONE) {
      for (const line of gone) expect([what, line, pattern.test(line)]).toEqual([what, line, true])
      for (const line of living) expect([what, line, pattern.test(line)]).toEqual([what, line, false])
    }
  })

  test.each(BADGE_NOTE_GONE)('%s is named nowhere in live source', (_what, pattern) => {
    const hits = files.filter((file) => pattern.test(fs.readFileSync(file, 'utf8')))
    expect(hits.map((file) => path.relative(REPO, file))).toEqual([])
  })

  test('no code line of member badges names a note (control: a line that does is seen, a comment is not)', () => {
    expect(codeLines('  const note = text(award?.note, 500)\n').some((line) => NOTE_WORD.test(line))).toBe(true)
    expect(
      codeLines('  evidence: { note?: string; acceptedAt?: string }[]\n').some((line) => NOTE_WORD.test(line))
    ).toBe(true)
    expect(
      codeLines('    note: { color: grey },\n  const notes = view.evidence\n').filter((line) => NOTE_WORD.test(line))
    ).toHaveLength(2)
    expect(codeLines(' * The note its giver wrote is not read.\n  // a note\n  const a = 1 // no note\n')).toEqual([
      '  const a = 1',
      '',
    ])
    const hits = badgeFiles.flatMap((file) =>
      codeLines(fs.readFileSync(file, 'utf8'))
        .filter((line) => NOTE_WORD.test(line))
        .map((line) => `${path.relative(REPO, file)}: ${line.trim()}`)
    )
    expect(hits).toEqual([])
  })

  test('no screen of member badges has a box to type in (control: a screen with one is seen)', () => {
    const box = /\bTextInput\b/
    const screens = badgeFiles.filter((file) => file.endsWith('.tsx'))
    expect(screens.length).toBeGreaterThanOrEqual(6)
    expect(
      screens.filter((file) => box.test(fs.readFileSync(file, 'utf8'))).map((file) => path.basename(file))
    ).toEqual([])
    expect(box.test(fs.readFileSync(path.join(TRUST_TASKS, 'screens/SignIn.tsx'), 'utf8'))).toBe(true)
  })

  test.each(['en', 'fr', 'pt-br'])('%s has no words for a badge note (control: both blocks are read)', (lang) => {
    const file = path.join(CORE_SRC, `localization/${lang}/${lang}.json`)
    const words = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>
    expect(typeof words.Badges.OfferedToYou).toBe('string')
    expect(typeof words.BadgeCard.GivenBy).toBe('string')
    const named = /note/i
    expect(named.test('NoteToYou') && named.test('Notes') && named.test('NotesPrivate')).toBe(true)
    expect(Object.keys(words.Badges).filter((key) => named.test(key))).toEqual([])
    expect(Object.keys(words.BadgeCard).filter((key) => named.test(key))).toEqual([])
  })

  test('the app has no words of its own for one either (control: its language files are read)', () => {
    const own = files.filter((file) => file.startsWith(path.join(APP, 'src/localization') + path.sep))
    expect(own.length).toBeGreaterThanOrEqual(3)
    // 'Notes' alone is left out: a word any screen may use for something else.
    const named = /\b(NoteToYou|NotesPrivate)\b/
    expect(named.test("NoteToYou: 'Their note to you',")).toBe(true)
    const hits = own.filter((file) => named.test(fs.readFileSync(file, 'utf8')))
    expect(hits.map((file) => path.relative(REPO, file))).toEqual([])
  })

  test.each(['packages/core/testids.json', 'e2e/lib/testids.json'])(
    '%s lists no test id of a badge note (control: it lists the offer and the card)',
    (manifest) => {
      const ids = /"(CommunityBadgeOfferNote|BadgeCardNotes|BadgesIds\.offerNote)"/
      const text = fs.readFileSync(path.join(REPO, manifest), 'utf8')
      expect(text).toContain('"CommunityBadgeOffer"')
      expect(text).toContain('"BadgeCardGivenBy"')
      expect(text).toContain('"BadgesIds.offer"')
      expect(ids.test('    "CommunityBadgeOfferNote": ["src/modules/badges/components/Badges.ids.ts"],')).toBe(true)
      expect(ids.test('    "BadgeCardNotes": ["src/modules/badges/wallet/BadgeCardDetails.tsx"],')).toBe(true)
      expect(ids.test('      "src/modules/badges/components/CommunityBadgesSection.tsx": "BadgesIds.offerNote"')).toBe(
        true
      )
      expect(ids.test(text)).toBe(false)
    }
  )
})

/** A call that reads the Wallet's credentials for a request, or sends what was chosen for one; a line it matches. */
const PROOF_CALLS: [string, RegExp, string][] = [
  [
    "reading the Wallet's credentials for a request",
    /\.getCredentialsForRequest\(/,
    'const credentials = await didcomm.proofs.getCredentialsForRequest({',
  ],
  [
    'resolving an OpenID presentation request',
    /\.resolveOpenId4VpAuthorizationRequest\(/,
    'const resolved = await agent.modules.openid4vc.holder.resolveOpenId4VpAuthorizationRequest(request)',
  ],
  ['answering a proof request', /\bproofs\.acceptRequest\(/, 'await agent.modules.didcomm.proofs.acceptRequest({'],
  [
    'answering an OpenID presentation request',
    /\.acceptOpenId4VpAuthorizationRequest\(/,
    'const result = await agent.openid4vc.holder.acceptOpenId4VpAuthorizationRequest({',
  ],
  [
    'leaving the choice of credentials to the library',
    /\.selectCredentialsFor\w*\(/,
    'return agent.openid4vc.holder.selectCredentialsForDcqlRequest(queryResult)',
  ],
]
/** The files that make such a call, and what each takes from the filter to keep badges out. */
const PROOF_FILES: [string, RegExp][] = [
  ['modules/openid/resolverProof.tsx', /\bpexWithoutBadges\([\s\S]*\bdcqlWithoutBadges\(/],
  ['modules/trust-tasks/builtinTasks.ts', /\bwithoutBadgeRecords\(/],
  ['screens/ProofRequest.tsx', /\bwithoutBadgeRecords\(/],
  ['utils/helpers.ts', /\bpexWithoutBadges\(/],
]
/**
 * What would leave the library to answer a proof request on its own, choosing from all the Wallet holds; a line each
 * matches; a living line it leaves alone.
 */
const LIBRARY_ANSWERS: [string, RegExp, string, string][] = [
  [
    'answering every proof request without asking',
    /\bDidCommAutoAcceptProof\.Always\b/,
    'autoAcceptProofs: DidCommAutoAcceptProof.Always,',
    'autoAcceptProofs: DidCommAutoAcceptProof.ContentApproved,',
  ],
  [
    'one proof request set to be answered without asking',
    /\bautoAcceptProof\s*:/,
    'autoAcceptProof: DidCommAutoAcceptProof.ContentApproved,',
    'autoAcceptProofs: DidCommAutoAcceptProof.ContentApproved,',
  ],
  [
    'proposing a proof, which a request that matches it then answers without asking',
    /\.proposeProof\(|\bproofs\.negotiate(Request|Proposal)\(/,
    'await agent.modules.didcomm.proofs.proposeProof({',
    'await agent.modules.didcomm.proofs.declineRequest({ proofExchangeRecordId: proof.id })',
  ],
]
const BADGE_FILTER = path.join(BADGES, 'badgesNotInProofs.ts')
const FROM_BADGE_FILTER = /from '(\.\.\/)+(modules\/)?badges\/badgesNotInProofs'/
/** The app's own reader of a request's credentials: nothing calls it, so it offers nothing. */
const APP_READER = path.join(APP, 'src/utils/credentials.ts')
const APP_READER_NAME = /\bcredentialsMatchForProof\b/
const code = (file: string) => codeLines(fs.readFileSync(file, 'utf8')).join('\n')

describe('a community badge is never offered to or sent in a proof', () => {
  test('the scan read the files it is about, and each pattern matches what it is meant to', () => {
    expect(files).toContain(BADGE_FILTER)
    expect(files).toContain(APP_READER)
    for (const [file] of PROOF_FILES) expect(files).toContain(path.join(CORE_SRC, file))
    for (const [what, pattern, control] of PROOF_CALLS) {
      expect([what, pattern.test(control)]).toEqual([what, true])
      // A comment that names a call is not a call.
      expect([what, pattern.test(codeLines(`  // ${control}\n   * ${control}\n`).join('\n'))]).toEqual([what, false])
    }
    expect(FROM_BADGE_FILTER.test("import { pexWithoutBadges } from '../modules/badges/badgesNotInProofs'")).toBe(true)
    expect(FROM_BADGE_FILTER.test("import { withoutBadgeRecords } from '../badges/badgesNotInProofs'")).toBe(true)
    expect(FROM_BADGE_FILTER.test("import { areBadgesInWallet } from '../modules/badges/badgesSwitch'")).toBe(false)
  })

  test.each(PROOF_CALLS)('%s happens only in a file that takes badges out', (_what, pattern) => {
    const known = [...PROOF_FILES.map(([file]) => path.join(CORE_SRC, file)), APP_READER]
    const hits = files.filter((file) => pattern.test(code(file)))
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.filter((file) => !known.includes(file)).map((file) => path.relative(REPO, file))).toEqual([])
  })

  test.each(PROOF_FILES)('%s takes badges out through the filter', (file, uses) => {
    const source = code(path.join(CORE_SRC, file))
    expect(PROOF_CALLS.some(([, pattern]) => pattern.test(source))).toBe(true)
    expect([file, FROM_BADGE_FILTER.test(source)]).toEqual([file, true])
    expect([file, uses.test(source)]).toEqual([file, true])
  })

  test.each(LIBRARY_ANSWERS)('%s is in no live source', (what, pattern, gone, living) => {
    expect([what, pattern.test(gone), pattern.test(living)]).toEqual([what, true, false])
    const hits = files.filter((file) => pattern.test(code(file)))
    expect(hits.map((file) => path.relative(REPO, file))).toEqual([])
  })

  test('the agent answers a proof request by itself only when it matches a proof this phone proposed (control: both agent set-ups are read)', () => {
    const setUps = [path.join(CORE_SRC, 'utils/agent.ts'), path.join(APP, 'src/utils/bc-agent-modules.ts')]
    for (const file of setUps) {
      expect(files).toContain(file)
      expect([path.relative(REPO, file), code(file).match(/\bautoAcceptProofs: (\S+),/)?.[1]]).toEqual([
        path.relative(REPO, file),
        'DidCommAutoAcceptProof.ContentApproved',
      ])
    }
  })

  test("the app's own reader of a request's credentials is called nowhere (control: its own file names it)", () => {
    const named = files.filter((file) => APP_READER_NAME.test(fs.readFileSync(file, 'utf8')))
    expect(named.map((file) => path.relative(REPO, file))).toEqual([path.relative(REPO, APP_READER)])
    // In its own file, it is named once: where it is made.
    expect(fs.readFileSync(APP_READER, 'utf8').match(new RegExp(APP_READER_NAME, 'g'))).toHaveLength(1)
  })
})
