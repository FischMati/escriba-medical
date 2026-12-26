import { ipcRenderer } from 'electron'
import { listen } from '../preload/listen'
import type { NoteView, StartResult, YogurtApi } from '../shared/types'
import { medicalCapabilities } from './capabilities'
import { escribaAutoExportEnabled, escribaCompanionEnabled, escribaGranolaEnabled, escribaMcpEnabled } from './disabledSurfaces'
import type {
  ContactDto as EscribaContact, DivisionInfoDto, DivisionSegmentDto, InviteDto as EscribaInvite,
  LicenseStatusDto as EscribaLicenseStatus, SyncEvent, SyncStatusDto as EscribaSyncStatus, VaultProfile,
} from './bridge'
import type { GateStatus as EscribaVaultStatus } from './vaultGate'

export type { EscribaContact, EscribaInvite, EscribaLicenseStatus, EscribaSyncStatus, EscribaVaultStatus }

export type EscribaDivisionInfo = Omit<DivisionInfoDto, 'segments'> & {
  segments: (DivisionSegmentDto & { boundary: number | null; pauseMs: number })[]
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
  /** Parts of Yogurt that could take a session out of the vault: off unless this computer asks for them. */
  features: { mcp: boolean; autoExport: boolean; companion: boolean; granola: boolean }
  /** A recording asked for from the menu bar, which the window confirms once it knows who it is shared with. */
  recordingMenu: {
    request: () => Promise<{ token: number; existing: boolean; eventId?: string } | undefined>
    onRequest: (cb: () => void) => () => void
    confirm: (token: number, confirmed: boolean) => Promise<StartResult | undefined>
  }
  onProposal: (cb: (value: McpProposal | null) => void) => () => void
  decideProposal: (token: string, accept: boolean) => Promise<boolean>
  medicalMcp: (action: McpAction, id?: string, reviewed?: string, review?: McpReview) => Promise<McpStatus>
  session: {
    /** opens a note on screen, which is when a missing title is worked out */
    open: (id: string) => Promise<NoteView>
    /** starts notes only if the event still has the note the person saw */
    startExisting: (eventId: string | null, folder: string | undefined, expected: string) => Promise<StartResult>
    /** renames only if the title is still the one the person saw */
    rename: (id: string, title: string, expected: string) => Promise<void>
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
    create: (displayName: string, passphrase: string, remember?: boolean) => Promise<{ recoveryCode: string; profile: VaultProfile }>
    /** La persona confirmó que guardó el código de recuperación: no se vuelve a mostrar. */
    recoverySaved: () => Promise<void>
    unlock: (passphrase: string, remember?: boolean) => Promise<{ profile: VaultProfile }>
    recover: (recoveryCode: string, newPassphrase: string) => Promise<VaultProfile>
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
    onChanged: (cb: (events: SyncEvent[]) => void) => () => void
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
    split: (meetingId: string, seq: number) => Promise<string>
    requestSplit: (meetingId: string, seq: number) => Promise<boolean>
    dismissSplit: (meetingId: string, seq: number) => Promise<boolean>
  }
  license: {
    status: () => Promise<EscribaLicenseStatus>
    activate: (key: string) => Promise<EscribaLicenseStatus>
    remove: () => Promise<EscribaLicenseStatus>
  }
}

/** Yogurt's own bridge, without what Medical turns off. */
export const medicalYogurt = (api: YogurtApi): YogurtApi => ({ ...api, capabilities: medicalCapabilities(api.os, process.env) })

export const escribaPreloadApi: EscribaApi = {
  features: { mcp: escribaMcpEnabled(), autoExport: escribaAutoExportEnabled(), companion: escribaCompanionEnabled(), granola: escribaGranolaEnabled() },
  recordingMenu: {
    request: () => ipcRenderer.invoke('nav:recording-request'),
    onRequest: listen('nav:recording-request'),
    confirm: (token, confirmed) => ipcRenderer.invoke('nav:confirm-recording', token, confirmed),
  },
  onProposal: listen('escriba:mcp:proposal'),
  decideProposal: (token, accept) => ipcRenderer.invoke('escriba:mcp:decision', token, accept),
  medicalMcp: (action, id, reviewed, review) => ipcRenderer.invoke('escriba:medical-mcp', action, id, reviewed, review),
  session: {
    open: id => ipcRenderer.invoke('notes:get', id, 'open'),
    startExisting: (eventId, folder, expected) => ipcRenderer.invoke('meetings:start', eventId, folder, expected),
    rename: (id, title, expected) => ipcRenderer.invoke('meetings:rename', id, title, expected),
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
    recoverySaved: () => ipcRenderer.invoke('escriba:vault:recovery-saved'),
    unlock: (passphrase, remember) => ipcRenderer.invoke('escriba:vault:unlock', { passphrase, remember }),
    recover: (recoveryCode, newPassphrase) => ipcRenderer.invoke('escriba:vault:recover', { recoveryCode, newPassphrase }),
    renameProfile: (expected, name) => ipcRenderer.invoke('escriba:vault:rename-profile', { expected, name }),
    changePassphrase: (currentPassphrase, newPassphrase) => ipcRenderer.invoke('escriba:vault:change-passphrase', { currentPassphrase, newPassphrase }),
    lock: () => ipcRenderer.invoke('escriba:vault:lock'),
    touch: () => ipcRenderer.invoke('escriba:vault:touch'),
    onReady: listen('escriba:vault:ready'),
    onLocked: listen('escriba:vault:locked'),
  },
  sync: {
    status: () => ipcRenderer.invoke('escriba:sync:status'),
    now: () => ipcRenderer.invoke('escriba:sync:now'),
    settings: () => ipcRenderer.invoke('escriba:sync:settings'),
    setSettings: (opts) => ipcRenderer.invoke('escriba:sync:set-settings', opts),
    onStatus: listen('escriba:sync:status'),
    onChanged: listen('escriba:sync:changed'),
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
    onPausesChanged: listen('escriba:division:changed'),
    pauses: (meetingId) => ipcRenderer.invoke('escriba:division:pauses', { meetingId }),
    info: (meetingId) => ipcRenderer.invoke('escriba:division:info', { meetingId }),
    split: (meetingId, seq) => ipcRenderer.invoke('escriba:division:split', { meetingId, seq }),
    requestSplit: (meetingId, seq) => ipcRenderer.invoke('escriba:division:request', { meetingId, seq }),
    dismissSplit: (meetingId, seq) => ipcRenderer.invoke('escriba:division:dismiss', { meetingId, seq }),
  },
  license: {
    status: () => ipcRenderer.invoke('escriba:license:status'),
    activate: (key) => ipcRenderer.invoke('escriba:license:activate', { key }),
    remove: () => ipcRenderer.invoke('escriba:license:remove'),
  },
}
