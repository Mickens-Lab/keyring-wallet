/**
 * @jest-environment node
 */
import { getExchangeHost, isExchangeHostInstalled, noopExchangeHost, setExchangeHost } from '../host'
import type { ExchangeHost } from '../host'

describe('exchange host', () => {
  afterEach(() => setExchangeHost(noopExchangeHost))

  it('starts with the do-nothing host, which counts as not installed', async () => {
    expect(getExchangeHost()).toBe(noopExchangeHost)
    expect(isExchangeHostInstalled()).toBe(false)
    expect(await noopExchangeHost.preferences()).toEqual({
      hardwareSigning: false,
      witnessing: false,
      locality: false,
      witnessReporting: false,
    })
  })

  it('reports an installed host as installed (control)', () => {
    const appLike: ExchangeHost = { ...noopExchangeHost, notify: () => undefined }
    setExchangeHost(appLike)
    expect(getExchangeHost()).toBe(appLike)
    expect(isExchangeHostInstalled()).toBe(true)
  })
})
