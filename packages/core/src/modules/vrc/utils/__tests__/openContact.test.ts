/**
 * Opening a connection with no conversation to open: the contact's page when the relationship exists, the exchange
 * with them when it does not, and never nothing.
 */
import { Screens, Stacks } from '../../../../types/navigators'
import { contactForConnection, openContact } from '../openContact'
import { getContactCredentialDetailsForConnection } from '../vrcNameHelper'

jest.mock('../vrcNameHelper', () => ({ getContactCredentialDetailsForConnection: jest.fn() }))

const contactFor = getContactCredentialDetailsForConnection as jest.MockedFunction<
  typeof getContactCredentialDetailsForConnection
>
const CONTACT = { issuer: { id: 'did:peer:sam', name: 'Sam' } }
const RECORDS = [{ id: 'w3c-1' }]
const agentWith = (getAll: () => Promise<unknown[]>) => ({ w3cCredentials: { getAll } }) as any

describe('openContact', () => {
  beforeEach(() => jest.clearAllMocks())

  it("opens the contact's page when the connection has a relationship, read from this phone's credentials", async () => {
    contactFor.mockResolvedValue(CONTACT as any)
    const agent = agentWith(async () => RECORDS)
    const navigate = jest.fn()

    await openContact(agent, 'conn-1', navigate)

    expect(contactFor).toHaveBeenCalledWith(agent, 'conn-1', RECORDS)
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith(Stacks.ContactStack, {
      screen: Screens.ContactDetails,
      params: { contact: CONTACT },
    })
  })

  it('opens the exchange with them while there is no relationship yet', async () => {
    contactFor.mockResolvedValue(null)
    const navigate = jest.fn()

    await openContact(
      agentWith(async () => []),
      'conn-2',
      navigate
    )

    expect(navigate).toHaveBeenCalledWith(Stacks.ContactStack, {
      screen: Screens.Exchange,
      params: { connectionId: 'conn-2' },
    })
  })

  it.each([
    ['there is no agent', undefined],
    [
      "this phone's credentials cannot be read",
      agentWith(async () => {
        throw new Error('store closed')
      }),
    ],
  ])('still opens the exchange when %s', async (_, agent) => {
    contactFor.mockResolvedValue(CONTACT as any)
    const navigate = jest.fn()

    await openContact(agent, 'conn-3', navigate)

    expect(await contactForConnection(agent, 'conn-3')).toBeNull()
    expect(navigate).toHaveBeenCalledWith(Stacks.ContactStack, {
      screen: Screens.Exchange,
      params: { connectionId: 'conn-3' },
    })
  })
})
