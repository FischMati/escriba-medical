import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Title } from '../src/renderer/src/screens/Note'
import { PageUndo } from '../src/renderer/src/pageUndo'
import { toasts } from '../src/renderer/src/components/TrashToast'

const hooks = vi.hoisted(() => ({ values: [] as any[], refs: [] as { current: any }[], effects: [] as { deps: unknown[]; run: () => void | (() => void); cleanup?: () => void; pending: boolean }[], state: 0, ref: 0, effect: 0 }))
vi.mock('react', async original => {
  const effect = (run: () => void | (() => void), deps: unknown[]) => {
    const index = hooks.effect++, old = hooks.effects[index]
    hooks.effects[index] = { deps, run, cleanup: old?.cleanup, pending: !old || deps.some((value, i) => value !== old.deps[i]) }
  }
  return { ...await original<typeof import('react')>(),
    useState: (initial: unknown) => { const index = hooks.state++; if (!(index in hooks.values)) hooks.values[index] = initial; return [hooks.values[index], (value: unknown) => { hooks.values[index] = value }] },
    useRef: (initial: unknown) => { const index = hooks.ref++; return hooks.refs[index] ?? (hooks.refs[index] = { current: initial }) },
    useEffect: effect, useLayoutEffect: effect,
  }
})

let page: PageUndo, title: string, meeting: { id: string; title: string }, editing: boolean, input: any, heading: any
let nativeValues: string[], nativeIndex: number
const rename = vi.fn(async () => {})
const node = { value: '', selectionStart: 0, selectionEnd: 0, focus: vi.fn(), select: vi.fn(), scrollIntoView: vi.fn(), blur: () => { input.props.onBlur(); render() } }
const onEdit = (value: boolean) => { editing = value; render() }
function render() {
  hooks.state = 0; hooks.ref = 0; hooks.effect = 0
  if (meeting.title !== title) meeting = { ...meeting, title }
  const tree = Title({ meeting, editing, onEdit, pageUndo: page })
  ;[heading, input] = tree.props.children
  input.props.ref.current = node
  node.value = input.props.value
  for (const effect of hooks.effects) if (effect.pending) { effect.pending = false; effect.cleanup?.(); effect.cleanup = effect.run() || undefined }
}
function change(value: string, inputType = 'insertText') {
  node.value = value
  input.props.onChange({ target: node, nativeEvent: { inputType } })
  render()
}
function type(value: string) {
  nativeValues = nativeValues.slice(0, nativeIndex + 1); nativeValues.push(value); nativeIndex++
  change(value)
}

beforeEach(() => {
  vi.clearAllMocks()
  page = new PageUndo(); title = 'Planning'; editing = false; nativeValues = [title]; nativeIndex = 0
  meeting = { id: 'fictional-note', title }
  node.select.mockImplementation(() => { node.selectionStart = 0; node.selectionEnd = node.value.length })
  vi.stubGlobal('window', { yogurt: { meetings: { rename } } })
  // Native editing is a platform boundary; this fixture exercises the real title handlers around it.
  vi.stubGlobal('document', { execCommand: vi.fn((direction: 'undo' | 'redo') => {
    const next = nativeIndex + (direction === 'undo' ? -1 : 1)
    if (next < 0 || next >= nativeValues.length) return false
    nativeIndex = next; change(nativeValues[next], direction === 'undo' ? 'historyUndo' : 'historyRedo')
    return true
  }) })
  render()
})
afterEach(() => {
  hooks.effects.forEach(effect => effect.cleanup?.())
  hooks.values = []; hooks.refs = []; hooks.effects = []
  vi.unstubAllGlobals(); vi.restoreAllMocks()
})

it('keeps the title input mounted after blur, then uses native undo, saves, selects and reveals the restored title', () => {
  const ref = input.props.ref
  onEdit(true); type('Planning updated'); node.blur()
  expect(input.props.ref).toBe(ref)
  expect(input.props.hidden).toBe(true)
  expect(heading.props.hidden).toBe(false)
  expect(rename).toHaveBeenLastCalledWith('fictional-note', 'Planning updated')
  title = 'Planning updated'; render()
  expect(page.run('undo')).toBe(true)
  expect(document.execCommand).toHaveBeenLastCalledWith('undo')
  expect(input.props.hidden).toBe(false)
  expect(node.value).toBe('Planning')
  expect([node.selectionStart, node.selectionEnd]).toEqual([0, 8])
  expect(node.scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' })
  expect(rename).toHaveBeenLastCalledWith('fictional-note', 'Planning')
  node.blur(); title = 'Planning'; render()
  expect(page.run('redo')).toBe(true)
  expect(node.value).toBe('Planning updated')
  expect(rename).toHaveBeenLastCalledWith('fictional-note', 'Planning updated')
})

it('keeps native focused undo and redo and saves them on blur', () => {
  onEdit(true); type('Planning updated')
  document.execCommand('undo'); document.execCommand('redo')
  expect(rename).not.toHaveBeenCalled()
  expect(node.value).toBe('Planning updated')
  node.blur()
  expect(rename).toHaveBeenCalledExactlyOnceWith('fictional-note', 'Planning updated')
  expect(page.run('undo')).toBe(true)
  expect(node.value).toBe('Planning')
})

it('keeps native history when the save normalizes title whitespace', () => {
  onEdit(true); type('  Planning   updated '); node.blur()
  title = 'Planning updated'; render()
  expect(node.value).toBe('  Planning   updated ')
  expect(page.run('undo')).toBe(true)
  expect(node.value).toBe('Planning')
  expect(rename).toHaveBeenLastCalledWith('fictional-note', 'Planning')
})

it('skips a remotely replaced title without invoking native undo or saving stale text', () => {
  onEdit(true); type('Planning updated'); node.blur()
  title = 'Agent title'; render(); render()
  expect(page.run('undo')).toBe(false)
  expect(node.value).toBe('Agent title')
  expect(document.execCommand).not.toHaveBeenCalled()
  expect(rename).toHaveBeenCalledTimes(1)
})

it('does not let a late rename acknowledgement replace the title just restored by undo', () => {
  onEdit(true); type('Planning updated'); node.blur()
  expect(page.run('undo')).toBe(true)
  title = 'Planning updated'; render()
  expect(node.value).toBe('Planning')
  title = 'Planning'; render()
  node.blur()
  expect(page.run('redo')).toBe(true)
  expect(node.value).toBe('Planning updated')
})

it('reports a failed rename and retries the retained draft on the next blur', async () => {
  const toast = vi.spyOn(toasts, 'add').mockReturnValue('rename-failed')
  rename.mockRejectedValueOnce(new Error('Unavailable'))
  onEdit(true); type('Planning updated'); node.blur()
  await Promise.resolve()
  expect(toast).toHaveBeenCalledOnce()
  onEdit(true); node.blur()
  expect(rename).toHaveBeenCalledTimes(2)
  expect(rename).toHaveBeenLastCalledWith('fictional-note', 'Planning updated')
})

it('does not put a cancelled or empty rename in page history', () => {
  onEdit(true); type('Cancelled')
  input.props.onKeyDown({ key: 'Escape', currentTarget: node }); render()
  expect(page.run('undo')).toBe(false)
  expect(node.value).toBe('Planning')
  expect(rename).not.toHaveBeenCalled()
  onEdit(true); type(''); node.blur(); render()
  expect(page.run('undo')).toBe(false)
  expect(rename).not.toHaveBeenCalled()
})
