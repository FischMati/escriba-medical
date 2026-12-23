import { ipcRenderer } from 'electron'

export type EscribaVaultStatus = {
  exists: boolean
  unlocked: boolean
  hasLegacy: boolean
  legacyPath?: string | null
  displayName?: string | null
  identityFingerprint?: string | null
  gateBypassed: boolean
  ready: boolean
}

export type EscribaProfile = {
  displayName: string
  createdAt: number
}

export type EscribaContact = {
  id: string
  displayName: string
  relayUrl: string
  status: 'pending' | 'active'
  verified: boolean
  pairedAt: number
  safetyNumber: string
}

export type EscribaInvite = {
  inviteId: string
  label: string | null
  createdAt: number
  expiresAt: number
}

export type EscribaSyncStatus = {
  online: boolean
  disabled: boolean
  pending: number
  inactiveContacts?: string[]
  error: string | null
  at: number
}

export type EscribaLicenseStatus = {
  state: 'trial' | 'valid' | 'expired' | 'trial_expired'
  daysLeft: number | null
  name: string | null
  plan: string | null
  expiresAt: number | null
  notice: string | null
  allowsUse: boolean
}

export type EscribaDivisionSegment = {
  seq: number
  boundary: number | null
  pauseMs: number
  startMs: number
  endMs: number
  speaker: string | null
  text: string
}

export type EscribaDivisionInfo = {
  meetingId: string
  mine: boolean
  participants: Array<{ id: string; name: string }>
  thresholdMs: number
  dismissed: number[]
  resumes: Record<number, number>
  pendingSplitRequest?: { seq: number; status: 'queued' | 'recording' | 'unavailable'; author: string | null } | null
  segments: EscribaDivisionSegment[]
  /** The first session keeps its summary as it is, which could tell what was said in the second. */
  summaryStays: boolean
}

export type ReviewTurn = { seq: number; text: string; startMs: number; label: string; estimated: boolean }
export type SharedSession = {
  planned: string | null
  live?: boolean
  deferred?: boolean
  inactive?: boolean
  partial?: boolean
  textCorrected?: boolean
  hasTranscript?: boolean
  titlePending: boolean
  mine: boolean
  contacts: string[]
  revision: number
  voices: { label: string; count: number }[]
}

export type McpReview = { revision: number; otherNames: string[]; edit?: boolean }
export type McpProposal = {
  token: string; title: string; shared: boolean; kind: 'voice' | 'text'
  changes: { turn: number; before: string; after: string; context?: string }[]
}
export type McpStatus = {
  installed: boolean; sharing: boolean; allowed: boolean; text: string | null
  editable?: boolean; available: boolean; suggestions: string[]; review?: McpReview
}
export type McpAction = 'status' | 'preview' | 'install' | 'remove' | 'allow' | 'revoke'

export type EscribaApi = {
  onProposal: (cb: (value: McpProposal | null) => void) => () => void
  decideProposal: (token: string, accept: boolean) => Promise<boolean>
  medicalMcp: (action: McpAction, id?: string, reviewed?: string, review?: McpReview) => Promise<McpStatus>
  session: {
    incoming: () => Promise<string[]>
    live: (id: string, recipients: string[]) => Promise<void>
    plan: (id: string, contact: string | null) => Promise<void>
    review: (id: string) => Promise<{ revision: number; voices: SharedSession['voices']; rows: ReviewTurn[]; shared: boolean } | null>
    turns: (id: string, revision: number, edits: Record<number, string>) => Promise<void>
    suggestTitle: (id: string, expected: string) => Promise<string | null>
    details: (id: string) => Promise<SharedSession | null>
    voices: (id: string, revision: number, names: Record<string, string>) => Promise<number>
  }
  vault: {
    status: () => Promise<EscribaVaultStatus>
    access: () => Promise<{ available: boolean; supported: boolean; saved: boolean; automatic: boolean; followsDevice: boolean; label: string }>
    unlockSaved: (remember?: boolean) => Promise<void>
    forget: () => Promise<void>
    create: (displayName: string, passphrase: string, remember?: boolean) => Promise<{ recoveryCode: string; profile: EscribaProfile }>
    unlock: (passphrase: string, remember?: boolean) => Promise<{ profile: EscribaProfile; adoptedLegacy: boolean }>
    recover: (recoveryCode: string, newPassphrase: string) => Promise<EscribaProfile>
    renameProfile: (expected: string, name: string) => Promise<string>
    changePassphrase: (currentPassphrase: string, newPassphrase: string) => Promise<boolean>
    lock: () => Promise<boolean>
    touch: () => Promise<void>
    onReady: (cb: (status: EscribaVaultStatus) => void) => () => void
    onLocked: (cb: (status: EscribaVaultStatus) => void) => () => void
  }
  sync: {
    status: () => Promise<EscribaSyncStatus>
    now: () => Promise<EscribaSyncStatus>
    settings: () => Promise<{ syncEnabled: boolean; relayUrl: string }>
    setSettings: (opts: { syncEnabled?: boolean; relayUrl?: string }) => Promise<{ syncEnabled: boolean; relayUrl: string }>
    onStatus: (cb: (status: EscribaSyncStatus) => void) => () => void
    onChanged: (cb: (events: unknown[]) => void) => () => void
  }
  contacts: {
    list: () => Promise<EscribaContact[]>
    invitesList: () => Promise<EscribaInvite[]>
    inviteCreate: (label?: string | null) => Promise<{ inviteId: string; code: string }>
    inviteCode: (inviteId: string) => Promise<string>
    inviteCancel: (inviteId: string) => Promise<boolean>
    inviteJoin: (code: string) => Promise<EscribaContact>
    verify: (id: string, verified: boolean) => Promise<boolean>
    delete: (id: string) => Promise<boolean>
    shareMeeting: (meetingId: string, contactIds: string[]) => Promise<boolean>
  }
  division: {
    onPausesChanged: (cb: (meetingId: string) => void) => () => void
    pauses: (meetingId: string) => Promise<{ seq: number; startMs: number; pauseMs: number }[]>
    info: (meetingId: string) => Promise<EscribaDivisionInfo | null>
    split: (meetingId: string, seq: number, stopRecording?: boolean) => Promise<string>
    requestSplit: (meetingId: string, seq: number) => Promise<boolean>
    dismissSplit: (meetingId: string, seq: number) => Promise<boolean>
  }
  license: {
    status: () => Promise<EscribaLicenseStatus>
    activate: (key: string) => Promise<EscribaLicenseStatus>
    remove: () => Promise<EscribaLicenseStatus>
  }
}

export const escribaPreloadApi: EscribaApi = {
  onProposal: cb => {
    const listener = (_: unknown, value: McpProposal | null) => cb(value)
    ipcRenderer.on('escriba:mcp:proposal', listener)
    return () => { ipcRenderer.removeListener('escriba:mcp:proposal', listener) }
  },
  decideProposal: (token, accept) => ipcRenderer.invoke('escriba:mcp:decision', token, accept),
  medicalMcp: (action, id, reviewed, review) => ipcRenderer.invoke('escriba:medical-mcp', action, id, reviewed, review),
  session: {
    incoming: () => ipcRenderer.invoke('escriba:session:incoming'),
    live: (id, recipients) => ipcRenderer.invoke('escriba:session:live', { id, recipients }),
    plan: (id, contact) => ipcRenderer.invoke('escriba:session:plan', { id, contact }),
    review: id => ipcRenderer.invoke('escriba:session:review', id),
    turns: (id, revision, edits) => ipcRenderer.invoke('escriba:session:turns', { id, revision, edits }),
    suggestTitle: (id, expected) => ipcRenderer.invoke('escriba:session:suggest-title', id, expected),
    details: (id) => ipcRenderer.invoke('escriba:session:details', id),
    voices: (id, revision, names) => ipcRenderer.invoke('escriba:session:voices', { id, revision, names }),
  },
  vault: {
    status: () => ipcRenderer.invoke('escriba:vault:status'),
    access: () => ipcRenderer.invoke('escriba:vault:access'),
    unlockSaved: (remember) => ipcRenderer.invoke('escriba:vault:unlock-saved', { remember }),
    forget: () => ipcRenderer.invoke('escriba:vault:forget'),
    create: (displayName, passphrase, remember) => ipcRenderer.invoke('escriba:vault:create', { displayName, passphrase, remember }),
    unlock: (passphrase, remember) => ipcRenderer.invoke('escriba:vault:unlock', { passphrase, remember }),
    recover: (recoveryCode, newPassphrase) => ipcRenderer.invoke('escriba:vault:recover', { recoveryCode, newPassphrase }),
    renameProfile: (expected, name) => ipcRenderer.invoke('escriba:vault:rename-profile', { expected, name }),
    changePassphrase: (currentPassphrase, newPassphrase) => ipcRenderer.invoke('escriba:vault:change-passphrase', { currentPassphrase, newPassphrase }),
    lock: () => ipcRenderer.invoke('escriba:vault:lock'),
    touch: () => ipcRenderer.invoke('escriba:vault:touch'),
    onReady: (cb) => {
      const fn = (_e: unknown, s: EscribaVaultStatus) => cb(s)
      ipcRenderer.on('escriba:vault:ready', fn)
      return () => { ipcRenderer.removeListener('escriba:vault:ready', fn) }
    },
    onLocked: (cb) => {
      const fn = (_e: unknown, s: EscribaVaultStatus) => cb(s)
      ipcRenderer.on('escriba:vault:locked', fn)
      return () => { ipcRenderer.removeListener('escriba:vault:locked', fn) }
    },
  },
  sync: {
    status: () => ipcRenderer.invoke('escriba:sync:status'),
    now: () => ipcRenderer.invoke('escriba:sync:now'),
    settings: () => ipcRenderer.invoke('escriba:sync:settings'),
    setSettings: (opts) => ipcRenderer.invoke('escriba:sync:set-settings', opts),
    onStatus: (cb) => {
      const fn = (_e: unknown, s: EscribaSyncStatus) => cb(s)
      ipcRenderer.on('escriba:sync:status', fn)
      return () => { ipcRenderer.removeListener('escriba:sync:status', fn) }
    },
    onChanged: (cb) => {
      const fn = (_e: unknown, evs: unknown[]) => cb(evs)
      ipcRenderer.on('escriba:sync:changed', fn)
      return () => { ipcRenderer.removeListener('escriba:sync:changed', fn) }
    },
  },
  contacts: {
    list: () => ipcRenderer.invoke('escriba:contacts:list'),
    invitesList: () => ipcRenderer.invoke('escriba:invites:list'),
    inviteCreate: (label) => ipcRenderer.invoke('escriba:invites:create', { label: label ?? null }),
    inviteCode: (inviteId) => ipcRenderer.invoke('escriba:invites:code', { inviteId }),
    inviteCancel: (inviteId) => ipcRenderer.invoke('escriba:invites:cancel', { inviteId }),
    inviteJoin: (code) => ipcRenderer.invoke('escriba:invites:join', { code }),
    verify: (id, verified) => ipcRenderer.invoke('escriba:contacts:verify', { id, verified }),
    delete: (id) => ipcRenderer.invoke('escriba:contacts:delete', { id }),
    shareMeeting: (meetingId, contactIds) => ipcRenderer.invoke('escriba:meetings:share', { meetingId, contactIds }),
  },
  division: {
    onPausesChanged: (cb) => {
      const fn = (_e: unknown, id: string) => cb(id)
      ipcRenderer.on('escriba:division:changed', fn)
      return () => { ipcRenderer.removeListener('escriba:division:changed', fn) }
    },
    pauses: (meetingId) => ipcRenderer.invoke('escriba:division:pauses', { meetingId }),
    info: (meetingId) => ipcRenderer.invoke('escriba:division:info', { meetingId }),
    split: (meetingId, seq, stopRecording = false) => ipcRenderer.invoke('escriba:division:split', { meetingId, seq, stopRecording }),
    requestSplit: (meetingId, seq) => ipcRenderer.invoke('escriba:division:request', { meetingId, seq }),
    dismissSplit: (meetingId, seq) => ipcRenderer.invoke('escriba:division:dismiss', { meetingId, seq }),
  },
  license: {
    status: () => ipcRenderer.invoke('escriba:license:status'),
    activate: (key) => ipcRenderer.invoke('escriba:license:activate', { key }),
    remove: () => ipcRenderer.invoke('escriba:license:remove'),
  },
}
