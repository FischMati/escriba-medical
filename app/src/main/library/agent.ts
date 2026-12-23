import type { ChatHistoryItem, ChatModelFunctions, LlamaTextJSON } from 'node-llama-cpp'
import type { LibrarySource } from '../../shared/types'
import { recordAgentStep, type AgentMeeting, type AgentStep } from '../../shared/askAgent'
import type { History } from './prompt'
import { agentInstructions, agentQuestion } from './agentPrompt'
import { askTools, ReadArgumentError, type ReadSelection, type AskTools, type ToolResult } from './agentTools'
import { citedIn, normalizeCitations, tidyAgentCitations as tidyCitations } from '../../shared/citations'
import { t, language } from '../../shared/i18n'
import { withoutPreamble } from '../../shared/answerPreamble'

const MODELS = new Set(['gemma-4-e4b', 'gemma-4-e4b-compact', 'gpt-oss-20b', 'gemma-4-26b-a4b', 'gemma-4-26b-a4b-compact', 'gpt-oss-120b'])
export const agentEnabled = (enabled: boolean, modelId?: string): boolean => enabled && MODELS.has(modelId ?? '')
export const AGENT_ROUNDS = 4
export const AGENT_MS = 60000
/** the budget when the notes model runs on the processor alone: reading one question took ~100 s there (#272) */
export const AGENT_CPU_MS = 5 * AGENT_MS
export const RESULT_TOKENS = 1500
export type AgentReadTrace = Partial<ReadSelection> & { name: string; args: unknown; status: 'executed' | 'rejected' | 'failed' | 'unavailable' | 'skipped'; origin?: 'follow-up' | 'scope'; result?: unknown; error?: string }
export type AgentCall = { name: string; args: unknown; raw?: LlamaTextJSON }
export type AgentRequest = { history: ChatHistoryItem[]; tools?: ChatModelFunctions; requireSearch?: boolean; diagnostics?: boolean; maxTokens: number }
export type AgentResponse = { text: string; history: ChatHistoryItem[]; calls: AgentCall[]; read: number; written: number; stopReason?: string; unparsedToolSyntax?: boolean; controlSyntax?: boolean; diagnostics?: { rawResponse: string; rawStream: string; cleanResponse: string; cut: boolean; continuationSuffix?: string; responseSegments?: string[]; stopTrigger?: (string | number)[] | null } }
export type AgentModel = { contextSize: number; count(texts: string[]): Promise<number[]>; turn(req: AgentRequest, onToken: (text: string) => void, signal?: AbortSignal): Promise<AgentResponse> }

/** Cut with the loaded tokenizer, including the notice in the allowance. */
async function cut(text: string, tokens: number, count: AgentModel['count']): Promise<string> {
  if ((await count([text]))[0] <= tokens) return text
  const tail = '\n[Text cut to fit the source limit.]'
  let low = 0, high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if ((await count([text.slice(0, mid) + tail]))[0] <= tokens) low = mid
    else high = mid - 1
  }
  return text.slice(0, low) + tail
}

/** Abort even a slow search; its late result must never add sources or steps. */
async function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void work.catch(() => {}); throw signal.reason }
  let abort: () => void = () => {}
  const stopped = new Promise<never>((_, reject) => { abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true }) })
  try { return await Promise.race([work, stopped]) } finally { signal.removeEventListener('abort', abort) }
}

export async function runAgent(o: { tools: AskTools; model: AgentModel; question: string; history: History; follow?: string[]; now: number; signal?: AbortSignal; onRead?: (trace: AgentReadTrace) => void; onStep?: (s: AgentStep) => void; onSources?: (s: LibrarySource[]) => void; onToken?: (text: string) => void; onReset?: () => void; clock?: () => number
  /** how long it may take; longer when the notes model runs without the graphics card (#272) */
  budgetMs?: number }) {
  const budget = o.budgetMs ?? AGENT_MS
  const clock = o.clock ?? performance.now.bind(performance), start = clock()
  const deadline = new AbortController(), timer = setTimeout(() => deadline.abort(), budget)
  const signal = o.signal ? AbortSignal.any([o.signal, deadline.signal]) : deadline.signal
  const exploration = new AbortController(), explorationTimer = setTimeout(() => exploration.abort(), budget - 10000)
  const exploring = AbortSignal.any([signal, exploration.signal])
  const count: AgentModel['count'] = texts => untilStopped(o.model.count(texts), signal)
  const sources: LibrarySource[] = []
  let steps: AgentStep[] = [], callIndex = 0
  let rounds = 0, read = 0, written = 0, answer = '', streamed = '', canStream = false, recovering = false, priorPartial = ''
  const step = (s: AgentStep) => { if (!signal.aborted || s.call && s.call.status !== 'running') { steps = recordAgentStep(steps, s); o.onStep?.(s) } }
  const meetingsOf = (result: ToolResult): AgentMeeting[] => [...new Map([
    ...(result.meetings ?? []).map(m => ({ meetingId: m.id, title: m.title, startedAt: Date.parse(m.date) })),
    ...result.items.map(({ meetingId, title, startedAt }) => ({ meetingId, title, startedAt })),
    ...(result.target ? [result.target] : []),
  ].map(m => [m.meetingId, m])).values()].slice(0, 20)
  // Leave room for function definitions, call syntax and the final answer without shifting old history.
  let remaining = Math.max(0, o.model.contextSize - 4096)
  const pack = async (result: ToolResult, budget: number) => {
    const output: { meetings?: ToolResult['meetings']; sources: Array<{ n: number; meeting_id: string; title: string; date: string; day: string; at_ms: number | null; text: string }>; note?: string } = { sources: [], ...(result.note ? { note: result.note } : {}) }
    const size = async () => (await count([JSON.stringify(output)]))[0]
    const markCut = () => { output.note = `${result.note ?? ''} Remaining results cut to fit the source limit.`.trim() }
    if (result.meetings) {
      output.meetings = []
      for (const m of result.meetings) {
        output.meetings.push(m)
        if (await size() > budget - 80) { output.meetings.pop(); markCut(); break }
      }
    }
    for (const item of result.items) {
      const existing = sources.find(s => s.meetingId === item.meetingId && s.atMs === item.atMs && s.excerpt === item.text)
      const room = budget - await size() - 160
      if (room < 80) { markCut(); break }
      const text = await cut(item.text, Math.min(RESULT_TOKENS - 80, room), count)
      const n = existing?.n ?? sources.length + 1
      const entry = { n, meeting_id: item.meetingId, title: item.title, date: new Date(item.startedAt).toISOString(), day: new Date(item.startedAt).toLocaleDateString('en-US', { weekday: 'long' }), at_ms: item.atMs, text }
      output.sources.push(entry)
      if (await size() > budget - 40) { output.sources.pop(); markCut(); break }
      if (!existing) sources.push({ n, meetingId: item.meetingId, title: item.title, startedAt: item.startedAt, atMs: item.atMs, excerpt: text })
      if (text !== item.text) markCut()
    }
    o.onSources?.([...sources])
    return output
  }
  // Date recaps share space fairly: every available summary gets a source, or we ask for a shorter period.
  const packPeriod = async (head: ToolResult, budget: number) => {
    const output = { meetings_without_summaries: head.meetings?.filter(m => !head.items.some(i => i.meetingId === m.id)) ?? [],
      sources: head.items.map((item, i) => ({ n: i + 1, meeting_id: item.meetingId, title: item.title, date: new Date(item.startedAt).toISOString(), at_ms: null, text: '' })), note: '' }
    const base = (await count([JSON.stringify(output)]))[0]
    let allowance = Math.min(RESULT_TOKENS - 80, Math.floor((budget - base - 80) / Math.max(1, head.items.length)))
    while (allowance >= 64) {
      for (let i = 0; i < head.items.length; i++) output.sources[i].text = await cut(head.items[i].text, allowance, count)
      const shortened = output.sources.some((s, i) => s.text !== head.items[i].text)
      output.note = [shortened ? 'Every meeting is represented, but summaries were shortened to fit. Do not claim omitted details were checked.' : '', output.meetings_without_summaries.length ? 'Some meetings have no summary. Say that coverage is incomplete.' : ''].filter(Boolean).join(' ')
      if ((await count([JSON.stringify(output)]))[0] <= budget) {
        sources.push(...output.sources.map((s, i) => ({ n: s.n, meetingId: s.meeting_id, title: s.title, startedAt: head.items[i].startedAt, atMs: null, excerpt: s.text })))
        o.onSources?.([...sources])
        return { text: JSON.stringify(output), shortened }
      }
      allowance = Math.floor(allowance * .8)
    }
    return undefined
  }
  try {
    signal.throwIfAborted()
    const head = o.tools.headStart(o.question, o.follow, o.history.at(-1)?.question)
    if (head.clarification) {
      if ('unresolved' in head.clarification) answer = t('Which meeting do you mean?')
      else {
        const { title, dates } = head.clarification
        const labels = dates.slice(0, 2).map(date => new Intl.DateTimeFormat(language(), { year: 'numeric', month: 'short', day: 'numeric' }).format(date))
        if (dates.length > 2) labels.push(t('another date'))
        answer = t('Which {title} meeting do you mean, {dates}?', { title: title.replace(/\s+/g, ' ').slice(0, 100), dates: new Intl.ListFormat(language(), { type: 'disjunction' }).format(labels) })
      }
      o.onSources?.([]); o.onToken?.(answer)
      return { answer, sources, steps, rounds, seconds: (clock() - start) / 1000, read, written, timedOut: false }
    }
    if (head.period) {
      step({ ...head.step, meetings: meetingsOf(head) })
      if (!head.meetings?.length) {
        const format = new Intl.DateTimeFormat(language(), { year: 'numeric', month: 'short', day: 'numeric' })
        answer = t('There were no meetings from {from} to {to}.', { from: format.format(head.period.from), to: format.format(head.period.to - 1) })
        o.onToken?.(answer)
        return { answer, sources, steps, rounds, seconds: (clock() - start) / 1000, read, written, timedOut: false }
      }
      if (!head.items.length && !head.scoped) {
        answer = t('These meetings do not have summaries yet.'); o.onToken?.(answer)
        return { answer, sources, steps, rounds, seconds: (clock() - start) / 1000, read, written, timedOut: false }
      }
    }
    const knownMeetings = new Map(meetingsOf(head).map(m => [m.meetingId, m]))
    const searchContext = { meetingIds: head.searchIds, people: head.people, ...(head.followed ? { previousQuestion: o.history.at(-1)?.question } : {}) }
    let mustSearch = !head.items.length || !!head.followed || !!head.needsTranscript, searched = false, supplemented = false
    const supplementedIds = new Set<string>()
    const unreadContext = () => {
      const ids = head.scoped ? head.searchIds : head.followed && head.searchIds?.length === 1 && sources.length > 0 ? head.searchIds : []
      return ids?.find(id => !supplementedIds.has(id) && !sources.some(s => s.meetingId === id && s.atMs !== null))
    }
    const execute = async (call: AgentCall, allowed: boolean, origin?: AgentReadTrace['origin']) => {
      const trace: AgentReadTrace = { name: call.name, args: call.args, status: 'skipped', ...(origin ? { origin } : {}) }
      let packed: string | Awaited<ReturnType<typeof pack>> = 'Tool round limit reached. Answer from existing sources.'
      if (allowed && remaining >= 400 && !signal.aborted && clock() - start < budget - 10000) {
        const began = clock()
        const args = call.args && typeof call.args === 'object' ? call.args as Record<string, unknown> : {}
        const query = ['words', 'question', 'title', 'person', 'folder', 'from', 'to'].flatMap(k => typeof args[k] === 'string' ? [args[k] as string] : []).join(' · ').slice(0, 400)
        const target = typeof args.meeting_id === 'string' ? knownMeetings.get(args.meeting_id) : undefined
        const pending: AgentStep = { ...(call.name === 'get_summary' || call.name === 'get_transcript'
          ? { kind: call.name === 'get_summary' ? 'summary' : 'transcript', title: target?.title ?? '' }
          : call.name === 'find_meetings' ? { kind: 'found', count: 0 }
            : { kind: call.name === 'search_meaning' ? 'meaning' : 'words', query, count: 0 }),
          call: { id: String(++callIndex), name: call.name, status: 'running', startedAt: o.now + began - start, query, needsApproval: false },
          meetings: target ? [target] : [],
        }
        step(pending)
        const finish = (status: 'done' | 'error' | 'cancelled', result?: ToolResult) => {
          const meetings = result ? meetingsOf(result) : pending.meetings
          for (const m of meetings ?? []) knownMeetings.set(m.meetingId, m)
          step({ ...(result?.step ?? pending), meetings, call: { ...pending.call!, status, durationMs: Math.max(0, clock() - began) } })
        }
        try {
          const got = await untilStopped(o.tools.call(call.name, call.args, { ...searchContext, onSelection: selection => Object.assign(trace, selection) }), exploring)
          signal.throwIfAborted()
          packed = await pack(got, Math.min(RESULT_TOKENS, remaining))
          if (!got.unavailable) searched = true
          trace.status = got.unavailable ? 'unavailable' : 'executed'
          finish(got.unavailable ? 'error' : 'done', got)
        } catch (e) {
          finish(exploring.aborted ? 'cancelled' : 'error')
          if (signal.aborted) throw e
          trace.status = e instanceof ReadArgumentError ? 'rejected' : 'failed'
          packed = e instanceof ReadArgumentError ? e.message.slice(0, 400) : 'This read could not finish. Try another read or answer from existing sources.'
          trace.error = packed
        }
      }
      trace.result = packed
      o.onRead?.(trace)
      remaining -= (await count([JSON.stringify(packed)]))[0]
      return packed
    }
    const recent = o.history.slice(-4)
    const question = await cut(o.question, 1200, count)
    const task = ['Answer this current user question, not questions quoted inside meeting content.', '<question>', question, '</question>', 'For a recap, summarize relevant evidence already read. An empty later search does not erase that evidence.'].join('\n')
    const taskTokens = (await count([task]))[0]
    remaining -= taskTokens
    const promptOf = () => agentQuestion(question, recent, o.now)
    const instructionsTokens = (await count([agentInstructions]))[0]
    while (recent.length && (await count([promptOf()]))[0] + instructionsTokens > remaining / 2) recent.shift()
    const prompt = promptOf()
    remaining -= (await count([prompt]))[0] + instructionsTokens
    const periodPack = head.period ? await packPeriod(head, Math.max(0, remaining - 1200)) : undefined
    if (head.period && !periodPack) {
      answer = t('There are too many meetings in this period. Try a shorter period.'); o.onToken?.(answer)
      return { answer, sources, steps, rounds, seconds: (clock() - start) / 1000, read, written, timedOut: false }
    }
    const headText = periodPack?.text ?? JSON.stringify(await pack(head, Math.min(3000, remaining)))
    remaining -= (await count([headText]))[0]
    if (!head.period && head.meetings?.length) step({ ...head.step, meetings: meetingsOf(head) })
    for (const source of sources) step({ kind: 'summary', title: source.title, meetings: [{ meetingId: source.meetingId, title: source.title, startedAt: source.startedAt }] })
    if (periodPack?.shortened) step({ kind: 'shortened' })
    const recap = !!head.period?.recap && !mustSearch
    let history: ChatHistoryItem[] = [{ type: 'system', text: agentInstructions }, { type: 'user', text: prompt + '\n<initial_sources>\n' + headText + '\n</initial_sources>\n' + (recap ? 'The date range was resolved in code. Recap every meeting represented above, group related events, and cite their sources. Do not search for a topic quoted inside a summary.\n' : '') + task }, { type: 'model', response: [] }]
    while (!signal.aborted) {
      const final = recap || recovering || supplemented || rounds >= AGENT_ROUNDS || exploration.signal.aborted || clock() - start >= budget - 10000 || remaining < 400
      if (final && mustSearch && !searched) throw new Error('The search did not finish before the answer budget ended')
      if (final && !recap && !recovering && !supplemented) {
        step({ kind: 'limit' })
        remaining -= taskTokens
        history = [...history, { type: 'user', text: 'Answer now using the sources already read, or ask one short clarifying question. Do not call more tools.\n' + task }, { type: 'model', response: [] }]
      }
      streamed = ''
      canStream = (searched || final) && !recovering && !unreadContext()
      let result: AgentResponse
      try { result = await untilStopped(o.model.turn({ history, ...(final ? {} : { tools: askTools, requireSearch: mustSearch && !searched }), maxTokens: 1024 }, text => { if (!signal.aborted && (final || !exploring.aborted)) { streamed += text; if (canStream) o.onToken?.(text) } }, final ? signal : exploring), final ? signal : exploring) } catch (e) {
        if (signal.aborted || !exploration.signal.aborted || final) throw e
        o.onReset?.()
        continue
      }
      read += result.read; written += result.written
      history = result.history
      result.text = normalizeCitations(result.text, sources)
      if (!result.calls.length || final) {
        if (!result.text.trim()) {
          if (!recovering && (searched || final && sources.length > 0) && clock() - start < budget && remaining >= 200) {
            recovering = true
            priorPartial = streamed
            if (!priorPartial.trim()) o.onReset?.()
            remaining -= result.written + 100 + taskTokens
            history = [...history, { type: 'user', text: 'The last response did not contain an answer. Write a plain answer now using the initial summaries and every source already read. Do not emit thinking, control tags or tool calls. If the completed searches found no answer, say so briefly.\n' + task }, { type: 'model', response: [] }]
            continue
          }
          if (!streamed.trim() && !priorPartial.trim()) o.onReset?.()
          throw new Error('The model did not finish an answer')
        }
        if (mustSearch && !searched) throw new Error('The model did not complete the required search')
        const cited = new Set(citedIn(result.text))
        if (!final && !searched && !sources.some(s => cited.has(s.n))) {
          mustSearch = true
          remaining -= result.written + 100 + taskTokens
          o.onReset?.()
          history = [...history, { type: 'user', text: 'Search for the requested information before answering or concluding it is missing. Use the previous question and current meeting IDs for a follow-up. Choose topic keywords or the parsed date range, not an unrelated date.\n' + task }, { type: 'model', response: [] }]
          continue
        }
        // shortcut: recognize English absence replies alongside the existing English question parsing.
        const absent = /\b(?:don't|do not|doesn't|does not) (?:hold|contain|include|provide)\b|\b(?:cannot|can't|couldn't) (?:find|answer)\b/i.test(result.text)
        const unread = unreadContext()
        if ((!final || head.scoped) && (searched || head.scoped) && unread && absent && !cited.size && rounds < AGENT_ROUNDS && remaining - result.written - 100 >= 400 && !exploring.aborted && clock() - start < budget - 10000) {
          supplemented = true
          rounds++
          remaining -= result.written + 100 + taskTokens
          o.onReset?.()
          // A summary omitted by packing still comes before its transcript; neither read depends on name spelling.
          const summary = head.scoped && head.items.some(s => s.meetingId === unread) && !sources.some(s => s.meetingId === unread)
          const packed = await execute(summary ? { name: 'get_summary', args: { meeting_id: unread } } : { name: 'get_transcript', args: { meeting_id: unread, from_ms: 0, to_ms: 300000 } }, true, head.scoped ? 'scope' : 'follow-up')
          if (!summary && typeof packed !== 'string') supplementedIds.add(unread)
          // This application-initiated read is evidence, never a fabricated model function call.
          history = [...history, { type: 'user', text: (head.scoped ? 'The search did not read the selected note in full. The application read additional selected-note evidence.' : 'The search only returned summary evidence. The application read one bounded transcript window for this follow-up.') + ' Use all initial and retrieved sources to answer now without more tools. A transcript window is not a complete transcript search.\n<additional_sources>\n' + JSON.stringify(packed) + '\n</additional_sources>\n' + task }, { type: 'model', response: [] }]
          continue
        }
        if (head.scoped && unread && absent && !cited.size) throw new Error('The selected notes were not checked before the answer budget ended')
        if (!canStream) { if (priorPartial) o.onReset?.(); o.onToken?.(result.text) }
        answer = result.text; break
      }
      o.onReset?.()
      rounds++
      remaining -= result.written + 100 + taskTokens
      // The worker constrains parallel calls to one; reject an unexpected batch without executing it.
      for (const call of result.calls) {
        const packed = await execute(call, result.calls.length === 1)
        const last = history.at(-1)
        if (last?.type !== 'model') throw new Error('Model history must end in a response')
        // Copy only the last container; all earlier turns and function results remain unchanged.
        history = [...history.slice(0, -1), { ...last, response: [...last.response, { type: 'functionCall', startsNewChunk: call === result.calls[0], name: call.name, params: call.args, result: packed, ...(call.raw ? { rawCall: call.raw } : {}) }] }]
      }
      // Keep completed tool results intact, then put the actual task nearest the next generation.
      history = [...history, { type: 'user', text: task }, { type: 'model', response: [] }]
    }
  } catch (e) {
    if (!deadline.signal.aborted || o.signal?.aborted) throw e
    answer = canStream ? streamed : priorPartial
  } finally { clearTimeout(timer); clearTimeout(explorationTimer) }
  if (!answer.trim() && !deadline.signal.aborted) throw new Error('The model did not finish an answer')
  return { answer: tidyCitations(withoutPreamble(answer), sources), sources, steps, rounds, seconds: (clock() - start) / 1000, read, written, timedOut: deadline.signal.aborted }
}
