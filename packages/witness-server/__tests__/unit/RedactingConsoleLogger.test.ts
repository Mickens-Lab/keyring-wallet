/**
 * The logger the witness gives its Credo agent (src/RedactingConsoleLogger.ts): its output for a message handed to
 * it as a line's data, at the debug level and at the warn level.
 */
import fs from 'fs'
import path from 'path'
import { format } from 'util'

import { TrustTaskMessage } from '@bifold/trust-tasks'
import { ConsoleLogger, JsonTransformer, LogLevel } from '@credo-ts/core'
import {
  DidCommBasicMessage,
  DidCommDidExchangeCompleteMessage,
  DidCommDidExchangeRequestMessage,
  DidCommFeaturesQueryMessage,
  DidCommProblemReportMessage,
  DidCommTrustPingMessage,
} from '@credo-ts/didcomm'

import { RedactingConsoleLogger, createWitnessAgentLogger } from '../../src/RedactingConsoleLogger'

const BASIC_MESSAGE = 'https://didcomm.org/basicmessage/1.0/message'
const WORDS = 'Meet me by the red door at noon'
const WORDS_OF_THE_TEXT = ['Meet', 'red', 'door', 'noon']
const PROTOCOL_JSON = JSON.stringify({ type: 'session-request', counterpartyDid: 'did:peer:0zBob' })
const plaintext = (content: string) => ({ '@type': BASIC_MESSAGE, '@id': 'msg-1', content })

const RECEIVED = `Received message with type '${BASIC_MESSAGE}', recipient key z6MkRecipient and sender key z6MkSender`
const NOT_HANDLED = `Error handling message with type ${BASIC_MESSAGE}`
const NOT_VALID = `Error validating message ${BASIC_MESSAGE}`

const LEVELS = ['test', 'trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const

/** A person's message that fails validation: its id is not one Credo accepts. */
const invalid = () => ({ ...plaintext(WORDS), '@id': 'not an id !!', sent_time: '2026-12-20T10:00:00.000Z' })
/** What Credo throws for it, and logs as `errors` on the validation line: a real one. */
function realValidationError(): Error & { validationErrors: unknown[] } {
  try {
    JsonTransformer.fromJSON(invalid(), DidCommBasicMessage)
  } catch (error) {
    return error as Error & { validationErrors: unknown[] }
  }
  throw new Error('the message passed validation: this test needs one that fails')
}

describe('the witness agent logger', () => {
  let consoleSpies: jest.SpyInstance[] = []
  /** Everything written to the console while the spies are installed, as one string. */
  const printed = () =>
    consoleSpies
      .flatMap((spy) => spy.mock.calls)
      .map((args) => format(...args))
      .join('\n')
  const expectNoWordOfTheText = (text: string) => {
    for (const word of WORDS_OF_THE_TEXT) expect(text).not.toContain(word)
  }
  /** One message as the data of three lines, in the shapes of three of Credo's own. */
  const logTheThreeLines = (logger: ConsoleLogger, content: string) => {
    logger.info(RECEIVED, plaintext(content))
    logger.error(NOT_HANDLED, { message: plaintext(content), error: new Error('no ready connection') })
    logger.error(NOT_VALID, { errors: [], message: JSON.stringify(plaintext(content)) })
  }

  beforeEach(() => {
    consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      jest.spyOn(console, method).mockImplementation(() => undefined)
    )
  })

  afterEach(() => {
    consoleSpies.forEach((spy) => spy.mockRestore())
  })

  it('follows WITNESS_VERBOSE for its level, and is the redacting logger at both', () => {
    const verbose = createWitnessAgentLogger(true)
    const quiet = createWitnessAgentLogger(false)

    expect(verbose).toBeInstanceOf(RedactingConsoleLogger)
    expect(quiet).toBeInstanceOf(RedactingConsoleLogger)
    expect(verbose.logLevel).toBe(LogLevel.Debug)
    expect(quiet.logLevel).toBe(LogLevel.Warn)
  })

  it("control: the inputs hold the text (Credo's own ConsoleLogger: three lines at debug level, two at warn)", () => {
    logTheThreeLines(new ConsoleLogger(LogLevel.Debug), WORDS)
    expect(printed().split('red door')).toHaveLength(4)

    consoleSpies.forEach((spy) => spy.mockClear())
    logTheThreeLines(new ConsoleLogger(LogLevel.Warn), WORDS)
    expect(printed().split('red door')).toHaveLength(3)
  })

  it('verbose: prints the three lines without a word of the text', () => {
    logTheThreeLines(createWitnessAgentLogger(true), WORDS)

    const output = printed()
    expect(output).toContain(`INFO: ${RECEIVED}`)
    expect(output).toContain(`ERROR: ${NOT_HANDLED}`)
    expect(output).toContain(`ERROR: ${NOT_VALID}`)
    expect(output.split('[not logged]')).toHaveLength(4)
    expect(output).toContain('no ready connection')
    expectNoWordOfTheText(output)
  })

  it('not verbose: prints the two error lines without a word of the text, and not the info line', () => {
    logTheThreeLines(createWitnessAgentLogger(false), WORDS)

    const output = printed()
    expect(output).not.toContain('Received message with type')
    expect(output).toContain(`ERROR: ${NOT_HANDLED}`)
    expect(output).toContain(`ERROR: ${NOT_VALID}`)
    expect(output.split('[not logged]')).toHaveLength(3)
    expectNoWordOfTheText(output)
  })

  it.each(LEVELS)('%s hides the text', (level) => {
    const logger = new RedactingConsoleLogger(LogLevel.Test)

    logger[level]('a line', plaintext(WORDS))
    logger[level]('a line', { message: plaintext(WORDS) })
    logger[level]('a line', { message: JSON.stringify(plaintext(WORDS)) })

    const output = printed()
    expect(output.split('a line')).toHaveLength(4)
    expect(output.split('[not logged]')).toHaveLength(4)
    expectNoWordOfTheText(output)
  })

  describe('the validation error on the line for a message that failed validation', () => {
    it('control: the real error holds the text in its entries, and not in its message', () => {
      const failure = realValidationError()

      expect(failure.name).toBe('ClassValidationError')
      expect(JSON.stringify(failure)).toContain('red door')
      expectNoWordOfTheText(failure.message)
    })

    it("control: the list of validation errors holds the text (Credo's own ConsoleLogger, given it as errors)", () => {
      new ConsoleLogger(LogLevel.Warn).error(NOT_VALID, { errors: realValidationError().validationErrors })

      expect(printed()).toContain('red door')
    })

    it.each([
      ['verbose', true],
      ['not verbose', false],
    ])('%s: prints the line with a summary of the error and without a word of the text', (_label, verbose) => {
      const failure = realValidationError()

      createWitnessAgentLogger(verbose).error(NOT_VALID, { errors: failure, message: JSON.stringify(invalid()) })

      const output = printed()
      expect(output).toContain(`ERROR: ${NOT_VALID}`)
      expect(output).toContain('"name": "ClassValidationError"')
      expect(output).toContain('"property": "id"')
      expect(output).toContain('id must match')
      expect(output).not.toContain('target')
      expectNoWordOfTheText(output)
      // The error itself is as it was.
      expect(JSON.stringify(failure)).toContain('red door')
    })

    it.each(LEVELS)('%s prints no word of the text for the error under errors, under error, or as a list', (level) => {
      const logger = new RedactingConsoleLogger(LogLevel.Test)
      const failure = realValidationError()

      logger[level]('a line', { errors: failure })
      logger[level]('a line', { error: failure })
      logger[level]('a line', { errors: failure.validationErrors })

      const output = printed()
      expect(output.split('a line')).toHaveLength(4)
      expect(output.split('"property": "id"')).toHaveLength(4)
      expectNoWordOfTheText(output)
    })
  })

  describe('a Trust Task message that carries a note a person typed', () => {
    const NOTE = 'call me before you confirm'
    const expectNoWordOfTheNote = (text: string) => {
      for (const word of ['call', 'before', 'confirm']) expect(text).not.toContain(word)
    }
    /** The real class, as the witness and the wallets send it. */
    const trustTask = () =>
      new TrustTaskMessage({
        id: 'c0ffee00-0000-4000-8000-000000000003',
        document: {
          id: 'urn:uuid:11111111-2222-4333-8444-555555555555',
          type: 'https://trusttasks.org/spec/keyring/ask/0.1',
          payload: { note: NOTE },
        },
      })
    const TYPE = TrustTaskMessage.type.messageTypeUri
    /** The message as a line's data, plain and as a class instance, and under message: five lines. */
    const logTheLines = (logger: ConsoleLogger) => {
      const message = trustTask()
      logger.info(`Received message with type '${TYPE}'`, message.toJSON())
      logger.error(`Error handling message with type ${TYPE}`, { message: message.toJSON() })
      logger.debug('Send outbound message', { message, connectionId: 'conn-1' })
      logger.error('Message is undeliverable to connection conn-1', { message, errors: [] })
      logger.debug('Forward message created', message)
    }

    it("control: the inputs hold the note (Credo's own ConsoleLogger, given the same five lines)", () => {
      logTheLines(new ConsoleLogger(LogLevel.Debug))

      expect(printed().split(NOTE)).toHaveLength(6)
    })

    it.each([
      ['verbose', true, 5],
      ['not verbose', false, 2],
    ])('%s: prints its lines with the type and id, and no word of the note', (_label, verbose, lines) => {
      logTheLines(createWitnessAgentLogger(verbose))

      const output = printed()
      expect(output.split('[not logged]')).toHaveLength(lines + 1)
      expect(output.split('c0ffee00-0000-4000-8000-000000000003')).toHaveLength(lines + 1)
      expect(output).toContain(`"@type": "${TYPE}"`)
      expectNoWordOfTheNote(output)
    })

    it('control: a didexchange complete, a trust ping and a protocol basic message are printed whole', () => {
      const logger = createWitnessAgentLogger(true)
      const complete = new DidCommDidExchangeCompleteMessage({
        threadId: 'c0ffee00-0000-4000-8000-000000000006',
        parentThreadId: 'c0ffee00-0000-4000-8000-000000000005',
      })
      const ping = new DidCommTrustPingMessage({ responseRequested: false })
      const protocol = new DidCommBasicMessage({ content: PROTOCOL_JSON })

      logger.info('Received message', complete.toJSON())
      logger.debug('Send outbound message', { message: complete })
      logger.info('Received message', ping.toJSON())
      logger.debug('Send outbound message', { message: ping })
      logger.debug('Send outbound message', { message: protocol })

      const output = printed()
      expect(output.split('c0ffee00-0000-4000-8000-000000000005')).toHaveLength(3)
      expect(output.split('"response_requested": false')).toHaveLength(3)
      expect(output).toContain('session-request')
      expect(output).not.toContain('[not logged]')
    })

    it('a label or a comment inside a message that is printed whole is hidden; the rest of it is printed', () => {
      const LABEL = 'Rosalind at the door'
      const logger = createWitnessAgentLogger(true)
      const request = new DidCommDidExchangeRequestMessage({
        label: LABEL,
        did: 'did:peer:1zQmRequester',
        parentThreadId: 'c0ffee00-0000-4000-8000-000000000005',
      })
      const ping = new DidCommTrustPingMessage({ comment: WORDS, responseRequested: true })
      const query = new DidCommFeaturesQueryMessage({ query: 'https://didcomm.org/*', comment: WORDS })
      const report = new DidCommProblemReportMessage({
        description: { en: 'The message type is not supported', code: 'message-parse-failure' },
      })
      // The inputs hold the label and the comment.
      expect(JSON.stringify([request, ping, query])).toContain(LABEL)
      expect(JSON.stringify([request, ping, query]).split(WORDS)).toHaveLength(3)

      logger.info('Received message', request.toJSON())
      logger.debug('Send outbound message', { message: request })
      logger.info('Received message', ping.toJSON())
      logger.debug('Send outbound message', { message: ping })
      logger.info('Received message', query.toJSON())
      logger.info('Received message', report.toJSON())

      const output = printed()
      expect(output.split('did:peer:1zQmRequester')).toHaveLength(3)
      expect(output.split('"label": "[not logged]"')).toHaveLength(3)
      expect(output.split('"comment": "[not logged]"')).toHaveLength(4)
      expect(output.split('"response_requested": true')).toHaveLength(3)
      expect(output).toContain('"query": "https://didcomm.org/*"')
      expect(output).toContain('The message type is not supported')
      expect(output).not.toContain('Rosalind')
      expectNoWordOfTheText(output)
    })

    it('control: a message of a made-up type is reduced', () => {
      createWitnessAgentLogger(true).info('Received message', {
        '@type': 'https://example.org/made-up/3.1/thing',
        '@id': 'm-1',
        said: WORDS,
      })

      const output = printed()
      expect(output).toContain('"@type": "https://example.org/made-up/3.1/thing"')
      expect(output).toContain('[not logged]')
      expectNoWordOfTheText(output)
    })
  })

  it('control: a protocol message is printed whole, and so is unrelated data', () => {
    const logger = createWitnessAgentLogger(true)

    logTheThreeLines(logger, PROTOCOL_JSON)
    logger.debug('Sending outbound message to service:', { service: { id: 'service-1' } })
    logger.warn('A line without data')

    const output = printed()
    expect(output.split('session-request')).toHaveLength(4)
    expect(output).toContain('service-1')
    expect(output).toContain('WARN: A line without data')
    expect(output).not.toContain('[not logged]')
  })

  it('is the only logger the witness builds: no Credo ConsoleLogger is constructed in its source', () => {
    const SRC = path.resolve(__dirname, '../../src')
    const files = fs
      .readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    const constructs = /new ConsoleLogger\(/
    const hits = files.filter((file) => constructs.test(fs.readFileSync(path.join(SRC, file), 'utf8')))

    expect(files.length).toBeGreaterThan(20)
    expect(files).toContain('WitnessService.ts')
    expect(constructs.test('logger: new ConsoleLogger(config.verbose ? LogLevel.Debug : LogLevel.Warn),')).toBe(true)
    expect(hits).toEqual([])
    expect(fs.readFileSync(path.join(SRC, 'WitnessService.ts'), 'utf8')).toContain(
      'logger: createWitnessAgentLogger(config.verbose),'
    )
  })
})
