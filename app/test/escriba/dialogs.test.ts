import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement, isValidElement, type FunctionComponent, type ReactNode } from 'react'
import { ContactsPage } from '../../src/renderer/src/escriba/ContactsPage'
import { MedicalContext, type ShareChoice } from '../../src/renderer/src/escriba/MedicalTools'
import { SessionDialog } from '../../src/renderer/src/escriba/SessionDialog'
import { EscribaShell } from '../../src/renderer/src/escriba/Shell'

// Keeps the state of each component by its place and key, as React does, without a browser.
type Instance = { type: unknown; values: unknown[]; refs: { current: unknown }[]; effects: { deps?: unknown[]; cleanup?: (() => void) | void }[]; at: number[] }
const tree = vi.hoisted(() => ({ now: undefined as unknown, due: [] as (() => void)[], context: new Map<unknown, unknown>() }))
vi.mock('react', async original => {
  const now = () => tree.now as Instance
  const effect = (run: () => void | (() => void), deps?: unknown[]) => {
    const own = now(), i = own.at[2]++, last = own.effects[i]
    if (last && deps && deps.every((dep, n) => dep === last.deps?.[n])) return
    own.effects[i] = { deps }
    tree.due.push(() => { last?.cleanup?.(); own.effects[i].cleanup = run() })
  }
  return { ...await original<typeof import('react')>(), useEffect: effect, useLayoutEffect: effect,
    useContext: (context: unknown) => tree.context.get(context) ?? null,
    useState: (initial: unknown) => {
      const { values, at } = now(), i = at[0]++
      if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
      return [values[i], (next: unknown) => { values[i] = typeof next === 'function' ? next(values[i]) : next }]
    },
    useRef: (initial: unknown) => { const { refs, at } = now(), i = at[1]++; return refs[i] ??= { current: initial } },
  }
})
type Host = { tag: string; props: Record<string, unknown>; text: string }
let instances: Map<string, Instance>, hosts: Host[], root: ReactNode
const unmount = (own: Instance) => own.effects.forEach(e => e.cleanup?.())
function draw(node: ReactNode, path: string, seen: Set<string>): string {
  if (Array.isArray(node)) return node.map((child, i) => draw(child, path + '/' + (isValidElement(child) && child.key != null ? child.key : i), seen)).join('')
  if (!isValidElement<Record<string, unknown>>(node)) return typeof node === 'string' || typeof node === 'number' ? String(node) : ''
  const { type, props } = node, at = path + '#' + (node.key ?? '')
  if (typeof type === 'function') {
    let own = instances.get(at)
    if (own?.type !== type) { if (own) unmount(own); own = { type, values: [], refs: [], effects: [], at: [] }; instances.set(at, own) }
    seen.add(at); own.at = [0, 0, 0]; tree.now = own
    return draw((type as FunctionComponent<typeof props>)(props) as ReactNode, at, seen)
  }
  if (type === MedicalContext as unknown) tree.context.set(type, props.value)
  const host = typeof type === 'string' ? { tag: type, props, text: '' } : undefined
  if (host) hosts.push(host)
  if (props.ref) (props.ref as { current: unknown }).current ??= { showModal: vi.fn(), close: vi.fn(), dispatchEvent: (e: Event) => (hosts.find(h => h.props.ref === props.ref)!.props.onCancel as (e: Event) => void)(e) }
  const text = draw(props.children as ReactNode, at, seen)
  if (host) host.text = text
  return text
}
async function settle() {
  for (let i = 0; i < 12; i++) {
    const seen = new Set<string>()
    hosts = []; draw(root, '', seen)
    for (const [at, own] of instances) if (!seen.has(at)) { unmount(own); instances.delete(at) }
    for (const run of tree.due.splice(0)) run()
    await Promise.resolve()
  }
}
const all = (tag: string, text: string) => hosts.filter(h => h.tag === tag && (h.text.includes(text) || h.props['aria-label'] === text))
const button = (text: string) => all('button', text)[0]
const click = (host: Host) => { (host.props.onClick as () => void)(); return settle() }
const dialog = (id: string) => hosts.find(h => h.props['data-testid'] === id)
const checked = () => hosts.filter(h => h.tag === 'label' && hosts.some(i => i.props.name === 'recipient' && i.props.checked && (h.props.children as { props?: unknown }[])[0]?.props === i.props)).map(h => h.text)
const pending = <T,>() => { let resolve!: (value: T) => void; return { promise: new Promise<T>(r => { resolve = r }), resolve } }
const choose = (about = '', initial?: string, resume?: string[]) => {
  const answer = (tree.context.get(MedicalContext) as { choose: (about: string, initial?: string, resume?: string[]) => Promise<ShareChoice> }).choose(about, initial, resume)
  return settle().then(() => ({ answer }))
}

const contact = { id: 'lucia', displayName: 'Lucía', status: 'active', verified: true, safetyNumber: '12345 67890' }
const off = () => vi.fn()
let escriba: Record<'vault' | 'sync' | 'license' | 'contacts' | 'session', Record<string, unknown>> & { onProposal: unknown; decideProposal: unknown }
let propose: (value: unknown) => void
let keys: Set<(e: unknown) => void>
beforeEach(() => {
  instances = new Map(); tree.context.clear(); tree.due = []
  escriba = {
    vault: { status: async () => ({ exists: true, ready: true, unlocked: true }), onReady: off, onLocked: off },
    sync: { status: async () => ({ at: 1, online: true }), onStatus: off, onChanged: off, settings: async () => ({ syncEnabled: true, relayUrl: '' }) },
    license: { status: async () => null },
    contacts: { list: async () => [contact], invitesList: async () => [] },
    session: {}, onProposal: (cb: typeof propose) => { propose = cb; return vi.fn() }, decideProposal: vi.fn(),
  }
  keys = new Set()
  const target = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
  vi.stubGlobal('document', { documentElement: { dataset: {}, addEventListener: (_: string, on: (e: unknown) => void) => keys.add(on), removeEventListener: (_: string, on: (e: unknown) => void) => keys.delete(on) } })
  vi.stubGlobal('window', { ...target, dispatchEvent: vi.fn(), matchMedia: () => ({ ...target, matches: false }), escriba, yogurt: {
    nav: { onGo: off }, settings: { get: async () => ({ transcriptionTiming: 'live' }) }, meetings: { get: async () => ({ id: 's', state: 'done' }), onChange: off },
  } })
})
afterEach(() => { instances.forEach(unmount); vi.unstubAllGlobals() })

it('a new start request never keeps the contact or the timing chosen for the one it replaces', async () => {
  root = createElement(EscribaShell, null, null)
  await settle()
  // from Contacts, then from the menu bar with the first dialog still open
  const fromContacts = await choose('', 'lucia')
  expect(checked()[0]).toContain('Lucía')
  const fromMenu = await choose()
  expect(await fromContacts.answer).toBeUndefined()
  expect(checked()[0]).toContain('Solo para mí')
  await click(button('Grabar en privado'))
  expect(await fromMenu.answer).toBeNull()
  // resuming a shared session starts at the end, also over another request
  await choose('', 'lucia')
  expect(button('Grabar y compartir en vivo')).toBeDefined()
  const resumed = await choose('s', undefined, ['lucia'])
  await click(button('Reanudar y enviar al terminar'))
  expect(await resumed.answer).toEqual({ recipients: ['lucia'], when: 'end' })
  expect(dialog('medical-start')).toBeUndefined()
})

it('asking again for the same recording keeps the contact, and asking for another meeting does not', async () => {
  root = createElement(EscribaShell, null, null)
  await settle()
  const pick = async () => {
    const { props } = hosts.filter(h => h.tag === 'input' && h.props.name === 'recipient')[1]
    ;(props.onChange as () => void)(); await settle()
    expect(button('Grabar y compartir en vivo')).toBeDefined()
  }
  // the button, then the shortcut with the dialog still open
  const first = await choose()
  await pick()
  const again = await choose()
  expect(await first.answer).toBeUndefined()
  await click(button('Grabar y compartir en vivo'))
  expect(await again.answer).toEqual({ recipients: ['lucia'], when: 'live' })
  // two meetings of the calendar in the menu bar
  await choose('control')
  await pick()
  await choose('consulta')
  expect(checked()[0]).toContain('Solo para mí')
  expect(button('Grabar en privado')).toBeDefined()
})

it('the voice of a turn cannot change while the previous changes are being saved', async () => {
  const saving = pending<void>()
  const row = (seq: number, label: string) => ({ seq, text: 'Frase ' + seq, startMs: seq * 1000, label, estimated: false })
  const turns = vi.fn(() => saving.promise)
  Object.assign(escriba.session, { turns, details: async () => ({ mine: true, contacts: [], voices: [], revision: 1, hasTranscript: true }),
    review: async () => ({ rows: [row(1, 'Voz 1'), row(2, 'Marta')], voices: [{ label: 'Voz 1', count: 1 }, { label: 'Marta', count: 1 }], revision: 1 }) })
  root = createElement(SessionDialog, { id: 's', voices: true, close: vi.fn() })
  await settle()
  ;(hosts.find(h => h.tag === 'select')!.props.onChange as (e: unknown) => void)({ target: { value: 'all' } })
  await settle()
  const fields = () => hosts.filter(h => (h.tag === 'input' && String(h.props['aria-label']).startsWith('Nombre en')) || 'aria-pressed' in h.props)
  await click(fields()[0])
  expect(fields()).toHaveLength(4)
  expect(fields().some(f => f.props.disabled)).toBe(false)
  await click(button('Guardar voces'))
  expect(turns).toHaveBeenCalledExactlyOnceWith('s', 1, { 1: 'Marta' })
  expect(fields().every(f => f.props.disabled)).toBe(true)
  saving.resolve(); await settle()
  expect(fields().some(f => f.props.disabled)).toBe(false)
})

it('an invitation or a code that arrives late does not reopen the steps the person left', async () => {
  const invite = pending<{ code: string }>(), joined = pending<typeof contact>()
  Object.assign(escriba.contacts, { inviteCreate: () => invite.promise, inviteJoin: () => joined.promise })
  root = createElement(ContactsPage)
  await settle()
  await click(button('Agregar contacto'))
  await click(button('Crear invitación'))
  await click(button('Cancelar'))
  escriba.contacts.invitesList = async () => [{ inviteId: 'i', label: 'Consultorio' }]
  invite.resolve({ code: 'ABCDE' }); await settle()
  expect(all('h3', 'Compartí tu código')).toHaveLength(0)
  expect(all('span', 'Consultorio')).toHaveLength(1)
  await click(button('Agregar contacto'))
  await click(button('Tengo un código'))
  ;(hosts.find(h => h.tag === 'form')!.props.onSubmit as (e: unknown) => void)({ preventDefault: vi.fn() })
  await settle()
  await click(button('Volver'))
  joined.resolve(contact); await settle()
  expect(all('h3', 'Contacto agregado')).toHaveLength(0)
  expect(all('h3', 'Vincular un contacto')).toHaveLength(1)
  // whoever waits still sees the result
  await click(button('Crear invitación'))
  expect(all('h3', 'Compartí tu código')).toHaveLength(1)
})

it('Escape asks the owner of the dialog, which stays open while a decision is pending', async () => {
  const decision = pending<boolean>()
  escriba.decideProposal = vi.fn(() => decision.promise)
  root = createElement(EscribaShell, null, null)
  await settle()
  await choose()
  propose({ token: 't', title: 'Control anual', shared: false, kind: 'text', changes: [{ turn: 1, before: 'a', after: 'b' }] })
  await settle()
  // over another dialog, the one opened last is the one that Escape is for.
  // Chromium closes a dialog on the second or third Escape even if its cancel event is prevented: the key itself has to be.
  const escape = async () => {
    const key = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() }
    keys.forEach(on => on(key)); await settle()
    expect(key.preventDefault).toHaveBeenCalledOnce()
  }
  await click(button('Guardar cambios'))
  await escape()
  expect(dialog('medical-proposal')).toBeDefined()
  decision.resolve(false); await settle()
  expect(dialog('medical-proposal')!.text).toContain('La propuesta ya no está disponible')
  await escape()
  expect(dialog('medical-proposal')).toBeUndefined()
  expect(escriba.decideProposal).toHaveBeenCalledOnce()
  expect(dialog('medical-start')).toBeDefined()
  await escape()
  expect(dialog('medical-start')).toBeUndefined()
})
