import { afterEach, expect, it, vi } from 'vitest'
import { openStore, type Store } from '../src/main/store'
import { Library } from '../src/main/library/store'
import { createIndexer } from '../src/main/library/indexer'
import { createEmbedder } from '../src/main/library/embedder'
import { createQueue } from '../src/main/notes/queue'
import { FakeEngine } from '../src/main/notes/fake'
import { agentEnabled, runAgent, type AgentModel } from '../src/main/library/agent'
import { createAskTools, titleMatch } from '../src/main/library/agentTools'
import { cases, now, seed } from './fixtures/askAgent'

const stores: Store[] = []
afterEach(() => { stores.splice(0).forEach(s => s.close()); vi.useRealTimers() })
async function rig() {
  const store = openStore(':memory:'); stores.push(store)
  const ids = seed(store), library = new Library(store.db)
  const embedder = createEmbedder({ engine: new FakeEngine(), modelPath: () => undefined, id: 'fake', dims: 768 })
  const indexer = createIndexer({ store, library, embedder, queue: createQueue({ recording: () => false, smallMac: false }) })
  indexer.ensure(library.finished().map(m => m.id))
  const d = { store, library, embedder, indexer }
  return { ...d, ids, tools: (scope?: string[]) => createAskTools(d, { now, scope }) }
}
const count = async (texts: string[]) => texts.map(t => Math.ceil(t.length / 3))
const model = (turn: AgentModel['turn']): AgentModel => ({ contextSize: 32768, count, turn })

it('keeps forty fixture questions with expected citations and facts', () => {
  expect(cases).toHaveLength(40)
  expect(new Set(cases.map(c => c.kind)).size).toBe(8)
  expect(cases.every(c => c.facts.length)).toBe(true)
})
it('has one opt-in model gate and fails closed for small or unknown models', () => {
  for (const id of ['gemma-4-e4b', 'gemma-4-e4b-compact', 'gpt-oss-20b', 'gemma-4-26b-a4b', 'gemma-4-26b-a4b-compact', 'gpt-oss-120b']) {
    expect(agentEnabled(true, id)).toBe(true); expect(agentEnabled(false, id)).toBe(false)
  }
  for (const id of ['qwen3-1.7b', 'gemma-4-e2b', 'unknown', undefined]) expect(agentEnabled(true, id)).toBe(false)
})
it('matches titles on word boundaries including punctuation', () => {
  expect(titleMatch('What was STANDUP about?', 'Standup')).toBe(true)
  expect(titleMatch('Cedar / Northstar today', 'Cedar / Northstar')).toBe(true)
  expect(titleMatch('understandup', 'Standup')).toBe(false)
})
it('gives the title and date summary before the first turn without a tool call', async () => {
  const t = await rig(), steps: unknown[] = []
  const turn = vi.fn<AgentModel['turn']>(async req => {
    expect(JSON.stringify(req.history)).toContain('publish the checklist')
    expect(JSON.stringify(req.history)).not.toContain('stale cookie')
    return { text: 'The release is ready. [1]', history: req.history, calls: [], read: 100, written: 10 }
  })
  const got = await runAgent({ tools: t.tools(), model: model(turn), question: cases[0].question, history: [], now, onStep: s => steps.push(s) })
  expect(got.rounds).toBe(0); expect(turn).toHaveBeenCalledTimes(1)
  expect(got.sources[0].meetingId).toBe(t.ids.s25)
  expect(steps).toContainEqual(expect.objectContaining({ kind: 'summary' }))
})
it('keeps function history append-only and stops after four rounds', async () => {
  const t = await rig(), histories: string[] = []
  const turn = vi.fn<AgentModel['turn']>(async req => {
    histories.push(JSON.stringify(req.history))
    return { text: req.tools ? '' : 'Thirty dollars. [1]', history: req.history, calls: req.tools ? [{ name: 'get_summary', args: { meeting_id: t.ids.c25 } }] : [], read: 10, written: 3 }
  })
  const got = await runAgent({ tools: t.tools(), model: model(turn), question: 'What is the price?', history: [], now })
  expect(got.rounds).toBe(4); expect(turn).toHaveBeenCalledTimes(5)
  expect(got.sources).toHaveLength(1)
  expect(histories[2]).toContain('functionCall')
  expect(histories[2]).toContain(histories[1].slice(0, -3))
  expect(histories[2]).toContain('\"startsNewChunk\":true')
  expect(got.read).toBe(50)
})
it('intersects every tool with context', async () => {
  const t = await rig(), tools = t.tools([t.ids.s25])
  for (const name of ['get_summary', 'get_transcript']) await expect(tools.call(name, { meeting_id: t.ids.c25, from_ms: 0, to_ms: 120000 })).rejects.toThrow()
  await expect(tools.call('search_words', { words: 'pricing', meeting_ids: [t.ids.c25] })).rejects.toThrow('meeting_ids')
  expect((await tools.call('find_meetings', { title: 'Cedar' })).meetings).toEqual([])
})
it('rejects malformed arguments, unknown tools and unbounded transcript windows', async () => {
  const t = await rig(), tools = t.tools()
  for (const args of [{}, { meeting_id: t.ids.c25, from_ms: -1, to_ms: 1 }, { meeting_id: t.ids.c25, from_ms: 0, to_ms: 3600000 }]) await expect(tools.call('get_transcript', args)).rejects.toThrow()
  await expect(tools.call('rename', {})).rejects.toThrow()
  await expect(tools.call('search_words', { words: 'x'.repeat(401) })).rejects.toThrow()
})
it('caps summaries using the tokenizer and says what was cut', async () => {
  const t = await rig(); t.store.setNotes(t.ids.s25, { enhanced: 'Long summary. '.repeat(3000) })
  const got = await runAgent({ tools: t.tools([t.ids.s25]), question: 'Summarize', history: [], now, model: model(async req => {
    expect(JSON.stringify(req.history)).toContain('cut')
    return { text: 'Summary. [1]', history: req.history, calls: [], read: 1, written: 1 }
  }) })
  expect((await count([got.sources[0].excerpt!]))[0]).toBeLessThanOrEqual(1500)
})
it('ends exploration at the time budget', async () => {
  const t = await rig(); let elapsed = 0
  const turn = vi.fn<AgentModel['turn']>(async req => {
    elapsed += 51000
    return { text: req.tools ? '' : 'No answer yet.', history: req.history, calls: req.tools ? [{ name: 'find_meetings', args: {} }] : [], read: 1, written: 1 }
  })
  await runAgent({ tools: t.tools(), question: 'Standup today', history: [], now, clock: () => elapsed, model: model(turn) })
  expect(turn.mock.calls.at(-1)![0].tools).toBeUndefined()
})

// #272: on the processor one turn took ~100 s, so the 60 s budget ran out before the first search. A longer budget
// (given when the notes model runs without the graphics card) lets the same slow turns search and answer
it('a longer budget lets slow turns keep searching', async () => {
  const t = await rig(); let elapsed = 0
  const turn = vi.fn<AgentModel['turn']>(async req => {
    elapsed += 51000
    return { text: req.tools ? '' : 'No answer yet.', history: req.history, calls: req.tools ? [{ name: 'find_meetings', args: {} }] : [], read: 1, written: 1 }
  })
  await runAgent({ tools: t.tools(), question: 'Standup today', history: [], now, clock: () => elapsed, budgetMs: 300_000, model: model(turn) })
  expect(turn.mock.calls.filter(([req]) => req.tools).length).toBeGreaterThan(1)
})

it('heads starts respect dates, people, current titles, folder scope and follow-ups', async () => {
  const t = await rig()
  const ids = (q: string, scope?: string[], follow?: string[]) => t.tools(scope).headStart(q, follow).items.map(i => i.meetingId)
  expect(ids('Standup yesterday')).toEqual([t.ids.s24])
  expect(ids('What did Tess say today?')).toEqual([t.ids.c25])
  expect(ids('What did Mira say about the release?')).toContain(t.ids.s25)
  expect(ids('Launch readiness')).toEqual([t.ids.r19])
  expect(ids('Working session')).toEqual([])
  expect(ids('What happened today?', t.store.folderMeetingIds(t.ids.customers))).toEqual([t.ids.c25])
  expect(ids('And how many seats?', undefined, [t.ids.c25])).toEqual([t.ids.c25])
  expect(ids('Standup')).toHaveLength(5)
  expect(ids('What happened on Sunday?')).toEqual([])
})
it('a title match only narrows the head start when those meetings hold the rest of the question', async () => {
  const t = await rig(), now2 = now - 3_600_000
  const plain = t.store.createMeeting({ title: 'Meeting', startedAt: now2, endedAt: now2 + 60_000, eventId: null, app: null, attendees: [], state: 'done' })
  t.store.addSegments([{ meetingId: plain.id, track: 'them', speaker: null, text: 'Let us look at the roadmap.', startMs: 0, endMs: 1000 }])
  const planning = t.store.createMeeting({ title: 'Planning', startedAt: now2 - 86_400_000, endedAt: now2 - 86_340_000, eventId: null, app: null, attendees: [], state: 'done' })
  t.store.addSegments([{ meetingId: planning.id, track: 'them', speaker: null, text: 'The Lisbon offsite moves to May.', startMs: 0, endMs: 1000 }])
  t.indexer.ensure([plain.id, planning.id])
  // "in some meeting" is not the meeting titled "Meeting" when that one never mentions Lisbon
  expect(t.tools().headStart('what was the thing about lisbon we talked about in some meeting').searchIds ?? []).not.toEqual([plain.id])
  // a title still narrows when its meeting holds the rest
  expect(t.tools().headStart('what was the roadmap in the Meeting meeting').searchIds).toEqual([plain.id])
})
it('search by meaning also counts the exact words, so a name like "lisbon" is found even when meaning alone misses it', async () => {
  const t = await rig(), at = now - 3_600_000
  const m = t.store.createMeeting({ title: 'Planning', startedAt: at, endedAt: at + 60_000, eventId: null, app: null, attendees: [], state: 'done' })
  t.store.addSegments([{ meetingId: m.id, track: 'them', speaker: null, text: 'The Lisbon offsite moves to May.', startMs: 0, endMs: 1000 }])
  t.indexer.ensure([m.id])
  // a meaning model that finds nothing close
  const tools = createAskTools({ ...t, embedder: { ready: () => true, query: async () => undefined } }, { now })
  const got = await tools.call('search_meaning', { question: 'what was the thing about lisbon we talked about in some meeting', meeting_ids: null })
  expect(got.items.map(i => i.meetingId)).toContain(m.id)
})
it('finds by title, date, person and folder and shares MCP word search', async () => {
  const t = await rig(), tools = t.tools()
  const found = await tools.call('find_meetings', { title: 'cedar', from: '2026-11-25', to: '2026-11-26', person: 'Tess', folder: 'customers' })
  expect(found.meetings?.map(m => m.id)).toEqual([t.ids.c25])
  const title = await tools.call('search_words', { words: 'readiness' })
  expect(title.items.map(i => i.meetingId)).toEqual([t.ids.r19])
  const summary = await tools.call('search_words', { words: 'pairing' })
  expect(summary.items[0]).toMatchObject({ meetingId: t.ids.o24, atMs: null, text: expect.stringContaining('pairing') })
  const transcript = await tools.call('search_words', { words: 'train' })
  expect(transcript.items[0]).toMatchObject({ meetingId: t.ids.c17, atMs: 60000, text: expect.stringContaining('train') })
  const window = await tools.call('get_transcript', { meeting_id: t.ids.c17, from_ms: 60000, to_ms: 90000 })
  expect(window.items[0].atMs).toBe(60000)
  expect((await tools.call('get_transcript', { meeting_id: t.ids.c17, from_ms: 90000, to_ms: 100000 })).items).toEqual([])
  expect((await tools.call('search_meaning', { question: 'How much?' })).note).toContain('unavailable')
})
it('never reads trashed, deferred or removed meetings even through guessed ids', async () => {
  const t = await rig(), tools = t.tools()
  t.store.trashMeeting(t.ids.s25)
  t.store.updateMeeting(t.ids.c25, { transcriptionDeferred: true })
  t.store.deleteMeeting(t.ids.s24)
  for (const key of ['s25', 'c25', 's24']) await expect(tools.call('get_summary', { meeting_id: t.ids[key] })).rejects.toThrow()
  expect(tools.headStart('today').items).toEqual([])
})
it('numbers tool snippets as sources, removes invented citations and reports steps', async () => {
  const t = await rig(); let n = 0
  const got = await runAgent({ tools: t.tools(), question: 'What was the exact wording?', history: [], now, model: model(async req => ++n === 1
    ? { text: '', history: req.history, calls: [{ name: 'get_transcript', args: { meeting_id: t.ids.c17, from_ms: 0, to_ms: 120000 } }], read: 2, written: 3 }
    : { text: 'The train has no internet. [1] [99]', history: req.history, calls: [], read: 4, written: 5 }) })
  expect(got.answer).toContain('[1]'); expect(got.answer).not.toContain('[99]')
  expect(got.sources[0]).toMatchObject({ n: 1, meetingId: t.ids.c17, atMs: 60000 })
  expect(got.steps).toContainEqual(expect.objectContaining({ kind: 'transcript', title: 'Birch customer call' }))
  expect([got.rounds, got.read, got.written]).toEqual([1, 6, 8])
})
it('returns a bounded tool result even for long non-Latin text', async () => {
  const t = await rig(); t.store.setNotes(t.ids.c25, { enhanced: '内容'.repeat(10000) })
  let n = 0
  await runAgent({ tools: t.tools(), question: 'What is the exact wording?', history: [], now, model: model(async req => {
    if (++n === 1) return { text: '', history: req.history, calls: [{ name: 'get_summary', args: { meeting_id: t.ids.c25 } }], read: 1, written: 1 }
    const last = [...req.history].reverse().find(h => h.type === 'model' && h.response.some(r => typeof r !== 'string' && r.type === 'functionCall'))!
    expect(last.type).toBe('model')
    if (last.type === 'model') {
      const call = last.response.at(-1)!
      expect(typeof call).toBe('object')
      if (typeof call !== 'string' && call.type === 'functionCall') {
        expect((await count([JSON.stringify(call.result)]))[0]).toBeLessThanOrEqual(1500)
        expect(JSON.stringify(call.result)).toContain('cut')
      }
    }
    return { text: 'Done. [1]', history: req.history, calls: [], read: 1, written: 1 }
  }) })
})
it('reserves the last ten seconds for answering and ignores late tokens', async () => {
  const t = await rig(); vi.useFakeTimers()
  let oldToken: ((text: string) => void) | undefined
  const tokens: string[] = []
  const turn = vi.fn<AgentModel['turn']>(async (req, token) => {
    if (req.tools) { oldToken = token; return new Promise(() => {}) }
    oldToken?.('Late text')
    token('Final answer')
    return { text: 'Final answer', history: req.history, calls: [], read: 1, written: 1 }
  })
  const task = runAgent({ tools: t.tools(), question: 'Standup today', history: [], now, model: model(turn), onToken: token => tokens.push(token) })
  await vi.advanceTimersByTimeAsync(50000)
  expect((await task).answer).toBe('Final answer')
  expect(tokens).toEqual(['Final answer'])
  expect(vi.getTimerCount()).toBe(0)
})
it('has a hard sixty-second deadline even if a model never resolves', async () => {
  const t = await rig(); vi.useFakeTimers()
  const task = runAgent({ tools: t.tools(), question: 'Standup today', history: [], now, model: model(async () => new Promise(() => {})) })
  await vi.advanceTimersByTimeAsync(60000)
  expect(await task).toMatchObject({ timedOut: true, answer: '' })
  expect(vi.getTimerCount()).toBe(0)
})
it('honors user cancellation and clears its timers', async () => {
  const t = await rig(), ac = new AbortController(); ac.abort()
  await expect(runAgent({ tools: t.tools(), question: 'A question', history: [], now, model: model(async () => { throw new Error('Must not run') }), signal: ac.signal })).rejects.toThrow()
})

it('uses the agent for a meeting chip, saves its steps and keeps MCP ask answer-only', async () => {
  const t = await rig()
  const { hookConversations } = await import('../src/main/library/conversations')
  const views: import('../src/shared/types').ConversationView[] = []
  const agent = vi.fn<AgentModel['turn']>(async req => ({ text: 'The release is ready. [1]', history: req.history, calls: [], read: 1, written: 1 }))
  const chats = hookConversations({ ...t, queue: createQueue({ recording: () => false, smallMac: false }), model: { llm: async () => ({ contextSize: 32768, count, agent, chat: async () => { throw new Error('Must use agent') } }) }, send: v => views.push(v), sendList: () => {}, waitsForModel: () => false, waitsForMeeting: () => false, betaEnabled: () => true, agentEnabled: () => true, now: () => now })
  const id = t.library.current([{ kind: 'meeting', id: t.ids.s25 }])
  await chats.ask(id, 'What was decided?').done
  const turn = chats.view(id)!.turns[0]
  expect(turn).toMatchObject({ status: 'done', answer: 'The release is ready. [1]', steps: [{ kind: 'found', count: 1 }, { kind: 'summary', title: 'Standup' }] })
  expect(t.library.turns(id)[0].steps).toEqual(turn.steps)
  expect(turn.steps?.[0].runDurationMs).toBe(0)
  expect(turn.steps?.[1].meetings).toEqual([{ meetingId: t.ids.s25, title: 'Standup', startedAt: t.store.meeting(t.ids.s25)!.startedAt }])
  expect(views.some(v => v.turns[0]?.status === 'answering' && v.turns[0].steps?.length)).toBe(true)
  const result = await chats.askOnce('What was standup about today?', [])
  expect(result).toMatchObject({ answer: 'The release is ready. [1]', sources: [{ meetingId: t.ids.s25 }] })
  expect(result).not.toHaveProperty('steps')
})

it('reports an empty final response as a failure instead of a completed blank answer', async () => {
  const t = await rig()
  await expect(runAgent({ tools: t.tools(), question: 'A question', history: [], now, model: model(async req => ({ text: '', history: req.history, calls: [], read: 1, written: 0 })) })).rejects.toThrow('did not finish an answer')
})

it('asks the model to search incomplete evidence instead of reusing the closed one-shot prompt', async () => {
  const t = await rig()
  await runAgent({ tools: t.tools(), question: cases[14].question, history: [], now, model: model(async req => {
    expect(req.history[0].type).toBe('system')
    const text = JSON.stringify(req.history)
    expect(text).toContain('before saying the notes do not hold the answer')
    expect(text).toContain("I couldn't find anything about")
    expect(text).not.toContain("Your notes don't hold that answer.")
    expect(text).toContain('initial summaries are not a complete search')
    expect(text).not.toContain('Use only what is in these parts')
    expect(text).not.toContain('<meetings>')
    expect(text).toContain('thirty dollars')
    return { text: req.requireSearch ? '' : 'Thirty dollars. [1]', history: req.history, calls: req.requireSearch ? [{ name: 'search_words', args: { words: 'pricing', meeting_ids: null } }] : [], read: 1, written: 1 }
  }) })
})

it('makes a never-calling model fail the eval even if it guesses every fact', async () => {
  const { toolUsePass } = await import('./fixtures/askAgent')
  const required = cases.filter(c => c.toolUse === 'required')
  expect(required.length).toBe(9)
  expect(required.every(c => !toolUsePass(c, 0))).toBe(true)
  expect(required.every(c => toolUsePass(c, 1))).toBe(true)
  expect(toolUsePass(cases[0], 0)).toBe(true)
  expect(toolUsePass(cases[0], 1)).toBe(false)
  const t = await rig()
  for (const c of required.filter(c => c.expected.length)) {
    const head = t.tools().headStart(c.question, c.follow?.map(key => t.ids[key])).items.map(i => i.text).join(' ').toLowerCase()
    expect(c.facts.some(f => !head.includes(f.toLowerCase())), c.question).toBe(true)
  }
  // Friday and the launch question already have their evidence; do not force an unnecessary search.
  for (const index of [10, 18]) {
    const c = cases[index], head = t.tools().headStart(c.question).items.map(i => i.text).join(' ').toLowerCase()
    expect(c.facts.every(f => head.includes(f.toLowerCase()))).toBe(true)
  }
})

it('carries follow-up meeting context into both searches, including folder Ask', async () => {
  const t = await rig(), tools = t.tools(t.store.folderMeetingIds(t.ids.customers))
  const head = tools.headStart('And how many seats?', [t.ids.c25], cases[25].history![0].question)
  expect(head.items.map(i => i.meetingId)).toEqual([t.ids.c25])
  expect(head.searchIds).toEqual([t.ids.c25])
  const words = await tools.call('search_words', { words: 'Tess', meeting_ids: null }, { meetingIds: head.searchIds })
  expect(words.items.map(i => i.meetingId)).toEqual([t.ids.c25])
  const query = vi.fn(async (_q: string) => new Float32Array([1]))
  const semantic = createAskTools({ ...t, embedder: { ready: () => true, query } }, { now })
  const top = vi.spyOn(t.indexer.vectors(), 'top').mockReturnValue([])
  await semantic.call('search_meaning', { question: 'seat count', meeting_ids: null }, { meetingIds: head.searchIds, previousQuestion: cases[25].history![0].question })
  expect(query.mock.calls[0][0]).toContain('What did Cedar agree to today?')
  expect(top.mock.calls[0][2]).toEqual(new Set([t.ids.c25]))
  expect(tools.headStart('What happened at Birch?', [t.ids.c25]).searchIds).toEqual([t.ids.c17])
  expect(t.tools([t.ids.s25]).headStart('And how many seats?', [t.ids.c25]).items).toEqual([])
})

it('heads a person and topic question with relevant meetings rather than unrelated facts by that person', async () => {
  const t = await rig(), head = t.tools().headStart(cases[14].question)
  expect(head.items.map(i => i.meetingId)).toEqual([t.ids.c25])
  expect(head.needsTranscript).toBe(true)
})

it.each([25, 32, 34])('requires a model search before accepting the answer for fixture item %i', async index => {
  const t = await rig(), c = cases[index]
  let turns = 0
  const turn = vi.fn<AgentModel['turn']>(async req => {
    if (!turns++) {
      expect(req.requireSearch).toBe(true)
      return { text: '', history: req.history, calls: [{ name: 'search_words', args: { words: index === 25 ? 'seats' : 'unrecorded', meeting_ids: null } }], read: 1, written: 1 }
    }
    expect(req.requireSearch).not.toBe(true)
    return { text: index === 25 ? 'Fifty seats. [2]' : "Your notes don't hold that answer.", history: req.history, calls: [], read: 1, written: 1 }
  })
  const got = await runAgent({ tools: t.tools(), model: model(turn), question: c.question, history: c.history ?? [], follow: c.follow?.map(id => t.ids[id]), now })
  expect(got.rounds).toBe(1)
  if (index === 25) expect(got.sources.find(s => s.n === 2)).toMatchObject({ meetingId: t.ids.c25, excerpt: expect.stringContaining('fifty') })
})

it('retries an uncited draft with a required search without replacing earlier history', async () => {
  const t = await rig(); let n = 0; let first: unknown[] = []; const visible: string[] = []
  const turn = vi.fn<AgentModel['turn']>(async (req, token) => {
    if (!n++) { token("Your notes don't hold that answer.") }
    if (n === 1) { first = req.history.slice(0, -1); return { text: "Your notes don't hold that answer.", history: [...req.history.slice(0, -1), { type: 'model', response: ["Your notes don't hold that answer."] }], calls: [], read: 1, written: 1 } }
    if (n === 2) {
      expect(req.requireSearch).toBe(true)
      expect(req.history.slice(0, first.length)).toEqual(first)
      return { text: '', history: req.history, calls: [{ name: 'search_words', args: { words: 'release' } }], read: 1, written: 1 }
    }
    return { text: 'The release is ready. [1]', history: req.history, calls: [], read: 1, written: 1 }
  })
  const got = await runAgent({ tools: t.tools(), model: model(turn), question: 'Standup today', history: [], now, onToken: text => visible.push(text) })
  expect(visible.join('')).not.toContain("don't hold")
  expect(got.rounds).toBe(1)
  expect(turn).toHaveBeenCalledTimes(3)
})


it('does not allow an ignored search requirement or failed reads to become a missing-answer claim', async () => {
  const t = await rig()
  await expect(runAgent({ tools: t.tools(), question: cases[32].question, history: [], now, model: model(async req => ({ text: "Your notes don't hold it.", history: req.history, calls: [], read: 1, written: 1 })) })).rejects.toThrow('required search')
  let turns = 0
  await expect(runAgent({ tools: t.tools(), question: cases[32].question, history: [], now, model: model(async req => {
    expect(req.requireSearch).toBe(true); turns++
    return { text: '', history: req.history, calls: [{ name: 'search_words', args: { words: '' } }], read: 1, written: 1 }
  }) })).rejects.toThrow('search did not finish')
  expect(turns).toBe(4)
})

it('keeps unrelated budget chunks out of the pricing search and numbered sources', async () => {
  const t = await rig(), head = t.tools().headStart(cases[14].question)
  const tools = createAskTools({ ...t, embedder: { ready: () => true, query: async () => new Float32Array([1]) } }, { now })
  vi.spyOn(t.indexer.vectors(), 'top').mockReturnValue([...t.library.chunksOf(t.ids.c25), ...t.library.chunksOf(t.ids.p5)].map(c => c.id))
  const got = await tools.call('search_meaning', { question: cases[14].question, meeting_ids: null }, { meetingIds: head.searchIds })
  expect(got.items.map(i => i.meetingId)).toEqual([t.ids.c25])
  expect(got.items[0].text).toContain('fifty seats')
  expect(t.tools().headStart('And how many seats?', undefined, cases[25].history![0].question).searchIds).toEqual([t.ids.c25])
  const sunday = t.tools().headStart(cases[33].question)
  expect(sunday.searchIds).toEqual([])
  expect(sunday.note).toContain('11/22/2026')
})

it('answers the fixture Sunday date with zero meetings without asking a model to search', async () => {
  const t = await rig(), turn = vi.fn()
  const got = await runAgent({ tools: t.tools(), model: model(turn), question: cases[33].question, history: [], now })
  expect(got.rounds).toBe(0); expect(got.sources).toEqual([])
  expect(got.answer).toMatch(/There were no meetings/); expect(turn).not.toHaveBeenCalled()
})
