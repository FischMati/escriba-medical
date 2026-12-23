import { afterEach, expect, it, vi } from 'vitest'
import { isValidElement, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Transcript } from '../src/renderer/src/components/Transcript'

vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: vi.fn(), useRef: vi.fn(), useEffect: vi.fn(), useLayoutEffect: vi.fn(),
  useMemo: (compute: () => unknown) => compute(), useCallback: (callback: unknown) => callback,
}))
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals() })

// Exercise the real render branches and handlers without a browser or Electron.
function renderer(component: () => ReactNode) {
  const states: unknown[] = [], refs: { current: unknown }[] = []
  return () => {
    let state = 0, ref = 0
    vi.mocked(useState).mockImplementation((initial?: unknown): [unknown, (next: unknown) => void] => {
      const i = state++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }]
    })
    vi.mocked(useRef).mockImplementation(initial => refs[ref++] ??= { current: initial })
    vi.mocked(useEffect).mockClear()
    return component()
  }
}
function find(node: ReactNode, id: string): ReactElement<any> | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, id)).find(Boolean)
  if (!isValidElement<{ children?: ReactNode; 'data-testid'?: string }>(node)) return
  return node.props['data-testid'] === id ? node : find(node.props.children, id)
}
function text(node: ReactNode): string {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(text).join('')
  return isValidElement<{ children?: ReactNode }>(node) ? text(node.props.children) : ''
}

it.each([false, true])('uses the viewed meeting recording state for an empty transcript (recording=%s)', async recording => {
  const off = () => () => {}
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), yogurt: {
    transcript: { get: async () => [], onSegment: off, onSpeakers: off, onPartial: off },
    audio: { tracks: async () => [], onDeleted: off }, meetings: { onChange: off },
  } })
  let current = recording
  const draw = renderer(() => Transcript({ id: 'viewed-meeting', recording: current }))
  draw()
  const cleanups = vi.mocked(useEffect).mock.calls.map(([effect]) => effect())
  try {
    await Promise.resolve()
    expect(text(find(draw(), 'transcript-empty'))).toBe(recording ? 'Nothing heard yet.' : 'This meeting has no transcript.')
    current = !recording
    expect(text(find(draw(), 'transcript-empty'))).toBe(current ? 'Nothing heard yet.' : 'This meeting has no transcript.')
    expect(find(renderer(() => Transcript({ id: 'unloaded-meeting', recording: current }))(), 'transcript-empty')).toBeUndefined()
  } finally { cleanups.forEach(cleanup => cleanup?.()) }
})
