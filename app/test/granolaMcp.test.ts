import { expect, it, vi } from 'vitest'
import { granolaMcpItems } from '../src/main/granolaMcp'
import { granolaCsv } from '../src/main/granola'
import { setup, json } from './mcpRig'

const ids = ['aabbccdd-0000-0000-0000-000000000000', ...Array.from({length:11}, (_,i) => 'note-' + i)]
const date = '2026-02-04T09:00:00Z'
const text = (text: string, isError = false) => ({ content:[{type:'text', text}], isError })
const tool = (name: string, properties: object, required = Object.keys(properties)) => ({name, inputSchema:{ type:'object', properties, required }})
function fixture(plan: 'paid' | 'basic' | 'limited' | 'admin' | 'transcript-limited') {
  const batches: string[][] = [], ranges: string[] = []
  const words = vi.fn((id: string) => (plan === 'basic' || plan === 'transcript-limited') ? text('Transcripts are only available on paid plans', true)
    : text('<transcript meeting_id="' + id + '">[00:01] Lee: Review the chart</transcript>'))
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    const {id, method, params} = JSON.parse(String(init?.body))
    const reply = (result: unknown) => Response.json({jsonrpc:'2.0', id, result}, {headers:{'Mcp-Session-Id':'test-session'}})
    if (method === 'initialize') return reply({protocolVersion:'2025-06-18'})
    expect(new Headers(init?.headers).get('Mcp-Session-Id')).toBe('test-session')
    if (method === 'notifications/initialized') return new Response(null, {status:202})
    if (plan === 'admin') return new Response(null, {status:403})
    if (method === 'tools/list') return params.cursor ? reply({tools:[tool('get_meeting_transcript',{id:{type:'string'}})]})
      : reply({nextCursor:'page2',tools:[tool('list_meetings',{cursor:{type:'string'},time_range:{type:'string',enum:['all_time','last_30_days']}}, []), tool('get_meetings',{document_ids:{type:'array',maxItems:10}})]})
    const args = params.arguments
    if (params.name === 'list_meetings') {
      ranges.push(args.time_range)
      if (plan === 'basic' && args.time_range !== 'last_30_days') return reply(text('Basic plan supports only the last 30 days', true))
      return reply({structuredContent:{meetings:(args.cursor ? ids.slice(5) : ids.slice(0,6)).map(id => ({id,date,title:id})), next_cursor:args.cursor ? null : 'next'}})
    }
    if (params.name === 'get_meetings') {
      batches.push(args.document_ids)
      if (plan === 'limited' && batches.length === 2) return new Response(null,{status:429})
      const xml = args.document_ids.map((id: string) => '<meeting id="' + id + '" date="' + date + '" title="Plan"><summary>Blue charts</summary></meeting>').join('')
      const rpc = JSON.stringify({jsonrpc:'2.0',id,result:text('<meetings_data>' + xml + '</meetings_data>')})
      return new Response('event: message\ndata: ' + rpc + '\n\n', {headers:{'content-type':'text/event-stream'}})
    }
    if (params.name === 'get_meeting_transcript') return reply(words(args.id))
    throw Error('Unknown tool')
  })
  const options = {token:vi.fn(async () => 'fiction'), hasDocument:(id: string) => id === ids.at(-1), notesOnly:vi.fn()}
  return {words,batches,options,ranges,request,items:() => granolaMcpItems(options,request,async()=>{})}
}

it('uses the advertised schemas, pages through tools and overlapping notes, then reads ten missing IDs per call', async () => {
  const f = fixture('paid'), items = await f.items()
  expect(items).toHaveLength(12)
  expect(items[0].duplicate).toBe(true)
  expect(f.batches).toHaveLength(0)
  const args = []
  for (const item of items.slice(1)) args.push(await item.read())
  expect(f.batches.map(b => b.length)).toEqual([10,1])
  expect(f.words).toHaveBeenCalledTimes(11)
  expect(args[0]).toMatchObject({source_id:'granola:' + ids[0], summary:'Blue charts', transcript:'[00:01] Lee: Review the chart'})
  const {mcp} = setup({changes:true})
  const first = await json(mcp, 'create_meeting', args[0])
  const csv = await granolaCsv('document_id,summary\n' + ids[0].toUpperCase().replaceAll('-','') + ',Blue charts')[0].read()
  expect(await json(mcp, 'create_meeting', csv)).toMatchObject({id:first.id,already_imported:true})
})

it('imports Basic summaries, uses the supported 30-day range, and avoids repeated transcript requests', async () => {
  const f = fixture('basic'), items = await f.items()
  expect(await items[1].read()).toMatchObject({summary:'Blue charts'})
  expect(await items[2].read()).not.toHaveProperty('transcript')
  expect(f.options.notesOnly).toHaveBeenCalledOnce()
  expect(f.ranges).toContain('last_30_days')
  expect(f.words).not.toHaveBeenCalled()
})

it('keeps earlier batches usable and explains quota and Enterprise access limits', async () => {
  const f = fixture('limited'), items = await f.items()
  expect(await items[1].read()).toMatchObject({summary:'Blue charts'})
  await expect(items.at(-1)!.read()).rejects.toThrow(/in an hour or choose CSV/)
  await expect(fixture('admin').items()).rejects.toThrow(/Choose CSV or ask your workspace admin/)
})

it('retries the limited batch in place without refetching the saved batch', async () => {
  const f = fixture('limited'), rateLimited = vi.fn(async (_until: number) => {})
  const items = await granolaMcpItems({ ...f.options, rateLimited }, f.request, async () => {})
  for (const item of items) await item.read()
  expect(rateLimited).toHaveBeenCalledOnce()
  expect(rateLimited.mock.calls[0][0]).toBeGreaterThan(Date.now() + 3_590_000)
  expect(f.batches.map(batch => batch.length)).toEqual([10, 1, 1])
  expect(f.batches[1]).toEqual(f.batches[2])
})

it('renews an expired MCP session after a quota wait and honors Retry-After', async () => {
  const f = fixture('paid')
  let attempts = 0
  const request: typeof fetch = async (url, init) => {
    if (JSON.parse(String(init?.body)).params?.name === 'get_meetings') {
      if (++attempts === 1) return new Response(null, {status:429,headers:{'Retry-After':'120'}})
      if (attempts === 2) return new Response(null, {status:404})
    }
    return f.request(url,init)
  }
  const before = Date.now(), rateLimited = vi.fn(async (_until: number) => {})
  const items = await granolaMcpItems({...f.options,rateLimited},request,async()=>{})
  expect(await items[1].read()).toMatchObject({summary:'Blue charts'})
  expect(rateLimited.mock.calls[0][0]).toBeGreaterThanOrEqual(before + 120_000)
  expect(rateLimited.mock.calls[0][0]).toBeLessThanOrEqual(Date.now() + 120_000)
  expect(attempts).toBe(3)
})

it('keeps notes and stops requesting transcripts after Granola reports the paid-plan restriction', async () => {
  const f = fixture('transcript-limited'), items = await f.items()
  expect(await items[1].read()).toMatchObject({summary:'Blue charts'})
  expect(await items[2].read()).not.toHaveProperty('transcript')
  expect(f.options.notesOnly).toHaveBeenCalledOnce()
  expect(f.words).toHaveBeenCalledOnce()
})

it('aborts an in-flight request when the import is cancelled', async () => {
  const controller = new AbortController()
  let started!: () => void
  const sent = new Promise<void>(resolve => { started = resolve })
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    started()
    await new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }))
    return Response.json({})
  })
  const f = fixture('paid')
  const pending = granolaMcpItems({ ...f.options, signal: controller.signal }, request)
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await sent
  controller.abort()
  await rejected
  expect(request).toHaveBeenCalledOnce()
})

const historyEnd = '2026-12-02T18:00:00.000Z'
const historyStart = '1970-01-01T00:00:00.000Z'
const historyMiddle = new Date((Date.parse(historyStart) + Date.parse(historyEnd)) / 2).toISOString()
const historical = Array.from({ length: 14 }, (_, i) => ({ id: `history-${i}`, title: `History ${i}`, date: `2025-01-${String(i + 1).padStart(2, '0')}T09:00:00Z` }))
type SearchArgs = { from_date?: string; to_date?: string; limit?: number; cursor?: string }
function searchFixture(search: (args: SearchArgs) => object, maximum = 100) {
  const queries: SearchArgs[] = [], reads: string[][] = []
  const options = { token: async () => 'fiction', hasDocument: () => false, notesOnly: vi.fn() }
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    const { id, method, params } = JSON.parse(String(init?.body))
    const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return reply({ protocolVersion: '2025-11-25' })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') return reply({ tools: [
      tool('search_meetings', { from_date: { type: 'string' }, to_date: { type: 'string' }, limit: { type: 'integer', maximum }, cursor: { type: 'string' } }, []),
      tool('get_meetings', { meeting_ids: { type: 'array', maxItems: 10 } }),
      tool('get_meeting_transcript', { meeting_id: { type: 'string' } }),
      tool('search_transcripts', { query: { type: 'string' } }),
    ] })
    if (params.name === 'search_meetings') { queries.push(params.arguments); return reply(search(params.arguments)) }
    if (params.name === 'get_meetings') {
      reads.push(params.arguments.meeting_ids)
      return reply({ structuredContent: { meetings: params.arguments.meeting_ids.map((id: string) => ({ ...historical.find(m => m.id === id), summary: 'A fictional decision' })) } })
    }
    if (params.name === 'get_meeting_transcript') return reply(text('A fictional transcript'))
    throw Error('Unexpected tool')
  })
  return { queries, reads, options, request, items: () => granolaMcpItems(options, request, async () => {}) }
}

it('imports full search-only history across short, empty and incomplete pages without upcoming events', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(historyEnd))
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    const f = searchFixture(args => {
      // The default search reproduces the six recent notes in #219.
      if (!args.from_date) return { structuredContent: { meetings: historical.slice(0, 6) } }
      if (args.to_date === historyMiddle) return { structuredContent: { meetings: [], completion_status: 'complete' } }
      if (args.from_date === historyMiddle) {
        // A split range may reuse a cursor value from its parent range.
        return { structuredContent: args.cursor
          ? { meetings: historical.slice(9), completion_status: 'complete' }
          : { meetings: historical.slice(4, 10), next_cursor: 'page2', completion_status: 'complete' } }
      }
      if (args.cursor === 'page2') return { structuredContent: { meetings: [], next_cursor: 'page3' } }
      if (args.cursor === 'page3') return { structuredContent: { meetings: historical.slice(2, 5), has_more: true, completion_status: 'incomplete' } }
      return { structuredContent: { meetings: [...historical.slice(0, 3), { id: 'evt_calendar', title: 'Future event' }],
        upcoming_meetings: [{ id: 'calendar-without-prefix', title: 'Also future' }], next_cursor: 'page2' } }
    })
    const items = await f.items()
    expect(items).toHaveLength(14)
    const imported = []
    for (const item of items) imported.push(await item.read())
    expect(imported.map(item => item.source_id).sort()).toEqual(historical.map(m => 'granola:' + m.id).sort())
    expect(f.queries).toEqual([
      { from_date: historyStart, to_date: historyEnd, limit: 100 },
      { from_date: historyStart, to_date: historyEnd, limit: 100, cursor: 'page2' },
      { from_date: historyStart, to_date: historyEnd, limit: 100, cursor: 'page3' },
      { from_date: historyStart, to_date: historyMiddle, limit: 100 },
      { from_date: historyMiddle, to_date: historyEnd, limit: 100 },
      { from_date: historyMiddle, to_date: historyEnd, limit: 100, cursor: 'page2' },
    ])
    expect(f.reads.flat().sort()).toEqual(historical.map(m => m.id).sort())
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`GRANOLA Connect listed 14 meetings in 6 page(s), asked for ${historyStart} to ${historyEnd}`))
  } finally { log.mockRestore(); vi.useRealTimers() }
})

it('reads XML search pages, excludes the upcoming section, and honors the advertised page maximum', async () => {
  const f = searchFixture(args => text(args.cursor
    ? '<meetings_data count="1"><meeting id="history-1" title="Older"></meeting></meetings_data>'
    : '<upcoming_meetings><meeting id="not-a-note" title="Future"></meeting></upcoming_meetings><meetings_data count="2" next_cursor="older"><meeting id="evt_calendar" title="Future"></meeting><meeting id="history-0" title="Recent"></meeting></meetings_data>'), 40)
  const items = await f.items()
  expect(items).toHaveLength(2)
  expect(f.queries.map(q => q.limit)).toEqual([40, 40])
  expect(f.queries[0].from_date).toBe(historyStart)
  expect(items.map(i => i.title)).toEqual(['Recent', 'Older'])
})

it.each(['attribute', 'element'])('splits an empty XML incomplete page with %s metadata and deduplicates the boundary', async metadata => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(historyEnd))
  try {
    const f = searchFixture(args => {
      if (args.from_date === historyStart && args.to_date === historyEnd) return text(metadata === 'attribute'
        ? '<meetings_data count="0" completion_status="incomplete" next_cursor="unavailable"></meetings_data>'
        : '<meetings_data count="0"></meetings_data><completion_status>incomplete</completion_status>')
      const boundary = `<meeting id="boundary" date="${historyMiddle}" title="At the split"></meeting>`
      return text(`<meetings_data>${boundary}${args.from_date === historyMiddle ? '<meeting id="later" title="Later"></meeting>' : ''}</meetings_data>`)
    })
    expect(await f.items()).toHaveLength(2)
    expect(f.queries).toHaveLength(3)
    expect(f.queries.every(q => !q.cursor)).toBe(true)
    expect(f.queries[1].to_date).toBe(f.queries[2].from_date)
  } finally { vi.useRealTimers() }
})

it.each(['repeated cursor', 'missing cursor', 'unsplittable range'])('refuses partial success for a %s', async broken => {
  const f = searchFixture(() => ({ structuredContent: {
    meetings: [], ...(broken === 'repeated cursor' ? { next_cursor: 'same' }
      : broken === 'missing cursor' ? { has_more: true } : { completion_status: 'incomplete' }),
  } }))
  await expect(f.items()).rejects.toThrow("Escriba Medical couldn't read Granola's response")
  expect(f.queries.length).toBeLessThan(50)
  if (broken === 'repeated cursor') expect(f.queries).toHaveLength(2)
  if (broken === 'missing cursor') expect(f.queries).toHaveLength(1)
})

it('keeps the legacy custom time range for servers without date parameters', async () => {
  const f = fixture('paid'), queries: Record<string, unknown>[] = []
  const request: typeof fetch = async (url, init) => {
    const { method, params } = JSON.parse(String(init?.body))
    if (params?.name === 'list_meetings') queries.push(params.arguments)
    const response = await f.request(url, init)
    if (method !== 'tools/list' || params.cursor) return response
    const rpc = await response.json()
    const props = rpc.result.tools[0].inputSchema.properties
    props.time_range.enum = ['custom', 'last_30_days']
    props.custom_start = props.custom_end = { type: 'string' }
    return Response.json(rpc, { headers: response.headers })
  }
  expect(await granolaMcpItems(f.options, request, async () => {})).toHaveLength(12)
  expect(queries[0]).toEqual({ time_range: 'custom', custom_start: '1970-01-01T00:00:00Z', custom_end: expect.any(String) })
  expect(queries[1]).toEqual({ ...queries[0], cursor: 'next' })
})

type Words = { meeting_id: string; offset?: number }
function readFixture(details: (ids: string[]) => string, words: (args: Words) => object = () => text('A fictional transcript'), offset = true) {
  const reads: string[][] = [], pages: Words[] = []
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    const { id, method, params } = JSON.parse(String(init?.body))
    const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return reply({ protocolVersion: '2025-11-25' })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') return reply({ tools: [
      tool('search_meetings', { from_date: { type: 'string' }, to_date: { type: 'string' } }, []),
      tool('get_meetings', { meeting_ids: { type: 'array', maxItems: 10 } }),
      tool('get_meeting_transcript', { meeting_id: { type: 'string' }, ...(offset && { offset: { type: 'integer' } }) }, ['meeting_id']),
    ] })
    if (params.name === 'search_meetings') return reply(text('<meetings_data count="2"><meeting id="first" title="First"></meeting><meeting id="second" title="Second"></meeting></meetings_data>'))
    if (params.name === 'get_meetings') { reads.push(params.arguments.meeting_ids); return reply(text(details(params.arguments.meeting_ids))) }
    if (params.name === 'get_meeting_transcript') { pages.push(params.arguments); return reply(words(params.arguments)) }
    throw Error('Unexpected tool')
  })
  const read = async () => {
    const items = await granolaMcpItems({ token: async () => 'fiction', hasDocument: () => false, notesOnly: vi.fn() }, request, async () => {})
    const all = []
    for (const item of items) all.push(await item.read())
    return all
  }
  return { reads, pages, read }
}
const note = (id: string, body = '') => `<meeting id="${id}" date="${date}" title="${id}"><summary>Fictional notes</summary>${body}</meeting>`

it('reads every participant shape Granola sends, so a long list never fails the meeting', async () => {
  const line = 'Ana Ruiz (note creator) from Fable, Inc. (ana@example.test), Bo Chen from Lumen Labs (bo.chen@example.test), Cy Park (cy@example.test), ' +
    'Dee Long from North Star, LLC (dee@example.example.test), eli@example.test, fay.o@example.co.test'
  expect(line.length).toBeGreaterThan(200)
  const f = readFixture(() => '<meetings_data>' + note('first', `<known_participants total="6" omitted="0">${line}</known_participants>`) +
    note('second', '<known_participants>\nGus Hale (note creator) from Fable <gus@example.test>\nIda Moon <ida@example.test>\n</known_participants>') + '</meetings_data>')
  const [first, second] = await f.read()
  expect(first.attendees).toEqual([
    { name: 'Ana Ruiz', email: 'ana@example.test' }, { name: 'Bo Chen', email: 'bo.chen@example.test' }, { name: 'Cy Park', email: 'cy@example.test' },
    { name: 'Dee Long', email: 'dee@example.example.test' }, { name: 'eli@example.test', email: 'eli@example.test' }, { name: 'fay.o@example.co.test', email: 'fay.o@example.co.test' },
  ])
  expect(second.attendees).toEqual([{ name: 'Gus Hale', email: 'gus@example.test' }, { name: 'Ida Moon', email: 'ida@example.test' }])
  const { mcp } = setup({ changes: true })
  expect(await json(mcp, 'create_meeting', first)).toMatchObject({ title: 'first' })
})

it('brings in the notes of a meeting Granola has no transcript for', async () => {
  const f = readFixture(ids => '<meetings_data>' + ids.map(id => note(id)).join('') + '</meetings_data>', ({ meeting_id }) => meeting_id === 'first'
    ? text(JSON.stringify({ meeting_id, transcript: null, transcript_unavailable: { reason: 'no_transcript' } }))
    : text(`<transcript meeting_id="${meeting_id}" transcript_unavailable="transcript_pending"></transcript>`))
  const read = await f.read()
  expect(read).toHaveLength(2)
  for (const meeting of read) {
    expect(meeting).toMatchObject({ summary: 'Fictional notes' })
    expect(meeting).not.toHaveProperty('transcript')
  }
})

it('follows a long transcript page by page and joins a line cut between pages', async () => {
  const pages: Record<number, object> = {
    0: { transcript: 'Ana Ruiz: First point.', truncated: true, next_offset: 23 },
    23: { transcript: 'Bo Chen: Second point', truncated: true, next_offset: 44, ends_mid_utterance: true },
    44: { transcript: ' is long.\nCy Park: Third.', truncated: false, starts_mid_utterance: true },
  }
  const details = (ids: string[]) => '<meetings_data>' + ids.map(id => note(id)).join('') + '</meetings_data>'
  const f = readFixture(details, ({ meeting_id, offset = 0 }) => ({ structuredContent: { meeting_id, ...pages[offset] } }))
  const [first] = await f.read()
  expect(first.transcript).toBe('Ana Ruiz: First point.\nBo Chen: Second point is long.\nCy Park: Third.')
  expect(f.pages.filter(p => p.meeting_id === 'first')).toEqual([{ meeting_id: 'first' }, { meeting_id: 'first', offset: 23 }, { meeting_id: 'first', offset: 44 }])
  // Without an offset to send, the first page is all there is.
  const unpaged = readFixture(details, ({ meeting_id, offset = 0 }) => ({ structuredContent: { meeting_id, ...pages[offset] } }), false)
  expect((await unpaged.read())[0].transcript).toBe('Ana Ruiz: First point.')
  expect(unpaged.pages.every(p => p.offset === undefined)).toBe(true)
  const stuck = readFixture(details, ({ meeting_id }) => ({ structuredContent: { meeting_id, transcript: 'Again', truncated: true, next_offset: 0 } }))
  await expect(stuck.read()).rejects.toThrow("Escriba Medical couldn't read Granola's response")
})

it('asks again, alone, for a meeting Granola left out of a full response', async () => {
  const f = readFixture(ids => ids.length > 1
    ? `<meetings_data>${note('first')}</meetings_data><omitted_meetings><meeting id="second" title="second"></meeting></omitted_meetings>`
    : `<meetings_data>${note(ids[0])}</meetings_data>`)
  const read = await f.read()
  expect(read.map(m => m.summary)).toEqual(['Fictional notes', 'Fictional notes'])
  expect(f.reads).toEqual([['first', 'second'], ['second']])
})

it('fixes the people of a Granola meeting an older import saved as one person, and only those', async () => {
  const { mcp, store } = setup({ changes: true })
  const people = [{ name: 'Ana Ruiz', email: 'ana@example.test' }, { name: 'Bo Chen', email: 'bo@example.test' }]
  const meeting = { title: 'Plan', started_at: date, summary: 'Fictional notes' }
  const garbled = [{ name: 'Ana Ruiz (ana@example.test), Bo Chen (bo@example.test)' }]
  const broken = await json(mcp, 'create_meeting', { ...meeting, source_id: 'granola:broken', attendees: garbled })
  expect(await json(mcp, 'create_meeting', { ...meeting, source_id: 'granola:broken', attendees: people })).toMatchObject({ id: broken.id, already_imported: true })
  expect(store.meeting(broken.id)!.attendees).toEqual(people)
  const other = await json(mcp, 'create_meeting', { ...meeting, source_id: 'elsewhere:1', attendees: garbled })
  await json(mcp, 'create_meeting', { ...meeting, source_id: 'elsewhere:1', attendees: people })
  expect(store.meeting(other.id)!.attendees).toEqual([{ ...garbled[0], email: null }])
  const fixed = await json(mcp, 'create_meeting', { ...meeting, source_id: 'granola:fixed', attendees: [{ name: 'Ana Ruiz', email: 'ana@example.test' }] })
  await json(mcp, 'create_meeting', { ...meeting, source_id: 'granola:fixed', attendees: people })
  expect(store.meeting(fixed.id)!.attendees).toEqual([{ name: 'Ana Ruiz', email: 'ana@example.test' }])
})
