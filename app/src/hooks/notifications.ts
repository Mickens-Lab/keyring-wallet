import { AnonCredsCredentialMetadataKey } from '@credo-ts/anoncreds'
import {
  DidCommCredentialExchangeRecord,
  DidCommCredentialState,
  DidCommProofExchangeRecord,
  DidCommProofState,
} from '@credo-ts/didcomm'
import { useCredentialByState, useProofByState } from '@bifold/react-hooks'
import { useStore, CredentialMetadata, credentialCustomMetadata } from '@bifold/core'
import { ProofCustomMetadata, ProofMetadata } from '@bifold/verifier'
import { useEffect, useState } from 'react'

import { showPersonCredentialSelector } from '@/keyring-theme/features/person-flow/utils/BCIDHelper'
import { BCState } from '@/store'

export const useNotifications = (): Array<DidCommCredentialExchangeRecord | DidCommProofExchangeRecord> => {
  const [store] = useStore<BCState>()
  const offers = useCredentialByState(DidCommCredentialState.OfferReceived)
  const proofsRequested = useProofByState(DidCommProofState.RequestReceived)
  const [notifications, setNotifications] = useState([])

  const credsReceived = useCredentialByState(DidCommCredentialState.CredentialReceived)
  const credsDone = useCredentialByState(DidCommCredentialState.Done)
  const proofsDone = useProofByState([DidCommProofState.Done, DidCommProofState.PresentationReceived])

  useEffect(() => {
    const revoked = credsDone.filter((cred: DidCommCredentialExchangeRecord) => {
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const metadata = cred!.metadata.get(CredentialMetadata.customMetadata) as credentialCustomMetadata
      if (cred?.revocationNotification && metadata?.revoked_seen == undefined) {
        return cred
      }
    })

    const credentials = [...credsDone, ...credsReceived]
    // Filter for AnonCreds credentials only (they have credentialDefinitionId)
    // JSON-LD/W3C credentials (like VRC) don't have this metadata
    const credentialDefinitionIDs = credentials
      .filter((c) => c.metadata.data[AnonCredsCredentialMetadataKey]?.credentialDefinitionId)
      .map((c) => c.metadata.data[AnonCredsCredentialMetadataKey].credentialDefinitionId as string)
    const invitationDate = new Date()
    const custom =
      showPersonCredentialSelector(credentialDefinitionIDs) &&
      !store.dismissPersonCredentialOffer.personCredentialOfferDismissed
        ? [{ type: 'CustomNotification', createdAt: invitationDate, id: 'custom' }]
        : []
    const proofs = [...proofsRequested, ...proofsDone].filter((proof) => {
      return (
        ![DidCommProofState.Done, DidCommProofState.PresentationReceived].includes(proof.state) ||
        (proof.isVerified !== undefined &&
          !(proof.metadata.data[ProofMetadata.customMetadata] as ProofCustomMetadata)?.details_seen)
      )
    })
    const notif = [...offers, ...proofs, ...revoked].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    )

    const notificationsWithCustom = [...custom, ...notif]
    setNotifications(notificationsWithCustom as never[])
  }, [
    offers,
    credsReceived,
    credsDone,
    proofsRequested,
    proofsDone,
    store.dismissPersonCredentialOffer.personCredentialOfferDismissed,
  ])

  return notifications
}
