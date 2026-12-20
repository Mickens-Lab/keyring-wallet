/**
 * An agent's identity sheet (step 7.14; canvas frames 14, 39 and 40), drawn from props for the screen catalogue:
 * e2e/lib/agent-connect-screens.members.json lists them. Views only: the props are shaped as the seam gave
 * `useAgentIdentity` (backlog 3 Section B), and nothing here is reachable from the app: the room screens that opened
 * the sheet are removed, with the members tab's Agents section this file also drew. Made-up names only, as the canvas
 * draws them.
 */
import React from 'react'

import AgentIdentityBody, { AgentIdentity } from '../../screens/AgentIdentityBody'

import { answersRow } from './screenStatesAnswers'

export const OWN: Extract<AgentIdentity, { kind: 'own' }> = {
  kind: 'own',
  agentId: 'agent-notes',
  name: 'Notes helper',
  handle: 'notes-helper-7f3k',
  owner: 'Ada',
}

export const VERIFIED: Extract<AgentIdentity, { kind: 'verified' }> = {
  kind: 'verified',
  name: 'Notes helper',
  owner: 'Ada',
  handle: 'notes-helper-7f3k',
  did: 'did:key:z6MkNotesHelperAgentKey7f3k',
}

export const UNVERIFIED: Extract<AgentIdentity, { kind: 'unverified' }> = {
  kind: 'unverified',
  did: 'did:key:z6MkNotesHelperAgentKey7f3k',
  calledName: 'Notes helper',
}

export const SCREEN_STATES: Record<string, () => React.ReactElement> = {
  'agent-sheet-own': () => <AgentIdentityBody identity={OWN} answersOthers={answersRow()} />,
  'other-agent-verified': () => <AgentIdentityBody identity={VERIFIED} />,
  'other-agent-unknown': () => <AgentIdentityBody identity={UNVERIFIED} />,
}
