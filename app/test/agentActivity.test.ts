import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement, type ComponentProps } from 'react'
import { jsxDEV } from 'react/jsx-dev-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { AgentActivity, AgentToolCall } from '../src/renderer/src/components/AgentActivity'
import { recordAgentStep, type AgentStep } from '../src/shared/askAgent'
import type { ConversationTurn } from '../src/shared/types'
import { runAgent, type AgentModel } from '../src/main/library/agent'
import type { AskTools, ToolResult } from '../src/main/library/agentTools'

vi.mock('react/jsx-dev-runtime', async original => {
  const runtime = await original<typeof import('react/jsx-dev-runtime')>()
  return { ...runtime, jsxDEV: vi.fn(runtime.jsxDEV) }
})
beforeEach(() => vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) }))
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals() })
const meeting = { meetingId: 'fiction', title: 'Lantern planning', startedAt: new Date(2026, 10, 24, 12).getTime() }
const names = ['find_meetings', 'search_words', 'search_meaning', 'get_summary', 'get_transcript'] as const
function stepFor(name: typeof names[number], status: 'running' | 'done' | 'error' | 'cancelled'): AgentStep {
  return { ...(name === 'find_meetings' ? { kind: 'found', count: 1 } : name === 'search_words' || name === 'search_meaning' ? { kind: name === 'search_words' ? 'words' : 'meaning', query: 'paper guide', count: 1 } : { kind: name === 'get_summary' ? 'summary' : 'transcript', title: meeting.title }),
    meetings: [meeting], call: { id: '1', name, status, startedAt: 1000, ...(status !== 'running' ? { durationMs: 1250 } : {}), query: 'paper guide', needsApproval: false } }
}
for (const name of names) for (const status of ['running', 'done', 'error', 'cancelled'] as const) it(`renders ${name} ${status} with accessible disclosure, query or read target and note action`, () => {
  const onSource = vi.fn(), step = stepFor(name, status)
  const html = renderToStaticMarkup(createElement(AgentToolCall, { step, onSource, live: status === 'running' }))
  expect(html).toContain(`data-state="${status}"`)
  expect(html).toContain('<summary>')
  expect(html).not.toContain('<details open')
  expect(html).toContain(meeting.title)
  expect(html).toContain('Nov 24, 2026')
  expect(html.includes('class="chat-step"')).toBe(status === 'running')
  expect(html).not.toContain('agent-duration')
  expect(html).not.toContain('1.3 sec')
  if (name.startsWith('search') || name === 'find_meetings') expect(html).toContain('paper guide')
  else expect(html).toContain(name === 'get_summary' ? 'Summary' : 'Transcript')
  if (status === 'error') expect(html).toContain('That search could not finish.')
  if (status === 'cancelled') expect(html).toContain('Stopped')
  const button = vi.mocked(jsxDEV).mock.calls.find(([type, props]) => type === 'button' && (props as ComponentProps<'button'>).className === 'agent-meeting')![1] as ComponentProps<'button'>
  button.onClick!({} as Parameters<NonNullable<typeof button.onClick>>[0])
  expect(onSource).toHaveBeenCalledWith({ ...meeting, n: 0, atMs: null })
})
it('keeps a call in place, preserves repeated calls as distinct rows and persists terminal metadata as JSON', () => {
  const first = stepFor('get_summary', 'running'), done = stepFor('get_summary', 'done')
  let steps = recordAgentStep([], first)
  steps = recordAgentStep(steps, done)
  steps = recordAgentStep(steps, { ...done, call: { ...done.call!, id: '2' } })
  expect(steps).toHaveLength(2)
  expect(steps[0]).toEqual(done)
  expect(JSON.parse(JSON.stringify(steps))).toEqual(steps)
})
it('keeps working between tool calls and while writing, stopping only at a terminal state', () => {
  const turn: ConversationTurn = { id: 1, question: '', answer: '', sources: [], status: 'answering', steps: [] }
  const render = () => renderToStaticMarkup(createElement(AgentActivity, { turn, onSource() {} }))
  expect(render()).toContain('Thinking…')
  expect(render()).not.toContain('<details')
  turn.steps = [stepFor('search_words', 'running')]
  expect(render()).toContain('class="chat-step"')
  turn.answer = 'First words'
  expect(render()).toContain('class="chat-step"')
  turn.answer = ''
  turn.steps = [{ ...stepFor('search_words', 'done'), runDurationMs: 4200 }]
  expect(render()).toContain('class="chat-step"')
  for (const status of ['done', 'failed', 'stopped'] as const) {
    turn.status = status
    const html = render()
    expect(html).not.toContain('class="chat-step"')
    expect(html).toContain('4.2 sec')
    expect(html).toContain(status === 'done' ? 'Meeting activity' : status === 'stopped' ? 'Stopped' : 'Escriba Medical couldn&#x27;t answer that.')
    expect(html).toContain('role="status"')
  }
  turn.steps = [{ kind: 'summary', title: 'Old saved meeting' }]
  expect(render()).toContain('Read the summary of Old saved meeting.')
  expect(render()).not.toContain('agent-duration')
})
it('uses native keyboard disclosures and existing reduced motion, without idle clocks, forced scroll or new animation', () => {
  const src = readFileSync(new URL('../src/renderer/src/components/AgentActivity.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/renderer/src/workspace.css', import.meta.url), 'utf8').match(/[^{}]*\.agent-[^{}]*\{[^{}]*\}/g)!.join('\n')
  expect(src).not.toMatch(/scrollIntoView|open=|onKeyDown/)
  expect(src).toContain('if (!running) return')
  expect(src).toContain('clearInterval(timer)')
  expect(css).toContain(':focus-visible')
  expect(css).not.toMatch(/animation:|transition:/)
  expect(readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')).toContain('@media (prefers-reduced-motion: reduce) { .chat-step { animation:none')
})
const item = { ...meeting, atMs: null, text: 'The paper guide is ready.' }
const head: ToolResult = { items: [item], meetings: [{ id: meeting.meetingId, title: meeting.title, date: new Date(meeting.startedAt).toISOString(), people: [] }], step: { kind: 'found', count: 1 } }
for (const name of names) for (const status of ['done', 'error', 'cancelled'] as const) it(`emits ${name} start and ${status} exactly once without presentation data in model evidence`, async () => {
  const ac = new AbortController(), events: AgentStep[] = []
  let elapsed = 0, turns = 0, late!: (result: ToolResult) => void
  const result: ToolResult = { items: [item], step: stepFor(name, 'done') }
  // Tool implementations only return ordinary step text. Presentation metadata belongs to runAgent.
  delete result.step.call; delete result.step.meetings
  const tools = { headStart: () => head, call: vi.fn(async () => {
    elapsed += 1250
    if (status === 'error') throw new Error('Private diagnostic must not reach the UI')
    if (status === 'cancelled') return new Promise<ToolResult>(resolve => { late = resolve; ac.abort() })
    return result
  }) } satisfies AskTools
  const model: AgentModel = { contextSize: 32768, count: async text => text.map(s => Math.ceil(s.length / 4)), turn: async req => {
    if (++turns === 1) return { text: '', history: req.history, calls: [{ name, args: { words: 'paper guide', meeting_id: meeting.meetingId } }], read: 1, written: 1 }
    const evidence = JSON.stringify(req.history)
    expect(evidence).not.toMatch(/needsApproval|durationMs|runDurationMs|startedAt/)
    return { text: 'The paper guide is ready. [1]', history: req.history, calls: [], read: 1, written: 1 }
  } }
  const work = runAgent({ tools, model, question: 'Paper guide', history: [], now: 1000, clock: () => elapsed, signal: ac.signal, onStep: event => events.push(event) })
  if (status === 'cancelled') await expect(work).rejects.toThrow()
  else await work
  const calls = events.filter(s => s.call)
  expect(calls.map(s => s.call!.status)).toEqual(['running', status])
  expect(calls[0].call!.id).toBe(calls[1].call!.id)
  expect(calls[1].call!.durationMs).toBe(1250)
  expect(calls[1].call!.needsApproval).toBe(false)
  expect(JSON.stringify(events)).not.toContain('Private diagnostic')
  if (late) { const count = events.length; late(result); await Promise.resolve(); expect(events).toHaveLength(count) }
})

it('keeps the collapsed search label concise and makes a truncated meeting name available in full', () => {
  const html = renderToStaticMarkup(createElement(AgentToolCall, { step: stepFor('search_words', 'done'), onSource() {}, live: false }))
  const summary = html.split('</summary>')[0]
  expect(summary).toContain('Found 1 meeting')
  expect(summary.match(/>paper guide</g)).toHaveLength(1)
  expect(html).toContain('title="Lantern planning"')
})

it.each(['thinking', 'between', 'read', 'search', 'writing', 'done', 'failed', 'stopped'] as const)('shows the existing yogurt dots only while working without answer words in %s', state => {
  const turn: ConversationTurn = { id: 1, question: '', answer: state === 'writing' ? 'First words' : '', sources: [], status: state === 'done' || state === 'failed' || state === 'stopped' ? state : 'answering',
    steps: state === 'thinking' ? [] : [stepFor(state === 'read' ? 'get_summary' : 'search_words', state === 'read' || state === 'search' ? 'running' : 'done')] }
  const html = renderToStaticMarkup(createElement(AgentActivity, { turn, onSource() {} }))
  const waiting = ['thinking', 'between', 'read', 'search'].includes(state)
  expect(html.includes('data-testid="thinking-dots"')).toBe(waiting)
  if (waiting) {
    expect(html.match(/data-testid="thinking-dots"/g)).toHaveLength(1)
    expect(html.indexOf('data-testid="thinking-dots"')).toBeLessThan(html.indexOf('class="chat-step"'))
  }
})
it('keeps the dots until buffered answer words actually begin revealing', () => {
  const turn: ConversationTurn = { id: 1, question: '', answer: 'Buffered words', sources: [], status: 'answering' }
  for (const answerVisible of [false, true]) {
    const html = renderToStaticMarkup(createElement(AgentActivity, { turn, answerVisible, onSource() {} }))
    expect(html.includes('data-testid="thinking-dots"')).toBe(!answerVisible)
  }
})

it('keeps the completed header total and screen-reader status while hiding row times', () => {
  const turn: ConversationTurn = { id: 1, question: '', answer: 'A decision.', status: 'done', sources: [], steps: [{ ...stepFor('get_summary', 'done'), runDurationMs: 17700 }] }
  const html = renderToStaticMarkup(createElement(AgentActivity, { turn, onSource() {} }))
  expect(html).toContain('Meeting activity · 17.7 sec')
  expect(html.match(/class="agent-duration"/g)).toHaveLength(1)
  expect(html).not.toContain('1.3 sec')
})
