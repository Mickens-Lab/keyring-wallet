/**
 * The real RelationshipDidRecord's tags: a lookup by the connection's `theirDid` finds it (counterpartyConnectionDid
 * is a tag), and one by `connectionId` cannot (it is stored, not a tag). RelationshipDidRecord.test.ts runs against a
 * stand-in; these two cases came from the removed conversation hook's suite, where they were the only ones on a kept
 * subject.
 */
import { RelationshipDidRecord } from '../../../src/modules/vrc/types/RelationshipDidRecord'

describe('RelationshipDidRecord tags, with the real record', () => {
  it('should have counterpartyConnectionDid in getTags()', () => {
    const record = new RelationshipDidRecord({
      id: 'test-id-1', // Provide explicit id to avoid uuid() call
      counterpartyConnectionDid: 'did:peer:1zTestTheirDid',
      myRelationshipDid: 'did:peer:0zMyRelDid',
      counterpartyRelationshipDid: 'did:peer:0zCounterpartyRelDid',
      connectionId: 'connection-123',
    })

    const tags = record.getTags()
    expect(tags.counterpartyConnectionDid).toBe('did:peer:1zTestTheirDid')
    expect(tags.counterpartyRelationshipDid).toBe('did:peer:0zCounterpartyRelDid')
  })

  it('should NOT have connectionId in getTags() - this proves why the original query failed', () => {
    const record = new RelationshipDidRecord({
      id: 'test-id-2', // Provide explicit id to avoid uuid() call
      counterpartyConnectionDid: 'did:peer:1zTestTheirDid',
      myRelationshipDid: 'did:peer:0zMyRelDid',
      connectionId: 'connection-123',
    })

    const tags = record.getTags()
    // connectionId is stored but NOT indexed as a tag
    expect(record.connectionId).toBe('connection-123')
    expect(tags).not.toHaveProperty('connectionId')
  })
})
