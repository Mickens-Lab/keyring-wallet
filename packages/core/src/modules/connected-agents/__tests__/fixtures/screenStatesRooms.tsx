/**
 * Agent connect, step 7.13: "What it remembers" (canvas frame 36), drawn from props for the screen catalogue
 * (screenCatalogue.test.tsx): e2e/lib/agent-connect-screens.rooms.json lists the states. Test support, not a test.
 * Room info's "Agents in this room" and the add flow (frames 34, 35 and 37), which this file also drew, are removed
 * with the rooms, and no screen opens this sheet now. Made-up names only, as the canvas draws them.
 */
import React from 'react'

import WhatItRemembersSheet from '../../screens/WhatItRemembersSheet'

const none = () => undefined

export const PERSONA = 'Ada at Example College'
/** An agent as the sheet is given it: its name, its memories' names and the context its rooms' persona gives. */
type Remembered = { name: string; memoryNames: string[]; roomContext: string }
export const NOTES_HELPER: Remembered = {
  name: 'Notes helper',
  memoryNames: ['Education', 'Healthcare'],
  roomContext: 'Personal',
}

const remembers = (agent: Remembered) => (
  <WhatItRemembersSheet
    name={agent.name}
    persona={PERSONA}
    memoryNames={agent.memoryNames}
    roomContext={agent.roomContext}
    onDone={none}
    onConnectAnother={none}
  />
)

export const SCREEN_STATES: Record<string, () => React.ReactElement> = {
  'what-it-remembers': () => remembers(NOTES_HELPER),
  'what-it-remembers-none': () => remembers({ name: 'Inbox triage', memoryNames: [], roomContext: 'Personal' }),
}
