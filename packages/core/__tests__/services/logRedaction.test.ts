/**
 * The rule that keeps a message's text out of a log line's data (src/services/logRedaction.ts): every DIDComm
 * message is reduced to its type, id and thread, except protocol basic messages and the transport and handshake
 * families on a short list; and it neither changes its input nor throws on any input.
 */
import fs from 'fs'
import path from 'path'

import {
  HIDDEN_FIELDS_BY_FAMILY,
  NOT_LOGGED,
  WHOLE_MESSAGE_FAMILIES,
  protocolFamily,
  redactMessageBodies,
} from '../../src/services/logRedaction'

const BASIC_V1 = 'https://didcomm.org/basicmessage/1.0/message'
const BASIC_V2 = 'https://didcomm.org/basicmessage/2.0/message'
const CHAT_EVENT = 'https://keyring.example/chat/1.0/event'
const CHAT_CAPABILITY = 'https://keyring.example/chat/1.0/capability'
const MADE_UP = 'https://example.org/made-up/3.1/thing'

const WORDS = 'Meet me by the red door at noon'
const NOTE = 'call me before you confirm'
const PROTOCOL_JSON = JSON.stringify({ type: 'session-request', counterpartyDid: 'did:peer:0zBob' })
const PROTOCOL_LINE = 'vrc:ping:1'
const ANNOUNCEMENT = 'This is my relationship DID: vrc:relationshipDid:did:peer:0zAlice vrc:rceVersion:5'

const v1 = (content: unknown) => ({
  '@type': BASIC_V1,
  '@id': 'msg-1',
  content,
  sent_time: '2026-12-20T10:00:00.000Z',
  '~l10n': { locale: 'en' },
})
const v2 = (content: unknown) => ({
  type: BASIC_V2,
  id: 'msg-2',
  from: 'did:peer:0zAlice',
  thid: 'thread-2',
  created_time: 1797000000,
  body: { content },
})
const chatEvent = () => ({
  '@type': CHAT_EVENT,
  '@id': 'msg-3',
  '~thread': { thid: 'thread-3' },
  event: { kind: 'text', text: WORDS, id: 'event-1' },
  sent_time: '2026-12-20T10:00:00.000Z',
})
const REDUCED_V1 = { '@type': BASIC_V1, '@id': 'msg-1', body: NOT_LOGGED }
const REDUCED_V2 = { type: BASIC_V2, id: 'msg-2', thid: 'thread-2', body: NOT_LOGGED }
const REDUCED_CHAT = { '@type': CHAT_EVENT, '@id': 'msg-3', '~thread': { thid: 'thread-3' }, body: NOT_LOGGED }

/** Messages of the families that are logged whole, in the shapes the library gives them. */
const LABEL = 'Rosalind at the red door'
const didExchangeRequest = () => ({
  '@type': 'https://didcomm.org/didexchange/1.1/request',
  '@id': 'msg-10',
  '~thread': { thid: 'msg-10', pthid: 'invitation-1' },
  label: LABEL,
  did: 'did:peer:1zQmRequester',
  'did_doc~attach': { '@id': 'doc-1', 'mime-type': 'application/json', data: { base64: 'eyJpZCI6ImRpZDpwZWVyIn0=' } },
})
const didExchangeResponse = () => ({
  '@type': 'https://didcomm.org/didexchange/1.1/response',
  '@id': 'msg-12',
  '~thread': { thid: 'msg-10' },
  did: 'did:peer:1zQmResponder',
  'did_doc~attach': { '@id': 'doc-2', 'mime-type': 'application/json', data: { base64: 'eyJpZCI6ImRpZDpwZWVyIn0=' } },
})
const connectionRequest = () => ({
  '@type': 'https://didcomm.org/connections/1.0/request',
  '@id': 'msg-13',
  label: LABEL,
  connection: { DID: 'did:sov:Requester', DIDDoc: { id: 'did:sov:Requester', publicKey: [{ id: '#1', key: 'z6Mk' }] } },
})
const featuresQuery = (comment?: unknown) => ({
  '@type': 'https://didcomm.org/discover-features/1.0/query',
  '@id': 'msg-14',
  query: 'https://didcomm.org/*',
  ...(comment === undefined ? {} : { comment }),
})
const problemReport = () => ({
  '@type': 'https://didcomm.org/notification/1.0/problem-report',
  '@id': 'msg-15',
  '~thread': { thid: 'msg-1' },
  description: { en: 'Error handling message msg-1. The message type is not supported', code: 'message-parse-failure' },
})
const trustPing = () => ({
  '@type': 'https://didcomm.org/trust_ping/1.0/ping',
  '@id': 'msg-11',
  response_requested: false,
  '~transport': { return_route: 'all' },
})
const WHOLE_MESSAGES: [string, Record<string, unknown>][] = [
  [
    'connections',
    { '@type': 'https://didcomm.org/connections/1.0/response', '@id': 'm', 'connection~sig': { signer: 'z6Mk' } },
  ],
  ['didexchange', didExchangeResponse()],
  ['trust_ping', trustPing()],
  [
    'coordinate-mediation',
    { '@type': 'https://didcomm.org/coordinate-mediation/1.0/mediate-grant', '@id': 'm', endpoint: 'wss://m' },
  ],
  [
    'routing',
    { '@type': 'https://didcomm.org/routing/1.0/forward', '@id': 'm', to: 'z6MkTo', msg: { protected: 'x' } },
  ],
  ['messagepickup', { '@type': 'https://didcomm.org/messagepickup/2.0/status', '@id': 'm', message_count: 2 }],
  ['message-pickup', { type: 'https://didcomm.org/message-pickup/4.0/status', id: 'm', body: { message_count: 2 } }],
  [
    'discover-features',
    { '@type': 'https://didcomm.org/discover-features/1.0/query', '@id': 'm', query: 'https://didcomm.org/*' },
  ],
  ['notification', problemReport()],
]

/** This app's own message types, read from where they are defined, with the name of each. */
const REPO = path.resolve(__dirname, '../../../..')
function ownMessageTypes(): [string, string][] {
  const found: [string, string][] = []
  const files = [
    ...fs.readdirSync(path.join(REPO, 'packages/trust-tasks/src')).map((name) => `packages/trust-tasks/src/${name}`),
    'app/src/push/mediatorDeviceInfo.ts',
  ].filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  for (const file of files) {
    const text = fs.readFileSync(path.join(REPO, file), 'utf8')
    for (const [, argument] of text.matchAll(/parseMessageType\(([^)]+)\)/g)) {
      const literal = /^'([^']+)'$/.exec(argument)
      const constant = new RegExp(`export const ${argument} = '([^']+)'`).exec(text)
      const uri = literal?.[1] ?? constant?.[1]
      if (!uri) throw new Error(`${file}: the type given to parseMessageType(${argument}) could not be read`)
      found.push([argument.replace(/'/g, ''), uri])
    }
  }
  return found
}
const OWN_MESSAGE_TYPES = ownMessageTypes()
const TRUST_TASK_TYPE = OWN_MESSAGE_TYPES.find(([name]) => name === 'TRUST_TASK_ENVELOPE_TYPE')?.[1] as string
const TRUST_TASK_V2_TYPE = OWN_MESSAGE_TYPES.find(([name]) => name === 'TRUST_TASK_V2_ENVELOPE_TYPE')?.[1] as string

/** A Trust Task document that carries what a person typed, and the two messages it travels in. */
const confirmDocument = () => ({
  id: 'urn:uuid:11111111-2222-4333-8444-555555555555',
  type: 'https://trusttasks.org/spec/keyring/confirm/0.1',
  threadId: 'thread-9',
  payload: { ask: 'confirm-its-you', note: NOTE },
})
const trustTaskV1 = () => ({
  '@type': TRUST_TASK_TYPE,
  '@id': 'msg-20',
  '~thread': { thid: 'thread-9' },
  '~attach': [{ '@id': 'trust-task', 'mime-type': 'application/json', data: { json: confirmDocument() } }],
})
const trustTaskV2 = () => ({ type: TRUST_TASK_V2_TYPE, id: 'msg-21', thid: 'thread-9', body: confirmDocument() })

/**
 * A validation failure in the library's shape (built by hand here; the logger test uses a real one): an Error whose `validationErrors` hold class-validator's entries, each with the whole message as `target`.
 */
class FailedValidation extends Error {
  public validationErrors: unknown[]

  public constructor(validationErrors: unknown[]) {
    super('DidCommBasicMessage: Failed to validate class.')
    this.name = 'ClassValidationError'
    this.validationErrors = validationErrors
  }
}
const validationEntry = (target: unknown = v1(WORDS)) => ({
  target,
  value: WORDS,
  property: 'content',
  children: [
    {
      target,
      value: { text: WORDS },
      property: 'nested',
      constraints: { isString: 'nested must be a string' },
      children: [],
      contexts: { isString: { said: WORDS } },
    },
  ],
  constraints: { matches: 'content must match /x/ regular expression' },
})
const REDUCED_ENTRY = {
  property: 'content',
  constraints: { matches: 'content must match /x/ regular expression' },
  children: [{ property: 'nested', constraints: { isString: 'nested must be a string' }, children: [] }],
}
const failedValidation = () => new FailedValidation([validationEntry()])

/** A structured copy taken before the call, to show the call changed nothing. */
const snapshot = <T>(value: T): T => JSON.parse(JSON.stringify(value))

/** A message class instance as the library has them: its fields are its own, and a serializer reads it by toJSON. */
class MessageInstance {
  public readonly calls: string[] = []
  private readonly json: Record<string, unknown>

  public constructor(json: Record<string, unknown>) {
    this.json = json
  }

  public toJSON(): Record<string, unknown> {
    this.calls.push('toJSON')
    return { ...this.json }
  }
}

describe('redactMessageBodies', () => {
  describe('the rule: a message of any type keeps only its type, id and thread', () => {
    it("reduces a v1 basic message that holds a person's text, and does not change it", () => {
      const data = v1(WORDS)
      const before = snapshot(data)

      const result = redactMessageBodies(data)

      expect(result).toEqual(REDUCED_V1)
      expect(result).not.toBe(data)
      expect(data).toEqual(before)
    })

    it("reduces a v2 basic message that holds a person's text (type, id, thid)", () => {
      const data = v2(WORDS)
      const before = snapshot(data)

      expect(redactMessageBodies(data)).toEqual(REDUCED_V2)
      expect(data).toEqual(before)
    })

    it('reduces a chat event, a capability notice and a v2 chat message', () => {
      expect(redactMessageBodies(chatEvent())).toEqual(REDUCED_CHAT)
      expect(redactMessageBodies({ '@type': CHAT_CAPABILITY, '@id': 'msg-4', rceVersion: 6, note: WORDS })).toEqual({
        '@type': CHAT_CAPABILITY,
        '@id': 'msg-4',
        body: NOT_LOGGED,
      })
      expect(
        redactMessageBodies({
          type: CHAT_EVENT,
          id: 'msg-5',
          thid: 'thread-5',
          from: 'did:peer:0zA',
          body: { text: WORDS },
        })
      ).toEqual({ type: CHAT_EVENT, id: 'msg-5', thid: 'thread-5', body: NOT_LOGGED })
    })

    it('reduces a Trust Task message that carries a note a person typed, in both of its carriages', () => {
      const first = trustTaskV1()
      const second = trustTaskV2()

      const results = [redactMessageBodies(first), redactMessageBodies(second)]

      expect(results[0]).toEqual({
        '@type': TRUST_TASK_TYPE,
        '@id': 'msg-20',
        '~thread': { thid: 'thread-9' },
        body: NOT_LOGGED,
      })
      expect(results[1]).toEqual({ type: TRUST_TASK_V2_TYPE, id: 'msg-21', thid: 'thread-9', body: NOT_LOGGED })
      expect(JSON.stringify(results)).not.toContain('call me')
      expect(JSON.stringify(first)).toContain(NOTE)
      expect(JSON.stringify(second)).toContain(NOTE)
    })

    it('reduces a v2 Trust Task message the library has put in the v1 shape (the document spread at the top)', () => {
      const data = { '@type': TRUST_TASK_V2_TYPE, '@id': 'msg-21', ...confirmDocument(), from: 'did:peer:0zAlice' }

      const result = redactMessageBodies(data)

      // `id` and `type` are the document's here: which task it was is still told, and nothing of what it said.
      expect(result).toEqual({
        '@type': TRUST_TASK_V2_TYPE,
        type: 'https://trusttasks.org/spec/keyring/confirm/0.1',
        '@id': 'msg-21',
        id: 'urn:uuid:11111111-2222-4333-8444-555555555555',
        body: NOT_LOGGED,
      })
      expect(JSON.stringify(result)).not.toContain('call me')
    })

    it.each([
      ['a made-up type', { '@type': MADE_UP, '@id': 'm', anything: WORDS }],
      [
        'a type without a version and name (the agent chat envelope)',
        { type: 'https://trusttasks.org/spec/keyring/chat/1.0', id: 'm', payload: { text: WORDS } },
      ],
      ['a Trust Task document itself', { ...confirmDocument(), id: 'm' }],
      [
        'credential issuance',
        { '@type': 'https://didcomm.org/issue-credential/2.0/offer-credential', '@id': 'm', comment: WORDS },
      ],
      [
        'proof presentation',
        { '@type': 'https://didcomm.org/present-proof/2.0/request-presentation', '@id': 'm', comment: WORDS },
      ],
      ['a question', { '@type': 'https://didcomm.org/questionanswer/1.0/question', '@id': 'm', question_text: WORDS }],
      [
        'an out-of-band invitation',
        { '@type': 'https://didcomm.org/out-of-band/1.1/invitation', '@id': 'm', goal: WORDS },
      ],
      [
        'the push token message',
        { '@type': 'https://didcomm.org/push-notifications-fcm/1.0/set-device-info', '@id': 'm', device_token: WORDS },
      ],
      [
        'a family on the list at another address',
        { '@type': 'https://example.org/trust_ping/1.0/ping', '@id': 'm', comment: WORDS },
      ],
      [
        'a protocol basic message at another address',
        { '@type': 'https://example.org/basicmessage/1.0/message', '@id': 'm', content: PROTOCOL_JSON, extra: WORDS },
      ],
      ['a basic message whose text is not a string', { ...v1({ text: WORDS }), '@id': 'm' }],
      ['a basic message without text', { '@type': BASIC_V1, '@id': 'm', note: WORDS }],
      [
        'a basic message with protocol text and other text beside it',
        { ...v1(PROTOCOL_JSON), '@id': 'm', body: { content: WORDS } },
      ],
    ])('reduces %s', (_label, data) => {
      const typeField = '@type' in data ? '@type' : 'type'
      const idField = '@id' in data ? '@id' : 'id'
      const before = snapshot(data)

      const result = redactMessageBodies(data) as Record<string, unknown>

      expect(result).toEqual({
        [typeField]: (data as Record<string, unknown>)[typeField],
        [idField]: 'm',
        body: NOT_LOGGED,
      })
      expect(JSON.stringify(result)).not.toContain('red door')
      expect(JSON.stringify(result)).not.toContain('call me')
      expect(data).toEqual(before)
    })

    it('returns the same object when run over its own result', () => {
      for (const data of [v1(WORDS), v2(WORDS), chatEvent(), trustTaskV1(), { message: trustTaskV2() }]) {
        const once = redactMessageBodies(data)

        expect(once).not.toBe(data)
        expect(redactMessageBodies(once)).toBe(once)
      }
    })
  })

  describe('the two exceptions: logged whole', () => {
    it.each([
      ['protocol JSON', PROTOCOL_JSON],
      ['a vrc: line', PROTOCOL_LINE],
      ['the relationship DID announcement', ANNOUNCEMENT],
    ])('a v1 basic message that carries %s (same reference)', (_label, content) => {
      const data = v1(content)

      expect(redactMessageBodies(data)).toBe(data)
      expect(data.content).toBe(content)
    })

    it('a v2 basic message that carries protocol JSON, in its own shape and in the v1 shape (same reference)', () => {
      const own = v2(PROTOCOL_JSON)
      const asV1 = { '@type': BASIC_V2, '@id': 'msg-2', content: PROTOCOL_JSON, created_time: 1797000000 }
      const legacy = { ...v1(PROTOCOL_JSON), '@type': 'did:sov:BzCbsNYhMrjHiqZDTUASHg;spec/basicmessage/1.0/message' }

      expect(redactMessageBodies(own)).toBe(own)
      expect(redactMessageBodies(asV1)).toBe(asV1)
      expect(redactMessageBodies(legacy)).toBe(legacy)
    })

    it.each(WHOLE_MESSAGES)('a message of the %s family (same reference)', (family, message) => {
      const before = snapshot(message)
      const type = (message['@type'] ?? message.type) as string

      expect(protocolFamily(type)).toBe(family)
      expect(redactMessageBodies(message)).toBe(message)
      expect(redactMessageBodies({ message, connectionId: 'conn-1' })).toEqual({ message, connectionId: 'conn-1' })
      expect(message).toEqual(before)
    })

    it('a didexchange response and a trust ping as an older agent types them (same reference)', () => {
      const request = {
        ...didExchangeResponse(),
        '@type': 'did:sov:BzCbsNYhMrjHiqZDTUASHg;spec/didexchange/1.1/response',
      }
      const ping = { ...trustPing(), '@type': 'did:sov:BzCbsNYhMrjHiqZDTUASHg;spec/trust_ping/1.0/ping' }

      expect(redactMessageBodies(request)).toBe(request)
      expect(redactMessageBodies(ping)).toBe(ping)
    })

    it('the list of families is exactly this one, and every family on it has a message above', () => {
      expect([...WHOLE_MESSAGE_FAMILIES]).toEqual([
        'connections',
        'didexchange',
        'trust_ping',
        'coordinate-mediation',
        'routing',
        'messagepickup',
        'message-pickup',
        'discover-features',
        'notification',
      ])
      expect(WHOLE_MESSAGES.map(([family]) => family)).toEqual([...WHOLE_MESSAGE_FAMILIES])
    })

    it('reads a family as the path segment before the version', () => {
      expect(protocolFamily('https://didcomm.org/didexchange/1.1/request')).toBe('didexchange')
      expect(protocolFamily('did:sov:BzCbsNYhMrjHiqZDTUASHg;spec/connections/1.0/request')).toBe('connections')
      expect(protocolFamily('https://trusttasks.org/spec/keyring/chat/1.0')).toBeUndefined()
      expect(protocolFamily('session-request')).toBeUndefined()
    })

    it("no message type of this app's own is logged whole: its family is not on the list, and it is reduced", () => {
      // The scan read the source: the two Trust Task carriages, the TSP envelope and the push token message.
      expect(OWN_MESSAGE_TYPES.map(([name]) => name).sort()).toEqual([
        'TRUST_TASK_ENVELOPE_TYPE',
        'TRUST_TASK_V2_ENVELOPE_TYPE',
        'TSP_ENVELOPE_MESSAGE_TYPE',
        'https://didcomm.org/push-notifications-fcm/1.0/set-device-info',
      ])
      for (const [, uri] of OWN_MESSAGE_TYPES) {
        const family = protocolFamily(uri)
        expect(family).toEqual(expect.any(String))
        expect(WHOLE_MESSAGE_FAMILIES).not.toContain(family)
        expect(redactMessageBodies({ '@type': uri, '@id': 'm', note: NOTE })).toEqual({
          '@type': uri,
          '@id': 'm',
          body: NOT_LOGGED,
        })
        expect(redactMessageBodies({ type: uri, id: 'm', body: { note: NOTE } })).toEqual({
          type: uri,
          id: 'm',
          body: NOT_LOGGED,
        })
      }
      // The families a Trust Task or TSP message has, named here so that adding one to the list fails by name too.
      for (const family of [
        'trust-task',
        'didcomm',
        'tsp-envelope',
        'basicmessage',
        'issue-credential',
        'present-proof',
      ]) {
        expect(WHOLE_MESSAGE_FAMILIES).not.toContain(family)
      }
    })
  })

  describe('inside a message logged whole: a label or a comment is hidden', () => {
    it('hides the label of a didexchange request; its DID, its DID document and its thread stay', () => {
      const data = didExchangeRequest()
      const before = snapshot(data)

      const result = redactMessageBodies(data) as ReturnType<typeof didExchangeRequest>

      expect(result).toEqual({ ...before, label: NOT_LOGGED })
      expect(result).not.toBe(data)
      expect(result.did).toBe('did:peer:1zQmRequester')
      expect(result['did_doc~attach']).toBe(data['did_doc~attach'])
      expect(result['~thread']).toBe(data['~thread'])
      expect(JSON.stringify(result)).not.toContain('Rosalind')
      expect(data).toEqual(before)
    })

    it('hides the label of a connections request; its DID and its keys stay', () => {
      const data = connectionRequest()
      const before = snapshot(data)

      const result = redactMessageBodies(data) as ReturnType<typeof connectionRequest>

      expect(result).toEqual({ ...before, label: NOT_LOGGED })
      expect(result.connection).toBe(data.connection)
      expect(JSON.stringify(result)).not.toContain('Rosalind')
      expect(data).toEqual(before)
    })

    it('hides the comment of a trust ping, and passes on a ping without one as the same object', () => {
      const withComment = { ...trustPing(), comment: WORDS }
      const without = trustPing()
      const response = { '@type': 'https://didcomm.org/trust_ping/1.0/ping_response', '@id': 'm', comment: WORDS }

      expect(redactMessageBodies(withComment)).toEqual({ ...trustPing(), comment: NOT_LOGGED })
      expect(redactMessageBodies(response)).toEqual({ ...response, comment: NOT_LOGGED })
      expect(redactMessageBodies(without)).toBe(without)
      expect(withComment.comment).toBe(WORDS)
    })

    it('hides the comment of a discover-features query; what it asks for stays', () => {
      const withComment = featuresQuery(WORDS)
      const without = featuresQuery()

      expect(redactMessageBodies(withComment)).toEqual({ ...featuresQuery(), comment: NOT_LOGGED })
      expect(redactMessageBodies(without)).toBe(without)
      expect(withComment.comment).toBe(WORDS)
    })

    it('hides a label or a comment in the body of a v2 shape, and does not change the body', () => {
      const request = {
        type: 'https://didcomm.org/didexchange/1.1/request',
        id: 'm',
        body: { label: LABEL, did: 'did:peer:1zQ' },
      }
      const ping = {
        type: 'https://didcomm.org/trust_ping/1.0/ping',
        id: 'm',
        body: { comment: WORDS, response_requested: true },
      }
      const body = request.body

      expect(redactMessageBodies(request)).toEqual({ ...request, body: { label: NOT_LOGGED, did: 'did:peer:1zQ' } })
      expect(redactMessageBodies(ping)).toEqual({ ...ping, body: { comment: NOT_LOGGED, response_requested: true } })
      expect(request.body).toBe(body)
      expect(body.label).toBe(LABEL)
    })

    it('hides a label that is not a string, and leaves one that is null or absent', () => {
      const odd = { ...didExchangeRequest(), label: { said: WORDS } }
      const none = { ...didExchangeRequest(), label: null }

      expect(redactMessageBodies(odd)).toEqual({ ...didExchangeRequest(), label: NOT_LOGGED })
      expect(redactMessageBodies(none)).toBe(none)
    })

    it('keeps a problem report whole (same reference), whatever fields it has', () => {
      const report = problemReport()
      const withMore = { ...problemReport(), comment: 'retry later', label: 'a report' }

      expect(redactMessageBodies(report)).toBe(report)
      expect(redactMessageBodies(withMore)).toBe(withMore)
    })

    it("hides only its own family's fields: a label or a comment in another family is not looked for", () => {
      const forward = {
        '@type': 'https://didcomm.org/routing/1.0/forward',
        '@id': 'm',
        to: 'z6MkTo',
        label: 'x',
        comment: 'y',
      }
      const ping = { ...trustPing(), label: 'kept: a ping has no label to hide' }
      const request = { ...didExchangeResponse(), comment: 'kept: a handshake has no comment to hide' }

      expect(redactMessageBodies(forward)).toBe(forward)
      expect(redactMessageBodies(ping)).toBe(ping)
      expect(redactMessageBodies(request)).toBe(request)
    })

    it("does the same under data.message, in a JSON string, and for an older agent's type", () => {
      const underMessage = redactMessageBodies({ message: didExchangeRequest(), connectionId: 'conn-1' })
      const asString = redactMessageBodies({ message: JSON.stringify(connectionRequest()) }) as { message: string }
      const legacy = { ...didExchangeRequest(), '@type': 'did:sov:BzCbsNYhMrjHiqZDTUASHg;spec/didexchange/1.1/request' }

      expect(underMessage).toEqual({ message: { ...didExchangeRequest(), label: NOT_LOGGED }, connectionId: 'conn-1' })
      expect(JSON.parse(asString.message)).toEqual({ ...connectionRequest(), label: NOT_LOGGED })
      expect(redactMessageBodies(legacy)).toEqual({ ...legacy, label: NOT_LOGGED })
    })

    it('gives a plain copy without the label for a class instance, and the instance itself when it has none', () => {
      const withLabel = new MessageInstance(didExchangeRequest())
      const without = new MessageInstance(didExchangeResponse())

      const result = redactMessageBodies(withLabel)

      expect(result).toEqual({ ...didExchangeRequest(), label: NOT_LOGGED })
      expect(result).not.toBeInstanceOf(MessageInstance)
      expect(redactMessageBodies({ message: withLabel })).toEqual({
        message: { ...didExchangeRequest(), label: NOT_LOGGED },
      })
      expect(withLabel.toJSON()).toEqual(didExchangeRequest())
      expect(redactMessageBodies(without)).toBe(without)
    })

    it('returns the same object when run over its own result', () => {
      for (const data of [
        didExchangeRequest(),
        connectionRequest(),
        featuresQuery(WORDS),
        { message: didExchangeRequest() },
        { message: JSON.stringify(didExchangeRequest()) },
        { type: 'https://didcomm.org/trust_ping/1.0/ping', id: 'm', body: { comment: WORDS } },
      ]) {
        const once = redactMessageBodies(data)

        expect(once).not.toBe(data)
        expect(redactMessageBodies(once)).toBe(once)
      }
    })

    it('reduces a handshake message at another address whole, label and all', () => {
      const data = { ...didExchangeRequest(), '@type': 'https://example.org/didexchange/1.1/request' }

      expect(redactMessageBodies(data)).toEqual({
        '@type': 'https://example.org/didexchange/1.1/request',
        '@id': 'msg-10',
        '~thread': { thid: 'msg-10', pthid: 'invitation-1' },
        body: NOT_LOGGED,
      })
    })

    it('the fields hidden by family are exactly these, and each family is one that is logged whole', () => {
      expect(HIDDEN_FIELDS_BY_FAMILY).toEqual({
        connections: ['label'],
        didexchange: ['label'],
        trust_ping: ['comment'],
        'discover-features': ['comment'],
      })
      for (const family of Object.keys(HIDDEN_FIELDS_BY_FAMILY)) expect(WHOLE_MESSAGE_FAMILIES).toContain(family)
      expect(HIDDEN_FIELDS_BY_FAMILY).not.toHaveProperty('notification')
    })
  })

  describe('a message class instance', () => {
    it('is read through its toJSON and reduced; the instance is not changed', () => {
      const instance = new MessageInstance(trustTaskV1())

      const result = redactMessageBodies(instance)

      expect(result).toEqual({
        '@type': TRUST_TASK_TYPE,
        '@id': 'msg-20',
        '~thread': { thid: 'thread-9' },
        body: NOT_LOGGED,
      })
      expect(result).not.toBeInstanceOf(MessageInstance)
      expect(instance.toJSON()).toEqual(trustTaskV1())
    })

    it('is reduced under data.message too, and the rest of the data stays', () => {
      const instance = new MessageInstance(v1(WORDS))

      const result = redactMessageBodies({ message: instance, connectionId: 'conn-1' })

      expect(result).toEqual({ message: REDUCED_V1, connectionId: 'conn-1' })
      expect(JSON.stringify(result)).not.toContain('red door')
    })

    it('is passed on as the same instance when its message is logged whole', () => {
      const ping = new MessageInstance(trustPing())
      const protocol = new MessageInstance(v1(PROTOCOL_JSON))
      const data = { message: ping, connectionId: 'conn-1' }

      expect(redactMessageBodies(ping)).toBe(ping)
      expect(redactMessageBodies(protocol)).toBe(protocol)
      expect(redactMessageBodies(data)).toBe(data)
    })

    it('is reduced from its own fields when it has no toJSON', () => {
      class Envelope {
        public '@type' = BASIC_V1
        public '@id' = 'msg-1'
        public content = WORDS
      }
      const instance = new Envelope()

      expect(redactMessageBodies(instance)).toEqual(REDUCED_V1)
      expect(instance.content).toBe(WORDS)
    })

    it.each([
      ['a Date', new Date(0)],
      ['an object whose toJSON gives a string', { toJSON: () => JSON.stringify(v1(WORDS)) }],
      ['an object whose toJSON gives no message', { toJSON: () => ({ type: 'Buffer', data: [1, 2, 3] }) }],
      [
        'an object whose toJSON throws',
        {
          '@type': BASIC_V1,
          toJSON: () => {
            throw new Error('no reading')
          },
        },
      ],
    ])('leaves %s as it is, as the data and under data.message', (_label, value) => {
      const data = { message: value }

      expect(redactMessageBodies(value)).toBe(value)
      expect(redactMessageBodies(data)).toBe(data)
    })
  })

  describe('other data', () => {
    it('leaves data that is no message untouched (same reference)', () => {
      const data = { connectionId: 'conn-1', content: WORDS, type: 'text', body: { content: WORDS } }

      expect(redactMessageBodies(data)).toBe(data)
    })

    it('reads a v2 type only when it is a URL', () => {
      const data = { type: 'basicmessage/2.0/message', body: { content: WORDS } }

      expect(redactMessageBodies(data)).toBe(data)
    })

    it('looks only at the data, data.message, data.errors and data.error: nothing anywhere else is touched', () => {
      const data = {
        payload: { message: v1(WORDS), errors: failedValidation() },
        messages: [v1(WORDS)],
        failures: failedValidation(),
      }

      expect(redactMessageBodies(data)).toBe(data)
    })
  })

  describe('data.message as an object', () => {
    it('reduces the message and keeps the other fields of the data', () => {
      const error = new Error('no connection')
      const data = { message: v1(WORDS), error, connectionId: 'conn-1' }
      const before = snapshot(data.message)

      const result = redactMessageBodies(data) as typeof data

      expect(result).not.toBe(data)
      expect(result.message).toEqual(REDUCED_V1)
      expect(result.error).toBe(error)
      expect(result.connectionId).toBe('conn-1')
      expect(data.message).toEqual(before)
    })

    it('reduces a Trust Task message, a chat event and a made-up type', () => {
      expect(redactMessageBodies({ message: trustTaskV2() })).toEqual({
        message: { type: TRUST_TASK_V2_TYPE, id: 'msg-21', thid: 'thread-9', body: NOT_LOGGED },
      })
      expect(redactMessageBodies({ message: chatEvent() })).toEqual({ message: REDUCED_CHAT })
      expect(redactMessageBodies({ message: { '@type': MADE_UP, said: WORDS } })).toEqual({
        message: { '@type': MADE_UP, body: NOT_LOGGED },
      })
    })

    it('keeps a protocol basic message, a didexchange response and a trust ping (same reference)', () => {
      for (const message of [v1(PROTOCOL_JSON), didExchangeResponse(), trustPing()]) {
        const data = { message, connectionId: 'conn-1' }

        expect(redactMessageBodies(data)).toBe(data)
      }
    })
  })

  describe('data.message as a string', () => {
    it('reduces a JSON string of a v1 and of a v2 basic message, and does not change the data', () => {
      const data = { errors: [], message: JSON.stringify(v1(WORDS)) }
      const before = snapshot(data)

      const result = redactMessageBodies(data) as typeof data

      expect(JSON.parse(result.message)).toEqual(REDUCED_V1)
      expect(result.errors).toBe(data.errors)
      expect(data).toEqual(before)
      const second = redactMessageBodies({ message: JSON.stringify(v2(WORDS)) }) as { message: string }
      expect(JSON.parse(second.message)).toEqual(REDUCED_V2)
    })

    it('reduces a JSON string of a Trust Task message, of a chat event and of a made-up type', () => {
      const strings = [trustTaskV1(), trustTaskV2(), chatEvent(), { '@type': MADE_UP, said: WORDS }].map(
        (message) => (redactMessageBodies({ message: JSON.stringify(message) }) as { message: string }).message
      )

      expect(JSON.parse(strings[0]).body).toBe(NOT_LOGGED)
      expect(JSON.parse(strings[1])).toEqual({
        type: TRUST_TASK_V2_TYPE,
        id: 'msg-21',
        thid: 'thread-9',
        body: NOT_LOGGED,
      })
      expect(JSON.parse(strings[2])).toEqual(REDUCED_CHAT)
      expect(JSON.parse(strings[3])).toEqual({ '@type': MADE_UP, body: NOT_LOGGED })
      expect(strings.join()).not.toContain('red door')
      expect(strings.join()).not.toContain('call me')
    })

    it('keeps a JSON string of a message that is logged whole (same reference)', () => {
      for (const message of [v1(PROTOCOL_JSON), didExchangeResponse(), trustPing()]) {
        const data = { message: JSON.stringify(message) }

        expect(redactMessageBodies(data)).toBe(data)
      }
    })

    it('returns the same object when run over its own result', () => {
      const once = redactMessageBodies({ message: JSON.stringify(trustTaskV1()) })

      expect(redactMessageBodies(once)).toBe(once)
    })

    it.each([
      ['a v1 basic message cut short', JSON.stringify(v1(WORDS)).slice(0, 110)],
      ['a v2 basic message cut short', JSON.stringify(v2(WORDS)).slice(0, -3)],
      ['a chat event cut short', JSON.stringify(chatEvent()).slice(0, -3)],
      ['a Trust Task message cut short', JSON.stringify({ ...trustTaskV2(), body: { note: WORDS } }).slice(0, -3)],
      ['a message after other words', `could not read ${JSON.stringify(v1(WORDS))}`],
      ['a message in object notation', `{ '@type': '${BASIC_V1}', content: '${WORDS}' }`],
      ['a message as JSON inside a string', JSON.stringify(JSON.stringify(v1(WORDS)))],
      ['a message with escaped slashes, cut short', JSON.stringify(v1(WORDS)).replace(/\//g, '\\/').slice(0, -1)],
      ['a message inside another JSON object', JSON.stringify({ wrapped: v1(WORDS) })],
      [
        'an older agent type, cut short',
        `{"@type":"did:sov:BzCbsNYhMrjHiqZDTUASHg;spec/basicmessage/1.0/message","content":"${WORDS}`,
      ],
      ['a made-up type, cut short', `{"@type":"${MADE_UP}","said":"${WORDS}`],
    ])('replaces the whole string when it holds %s', (_label, text) => {
      expect(text).toContain('Meet me')

      expect(redactMessageBodies({ message: text, connectionId: 'conn-1' })).toEqual({
        message: NOT_LOGGED,
        connectionId: 'conn-1',
      })
    })

    it('replaces the whole string for a message logged whole that is cut short: it cannot be read', () => {
      const text = JSON.stringify(trustPing()).slice(0, -2)

      expect(redactMessageBodies({ message: text })).toEqual({ message: NOT_LOGGED })
    })

    it.each([
      ['plain words', 'The connection was closed'],
      ['a sentence that names a type', `No handler for message of type ${BASIC_V1}`],
      ['a protocol payload', PROTOCOL_JSON],
      [
        'JSON whose type is not a URL',
        JSON.stringify({ type: 'VerifiableCredential', '@context': ['https://www.w3.org/'] }),
      ],
      ['a JSON number', '42'],
      ['a JSON array', JSON.stringify([{ a: 1 }])],
      ['an empty string', ''],
    ])('leaves %s as it is (same reference)', (_label, text) => {
      const data = { message: text }

      expect(redactMessageBodies(data)).toBe(data)
    })
  })

  describe('data.errors and data.error', () => {
    it.each(['errors', 'error'] as const)(
      'replaces a validation failure in data.%s by a summary without target or value, at every depth',
      (field) => {
        const failure = failedValidation()
        const data = { [field]: failure, message: JSON.stringify(v1(WORDS)), connectionId: 'conn-1' }

        const result = redactMessageBodies(data) as Record<string, unknown>

        expect(result[field]).toEqual({
          name: 'ClassValidationError',
          message: 'DidCommBasicMessage: Failed to validate class.',
          validationErrors: [REDUCED_ENTRY],
        })
        expect(result[field]).not.toBeInstanceOf(Error)
        expect(result.connectionId).toBe('conn-1')
        expect(JSON.stringify(result)).not.toContain('red door')
        expect(JSON.stringify(result)).not.toContain('target')
        expect(JSON.stringify(result)).not.toContain('"value"')
      }
    )

    it('does not change the Error or its entries', () => {
      const entry = validationEntry()
      const failure = new FailedValidation([entry])
      const entries = failure.validationErrors

      redactMessageBodies({ errors: failure })

      expect(failure).toBeInstanceOf(FailedValidation)
      expect(failure.validationErrors).toBe(entries)
      expect(entries).toEqual([validationEntry()])
      expect(entry.target).toEqual(v1(WORDS))
      expect(entry.children[0].value).toEqual({ text: WORDS })
    })

    it('reduces a plain object that has a validationErrors array, and keeps only its name and message', () => {
      const data = { errors: { name: 'Failure', code: 7, cause: v1(WORDS), validationErrors: [validationEntry()] } }

      expect(redactMessageBodies(data)).toEqual({ errors: { name: 'Failure', validationErrors: [REDUCED_ENTRY] } })
    })

    it('reduces an array of validation errors placed directly in data.errors', () => {
      const data = { errors: [validationEntry(), validationEntry({ said: WORDS })] }
      const before = snapshot(data)

      const result = redactMessageBodies(data)

      expect(result).toEqual({ errors: [REDUCED_ENTRY, REDUCED_ENTRY] })
      expect(JSON.stringify(result)).not.toContain('red door')
      expect(data).toEqual(before)
    })

    it('keeps the other entries of an array that has validation errors among them', () => {
      const other = new Error('no connection')
      const data = { errors: [other, validationEntry(), 'a note'] }

      const result = redactMessageBodies(data) as { errors: unknown[] }

      expect(result.errors).toEqual([other, REDUCED_ENTRY, 'a note'])
      expect(result.errors[0]).toBe(other)
    })

    it('leaves out an entry of validationErrors that is not an object: it cannot be told what it holds', () => {
      const data = { errors: new FailedValidation([WORDS, validationEntry(), [v1(WORDS)], null]) }

      const result = redactMessageBodies(data) as { errors: { validationErrors: unknown[] } }

      expect(result.errors.validationErrors).toEqual([REDUCED_ENTRY])
    })

    it('drops a property or constraints of an unexpected kind, and children that are not a list', () => {
      const entry = { target: v1(WORDS), property: { said: WORDS }, constraints: WORDS, children: WORDS }

      expect(redactMessageBodies({ errors: new FailedValidation([entry]) })).toEqual({
        errors: {
          name: 'ClassValidationError',
          message: 'DidCommBasicMessage: Failed to validate class.',
          validationErrors: [{}],
        },
      })
    })

    it('hides the message string and reduces the errors of the same line', () => {
      const data = { errors: failedValidation(), message: JSON.stringify(v1(WORDS)) }

      const result = redactMessageBodies(data) as { errors: unknown; message: string }

      expect(JSON.parse(result.message)).toEqual(REDUCED_V1)
      expect(JSON.stringify(result)).not.toContain('red door')
    })

    it.each([
      ['an Error without validation errors', new Error('no ready connection')],
      ['an Error whose validationErrors is not a list', Object.assign(new Error('x'), { validationErrors: WORDS })],
      ['an empty list', []],
      ['a list of Errors', [new Error('one'), new Error('two')]],
      ['a list of other objects', [{ property: 'content' }, { target: v1(WORDS) }, { code: 1 }]],
      ['a string', 'Failed to validate class.'],
      ['an object without validationErrors', { code: 7, target: v1(WORDS) }],
      ['null', null],
    ])('leaves %s as it is (same reference)', (_label, value) => {
      const asErrors = { errors: value }
      const asError = { error: value }

      expect(redactMessageBodies(asErrors)).toBe(asErrors)
      expect(redactMessageBodies(asError)).toBe(asError)
    })

    it('returns the same object when run over its own result', () => {
      const once = redactMessageBodies({ errors: failedValidation(), error: [validationEntry()] })

      expect(redactMessageBodies(once)).toBe(once)
    })

    it('does not throw on errors nested without end, and stops following children', () => {
      const entry: Record<string, unknown> = { target: v1(WORDS), property: 'content', constraints: { a: 'b' } }
      entry.children = [entry]
      let result: unknown

      expect(() => {
        result = redactMessageBodies({ errors: new FailedValidation([entry]) })
      }).not.toThrow()

      expect(JSON.stringify(result)).not.toContain('red door')
      expect(JSON.stringify(result).split('"property"').length).toBeGreaterThan(5)
    })

    it('does not throw when validationErrors cannot be read, and returns the input', () => {
      const failure = Object.defineProperty(new Error('x'), 'validationErrors', {
        get: () => {
          throw new Error('no reading')
        },
      })
      const data = { errors: failure }

      expect(redactMessageBodies(data)).toBe(data)
    })
  })

  describe('any input: no throw, no change', () => {
    const error = new Error(WORDS)
    const frozenWords = Object.freeze({ ...v1(WORDS), '~l10n': Object.freeze({ locale: 'en' }) })
    const frozenChat = Object.freeze({ message: Object.freeze(chatEvent()) })
    const throwing = Object.defineProperty({}, '@type', {
      enumerable: true,
      get: () => {
        throw new Error('no reading')
      },
    })
    const throwingMessage = {
      get message(): unknown {
        throw new Error('no reading')
      },
    }
    const noPrototype = Object.assign(Object.create(null), v1(WORDS))

    it.each([
      ['null', null],
      ['undefined', undefined],
      ['a number', 7],
      ['a string', JSON.stringify(v1(WORDS))],
      ['a boolean', true],
      ['an Error', error],
      ['an array', [v1(WORDS)]],
      ['an empty object', {}],
      ['an object whose @type throws when read', throwing],
      ['an object whose message throws when read', throwingMessage],
      ['a function', () => WORDS],
      ['a Date', new Date(0)],
      ['a Map', new Map([['message', v1(WORDS)]])],
    ])('returns %s as it is', (_label, input) => {
      let result: unknown
      expect(() => {
        result = redactMessageBodies(input)
      }).not.toThrow()
      expect(result).toBe(input)
    })

    it('reduces a frozen message without changing it', () => {
      let result: unknown
      expect(() => {
        result = redactMessageBodies(frozenWords)
      }).not.toThrow()

      expect(result).toEqual(REDUCED_V1)
      expect(frozenWords.content).toBe(WORDS)
    })

    it('reduces a frozen message inside frozen data without changing either', () => {
      const result = redactMessageBodies(frozenChat) as { message: Record<string, unknown> }

      expect(result.message).toEqual(REDUCED_CHAT)
      expect(frozenChat.message).toEqual(chatEvent())
    })

    it('reduces an object that has no prototype', () => {
      expect(redactMessageBodies(noPrototype)).toEqual(REDUCED_V1)
      expect(noPrototype.content).toBe(WORDS)
    })

    it('never changes its input: each input equals a copy taken before', () => {
      const inputs = [
        v1(WORDS),
        v2(WORDS),
        chatEvent(),
        trustTaskV1(),
        trustTaskV2(),
        { message: v1(WORDS), connectionId: 'conn-1' },
        { message: v2(WORDS) },
        { message: trustTaskV1() },
        { errors: [], message: JSON.stringify(v1(WORDS)) },
        { message: JSON.stringify(v1(WORDS)).slice(0, 110) },
        { connectionId: 'conn-1', message: JSON.stringify(trustTaskV2()) },
      ]
      for (const input of inputs) {
        const before = snapshot(input)
        const result = redactMessageBodies(input)
        expect(input).toEqual(before)
        expect(result).not.toBe(input)
        expect(JSON.stringify(result)).not.toContain('red door')
        expect(JSON.stringify(result)).not.toContain('call me')
      }
    })
  })
})
