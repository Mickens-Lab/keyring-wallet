/**
 * The app's exchange host: the phone's stored preferences, its biometric prompt and hardware key, and its toasts,
 * exactly as the exchange used them before it read them through a host. Installed at agent setup.
 */
import Toast from 'react-native-toast-message'

import { ToastType } from '../../../components/toast/BaseToast'
import { LocalStorageKeys } from '../../../constants'
import { PersistentStorage } from '../../../services/storage'
import type { Preferences } from '../../../types/state'
import { createEvidenceBuilder } from '../services/EvidenceBuilder'
import { requestBiometricWithHardwareSigning } from '../vrc-biometric'
import type { ExchangeHost, ExchangePreferences } from './host'

/** The stored witness settings, as far as the exchange reads them. */
interface WitnessSettings {
  enableReporting?: boolean
}

async function preferences(): Promise<ExchangePreferences> {
  const stored = await PersistentStorage.fetchValueForKey<Preferences>(LocalStorageKeys.Preferences)
  const witnessSettings = await PersistentStorage.fetchValueForKey<WitnessSettings>(LocalStorageKeys.WitnessSettings)
  return {
    hardwareSigning: stored?.useHardwareAttestation ?? true,
    witnessing: stored?.useWitnessing ?? true,
    // Deliberately `?? true`, not `?? false`: TRUE matches the store's own default, and a divergence between this read
    // path and the store default is exactly the bug keyring-bifold#38 reports for `useHardwareAttestation`.
    locality: stored?.useLocalityConfirmation ?? true,
    witnessReporting: witnessSettings?.enableReporting ?? true,
  }
}

export const appExchangeHost: ExchangeHost = {
  preferences,

  async signForCredential(payload, { agent, connectionId, counterpartyName }) {
    const biometric = await requestBiometricWithHardwareSigning(agent, counterpartyName, connectionId, payload)
    if (biometric.reason !== 'confirmed' || !biometric.hardwareSignature) return { biometric }
    const evidence = await createEvidenceBuilder(agent).buildEvidenceFromSignature(
      {
        success: true,
        signature: biometric.hardwareSignature,
        reason: 'signed',
      },
      biometric.hardwareSignature.clientDataHash
    )
    return { biometric, evidence }
  },

  notify(event) {
    const [text1, text2] =
      event.type === 'issued-without-attestation'
        ? ['Credential exchanged without attestation', 'Biometric verification was skipped']
        : event.reason === 'witness-did-not-complete'
          ? ['Credential exchanged without witness', 'Witness verification could not complete']
          : ['Credential exchanged without witness', `${event.counterpartyLabel} was not on the witness`]
    Toast.show({ type: ToastType.Info, text1, text2, visibilityTime: 4000 })
  },
}
