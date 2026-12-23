import { labelWords, PALETTE_MEETINGS, shortTitleQuery } from '../../shared/searchQuery'
import { language } from '../../shared/i18n'
import type { SearchPersonMatch } from '../../shared/searchPeople'
type Command = { id?: string; label: string; group: string; synonyms?: string[]; query?: string }
type Meeting = { meetingId?: string; title?: string; confident?: boolean }
/** Equal matches: the one with the most meetings first, then the one with the latest meeting. */
export const byMeetings = (a: { count: number; latestAt?: number }, b: { count: number; latestAt?: number }) => b.count - a.count || (b.latestAt ?? 0) - (a.latestAt ?? 0)

const normalize = (text: string) => text.trim().toLocaleLowerCase().replace(/\s+/g, ' ')

/** Exact label > label prefix > word start > group/synonym > substring. */
export function scoreCommand(command: Command, query: string): number {
  const q = normalize(query), label = normalize(command.label)
  // A parsed date matches its original query, even when its formatted label uses different words.
  if (command.query !== undefined) return q && normalize(command.query) === q ? 5 : 0
  if (!q) return 0
  if (label === q) return 5
  const words = (text: string) => labelWords(text, language())
  if (label.startsWith(q) && (q.includes(' ') || words(label).some(word => label.startsWith(word)))) return 4
  if ([...q].length === 1) return 0
  const aliases = [command.group, ...(command.synonyms ?? [])].map(normalize)
  const terms = q.includes(' ') ? words(q) : [q]
  return terms.length ? Math.min(...terms.map((word) => {
    if (word.length >= 2 && words(label).some((part) => part.startsWith(word))) return 3
    if (word.length >= 2 && aliases.some((alias) => words(alias).some((part) => part.startsWith(word)))) return 2
    return word.length >= 3 && [label, ...aliases].some((text) => text.includes(word)) ? 1 : 0
  })) : 0
}

export function isSearchQuestion(query: string): boolean {
  const text = query.trim()
  return /[?？؟]$/.test(text) || /^(who|what|when|where|why|how|did|do|does|is|are|can|could|would|should|was|were|will|have|has)\b/i.test(text)
}

export function searchPalette<C extends Command, M extends Meeting, P extends SearchPersonMatch = SearchPersonMatch>(
  commands: C[], meetings: M[], query: string, askQuery = query, people: P[] = [], filtered = false, defaults: C[] = [],
) {
  const ranked = query.trim() ? commands.filter(c => !filtered || c.query !== undefined)
    .map(command => ({ command, score: scoreCommand(command, query) }))
    .filter(c => c.score >= 2).sort((a, b) => b.score - a.score) : []
  const actions = ranked.filter(c => !c.command.id?.startsWith('folder-'))
  const named = actions.filter(c => c.score >= 3)
  const first = query.trim() ? (named.length ? named : actions).map(c => c.command) : defaults
  const folders = ranked.filter(c => c.command.id?.startsWith('folder-')).slice(0, 3)
  const rows = [
    ...(isSearchQuestion(askQuery) ? [{ kind: 'ask' as const, query: askQuery.trim() }] : []),
    ...first.slice(0, 3).map(command => ({ kind: 'command' as const, command })),
    ...people.slice(0, 3).map(person => ({ kind: 'person' as const, ...person })),
    ...folders.map(({ command }) => ({ kind: 'command' as const, command })),
    ...meetings.filter(meeting => !shortTitleQuery(query) || labelWords(meeting.title ?? '', language()).some(word => word.startsWith(normalize(query))))
      .slice(0, query.trim() ? PALETTE_MEETINGS : 2).map(meeting => ({ kind: 'meeting' as const, meeting })),
  ]
  if (query.trim()) {
    const score = (row: typeof rows[number]) => row.kind === 'ask' ? 6
      : row.kind === 'command' ? scoreCommand(row.command, query)
      : row.kind === 'meeting' ? scoreCommand({ label: row.meeting.title ?? '', group: '' }, query)
      : Math.max(...[row.person.name, row.person.email ?? ''].map(label => scoreCommand({ label, group: '' }, query)))
    // A group's best match leads it; groups follow that same relevance order, with stable ties.
    const groups = new Map<string, typeof rows>()
    for (const row of rows.sort((a, b) => score(b) - score(a))) {
      const key = row.kind === 'command' ? `command:${row.command.group}` : row.kind
      const group = groups.get(key) ?? []
      group.push(row); groups.set(key, group)
    }
    rows.splice(0, rows.length, ...[...groups.values()].flat())
  }
  return { rows, active: 0 }
}
