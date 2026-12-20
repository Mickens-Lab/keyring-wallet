/**
 * Names are drawn as typed: the app's own i18next (`initLanguages`) does not HTML-escape values, so a person, a
 * persona or a community called "O'Brien College" reads "O'Brien College" in a Text or an accessibility label, never
 * "O&#39;Brien College".
 * React Native draws text, not markup, and no t() result reaches HTML or script (`noHtmlSinks.test.ts`).
 *
 * Read with the app's real words in each language, through the app's own init. CONTROL: an i18next with its own
 * default (escaping on) prints the entity for the same call, so the init is what makes the difference.
 */
import i18next from 'i18next'

import { i18n, initLanguages, translationResources } from '../../src/localization'

jest.mock('react-native-localize', () => ({
  findBestAvailableLanguage: () => ({ languageTag: 'en', isRTL: false }),
}))

const PERSON = 'Sam "Ace" O\'Neil & co'
const PERSONA = "Ada at O'Brien College"

/** Each call: a person, a persona or a community's name, as a screen asks for it, with no flag of its own. */
const CALLS: [string, Record<string, unknown>, string][] = [
  ['ContactDetails.MergeOfferBody', { name: PERSONA }, PERSONA],
  ['ContactDetails.MergeConfirmTitle', { name: PERSON }, PERSON],
  ['ContactDetails.MergedByYou', { name: PERSON }, PERSON],
  ['Chat.RelationshipConfirmedWith', { name: PERSON }, PERSON],
  ['ConnectedAgents.PersonaInCommunity', { community: "O'Brien College" }, "O'Brien College"],
]

beforeAll(() => {
  initLanguages(translationResources)
})

describe("the app's i18next draws names as typed", () => {
  it.each(CALLS)('%s: the name as typed, in English', (key, params, name) => {
    const words = i18n.t(key, params)
    expect(words).toContain(name)
    expect(words).not.toMatch(/&(#39|#x27|quot|amp|lt|gt);/)
  })

  it.each(['fr', 'pt-BR'])('%s: the same, in another language', async (lng) => {
    await i18n.changeLanguage(lng)
    try {
      for (const [key, params, name] of CALLS)
        expect([key, i18n.t(key, params)]).toEqual([key, expect.stringContaining(name)])
    } finally {
      await i18n.changeLanguage('en')
    }
  })

  it("CONTROL: i18next's own default escapes the same call, so the init is what draws it as typed", async () => {
    const strict = i18next.createInstance()
    await strict.init({ lng: 'en', resources: translationResources })
    const [key, params, name] = CALLS[0]
    const escaped = strict.t(key, params)
    expect(escaped).toContain('&#39;')
    expect(escaped).not.toContain(name)
    expect(i18n.t(key, params)).not.toBe(escaped)
  })

  it('a value is never read as a key to look up (skipOnVariables): a name like $t(…) stays as typed', () => {
    const odd = '$t(ContactDetails.MergedByYou)'
    expect(i18n.t('ContactDetails.MergeConfirmTitle', { name: odd })).toContain(odd)
  })
})
