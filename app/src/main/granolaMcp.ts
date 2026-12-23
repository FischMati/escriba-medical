import { setTimeout as pause } from 'node:timers/promises'
import { t } from '../shared/i18n'
import { Refusal, type Args } from './mcp/args'
import { accessDenied, GranolaDenied, granolaResource, signInAgain } from './granolaOAuth'
import { granolaDocumentId, type GranolaItem } from './granola'
import { TEXT_MAX } from './mcp/importMeeting'

const unreadable = () => new Refusal(t("Yogurt couldn't read Granola's response."))
export class GranolaLimit extends Refusal {
  constructor(readonly retryAt = Date.now() + 3_600_000) { super(t("Granola paused the import. Try again in an hour or choose CSV.")) }
}
class ExpiredSession extends Error {}
class PlanLimit extends Refusal {}
class NoTranscript extends Refusal {}
function failure(message: string): never {
  if (/rate.?limit|too many requests|quota|calls per hour|requests per hour/i.test(message)) throw new GranolaLimit()
  if (/paid|upgrade|basic plan|business plan/i.test(message)) throw new PlanLimit(t("On Granola Basic, Connect brings in the last 30 days without transcripts. Choose CSV for your full history."))
  if (/permission|access|forbidden|disabled|admin/i.test(message)) throw accessDenied()
  if (/no transcript (?:is )?(?:available|found)|does not have a transcript|transcript (?:is )?not (?:available|found)/i.test(message)) throw new NoTranscript()
  throw unreadable()
}

type Obj = Record<string, unknown>
const object = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {}
const string = (v: unknown) => typeof v === 'string' ? v : undefined

/** Stop at our JSON-RPC response, even when the server leaves the event stream open. */
async function rpcResult(response: Response, id: number) {
  const check = (v: unknown) => {
    const msg = object(v)
    if (msg.id !== id) return
    if (msg.error) failure(string(object(msg.error).message) || '')
    if (msg.jsonrpc !== '2.0' || !msg.result) throw unreadable()
    return object(msg.result)
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const result = check(await response.json())
    if (!result) throw unreadable()
    return result
  }
  const reader = response.body?.getReader()
  if (!reader) throw unreadable()
  const decoder = new TextDecoder()
  let pending = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      pending += decoder.decode(value, { stream: !done })
      if (pending.length > 16_000_000) throw unreadable()
      const events = pending.split(/\r?\n\r?\n/)
      pending = done ? '' : events.pop()!
      for (const event of events) {
        const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (!data) continue
        const result = check(JSON.parse(data))
        if (result) return result
      }
      if (done) throw unreadable()
    }
  } finally { await reader.cancel().catch(() => {}) }
}

type Tool = { name: string; inputSchema: { properties?: Record<string, { type?: string; enum?: string[]; maxItems?: number; maximum?: number }>; required?: string[] } }

const field = (s: string, tag: string) => s.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i'))?.[1]?.trim()
const unescapeXml = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, name: string) => ({ lt:'<', gt:'>', quot:'"', apos:"'", amp:'&' })[name]!)
/** A value Granola sends as a JSON field, an XML attribute or an XML element */
const meta = (value: unknown, name: string) => String(typeof value === 'string'
  ? value.match(new RegExp('\\b' + name + '=["\']([^"\']*)'))?.[1] ?? field(value, name) : object(value)[name])
function unpack(result: Obj): unknown {
  const content = Array.isArray(result.content) ? result.content : []
  const text = content.map(c => string(object(c).text) || '').join('\n').trim()
  if (result.isError) failure(text)
  if (result.structuredContent != null) return result.structuredContent
  if (/^[\[{]/.test(text)) { try { return JSON.parse(text) } catch { /* plain transcripts can begin with a timestamp */ } }
  return text
}

/** People as "Name <email>" lines, or on one line as "Name (note creator) from Company (email), Name (email), email" */
function participants(text: string) {
  // A company can hold a comma, so an entry ends only at a comma after a bracket or a bare email.
  return text.split('\n').flatMap(line => line.split(/(?<=[)>]|@[^\s,()<>]+)\s*,/)).flatMap(entry => {
    const email = entry.match(/[(<]\s*([^\s()<>]+@[^\s()<>]+?)\s*[)>]\s*$/)?.[1] ?? entry.match(/^\s*([^\s,()<>]+@[^\s,()<>]+)\s*$/)?.[1]
    const name = entry.replace(/[(<][^()<>]*@[^()<>]*[)>]\s*$/, '').replace(/\s*\(note creator\)/, '').replace(/\s+from\s.*$/, '').trim()
    return name || email ? [{ name: name || email, email }] : []
  })
}

function meetings(value: unknown): Obj[] {
  if (typeof value !== 'string') {
    const o = object(value)
    const list = Array.isArray(value) ? value : o.meetings ?? o.results ?? o.notes ?? o.items ?? (Array.isArray(o.upcoming_meetings) ? [] : undefined)
    if (!Array.isArray(list)) throw unreadable()
    return list.map(object)
  }
  // Upcoming events are not notes yet. Omitted meetings were too big for this response and are asked for again.
  const recorded = value.replace(/<(upcoming|omitted)_meetings\b[^>]*>[\s\S]*?<\/\1_meetings>/gi, '')
  if (recorded !== value && !recorded.trim()) return []
  const rows: Obj[] = []
  for (const match of recorded.matchAll(/<meeting\b([^>]*?)>([\s\S]*?)<\/meeting>/gi)) {
    const attrs = Object.fromEntries([...match[1].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(m => [m[1], unescapeXml(m[2] ?? m[3])]))
    const body = match[2]
    rows.push({ ...attrs, summary: field(body, 'summary') ?? field(body, 'enhanced_notes'), private_notes: field(body, 'private_notes'),
      attendees: participants(unescapeXml(field(body, 'known_participants') ?? '')) })
  }
  if (!rows.length && !/<meetings_data\b[^>]*\bcount=["']0["']|^no meetings\b/i.test(recorded)) throw unreadable()
  return rows
}
const idOf = (row: Obj) => {
  const id = string(row.document_id ?? row.meeting_id ?? row.id)
  if (!id || !/^[a-zA-Z0-9_-]{1,150}$/.test(id)) throw unreadable()
  return granolaDocumentId(id)
}
function transcript(value: unknown, id: string): Args {
  // A meeting without a transcript says why instead.
  if (typeof value === 'string' ? /<transcript_unavailable\b|\btranscript_unavailable=/.test(value)
    : object(value).transcript == null && object(value).transcript_unavailable) throw new NoTranscript()
  if (typeof value === 'string') {
    if (!value.startsWith('<transcript')) return { transcript: value }
    const returnedId = value.match(/\bmeeting_id=["']([^"']+)["']/)?.[1]
    if (returnedId && granolaDocumentId(returnedId) !== id) throw unreadable()
    const text = field(value, 'transcript')
    if (text === undefined) throw unreadable()
    return { transcript: unescapeXml(text) }
  }
  const o = object(value)
  if (o.meeting_id && granolaDocumentId(String(o.meeting_id)) !== id) throw unreadable()
  const lines = Array.isArray(value) ? value : o.transcript ?? o.chunks ?? o.text
  if (typeof lines === 'string') return { transcript: lines }
  if (!Array.isArray(lines)) throw unreadable()
  return { transcript_lines: lines.map(line => { const l = object(line); return { text: l.text, speaker: string(l.speaker) ?? string(object(l.speaker).name), start_ms: l.start_ms, end_ms: l.end_ms } }) }
}

export async function granolaMcpItems(o: { signal?: AbortSignal; token(refresh: boolean): Promise<string>; hasDocument(id: string): boolean; notesOnly(basic: boolean): void; rateLimited?(until: number): Promise<void> }, request = fetch, wait: (ms: number) => Promise<unknown> = ms => pause(ms, undefined, { signal: o.signal })): Promise<GranolaItem[]> {
  let seq = 0, session = '', version = '', last = 0
  const sendOnce = async (method: string, params?: Obj, notification = false): Promise<Obj> => {
    const id = ++seq
    const payload = JSON.stringify({ jsonrpc:'2.0', ...(notification ? {} : { id }), method, params })
    const post = async (refresh: boolean) => {
      o.signal?.throwIfAborted()
      const token = await o.token(refresh)
      o.signal?.throwIfAborted()
      return request(granolaResource, { method:'POST', redirect:'error', signal: o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(45_000)]) : AbortSignal.timeout(45_000), body:payload,
        headers: { Authorization:'Bearer ' + token, Accept:'application/json, text/event-stream', 'Content-Type':'application/json',
          ...(session && { 'Mcp-Session-Id':session }), ...(version && { 'MCP-Protocol-Version':version }) } })
    }
    let r = await post(false)
    if (r.status === 401) r = await post(true)
    if (r.status === 401) throw signInAgain()
    if (r.status === 404 && session && method !== 'initialize') throw new ExpiredSession()
    if (r.status === 403) throw accessDenied()
    if (r.status === 429) {
      const retry = r.headers.get('Retry-After')
      const until = retry && (/^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry))
      throw new GranolaLimit(typeof until === 'number' && Number.isFinite(until) ? Math.max(Date.now() + 1000, until) : undefined)
    }
    if (!r.ok) throw unreadable()
    if (method === 'initialize') session = r.headers.get('Mcp-Session-Id') || ''
    const result = notification ? {} : await rpcResult(r, id)
    if (result.isError) unpack(result)
    return result
  }
  const send = async (...args: Parameters<typeof sendOnce>): Promise<Obj> => {
    let reopened = false
    for (;;) {
      try { return await sendOnce(...args) }
      catch (e) {
        if (e instanceof ExpiredSession && !reopened && args[0] !== 'notifications/initialized') {
          reopened = true
          await initialize()
          continue
        }
        if (!(e instanceof GranolaLimit) || !o.rateLimited) throw e
        await o.rateLimited(e.retryAt)
      }
    }
  }
  const initialize = async () => {
    session = version = ''
    const init = await send('initialize', { protocolVersion:'2025-11-25', capabilities:{}, clientInfo:{ name:'Yogurt', version:'1' } })
    version = String(init.protocolVersion)
    if (!['2025-11-25','2025-06-18','2025-03-26'].includes(version)) throw unreadable()
    await send('notifications/initialized', undefined, true)
  }
  await initialize()
  const tools = new Map<string, Tool>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const result = await send('tools/list', cursor ? { cursor } : {})
    if (!Array.isArray(result.tools)) throw unreadable()
    for (const tool of result.tools) if (typeof tool?.name === 'string' && tool.inputSchema?.type === 'object') tools.set(tool.name, tool)
    cursor = string(result.nextCursor)
    if (cursor && cursors.has(cursor)) throw unreadable()
    if (cursor) cursors.add(cursor)
  } while (cursor)
  const list = tools.get('list_meetings') ?? tools.get('search_meetings'), get = tools.get('get_meetings')
  let words = tools.get('get_meeting_transcript')
  if (!list || !get) throw accessDenied()
  const property = (tool: Tool, names: string[], type: string) => {
    const key = names.find(n => tool.inputSchema.properties?.[n]?.type === type)
    if (!key) throw unreadable()
    return key
  }
  const idsKey = property(get, ['meeting_ids','ids','document_ids'], 'array')
  const wordKey = words && property(words, ['meeting_id','document_id','id'], 'string')
  const call = async (tool: Tool, args: Obj) => {
    if (tool.inputSchema.required?.some(k => !(k in args))) throw unreadable()
    await wait(Math.max(0, last + 510 - Date.now()))
    last = Date.now()
    return unpack(await send('tools/call', { name:tool.name, arguments:args }))
  }
  /** The whole transcript: Granola sends a long one in pages and says where the next one starts. */
  const readTranscript = async (tool: Tool, key: string, id: string): Promise<Args> => {
    let raw = await call(tool, { [key]:id })
    const first = transcript(raw, id)
    if (typeof first.transcript !== 'string' || !tool.inputSchema.properties?.offset) return first
    let text = first.transcript, offset = 0
    while (meta(raw, 'truncated') === 'true' && text.length <= TEXT_MAX) {
      const next = Number(meta(raw, 'next_offset')), cut = meta(raw, 'ends_mid_utterance') === 'true'
      if (!Number.isSafeInteger(next) || next <= offset) throw unreadable()
      raw = await call(tool, { [key]:id, offset:offset = next })
      const page = transcript(raw, id).transcript
      if (typeof page !== 'string') throw unreadable()
      // A page cut inside a line goes on where it stopped. Otherwise the next page starts a new line.
      text += cut || meta(raw, 'starts_mid_utterance') === 'true' || text.endsWith('\n') || page.startsWith('\n') ? page : '\n' + page
    }
    return { transcript: text }
  }
  if (!words) o.notesOnly(false)
  const args: Obj = {}
  const props = list.inputSchema.properties ?? {}
  if (props.from_date && props.to_date) {
    Object.assign(args, { from_date: '1970-01-01T00:00:00.000Z', to_date: new Date().toISOString() })
  } else if (props.time_range?.enum?.includes('all_time')) args.time_range = 'all_time'
  else if (props.time_range?.enum?.includes('custom') && props.custom_start && props.custom_end) {
    Object.assign(args, { time_range:'custom', custom_start:'1970-01-01T00:00:00Z', custom_end:new Date().toISOString() })
  }
  if (props.limit) {
    const limit = Math.floor(props.limit.maximum ?? 100)
    if (!Number.isSafeInteger(limit) || limit < 1) throw unreadable()
    args.limit = limit
  }
  const listed = new Map<string, Obj>()
  let pages = 0, splits = 0
  const readRange = async (args: Obj): Promise<void> => {
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      pages++
      let result: unknown
      try { result = await call(list, args) }
      catch (e) {
        if (!(e instanceof PlanLimit) || args.time_range === 'last_30_days' || !props.time_range?.enum?.includes('last_30_days')) throw e
        delete args.custom_start
        delete args.custom_end
        delete args.from_date
        delete args.to_date
        delete args.cursor
        cursors.clear()
        args.time_range = 'last_30_days'
        words = undefined
        o.notesOnly(true)
        result = await call(list, args)
      }
      for (const row of meetings(result)) {
        const id = idOf(row)
        if (!id.startsWith('evt_')) listed.set(id, row)
      }
      const incomplete = typeof result === 'string'
        ? /\bcompletion_status=["']incomplete["']/.test(result) || field(result, 'completion_status') === 'incomplete'
        : object(result).completion_status === 'incomplete'
      if (incomplete) {
        const from = Date.parse(String(args.from_date)), to = Date.parse(String(args.to_date))
        const middle = Math.floor((from + to) / 2)
        if (!Number.isFinite(middle) || middle <= from || middle >= to) throw unreadable()
        splits++
        const { cursor: _cursor, ...range } = args
        const boundary = new Date(middle).toISOString()
        // Overlap at the boundary to avoid gaps; the ID map deduplicates both ranges and pages.
        await readRange({ ...range, to_date: boundary })
        await readRange({ ...range, from_date: boundary })
        return
      }
      cursor = typeof result === 'string' ? field(result, 'next_cursor') ?? result.match(/\bnext_cursor=["']([^"']+)["']/)?.[1] : string(object(result).next_cursor ?? object(result).nextCursor)
      if (!cursor && (object(result).has_more === true || object(result).hasMore === true)) throw unreadable()
      if (cursor) {
        if (!props.cursor || cursors.has(cursor)) throw unreadable()
        args.cursor = cursor; cursors.add(cursor)
      }
    } while (cursor)
  }
  await readRange(args)
  const range = args.from_date ? `${args.from_date} to ${args.to_date}`
    : args.time_range === 'custom' ? `${args.custom_start} to ${args.custom_end}` : args.time_range ?? "Granola's default range"
  console.info(`GRANOLA Connect listed ${listed.size} meetings in ${pages} page(s), asked for ${range}${splits ? `, split ${splits} incomplete range(s)` : ''}${words ? '' : ', notes only'}`)
  const items: GranolaItem[] = []
  const missing: [string, Obj][] = []
  for (const [id, row] of listed) {
    if (o.hasDocument(id)) items.push({ title:string(row.title) || id, duplicate:true, read:() => ({ source_id:'granola:' + id }) })
    else missing.push([id, row])
  }
  const size = Math.max(1, Math.min(10, get.inputSchema.properties?.[idsKey]?.maxItems ?? 10))
  for (let i = 0; i < missing.length; i += size) {
    const batch = missing.slice(i, i + size)
    let details: Promise<Map<string, Obj>> | undefined
    for (const [id, summary] of batch) items.push({ title:string(summary.title) || id, read: async () => {
      details ??= call(get, { [idsKey]:batch.map(([key]) => key) }).then(value => new Map(meetings(value).map(row => [idOf(row), row])))
      // Granola leaves out what doesn't fit in one response, but always sends a meeting asked for alone.
      const row = (await details).get(id) ?? meetings(await call(get, { [idsKey]:[id] })).find(r => idOf(r) === id)
      if (!row) throw unreadable()
      let text: Args = {}
      if (words && wordKey) {
        try { text = await readTranscript(words, wordKey, id) }
        catch (e) {
          if (e instanceof PlanLimit || e instanceof GranolaDenied) { words = undefined; o.notesOnly(e instanceof PlanLimit) }
          else if (!(e instanceof NoTranscript)) throw e
        }
      }
      const attendees = row.attendees ?? summary.attendees
      return { source_id:'granola:' + id, title:row.title || summary.title || t('Untitled meeting'), started_at:row.date ?? row.started_at ?? row.created_at ?? summary.date ?? summary.started_at ?? summary.created_at,
        summary:row.summary_markdown ?? row.summary ?? row.enhanced_notes, my_notes:row.private_notes_markdown ?? row.private_notes ?? row.notes,
        attendees:Array.isArray(attendees) ? attendees.map(a => typeof a === 'string' ? { name:a } : { name:a.name || a.email, email:a.email }) : undefined, ...text }
    } })
  }
  return items
}
