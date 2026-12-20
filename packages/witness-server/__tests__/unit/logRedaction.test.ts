/**
 * The witness's copy of the rule that keeps a message's text out of a log line's data (src/logRedaction.ts), and
 * that the copy and its original (packages/core/src/services/logRedaction.ts, with isProtocolMessage from
 * packages/core/src/utils/protocolMessage.ts) are the same code and give the same answers.
 */
import fs from 'fs'
import path from 'path'

import { TRUST_TASK_ENVELOPE_TYPE, TRUST_TASK_V2_ENVELOPE_TYPE, TSP_ENVELOPE_MESSAGE_TYPE } from '@bifold/trust-tasks'

import {
  HIDDEN_FIELDS_BY_FAMILY as originalHiddenFields,
  WHOLE_MESSAGE_FAMILIES as originalFamilies,
  redactMessageBodies as original,
} from '../../../core/src/services/logRedaction'
import { isProtocolMessage as originalIsProtocolMessage } from '../../../core/src/utils/protocolMessage'
import {
  HIDDEN_FIELDS_BY_FAMILY,
  NOT_LOGGED,
  WHOLE_MESSAGE_FAMILIES,
  isProtocolMessage,
  protocolFamily,
  redactMessageBodies,
} from '../../src/logRedaction'

const BASIC_V1 = 'https://didcomm.org/basicmessage/1.0/message'
const BASIC_V2 = 'https://didcomm.org/basicmessage/2.0/message'
const CHAT_EVENT = 'https://keyring.example/chat/1.0/event'
const WORDS = 'Meet me by the red door at noon'
const NOTE = 'call me before you confirm'
const PROTOCOL_JSON = JSON.stringify({ type: 'session-request', counterpartyDid: 'did:peer:0zBob' })

const v1 = (content: unknown) => ({ '@type': BASIC_V1, '@id': 'msg-1', content, sent_time: '2026-12-20T10:00:00Z' })
const v2 = (content: unknown) => ({ type: BASIC_V2, id: 'msg-2', thid: 'thread-2', body: { content } })
const chatEvent = () => ({ '@type': CHAT_EVENT, '@id': 'msg-3', '~thread': { thid: 't-3' }, event: { text: WORDS } })
const trustTask = () => ({
  '@type': TRUST_TASK_ENVELOPE_TYPE,
  '@id': 'msg-4',
  '~attach': [{ '@id': 'trust-task', data: { json: { id: 'urn:uuid:1', payload: { note: NOTE } } } }],
})
const trustPing = () => ({
  '@type': 'https://didcomm.org/trust_ping/1.0/ping',
  '@id': 'msg-5',
  response_requested: false,
})
const REDUCED_V1 = { '@type': BASIC_V1, '@id': 'msg-1', body: NOT_LOGGED }
const REDUCED_V2 = { type: BASIC_V2, id: 'msg-2', thid: 'thread-2', body: NOT_LOGGED }

describe('the witness copy of redactMessageBodies', () => {
  it("reduces a v1 and a v2 basic message that hold a person's text, and changes neither input", () => {
    const first = v1(WORDS)
    const second = v2(WORDS)

    expect(redactMessageBodies(first)).toEqual(REDUCED_V1)
    expect(redactMessageBodies(second)).toEqual(REDUCED_V2)
    expect(first.content).toBe(WORDS)
    expect(second.body.content).toBe(WORDS)
  })

  it('keeps the protocol messages the witness works with, and a trust ping (same reference)', () => {
    const message = v1(PROTOCOL_JSON)
    const data = { message }
    const ping = trustPing()

    expect(redactMessageBodies(message)).toBe(message)
    expect(redactMessageBodies(data)).toBe(data)
    expect(redactMessageBodies(ping)).toBe(ping)
  })

  it('reduces a chat message, a Trust Task message and a made-up type to type, id and thread', () => {
    expect(redactMessageBodies(chatEvent())).toEqual({
      '@type': CHAT_EVENT,
      '@id': 'msg-3',
      '~thread': { thid: 't-3' },
      body: NOT_LOGGED,
    })
    expect(redactMessageBodies(trustTask())).toEqual({
      '@type': TRUST_TASK_ENVELOPE_TYPE,
      '@id': 'msg-4',
      body: NOT_LOGGED,
    })
    expect(redactMessageBodies({ '@type': 'https://example.org/made-up/3.1/thing', said: WORDS })).toEqual({
      '@type': 'https://example.org/made-up/3.1/thing',
      body: NOT_LOGGED,
    })
  })

  it('reads a message class instance through its toJSON', () => {
    const instance = { secret: NOTE, toJSON: () => trustTask() }
    const kept = { toJSON: () => trustPing() }

    expect(redactMessageBodies(instance)).toEqual({
      '@type': TRUST_TASK_ENVELOPE_TYPE,
      '@id': 'msg-4',
      body: NOT_LOGGED,
    })
    expect(redactMessageBodies({ message: instance })).toEqual({
      message: { '@type': TRUST_TASK_ENVELOPE_TYPE, '@id': 'msg-4', body: NOT_LOGGED },
    })
    expect(redactMessageBodies(kept)).toBe(kept)
  })

  it('handles data.message as an object, as a JSON string, and as a string that does not parse', () => {
    expect(redactMessageBodies({ message: v1(WORDS), connectionId: 'c' })).toEqual({
      message: REDUCED_V1,
      connectionId: 'c',
    })
    const asString = redactMessageBodies({ errors: [], message: JSON.stringify(v1(WORDS)) }) as { message: string }
    expect(JSON.parse(asString.message)).toEqual(REDUCED_V1)
    expect(redactMessageBodies({ message: JSON.stringify(v1(WORDS)).slice(0, 100) })).toEqual({ message: NOT_LOGGED })
  })

  it('hides the label or the comment inside a message that is logged whole, and keeps the rest', () => {
    const request = {
      '@type': 'https://didcomm.org/didexchange/1.1/request',
      '@id': 'm',
      label: WORDS,
      did: 'did:peer:1z',
    }
    const connection = { '@type': 'https://didcomm.org/connections/1.0/request', '@id': 'm', label: WORDS }
    const ping = { ...trustPing(), comment: WORDS }
    const query = { '@type': 'https://didcomm.org/discover-features/1.0/query', '@id': 'm', query: '*', comment: WORDS }
    const report = {
      '@type': 'https://didcomm.org/notification/1.0/problem-report',
      '@id': 'm',
      description: { en: 'x' },
    }

    expect(redactMessageBodies(request)).toEqual({ ...request, label: NOT_LOGGED })
    expect(redactMessageBodies(connection)).toEqual({ ...connection, label: NOT_LOGGED })
    expect(redactMessageBodies(ping)).toEqual({ ...ping, comment: NOT_LOGGED })
    expect(redactMessageBodies({ message: query })).toEqual({ message: { ...query, comment: NOT_LOGGED } })
    expect(redactMessageBodies(report)).toBe(report)
    expect(request.label).toBe(WORDS)
  })

  it("has the original's list of families and of hidden fields, and none of this repository's own message types", () => {
    expect([...WHOLE_MESSAGE_FAMILIES]).toEqual([...originalFamilies])
    expect(HIDDEN_FIELDS_BY_FAMILY).toEqual(originalHiddenFields)
    expect(HIDDEN_FIELDS_BY_FAMILY).toEqual({
      connections: ['label'],
      didexchange: ['label'],
      trust_ping: ['comment'],
      'discover-features': ['comment'],
    })
    for (const type of [TRUST_TASK_ENVELOPE_TYPE, TRUST_TASK_V2_ENVELOPE_TYPE, TSP_ENVELOPE_MESSAGE_TYPE]) {
      expect(WHOLE_MESSAGE_FAMILIES).not.toContain(protocolFamily(type))
      expect(redactMessageBodies({ '@type': type, '@id': 'm', note: NOTE })).toEqual({
        '@type': type,
        '@id': 'm',
        body: NOT_LOGGED,
      })
    }
  })

  it('replaces a validation failure in data.errors and data.error by a summary without target or value', () => {
    const entry = () => ({
      target: v1(WORDS),
      value: WORDS,
      property: 'content',
      children: [{ target: v1(WORDS), value: WORDS, property: 'nested', constraints: { a: 'b' }, children: [] }],
      constraints: { isString: 'content must be a string' },
    })
    const reduced = {
      property: 'content',
      constraints: { isString: 'content must be a string' },
      children: [{ property: 'nested', constraints: { a: 'b' }, children: [] }],
    }
    const failure = Object.assign(new Error('Failed to validate class.'), { validationErrors: [entry()] })
    const plain = new Error('no ready connection')

    expect(redactMessageBodies({ errors: failure, error: plain })).toEqual({
      errors: { name: 'Error', message: 'Failed to validate class.', validationErrors: [reduced] },
      error: plain,
    })
    expect(redactMessageBodies({ error: failure })).toEqual({
      error: { name: 'Error', message: 'Failed to validate class.', validationErrors: [reduced] },
    })
    expect(redactMessageBodies({ errors: [entry(), plain] })).toEqual({ errors: [reduced, plain] })
    expect(failure.validationErrors).toEqual([entry()])
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 7],
    ['an Error', new Error(WORDS)],
    ['an array', [v1(WORDS)]],
    ['a trust ping', trustPing()],
    ['unrelated data', { connectionId: 'c', content: WORDS }],
  ])('returns %s as it is', (_label, input) => {
    expect(redactMessageBodies(input)).toBe(input)
  })
})

describe('the copy and its original', () => {
  const CORE = path.resolve(__dirname, '../../../core/src')
  const read = (file: string) => fs.readFileSync(file, 'utf8')
  /** A file from the first line that starts with `marker` to its end. */
  const from = (text: string, marker: string) => {
    const at = text.indexOf(`\n${marker}`)
    if (at < 0) throw new Error(`marker not found: ${marker}`)
    return text.slice(at + 1)
  }
  /** One exported function's source, from its `export function` line to its closing brace at the line start. */
  const functionSource = (text: string, name: string) => {
    const start = text.indexOf(`export function ${name}(`)
    const end = text.indexOf('\n}\n', start)
    if (start < 0 || end < 0) throw new Error(`function not found: ${name}`)
    return text.slice(start, end + 3)
  }

  it('are the same code: everything below the header, and isProtocolMessage', () => {
    const copy = read(path.resolve(__dirname, '../../src/logRedaction.ts'))
    const originalText = read(path.join(CORE, 'services/logRedaction.ts'))
    const marker = '/** What stands in a log line'

    expect(from(copy, marker)).toBe(from(originalText, marker))
    expect(from(copy, marker).length).toBeGreaterThan(3000)
    expect(functionSource(copy, 'isProtocolMessage')).toBe(
      functionSource(read(path.join(CORE, 'utils/protocolMessage.ts')), 'isProtocolMessage')
    )
  })

  it('give the same answers', () => {
    const texts = [
      WORDS,
      PROTOCOL_JSON,
      'vrc:ping:1',
      'x vrc:relationshipDid:did:peer:0zA',
      '{"a":1}',
      '[1]',
      '',
      'null',
    ]
    for (const text of texts) expect(isProtocolMessage(text)).toBe(originalIsProtocolMessage(text))

    const inputs: unknown[] = [null, undefined, 7, 'text', [v1(WORDS)], {}, new Error(WORDS), chatEvent()]
    for (const text of texts) {
      inputs.push(v1(text), v2(text), { message: v1(text) }, { message: v2(text) })
      inputs.push({ message: JSON.stringify(v1(text)) }, { message: JSON.stringify(v2(text)).slice(0, -2) })
    }
    inputs.push({ message: chatEvent() }, { message: JSON.stringify(chatEvent()) }, { message: WORDS })
    inputs.push(trustPing(), { message: trustPing() }, { message: JSON.stringify(trustPing()) })
    inputs.push(trustTask(), { message: trustTask() }, { message: JSON.stringify(trustTask()) })
    inputs.push(
      { toJSON: () => trustTask() },
      { message: { toJSON: () => trustTask() } },
      { toJSON: () => trustPing() }
    )
    inputs.push({ '@type': 'https://example.org/trust_ping/1.0/ping', '@id': 'm', comment: WORDS })
    // Messages that are logged whole, with and without the fields hidden inside them.
    const request = {
      '@type': 'https://didcomm.org/didexchange/1.1/request',
      '@id': 'm',
      label: WORDS,
      did: 'did:peer:1z',
    }
    const connection = { '@type': 'https://didcomm.org/connections/1.0/request', '@id': 'm', label: WORDS }
    const query = { '@type': 'https://didcomm.org/discover-features/1.0/query', '@id': 'm', query: '*', comment: WORDS }
    const report = { '@type': 'https://didcomm.org/notification/1.0/problem-report', '@id': 'm', comment: WORDS }
    for (const message of [request, connection, query, report, { ...trustPing(), comment: WORDS }]) {
      inputs.push(message, { message }, { message: JSON.stringify(message) }, { toJSON: () => ({ ...message }) })
    }
    inputs.push({ ...request, label: null }, { ...request, label: { said: WORDS } }, { ...trustPing(), label: WORDS })
    inputs.push({ type: 'https://didcomm.org/didexchange/1.1/request', id: 'm', body: { label: WORDS } })
    inputs.push({ type: 'https://didcomm.org/trust_ping/1.0/ping', id: 'm', body: { comment: WORDS } })
    inputs.push({ ...request, '@type': 'did:sov:BzCbsNYhMrjHiqZDTUASHg;spec/didexchange/1.1/request' })
    inputs.push({ type: 'https://trusttasks.org/spec/keyring/chat/1.0', id: 'm', payload: { text: WORDS } })
    const entry = { target: v1(WORDS), value: WORDS, property: 'content', constraints: { a: 'b' }, children: [] }
    const failure = Object.assign(new Error('Failed to validate class.'), { validationErrors: [entry, WORDS] })
    inputs.push(
      { errors: failure },
      { error: failure },
      { errors: [entry] },
      { errors: [] },
      { errors: new Error('x') }
    )
    inputs.push({ errors: failure, message: JSON.stringify(v1(WORDS)) }, { errors: { validationErrors: [entry] } })

    for (const input of inputs) {
      const ours = redactMessageBodies(input)
      const theirs = original(input)
      expect(ours).toEqual(theirs)
      // Both return the input itself, or both return a copy.
      expect(ours === input).toBe(theirs === input)
    }
    expect(inputs.length).toBeGreaterThan(50)
  })
})
