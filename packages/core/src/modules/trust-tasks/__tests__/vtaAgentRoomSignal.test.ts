/**
 * A room's change signal (`rooms/keys/changed/0.1`) and the notice that a read marker moved
 * (`rooms/keys/read-marker/moved/0.1`) are documents an agent pushes of its own accord. This app has no rooms: nothing
 * hears either, neither is kept as a request for this phone's decision, and neither is taken as a task's answer.
 */
import { UNSOLICITED, VTA_TASK } from '../module/VtaClient'
import { VtaAgentController, keepManagerMessage } from '../module/vtaAgent'

const pushed = (body: Record<string, unknown>) => ({
  id: 'urn:uuid:pushed',
  type: 'https://trusttasks.org/binding/didcomm/v2',
  from: 'did:webvh:agent',
  body,
})
const CHANGED = { roomId: 'did:webvh:room:a', member: 'did:key:me', host: 'did:webvh:host', latestVersion: 4 }
const MOVED = { roomId: 'did:webvh:room:a', member: 'did:key:me', readMarker: { version: 9 } }
const CONSENT_REQUEST = {
  id: 'req-1',
  type: VTA_TASK.consentRequest,
  payload: {
    challenge: 'c'.repeat(32),
    taskType: 'https://trusttasks.org/spec/vault/credentials/present/0.1',
    payloadDigest: 'zQmDigestDigestDigestDigest',
    requester: 'did:peer:2.a-phone',
    approverSet: 'a-set',
    minApprovals: 1,
    expiresAt: '2099-01-01T00:00:00Z',
  },
}
const inbound = (vta: VtaAgentController, message: unknown) =>
  (vta as unknown as { inbound(m: unknown): void }).inbound(message)

describe.each([
  ["a room's change signal", VTA_TASK.roomsKeysChanged, CHANGED],
  ['the notice that a read marker moved', VTA_TASK.roomsKeysReadMarkerMoved, MOVED],
])('%s, pushed by the agent', (_what, type, payload) => {
  it('is kept as nothing (control: a consent request is kept as a request to decide)', () => {
    expect(keepManagerMessage(pushed({ type, payload }) as never, Date.now())).toBeUndefined()
    expect(keepManagerMessage(pushed(CONSENT_REQUEST) as never, Date.now())).toMatchObject({
      approval: { id: 'req-1', status: 'pending' },
    })
  })

  it('arriving, is not listed as an approval, whatever its payload', () => {
    const vta = new VtaAgentController()
    for (const sent of [payload, 'room:a', null]) {
      expect(() => inbound(vta, pushed({ type, payload: sent }))).not.toThrow()
    }
    expect((vta as unknown as { state: { approvals: unknown[] } }).state.approvals).toEqual([])
  })

  it('is never the answer to a task this client asked', () => {
    expect(UNSOLICITED.has(type)).toBe(true)
  })
})
