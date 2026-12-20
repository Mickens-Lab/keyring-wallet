export enum CredentialMetadata {
  customMetadata = 'customMetadata',
}

export interface credentialCustomMetadata {
  revoked_seen?: boolean
  revoked_detail_dismissed?: boolean
}
