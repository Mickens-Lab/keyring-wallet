/**
 * The two tags the exchange's credential listener (exchange/credentialEvents.ts) puts on a credential offer the person
 * is not asked about, read in one place so every surface that lists offers to answer (the conversation, the
 * notifications, the exchange screen) leaves out the same ones.
 *
 * @module vrc/utils/offerTags
 */

/** What these checks need of a credential exchange record. */
interface TaggedRecord {
  metadata: { get(key: string): unknown }
}

/**
 * True for an offer the app deals with by itself: a contact card, which it accepts (`rcardExchange`, kept for good),
 * and any fresh offer for the moment it takes to tell whether it is one (`offerClassifying`).
 */
export const isOfferTheAppHandles = (record: TaggedRecord): boolean =>
  Boolean(record.metadata.get('rcardExchange')) || Boolean(record.metadata.get('offerClassifying'))
