/**
 * The logger the witness gives its Credo agent: Credo's ConsoleLogger, with every line's data passed through
 * `redactMessageBodies` first (logRedaction.ts has the rule).
 *
 * The witness keeps no conversation with a person, and a log line's data never carries a message's text, at any log
 * level. The level itself still follows WITNESS_VERBOSE.
 */
import { ConsoleLogger, LogLevel } from '@credo-ts/core'

import { redactMessageBodies } from './logRedaction'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LogData = Record<string, any>

const redacted = (data?: LogData): LogData | undefined => redactMessageBodies(data) as LogData | undefined

export class RedactingConsoleLogger extends ConsoleLogger {
  public test(message: string, data?: LogData): void {
    super.test(message, redacted(data))
  }

  public trace(message: string, data?: LogData): void {
    super.trace(message, redacted(data))
  }

  public debug(message: string, data?: LogData): void {
    super.debug(message, redacted(data))
  }

  public info(message: string, data?: LogData): void {
    super.info(message, redacted(data))
  }

  public warn(message: string, data?: LogData): void {
    super.warn(message, redacted(data))
  }

  public error(message: string, data?: LogData): void {
    super.error(message, redacted(data))
  }

  public fatal(message: string, data?: LogData): void {
    super.fatal(message, redacted(data))
  }
}

/** The agent's logger: debug lines when WITNESS_VERBOSE is on, warnings and errors otherwise. */
export function createWitnessAgentLogger(verbose: boolean): RedactingConsoleLogger {
  return new RedactingConsoleLogger(verbose ? LogLevel.Debug : LogLevel.Warn)
}
