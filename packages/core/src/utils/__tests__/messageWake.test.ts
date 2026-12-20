/**
 * A tapped message notification resolved after the tap (utils/messageWake.ts):
 * what it opens, in what order, which stored message ends its wait, and that a
 * person who has moved on by then stays where they are.
 */
import { RepositoryEventTypes } from '@credo-ts/core'

import { addExcludedNotificationConnectionId, clearExcludedNotificationConnectionIds } from '../../hooks/notifications'
import type { ChatEventRecord } from '../../modules/chat/records/ChatEventRecord'
import {
  appMessageWakeDeps,
  messageWakeFetching,
  messageWakeHold,
  nextReceivedMessage,
  openMessageWake,
  type MessageWakeDeps,
  type MessagesListFocus,
} from '../messageWake'

jest.mock('@bifold/credo-tsp-adapter', () => ({}))

/** A stored keyring/chat event, as the chat repository returns one. */
const chatEvent = (
  connectionId: string,
  at: string,
  opts: { seen?: boolean; role?: 'received' | 'sent'; eventType?: string; type?: string } = {}
) =>
  ({
    type: opts.type ?? 'ChatEventRecord',
    connectionId,
    role: opts.role ?? 'received',
    eventType: opts.eventType ?? 'message',
    createdAt: new Date(at),
    metadata: { get: (key: string) => (key === '_keyring/chatSeen' && opts.seen ? { at } : undefined) },
  }) as unknown as ChatEventRecord

/**
 * The message a tap waits for (nextReceivedMessage): a chat event as it is stored, read by the rule an agent's
 * unread count uses. Only an agent's chat stores chat events; a plain message from a person is not waited for.
 */
describe('which stored message ends the wait', () => {
  afterEach(() => clearExcludedNotificationConnectionIds())

  /** An agent whose record store says what it saved, as Credo's event bus does. */
  const store = () => {
    const listeners = new Set<(event: unknown) => void>()
    const types: string[] = []
    const agent = {
      events: {
        observable: (type: string) => ({
          subscribe: (listener: (event: unknown) => void) => {
            types.push(type)
            listeners.add(listener)
            return { unsubscribe: () => listeners.delete(listener) }
          },
        }),
      },
    }
    return {
      agent: agent as never,
      types,
      listening: () => listeners.size,
      save: (record: unknown) => listeners.forEach((listener) => listener({ payload: { record } })),
    }
  }
  /** Whether the wait has ended, once anything already resolved has had its turn. */
  const ended = async (arrived: Promise<void>) => {
    let done = false
    void arrived.then(() => (done = true))
    await new Promise((resolve) => setImmediate(resolve))
    return done
  }

  it('a received message not yet seen ends it, heard from the record store alone', async () => {
    const { agent, types, save } = store()
    const next = nextReceivedMessage(agent)
    // One listener, for stored records: no BasicMessage event is listened to.
    expect(types).toEqual([RepositoryEventTypes.RecordSaved])
    expect(await ended(next.arrived)).toBe(false)
    save(chatEvent('cal', '2026-10-20T10:01:00Z'))
    expect(await ended(next.arrived)).toBe(true)
  })

  it('a seen message, a reaction, one this phone sent or a record of another kind does not', async () => {
    const { agent, save } = store()
    const next = nextReceivedMessage(agent)
    save(chatEvent('dee', '2026-10-20T10:02:00Z', { seen: true }))
    save(chatEvent('eve', '2026-10-20T10:03:00Z', { eventType: 'reaction' }))
    save(chatEvent('fay', '2026-10-20T10:04:00Z', { role: 'sent' }))
    save(chatEvent('gil', '2026-10-20T10:05:00Z', { type: 'BasicMessageRecord' }))
    save(undefined)
    expect(await ended(next.arrived)).toBe(false)
    // CONTROL: the same wait ends on a message that is unread.
    save(chatEvent('cal', '2026-10-20T10:06:00Z'))
    expect(await ended(next.arrived)).toBe(true)
  })

  it('a message on a connection left out of notifications does not', async () => {
    addExcludedNotificationConnectionId('cal')
    const { agent, save } = store()
    const next = nextReceivedMessage(agent)
    save(chatEvent('cal', '2026-10-20T10:05:00Z'))
    expect(await ended(next.arrived)).toBe(false)
    // CONTROL: one on any other connection does.
    save(chatEvent('bob', '2026-10-20T10:06:00Z'))
    expect(await ended(next.arrived)).toBe(true)
  })

  it('cancel stops listening', () => {
    const { agent, listening } = store()
    const next = nextReceivedMessage(agent)
    expect(listening()).toBe(1)
    next.cancel()
    expect(listening()).toBe(0)
  })
})

describe('resolving a tap', () => {
  /** The Messages list's report of its own focus, driven by the test. */
  const listFocus = (initially = true) => {
    let focused = initially
    let blurs = 0
    const listeners = new Set<() => void>()
    const notify = () => listeners.forEach((l) => l())
    const focus: MessagesListFocus = {
      focused: () => focused,
      blurs: () => blurs,
      subscribe: (l) => {
        listeners.add(l)
        return () => {
          listeners.delete(l)
        }
      },
    }
    return {
      focus,
      take: () => {
        focused = true
        notify()
      },
      leave: () => {
        focused = false
        blurs += 1
        notify()
      },
    }
  }

  const deps = (over: Partial<MessageWakeDeps> = {}, list = listFocus()) => {
    const calls: string[] = []
    let arrive: () => void = () => undefined
    const d: MessageWakeDeps = {
      openList: jest.fn(() => calls.push('list')),
      pickUpNow: jest.fn(async () => {
        calls.push('pickup')
      }),
      nextMessage: jest.fn(() => ({ arrived: new Promise<void>((resolve) => (arrive = resolve)), cancel: jest.fn() })),
      openChat: jest.fn((id: string) => calls.push(`chat:${id}`)),
      listFocus: list.focus,
      sleep: async () => undefined,
      graceMs: 0,
      ...over,
    }
    return { d, calls, list, move: () => list.leave(), arrive: () => arrive() }
  }

  it('shows the list first, then picks up; with nothing waiting it stays on the list and opens nothing', async () => {
    const { d, calls } = deps()
    await expect(openMessageWake(d)).resolves.toBe('list')
    expect(calls).toEqual(['list', 'pickup'])
    expect(d.openChat).not.toHaveBeenCalled()
  })

  it('says it is fetching while it does, and stops saying so after', async () => {
    const seen: boolean[] = []
    const unsubscribe = messageWakeFetching.subscribe(() => seen.push(messageWakeFetching.get()))
    const { d } = deps()
    await openMessageWake(d)
    unsubscribe()
    expect(seen).toEqual([true, false])
    expect(messageWakeFetching.get()).toBe(false)
  })

  /** Someone answering one of this phone's invitations, driven by the test. */
  const invitations = () => {
    let answer: () => void = () => undefined
    let latest: string | undefined
    return {
      nextConnection: jest.fn(() => ({
        arrived: new Promise<void>((resolve) => (answer = resolve)),
        latest: () => latest,
        cancel: jest.fn(),
      })),
      answer: (connectionId: string) => {
        latest = connectionId
        answer()
      },
    }
  }

  describe('with a relationship exchange in play (a shared link opened later)', () => {
    it('a proposal waiting for consent: stays on the list for the consent sheet, opens nothing', async () => {
      const { d, calls } = deps({ consentPending: () => true })
      await expect(openMessageWake(d)).resolves.toBe('consent')
      expect(calls).toEqual(['list', 'pickup'])
    })

    it('an exchange signing or witnessing on this phone: pushes nothing over it', async () => {
      const { d, calls } = deps({ exchangeWorking: () => true })
      await expect(openMessageWake(d)).resolves.toBe('exchange')
      expect(calls).toEqual(['list', 'pickup'])
    })

    it('someone answers an invitation: the exchange with them opens at once, without waiting for the pickup', async () => {
      const invites = invitations()
      const handle = deps({ nextConnection: invites.nextConnection })
      handle.d.pickUpNow = jest.fn(() => {
        invites.answer('new-contact')
        return new Promise<void>(() => undefined)
      })
      await expect(openMessageWake(handle.d)).resolves.toBe('newContact')
      expect(handle.d.openChat).toHaveBeenCalledWith('new-contact')
    })

    it('the connection it opened for a new contact gets no toast', async () => {
      const invites = invitations()
      const handle = deps({ nextConnection: invites.nextConnection })
      let releasedWith: string | undefined = 'not released'
      handle.d.pickUpNow = jest.fn(async () => {
        messageWakeHold.after((opened) => (releasedWith = opened))
        invites.answer('new-contact')
      })
      await openMessageWake(handle.d)
      expect(releasedWith).toBe('new-contact')
    })

    it('their proposal arriving with the answer: consent comes first, nothing is pushed over it', async () => {
      const invites = invitations()
      let consent = false
      const handle = deps({ nextConnection: invites.nextConnection, consentPending: () => consent })
      handle.d.pickUpNow = jest.fn(async () => {
        invites.answer('new-contact')
        consent = true
      })
      await expect(openMessageWake(handle.d)).resolves.toBe('consent')
      expect(handle.d.openChat).not.toHaveBeenCalled()
    })

    it('a person who moved on is still not moved, whatever arrived', async () => {
      const invites = invitations()
      const handle = deps({ nextConnection: invites.nextConnection, consentPending: () => true })
      handle.d.pickUpNow = jest.fn(async () => {
        invites.answer('new-contact')
        handle.move()
      })
      await expect(openMessageWake(handle.d)).resolves.toBe('moved')
      expect(handle.d.openChat).not.toHaveBeenCalled()
    })

    it('stops listening for answers once the tap is resolved', async () => {
      const invites = invitations()
      const { d } = deps({ nextConnection: invites.nextConnection })
      await openMessageWake(d)
      const listening = invites.nextConnection.mock.results[0].value
      expect(listening.cancel).toHaveBeenCalled()
    })
  })

  describe('with a continuity question ("Is this you?") waiting', () => {
    it("opens the asker's connection", async () => {
      const { d, calls } = deps({ continuityPending: () => 'alice' })
      await expect(openMessageWake(d)).resolves.toBe('continuity')
      expect(calls).toEqual(['list', 'pickup', 'chat:alice'])
    })

    it("the question arriving during the pickup ends the wait at once and opens the asker's connection", async () => {
      let ask: () => void = () => undefined
      let waiting: string | undefined
      const handle = deps({
        nextContinuityPrompt: jest.fn(() => ({
          arrived: new Promise<void>((resolve) => (ask = resolve)),
          cancel: jest.fn(),
        })),
        continuityPending: () => waiting,
      })
      handle.d.pickUpNow = jest.fn(() => {
        waiting = 'alice'
        ask()
        return new Promise<void>(() => undefined)
      })
      await expect(openMessageWake(handle.d)).resolves.toBe('continuity')
      expect(handle.d.openChat).toHaveBeenCalledWith('alice')
    })

    it('a proposal waiting for consent still comes first', async () => {
      const { d, calls } = deps({ consentPending: () => true, continuityPending: () => 'alice' })
      await expect(openMessageWake(d)).resolves.toBe('consent')
      expect(calls).toEqual(['list', 'pickup'])
    })
  })

  describe('with a "Confirm it\'s you" request waiting (it has no message of its own)', () => {
    it("opens the asker's connection", async () => {
      const { d, calls } = deps({ confirmPending: () => 'sam' })
      await expect(openMessageWake(d)).resolves.toBe('confirm')
      expect(calls).toEqual(['list', 'pickup', 'chat:sam'])
    })

    it("the request arriving during the pickup ends the wait at once and opens the asker's connection", async () => {
      let ask: () => void = () => undefined
      let waiting: string | undefined
      const cancel = jest.fn()
      const handle = deps({
        nextConfirmPrompt: jest.fn(() => ({ arrived: new Promise<void>((resolve) => (ask = resolve)), cancel })),
        confirmPending: () => waiting,
      })
      handle.d.pickUpNow = jest.fn(() => {
        waiting = 'sam'
        ask()
        return new Promise<void>(() => undefined)
      })
      await expect(openMessageWake(handle.d)).resolves.toBe('confirm')
      expect(handle.d.openChat).toHaveBeenCalledWith('sam')
      // It stops listening once the tap is resolved.
      expect(cancel).toHaveBeenCalled()
    })

    it('a proposal waiting for consent, and a continuity question, still come first', async () => {
      const consent = deps({ consentPending: () => true, confirmPending: () => 'sam' })
      await expect(openMessageWake(consent.d)).resolves.toBe('consent')
      const continuity = deps({ continuityPending: () => 'alice', confirmPending: () => 'sam' })
      await expect(openMessageWake(continuity.d)).resolves.toBe('continuity')
      expect(continuity.calls).toEqual(['list', 'pickup', 'chat:alice'])
    })

    it('none waiting: it stays on the list and opens nothing (control for the rows above)', async () => {
      const { d, calls } = deps({ confirmPending: () => undefined })
      await expect(openMessageWake(d)).resolves.toBe('list')
      expect(calls).toEqual(['list', 'pickup'])
    })
  })

  /**
   * This app has no conversation with a person, so a tap opens only the contact who asks something of this phone or
   * has just answered an invitation, and otherwise stays on the list. What is opened is opened through the one
   * `openChat` the wiring is given (`openContact`).
   */
  describe("wired as the app wires it: a connection opened by the caller's openContact", () => {
    it('the wiring itself: Contacts as the list, the given openContact to open with, and no rule for a newest unread chat', () => {
      const navigate = jest.fn()
      const openContact = jest.fn()
      const app = appMessageWakeDeps({
        navigation: { navigate },
        agent: {} as never,
        names: { tabStack: 'Tab Stack', listStack: 'Tab Contact Stack' },
        openContact,
      })
      expect(app).not.toHaveProperty('newestUnread')
      app.openList()
      expect(navigate.mock.calls).toEqual([['Tab Stack', { screen: 'Tab Contact Stack' }]])
      app.openChat('conn-1')
      expect(openContact.mock.calls).toEqual([['conn-1']])
      // Opening is the caller's alone: the wiring navigates nowhere for it.
      expect(navigate).toHaveBeenCalledTimes(1)
    })

    it('someone answers an invitation: that connection is opened', async () => {
      const invites = invitations()
      const handle = deps({ nextConnection: invites.nextConnection })
      handle.d.pickUpNow = jest.fn(async () => invites.answer('new-contact'))
      await expect(openMessageWake(handle.d)).resolves.toBe('newContact')
      expect(handle.calls).toEqual(['list', 'chat:new-contact'])
    })

    it('a continuity question waits: its connection is opened', async () => {
      const { d, calls } = deps({ continuityPending: () => 'alice' })
      await expect(openMessageWake(d)).resolves.toBe('continuity')
      expect(calls).toEqual(['list', 'pickup', 'chat:alice'])
    })

    it('a "Confirm it\'s you" request is open: its connection is opened', async () => {
      const { d, calls } = deps({ confirmPending: () => 'sam' })
      await expect(openMessageWake(d)).resolves.toBe('confirm')
      expect(calls).toEqual(['list', 'pickup', 'chat:sam'])
    })

    it('nothing waits: it stays on the list, and nothing is opened', async () => {
      const { d, calls } = deps({ continuityPending: () => undefined, confirmPending: () => undefined })
      await expect(openMessageWake(d)).resolves.toBe('list')
      expect(calls).toEqual(['list', 'pickup'])
      expect(d.openChat).not.toHaveBeenCalled()
    })
  })

  it('does not move a person who went anywhere while the messages came in', async () => {
    const handle = deps()
    handle.d.pickUpNow = jest.fn(async () => {
      handle.move()
    })
    await expect(openMessageWake(handle.d)).resolves.toBe('moved')
    expect(handle.d.openChat).not.toHaveBeenCalled()
  })

  it('a message that lands first ends the wait, without waiting for the whole pickup', async () => {
    // Neither the pickup nor the long wait ends by itself here: only the message's arrival can settle the tap.
    const handle = deps({
      sleep: (ms: number) => (ms >= 1000 ? new Promise<void>(() => undefined) : Promise.resolve()),
    })
    handle.d.pickUpNow = jest.fn(() => {
      handle.arrive()
      return new Promise<void>(() => undefined)
    })
    await expect(openMessageWake(handle.d)).resolves.toBe('list')
    // It stops listening once the tap is resolved.
    expect((handle.d.nextMessage as jest.Mock).mock.results[0].value.cancel).toHaveBeenCalled()
  })

  // VTRM-RFH2 (build 265): on a cold or background tap the list took focus
  // late, and the check that read navigation state never saw it.
  it('waits for the list to say it has focus, however late, then picks up and settles', async () => {
    const list = listFocus(false)
    const handle = deps(
      { sleep: (ms: number) => (ms >= 1000 ? new Promise<void>(() => undefined) : Promise.resolve()) },
      list
    )
    handle.d.openList = jest.fn(() => {
      setTimeout(() => list.take(), 1500)
    })
    jest.useFakeTimers()
    try {
      const run = openMessageWake(handle.d)
      await jest.advanceTimersByTimeAsync(1500)
      // Not 'notShown': the late focus was waited for, and the tap went on to its pickup.
      await expect(run).resolves.toBe('list')
      expect(handle.d.pickUpNow).toHaveBeenCalledTimes(1)
    } finally {
      jest.useRealTimers()
    }
  })

  it('only a move the person makes after the list took focus counts, not the focus arriving', async () => {
    const list = listFocus(false)
    const handle = deps({}, list)
    handle.d.openList = jest.fn(() => {
      // Mounting late: no focus, then focus. Not a move.
      setTimeout(() => list.take(), 0)
    })
    handle.d.sleep = (ms: number) => (ms >= 1000 ? new Promise<void>(() => undefined) : Promise.resolve())
    // Not 'moved': the focus arriving late is no move, so the tap went on to its pickup.
    await expect(openMessageWake(handle.d)).resolves.toBe('list')
    expect(handle.d.pickUpNow).toHaveBeenCalledTimes(1)
  })

  it('a list that never takes focus: nothing opens, and the toasts are let go', async () => {
    const list = listFocus(false)
    const handle = deps({}, list)
    let releasedWith: string | undefined = 'not released'
    handle.d.openList = jest.fn(() => {
      // A message lands while the tap is waiting for the list.
      messageWakeHold.after((opened) => (releasedWith = opened))
    })
    await expect(openMessageWake(handle.d)).resolves.toBe('notShown')
    expect(handle.d.pickUpNow).not.toHaveBeenCalled()
    expect(handle.d.openChat).not.toHaveBeenCalled()
    expect(messageWakeFetching.get()).toBe(false)
    expect(messageWakeHold.isHolding()).toBe(false)
    expect(releasedWith).toBeUndefined()
  })

  // A second tap within the window used to start a second run, whose end
  // released the first one's hold on the toasts while it was still under way.
  it('a second tap while one is under way joins it: one run, held until it settles', async () => {
    let finish: () => void = () => undefined
    const handle = deps()
    handle.d.pickUpNow = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    // The long wait never ends by itself here: only the pickup ends this run.
    handle.d.sleep = (ms: number) => (ms >= 1000 ? new Promise<void>(() => undefined) : Promise.resolve())
    const first = openMessageWake(handle.d)
    await Promise.resolve()
    const second = openMessageWake({ ...handle.d, openList: jest.fn(), pickUpNow: jest.fn(async () => undefined) })
    expect(second).toBe(first)
    await new Promise((resolve) => setImmediate(resolve))
    expect(messageWakeHold.isHolding()).toBe(true)
    expect(handle.d.openList).toHaveBeenCalledTimes(1)
    finish()
    await expect(first).resolves.toBe('list')
    await expect(second).resolves.toBe('list')
    expect(messageWakeHold.isHolding()).toBe(false)
    // And the next tap after it starts a run of its own.
    const third = deps()
    await expect(openMessageWake(third.d)).resolves.toBe('list')
    expect(third.d.openList).toHaveBeenCalledTimes(1)
  })

  it('a pickup that fails still settles, and on what is there', async () => {
    const failing = () => jest.fn(async () => Promise.reject(new Error('mediator down')))
    const nothing = deps({ pickUpNow: failing() })
    await expect(openMessageWake(nothing.d)).resolves.toBe('list')
    // A question already on the phone is still opened.
    const asked = deps({ pickUpNow: failing(), continuityPending: () => 'alice' })
    await expect(openMessageWake(asked.d)).resolves.toBe('continuity')
    expect(asked.calls).toEqual(['list', 'chat:alice'])
  })
})
