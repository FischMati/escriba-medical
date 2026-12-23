import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spellWords } from '../src/main/dictation/words'
import { createHistory } from '../src/main/dictation/history'
import * as purr from '../src/main/dictation/purr'
import * as startCue from '../src/main/dictation/startCue'
import { createDictation, HOLD_MS, type DictationView } from '../src/main/dictation/session'
import type { DictationDelivery } from '../src/main/dictation/clipboard'
import { heldKeys } from '../src/shared/dictation'
import { logLine } from '../src/main/log'

describe('custom words in a dictation', () => {
  it('spells a word as the person typed it, whatever case the model heard', () => {
    expect(spellWords('send it to frigade and yogurt', ['Frigade'])).toBe('send it to Frigade and yogurt')
  })
  it('joins a word the model heard as two', () => {
    expect(spellWords('ask the post hog team', ['PostHog'])).toBe('ask the PostHog team')
    expect(spellWords('the open-ai bill', ['OpenAI'])).toBe('the OpenAI bill')
  })
  it('never changes part of a longer word', () => {
    expect(spellWords('said it again', ['AI'])).toBe('said it again')
    expect(spellWords('an ai tool', ['AI'])).toBe('an AI tool')
  })
  it('takes a word heard one letter off as the person\'s own (long words only)', () => {
    expect(spellWords('the post hoc dashboard, with frigate.', ['PostHog', 'Frigade'])).toBe('the PostHog dashboard, with Frigade.')
    // short words need every letter: "Sam" never becomes "Sal"
    expect(spellWords('ask sal', ['Sam'])).toBe('ask sal')
    expect(spellWords('a big brigade', ['Frigade'])).toBe('a big brigade')
  })
  it('keeps the text when there are no words', () => {
    expect(spellWords('hello there', [])).toBe('hello there')
  })
})

describe('the shortcut\'s keys to watch while held', () => {
  it('names the modifiers each computer has', () => {
    expect(heldKeys('CommandOrControl+Shift+Space', true)).toBe('cmd,shift')
    expect(heldKeys('CommandOrControl+Alt+K', false)).toBe('ctrl,alt')
    expect(heldKeys('Control+Super+D', false)).toBe('ctrl,win')
    expect(heldKeys('F5', true)).toBe('')
  })
})

describe('dictation history', () => {
  it('keeps the newest first, at most max, and forgets one or all', () => {
    const h = createHistory(join(mkdtempSync(join(tmpdir(), 'dict-')), 'dictations.json'), 2)
    h.add('one', 1000); h.add('two', 1000); h.add('three', 1000)
    expect(h.list().map((d) => d.text)).toEqual(['three', 'two'])
    h.remove(h.list()[0].id)
    expect(h.list().map((d) => d.text)).toEqual(['two'])
    h.clear()
    expect(h.list()).toEqual([])
  })
  it('starts empty when the file is missing or broken', () => {
    expect(createHistory(join(tmpdir(), 'nope', 'missing.json')).list()).toEqual([])
  })
})

describe('a dictation', () => {
  const second = (s = 1) => new Float32Array(16000 * s).fill(0.1)
  let views: DictationView[]
  const make = (o: { hasSpeech?: (samples: Float32Array, signal: AbortSignal) => Promise<boolean>; read?: (samples: Float32Array, signal: AbortSignal) => Promise<string>; paste?: () => Promise<DictationDelivery> } = {}) => {
    views = []
    const d = {
      hasSpeech: vi.fn(o.hasSpeech ?? (async () => true)),
      read: vi.fn(o.read ?? (async (s: Float32Array) => `heard ${Math.round(s.length / 16000)} s of frigade`)),
      words: () => ['Frigade'],
      type: vi.fn(async (_text: string, _signal: AbortSignal, beforePaste: () => void) => {
        beforePaste()
        return o.paste ? o.paste() : 'pasted' as const
      }),
      show: vi.fn(), hide: vi.fn(), doneSound: vi.fn(), listen: vi.fn(), stopListening: vi.fn(),
      level: vi.fn(),
      send: (v: DictationView) => { views.push(v) },
      save: vi.fn(),
    }
    return { d, s: createDictation(d) }
  }
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  // the same clean-up as a meeting's transcript: um, uh and stutters out, the sentence still capitalized
  it('types the words clean: no um, uh or words said twice', async () => {
    const { d, s } = make({ read: async () => 'Um, send the uh the report to Ana by Friday.' })
    s.press(); s.release(); s.audio(second(2)); s.press()
    await vi.runAllTimersAsync()
    expect(d.type.mock.calls.map(([text]) => text)).toEqual(['Send the report to Ana by Friday.'])
  })

  // a password field refuses the words: they are never kept in history either
  it('keeps nothing in history when the words went to a password field', async () => {
    const { d, s } = make({ paste: async () => 'secure' })
    s.press(); s.release(); s.audio(second(2)); s.press()
    await vi.runAllTimersAsync()
    expect(d.type).toHaveBeenCalled()
    expect(d.save).not.toHaveBeenCalled()
  })

  // a tap that's never finished (walked away, mic left open) ends itself, like a hold does
  it('a take ends by itself after ten minutes', async () => {
    const { d, s } = make()
    s.press(); s.release()
    for (let i = 0; i < 600; i++) s.audio(second(1))
    expect(d.stopListening).not.toHaveBeenCalled()
    s.audio(second(1))
    await vi.runAllTimersAsync()
    expect(d.stopListening).toHaveBeenCalled()
    expect(d.type).toHaveBeenCalled()
  })

  it('shows the meter while listening, then types the complete dictation with the chosen spelling', async () => {
    const { d, s } = make()
    s.press(); s.release()
    expect(d.show).toHaveBeenCalled(); expect(d.listen).toHaveBeenCalled()
    s.audio(second(2))
    await vi.advanceTimersByTimeAsync(1000)
    expect(views).toEqual([{ state: 'listening' }])
    expect(d.read).not.toHaveBeenCalled()
    expect(d.level).toHaveBeenCalledOnce()
    s.audio(second(1))
    s.press()
    await vi.runAllTimersAsync()
    expect(d.stopListening).toHaveBeenCalled()
    expect(d.type).toHaveBeenCalledWith('heard 3 s of Frigade', expect.any(AbortSignal), expect.any(Function))
    expect(d.save).toHaveBeenCalledWith('heard 3 s of Frigade', 3000)
    expect(d.hide).toHaveBeenCalled()
  })

  it('held down: letting go types it (push to talk)', async () => {
    const { d, s } = make()
    s.press(); s.audio(second(2))
    await vi.advanceTimersByTimeAsync(HOLD_MS + 100)
    s.release()
    await vi.runAllTimersAsync()
    expect(d.type).toHaveBeenCalledWith('heard 2 s of Frigade', expect.any(AbortSignal), expect.any(Function))
  })

  it('acknowledges release before speech detection, reading or paste and never sounds again on delivery', async () => {
    let speech!: (present: boolean) => void, read!: (text: string) => void, paste!: (result: 'pasted') => void
    const { d, s } = make({
      hasSpeech: () => new Promise(resolve => { speech = resolve }),
      read: () => new Promise(resolve => { read = resolve }),
      paste: () => new Promise(resolve => { paste = resolve }),
    })
    s.press(); s.audio(second())
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    expect(d.doneSound).not.toHaveBeenCalled()
    s.release()
    expect(d.doneSound).toHaveBeenCalledOnce()
    expect(d.stopListening).toHaveBeenCalledBefore(d.doneSound)
    expect(d.doneSound).toHaveBeenCalledBefore(d.hasSpeech)
    expect(d.read).not.toHaveBeenCalled()
    speech(true); await vi.advanceTimersByTimeAsync(0)
    expect(d.type).not.toHaveBeenCalled()
    read('A sample'); await vi.advanceTimersByTimeAsync(0)
    expect(d.hide).not.toHaveBeenCalled()
    paste('pasted'); await vi.advanceTimersByTimeAsync(0)
    expect(d.hide).toHaveBeenCalledOnce()
    expect(d.doneSound).toHaveBeenCalledOnce()
  })

  it.each(['no speech', 'empty read'] as const)('closes quietly on %s after acknowledging release without another sound', async result => {
    const { d, s } = make({
      hasSpeech: async () => result !== 'no speech',
      read: async () => '',
    })
    s.press(); s.audio(second())
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    s.release()
    expect(d.doneSound).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(0)
    expect(views).toEqual([{ state: 'listening' }, { state: 'finishing' }])
    expect(d.hide).toHaveBeenCalledOnce()
    expect(s.active()).toBe(false)
    expect(d.type).not.toHaveBeenCalled()
    expect(d.save).not.toHaveBeenCalled()
    expect(d.doneSound).toHaveBeenCalledOnce()
  })

  it.each(['read error', 'clipboard'] as const)('reports %s after acknowledging release without another sound', async failure => {
    const { d, s } = make({
      read: async () => { if (failure === 'read error') throw Error('fixture'); return 'A sample' },
      paste: async () => 'failed',
    })
    s.press(); s.audio(second())
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    s.release()
    expect(d.doneSound).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(0)
    expect(views.at(-1)).toEqual({ state: 'error', problem: failure === 'clipboard' ? 'clipboard' : 'read' })
    expect(d.hide).not.toHaveBeenCalled()
    expect(d.doneSound).toHaveBeenCalledOnce()
  })

  it('a quick tap keeps listening until the next press; presses while the keys are still down count once', async () => {
    const { d, s } = make()
    s.press(); s.audio(second(2))
    s.press()
    await vi.advanceTimersByTimeAsync(100)
    s.release()
    await vi.advanceTimersByTimeAsync(2000)
    expect(s.active()).toBe(true)
    s.press()
    await vi.runAllTimersAsync()
    expect(d.type).toHaveBeenCalledOnce()
  })

  it('escape twice throws a dictation away: nothing typed or kept', async () => {
    const { d, s } = make()
    s.press(); s.audio(second(2))
    s.escape(); s.escape()
    await vi.runAllTimersAsync()
    expect(d.type).not.toHaveBeenCalled(); expect(d.save).not.toHaveBeenCalled()
    expect(d.doneSound).not.toHaveBeenCalled()
    expect(d.hide).toHaveBeenCalled()
    expect(s.active()).toBe(false)
  })

  it('keeps every sample through a long silence and recognizes it only on release', async () => {
    const { d, s } = make()
    s.press(); s.release(); s.audio(second())
    for (let n = 0; n < 24; n++) {
      s.audio(new Float32Array(16000))
      await vi.advanceTimersByTimeAsync(1000)
    }
    s.audio(second())
    expect(d.read).not.toHaveBeenCalled()
    expect(d.hasSpeech).not.toHaveBeenCalled()
    expect(views).toEqual([{ state: 'listening' }])
    s.press(); await vi.runAllTimersAsync()
    expect(d.read).toHaveBeenCalledOnce()
    expect(d.read.mock.calls[0][0].length).toBe(26 * 16000)
    expect(d.type).toHaveBeenCalledWith('heard 26 s of Frigade', expect.any(AbortSignal), expect.any(Function))
  })

  it('dismisses processing as soon as a fast final read lands', async () => {
    const { s, d } = make()
    s.press(); s.release(); s.audio(second()); s.press()
    await vi.advanceTimersByTimeAsync(0)
    expect(d.hide).toHaveBeenCalledOnce()
    expect(views).toEqual([{ state: 'listening' }, { state: 'finishing' }, { state: 'pasting' }])
  })

  it('signals processing on the second press and closes when the target receives the paste', async () => {
    let finish!: (words: string) => void, confirm!: (result: 'pasted') => void
    const { s, d } = make({ read: () => new Promise(resolve => { finish = resolve }),
      paste: () => new Promise(resolve => { confirm = resolve }) })
    s.press(); s.release(); s.audio(second()); s.press()
    expect(views.at(-1)).toEqual({ state: 'finishing' })
    await vi.advanceTimersByTimeAsync(500)
    expect(d.hide).not.toHaveBeenCalled()
    finish('A sample')
    await vi.advanceTimersByTimeAsync(0)
    expect(views.at(-1)).toEqual({ state: 'pasting' })
    confirm('pasted')
    await vi.advanceTimersByTimeAsync(0)
    expect(d.hide).toHaveBeenCalledOnce()
    expect(s.active()).toBe(false)
    expect(s.press()).toBeInstanceOf(AbortSignal)
    s.cancel()
  })

  // the read can sit behind the notes model on the graphics card: the shortcut must still answer at once
  describe('a press while the last take is still being read', () => {
    afterEach(() => { vi.restoreAllMocks() })
    /** heard: the first take's start cue came back through the microphone, so it was played (not in a password field) */
    const chained = async (heard = true) => {
      vi.spyOn(startCue, 'removeStartCue').mockReturnValue(heard)
      if (!heard) vi.spyOn(purr, 'findPurr').mockReturnValue(undefined)
      const reads: Array<(words: string) => void> = []
      const made = make({ read: () => new Promise(resolve => { reads.push(resolve) }) })
      const { d, s } = made
      const first = s.press()!
      s.startCueRequested(1000, first)
      s.release(); s.audio(second(), 1000); s.press(); s.release()
      await vi.advanceTimersByTimeAsync(0)
      expect(views.at(-1)).toEqual({ state: 'finishing' })
      expect(s.press()).toBeInstanceOf(AbortSignal)
      s.release()
      expect(views.at(-1)).toEqual({ state: 'listening' })
      expect(d.show).toHaveBeenCalledTimes(2); expect(d.listen).toHaveBeenCalledTimes(2)
      expect(first.aborted).toBe(false)
      const next = async (words: string) => {
        s.audio(second()); s.press()
        await vi.advanceTimersByTimeAsync(0)
        reads[1](words); await vi.advanceTimersByTimeAsync(0)
      }
      return { ...made, old: (words: string) => reads[0](words), next }
    }

    it('starts the next take at once and types the old words first when they come quickly', async () => {
      const { d, old, next } = await chained()
      await vi.advanceTimersByTimeAsync(1500)
      old('old words'); await vi.advanceTimersByTimeAsync(0)
      expect(d.type).toHaveBeenCalledExactlyOnceWith('old words', expect.any(AbortSignal), expect.any(Function))
      expect(d.save).toHaveBeenCalledExactlyOnceWith('old words', 1000)
      // the new take is still listening: its pill, microphone and sounds are left alone
      expect(views.at(-1)).toEqual({ state: 'listening' })
      expect(d.hide).not.toHaveBeenCalled(); expect(d.doneSound).toHaveBeenCalledOnce(); expect(d.stopListening).toHaveBeenCalledOnce()
      await next('new words')
      expect(d.type.mock.calls.map(([text]) => text)).toEqual(['old words', 'new words'])
      expect(d.doneSound).toHaveBeenCalledTimes(2)
    })

    it('keeps the old words in Recent only when they come late, and never types them', async () => {
      const { d, old, next } = await chained()
      await vi.advanceTimersByTimeAsync(2500)
      old('old words'); await vi.advanceTimersByTimeAsync(0)
      expect(d.save).toHaveBeenCalledExactlyOnceWith('old words', 1000)
      expect(d.type).not.toHaveBeenCalled()
      expect(views.at(-1)).toEqual({ state: 'listening' })
      expect(d.hide).not.toHaveBeenCalled()
      await next('new words')
      expect(d.type).toHaveBeenCalledExactlyOnceWith('new words', expect.any(AbortSignal), expect.any(Function))
    })

    it('never types the old words after the new ones, however quick', async () => {
      const { d, old, next } = await chained()
      await next('new words')
      old('old words'); await vi.advanceTimersByTimeAsync(0)
      expect(d.type).toHaveBeenCalledExactlyOnceWith('new words', expect.any(AbortSignal), expect.any(Function))
      expect(d.save.mock.calls.map(([text]) => text)).toEqual(['new words', 'old words'])
    })

    // a password field mutes the start cue, and the app is never told so: no cue heard, nothing of that take is kept
    it('keeps nothing of an old take whose start cue was not heard, late or quick', async () => {
      const late = await chained(false)
      await vi.advanceTimersByTimeAsync(2500)
      late.old('old words'); await vi.advanceTimersByTimeAsync(0)
      expect(late.d.type).not.toHaveBeenCalled(); expect(late.d.save).not.toHaveBeenCalled()
      late.s.cancel()
      const quick = await chained(false)
      quick.old('old words'); await vi.advanceTimersByTimeAsync(0)
      // typed where the person is (the paste checks that field itself), never kept in Recent
      expect(quick.d.type).toHaveBeenCalledExactlyOnceWith('old words', expect.any(AbortSignal), expect.any(Function))
      expect(quick.d.save).not.toHaveBeenCalled()
      quick.s.cancel()
    })

    it('model work keeps waiting from the first take until the last one ends', async () => {
      const reads: Array<(words: string) => void> = []
      const { d } = make({ read: () => new Promise(resolve => { reads.push(resolve) }) })
      let dictating = false
      const s = createDictation({ ...d, active: on => { dictating = on } })
      s.press(); s.release(); s.audio(second()); s.press(); s.release()
      await vi.advanceTimersByTimeAsync(0)
      s.press(); s.release()
      reads[0]('old words'); await vi.advanceTimersByTimeAsync(0)
      expect(dictating).toBe(true)
      s.audio(second()); s.press()
      await vi.advanceTimersByTimeAsync(0)
      reads[1]('new words'); await vi.advanceTimersByTimeAsync(0)
      expect(d.type.mock.calls.map(([text]) => text)).toEqual(['old words', 'new words'])
      expect(dictating).toBe(false)
    })
  })

  it('the key repeating after the finishing press is not a new press', async () => {
    const { d, s } = make({ read: () => new Promise(() => {}) })
    s.press(); s.release(); s.audio(second())
    s.press(); s.press()
    await vi.advanceTimersByTimeAsync(0)
    expect(views.at(-1)).toEqual({ state: 'finishing' })
    expect(d.show).toHaveBeenCalledOnce()
    s.release()
    expect(s.press()).toBeInstanceOf(AbortSignal)
    s.cancel()
  })

  it('closes the microphone after a 100 ms capture', () => {
    const { d, s } = make()
    s.press(); s.release(); s.audio(second(0.1)); s.press()
    expect(d.stopListening).toHaveBeenCalledOnce()
    expect(s.active()).toBe(false)
    expect(d.save).not.toHaveBeenCalled()
  })

  it('switching off in tap mode stops capture and releases the shortcut', () => {
    const { d, s } = make()
    const signal = s.press()!
    s.release(); s.audio(second()); s.cancel()
    expect(signal.aborted).toBe(true)
    expect(d.stopListening).toHaveBeenCalledOnce()
    s.release()
    expect(d.type).not.toHaveBeenCalled()
    expect(s.active()).toBe(false)
  })

  it('switching off during the final read discards its late result', async () => {
    let finish!: (text: string) => void
    const result = new Promise<string>(resolve => { finish = resolve })
    const { d, s } = make({ read: () => result })
    const signal = s.press()!
    s.release(); s.audio(second()); s.press(); s.cancel()
    finish('late words')
    await vi.runAllTimersAsync()
    expect(signal.aborted).toBe(true)
    expect(d.stopListening).toHaveBeenCalledOnce()
    expect(d.save).not.toHaveBeenCalled()
    expect(d.type).not.toHaveBeenCalled()
  })

  it('one escape alone does nothing', async () => {
    const { s } = make()
    s.press(); s.escape()
    await vi.advanceTimersByTimeAsync(2000)
    expect(s.active()).toBe(true)
  })

  it('a cue that the recognizer would call “Yeah.” closes like silence', async () => {
    const { d, s } = make({ hasSpeech: async () => false, read: async () => 'Yeah.' })
    s.press(); s.release(); s.audio(second())
    await vi.advanceTimersByTimeAsync(1000)
    s.press(); await vi.runAllTimersAsync()
    expect(d.hasSpeech).toHaveBeenCalledOnce()
    expect(d.read).not.toHaveBeenCalled()
    expect(d.type).not.toHaveBeenCalled()
    expect(d.save).not.toHaveBeenCalled()
    expect(d.doneSound).toHaveBeenCalledOnce()
    expect(views).toEqual([{ state: 'listening' }, { state: 'finishing' }])
    expect(d.hide).toHaveBeenCalledOnce()
  })

  it('keeps a genuinely spoken “Yeah.” and checks the full capture for speech', async () => {
    const { d, s } = make({ read: async () => 'Yeah.' })
    s.press(); s.release(); s.audio(second())
    await vi.advanceTimersByTimeAsync(1000)
    s.audio(second()); await vi.advanceTimersByTimeAsync(1000)
    s.press(); await vi.runAllTimersAsync()
    expect(d.hasSpeech).toHaveBeenCalledOnce()
    expect(d.type).toHaveBeenCalledWith('Yeah.', expect.any(AbortSignal), expect.any(Function))
    expect(d.save).toHaveBeenCalledWith('Yeah.', 2000)
  })

  // Yogurt's own start beep reached the mic and lifted the meter as if the person had spoken (Eric, 12-07)
  it('shows it is loading while the speech model starts, then listening; it records all along', async () => {
    const { d } = make()
    let ready!: () => void
    const s = createDictation({ ...d, warm: () => new Promise<void>(r => { ready = r }) })
    s.press()
    expect(views.at(-1)).toEqual({ state: 'loading' })
    expect(d.listen).toHaveBeenCalled()
    ready(); await vi.runAllTimersAsync()
    expect(views.at(-1)).toEqual({ state: 'listening' })
  })
  it('goes straight to listening when the speech model is already loaded', () => {
    const { d } = make()
    const s = createDictation({ ...d, warm: () => undefined })
    s.press()
    expect(views.at(-1)).toEqual({ state: 'listening' })
  })

  it('says when a dictation starts and ends, once each, so model work can wait meanwhile', async () => {
    const { d } = make()
    const active = vi.fn()
    const s = createDictation({ ...d, active })
    s.press(); s.release(); s.audio(second(2)); s.press()
    await vi.runAllTimersAsync()
    expect(active.mock.calls).toEqual([[true], [false]])
    s.press(); s.cancel()
    expect(active.mock.calls).toEqual([[true], [false], [true], [false]])
  })

  // the pill shows its bars while the sound plays, also on Windows, where the read doesn't take the sound out (12-09)
  it.each([true, false])('the meter stays flat for as long as Yogurt\'s own start sound plays, and moves again right after it (the read takes it out: %s)', async removable => {
    const length = vi.spyOn(startCue, 'startCueMs').mockReturnValue(250)
    const remove = vi.spyOn(startCue, 'removeStartCue')
    try {
      const { d, s } = make()
      const signal = s.press()!
      s.release()
      s.startCueRequested(5000, signal, removable)
      const loud = () => new Float32Array(1600).fill(0.4)
      s.audio(loud(), 5100)
      expect(d.level.mock.lastCall![0].me).toBe(0)
      // 100 ms of audio from 5200: it overlaps the end of the cue
      s.audio(loud(), 5200)
      expect(d.level.mock.lastCall![0].me).toBe(0)
      s.audio(loud(), 5260)
      expect(d.level.mock.lastCall![0].me).toBeGreaterThan(0)
      s.audio(second(), 5360); s.press(); await vi.runAllTimersAsync()
      expect(d.read).toHaveBeenCalledOnce()
      expect(remove).toHaveBeenCalledTimes(removable ? 1 : 0)
    } finally { length.mockRestore(); remove.mockRestore() }
  })

  it('aligns the fallback Purr to the microphone and gives Silero and transcription their own audio', async () => {
    const match = vi.spyOn(purr, 'findPurr').mockReturnValue(320)
    try {
      const { d, s } = make(), mic = second()
      const signal = s.press()!
      s.release()
      s.audio(mic, 5000)
      s.startCueRequested(5020, signal)
      s.press(); await vi.runAllTimersAsync()
      expect(match).toHaveBeenCalledWith(expect.any(Float32Array), 320)
      const checked = d.hasSpeech.mock.calls[0][0]
      expect(checked.subarray(0, 192)).toEqual(new Float32Array(192))
      expect(checked.subarray(192)).toHaveLength(mic.length - 1120)
      const decoded = d.read.mock.calls[0][0]
      expect(decoded).toHaveLength(mic.length)
      expect(decoded[320 + 500]).toBeCloseTo(0.1 * 10 ** (-18 / 20), 5)
      expect(mic[320 + 500]).toBeCloseTo(0.1, 5)

      const next = make()
      next.s.press(); next.s.release()
      next.s.startCueRequested(5020, signal)
      next.s.audio(mic, 5000); next.s.press(); await vi.runAllTimersAsync()
      expect(match).toHaveBeenCalledOnce()
      expect(next.d.hasSpeech.mock.calls[0][0]).toEqual(mic)
      expect(next.d.read.mock.calls[0][0]).toEqual(mic)
    } finally { match.mockRestore() }
  })

  it('gives speech detection and recognition every captured sample, starting with the first packet', async () => {
    const first = Float32Array.from({ length: 1024 }, (_, i) => 0.08 * Math.cos(2 * Math.PI * 180 * i / 16000))
    const rest = second()
    const { d, s } = make()
    s.press(); s.release()
    s.audio(first, 5000)
    s.audio(rest, 5064)
    s.press(); await vi.runAllTimersAsync()
    const all = Float32Array.of(...first, ...rest)
    expect(d.hasSpeech.mock.calls[0][0]).toEqual(all)
    expect(d.read.mock.calls[0][0]).toEqual(all)
  })

  it('includes speech from the beginning after a quiet tail longer than 15 seconds', async () => {
    const { d, s } = make({ hasSpeech: async samples => samples[0] > 0.05 })
    s.press(); s.release(); s.audio(second())
    s.audio(new Float32Array(16 * 16000))
    await vi.advanceTimersByTimeAsync(17000)
    expect(d.read).not.toHaveBeenCalled()
    s.press(); await vi.runAllTimersAsync()
    expect(d.hasSpeech).toHaveBeenCalledOnce()
    expect(d.hasSpeech.mock.calls[0][0]).toHaveLength(17 * 16000)
    expect(d.type).toHaveBeenCalledOnce()
  })

  it('cancelling during the speech check cannot start a stale read', async () => {
    let result!: (present: boolean) => void
    const { d, s } = make({ hasSpeech: () => new Promise(resolve => { result = resolve }) })
    s.press(); s.release(); s.audio(second()); s.press(); s.cancel()
    result(true); await vi.runAllTimersAsync()
    expect(d.read).not.toHaveBeenCalled()
    expect(d.type).not.toHaveBeenCalled()
    expect(d.save).not.toHaveBeenCalled()
    expect(d.doneSound).toHaveBeenCalledOnce()
  })

  it('suppresses delivery when the detector fails', async () => {
    const { d, s } = make({ hasSpeech: async () => { throw Error('fixture') } })
    s.press(); s.release(); s.audio(second()); s.press()
    await vi.advanceTimersByTimeAsync(0)
    expect(views.at(-1)).toMatchObject({ state: 'error', problem: 'read' })
    expect(d.read).not.toHaveBeenCalled()
    expect(d.type).not.toHaveBeenCalled()
    expect(d.save).not.toHaveBeenCalled()
    expect(d.doneSound).toHaveBeenCalledOnce()
  })

  it('nothing said: nothing typed', async () => {
    const { d, s } = make({ read: async () => '' })
    s.press(); s.release(); s.audio(second(1)); s.press()
    await vi.runAllTimersAsync()
    expect(d.type).not.toHaveBeenCalled()
    expect(d.save).not.toHaveBeenCalled()
    expect(d.hide).toHaveBeenCalled()
  })

  it.each(['pasted', 'copied', 'secure'] as const)('saves once (never for a password field) and closes immediately on %s', async result => {
    const { d, s } = make({ paste: async () => result })
    s.press(); s.release(); s.audio(second()); s.press()
    await vi.advanceTimersByTimeAsync(0)
    if (result === 'secure') expect(d.save).not.toHaveBeenCalled()
    else {
      expect(d.save).toHaveBeenCalledExactlyOnceWith('heard 1 s of Frigade', 1000)
      expect(d.type).toHaveBeenCalledBefore(d.save)
    }
    expect(d.hide).toHaveBeenCalledOnce()
    expect(views.map(v => v.state)).not.toContain('copied')
    expect(views.some(v => v.state === 'error')).toBe(false)
    expect(d.doneSound).toHaveBeenCalledOnce()
    expect(d.doneSound).toHaveBeenCalledBefore(d.type)
    expect(s.press()).toBeInstanceOf(AbortSignal)
    s.cancel()
  })

  it('hides the moment the words land; keeping them and model work come after', async () => {
    const { d } = make()
    let shownAtEnd: boolean | undefined
    const s = createDictation({ ...d, active: on => { if (!on) shownAtEnd = !d.hide.mock.calls.length } })
    s.press(); s.release(); s.audio(second()); s.press()
    await vi.advanceTimersByTimeAsync(0)
    expect(d.hide).toHaveBeenCalledBefore(d.save)
    expect(d.doneSound).toHaveBeenCalledBefore(d.save)
    expect(shownAtEnd).toBe(false)
  })

  it('retains history and reports a real clipboard failure without claiming Copied', async () => {
    const { d, s } = make({ paste: async () => 'failed' })
    s.press(); s.release(); s.audio(second()); s.press()
    await vi.advanceTimersByTimeAsync(0)
    expect(d.save).toHaveBeenCalledOnce()
    expect(views.at(-1)).toEqual({ state: 'error', problem: 'clipboard' })
    expect(d.doneSound).toHaveBeenCalledOnce()
  })

  it('still pastes if saving the history fails', async () => {
    const { s, d } = make()
    d.save.mockImplementation(() => { throw new Error('disk full') })
    s.press(); s.release(); s.audio(second()); s.press()
    await vi.advanceTimersByTimeAsync(10)
    expect(d.type).toHaveBeenCalledOnce()
    expect(d.hide).toHaveBeenCalledOnce()
    expect(views.some(v => v.state === 'error')).toBe(false)
  })

  it('keeps dictated words and raw error text out of the diagnostic log', async () => {
    const sentinel = 'SENTINEL PRIVATE TEST PHRASE'
    const recorded: string[] = []
    const spies = (['warn', 'info', 'error'] as const).map(level =>
      vi.spyOn(console, level).mockImplementation((...args) => { recorded.push(logLine(level, args)) }))
    try {
      const { s } = make({ read: async () => { throw new Error(sentinel) } })
      s.press(); s.release(); s.audio(second())
      await vi.advanceTimersByTimeAsync(1000)
      expect(views).toEqual([{ state: 'listening' }])
      s.press(); await vi.runAllTimersAsync()
      expect(recorded.join('')).toContain('DICTATION read-failed')
      expect(recorded.join('')).not.toContain(sentinel)
    } finally { spies.forEach(spy => spy.mockRestore()) }
  })

  it('a reading that fails says so instead of typing something half done', async () => {
    const { d, s } = make({ read: async () => { throw new Error('server gone') } })
    s.press(); s.release(); s.audio(second(1)); s.press()
    await vi.advanceTimersByTimeAsync(100)
    expect(views.at(-1)).toMatchObject({ state: 'error' })
    expect(d.type).not.toHaveBeenCalled()
  })
})
