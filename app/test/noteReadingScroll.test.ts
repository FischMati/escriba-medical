import { afterEach, expect, it, vi } from 'vitest'
import { useLayoutEffect } from 'react'
import { NoteReadingPane } from '../src/renderer/src/components/NoteReadingPane'
import { useFollowLatest } from '../src/renderer/src/useFollowLatest'

vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useRef: () => ({ current: null }), useState: () => [true, vi.fn()], useEffect: vi.fn(), useLayoutEffect: vi.fn(),
}))
vi.mock('../src/renderer/src/useFollowLatest', () => ({ useFollowLatest: vi.fn() }))
afterEach(() => vi.clearAllMocks())

it.each([{ active: true, top: 0, follows: false }, { active: true, top: 600, follows: false },
  { active: true, top: 1600, follows: true }, { active: false, top: 1600, follows: false }])(
  'starts a streaming summary where it was opened and follows only from the bottom: %j', ({ active, top, follows }) => {
    const resume = vi.fn(), scroll = { current: { scrollTop: top, scrollHeight: 2000, clientHeight: 400 } as HTMLElement }
    vi.mocked(useFollowLatest).mockReturnValue({ resume, behind: false, latest: vi.fn() })
    NoteReadingPane({ active, summary: true, generating: true, writing: true, scroll, children: null })
    expect(useFollowLatest).toHaveBeenCalledWith(scroll, expect.anything(), active, false)
    vi.mocked(useLayoutEffect).mock.calls.forEach(([run]) => run())
    expect(resume).toHaveBeenCalledTimes(follows ? 1 : 0)
    expect(scroll.current.scrollTop).toBe(top)
  },
)

it('does not reset Transcript when a hidden summary is replaced', () => {
  vi.mocked(useFollowLatest).mockReturnValue({ resume: vi.fn(), behind: false, latest: vi.fn() })
  const scroll = { current: { scrollTop: 600 } as HTMLElement }
  NoteReadingPane({ active: false, summary: true, generating: true, writing: false, resetting: true, scroll, children: null })
  vi.mocked(useLayoutEffect).mock.calls.forEach(([run]) => run())
  expect(scroll.current.scrollTop).toBe(600)
})
