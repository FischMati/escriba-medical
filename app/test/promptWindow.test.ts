import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ windows: [] as any[], notices: [] as any[], handlers: new Map<string, Function>(), dark: false, theme: new Set<() => void>() }))
vi.mock('electron', () => ({
  BrowserWindow: class {
    options: any; dead = false; listeners = new Map<string, Array<() => void>>()
    webContents = { send: vi.fn() }
    setBackgroundColor = vi.fn()
    constructor(options: any) { this.options = options; state.windows.push(this) }
    on(event: string, fn: () => void) { this.listeners.set(event, [...this.listeners.get(event) ?? [], fn]) }
    once(event: string, fn: () => void) { this.on(event, fn) }
    destroy() { this.dead = true; this.listeners.get('closed')?.forEach(fn=>fn()) }
    isDestroyed() { return this.dead }
    loadFile() { return Promise.resolve() }
  },
  ipcMain: { handle: (name: string, fn: Function) => state.handlers.set(name, fn) },
  Notification: class {
    static isSupported() { return true }
    close = vi.fn(); show = vi.fn(); listeners = new Map<string, () => void>()
    constructor(public options: { title: string; body?: string }) { state.notices.push(this) }
    on(event: string, fn: () => void) { this.listeners.set(event, fn) }
  },
  nativeTheme: {
    get shouldUseDarkColors() { return state.dark },
    on: (_name: string, fn: () => void) => state.theme.add(fn),
    removeListener: (_name: string, fn: () => void) => state.theme.delete(fn),
  },
  screen: { getPrimaryDisplay: () => ({workArea:{x:0,y:0,width:1200,height:800}}) },
}))
vi.mock('../src/main/float', async (real) => ({ ...(await real<typeof import('../src/main/float')>()), floatOverFullScreen: vi.fn() }))
let prompts: ReturnType<typeof import('../src/main/prompts').createPrompts>
beforeEach(async () => {
  vi.stubEnv('YOGURT_BACKGROUND', '0'); vi.resetModules()
  state.windows.length = 0; state.notices.length = 0; state.handlers.clear(); state.theme.clear(); state.dark = false
  const { createPrompts } = await import('../src/main/prompts')
  prompts = createPrompts({ windowVisible:()=>true,takeNotes:vi.fn(),stop:vi.fn(),dismissed:vi.fn(),keepGoing:vi.fn(),dismissStop:vi.fn(),open:vi.fn()})
})
afterEach(() => { prompts.hide(); vi.unstubAllEnvs() })
it('gives both prompts the same compact frame and top-right placement', () => {
  prompts.offer({key:'call',app:'Zoom',title:'Design review'} as any)
  expect(state.windows[0].options).toMatchObject({width:381,height:60,x:803,y:12,focusable:false,backgroundColor:'#FFFFFF'})
  prompts.askStop({id:'meeting',title:'Design review'} as any)
  expect(state.windows[1].options).toMatchObject({width:381,height:60,x:803,y:12,focusable:true})
})
it("a Mac's Take notes card is a non-activating panel, so its X never brings Yogurt forward; Windows and Linux make it a tool window that never takes focus", async () => {
  prompts.offer({key:'call',app:'Zoom',title:''} as any)
  expect(state.windows[0].options.type).toBe('panel')
  prompts.askStop({id:'meeting',title:'Design review'} as any)
  // the stop card takes keyboard focus for its buttons, so it stays a plain window
  expect(state.windows.at(-1).options.type).toBeUndefined()
  prompts.hide()
  const { createPrompts } = await import('../src/main/prompts')
  const pc = createPrompts({ windowVisible:()=>true,takeNotes:vi.fn(),stop:vi.fn(),dismissed:vi.fn(),keepGoing:vi.fn(),dismissStop:vi.fn(),open:vi.fn(),os:'win32'})
  pc.offer({key:'call',app:'Zoom',title:''} as any)
  expect(state.windows.at(-1).options).toMatchObject({type:'toolbar',focusable:false,skipTaskbar:true})
  pc.hide()
  const linux = createPrompts({windowVisible:()=>true,takeNotes:vi.fn(),stop:vi.fn(),dismissed:vi.fn(),keepGoing:vi.fn(),dismissStop:vi.fn(),open:vi.fn(),os:'linux'})
  // Linux: a card that never takes focus is a notification, which window managers never focus (#193); the stop card takes it
  linux.offer({key:'call',app:'Zoom',title:''} as any)
  expect(state.windows.at(-1).options).toMatchObject({type:'notification',focusable:false})
  linux.askStop({id:'meeting',title:'Design review'} as any)
  expect(state.windows.at(-1).options).toMatchObject({type:'toolbar',focusable:true})
  linux.hide()
})
it('uses the current app appearance and updates the native background without leaking listeners', () => {
  state.dark = true
  prompts.offer({key:'call',app:'Zoom',title:''} as any)
  const win = state.windows[0]
  expect(win.options.backgroundColor).toBe('#29292B')
  state.dark = false; state.theme.forEach(fn=>fn())
  expect(win.setBackgroundColor).toHaveBeenCalledWith('#FFFFFF')
  prompts.hide()
  expect(state.theme.size).toBe(0)
})


/** Real meeting lifecycle, with only the native windows and notifications replaced. */
async function recording() {
  const meeting = await import('../src/main/meeting')
  const { openStore } = await import('../src/main/store')
  const store = openStore(':memory:')
  meeting.initMeetings(store)
  const m = meeting.startMeeting({ title: 'Review fixture', event: null, app: null })
  const stop = vi.fn(meeting.stopMeeting), keepGoing = vi.fn(), dismissStop = vi.fn(), open = vi.fn()
  const { createPrompts } = await import('../src/main/prompts')
  prompts.hide()
  prompts = createPrompts({ windowVisible: () => false, takeNotes: vi.fn(), stop, dismissed: vi.fn(), keepGoing, dismissStop, open })
  prompts.askStop(m)
  return { ...meeting, store, m, stop, keepGoing, dismissStop, open, card: state.windows.at(-1), notice: state.notices.at(-1) }
}

it('stopping by hand immediately closes the stop card and its native notification', async () => {
  const r = await recording()
  try {
    r.stopMeeting(r.m.id)
    expect(r.card.isDestroyed()).toBe(true)
    expect(r.notice.close).toHaveBeenCalledOnce()
    expect(prompts.notice()).toBeNull()
    expect(state.handlers.get('prompt:state')!()).toBeNull()
    r.notice.listeners.get('click')!()
    expect(r.stop).not.toHaveBeenCalled()
  } finally { r.store.close() }
})

it('closes at capture stop even when saving the stopped state fails', async () => {
  const r = await recording()
  const save = vi.spyOn(r.store, 'updateMeeting').mockImplementation(() => { throw new Error('Disk full') })
  try {
    expect(r.stopMeeting(r.m.id)?.stopSavePending).toBe(true)
    expect(r.card.isDestroyed()).toBe(true)
    expect(r.notice.close).toHaveBeenCalledOnce()
  } finally { save.mockRestore(); r.store.close() }
})

it('stopping a different stored recording leaves the active meeting card and notification alone', async () => {
  const r = await recording()
  try {
    const other = r.store.createMeeting({ ...r.m, title: 'Other fixture' })
    r.stopMeeting(other.id)
    expect(r.activeMeeting()?.id).toBe(r.m.id)
    expect(r.card.isDestroyed()).toBe(false)
    expect(r.notice.close).not.toHaveBeenCalled()
    expect(state.handlers.get('prompt:state')!()).toMatchObject({ meetingId: r.m.id })
  } finally { r.store.close() }
})

it.each(['stop', 'keep-going', 'close', 'notification'] as const)('a stale %s action just closes without stopping or snoozing another recording', async action => {
  const r = await recording()
  try {
    r.stopMeeting(r.m.id)
    const next = r.startMeeting({ title: 'Next fixture', event: null, app: null })
    // A late/stale presentation must remain harmless even after the lifecycle event was missed.
    prompts.askStop(r.m)
    const card = state.windows.at(-1), notice = state.notices.at(-1)
    if (action === 'notification') notice.listeners.get('click')!()
    else state.handlers.get('prompt:act')!({}, action)
    expect(card.isDestroyed()).toBe(true)
    expect(notice.close).toHaveBeenCalledOnce()
    expect(prompts.notice()).toBeNull()
    expect(r.stop).not.toHaveBeenCalled()
    expect(r.keepGoing).not.toHaveBeenCalled()
    expect(r.dismissStop).not.toHaveBeenCalled()
    expect(r.activeMeeting()?.id).toBe(next.id)
    expect(r.store.meeting(r.m.id)?.state).toBe('stopped')
  } finally { r.store.close() }
})

it('Stop on an already-ended meeting closes the stale card and leaves its summary alone', async () => {
  const r = await recording()
  try {
    r.stopMeeting(r.m.id)
    r.store.setNotes(r.m.id, { mine: 'Original notes', enhanced: 'Existing summary' })
    prompts.askStop(r.m)
    const card = state.windows.at(-1), notice = state.notices.at(-1)
    state.handlers.get('prompt:act')!({}, 'stop')
    expect(card.isDestroyed()).toBe(true)
    expect(notice.close).toHaveBeenCalledOnce()
    expect(r.stop).not.toHaveBeenCalled()
    expect(r.keepGoing).not.toHaveBeenCalled()
    expect(r.dismissStop).not.toHaveBeenCalled()
    expect(r.activeMeeting()).toBeNull()
    expect(r.store.notes(r.m.id)).toMatchObject({ mine: 'Original notes', enhanced: 'Existing summary' })
  } finally { r.store.close() }
})

it.each(['stop', 'keep-going', 'notification'] as const)('the live %s action still works and closes both surfaces', async action => {
  const r = await recording()
  try {
    if (action === 'notification') r.notice.listeners.get('click')!()
    else state.handlers.get('prompt:act')!({}, action)
    expect(r.card.isDestroyed()).toBe(true)
    expect(r.notice.close).toHaveBeenCalledOnce()
    if (action === 'keep-going') {
      expect(r.keepGoing).toHaveBeenCalledOnce()
      expect(r.activeMeeting()?.id).toBe(r.m.id)
    } else {
      expect(r.stop).toHaveBeenCalledWith(r.m.id)
      expect(r.store.meeting(r.m.id)?.state).toBe('stopped')
    }
  } finally { r.store.close() }
})

it('preserves the informational call-ended notice after closing the obsolete stop question', async () => {
  const r = await recording()
  try {
    r.stopMeeting(r.m.id)
    prompts.stopped(r.m)
    expect(r.card.isDestroyed()).toBe(true)
    expect(r.notice.close).toHaveBeenCalledOnce()
    expect(prompts.notice()?.title).toBe('Recording stopped when the call ended.')
    prompts.clickNotice()
    expect(r.open).toHaveBeenCalledWith(r.m.id)
    expect(r.stop).not.toHaveBeenCalled()
  } finally { r.store.close() }
})

it('a recording cut by the computer going to sleep says so even with the window open, without its title, and opens its note', async () => {
  const r = await recording()
  try {
    const { createPrompts } = await import('../src/main/prompts')
    prompts.hide(); state.notices.length = 0
    prompts = createPrompts({ windowVisible: () => true, takeNotes: vi.fn(), stop: r.stop, dismissed: vi.fn(), keepGoing: vi.fn(), dismissStop: vi.fn(), open: r.open })
    r.stopMeeting(r.m.id)
    prompts.stopped(r.m, true)
    expect(state.notices).toHaveLength(1)
    expect(state.notices[0].show).toHaveBeenCalledOnce()
    expect(state.notices[0].options.title).toBe('La grabación se detuvo porque la computadora entró en reposo.')
    expect(JSON.stringify(state.notices[0].options)).not.toContain(r.m.title)
    state.notices[0].listeners.get('click')!()
    expect(r.open).toHaveBeenCalledExactlyOnceWith(r.m.id)
    // the end of a call is seen on the open window
    prompts.stopped(r.m)
    expect(state.notices).toHaveLength(1)
  } finally { r.store.close() }
})

it('Close hides the card and system notification without stopping or snoozing the recording', async () => {
  const r = await recording()
  try {
    state.handlers.get('prompt:act')!({}, 'close')
    expect(r.card.isDestroyed()).toBe(true)
    expect(r.notice.close).toHaveBeenCalledOnce()
    expect(prompts.notice()).toBeNull()
    expect(r.dismissStop).toHaveBeenCalledOnce()
    expect(r.stop).not.toHaveBeenCalled()
    expect(r.keepGoing).not.toHaveBeenCalled()
    expect(r.activeMeeting()?.id).toBe(r.m.id)
  } finally { r.store.close() }
})

it('a withdrawn call-ended notification can no longer open its note', async () => {
  const r = await recording()
  try {
    prompts.stopped(r.m)
    const notice = state.notices.at(-1)
    prompts.hide()
    notice.listeners.get('click')!()
    expect(notice.close).toHaveBeenCalledOnce()
    expect(r.open).not.toHaveBeenCalled()
  } finally { r.store.close() }
})

const reminder = { id: 'fixture', title: 'Standup', start: 1_000_000, end: 4_000_000, url: 'https://call.example/fixture', attendees: [{ name: 'Guest', email: 'guest@example.test' }] }
const liveCall = { key: 'fixture', app: 'Zoom', title: 'Standup', event: reminder }

it('uses one wider card for the reminder and its handoff, with no native banner on either', async () => {
  const { createPrompts } = await import('../src/main/prompts')
  prompts = createPrompts({ windowVisible:()=>false,takeNotes:vi.fn(),stop:vi.fn(),dismissed:vi.fn(),keepGoing:vi.fn(),dismissStop:vi.fn(),open:vi.fn() })
  const closeReminder = prompts.remind(reminder, vi.fn())
  const card = state.windows.at(-1)
  expect(card.options).toMatchObject({ width: 520, height: 60, type: 'panel', focusable: false })
  expect(state.handlers.get('prompt:state')!()).toMatchObject({ kind: 'reminder', title: 'Standup', start: reminder.start, end: reminder.end })
  closeReminder(liveCall)
  prompts.offer(liveCall) // Watcher's offer follows its read/pre-call tick.
  expect(state.windows).toHaveLength(1)
  expect(card.dead).toBe(false)
  expect(card.webContents.send).toHaveBeenCalledExactlyOnceWith('prompt:state', expect.objectContaining({ kind: 'start', key: liveCall.key }))
  closeReminder()
  expect(card.dead).toBe(false)
  expect(state.notices).toHaveLength(0)
  expect(prompts.notice()).toBeNull()
})

it('Not now leaves the later call offer available and a stale reminder cleanup cannot close it', () => {
  const accept = vi.fn(), closeReminder = prompts.remind(reminder, accept)
  state.handlers.get('prompt:act')!({}, 'close')
  expect(accept).not.toHaveBeenCalled()
  expect(state.windows[0].dead).toBe(true)
  closeReminder(liveCall)
  expect(state.windows).toHaveLength(1)
  prompts.offer(liveCall)
  closeReminder()
  expect(state.windows).toHaveLength(2)
  expect(state.windows[1].dead).toBe(false)
})

it('accepts Join and record once and ignores a queued join action after the handoff', () => {
  const accept = vi.fn()
  prompts.remind(reminder, accept)
  state.handlers.get('prompt:act')!({}, 'join-record')
  state.handlers.get('prompt:act')!({}, 'join-record')
  expect(accept).toHaveBeenCalledOnce()
  expect(state.windows[0].dead).toBe(true)
  const closeReminder = prompts.remind(reminder, accept)
  closeReminder(liveCall)
  state.handlers.get('prompt:act')!({}, 'join-record')
  expect(state.windows.at(-1).dead).toBe(false)
  expect(accept).toHaveBeenCalledOnce()
})

it('only keeps one live card when another reminder or a stop question replaces it', () => {
  const closeOld = prompts.remind(reminder, vi.fn())
  prompts.remind({ ...reminder, id: 'other' }, vi.fn())
  closeOld()
  expect(state.windows.filter(w => !w.dead)).toHaveLength(1)
  prompts.askStop({ id: 'recording', title: 'Standup' } as any)
  expect(state.windows.filter(w => !w.dead)).toHaveLength(1)
  expect(state.handlers.get('prompt:state')!()).toMatchObject({ kind: 'stop' })
})

async function reminderFlow() {
  const { createPreCall } = await import('../src/main/preCall')
  const { Watcher, NEW_CALL_MS } = await import('../src/main/watch')
  const { watchIds } = await import('../src/main/callNames')
  const { callAppName } = await import('../src/main/detect')
  const bundleId = watchIds(null)[0], app = callAppName(bundleId)!
  let now = reminder.start - 180_000, live = false, recording: any = null
  const reading = () => ({ events: [reminder], micApps: live ? [{ bundleId, name: app }] : [] })
  const join = vi.fn(async () => {})
  const preCall = createPreCall({
    now: () => now, enabled: () => true, ready: () => !recording,
    read: async () => reading(), freshEvents: async () => [reminder], available: () => true,
    prepare: () => 'fixture-note', valid: () => true, open: () => prompts.hide(), unavailable: vi.fn(), join,
    canRecord: async () => true, earlyStart: async () => false,
    start: (id, app) => { recording = { id, app, state: 'recording', startedAt: now }; prompts.hide(); watcher.joined(id); watcher.cleared(); return true },
    notify: prompts.remind, observe: vi.fn(), othersPresent: () => false, changed: vi.fn(),
  })
  const watcher = new Watcher({
    now: () => now, read: async () => { const r = reading(); await preCall.tick(r); return r },
    active: () => recording, bindApp: () => undefined,
    offer: p => { if (!preCall.armed()) prompts.offer(p) }, askStop: vi.fn(), hide: prompts.hide,
  })
  return { watcher, preCall, join, live: () => { live = true }, start: () => { now = reminder.start },
    end: () => { live = false; now += NEW_CALL_MS + 1 } }
}

it('the real watcher and reminder controller hand off in place and close the pinned offer when the call ends', async () => {
  const f = await reminderFlow()
  await f.watcher.tick()
  const card = state.windows[0]
  f.start(); f.live(); await f.watcher.tick(); await f.watcher.tick()
  expect(state.windows).toHaveLength(1)
  expect(card.dead).toBe(false)
  expect(state.handlers.get('prompt:state')!()).toMatchObject({ kind: 'start' })
  f.end(); await f.watcher.tick()
  expect(card.dead).toBe(true)
})

it('Join and record suppresses Take notes throughout accepting, the pre-call wait and recording', async () => {
  const f = await reminderFlow(); await f.watcher.tick()
  state.handlers.get('prompt:act')!({}, 'join-record')
  f.live(); await f.watcher.tick()
  await vi.waitFor(() => expect(f.join).toHaveBeenCalledOnce())
  await f.watcher.tick()
  expect(f.preCall.armed()).toBe(true)
  expect(state.handlers.get('prompt:state')!()).toBeNull()
  f.start(); await f.watcher.tick(); await f.watcher.tick()
  expect(state.windows).toHaveLength(1)
  expect(state.windows[0].dead).toBe(true)
  expect(f.preCall.state()).toBeNull()
})

it('Not now closes only the reminder; the real watcher still offers Take notes at call start', async () => {
  const f = await reminderFlow(); await f.watcher.tick()
  state.handlers.get('prompt:act')!({}, 'close')
  f.start(); f.live(); await f.watcher.tick()
  expect(state.windows).toHaveLength(2)
  expect(state.windows[0].dead).toBe(true)
  expect(state.windows[1].dead).toBe(false)
  expect(state.handlers.get('prompt:state')!()).toMatchObject({ kind: 'start' })
  expect(f.join).not.toHaveBeenCalled()
})
