/**
 * Keeps a message's text out of the witness's logs.
 *
 * A COPY of packages/core/src/services/logRedaction.ts, with `isProtocolMessage` from
 * packages/core/src/utils/protocolMessage.ts written out below. The witness cannot import @bifold/core (that
 * package is the React Native app's framework and is not one of the witness's dependencies), so the small pure
 * function lives here a second time. Change the two together: __tests__/unit/logRedaction.test.ts holds them to the
 * same code below this header and to the same answers.
 *
 * The witness keeps no conversation with a person, and a log line's data never carries a message's text.
 * RedactingConsoleLogger passes a line's data through `redactMessageBodies` before the line is printed.
 *
 * Where a message is looked for:
 *   1. the data itself,
 *   2. `data.message` when it is an object,
 *   3. `data.message` when it is a string.
 *
 * A DIDComm message is an object with a string `@type`, or a string `type` that is a URL. An object that has a
 * `toJSON` is read through it, as a serializer would read it, so a message class instance counts too.
 *
 * The rule, for every message of every type: only `@type`, `type`, `@id`, `id`, `~thread` and `thid` stay, and one
 * field `body: '[not logged]'` stands for the rest. A new field that holds something a person typed is then covered
 * without anyone listing it. The envelope of the chat with an agent falls under this rule too, on purpose.
 *
 * Two exceptions are logged whole, both only for a type at the standard protocols' address:
 *   a. a basic message whose text `isProtocolMessage` calls protocol traffic (the witnessed exchange travels as
 *      these, and whoever runs the witness needs to read them);
 *   b. a message of a protocol family in `WHOLE_MESSAGE_FAMILIES`: transport and handshake protocols that carry
 *      nothing a person types as a message. Inside these, a field that holds words a person chose (a label, a
 *      comment: `HIDDEN_FIELDS_BY_FAMILY`) becomes `[not logged]`.
 *
 * A string in `data.message` that holds a JSON message follows the same rule. A string that names a message type
 * and is not a message kept whole (cut short, wrapped in other words, nested) becomes `[not logged]` as a whole.
 *
 * A validation failure holds the message it was about: its `validationErrors` entries have the whole message as
 * `target` and the failed field as `value`. So in `data.errors` and `data.error`, an Error or object with a
 * `validationErrors` array is replaced by a summary, `{ name, message, validationErrors }`, in which each entry keeps
 * only `property`, `constraints` and its `children`, reduced the same way at every depth. An array of such entries
 * placed there directly is reduced too. Anything else in those two fields is left as it is.
 *
 * The input is never changed: a copy is returned where something was hidden, and the same reference otherwise.
 * It never throws: on anything it cannot read it returns the input as it is.
 *
 * Two limits. Only the places named above are looked at: a message deeper in the data, or in a line's message
 * string, is not seen. And an error handed to a logger as its error argument, not in the data, is not reduced.
 */

/**
 * Whether a basic message's content is protocol traffic and not words from a person. A copy of `isProtocolMessage`
 * in packages/core/src/utils/protocolMessage.ts.
 */
export function isProtocolMessage(content: string): boolean {
  if (content.includes('vrc:relationshipDid:') || content.startsWith('vrc:')) return true
  try {
    const parsed = JSON.parse(content)
    return typeof parsed === 'object' && parsed !== null && ('type' in parsed || '@type' in parsed)
  } catch {
    return false
  }
}

/** What stands in a log line where a message's text was. */
export const NOT_LOGGED = '[not logged]'

type PlainObject = Record<string, unknown>

/**
 * The protocol families whose messages are logged whole (exception b). A family is the part of a message type
 * before its version: `https://didcomm.org/didexchange/1.1/request` is of the family `didexchange`. A family belongs
 * here only when its messages can be shown to carry nothing a person types as a message, and each has its reason.
 * Never here: basic messages, this app's Trust Task and TSP envelope types, credential issuance, proof presentation.
 */
export const WHOLE_MESSAGE_FAMILIES: readonly string[] = [
  // The 1.0 handshake: DIDs, keys and an endpoint. Its label is hidden (HIDDEN_FIELDS_BY_FAMILY).
  'connections',
  // The 1.1 handshake: a DID and a signed DID document. Its label is hidden; its goal is set by code.
  'didexchange',
  // A liveness check: one flag. Its optional comment is hidden.
  'trust_ping',
  // Setting up mediation: recipient keys or DIDs, routing keys, an endpoint.
  'coordinate-mediation',
  // A forward: who it is for, and a message that is still encrypted.
  'routing',
  // Pickup 1.0 and 2.0: counts, times and ids, and messages that are still encrypted.
  'messagepickup',
  // Pickup 4.0: the same, and a problem report whose sentence is fixed in the library.
  'message-pickup',
  // Which protocols a contact speaks: a query pattern and protocol ids. A query's optional comment is hidden.
  'discover-features',
  // An ack, or a problem report: a code, and a sentence that names a message type or id. The sentence is written by
  // the other side's code, and every peer of this app runs the same library: an accepted low risk.
  'notification',
]

/**
 * What is hidden inside a message that is otherwise logged whole, by family: a field that holds words a person
 * chose. A label is a name a person gave their wallet, and a comment is free text. Each is looked for at the top of
 * the message and in its `body`, and becomes `[not logged]` where it is present.
 */
export const HIDDEN_FIELDS_BY_FAMILY: Readonly<Record<string, readonly string[]>> = {
  connections: ['label'],
  didexchange: ['label'],
  trust_ping: ['comment'],
  'discover-features': ['comment'],
}

/** What every other message keeps: its type, its id and its thread, under their v1 and v2 names. */
const KEPT_FIELDS = ['@type', 'type', '@id', 'id', '~thread', 'thid']
/** The family of a message type at any address: the path segment before the version. */
const TYPE_FAMILY = /\/([^/]+)\/\d+\.\d+\/[^/]+$/
/** The address the standard protocols live at, as it is written today and as older agents write it. */
const STANDARD_ADDRESS = /^(?:https:\/\/didcomm\.org|did:sov:BzCbsNYhMrjHiqZDTUASHg;spec)\/[^/]+\/\d+\.\d+\/[^/]+$/
/**
 * A string that names a message type: a `type` or `@type` key whose value is a URL, or an older agent's
 * `did:sov:` type. Quotes and slashes may be escaped (JSON inside a string).
 */
const NAMES_A_MESSAGE_TYPE = /@?type\\*["']?\s*:\s*\\*["'](?:[a-zA-Z][a-zA-Z0-9+.-]*:\\?\/\\?\/|did:sov:)/
/** What a validation error keeps: which property failed and why. Its `target` (the message) and `value` go. */
const VALIDATION_KEPT_FIELDS = ['property', 'constraints', 'children']
/** What stands for an error that holds validation errors. */
const ERROR_SUMMARY_FIELDS = ['name', 'message', 'validationErrors']
/** The two fields of a line's data that may hold an error. */
const ERROR_FIELDS = ['errors', 'error']
/** Validation errors nest through `children`; below this depth the children are left out. */
const MAX_VALIDATION_DEPTH = 8

/** An object literal or a parsed JSON object: not an array, an Error or any other class instance. */
function isPlainObject(value: unknown): value is PlainObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || Object.getPrototypeOf(prototype) === null
}

/** Any object that is not an array: an object literal, an Error or another class instance. */
function isObject(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The family of a message type, whatever its address: `undefined` for a type that has no version and name. */
export function protocolFamily(type: string): string | undefined {
  return TYPE_FAMILY.exec(type)?.[1]
}

function messageType(candidate: PlainObject): string | undefined {
  const v1 = candidate['@type']
  if (typeof v1 === 'string') return v1
  const v2 = candidate.type
  if (typeof v2 === 'string' && v2.includes('://')) return v2
  return undefined
}

/**
 * The value as a DIDComm message's JSON, when it is one: the result of its `toJSON` when it has one (a message
 * class instance), else the value itself.
 */
function messageJson(value: unknown): PlainObject | undefined {
  if (!isObject(value)) return undefined
  let json: unknown = value
  if (typeof value.toJSON === 'function') {
    try {
      json = value.toJSON()
    } catch {
      return undefined
    }
  }
  return isObject(json) && messageType(json) !== undefined ? json : undefined
}

/** Whether a basic message carries protocol traffic and nothing else: every text it has is protocol traffic. */
function isProtocolBasicMessage(message: PlainObject): boolean {
  const texts = [message.content, isObject(message.body) ? message.body.content : undefined].filter(
    (text) => text !== undefined && text !== null
  )
  // isProtocolMessage reads its argument as a string and throws on anything else, so only a string reaches it.
  return texts.length > 0 && texts.every((text) => typeof text === 'string' && isProtocolMessage(text))
}

/** The two exceptions: a message that is logged whole. */
function isLoggedWhole(message: PlainObject, type: string): boolean {
  if (!STANDARD_ADDRESS.test(type)) return false
  const family = protocolFamily(type)
  if (family === 'basicmessage') return isProtocolBasicMessage(message)
  return family !== undefined && WHOLE_MESSAGE_FAMILIES.includes(family)
}

/** A message with only its type, id and thread; the same object when it has no more. */
function reduceMessage(message: PlainObject): PlainObject {
  const keys = Object.keys(message)
  const nothingToDrop = message.body === NOT_LOGGED && keys.every((key) => key === 'body' || KEPT_FIELDS.includes(key))
  if (nothingToDrop) return message
  const reduced: PlainObject = {}
  for (const key of KEPT_FIELDS) {
    if (keys.includes(key)) reduced[key] = message[key]
  }
  reduced.body = NOT_LOGGED
  return reduced
}

/** Whether a field holds something to hide: anything there that is not already hidden. */
function isToHide(value: unknown): boolean {
  return value !== undefined && value !== null && value !== NOT_LOGGED
}

/**
 * A message that is logged whole, with its family's hidden fields replaced, at the top and in its `body`; the same
 * object when it has none of them.
 */
function hideFields(message: PlainObject, fields: readonly string[] | undefined): PlainObject {
  if (fields === undefined) return message
  let hidden = message
  for (const field of fields) {
    if (isToHide(hidden[field])) hidden = { ...hidden, [field]: NOT_LOGGED }
    const body = hidden.body
    if (isObject(body) && isToHide(body[field])) hidden = { ...hidden, body: { ...body, [field]: NOT_LOGGED } }
  }
  return hidden
}

/**
 * What is logged for a value: itself when it is no message; a reduced copy for a message under the rule; and for a
 * message logged whole, itself, or a copy without its family's hidden fields when it has one of them.
 */
function redactMessage(value: unknown): unknown {
  const json = messageJson(value)
  if (json === undefined) return value
  const type = messageType(json) as string
  const redacted = isLoggedWhole(json, type)
    ? hideFields(json, HIDDEN_FIELDS_BY_FAMILY[protocolFamily(type) as string])
    : reduceMessage(json)
  return redacted === json ? value : redacted
}

/** The same for a string that may hold a message. */
function redactMessageString(text: string): string {
  if (text.trimStart().startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    if (isPlainObject(parsed) && messageType(parsed) !== undefined) {
      const redacted = redactMessage(parsed)
      return redacted === parsed ? text : JSON.stringify(redacted)
    }
  }
  // Not a message that could be read. If it names a message type all the same, none of it is logged.
  return NAMES_A_MESSAGE_TYPE.test(text) ? NOT_LOGGED : text
}

/** The shape of one of class-validator's errors: a property, with its target, value, constraints or children. */
function isValidationError(value: unknown): value is PlainObject {
  if (!isObject(value) || typeof value.property !== 'string') return false
  return 'target' in value || 'value' in value || 'constraints' in value || 'children' in value
}

/** One validation error with only its property, constraints and children; the same object when it has no more. */
function reduceValidationError(entry: PlainObject, depth: number): PlainObject {
  const property = typeof entry.property === 'string' ? entry.property : undefined
  const constraints = isPlainObject(entry.constraints) ? entry.constraints : undefined
  const children =
    Array.isArray(entry.children) && depth < MAX_VALIDATION_DEPTH
      ? reduceValidationErrors(entry.children, depth + 1, true)
      : undefined
  const nothingToDrop =
    isPlainObject(entry) &&
    Object.keys(entry).every((key) => VALIDATION_KEPT_FIELDS.includes(key)) &&
    property === entry.property &&
    constraints === entry.constraints &&
    children === entry.children
  if (nothingToDrop) return entry
  const reduced: PlainObject = {}
  if (property !== undefined) reduced.property = property
  if (constraints !== undefined) reduced.constraints = constraints
  if (children !== undefined) reduced.children = children
  return reduced
}

/**
 * A list of validation errors, each reduced; the same array when nothing was dropped. Inside an error
 * (`validationErrors`, `children`) every entry is one, and an entry that is not an object is left out. A list found
 * directly in the data may hold other things, which stay.
 */
function reduceValidationErrors(entries: unknown[], depth: number, inside: boolean): unknown[] {
  let changed = false
  const reduced: unknown[] = []
  for (const entry of entries) {
    if (inside ? isObject(entry) : isValidationError(entry)) {
      const result = reduceValidationError(entry as PlainObject, depth)
      if (result !== entry) changed = true
      reduced.push(result)
    } else if (inside) {
      changed = true
    } else {
      reduced.push(entry)
    }
  }
  return changed ? reduced : entries
}

/** What is logged for `data.errors` or `data.error`: a summary where it holds validation errors, else itself. */
function redactErrors(value: unknown): unknown {
  if (Array.isArray(value)) return reduceValidationErrors(value, 0, false)
  if (!isObject(value) || !Array.isArray(value.validationErrors)) return value
  const name = typeof value.name === 'string' ? value.name : undefined
  const message = typeof value.message === 'string' ? value.message : undefined
  const validationErrors = reduceValidationErrors(value.validationErrors, 0, true)
  const nothingToDrop =
    isPlainObject(value) &&
    Object.keys(value).every((key) => ERROR_SUMMARY_FIELDS.includes(key)) &&
    name === value.name &&
    message === value.message &&
    validationErrors === value.validationErrors
  if (nothingToDrop) return value
  const summary: PlainObject = {}
  if (name !== undefined) summary.name = name
  if (message !== undefined) summary.message = message
  summary.validationErrors = validationErrors
  return summary
}

/**
 * A log line's data without a message's text. See the module description for the rule.
 *
 * @param data the second argument of a logger call, whatever it is
 * @returns a redacted copy when something was hidden, the same reference otherwise
 */
export function redactMessageBodies(data: unknown): unknown {
  try {
    const asMessage = redactMessage(data)
    if (asMessage !== data || !isPlainObject(data)) return asMessage
    let redacted: PlainObject = data
    const inner = redacted.message
    const innerRedacted = typeof inner === 'string' ? redactMessageString(inner) : redactMessage(inner)
    if (innerRedacted !== inner) redacted = { ...redacted, message: innerRedacted }
    for (const field of ERROR_FIELDS) {
      const value = redacted[field]
      const reduced = redactErrors(value)
      if (reduced !== value) redacted = { ...redacted, [field]: reduced }
    }
    return redacted
  } catch {
    return data
  }
}
