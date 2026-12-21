import { Linking } from 'react-native'
import {
  fetchInvitationDataUrl,
  getCredentialsForProofRequest,
  shareProof,
} from '../../../src/modules/openid/resolverProof'

jest.mock('react-native', () => ({
  Linking: {
    openURL: jest.fn(),
  },
}))

describe('getCredentialsForProofRequest', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = jest.fn() as jest.Mock
  })

  test('forwards a raw authorization request string unchanged', async () => {
    const request =
      'eyJhbGciOiJFZERTQSJ9.eyJyZXNwb25zZV91cmkiOiJodHRwczovL3ZlcmlmaWVyLmV4YW1wbGUuY29tL2NhbGxiYWNrIn0.signature'
    const resolveOpenId4VpAuthorizationRequest = jest.fn().mockResolvedValue({
      presentationExchange: {
        definition: { id: 'definition-id', input_descriptors: [] },
        credentialsForRequest: undefined,
      },
      authorizationRequestPayload: {
        response_uri: 'https://verifier.example.com/callback',
      },
      verifier: {
        clientIdPrefix: 'redirect_uri',
        effectiveClientId: 'https://verifier.example.com/callback',
      },
    })

    const agent = {
      config: {
        logger: {
          info: jest.fn(),
          error: jest.fn(),
        },
      },
      modules: {
        openid4vc: {
          holder: {
            resolveOpenId4VpAuthorizationRequest,
          },
        },
      },
    }

    await getCredentialsForProofRequest({
      agent: agent as any,
      request,
    })

    expect(resolveOpenId4VpAuthorizationRequest).toHaveBeenCalledWith(request)
  })

  test('parses a fetched didcomm invitation from json', async () => {
    const fetchMock = global.fetch as jest.Mock

    fetchMock.mockResolvedValue({
      ok: true,
      headers: {
        get: jest.fn().mockReturnValue('application/json'),
      },
      json: jest.fn().mockResolvedValue({
        '@type': 'https://didcomm.org/out-of-band/2.0/invitation',
        id: 'invitation-id',
      }),
    })

    await expect(fetchInvitationDataUrl('https://example.com/invitation')).resolves.toEqual({
      success: true,
      result: {
        format: 'parsed',
        type: 'didcomm',
        data: {
          '@type': 'https://didcomm.org/out-of-band/2.0/invitation',
          id: 'invitation-id',
        },
      },
    })
  })

  test('parses a fetched authorization request from text', async () => {
    const jwt = 'eyJhbGciOiJFZERTQSJ9.payload.signature'
    const fetchMock = global.fetch as jest.Mock

    fetchMock.mockResolvedValue({
      ok: true,
      headers: {
        get: jest.fn().mockReturnValue('text/plain'),
      },
      text: jest.fn().mockResolvedValue(jwt),
    })

    await expect(fetchInvitationDataUrl('https://example.com/request')).resolves.toEqual({
      success: true,
      result: {
        format: 'parsed',
        type: 'openid-authorization-request',
        data: jwt,
      },
    })
  })

  test('wraps invitation fetch failures with a retrieval error', async () => {
    const fetchMock = global.fetch as jest.Mock

    fetchMock.mockResolvedValue({
      ok: false,
      headers: {
        get: jest.fn(),
      },
    })

    await expect(fetchInvitationDataUrl('https://example.com/fail')).rejects.toThrow(
      '[retrieve_invitation_error] Unable to retrieve invitation'
    )
  })

  test('returns a request record with verifier hostname extracted from response_uri', async () => {
    const resolveOpenId4VpAuthorizationRequest = jest.fn().mockResolvedValue({
      presentationExchange: {
        definition: { id: 'definition-id', input_descriptors: [] },
        credentialsForRequest: undefined,
      },
      authorizationRequestPayload: {
        response_uri: 'https://verifier.example.com/callback',
      },
      verifier: {
        clientIdPrefix: 'redirect_uri',
        effectiveClientId: 'https://verifier.example.com/callback',
      },
    })

    const agent = {
      config: {
        logger: {
          info: jest.fn(),
          error: jest.fn(),
        },
      },
      modules: {
        openid4vc: {
          holder: {
            resolveOpenId4VpAuthorizationRequest,
          },
        },
      },
    }

    const result = await getCredentialsForProofRequest({
      agent: agent as any,
      request: 'eyJhbGciOiJFZERTQSJ9.payload.signature',
    })

    expect(result?.verifierHostName).toBe('verifier.example.com')
    expect(result?.type).toBe('OpenId4VPRequestRecord')
  })

  test('logs and rethrows when the authorization request has neither pex nor dcql payload', async () => {
    const resolveOpenId4VpAuthorizationRequest = jest.fn().mockResolvedValue({
      presentationExchange: undefined,
      dcql: undefined,
      authorizationRequestPayload: {},
      verifier: {
        clientIdPrefix: 'redirect_uri',
        effectiveClientId: 'https://verifier.example.com/callback',
      },
    })
    const logger = {
      info: jest.fn(),
      error: jest.fn(),
    }
    const agent = {
      config: { logger },
      modules: {
        openid4vc: {
          holder: {
            resolveOpenId4VpAuthorizationRequest,
          },
        },
      },
    }

    await expect(
      getCredentialsForProofRequest({
        agent: agent as any,
        request: 'eyJhbGciOiJFZERTQSJ9.payload.signature',
      })
    ).rejects.toThrow('Unsupported authorization request: missing presentation exchange or dcql parameters.')

    expect(logger.error).toHaveBeenCalledWith(
      'Parsing presentation request:  Unsupported authorization request: missing presentation exchange or dcql parameters.'
    )
  })

  test('shares a pex proof with the selected credential and opens redirect_uri when returned', async () => {
    const credentialA = { id: 'cred-a' }
    const credentialB = { id: 'cred-b' }
    const acceptOpenId4VpAuthorizationRequest = jest.fn().mockResolvedValue({
      serverResponse: {
        status: 200,
        body: {
          redirect_uri: 'https://wallet.example/complete',
        },
      },
    })
    const agent = {
      openid4vc: {
        holder: {
          acceptOpenId4VpAuthorizationRequest,
        },
      },
    }
    const requestRecord = {
      authorizationRequestPayload: { client_id: 'verifier' },
      origin: 'https://verifier.example.com',
      presentationExchange: {
        credentialsForRequest: {
          areRequirementsSatisfied: true,
          requirements: [
            {
              submissionEntry: [
                {
                  inputDescriptorId: 'descriptor-1',
                  verifiableCredentials: [{ credentialRecord: credentialA }, { credentialRecord: credentialB }],
                },
              ],
            },
          ],
        },
      },
    }

    await shareProof({
      agent: agent as any,
      requestRecord: requestRecord as any,
      selectedProofCredentials: {
        'descriptor-1': {
          id: 'cred-b',
          claimFormat: 'jwt_vc_json',
        },
      },
    })

    expect(acceptOpenId4VpAuthorizationRequest).toHaveBeenCalledWith({
      authorizationRequestPayload: { client_id: 'verifier' },
      presentationExchange: {
        credentials: {
          'descriptor-1': [{ credentialRecord: credentialB }],
        },
      },
      dcql: undefined,
      origin: 'https://verifier.example.com',
    })
    expect(Linking.openURL).toHaveBeenCalledWith('https://wallet.example/complete')
  })

  test('falls back to credo dcql selection when no credential is preselected', async () => {
    const selectCredentialsForDcqlRequest = jest.fn().mockReturnValue({
      queryA: [
        {
          credentialRecord: { id: 'cred-a' },
          claimFormat: 'dcql',
        },
      ],
    })
    const acceptOpenId4VpAuthorizationRequest = jest.fn().mockResolvedValue({
      serverResponse: {
        status: 200,
        body: 'ok',
      },
    })
    const agent = {
      openid4vc: {
        holder: {
          selectCredentialsForDcqlRequest,
          acceptOpenId4VpAuthorizationRequest,
        },
      },
    }
    const requestRecord = {
      authorizationRequestPayload: { client_id: 'verifier' },
      origin: 'https://verifier.example.com',
      dcql: {
        queryResult: {
          can_be_satisfied: true,
        },
      },
    }

    await shareProof({
      agent: agent as any,
      requestRecord: requestRecord as any,
      selectedProofCredentials: {},
    })

    expect(selectCredentialsForDcqlRequest).toHaveBeenCalledWith(requestRecord.dcql.queryResult)
    expect(acceptOpenId4VpAuthorizationRequest).toHaveBeenCalledWith({
      authorizationRequestPayload: { client_id: 'verifier' },
      presentationExchange: undefined,
      dcql: {
        credentials: {
          queryA: [
            {
              credentialRecord: { id: 'cred-a' },
              claimFormat: 'dcql',
            },
          ],
        },
      },
      origin: 'https://verifier.example.com',
    })
  })

  test('throws before submission when proof requirements are not satisfied', async () => {
    await expect(
      shareProof({
        agent: {} as any,
        requestRecord: {
          presentationExchange: {
            credentialsForRequest: {
              areRequirementsSatisfied: false,
              requirements: [],
            },
          },
        } as any,
        selectedProofCredentials: {},
      })
    ).rejects.toThrow('Requirements from proof request are not satisfied')
  })

  test('wraps submission errors from the verifier response', async () => {
    const acceptOpenId4VpAuthorizationRequest = jest.fn().mockResolvedValue({
      serverResponse: {
        status: 400,
        body: 'Verifier rejected proof',
      },
    })

    await expect(
      shareProof({
        agent: {
          openid4vc: {
            holder: {
              acceptOpenId4VpAuthorizationRequest,
            },
          },
        } as any,
        requestRecord: {
          authorizationRequestPayload: { client_id: 'verifier' },
          origin: 'https://verifier.example.com',
          presentationExchange: {
            credentialsForRequest: {
              areRequirementsSatisfied: true,
              requirements: [
                {
                  submissionEntry: [
                    {
                      inputDescriptorId: 'descriptor-1',
                      verifiableCredentials: [{ credentialRecord: { id: 'cred-a' } }],
                    },
                  ],
                },
              ],
            },
          },
        } as any,
        selectedProofCredentials: {
          'descriptor-1': {
            id: 'cred-a',
            claimFormat: 'jwt_vc_json',
          },
        },
      })
    ).rejects.toThrow(
      'Error accepting proof request. Error while accepting authorization request. Verifier rejected proof'
    )
  })
})

// A community badge is never offered to or sent in a proof (modules/badges/badgesNotInProofs).
describe('a community badge and an OpenID presentation request', () => {
  const badge = {
    id: 'badge-record',
    type: 'W3cCredentialRecord',
    credentialInstances: [
      {
        credential: {
          type: ['VerifiableCredential', 'OpenBadgeCredential'],
          issuer: { id: 'did:example:community' },
          credentialSubject: {
            id: 'did:example:member',
            achievement: { id: 'urn:vtc:badge:b-helper', name: 'Helper' },
          },
        },
      },
    ],
  }
  // Not a badge, with a badge's fields about it.
  const other = {
    id: 'other-record',
    type: 'W3cCredentialRecord',
    credentialInstances: [
      {
        credential: {
          type: ['VerifiableCredential', 'CourseCredential'],
          issuer: { id: 'did:example:community' },
          credentialSubject: { id: 'did:example:member', course: 'Helping' },
        },
      },
    ],
  }
  const pex = (...records: unknown[]) => ({
    areRequirementsSatisfied: true,
    requirements: [
      {
        rule: 'pick',
        needsCount: 1,
        isRequirementSatisfied: true,
        submissionEntry: [
          {
            inputDescriptorId: 'descriptor-1',
            verifiableCredentials: records.map((credentialRecord) => ({ claimFormat: 'ldp_vc', credentialRecord })),
          },
        ],
      },
    ],
  })
  const dcql = (...records: unknown[]) => ({
    credentials: [{ id: 'queryA', format: 'ldp_vc' }],
    can_be_satisfied: true,
    credential_matches: {
      queryA: {
        success: true,
        credential_query_id: 'queryA',
        valid_credentials: records.map((record) => ({
          success: true,
          record: {
            ...(record as object),
            firstCredential: { claimFormat: 'ldp_vc', jsonCredential: {} },
          },
          claims: { success: true, valid_claim_sets: [{ output: {} }] },
        })),
      },
    },
  })
  const resolving = (resolved: Record<string, unknown>) => ({
    config: { logger: { info: jest.fn(), error: jest.fn() } },
    modules: {
      openid4vc: {
        holder: {
          resolveOpenId4VpAuthorizationRequest: jest.fn().mockResolvedValue({
            authorizationRequestPayload: { response_uri: 'https://verifier.example.com/callback' },
            ...resolved,
          }),
        },
      },
    },
  })
  const accepting = () => {
    const acceptOpenId4VpAuthorizationRequest = jest
      .fn()
      .mockResolvedValue({ serverResponse: { status: 200, body: 'ok' } })
    const selectCredentialsForDcqlRequest = jest.fn().mockReturnValue({})
    return {
      acceptOpenId4VpAuthorizationRequest,
      selectCredentialsForDcqlRequest,
      agent: { openid4vc: { holder: { acceptOpenId4VpAuthorizationRequest, selectCredentialsForDcqlRequest } } },
    }
  }
  const request = (parts: Record<string, unknown>) => ({
    authorizationRequestPayload: { client_id: 'verifier' },
    origin: 'https://verifier.example.com',
    ...parts,
  })
  const sentRecords = (accept: jest.Mock): string[] => {
    const sent = accept.mock.calls[0][0] as Record<
      string,
      { credentials: Record<string, { credentialRecord: { id: string } }[]> }
    >
    return Object.values((sent.presentationExchange ?? sent.dcql).credentials).flatMap((list) =>
      list.map((c) => c.credentialRecord.id)
    )
  }

  test('a resolved request is not offered a badge (presentation exchange)', async () => {
    const record = await getCredentialsForProofRequest({
      agent: resolving({ presentationExchange: { definition: {}, credentialsForRequest: pex(badge, other) } }) as any,
      request: 'eyJhbGciOiJFZERTQSJ9.payload.signature',
    })
    const offered = record?.presentationExchange?.credentialsForRequest
    expect(offered?.requirements[0].submissionEntry[0].verifiableCredentials.map((c) => c.credentialRecord.id)).toEqual(
      ['other-record']
    )
    expect(offered?.areRequirementsSatisfied).toBe(true)
  })

  test('a resolved request only a badge would answer is one nothing answers (presentation exchange)', async () => {
    const record = await getCredentialsForProofRequest({
      agent: resolving({ presentationExchange: { definition: {}, credentialsForRequest: pex(badge) } }) as any,
      request: 'eyJhbGciOiJFZERTQSJ9.payload.signature',
    })
    // What the library resolves when the Wallet holds no matching credential.
    expect(record?.presentationExchange?.credentialsForRequest).toEqual({
      ...pex(),
      areRequirementsSatisfied: false,
      requirements: [{ ...pex().requirements[0], isRequirementSatisfied: false }],
    })
  })

  test('a resolved request is not offered a badge (DCQL), and one only a badge would answer cannot be met', async () => {
    const both = await getCredentialsForProofRequest({
      agent: resolving({ dcql: { query: {}, queryResult: dcql(badge, other) } }) as any,
      request: 'eyJhbGciOiJFZERTQSJ9.payload.signature',
    })
    const match = both?.dcql?.queryResult.credential_matches.queryA as
      | { success: boolean; valid_credentials?: { record: { id: string } }[] }
      | undefined
    expect(match?.success && match.valid_credentials?.map((c) => c.record.id)).toEqual(['other-record'])
    expect(both?.dcql?.queryResult.can_be_satisfied).toBe(true)

    const onlyABadge = await getCredentialsForProofRequest({
      agent: resolving({ dcql: { query: {}, queryResult: dcql(badge) } }) as any,
      request: 'eyJhbGciOiJFZERTQSJ9.payload.signature',
    })
    expect(onlyABadge?.dcql?.queryResult.credential_matches.queryA.success).toBe(false)
    expect(onlyABadge?.dcql?.queryResult.can_be_satisfied).toBe(false)
  })

  // The request records below still hold a badge, as one resolved any other way could: the answer is cleaned again.
  test('a choice naming a badge is not sent: the credential sent is another that answers (presentation exchange)', async () => {
    const { agent, acceptOpenId4VpAuthorizationRequest } = accepting()
    await shareProof({
      agent: agent as any,
      requestRecord: request({ presentationExchange: { credentialsForRequest: pex(badge, other) } }) as any,
      selectedProofCredentials: { 'descriptor-1': { id: 'badge-record', claimFormat: 'ldp_vc' } },
    })
    expect(sentRecords(acceptOpenId4VpAuthorizationRequest)).toEqual(['other-record'])
  })

  test('a choice naming a badge, with nothing else to answer, sends nothing (presentation exchange)', async () => {
    const { agent, acceptOpenId4VpAuthorizationRequest } = accepting()
    await expect(
      shareProof({
        agent: agent as any,
        requestRecord: request({ presentationExchange: { credentialsForRequest: pex(badge) } }) as any,
        selectedProofCredentials: { 'descriptor-1': { id: 'badge-record', claimFormat: 'ldp_vc' } },
      })
    ).rejects.toThrow('Requirements from proof request are not satisfied')
    expect(acceptOpenId4VpAuthorizationRequest).not.toHaveBeenCalled()
  })

  test('a choice naming a badge sends nothing (DCQL)', async () => {
    const { agent, acceptOpenId4VpAuthorizationRequest } = accepting()
    await expect(
      shareProof({
        agent: agent as any,
        requestRecord: request({ dcql: { queryResult: dcql(badge, other) } }) as any,
        selectedProofCredentials: { queryA: { id: 'badge-record', claimFormat: 'ldp_vc' } },
      })
    ).rejects.toThrow('Could not find credential record badge-record in valid credential matches')
    expect(acceptOpenId4VpAuthorizationRequest).not.toHaveBeenCalled()

    // Control: the other credential, chosen from the same request, is sent.
    await shareProof({
      agent: agent as any,
      requestRecord: request({ dcql: { queryResult: dcql(badge, other) } }) as any,
      selectedProofCredentials: { queryA: { id: 'other-record', claimFormat: 'ldp_vc' } },
    })
    expect(sentRecords(acceptOpenId4VpAuthorizationRequest)).toEqual(['other-record'])
  })

  test('left to choose, the library is given no badge to choose from (DCQL)', async () => {
    const { agent, selectCredentialsForDcqlRequest } = accepting()
    await shareProof({
      agent: agent as any,
      requestRecord: request({ dcql: { queryResult: dcql(badge, other) } }) as any,
      selectedProofCredentials: {},
    })
    const given = selectCredentialsForDcqlRequest.mock.calls[0][0].credential_matches.queryA.valid_credentials
    expect(given.map((c: { record: { id: string } }) => c.record.id)).toEqual(['other-record'])

    const none = accepting()
    await expect(
      shareProof({
        agent: none.agent as any,
        requestRecord: request({ dcql: { queryResult: dcql(badge) } }) as any,
        selectedProofCredentials: {},
      })
    ).rejects.toThrow(
      'Cannot select the credentials for the dcql query presentation if the request cannot be satisfied'
    )
    expect(none.selectCredentialsForDcqlRequest).not.toHaveBeenCalled()
    expect(none.acceptOpenId4VpAuthorizationRequest).not.toHaveBeenCalled()
  })
})
