/**
 * A task to a community goes as the identity the phone joined it with. With none, or with one whose keys are not on
 * the phone yet, nothing is asked of the community, and the refusal is named so the screens say what happened: the
 * session would otherwise fail at its sign-in and be read as a community that didn't answer. Where the identity's own
 * session is open the task goes over it; otherwise over the shared session, held as that identity.
 */
const mockHolding = jest.fn(async (..._a: unknown[]) => 'asked the shared way')
const mockTaskAs = jest.fn(async (..._a: unknown[]): Promise<unknown> => 'asked its own way')
const mockTask = jest.fn(async (..._a: unknown[]) => 'the task itself')
let mockOwnOpen = false
let mockPersona: Record<string, unknown> | undefined
jest.mock('../module/VtiIdentityStore', () => ({
  GenericRecordsIdentityStore: class {
    async getPersona() {
      return mockPersona
    }
    async listPersonas() {
      return mockPersona ? [mockPersona] : []
    }
    async setPersona() {
      return undefined
    }
  },
}))
jest.mock('../module/VtiCommunityStore', () => ({
  ...jest.requireActual('../module/VtiCommunityStore'),
  GenericRecordsCommunityStore: class {
    async listMemberships() {
      return []
    }
  },
}))
jest.mock('../module/vtiAgent', () => {
  class VtiNoOwnSession extends Error {}
  return {
    VtiNoOwnSession,
    vtiAgent: {
      holding: (...a: unknown[]) => mockHolding(...a),
      communityTask: (...a: unknown[]) => mockTask(...a),
      communityTaskAs: (...a: unknown[]) => mockTaskAs(...a),
      ownSessionOpen: () => mockOwnOpen,
    },
  }
})
jest.mock('../module/vtiTsp', () => ({ GenericRecordsTspPeerRevisionStore: class {} }))

import { createCommunityTaskAsMember } from '../module/communityTaskAsMember'
import { SESSIONS_PER_IDENTITY } from '../module/sessionsPerIdentitySwitch'
import { VtiNoOwnSession } from '../module/vtiAgent'

const agent = { config: { logger: { warn: jest.fn(), info: jest.fn() } } } as never
const COMMUNITY = 'did:webvh:c:test-vtc'
const TYPE = 'https://trusttasks.org/spec/vtc/badges/mine/list/0.1'
const PAYLOAD = { a: 1 }
const persona = (kmsKeyIds?: Record<string, string>) => ({
  did: 'did:webvh:p:airport',
  communityDid: COMMUNITY,
  vtaDid: 'did:webvh:a:agent',
  vtaKeyIds: { signing: 's', keyAgreement: 'k' },
  ...(kmsKeyIds ? { kmsKeyIds } : {}),
})
const both = () => persona({ keyAgreement: 'vta-copy:k', signing: 'vta-copy:s' })
const ask = () =>
  createCommunityTaskAsMember(agent, { mediatorDid: 'did:peer:lab', reason: 'badges' })(COMMUNITY, TYPE, PAYLOAD)

const was = { ...SESSIONS_PER_IDENTITY }
beforeEach(() => {
  jest.clearAllMocks()
  mockPersona = undefined
  mockOwnOpen = false
  Object.assign(SESSIONS_PER_IDENTITY, { on: true, remoteOff: false })
})
afterAll(() => Object.assign(SESSIONS_PER_IDENTITY, was))

describe('a task to a community, as the identity the phone joined it with', () => {
  it('no identity for the community: refuses by name, and opens no session', async () => {
    await expect(ask()).rejects.toMatchObject({ name: 'VtiNoIdentity' })
    expect(mockHolding).not.toHaveBeenCalled()
    expect(mockTaskAs).not.toHaveBeenCalled()
  })

  it('an identity whose keys are not on the phone yet: refuses by name, and opens no session', async () => {
    mockPersona = persona()
    await expect(ask()).rejects.toMatchObject({ name: 'VtiKeysNotHeld' })
    expect(mockHolding).not.toHaveBeenCalled()
    expect(mockTaskAs).not.toHaveBeenCalled()
  })

  // A session needs only the key-agreement copy; without a signing one it still reads over DIDComm.
  it('an identity with its key-agreement copy only: asks (control)', async () => {
    mockPersona = persona({ keyAgreement: 'vta-copy:k' })
    await expect(ask()).resolves.toBe('asked the shared way')
  })

  it('no own session open: the shared session, held as that identity, for the reason given, never as a poll', async () => {
    mockPersona = both()
    await expect(ask()).resolves.toBe('asked the shared way')
    expect(mockTaskAs).not.toHaveBeenCalled()
    const [heldBy, mediator, as, run, how] = mockHolding.mock.calls[0] as [unknown, string, unknown, () => unknown, any]
    expect(heldBy).toBe(agent)
    expect(mediator).toBe('did:peer:lab')
    expect(as).toBe(mockPersona)
    expect(how).toMatchObject({ reason: 'badges', background: false })
    // What runs while it is held is this task, to this community.
    await run()
    expect(mockTask).toHaveBeenCalledWith(COMMUNITY, TYPE, PAYLOAD)
  })

  it("the identity's own session open: the task goes over it, and the shared session is not held", async () => {
    mockPersona = both()
    mockOwnOpen = true
    await expect(ask()).resolves.toBe('asked its own way')
    expect(mockTaskAs).toHaveBeenCalledWith(mockPersona, COMMUNITY, TYPE, PAYLOAD)
    expect(mockHolding).not.toHaveBeenCalled()
  })

  it('own session open but sessions per identity off: the shared way (control for the row above)', async () => {
    mockPersona = both()
    mockOwnOpen = true
    SESSIONS_PER_IDENTITY.on = false
    await expect(ask()).resolves.toBe('asked the shared way')
    expect(mockTaskAs).not.toHaveBeenCalled()
  })

  it('an own session that turned out not to be open falls back to the shared one; any other failure is passed on', async () => {
    mockPersona = both()
    mockOwnOpen = true
    mockTaskAs.mockRejectedValueOnce(new VtiNoOwnSession('not open'))
    await expect(ask()).resolves.toBe('asked the shared way')

    mockHolding.mockClear()
    mockTaskAs.mockRejectedValueOnce(new Error('refused'))
    await expect(ask()).rejects.toThrow('refused')
    expect(mockHolding).not.toHaveBeenCalled()
  })
})
