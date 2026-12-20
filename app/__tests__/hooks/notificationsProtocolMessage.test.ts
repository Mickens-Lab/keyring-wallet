/**
 * What counts as protocol traffic carried as a basic message, by the
 * framework's one predicate as the app imports it. The home-screen
 * notification cards used it to leave such traffic out; they no longer read
 * basic messages at all. The framework still tells the two apart with it: a
 * plain message from a person is deleted as it is stored, and protocol traffic
 * is kept.
 */
import { isProtocolMessage } from '@bifold/core'

describe('what counts as protocol traffic', () => {
  it('the relationship-DID announcement a new contact sends', () => {
    expect(isProtocolMessage('This is my relationship DID: vrc:relationshipDid:did:peer:2.abc vrc:rceVersion:4')).toBe(
      true
    )
  })

  it('a JSON protocol message, as before', () => {
    expect(isProtocolMessage('{"@type":"https://didcomm.org/x"}')).toBe(true)
  })

  it('a message from a person', () => {
    expect(isProtocolMessage('See you at 6')).toBe(false)
  })
})
