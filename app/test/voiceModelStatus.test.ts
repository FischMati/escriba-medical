import { afterEach, expect, it, vi } from 'vitest'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { VoiceModelStatus } from '../src/renderer/src/components/VoiceModelStatus'
import type { VoiceModelState } from '../src/shared/beta'

const hooks = vi.hoisted(() => ({ cells: [] as any[], index: 0, effect: undefined as (() => () => void) | undefined }))
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const i = hooks.index++
    if (!(i in hooks.cells)) hooks.cells[i] = initial
    return [hooks.cells[i], (value: unknown) => { hooks.cells[i] = value }]
  },
  useRef: (initial: unknown) => {
    const i = hooks.index++
    if (!(i in hooks.cells)) hooks.cells[i] = { current: initial }
    return hooks.cells[i]
  },
  useEffect: (effect: () => () => void) => { hooks.effect = effect },
}))
const render = () => { hooks.index = 0; return VoiceModelStatus() }
function elements(node: ReactNode): ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, any>>(node)) return []
  return [node, ...elements(node.props.children)]
}
afterEach(() => { hooks.cells = []; hooks.effect = undefined; vi.unstubAllGlobals() })

it.each([
  [{ phase: 'off' }, ''],
  [{ phase: 'waiting' }, 'Waiting to download'],
  [{ phase: 'downloading', fraction: .42 }, 'Downloading · 42%'],
  [{ phase: 'ready' }, 'Ready'],
  [{ phase: 'failed' }, "Couldn't download"],
] as const)('renders the %j state as its own status line', (state, text) => {
  hooks.cells = [state]
  const html = renderToStaticMarkup(createElement(() => render()))
  if (state.phase === 'off') expect(html).toBe('')
  else {
    expect(html.replaceAll('&#x27;', "'")).toContain(text)
    expect(html).toContain('data-testid="voice-model-status"')
    expect(html).toContain('role="status"')
  }
  expect(html.includes('Retry download')).toBe(state.phase === 'failed')
  expect(html.includes('role="progressbar"')).toBe(state.phase === 'downloading')
  if (state.phase === 'waiting') expect(html).toContain('data-icon="Clock"')
  if (state.phase === 'ready') {
    expect(html).toContain('data-icon="Check"')
    expect(html).not.toContain('sr-only')
  }
  if (state.phase === 'failed') {
    expect(html).toContain('data-icon="CircleAlert"')
    expect(html).toContain('text-danger')
  }
})

it.each([[.42, 42], [1, 100], [-.1, 0], [1.1, 100]])('reports actual download progress %s without declaring the model ready', (fraction, percent) => {
  hooks.cells = [{ phase: 'downloading', fraction }]
  const html = renderToStaticMarkup(render()!)
  expect(html).toContain(`aria-valuenow="${percent}"`)
  expect(html).toContain(`style="width:${percent}%"`)
  expect(html).toContain(`aria-label="The voice model is downloading (${percent}%)."`)
  expect(html).not.toContain('data-icon="Check"')
  expect(html).not.toContain('>Ready<')
})

it('retries from the button once while pending and leaves a failed retry available', async () => {
  let reject!: (error: Error) => void
  const retry = vi.fn(() => new Promise<void>((_resolve, no) => { reject = no }))
  vi.stubGlobal('window', { yogurt: { voiceModel: { retry } } })
  hooks.cells = [{ phase: 'failed' }]
  const button = () => elements(render()).find(e => e.props['data-testid'] === 'voice-model-retry')!
  const pending = button().props.onClick()
  expect(button().props.disabled).toBe(true)
  expect(button().props.children).toBe('Retrying…')
  await button().props.onClick()
  expect(retry).toHaveBeenCalledTimes(1)
  reject(new Error('IPC unavailable')); await pending
  expect(button().props.disabled).toBe(false)
  expect(renderToStaticMarkup(render()!)).toContain('restart the download')
  retry.mockResolvedValue(undefined)
  await button().props.onClick()
  expect(retry).toHaveBeenCalledTimes(2)
  expect(renderToStaticMarkup(render()!)).not.toContain('restart the download')
})

it('subscribes before reading, preserves newer events and unsubscribes on leaving Settings', async () => {
  let resolve!: (state: VoiceModelState) => void, changed!: (state: VoiceModelState) => void
  const off = vi.fn()
  vi.stubGlobal('window', { yogurt: { voiceModel: {
    state: () => new Promise<VoiceModelState>(yes => { resolve = yes }),
    onState: (callback: typeof changed) => { changed = callback; return off },
  } } })
  render()
  const cleanup = hooks.effect!()
  changed({ phase: 'ready' })
  resolve({ phase: 'waiting' }); await Promise.resolve()
  expect(renderToStaticMarkup(render()!)).toContain('>Ready<')
  cleanup()
  expect(off).toHaveBeenCalledOnce()
})
