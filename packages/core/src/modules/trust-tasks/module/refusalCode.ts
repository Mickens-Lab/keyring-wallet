/**
 * The code a refused Trust Task carried.
 *
 * @module trust-tasks/module/refusalCode
 */
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

/**
 * The code a refusal carried, without its task prefix: a task's own code where the refusal names one in its
 * `details`, else the framework's. Undefined for anything that is not a refusal (no answer, a dropped
 * connection), which a caller passes on unchanged. Both legs refuse with a `VtiRefusal`.
 */
export function refusalCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || error.name !== 'VtiRefusal') return undefined
  const e = error as Error & { code?: unknown; details?: unknown }
  const named = str(obj(e.details)?.code) ?? str(e.code)
  return named?.slice(named.lastIndexOf(':') + 1)
}
