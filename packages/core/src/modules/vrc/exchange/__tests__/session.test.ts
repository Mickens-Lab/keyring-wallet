/**
 * @jest-environment node
 *
 * The exchange session facade (../session.ts), driven through the stores the exchange code moves (`vrcFlowStore`,
 * `lateStepStore`), with fake agents and a hand-moved clock. What it proves:
 *  1. Each of the five states, read as the exchange screen reads them: under way, waiting on the other phone after
 *     the stall timeout, a held step or the other phone's ready-check, confirmed, and the ways an exchange does not
 *     finish (declined, stopped, failed, and a stall, which is not final).
 *  2. `settled()` resolves once the exchange is over, and not on a stall; `stop()` ends it stopped and tells the other
 *     phone; `sessions()` lists the exchanges under way.
 *  3. Two agents in one process: each client sees only its own agent's connections, and answers only its own
 *     agent's proposals.
 *  4. The wrapped calls: `upgrade` passes `upgradeRelationship`'s result through, `consent` answers through
 *     `respondToRelationshipProposal`. Both are mocked here: the real ones run in exchangeSession.credo.test.ts.
 *
 * CONTROL: the first case fails with the mapping in ../session.ts broken (see the PR text for the run).
 */
import type { Agent } from '@credo-ts/core'

import { lateStepStore } from '../../lateStep'
import { vrcFlowStore } from '../../witnessStatusStore'
import { createExchangeClient, type ExchangeClient, type ExchangeClock, type ExchangeState } from '../session'

jest.mock('../../../trust-tasks/ceremony', () => ({
  respondToRelationshipProposal: jest.fn(async () => undefined),
  upgradeRelationship: jest.fn(),
  resumeInterruptedExchanges: jest.fn(async () => undefined),
}))

const ceremony = () =>
  jest.requireMock('../../../trust-tasks/ceremony') as {
    respondToRelationshipProposal: jest.Mock
    upgradeRelationship: jest.Mock
    resumeInterruptedExchanges: jest.Mock
  }

// ---- a clock moved by hand ---------------------------------------------------------------------------------------

function handClock(start = 1_000_000) {
  let now = start
  let nextId = 1
  const timers = new Map<number, { at: number; run: () => void }>()
  const clock: ExchangeClock = {
    now: () => now,
    setTimeout: (run, ms) => {
      const id = nextId++
      timers.set(id, { at: now + ms, run })
      return id
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number)
    },
  }
  /** Move the time on by `ms`, running each timer that falls due, in order, at its own time. */
  const advance = (ms: number) => {
    const until = now + ms
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      timers.delete(due[0])
      now = due[1].at
      due[1].run()
    }
    now = until
  }
  return { clock, advance }
}

// ---- fake agents ---------------------------------------------------------------------------------------------------

let ids = 0
/** A connection id no other case uses: the stores are process-wide. */
const newId = (name: string) => `${name}-${++ids}-${Math.random().toString(36).slice(2, 8)}`

/** An agent that holds the given connections, and records the basic messages it sends. */
function fakeAgent(connectionIds: string[]) {
  const records = new Map(
    connectionIds.map((id) => [
      id,
      { id, outOfBandId: `oob-${id}`, metadata: { get: () => null, set: () => undefined } },
    ])
  )
  const sent: { connectionId: string; content: string }[] = []
  const agent = {
    config: { logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() } },
    modules: {
      didcomm: {
        connections: {
          findById: async (id: string) => records.get(id) ?? null,
          update: async () => undefined,
        },
        basicMessages: {
          sendMessage: async (connectionId: string, content: string) => {
            sent.push({ connectionId, content })
          },
        },
      },
    },
  } as unknown as Agent
  return { agent, sent }
}

/** Let the client's look-ups (is this connection this agent's?) finish. */
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

const clients: ExchangeClient[] = []
const used: string[] = []

function client(agent: Agent, extra: Partial<Parameters<typeof createExchangeClient>[0]> = {}) {
  const made = createExchangeClient({ agent, ...extra })
  clients.push(made)
  return made
}

function connection(name: string): string {
  const id = newId(name)
  used.push(id)
  return id
}

afterEach(() => {
  for (const made of clients.splice(0)) made.shutdown()
  for (const id of used.splice(0)) vrcFlowStore.clearFlow(id)
  lateStepStore.reset()
  jest.clearAllMocks()
})

/** The session on `connectionId`, once the client has picked it up. */
async function sessionOn(exchange: ExchangeClient, connectionId: string) {
  await flush()
  const session = exchange.sessions().find((s) => s.connectionId === connectionId)
  if (!session) throw new Error(`no session on ${connectionId}`)
  return session
}

// ---- the cases -----------------------------------------------------------------------------------------------------

describe('the exchange session facade', () => {
  test('1. maps each of the five states as the exchange screen reads them', async () => {
    const { clock, advance } = handClock()
    const working = connection('working')
    const waiting = connection('waiting')
    const held = connection('held')
    const done = connection('done')
    const declined = connection('declined')
    const { agent } = fakeAgent([working, waiting, held, done, declined])
    const exchange = client(agent, { clock })
    const seen: Record<string, ExchangeState[]> = {}
    exchange.on('session', (session) => {
      seen[session.connectionId] = [session.state]
      session.on('state', (state) => seen[session.connectionId].push(state))
    })

    // A wait on the other phone: under way until the stall timeout, then waiting for them (not a failure).
    vrcFlowStore.setStatus(waiting, 'proposed')
    const waitingSession = await sessionOn(exchange, waiting)
    expect(waitingSession.state).toBe('inProgress')
    advance(59_999)
    expect(waitingSession.state).toBe('inProgress')
    advance(1)
    expect(waitingSession.state).toBe('waitingForThem')
    expect(waitingSession.error).toBeUndefined()

    // Under way: this phone's own step (its stall timeout is not reached in this case).
    vrcFlowStore.setStatus(working, 'connecting')
    vrcFlowStore.setStatus(working, 'preparing-offer')
    expect((await sessionOn(exchange, working)).state).toBe('inProgress')

    // A step that came late, held for both people: the hold alone starts the session.
    lateStepStore.hold({ connectionId: held, reason: 'accepted', waitedMs: 11 * 60_000 })
    expect((await sessionOn(exchange, held)).state).toBe('theyWantToFinish')

    // Both credentials crossed: confirmed.
    vrcFlowStore.setStatus(done, 'connecting')
    const doneSession = await sessionOn(exchange, done)
    vrcFlowStore.setStatus(done, 'preparing-offer')
    vrcFlowStore.setStatus(done, 'offer-sent')
    vrcFlowStore.setStatus(done, 'offer-received')
    expect(doneSession.state).toBe('confirmed')

    // Declined: did not finish, and says why.
    vrcFlowStore.setStatus(declined, 'proposed')
    const declinedSession = await sessionOn(exchange, declined)
    vrcFlowStore.clearFlow(declined, 'declined')
    expect(declinedSession.state).toBe('didNotFinish')
    expect(declinedSession.error).toBe('declined')

    expect(seen[working]).toEqual(['inProgress'])
    expect(seen[waiting]).toEqual(['inProgress', 'waitingForThem'])
    expect(seen[held]).toEqual(['theyWantToFinish'])
    expect(seen[done]).toEqual(['inProgress', 'confirmed'])
    expect(seen[declined]).toEqual(['inProgress', 'didNotFinish'])
  })

  test("the other phone's ready-check is theirs to finish too, and answering it goes to that phone", async () => {
    const asked = connection('asked')
    const { agent, sent } = fakeAgent([asked])
    const exchange = client(agent)
    lateStepStore.setPeerCheck({ connectionId: asked, checkId: 'rc-1', waitedMs: 12 * 60_000, receivedAt: 0 })
    const session = await sessionOn(exchange, asked)
    expect(session.state).toBe('theyWantToFinish')

    await session.answerReady(false)
    expect(sent).toEqual([
      { connectionId: asked, content: JSON.stringify({ type: 'vrc-ready', checkId: 'rc-1', ready: false }) },
    ])
    expect(session.state).toBe('inProgress')
  })

  test('the other ways it does not finish: stopped, failed, and a stall, which is not final', async () => {
    const { clock, advance } = handClock()
    const stopped = connection('stopped')
    const failed = connection('failed')
    const stalled = connection('stalled')
    const { agent } = fakeAgent([stopped, failed, stalled])
    const exchange = client(agent, { clock })

    vrcFlowStore.setStatus(stopped, 'proposed')
    const stoppedSession = await sessionOn(exchange, stopped)
    vrcFlowStore.clearFlow(stopped, 'cancelled')
    expect([stoppedSession.state, stoppedSession.error]).toEqual(['didNotFinish', 'stopped'])

    vrcFlowStore.setStatus(failed, 'preparing-offer')
    const failedSession = await sessionOn(exchange, failed)
    vrcFlowStore.clearFlow(failed, 'error')
    expect([failedSession.state, failedSession.error]).toEqual(['didNotFinish', 'failed'])

    // Our own step stalls: did not finish, timed out. The exchange is still on record, and can still finish.
    vrcFlowStore.setStatus(stalled, 'preparing-offer')
    const stalledSession = await sessionOn(exchange, stalled)
    let outcome: unknown
    void stalledSession.settled().then((o) => (outcome = o))
    advance(60_000)
    expect([stalledSession.state, stalledSession.error]).toEqual(['didNotFinish', 'timeout'])
    await flush()
    expect(outcome).toBeUndefined()
    expect(exchange.sessions()).toContain(stalledSession)

    vrcFlowStore.setStatus(stalled, 'offer-sent')
    vrcFlowStore.setStatus(stalled, 'offer-received')
    expect(stalledSession.state).toBe('confirmed')
    await flush()
    expect(outcome).toEqual({ state: 'confirmed' })
  })

  test('settled() resolves with the outcome, and a session that is over leaves sessions()', async () => {
    const one = connection('one')
    const two = connection('two')
    const { agent } = fakeAgent([one, two])
    const exchange = client(agent)

    vrcFlowStore.setStatus(one, 'connecting')
    vrcFlowStore.setStatus(two, 'proposed')
    const first = await sessionOn(exchange, one)
    const second = await sessionOn(exchange, two)
    expect(exchange.sessions()).toEqual([first, second])

    const firstSettled = first.settled()
    vrcFlowStore.setStatus(one, 'offer-sent')
    vrcFlowStore.setStatus(one, 'offer-received')
    await expect(firstSettled).resolves.toEqual({ state: 'confirmed' })
    // Asked again once it is over: the same outcome.
    await expect(first.settled()).resolves.toEqual({ state: 'confirmed' })
    expect(exchange.sessions()).toEqual([second])

    // A later change to the finished record (its contact card landing) starts no new session.
    vrcFlowStore.markRcardReceiveComplete(one)
    await flush()
    expect(exchange.sessions()).toEqual([second])

    vrcFlowStore.clearFlow(two, 'declined')
    await expect(second.settled()).resolves.toEqual({ state: 'didNotFinish', error: 'declined' })
    expect(exchange.sessions()).toEqual([])
  })

  test('stop() ends the exchange stopped and tells the other phone', async () => {
    const id = connection('stop')
    const { agent, sent } = fakeAgent([id])
    const exchange = client(agent)
    vrcFlowStore.setStatus(id, 'proposed')
    const session = await sessionOn(exchange, id)

    await session.stop()

    expect(sent).toEqual([{ connectionId: id, content: JSON.stringify({ type: 'vrc-stop' }) }])
    expect(vrcFlowStore.flowEndedWith(id)).toBe('cancelled')
    await expect(session.settled()).resolves.toEqual({ state: 'didNotFinish', error: 'stopped' })
    expect(exchange.sessions()).toEqual([])
  })

  test("two agents in one process: each client sees only its own agent's sessions", async () => {
    const aliceConnection = connection('alice')
    const bobConnection = connection('bob')
    const alice = client(fakeAgent([aliceConnection]).agent)
    const bob = client(fakeAgent([bobConnection]).agent)
    const told = { alice: [] as string[], bob: [] as string[] }
    alice.on('session', (s) => told.alice.push(s.connectionId))
    bob.on('session', (s) => told.bob.push(s.connectionId))

    vrcFlowStore.setStatus(aliceConnection, 'connecting')
    vrcFlowStore.setStatus(bobConnection, 'connecting')
    await flush()

    expect(alice.sessions().map((s) => s.connectionId)).toEqual([aliceConnection])
    expect(bob.sessions().map((s) => s.connectionId)).toEqual([bobConnection])
    expect(told).toEqual({ alice: [aliceConnection], bob: [bobConnection] })
    expect(alice.sessions()[0].outOfBandId).toBe(`oob-${aliceConnection}`)

    // Bob's exchange ending does not touch Alice's.
    vrcFlowStore.clearFlow(bobConnection, 'declined')
    expect(bob.sessions()).toEqual([])
    expect(alice.sessions()[0].state).toBe('inProgress')
  })

  test("consent answers only its own agent's proposals, through respondToRelationshipProposal", async () => {
    const aliceConnection = connection('alice')
    const bobConnection = connection('bob')
    const aliceAgent = fakeAgent([aliceConnection]).agent
    const bobAgent = fakeAgent([bobConnection]).agent
    const asked: string[] = []
    client(aliceAgent, {
      consent: (proposal) => {
        asked.push(`alice:${proposal.connectionId}:${proposal.counterpartyLabel}`)
        return true
      },
    })
    client(bobAgent, {
      consent: async (proposal) => {
        asked.push(`bob:${proposal.connectionId}:${proposal.upgrade}`)
        return false
      },
    })

    vrcFlowStore.setProposalPrompt({ connectionId: aliceConnection, exchangeId: 'ex-a', counterpartyLabel: 'Bob' })
    vrcFlowStore.setProposalPrompt({
      connectionId: bobConnection,
      exchangeId: 'ex-b',
      counterpartyLabel: 'Alice',
      upgrade: 'witness',
    })
    // A proposal to a shared-connect code has no connection: neither client answers it.
    vrcFlowStore.setProposalPrompt({
      connectionId: 'enc:code-1',
      exchangeId: 'ex-c',
      counterpartyLabel: '',
      sharedConnect: { didShort: 'did:x…' },
    })
    await flush()

    expect(asked.sort()).toEqual([`alice:${aliceConnection}:Bob`, `bob:${bobConnection}:witness`])
    expect(ceremony().respondToRelationshipProposal.mock.calls).toEqual(
      expect.arrayContaining([
        [aliceAgent, aliceConnection, true],
        [bobAgent, bobConnection, false],
      ])
    )
    expect(ceremony().respondToRelationshipProposal).toHaveBeenCalledTimes(2)
    for (const id of [aliceConnection, bobConnection, 'enc:code-1']) vrcFlowStore.clearProposalPrompt(id)
  })

  test("upgrade passes upgradeRelationship's result through, with the session when it was sent", async () => {
    const id = connection('upgrade')
    const { agent } = fakeAgent([id])
    const exchange = client(agent)

    ceremony().upgradeRelationship.mockResolvedValueOnce({ kind: 'peerUnsupported' })
    await expect(exchange.upgrade(id)).resolves.toEqual({ kind: 'peerUnsupported' })
    expect(ceremony().upgradeRelationship).toHaveBeenLastCalledWith(agent, id, { witnessed: false })
    expect(exchange.sessions()).toEqual([])

    ceremony().upgradeRelationship.mockImplementationOnce(async () => {
      vrcFlowStore.setDialect(id, 'trust-tasks')
      vrcFlowStore.setStatus(id, 'proposed', true)
      return { kind: 'sent', exchangeId: 'ex-1' }
    })
    const result = await exchange.upgrade(id, { witnessed: true })
    expect(ceremony().upgradeRelationship).toHaveBeenLastCalledWith(agent, id, { witnessed: true })
    if (result.kind !== 'sent') throw new Error(`expected sent, got ${result.kind}`)
    expect(result.exchangeId).toBe('ex-1')
    expect(result.session.connectionId).toBe(id)
    expect(result.session.dialect).toBe('trustTask')
    expect(result.session.state).toBe('inProgress')
    await flush()
    expect(exchange.sessions()).toEqual([result.session])

    await exchange.resume()
    expect(ceremony().resumeInterruptedExchanges).toHaveBeenCalledWith(agent)
  })

  test('the dialect is the store’s: legacy until the Trust Task exchange marks the flow', async () => {
    const id = connection('dialect')
    const exchange = client(fakeAgent([id]).agent)
    vrcFlowStore.setStatus(id, 'connecting')
    const session = await sessionOn(exchange, id)
    expect(session.dialect).toBe('legacy')
    vrcFlowStore.setDialect(id, 'trust-tasks')
    expect(session.dialect).toBe('trustTask')
  })

  test('a listener that throws does not throw into the exchange code; shutdown stops the sessions', async () => {
    const id = connection('throws')
    const { agent } = fakeAgent([id])
    const exchange = client(agent)
    exchange.on('session', (session) =>
      session.on('state', () => {
        throw new Error('a host bug')
      })
    )
    vrcFlowStore.setStatus(id, 'proposed')
    const session = await sessionOn(exchange, id)
    expect(() => vrcFlowStore.clearFlow(id, 'error')).not.toThrow()
    expect(session.state).toBe('didNotFinish')
    expect(agent.config.logger.warn).toHaveBeenCalledWith(expect.stringContaining('a host bug'))

    const other = connection('pending')
    const { agent: otherAgent } = fakeAgent([other])
    const second = client(otherAgent)
    vrcFlowStore.setStatus(other, 'proposed')
    const pending = (await sessionOn(second, other)).settled()
    second.shutdown()
    await expect(pending).rejects.toThrow('This exchange client was shut down')
    expect(second.sessions()).toEqual([])
    await expect(second.invite()).rejects.toThrow('This exchange client was shut down')
    vrcFlowStore.setStatus(other, 'connecting')
    await flush()
    expect(second.sessions()).toEqual([])
  })
})
