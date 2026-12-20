import { hidesText } from '../../../src/components/chat/disappearing'

describe("whether a message's text stays inside its chat", () => {
  const on = { expiresIn: 3600, version: 1, eventId: 'e', setBy: 'received' as const }
  const off = { ...on, expiresIn: 0, version: 2 }

  test('shown only when certain: no timer on the chat, none on the message', () => {
    expect(hidesText(null, undefined)).toBe(false)
    expect(hidesText(off, undefined)).toBe(false)
  })

  test('hidden while the chat has a timer on', () => {
    expect(hidesText(on, undefined)).toBe(true)
  })

  test('hidden for a message sent with a timer, though the chat has since turned it off', () => {
    expect(hidesText(off, 3600)).toBe(true)
    expect(hidesText(null, 3600)).toBe(true)
  })

  test("hidden while the chat's timer is not known yet", () => {
    expect(hidesText(undefined, undefined)).toBe(true)
  })
})
