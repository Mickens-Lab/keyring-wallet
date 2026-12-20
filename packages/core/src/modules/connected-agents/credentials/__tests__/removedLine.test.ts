/**
 * The credential-removed lines held to their words (backlog 6, part K23-d-W). The agent reads these lines, so they are
 * not locale strings and `components.test.tsx`'s copy checks do not see them.
 *
 * - The revoked line is the settled one ("Telling the agent a credential was revoked"), written out here:
 *   `removedLineText` builds exactly that text, with the placeholders filled. Control: any one changed word fails.
 * - The expired line is ruling 7's PROPOSED English, listed in `PROPOSED_REMOVED_LINES`.
 */
import type { MarkReason } from '../envelope'
import { PROPOSED_REMOVED_LINES, removedLineText } from '../reconcile'

/** The settled revoked line, with "<credential>" and "<memory>" where the names go. */
const SETTLED_REVOKED =
  'Keyring: "<credential>" was revoked, so it has been removed from the memory "<memory>". Stop using what it said.'

const CREDENTIAL = 'Member'
const MEMORY = 'Education'
const fill = (settledLine: string) => settledLine.replace('<credential>', CREDENTIAL).replace('<memory>', MEMORY)
/** Whether the built line is the settled line word for word, with its placeholders filled. */
const holdsTo = (settledLine: string, built: string) => built === fill(settledLine)

/** Every removal reason, once (a reason added to `MarkReason` fails to compile here until it is listed). */
const REASONS: Readonly<Record<MarkReason, true>> = { revoked: true, expired: true }

describe('the revoked line is the settled line word for word', () => {
  it('builds exactly that text, with the placeholders filled', () => {
    const built = removedLineText(CREDENTIAL, MEMORY, 'revoked')
    expect(holdsTo(SETTLED_REVOKED, built)).toBe(true)
    expect(built).toBe(fill(SETTLED_REVOKED))
  })

  it('control: one changed word in the settled line fails, whichever word it is', () => {
    const built = removedLineText(CREDENTIAL, MEMORY, 'revoked')
    const words = SETTLED_REVOKED.split(' ')
    expect(words.length).toBeGreaterThan(10)
    const stillHolding = words
      .map((_, i) => words.map((w, j) => (j === i ? `${w}x` : w)).join(' '))
      .filter((changed) => holdsTo(changed, built))
    expect(stillHolding).toEqual([])
    // And the other way: a built line with one word changed is not the settled line.
    expect(holdsTo(SETTLED_REVOKED, built.replace('revoked', 'withdrawn'))).toBe(false)
  })
})

describe('the lines with no settled words are listed as PROPOSED', () => {
  it('lists the expired line, ruling 7', () => {
    expect(Object.keys(PROPOSED_REMOVED_LINES)).toEqual(['expired'])
    expect(PROPOSED_REMOVED_LINES.expired).toMatch(/^ruling 7\b/)
  })

  it('every reason is the settled line or listed, never both and never neither', () => {
    const rows = (Object.keys(REASONS) as MarkReason[]).map((reason) => [
      reason,
      reason in PROPOSED_REMOVED_LINES,
      removedLineText('<credential>', '<memory>', reason) === SETTLED_REVOKED,
    ])
    expect(rows).toEqual([
      ['revoked', false, true],
      ['expired', true, false],
    ])
  })
})
