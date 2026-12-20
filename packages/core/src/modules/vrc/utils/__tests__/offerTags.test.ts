/**
 * The offers a person is not asked about. The conversation, the notifications and the exchange screen all read this
 * one check, so an offer hidden in one is hidden in all three.
 */
import { isOfferTheAppHandles } from '../offerTags'

const tagged = (tags: Record<string, unknown>) => ({ metadata: { get: (key: string) => tags[key] } })

describe('isOfferTheAppHandles', () => {
  it('is false for an offer with neither tag: that one is the person’s to answer', () => {
    expect(isOfferTheAppHandles(tagged({}))).toBe(false)
    expect(isOfferTheAppHandles(tagged({ somethingElse: true }))).toBe(false)
  })

  it.each([
    ['a contact card the app accepts', { rcardExchange: { autoAccepted: true } }],
    ['a fresh offer still being classified', { offerClassifying: { since: 1 } }],
    ['both at once', { rcardExchange: { autoAccepted: true }, offerClassifying: { since: 1 } }],
  ])('is true for %s', (_, tags) => {
    expect(isOfferTheAppHandles(tagged(tags))).toBe(true)
  })
})
