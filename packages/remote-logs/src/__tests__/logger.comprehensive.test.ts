import { DeviceEventEmitter } from 'react-native'
import { logger } from 'react-native-logs'

// Mock all external dependencies at the top level
jest.mock('react-native', () => ({
  DeviceEventEmitter: {
    addListener: jest.fn(() => ({ remove: jest.fn() })),
    emit: jest.fn(),
  },
}))

jest.mock('react-native-logs', () => ({
  logger: {
    createLogger: jest.fn(() => ({
      test: jest.fn(),
      trace: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      fatal: jest.fn(),
    })),
  },
}))

jest.mock('@credo-ts/core', () => ({
  // 0.7 renamed the members to PascalCase; the values are unchanged.
  LogLevel: {
    Test: 0,
    Trace: 1,
    Debug: 2,
    Info: 3,
    Warn: 4,
    Error: 5,
    Fatal: 6,
    Off: 7,
  },
}))

jest.mock(
  '@bifold/core',
  () => ({
    BifoldLogger: class BifoldLogger {},
    // The real function, from the framework's source: RemoteLogger's level methods do not call the base's, so the
    // step that keeps a message's text out of a line's data is RemoteLogger's own to take (see 'a message's text').
    redactMessageBodies: jest.requireActual('../../../core/src/services/logRedaction').redactMessageBodies,
    AbstractBifoldLogger: class AbstractBifoldLogger {
      public logLevel = 2 // LogLevel.Debug
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      protected _log: any
      protected _config = {
        levels: {
          test: 0,
          trace: 0,
          debug: 0,
          info: 1,
          warn: 2,
          error: 3,
          fatal: 4,
        },
        severity: 'debug',
        async: true,
        dateFormat: 'time',
        printDate: false,
      }

      public isEnabled(logLevel: number): boolean {
        return logLevel >= this.logLevel
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars
      public report(_bifoldError: any): void {
        // Mock implementation
      }
    },
    BifoldError: class BifoldError {
      title: string
      description: string
      code: number
      message: string

      constructor(title: string, description: string, message: string, code: number) {
        this.title = title
        this.description = description
        this.code = code
        this.message = message
      }
    },
  }),
  { virtual: true }
)

jest.mock('../transports', () => ({
  lokiTransport: jest.fn(),
  consoleTransport: jest.fn(),
}))

// Import after mocks to ensure they're applied
import { LogLevel } from '@credo-ts/core'

import { RemoteLogger, RemoteLoggerEventTypes } from '../logger'
import { lokiTransport } from '../transports'
import { BifoldError } from '@bifold/core'

describe('RemoteLogger', () => {
  // Mock references for better test readability
  let mockCreateLogger: jest.Mock
  let mockLokiTransport: jest.Mock
  let mockDeviceEventEmitter: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()

    // Setup mocks with proper typing
    mockCreateLogger = logger.createLogger as jest.Mock
    mockLokiTransport = lokiTransport as jest.Mock
    mockDeviceEventEmitter = DeviceEventEmitter.addListener as jest.Mock
  })

  describe('Constructor and Initialization', () => {
    it('should initialize with default values when no options provided', () => {
      const remoteLogger = new RemoteLogger({})

      expect(remoteLogger.remoteLoggingEnabled).toBe(false)
      expect(remoteLogger.autoDisableRemoteLoggingIntervalInMinutes).toBe(0)
      expect(mockCreateLogger).toHaveBeenCalledTimes(1)
    })

    it('should initialize with provided configuration options', () => {
      const options = {
        lokiUrl: 'http://localhost:3100',
        lokiLabels: { app: 'test-app', version: '1.0.0' },
        autoDisableRemoteLoggingIntervalInMinutes: 30,
      }

      const remoteLogger = new RemoteLogger(options)

      expect(remoteLogger.autoDisableRemoteLoggingIntervalInMinutes).toBe(30)
      expect(mockCreateLogger).toHaveBeenCalledTimes(1)

      // Verify logger configuration
      const createLoggerCall = mockCreateLogger.mock.calls[0][0]
      expect(createLoggerCall).toHaveProperty('transport')
      expect(createLoggerCall).toHaveProperty('transportOptions')
    })
  })

  describe('Session ID Management', () => {
    it('should return 0 before remote logging is enabled', () => {
      const remoteLogger = new RemoteLogger({})
      expect(remoteLogger.sessionId).toBe(0)
    })

    it('should generate a 6-digit session ID when remote logging first enabled', () => {
      const remoteLogger = new RemoteLogger({})
      remoteLogger.remoteLoggingEnabled = true
      const sessionId = remoteLogger.sessionId
      expect(sessionId).toBeGreaterThanOrEqual(100000)
      expect(sessionId).toBeLessThanOrEqual(999999)
      expect(Number.isInteger(sessionId)).toBe(true)
    })

    it('should persist the session ID while remote logging remains enabled', () => {
      const remoteLogger = new RemoteLogger({})
      remoteLogger.remoteLoggingEnabled = true
      const sessionId1 = remoteLogger.sessionId
      const sessionId2 = remoteLogger.sessionId
      expect(sessionId1).toBe(sessionId2)
    })

    it('should allow setting a custom session ID and reconfigure logger', () => {
      const remoteLogger = new RemoteLogger({})
      const customSessionId = 123456
      remoteLogger.sessionId = customSessionId
      expect(remoteLogger.sessionId).toBe(customSessionId)
      expect(mockCreateLogger).toHaveBeenCalledTimes(2) // Constructor + setter
    })
  })

  describe('remoteLoggingEnabled', () => {
    it('should start disabled by default', () => {
      const remoteLogger = new RemoteLogger({})

      expect(remoteLogger.remoteLoggingEnabled).toBe(false)
    })

    it('should reconfigure logger when enabled', () => {
      const remoteLogger = new RemoteLogger({
        lokiUrl: 'http://localhost:3100',
      })

      remoteLogger.remoteLoggingEnabled = true

      expect(remoteLogger.remoteLoggingEnabled).toBe(true)
      expect(mockCreateLogger).toHaveBeenCalledTimes(2) // Once in constructor, once when enabling
    })

    it('should clear sessionId when disabled (returning 0)', () => {
      const remoteLogger = new RemoteLogger({})
      remoteLogger.remoteLoggingEnabled = true
      expect(remoteLogger.sessionId).toBeGreaterThanOrEqual(100000)
      remoteLogger.remoteLoggingEnabled = false
      expect(remoteLogger.sessionId).toBe(0)
    })

    it('should set up auto-disable timer when enabled with interval', (done) => {
      const remoteLogger = new RemoteLogger({
        lokiUrl: 'http://localhost:3100',
        autoDisableRemoteLoggingIntervalInMinutes: 0.001, // 0.06 seconds for testing
      })

      remoteLogger.remoteLoggingEnabled = true
      expect(remoteLogger.remoteLoggingEnabled).toBe(true)

      // Wait for auto-disable to trigger
      setTimeout(() => {
        expect(remoteLogger.remoteLoggingEnabled).toBe(false)
        done()
      }, 100)
    })
  })

  describe('event listeners', () => {
    it('should start event listeners', () => {
      const remoteLogger = new RemoteLogger({})

      remoteLogger.startEventListeners()

      expect(mockDeviceEventEmitter).toHaveBeenCalledWith(
        RemoteLoggerEventTypes.ENABLE_REMOTE_LOGGING,
        expect.any(Function)
      )
    })

    it('should stop event listeners', () => {
      const remoteLogger = new RemoteLogger({})

      remoteLogger.startEventListeners()
      remoteLogger.stopEventListeners()

      // Verify that the listener is cleared (implementation sets to undefined)
      expect(remoteLogger['eventListener']).toBeUndefined()
    })

    it('should handle remote logging enable event', () => {
      const remoteLogger = new RemoteLogger({
        lokiUrl: 'http://localhost:3100',
      })
      let eventCallback: (value: boolean) => void

      mockDeviceEventEmitter.mockImplementation((event, callback) => {
        eventCallback = callback
        return { remove: jest.fn() }
      })

      remoteLogger.startEventListeners()
      eventCallback!(true)

      expect(remoteLogger.remoteLoggingEnabled).toBe(true)
    })
  })

  describe('overrideCurrentAutoDisableExpiration', () => {
    it('should do nothing for non-positive values', () => {
      const remoteLogger = new RemoteLogger({})

      // Should not throw or set any timers
      remoteLogger.overrideCurrentAutoDisableExpiration(0)
      remoteLogger.overrideCurrentAutoDisableExpiration(-1)

      expect(remoteLogger.remoteLoggingEnabled).toBe(false)
    })

    it('should set new auto-disable timer', (done) => {
      const remoteLogger = new RemoteLogger({
        lokiUrl: 'http://localhost:3100',
      })
      remoteLogger.remoteLoggingEnabled = true

      remoteLogger.overrideCurrentAutoDisableExpiration(0.001) // 0.06 seconds

      setTimeout(() => {
        expect(remoteLogger.remoteLoggingEnabled).toBe(false)
        done()
      }, 100)
    })
  })

  describe('logging methods', () => {
    let remoteLogger: RemoteLogger
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let mockLogInstance: any

    beforeEach(() => {
      mockLogInstance = {
        test: jest.fn(),
        trace: jest.fn(),
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        fatal: jest.fn(),
      }
      mockCreateLogger.mockReturnValue(mockLogInstance)
      remoteLogger = new RemoteLogger({})
    })

    // Regression guard: an arrow-function class field (`public info = (...) => {...}`)
    // becomes an OWN property that shadows AbstractBifoldLogger's prototype method of
    // the same name. That shadowing form was observed, on this codebase's Metro/Hermes
    // toolchain (not reproducible under Jest, which never compiles through Hermes), to
    // silently no-op on every call — no exception, no output — while the identical
    // logic reached as a plain prototype method worked. See the
    // remotelogger-info-silently-broken session notes. This test can't catch the Hermes
    // behavior itself, but it does catch the one thing that's under our control and
    // known to correlate with it: don't let these regress back to class fields.
    it.each(['test', 'trace', 'debug', 'info', 'warn', 'error', 'fatal'])(
      '%s is inherited from the prototype chain, not own',
      (method) => {
        expect(Object.prototype.hasOwnProperty.call(remoteLogger, method)).toBe(false)
        expect(typeof (remoteLogger as unknown as Record<string, unknown>)[method]).toBe('function')
      }
    )

    it('should call test method', () => {
      remoteLogger.test('test message', { key: 'value' })

      expect(mockLogInstance.test).toHaveBeenCalledWith({
        message: 'test message',
        data: { key: 'value' },
      })
    })

    it('should call trace method', () => {
      remoteLogger.trace('trace message')

      expect(mockLogInstance.trace).toHaveBeenCalledWith({
        message: 'trace message',
        data: undefined,
      })
    })

    it('should call debug method', () => {
      remoteLogger.debug('debug message', { debug: true })

      expect(mockLogInstance.debug).toHaveBeenCalledWith({
        message: 'debug message',
        data: { debug: true },
      })
    })

    it('should call info method', () => {
      remoteLogger.info('info message')

      expect(mockLogInstance.info).toHaveBeenCalledWith({
        message: 'info message',
        data: undefined,
      })
    })

    it('should call warn method', () => {
      remoteLogger.warn('warn message', { warning: true })

      expect(mockLogInstance.warn).toHaveBeenCalledWith({
        message: 'warn message',
        data: { warning: true },
      })
    })

    describe('error method overloads', () => {
      it('should handle message only', () => {
        remoteLogger.error('error message')

        expect(mockLogInstance.error).toHaveBeenCalledWith({
          message: 'error message',
          data: undefined,
          error: undefined,
        })
      })

      it('should handle message and data', () => {
        remoteLogger.error('error message', { errorData: true })

        expect(mockLogInstance.error).toHaveBeenCalledWith({
          message: 'error message',
          data: { errorData: true },
          error: undefined,
        })
      })

      it('should handle message and error', () => {
        const error = new Error('test error')
        remoteLogger.error('error message', error)

        expect(mockLogInstance.error).toHaveBeenCalledWith({
          message: 'error message',
          data: undefined,
          error: error,
        })
      })

      it('should handle message, data, and error', () => {
        const error = new Error('test error')
        remoteLogger.error('error message', { errorData: true }, error)

        expect(mockLogInstance.error).toHaveBeenCalledWith({
          message: 'error message',
          data: { errorData: true },
          error: error,
        })
      })
    })

    describe('fatal method overloads', () => {
      it('should handle message only', () => {
        remoteLogger.fatal('fatal message')

        expect(mockLogInstance.fatal).toHaveBeenCalledWith({
          message: 'fatal message',
          data: undefined,
          error: undefined,
        })
      })

      it('should handle message and data', () => {
        remoteLogger.fatal('fatal message', { fatalData: true })

        expect(mockLogInstance.fatal).toHaveBeenCalledWith({
          message: 'fatal message',
          data: { fatalData: true },
          error: undefined,
        })
      })

      it('should handle message and error', () => {
        const error = new Error('fatal error')
        remoteLogger.fatal('fatal message', error)

        expect(mockLogInstance.fatal).toHaveBeenCalledWith({
          message: 'fatal message',
          data: undefined,
          error: error,
        })
      })

      it('should handle message, data, and error', () => {
        const error = new Error('fatal error')
        remoteLogger.fatal('fatal message', { fatalData: true }, error)

        expect(mockLogInstance.fatal).toHaveBeenCalledWith({
          message: 'fatal message',
          data: { fatalData: true },
          error: error,
        })
      })
    })
  })

  describe("a message's text", () => {
    // Inputs in the shapes of three of the messaging library's own lines (DidCommMessageReceiver and
    // DidCommDispatcher in @credo-ts/didcomm): a message as the line's data, under `message`, and as a JSON string
    // under `message`.
    const BASIC_MESSAGE = 'https://didcomm.org/basicmessage/1.0/message'
    const WORDS = 'Meet me by the red door at noon'
    const PROTOCOL_JSON = JSON.stringify({ type: 'session-request', counterpartyDid: 'did:peer:0zBob' })
    const plaintext = (content: string) => ({ '@type': BASIC_MESSAGE, '@id': 'msg-1', content })
    const LEVELS = ['test', 'trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const

    let remoteLogger: RemoteLogger
    let mockLogInstance: Record<(typeof LEVELS)[number], jest.Mock>

    const expectNoWordOfTheText = (value: unknown) => {
      const text = JSON.stringify(value)
      for (const word of ['Meet', 'red', 'door', 'noon']) expect(text).not.toContain(word)
    }

    beforeEach(() => {
      mockLogInstance = {
        test: jest.fn(),
        trace: jest.fn(),
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        fatal: jest.fn(),
      }
      mockCreateLogger.mockReturnValue(mockLogInstance)
      remoteLogger = new RemoteLogger({})
    })

    it('are not in the line for a received message', () => {
      remoteLogger.info(`Received message with type '${BASIC_MESSAGE}'`, plaintext(WORDS))

      expect(mockLogInstance.info).toHaveBeenCalledWith({
        message: `Received message with type '${BASIC_MESSAGE}'`,
        data: { '@type': BASIC_MESSAGE, '@id': 'msg-1', body: '[not logged]' },
        error: undefined,
      })
      expectNoWordOfTheText(mockLogInstance.info.mock.calls)
    })

    it('are not in the line for a message that could not be handled', () => {
      const failure = new Error('no ready connection')

      remoteLogger.error(`Error handling message with type ${BASIC_MESSAGE}`, {
        message: plaintext(WORDS),
        error: failure,
        connectionId: 'conn-1',
      })

      expect(mockLogInstance.error).toHaveBeenCalledWith({
        message: `Error handling message with type ${BASIC_MESSAGE}`,
        data: {
          message: { '@type': BASIC_MESSAGE, '@id': 'msg-1', body: '[not logged]' },
          error: failure,
          connectionId: 'conn-1',
        },
        error: undefined,
      })
      expectNoWordOfTheText(mockLogInstance.error.mock.calls)
    })

    it('are not in the line for a message that failed validation (a JSON string)', () => {
      remoteLogger.error(`Error validating message ${BASIC_MESSAGE}`, {
        errors: [],
        message: JSON.stringify(plaintext(WORDS)),
      })

      const { data } = mockLogInstance.error.mock.calls[0][0]
      expect(data.errors).toEqual([])
      expect(JSON.parse(data.message)).toEqual({ '@type': BASIC_MESSAGE, '@id': 'msg-1', body: '[not logged]' })
      expectNoWordOfTheText(mockLogInstance.error.mock.calls)
    })

    describe('in the validation error handed to the logger with a message that failed validation', () => {
      // Built by hand, in the shape measured from the real one (what the library's validation of its own basic
      // message class throws for an id it does not accept): this package's jest does not transform the library's
      // .mjs build, so the real error cannot be made here. packages/core's loggerRedaction test uses the real one.
      const invalid = { ...plaintext(WORDS), '@id': 'not an id !!', sent_time: '2026-12-20T10:00:00.000Z' }
      class ClassValidationError extends Error {
        public validationErrors: unknown[]

        public constructor(validationErrors: unknown[]) {
          super(
            'DidCommBasicMessage: Failed to validate class.\nAn instance of DidCommBasicMessage has failed the ' +
              'validation:\n - property id has failed the following constraints: id must match ' +
              '/[-_./a-zA-Z0-9]{8,64}/ regular expression \n'
          )
          this.name = 'ClassValidationError'
          this.validationErrors = validationErrors
        }
      }
      const validationError = () =>
        new ClassValidationError([
          {
            target: { ...invalid },
            value: 'not an id !!',
            property: 'id',
            children: [],
            constraints: { matches: 'id must match /[-_./a-zA-Z0-9]{8,64}/ regular expression' },
          },
        ])

      it('control: the error holds the text, and its message does not', () => {
        const failure = validationError()

        expect(failure.name).toBe('ClassValidationError')
        expect(JSON.stringify(failure)).toContain('red door')
        expectNoWordOfTheText(failure.message)
      })

      it('are not in the line: the error is passed on as a summary', () => {
        const failure = validationError()

        remoteLogger.error(`Error validating message ${BASIC_MESSAGE}`, {
          errors: failure,
          message: JSON.stringify(invalid),
        })

        const { data } = mockLogInstance.error.mock.calls[0][0]
        expect(data.errors).toEqual({
          name: 'ClassValidationError',
          message: failure.message,
          validationErrors: [{ property: 'id', constraints: expect.any(Object), children: [] }],
        })
        expectNoWordOfTheText(data)
        expect(JSON.stringify(failure)).toContain('red door')
      })

      it.each(LEVELS)('are hidden by %s, under errors and under error', (level) => {
        const failure = validationError()

        remoteLogger[level]('a line', { errors: failure })
        remoteLogger[level]('a line', { error: failure })

        expect(mockLogInstance[level]).toHaveBeenCalledTimes(2)
        expectNoWordOfTheText(mockLogInstance[level].mock.calls.map(([line]) => line.data))
      })
    })

    describe('in a Trust Task message that carries a note a person typed', () => {
      // The app's own message types, by their real type URIs (packages/trust-tasks/src). The plain shapes and the
      // class instance are built by hand: this package's jest does not transform the library's .mjs build, so the
      // real classes cannot be made here. packages/core's loggerRedaction test uses the real ones.
      const TRUST_TASK_TYPE = 'https://trusttasks.org/binding/didcomm-v1/0.2/trust-task/1.0/task'
      const TRUST_TASK_V2_TYPE = 'https://trusttasks.org/binding/didcomm/0.1/envelope'
      const NOTE = 'call me before you confirm'
      const document = () => ({
        id: 'urn:uuid:1',
        type: 'https://trusttasks.org/spec/keyring/ask/0.1',
        payload: { note: NOTE },
      })
      const plainV1 = () => ({
        '@type': TRUST_TASK_TYPE,
        '@id': 'msg-3',
        '~thread': { thid: 'thread-3' },
        '~attach': [{ '@id': 'trust-task', 'mime-type': 'application/json', data: { json: document() } }],
      })
      const plainV2 = () => ({ type: TRUST_TASK_V2_TYPE, id: 'msg-4', thid: 'thread-3', body: document() })
      /** A message class instance as the library has them: a serializer reads it through its toJSON. */
      class MessageInstance {
        private readonly document = document()

        public toJSON() {
          return { ...plainV1(), '~attach': [{ '@id': 'trust-task', data: { json: this.document } }] }
        }
      }
      const expectNoWordOfTheNote = (value: unknown) => {
        const text = JSON.stringify(value)
        for (const word of ['call', 'before', 'confirm']) expect(text).not.toContain(word)
      }
      const REDUCED_V1 = {
        '@type': TRUST_TASK_TYPE,
        '@id': 'msg-3',
        '~thread': { thid: 'thread-3' },
        body: '[not logged]',
      }

      it('control: the plain shapes and the instance hold the note', () => {
        for (const message of [plainV1(), plainV2(), new MessageInstance()]) {
          expect(JSON.stringify({ message })).toContain(NOTE)
        }
      })

      it('is not in the line for a received message, in either carriage', () => {
        remoteLogger.info(`Received message with type '${TRUST_TASK_TYPE}'`, plainV1())
        remoteLogger.info(`Received message with type '${TRUST_TASK_V2_TYPE}'`, plainV2())

        expect(mockLogInstance.info.mock.calls[0][0].data).toEqual(REDUCED_V1)
        expect(mockLogInstance.info.mock.calls[1][0].data).toEqual({
          type: TRUST_TASK_V2_TYPE,
          id: 'msg-4',
          thid: 'thread-3',
          body: '[not logged]',
        })
        expectNoWordOfTheNote(mockLogInstance.info.mock.calls)
      })

      it('is not in a line that carries the message under message, as a plain object or as a class instance', () => {
        const instance = new MessageInstance()

        remoteLogger.error(`Error handling message with type ${TRUST_TASK_TYPE}`, {
          message: plainV1(),
          connectionId: 'c',
        })
        remoteLogger.debug('Send outbound message', { message: instance, connectionId: 'c' })
        remoteLogger.debug('Forward message created', instance as unknown as Record<string, unknown>)

        expect(mockLogInstance.error.mock.calls[0][0].data).toEqual({ message: REDUCED_V1, connectionId: 'c' })
        expect(mockLogInstance.debug.mock.calls[0][0].data).toEqual({ message: REDUCED_V1, connectionId: 'c' })
        expect(mockLogInstance.debug.mock.calls[1][0].data).toEqual(REDUCED_V1)
        expectNoWordOfTheNote([mockLogInstance.error.mock.calls, mockLogInstance.debug.mock.calls])
        expect(JSON.stringify(instance)).toContain(NOTE)
      })

      it.each(LEVELS)('is hidden by %s, plain or as an instance, as the data or under message', (level) => {
        remoteLogger[level]('a line', plainV1())
        remoteLogger[level]('a line', { message: plainV2() })
        remoteLogger[level]('a line', new MessageInstance() as unknown as Record<string, unknown>)
        remoteLogger[level]('a line', { message: new MessageInstance() })

        expect(mockLogInstance[level]).toHaveBeenCalledTimes(4)
        expectNoWordOfTheNote(mockLogInstance[level].mock.calls)
      })

      it('control: a didexchange response and a trust ping pass through whole, as the same objects', () => {
        const response = {
          '@type': 'https://didcomm.org/didexchange/1.1/response',
          '@id': 'msg-5',
          '~thread': { thid: 'msg-4' },
          did: 'did:peer:1zQm',
        }
        const ping = { '@type': 'https://didcomm.org/trust_ping/1.0/ping', '@id': 'msg-6', response_requested: false }
        const sent = { message: ping, connectionId: 'c' }

        remoteLogger.info('Received message', response)
        remoteLogger.info('Received message', ping)
        remoteLogger.debug('Send outbound message', sent)

        expect(mockLogInstance.info.mock.calls[0][0].data).toBe(response)
        expect(mockLogInstance.info.mock.calls[1][0].data).toBe(ping)
        expect(mockLogInstance.debug.mock.calls[0][0].data).toBe(sent)
      })

      it('a label or a comment inside a message that is logged whole is hidden; the rest of it stays', () => {
        const LABEL = 'Rosalind at the door'
        const request = {
          '@type': 'https://didcomm.org/didexchange/1.1/request',
          '@id': 'msg-7',
          '~thread': { pthid: 'invitation-1' },
          label: LABEL,
          did: 'did:peer:1zQm',
        }
        const connection = {
          '@type': 'https://didcomm.org/connections/1.0/request',
          '@id': 'msg-8',
          label: LABEL,
          connection: { DID: 'did:sov:Requester', DIDDoc: { id: 'did:sov:Requester' } },
        }
        const ping = { '@type': 'https://didcomm.org/trust_ping/1.0/ping', '@id': 'msg-9', comment: WORDS }
        const query = {
          '@type': 'https://didcomm.org/discover-features/1.0/query',
          '@id': 'msg-10',
          query: '*',
          comment: WORDS,
        }
        const report = {
          '@type': 'https://didcomm.org/notification/1.0/problem-report',
          '@id': 'msg-11',
          description: { en: 'The message type is not supported', code: 'message-parse-failure' },
        }

        remoteLogger.info('Received message', request)
        remoteLogger.info('Received message', connection)
        remoteLogger.info('Received message', ping)
        remoteLogger.info('Received message', query)
        remoteLogger.info('Received message', report)
        remoteLogger.debug('Send outbound message', { message: { toJSON: () => ({ ...request }) }, connectionId: 'c' })

        const logged = mockLogInstance.info.mock.calls.map(([line]) => line.data)
        expect(logged[0]).toEqual({ ...request, label: '[not logged]' })
        expect(logged[1]).toEqual({ ...connection, label: '[not logged]' })
        expect(logged[1].connection).toBe(connection.connection)
        expect(logged[2]).toEqual({ ...ping, comment: '[not logged]' })
        expect(logged[3]).toEqual({ ...query, comment: '[not logged]' })
        expect(logged[4]).toBe(report)
        expect(mockLogInstance.debug.mock.calls[0][0].data).toEqual({
          message: { ...request, label: '[not logged]' },
          connectionId: 'c',
        })
        const text = JSON.stringify([mockLogInstance.info.mock.calls, mockLogInstance.debug.mock.calls])
        expect(text).not.toContain('Rosalind')
        expectNoWordOfTheText(text)
        expect(request.label).toBe(LABEL)
      })

      it('control: a message of a made-up type is reduced', () => {
        remoteLogger.info('Received message', {
          '@type': 'https://example.org/made-up/3.1/thing',
          '@id': 'm',
          said: WORDS,
        })

        expect(mockLogInstance.info.mock.calls[0][0].data).toEqual({
          '@type': 'https://example.org/made-up/3.1/thing',
          '@id': 'm',
          body: '[not logged]',
        })
      })
    })

    it.each(LEVELS)('are hidden by %s, as the data itself and under message', (level) => {
      remoteLogger[level]('a line', plaintext(WORDS))
      remoteLogger[level]('a line', { message: plaintext(WORDS) })
      remoteLogger[level]('a line', { message: JSON.stringify(plaintext(WORDS)) })

      expect(mockLogInstance[level]).toHaveBeenCalledTimes(3)
      expectNoWordOfTheText(mockLogInstance[level].mock.calls)
      expect(JSON.stringify(mockLogInstance[level].mock.calls).split('[not logged]')).toHaveLength(4)
    })

    it('control: unrelated data passes through as the same object', () => {
      const data = { connectionId: 'conn-1', attempts: 3, message: 'The socket closed' }

      remoteLogger.info('Mediator reconnect', data)

      expect(mockLogInstance.info.mock.calls[0][0].data).toBe(data)
    })

    it("control: a protocol basic message's content is still there", () => {
      const message = plaintext(PROTOCOL_JSON)

      remoteLogger.info(`Received message with type '${BASIC_MESSAGE}'`, message)
      remoteLogger.error(`Error handling message with type ${BASIC_MESSAGE}`, { message })

      expect(mockLogInstance.info.mock.calls[0][0].data).toBe(message)
      expect(mockLogInstance.error.mock.calls[0][0].data.message).toBe(message)
    })
  })

  describe('report method', () => {
    let remoteLogger: RemoteLogger
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let mockLogInstance: any

    beforeEach(() => {
      mockLogInstance = {
        info: jest.fn(),
      }
      mockCreateLogger.mockReturnValue(mockLogInstance)
      remoteLogger = new RemoteLogger({
        lokiUrl: 'http://localhost:3100',
        lokiLabels: { app: 'test' },
      })
    })

    it('should send incident report to Loki', () => {
      const bifoldError = new BifoldError('Error Title', 'Error Description', 'Error Message', 1001)

      remoteLogger.report(bifoldError)

      expect(mockLogInstance.info).toHaveBeenCalledWith({
        message: 'Sending Loki report',
      })

      expect(mockLokiTransport).toHaveBeenCalledWith({
        msg: 'Error Title',
        rawMsg: [
          {
            message: 'Error Title',
            data: {
              title: 'Error Title',
              description: 'Error Description',
              code: 1001,
              message: 'Error Message',
            },
          },
        ],
        level: { severity: 3, text: 'error' },
        options: {
          lokiUrl: 'http://localhost:3100',
          lokiLabels: { app: 'test' },
          job: 'incident-report',
        },
      })
    })
  })

  describe('configuration', () => {
    it('should configure logger with console transport only when remote logging disabled', () => {
      new RemoteLogger({})
      expect(mockCreateLogger).toHaveBeenCalledWith(
        expect.objectContaining({
          transport: [expect.any(Function)],
          transportOptions: {}, // current implementation provides empty transportOptions
        })
      )
    })

    it('should configure logger with both transports when remote logging enabled', () => {
      const remoteLogger = new RemoteLogger({ lokiUrl: 'http://localhost:3100', lokiLabels: { app: 'test' } })
      remoteLogger.remoteLoggingEnabled = true
      expect(mockCreateLogger).toHaveBeenLastCalledWith(
        expect.objectContaining({
          transport: [expect.any(Function), expect.any(Function)],
          transportOptions: {
            lokiUrl: 'http://localhost:3100',
            lokiLabels: { app: 'test', session_id: expect.any(String) },
          },
        })
      )
    })
  })

  describe('setLogLevel', () => {
    it('applies the new level immediately when remote logging is off', () => {
      const remoteLogger = new RemoteLogger({})

      remoteLogger.setLogLevel(LogLevel.Warn)

      expect(remoteLogger.logLevel).toBe(LogLevel.Warn)
    })

    it('keeps the forced debug level while remote logging is on, and remembers the new base', () => {
      const remoteLogger = new RemoteLogger({})
      remoteLogger.remoteLoggingEnabled = true

      remoteLogger.setLogLevel(LogLevel.Error)

      // Remote logging pins the level to Debug; the requested level is the base
      // to fall back to, not the level in force.
      expect(remoteLogger.logLevel).toBe(LogLevel.Debug)

      remoteLogger.remoteLoggingEnabled = false
      expect(remoteLogger.logLevel).toBe(LogLevel.Error)
    })

    it('reconfigures the underlying transport', () => {
      const remoteLogger = new RemoteLogger({})
      mockCreateLogger.mockClear()

      remoteLogger.setLogLevel(LogLevel.Info)

      expect(mockCreateLogger).toHaveBeenCalled()
    })
  })

  describe('dispose', () => {
    it('removes the event listener and disables remote logging', () => {
      const remove = jest.fn()
      ;(DeviceEventEmitter.addListener as jest.Mock).mockReturnValueOnce({ remove })
      const remoteLogger = new RemoteLogger({})
      remoteLogger.startEventListeners()
      remoteLogger.remoteLoggingEnabled = true

      remoteLogger.dispose()

      expect(remove).toHaveBeenCalled()
      expect(remoteLogger.remoteLoggingEnabled).toBe(false)
    })

    it('clears a pending auto-disable timer', () => {
      jest.useFakeTimers()
      try {
        // The auto-disable timer is only armed for a remote transport, so a loki url is part of the setup.
        const remoteLogger = new RemoteLogger({
          lokiUrl: 'http://localhost:3100',
          autoDisableRemoteLoggingIntervalInMinutes: 5,
        })
        remoteLogger.remoteLoggingEnabled = true
        expect(jest.getTimerCount()).toBeGreaterThan(0)

        remoteLogger.dispose()

        expect(jest.getTimerCount()).toBe(0)
      } finally {
        jest.useRealTimers()
      }
    })

    it('is safe to call when nothing was started', () => {
      const remoteLogger = new RemoteLogger({})

      expect(() => remoteLogger.dispose()).not.toThrow()
    })
  })

  describe('overrideCurrentAutoDisableExpiration (fake-timer behaviour)', () => {
    it('ignores a non-positive expiration', () => {
      jest.useFakeTimers()
      try {
        const remoteLogger = new RemoteLogger({})
        remoteLogger.overrideCurrentAutoDisableExpiration(0)

        expect(jest.getTimerCount()).toBe(0)
      } finally {
        jest.useRealTimers()
      }
    })

    it('replaces a pending timer and disables remote logging when it fires', () => {
      jest.useFakeTimers()
      try {
        const remoteLogger = new RemoteLogger({
          lokiUrl: 'http://localhost:3100',
          autoDisableRemoteLoggingIntervalInMinutes: 60,
        })
        remoteLogger.remoteLoggingEnabled = true

        remoteLogger.overrideCurrentAutoDisableExpiration(1)
        expect(jest.getTimerCount()).toBe(1)

        jest.advanceTimersByTime(60000)
        expect(remoteLogger.remoteLoggingEnabled).toBe(false)
      } finally {
        jest.useRealTimers()
      }
    })
  })
})
