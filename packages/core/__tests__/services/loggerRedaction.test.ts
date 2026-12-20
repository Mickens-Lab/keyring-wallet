/**
 * The logger path: a message handed to a logger as a line's data, and what the logger passes on to its transport.
 * The inputs have the shapes of three of the library's own lines (DidCommMessageReceiver and DidCommDispatcher in
 * @credo-ts/didcomm): a message as the line's data, a message under `message`, and a message as a JSON string under
 * `message`. The third shape has a validation error under `errors` beside it; the one used here is a real one, made
 * by the library's own validation of its own basic message class.
 *
 * A message of any other type is reduced the same way. The one used here is the app's own Trust Task message, built
 * with its real classes and carrying a note a person typed, on the receiver's lines (a plain object) and on the
 * sender's (the class instance itself, which a serializer reads through its toJSON).
 */
import { JsonTransformer } from '@credo-ts/core'
import {
  DidCommBasicMessage,
  DidCommConnectionRequestMessage,
  DidCommDidExchangeCompleteMessage,
  DidCommDidExchangeRequestMessage,
  DidCommFeaturesQueryMessage,
  DidCommMessage,
  DidCommProblemReportMessage,
  DidCommTrustPingMessage,
  DidDoc,
  Ed25119Sig2018,
} from '@credo-ts/didcomm'

import { TrustTaskEnvelopeV2Message } from '../../src/modules/trust-tasks/messages/TrustTaskEnvelopeV2Message'
import { TrustTaskMessage } from '../../src/modules/trust-tasks/messages/TrustTaskMessage'
import { AbstractBifoldLogger } from '../../src/services/AbstractBifoldLogger'
import { BifoldLogger } from '../../src/services/logger'
import { NOT_LOGGED } from '../../src/services/logRedaction'
import { MockLogger as TestingMockLogger } from '../../src/testing/MockLogger'
import { BifoldError } from '../../src/types/error'

const LEVELS = ['test', 'trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const
type Level = (typeof LEVELS)[number]
type Line = { level: Level; message: string; data?: unknown; error?: Error }

const BASIC_V1 = 'https://didcomm.org/basicmessage/1.0/message'
const WORDS = 'Meet me by the red door at noon'
/** No word of the text may be in a line: these are its words that appear nowhere else in a line. */
const WORDS_OF_THE_TEXT = ['Meet', 'red', 'door', 'noon']
const PROTOCOL_JSON = JSON.stringify({ type: 'session-request', counterpartyDid: 'did:peer:0zBob' })

const plaintext = (content: string) => ({
  '@type': BASIC_V1,
  '@id': 'c0ffee00-0000-4000-8000-000000000001',
  content,
  sent_time: '2026-12-20T10:00:00.000Z',
})
const chatEvent = () => ({
  '@type': 'https://keyring.example/chat/1.0/event',
  '@id': 'c0ffee00-0000-4000-8000-000000000002',
  event: { kind: 'text', text: WORDS },
})

/** What a message is reduced to: its type and id (it has no thread), and nothing of what it said. */
const REDUCED = { '@type': BASIC_V1, '@id': 'c0ffee00-0000-4000-8000-000000000001', body: NOT_LOGGED }

/** A Trust Task document that carries what a person typed into "Confirm it's you". */
const NOTE = 'call me before you confirm'
const WORDS_OF_THE_NOTE = ['call', 'before', 'confirm']
const taskDocument = () => ({
  id: 'urn:uuid:11111111-2222-4333-8444-555555555555',
  type: 'https://trusttasks.org/spec/keyring/ask/0.1',
  threadId: 'thread-0000-0009',
  payload: { ask: 'its-you', note: NOTE },
})
/** The app's own message for it, in both carriages: the real classes. */
const trustTaskMessage = () =>
  new TrustTaskMessage({ id: 'c0ffee00-0000-4000-8000-000000000003', document: taskDocument() })
const trustTaskV2Message = () =>
  new TrustTaskEnvelopeV2Message({ id: 'c0ffee00-0000-4000-8000-000000000004', document: taskDocument() })

const RECEIVED = `Received message with type '${BASIC_V1}', recipient key z6MkRecipient and sender key z6MkSender`
const NOT_HANDLED = `Error handling message with type ${BASIC_V1}`
const NOT_VALID = `Error validating message ${BASIC_V1}`

/**
 * A validation error as input: what `JsonTransformer.fromJSON` throws for a basic message that fails validation,
 * the error DidCommMessageReceiver.transformMessage hands a logger under `errors`.
 */
function realValidationError(invalid: Record<string, unknown>): Error & { validationErrors: unknown[] } {
  try {
    JsonTransformer.fromJSON(invalid, DidCommBasicMessage)
  } catch (error) {
    return error as Error & { validationErrors: unknown[] }
  }
  throw new Error('the message passed validation: this test needs one that fails')
}
/** A person's message that fails validation: its id is not one the library accepts. */
const invalidId = () => ({ ...plaintext(WORDS), '@id': 'not an id !!' })
/** And one whose text is not a string, so the failed value is the text itself. */
const invalidContent = () => ({ ...plaintext(WORDS), content: [WORDS] })

/** A capturing `_log`: every line a logger hands its transport. */
type Transport = Record<Level, (line: Omit<Line, 'level'>) => void>
function capture(): { lines: Line[]; log: Transport } {
  const lines: Line[] = []
  const write =
    (level: Level) =>
    (line: Omit<Line, 'level'>): void => {
      lines.push({ level, ...line })
    }
  const log: Transport = {
    test: write('test'),
    trace: write('trace'),
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    fatal: write('fatal'),
  }
  return { lines, log }
}

class CapturingLogger extends AbstractBifoldLogger {
  public readonly lines: Line[]

  public constructor() {
    super()
    const { lines, log } = capture()
    this.lines = lines
    this._log = log
  }

  public report(bifoldError: BifoldError): void {
    this.error('report', { error: bifoldError })
  }
}

const expectNoWordOfTheText = (value: unknown) => {
  const text = JSON.stringify(value)
  for (const word of WORDS_OF_THE_TEXT) expect(text).not.toContain(word)
}
const expectNoWordOfTheNote = (value: unknown) => {
  const text = JSON.stringify(value)
  for (const word of WORDS_OF_THE_NOTE) expect(text).not.toContain(word)
}

describe("a logger passes on a line's data without a message's text", () => {
  describe('a logger built on AbstractBifoldLogger', () => {
    it('the line for a received message carries the message without its text', () => {
      const logger = new CapturingLogger()

      logger.info(RECEIVED, plaintext(WORDS))

      expect(logger.lines).toEqual([{ level: 'info', message: RECEIVED, data: REDUCED }])
      expectNoWordOfTheText(logger.lines)
    })

    it('the line for a message that could not be handled carries it without its text, and the rest of the data', () => {
      const logger = new CapturingLogger()
      const failure = new Error('no ready connection')

      logger.error(NOT_HANDLED, {
        message: plaintext(WORDS),
        error: failure,
        senderKey: 'z6MkSender',
        recipientKey: 'z6MkRecipient',
        connectionId: undefined,
      })

      expect(logger.lines).toHaveLength(1)
      expect(logger.lines[0]).toEqual({
        level: 'error',
        message: NOT_HANDLED,
        data: {
          message: REDUCED,
          error: failure,
          senderKey: 'z6MkSender',
          recipientKey: 'z6MkRecipient',
          connectionId: undefined,
        },
        error: undefined,
      })
      expectNoWordOfTheText(logger.lines)
    })

    it('the line for a message that failed validation carries its JSON without the text', () => {
      const logger = new CapturingLogger()

      logger.error(NOT_VALID, { errors: [], message: JSON.stringify(plaintext(WORDS)) })

      const data = logger.lines[0].data as { errors: unknown[]; message: string }
      expect(data.errors).toEqual([])
      expect(JSON.parse(data.message)).toEqual(REDUCED)
      expectNoWordOfTheText(logger.lines)
    })

    describe('the validation error on the line for a message that failed validation', () => {
      it.each([
        ['an invalid id', invalidId, 'id'],
        ['text that is not a string', invalidContent, 'content'],
      ])(
        'pin, for %s: the real error holds the text in its entries, and not in its message',
        (_label, make, property) => {
          const failure = realValidationError(make())

          expect(failure).toBeInstanceOf(Error)
          expect(failure.name).toBe('ClassValidationError')
          expect(Array.isArray(failure.validationErrors)).toBe(true)
          expect((failure.validationErrors[0] as { property: string }).property).toBe(property)
          // The input, as JSON: its entries have the message they are about as `target`.
          expect(JSON.stringify(failure)).toContain('red door')
          expect(JSON.stringify((failure.validationErrors[0] as { target: unknown }).target)).toContain('red door')
          // Its message names the class, the property and the rule, and nothing of the text.
          expect(failure.message).toContain(property)
          for (const word of WORDS_OF_THE_TEXT) expect(failure.message).not.toContain(word)
          for (const word of WORDS_OF_THE_TEXT) expect(String(failure)).not.toContain(word)
        }
      )

      it.each([
        ['an invalid id', invalidId, 'id'],
        ['text that is not a string', invalidContent, 'content'],
      ])('for %s: the line carries a summary of the error, and no word of the text', (_label, make, property) => {
        const logger = new CapturingLogger()
        const invalid = make()
        const failure = realValidationError(invalid)
        const entries = failure.validationErrors

        logger.error(NOT_VALID, { errors: failure, message: JSON.stringify(invalid) })

        const data = logger.lines[0].data as { errors: Record<string, unknown>; message: string }
        expect(data.errors).toEqual({
          name: 'ClassValidationError',
          message: failure.message,
          validationErrors: [{ property, constraints: expect.any(Object), children: [] }],
        })
        expect(data.errors).not.toBeInstanceOf(Error)
        expect(JSON.stringify(data)).not.toContain('target')
        expectNoWordOfTheText(logger.lines)
        // The error itself is as it was.
        expect(failure.validationErrors).toBe(entries)
        expect(JSON.stringify(failure)).toContain('red door')
      })

      it.each(LEVELS)('%s reduces the error under errors and under error', (level) => {
        const logger = new CapturingLogger()
        const failure = realValidationError(invalidId())

        logger[level](NOT_VALID, { errors: failure })
        logger[level](NOT_VALID, { error: failure })
        logger[level](NOT_VALID, { errors: failure.validationErrors })

        expect(logger.lines).toHaveLength(3)
        expectNoWordOfTheText(logger.lines.map((line) => line.data))
        expect(JSON.stringify(logger.lines.map((line) => line.data)).split('"property":"id"')).toHaveLength(4)
      })

      it('control: an error that holds no validation errors is passed on as the same object', () => {
        const logger = new CapturingLogger()
        const failure = new Error('no ready connection')

        logger.error(NOT_HANDLED, { message: plaintext(PROTOCOL_JSON), error: failure, errors: [failure] })

        const data = logger.lines[0].data as { error: unknown; errors: unknown[] }
        expect(data.error).toBe(failure)
        expect(data.errors[0]).toBe(failure)
      })
    })

    describe('a Trust Task message that carries a note a person typed', () => {
      const RECEIVED_TASK = `Received message with type '${TrustTaskMessage.type.messageTypeUri}', recipient key z6MkR and sender key z6MkS`
      const SENT = 'Send outbound message'
      const UNDELIVERABLE = 'Message is undeliverable to connection conn-1 (A wallet)'

      it('control: the real messages hold the note, as class instances and as what they serialize to', () => {
        for (const message of [trustTaskMessage(), trustTaskV2Message()]) {
          expect(message).toBeInstanceOf(DidCommMessage)
          expect(JSON.stringify(message)).toContain(NOTE)
          expect(JSON.stringify({ message, connectionId: 'conn-1' })).toContain(NOTE)
        }
        expect(JSON.stringify(trustTaskV2Message().toV2Plaintext())).toContain(NOTE)
      })

      it('(a) as plain data on the line for a received message: its type, id and thread, and no word of the note', () => {
        const logger = new CapturingLogger()
        const message = trustTaskMessage()

        logger.info(RECEIVED_TASK, message.toJSON())
        logger.info(RECEIVED_TASK, trustTaskV2Message().toV2Plaintext() as unknown as Record<string, unknown>)

        expect(logger.lines[0].data).toEqual({
          '@type': 'https://trusttasks.org/binding/didcomm-v1/0.2/trust-task/1.0/task',
          '@id': 'c0ffee00-0000-4000-8000-000000000003',
          '~thread': { thid: 'thread-0000-0009' },
          body: NOT_LOGGED,
        })
        expect(logger.lines[1].data).toEqual({
          type: 'https://trusttasks.org/binding/didcomm/0.1/envelope',
          id: 'c0ffee00-0000-4000-8000-000000000004',
          thid: 'thread-0000-0009',
          body: NOT_LOGGED,
        })
        expectNoWordOfTheNote(logger.lines)
      })

      it('(b) as a plain object under message, and as a JSON string under message: no word of the note', () => {
        const logger = new CapturingLogger()
        const plain = trustTaskMessage().toJSON()

        logger.error(NOT_HANDLED, { message: plain, error: new Error('no ready connection'), connectionId: 'conn-1' })
        logger.error(NOT_VALID, { errors: [], message: JSON.stringify(plain) })

        expect((logger.lines[0].data as { message: Record<string, unknown> }).message.body).toBe(NOT_LOGGED)
        expect((logger.lines[0].data as { connectionId: string }).connectionId).toBe('conn-1')
        expect(JSON.parse((logger.lines[1].data as { message: string }).message).body).toBe(NOT_LOGGED)
        expectNoWordOfTheNote(logger.lines)
      })

      it.each([
        ['the v1 carriage', trustTaskMessage],
        ['the v2 carriage', trustTaskV2Message],
      ])('(c) as a class instance, %s: in the data and under message, no word of the note', (_label, make) => {
        const logger = new CapturingLogger()
        const message = make()
        const before = JSON.stringify(message)

        logger.debug('Forward message created', message as unknown as Record<string, unknown>)
        logger.debug(SENT, { message, connectionId: 'conn-1' })
        logger.error(UNDELIVERABLE, { message, errors: [], connection: { id: 'conn-1' } })

        expect(logger.lines).toHaveLength(3)
        for (const line of logger.lines) {
          const logged = (line.data as { message?: unknown }).message ?? line.data
          expect(logged).not.toBeInstanceOf(DidCommMessage)
          expect((logged as { body: unknown }).body).toBe(NOT_LOGGED)
          expect((logged as { '@type': unknown })['@type']).toBe(message.type)
          expect((logged as { '@id': unknown })['@id']).toBe(message.id)
        }
        expect((logger.lines[1].data as { connectionId: string }).connectionId).toBe('conn-1')
        expectNoWordOfTheNote(logger.lines)
        // The instance is as it was: what is sent is not what is logged.
        expect(JSON.stringify(message)).toBe(before)
      })

      it.each(LEVELS)('%s logs no word of the note, plain or as an instance, as the data or under message', (level) => {
        const logger = new CapturingLogger()
        const message = trustTaskMessage()

        logger[level](RECEIVED_TASK, message.toJSON())
        logger[level](NOT_HANDLED, { message: message.toJSON() })
        logger[level](SENT, message as unknown as Record<string, unknown>)
        logger[level](SENT, { message })

        expect(logger.lines).toHaveLength(4)
        expectNoWordOfTheNote(logger.lines)
        expect(JSON.stringify(logger.lines).split(NOT_LOGGED)).toHaveLength(5)
      })

      it('control: a didexchange complete and a trust ping pass through whole, plain and as instances', () => {
        const logger = new CapturingLogger()
        const complete = new DidCommDidExchangeCompleteMessage({
          threadId: 'c0ffee00-0000-4000-8000-000000000006',
          parentThreadId: 'c0ffee00-0000-4000-8000-000000000005',
        })
        const ping = new DidCommTrustPingMessage({ responseRequested: false })

        for (const message of [complete, ping]) {
          const plain = message.toJSON()
          const sent = { message, connectionId: 'conn-1' }
          const notHandled = { message: plain }
          logger.lines.length = 0

          logger.info(RECEIVED, plain)
          logger.error(NOT_HANDLED, notHandled)
          logger.debug(SENT, sent)
          logger.debug('Forward message created', message as unknown as Record<string, unknown>)

          expect(logger.lines[0].data).toBe(plain)
          expect(logger.lines[1].data).toBe(notHandled)
          expect(logger.lines[2].data).toBe(sent)
          expect(logger.lines[3].data).toBe(message)
          expect(JSON.stringify(logger.lines)).not.toContain(NOT_LOGGED)
        }
        expect(JSON.stringify(complete)).toContain('c0ffee00-0000-4000-8000-000000000005')
      })

      it('control: a protocol basic message passes through whole as an instance, and one with words does not', () => {
        const logger = new CapturingLogger()
        const protocol = new DidCommBasicMessage({ content: PROTOCOL_JSON })
        const words = new DidCommBasicMessage({ content: WORDS })

        logger.debug(SENT, { message: protocol, connectionId: 'conn-1' })
        logger.debug(SENT, { message: words, connectionId: 'conn-1' })

        expect((logger.lines[0].data as { message: unknown }).message).toBe(protocol)
        expect((logger.lines[1].data as { message: unknown }).message).toEqual({
          '@type': BASIC_V1,
          '@id': words.id,
          body: NOT_LOGGED,
        })
        expectNoWordOfTheText(logger.lines)
      })

      it('control: a message of a made-up type is reduced', () => {
        const logger = new CapturingLogger()

        logger.info(RECEIVED, { '@type': 'https://example.org/made-up/3.1/thing', '@id': 'm-1', said: WORDS })

        expect(logger.lines[0].data).toEqual({
          '@type': 'https://example.org/made-up/3.1/thing',
          '@id': 'm-1',
          body: NOT_LOGGED,
        })
      })
    })

    describe('a message that is logged whole, and the label or comment inside it', () => {
      const LABEL = 'Rosalind at the door'
      const WORDS_OF_THE_LABEL = ['Rosalind', 'at the door']
      const SENT = 'Send outbound message'
      const expectNoWordOfTheLabel = (value: unknown) => {
        const text = JSON.stringify(value)
        for (const word of WORDS_OF_THE_LABEL) expect(text).not.toContain(word)
      }
      /** The library's own handshake messages, with the label a person gave their wallet. */
      const didExchangeRequest = () =>
        new DidCommDidExchangeRequestMessage({
          id: 'c0ffee00-0000-4000-8000-000000000007',
          label: LABEL,
          did: 'did:peer:1zQmRequester',
          parentThreadId: 'c0ffee00-0000-4000-8000-000000000005',
        })
      const connectionRequest = () =>
        new DidCommConnectionRequestMessage({
          id: 'c0ffee00-0000-4000-8000-000000000008',
          label: LABEL,
          did: 'did:sov:Requester00000000000000',
          didDoc: new DidDoc({
            id: 'did:sov:Requester00000000000000',
            publicKey: [
              new Ed25119Sig2018({
                id: 'did:sov:Requester00000000000000#1',
                controller: 'did:sov:Requester00000000000000',
                publicKeyBase58: '6MkRequesterKeyBase58',
              }),
            ],
            authentication: [],
            service: [],
          }),
        })

      it('control: the real requests hold the label, as class instances and as what they serialize to', () => {
        for (const message of [didExchangeRequest(), connectionRequest()]) {
          expect(JSON.stringify(message)).toContain(LABEL)
          expect(message.toJSON().label).toBe(LABEL)
        }
      })

      it('a didexchange request: the label is hidden, plain and as an instance; its DID and thread are there', () => {
        const logger = new CapturingLogger()
        const message = didExchangeRequest()
        const plain = message.toJSON()

        logger.info(RECEIVED, plain)
        logger.error(NOT_HANDLED, { message: plain })
        logger.debug(SENT, { message, connectionId: 'conn-1' })
        logger.debug('Forward message created', message as unknown as Record<string, unknown>)
        logger.error(NOT_VALID, { errors: [], message: JSON.stringify(plain) })

        const logged = [
          logger.lines[0].data,
          (logger.lines[1].data as { message: unknown }).message,
          (logger.lines[2].data as { message: unknown }).message,
          logger.lines[3].data,
          JSON.parse((logger.lines[4].data as { message: string }).message),
        ]
        for (const one of logged) {
          expect(one).toEqual({ ...plain, label: NOT_LOGGED })
          expect(one).not.toBeInstanceOf(DidCommMessage)
        }
        expect(plain.did).toBe('did:peer:1zQmRequester')
        expect((plain['~thread'] as { pthid: string }).pthid).toBe('c0ffee00-0000-4000-8000-000000000005')
        expectNoWordOfTheLabel(logger.lines)
        // The message itself is as it was: what is sent is not what is logged.
        expect(message.label).toBe(LABEL)
        expect(plain.label).toBe(LABEL)
      })

      it('a connections request: the label is hidden, plain and as an instance; its DID and its keys are there', () => {
        const logger = new CapturingLogger()
        const message = connectionRequest()
        const plain = message.toJSON()

        logger.info(RECEIVED, plain)
        logger.debug(SENT, { message, connectionId: 'conn-1' })

        const received = logger.lines[0].data as Record<string, unknown>
        const sent = (logger.lines[1].data as { message: Record<string, unknown> }).message
        for (const one of [received, sent]) {
          expect(one).toEqual({ ...plain, label: NOT_LOGGED })
          expect(JSON.stringify(one.connection)).toContain('did:sov:Requester00000000000000')
          expect(JSON.stringify(one.connection)).toContain('6MkRequesterKeyBase58')
        }
        expect(received.connection).toBe(plain.connection)
        expectNoWordOfTheLabel(logger.lines)
        expect(message.label).toBe(LABEL)
      })

      it('a trust ping: a comment is hidden, and a ping without one passes as the same object', () => {
        const logger = new CapturingLogger()
        const withComment = new DidCommTrustPingMessage({ comment: WORDS, responseRequested: true })
        const without = new DidCommTrustPingMessage({ responseRequested: true })
        const plainWithout = without.toJSON()

        logger.info(RECEIVED, withComment.toJSON())
        logger.debug(SENT, { message: withComment })
        logger.info(RECEIVED, plainWithout)
        logger.debug(SENT, without as unknown as Record<string, unknown>)

        expect(logger.lines[0].data).toEqual({ ...withComment.toJSON(), comment: NOT_LOGGED })
        expect((logger.lines[1].data as { message: unknown }).message).toEqual({
          ...withComment.toJSON(),
          comment: NOT_LOGGED,
        })
        expect((logger.lines[0].data as { response_requested: boolean }).response_requested).toBe(true)
        expect(logger.lines[2].data).toBe(plainWithout)
        expect(logger.lines[3].data).toBe(without)
        expectNoWordOfTheText(logger.lines)
        expect(withComment.comment).toBe(WORDS)
      })

      it('a discover-features query: its comment is hidden, and what it asks for is there', () => {
        const logger = new CapturingLogger()
        const query = new DidCommFeaturesQueryMessage({ query: 'https://didcomm.org/*', comment: WORDS })

        logger.info(RECEIVED, query.toJSON())
        logger.debug(SENT, { message: query })

        expect(logger.lines[0].data).toEqual({ ...query.toJSON(), comment: NOT_LOGGED })
        expect((logger.lines[0].data as { query: string }).query).toBe('https://didcomm.org/*')
        expect((logger.lines[1].data as { message: unknown }).message).toEqual({
          ...query.toJSON(),
          comment: NOT_LOGGED,
        })
        expectNoWordOfTheText(logger.lines)
      })

      it('a problem report is kept whole, plain and as an instance', () => {
        const logger = new CapturingLogger()
        const report = new DidCommProblemReportMessage({
          description: {
            en: 'Error handling message m-1. The message type is not supported',
            code: 'message-parse-failure',
          },
        })
        const plain = report.toJSON()
        const sent = { message: report, connectionId: 'conn-1' }

        logger.info(RECEIVED, plain)
        logger.debug(SENT, sent)

        expect(logger.lines[0].data).toBe(plain)
        expect(logger.lines[1].data).toBe(sent)
        expect(JSON.stringify(logger.lines)).toContain('The message type is not supported')
      })

      it.each(LEVELS)('%s hides the label, plain and as an instance, as the data and under message', (level) => {
        const logger = new CapturingLogger()
        const message = didExchangeRequest()

        logger[level](RECEIVED, message.toJSON())
        logger[level](NOT_HANDLED, { message: message.toJSON() })
        logger[level](SENT, message as unknown as Record<string, unknown>)
        logger[level](SENT, { message })

        expect(logger.lines).toHaveLength(4)
        expectNoWordOfTheLabel(logger.lines)
        expect(JSON.stringify(logger.lines).split(NOT_LOGGED)).toHaveLength(5)
        expect(JSON.stringify(logger.lines).split('did:peer:1zQmRequester')).toHaveLength(5)
      })
    })

    it('a chat event is reduced to its type and id on each of the three lines', () => {
      const logger = new CapturingLogger()

      logger.info(RECEIVED, chatEvent())
      logger.error(NOT_HANDLED, { message: chatEvent() })
      logger.error(NOT_VALID, { errors: [], message: JSON.stringify(chatEvent()) })

      const reduced = { '@type': chatEvent()['@type'], '@id': chatEvent()['@id'], body: NOT_LOGGED }
      expect(logger.lines[0].data).toEqual(reduced)
      expect((logger.lines[1].data as { message: unknown }).message).toEqual(reduced)
      expect(JSON.parse((logger.lines[2].data as { message: string }).message)).toEqual(reduced)
      expectNoWordOfTheText(logger.lines)
    })

    it.each(LEVELS)('%s hides the text, as the data itself and under message', (level) => {
      const logger = new CapturingLogger()

      logger[level](RECEIVED, plaintext(WORDS))
      logger[level](NOT_HANDLED, { message: plaintext(WORDS) })
      logger[level](NOT_VALID, { message: JSON.stringify(plaintext(WORDS)) })

      expect(logger.lines.map((line) => line.level)).toEqual([level, level, level])
      expectNoWordOfTheText(logger.lines)
      expect(JSON.stringify(logger.lines).split(NOT_LOGGED)).toHaveLength(4)
    })

    it('error and fatal hide the text when an Error comes with the data, and pass the Error on', () => {
      const logger = new CapturingLogger()
      const failure = new Error('no ready connection')

      logger.error(NOT_HANDLED, { message: plaintext(WORDS) }, failure)
      logger.fatal(NOT_HANDLED, { message: plaintext(WORDS) }, failure)
      logger.error(NOT_HANDLED, failure)

      expect(logger.lines.map((line) => line.error)).toEqual([failure, failure, failure])
      expect(logger.lines[2].data).toBeUndefined()
      expectNoWordOfTheText(logger.lines.map((line) => line.data))
    })

    it('control: unrelated data passes through as the same object', () => {
      const logger = new CapturingLogger()
      const data = { connectionId: 'conn-1', attempts: 3, nested: { content: WORDS }, message: 'The socket closed' }

      logger.info('Mediator reconnect', data)
      logger.error('Mediator reconnect failed', data)

      expect(logger.lines[0].data).toBe(data)
      expect(logger.lines[1].data).toBe(data)
      expect(logger.lines[0].message).toBe('Mediator reconnect')
    })

    it("control: a protocol basic message's content is still there, on all three lines", () => {
      const logger = new CapturingLogger()
      const message = plaintext(PROTOCOL_JSON)
      const asString = JSON.stringify(message)

      logger.info(RECEIVED, message)
      logger.error(NOT_HANDLED, { message })
      logger.error(NOT_VALID, { errors: [], message: asString })

      expect(logger.lines[0].data).toBe(message)
      expect((logger.lines[1].data as { message: unknown }).message).toBe(message)
      expect((logger.lines[2].data as { message: unknown }).message).toBe(asString)
      expect(JSON.stringify(logger.lines)).toContain('session-request')
      expect(JSON.stringify(logger.lines)).not.toContain(NOT_LOGGED)
    })

    it('control: the message string of a line is never changed, whatever it says', () => {
      const logger = new CapturingLogger()

      logger.warn(`a line that names ${BASIC_V1} and says: ${WORDS}`)

      expect(logger.lines).toEqual([
        { level: 'warn', message: `a line that names ${BASIC_V1} and says: ${WORDS}`, data: undefined },
      ])
    })
  })

  describe('the console logger (BifoldLogger)', () => {
    it('does not override a level method, so every line goes through the base', () => {
      for (const level of LEVELS) {
        expect(Object.prototype.hasOwnProperty.call(BifoldLogger.prototype, level)).toBe(false)
        expect(BifoldLogger.prototype[level]).toBe(AbstractBifoldLogger.prototype[level])
      }
    })

    it('hands its transport the three lines without the text', () => {
      const logger = new BifoldLogger()
      const { lines, log } = capture()
      ;(logger as unknown as { _log: unknown })._log = log

      logger.info(RECEIVED, plaintext(WORDS))
      logger.error(NOT_HANDLED, { message: plaintext(WORDS) })
      logger.error(NOT_VALID, {
        errors: realValidationError(invalidId()),
        message: JSON.stringify(invalidId()),
      })
      logger.info(RECEIVED, plaintext(PROTOCOL_JSON))

      expect(lines).toHaveLength(4)
      expectNoWordOfTheText(lines)
      expect((lines[2].data as { errors: { validationErrors: unknown[] } }).errors.validationErrors).toHaveLength(1)
      expect(lines[0].data).toEqual(REDUCED)
      expect(lines[3].data).toEqual(plaintext(PROTOCOL_JSON))
    })

    it('through its real transport to the console: the three lines come out, with no word of the text', () => {
      // react-native-logs' own formatter keeps a line's nested values only under the keys `message` and `data`
      // (its JSON.stringify is given the line's top-level keys as the allowed keys), so of the three inputs it is
      // the string under `message` whose content this test can read in the output.
      jest.useFakeTimers()
      const printed: string[] = []
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
        jest.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          printed.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '))
        })
      )
      try {
        const logger = new BifoldLogger()

        logger.info(RECEIVED, plaintext(WORDS))
        logger.error(NOT_HANDLED, { message: plaintext(WORDS) })
        logger.error(NOT_VALID, { errors: [], message: JSON.stringify(plaintext(WORDS)) })
        logger.error(NOT_VALID, { errors: [], message: JSON.stringify(plaintext(PROTOCOL_JSON)) })
        logger.info('Mediator reconnect', { message: 'The socket closed' })
        jest.runAllTimers()
      } finally {
        spies.forEach((spy) => spy.mockRestore())
        jest.useRealTimers()
      }

      const output = printed.join('\n')
      expect(printed).toHaveLength(5)
      // The lines came out: their message strings, the protocol payload and the unrelated data are there.
      expect(output).toContain('Received message with type')
      expect(output).toContain('Error handling message with type')
      expect(output).toContain('Error validating message')
      expect(output).toContain('session-request')
      expect(output).toContain('The socket closed')
      expect(output).toContain(NOT_LOGGED)
      for (const word of WORDS_OF_THE_TEXT) expect(output).not.toContain(word)
    })
  })

  describe('the mock loggers', () => {
    it('replace every level method with a jest.fn and write nothing: there is no transport to keep words from', () => {
      const logger = new TestingMockLogger()

      for (const level of LEVELS) expect(jest.isMockFunction(logger[level])).toBe(true)
      expect((logger as unknown as { _log: unknown })._log).toBeUndefined()
    })
  })
})
