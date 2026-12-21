/**
 * Whether a basic message's content is protocol traffic rather than words from
 * a person: a JSON payload with a type, or the plain-text relationship-DID
 * announcement ("This is my relationship DID: vrc:relationshipDid:…
 * vrc:rceVersion:N") and other `vrc:` pings. Protocol traffic is kept; a plain
 * message from a person is deleted as it is stored (modules/agent-chat/noPersonChat.ts),
 * and this one predicate tells the two apart.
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
