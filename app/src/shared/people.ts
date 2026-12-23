import type { Person } from './types'
export const normalizedEmail = (value: unknown): string | null => typeof value === 'string' && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value.trim()) ? value.trim().toLowerCase() : null
/** Only an address already identified as ours can fill an unlinked note's self row. */
export function matchingOwnEmail(people: Person[], emails: string[]): string | null {
  const domains = new Set(people.map(p => normalizedEmail(p.email)?.split('@')[1]).filter(Boolean))
  return emails.map(normalizedEmail).filter((email): email is string => !!email).sort().find(email => domains.has(email.split('@')[1])) ?? null
}

export const personEmail = (email: string) => email.trim().toLowerCase()
/**
 * A booked room or other resource on an invite, never a guest. Only what the source states, never a guess from a name:
 * its participant type (iCal CUTYPE) is ROOM or RESOURCE, or its address is a Google Workspace resource's. A name-only
 * entry counts when the name is that address.
 */
export function isRoom(person: { name?: string | null; email?: string | null }, type?: unknown): boolean {
  if (typeof type === 'string' && /^(room|resource)$/i.test(type.trim())) return true
  const address = (person.email?.trim() || person.name?.trim() || '').replace(/^mailto:/i, '')
  return /^[^\s@<>]+@resource\.calendar\.google\.com$/i.test(address)
}
export const attendeePrivacy = (focused: boolean, text: string) => focused || text.includes('@')
const membershipPrefix = 'members:'
function membership(keys: string[]) {
  const normalized = keys.map(key => key.startsWith('name:') ? 'name:' + key.slice(5).trim().replace(/\s+/g, ' ').toLowerCase() : key)
  return membershipPrefix + JSON.stringify([...new Set(normalized)].sort())
}
export const attendeeMembership = (people: Person[]) => membership(people.map(p => p.email?.trim() ? `email:${personEmail(p.email)}` : `name:${p.name}`))

/** Older fingerprints kept duplicate identities and the original spelling of names. */
function normalizedMembership(value: string) {
  if (value.startsWith(membershipPrefix)) {
    try {
      const keys: unknown = JSON.parse(value.slice(membershipPrefix.length))
      if (Array.isArray(keys) && keys.every(key => typeof key === 'string')) return membership(keys)
    } catch { /* Keep an unrecognized baseline as recorded. */ }
  }
  return value
}
export const sameAttendeeMembership = (a: string | null, b: string) => a === b || (a != null && normalizedMembership(a) === normalizedMembership(b))
export function emailName(email: string): string {
  const local = email.split('@')[0], name = local.replace(/[._-]+/g, ' ').trim() || local
  return name.charAt(0).toUpperCase() + name.slice(1)
}
// A seen name only echoes the address when it matches the fallback and has no real capitalization of its own.
const echoesEmail = (n: string, fallback: string) => n.toLowerCase() === fallback.toLowerCase() && (n === fallback || n === n.toLowerCase() || n === n.toUpperCase())
export function resolvedPersonName(email: string, display: string | null, seen: string[]): string {
  if (display) return display
  const fallback = emailName(email)
  const names = seen.filter(n => n.trim() && !n.includes('@') && !echoesEmail(n, fallback))
  // Prefer full names, then a longer name; ties keep the first observation.
  names.sort((a, b) => b.trim().split(/\s+/).length - a.trim().split(/\s+/).length || b.length - a.length)
  return names[0] || fallback
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
/**
 * Every email-only attendee a name could be: the address's local part, separators and accents aside, is the first name or
 * its initial followed by the surname, its first part or its last part (Marina Costa de Souza is mcostadesouza,
 * marina.costa, mcosta or msouza), or one of first, last, last.first, first + last initial.
 */
function emailAttendees(name: string, people: Person[]): Person[] {
  const [first, ...rest] = fold(name).split(/\s+/).map(w => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean)
  if (!first) return []
  const last = rest.at(-1), initial = Array.from(first)[0]
  const surnames = rest.flatMap((_, i) => [rest.slice(0, i + 1).join(''), rest.slice(i).join('')])
  const locals = new Set(last ? [first, last, first + Array.from(last)[0], last + first, ...surnames.flatMap(s => [first + s, initial + s])] : [first])
  return people.filter(p => {
    const email = normalizedEmail(p.email)
    return email && (personEmail(p.name) === email || echoesEmail(p.name.trim(), emailName(email))) && locals.has(fold(email.split('@')[0]).replace(/[._-]/g, ''))
  })
}
/** One email-only attendee, never an ambiguous match. Callers exclude the owner and explicit display-name overrides. */
export function matchingEmailAttendee(name: string, people: Person[]): Person | undefined {
  const matches = emailAttendees(name, people)
  return matches.length === 1 ? matches[0] : undefined
}
/**
 * One note's name-only people (a call's participant names, a typed name) folded into the email-only attendee each one is:
 * one row with the name and the address. Only a pair that nobody else on either side could be; two addresses never merge.
 * `skip` keeps an address out (the owner's, a name the person set).
 */
export function mergeNamedPeople(people: Person[], skip: (p: Person) => boolean = () => false): Person[] {
  const invitees = people.filter(p => p.email?.trim() && !skip(p))
  const matches = people.filter(p => !p.email?.trim()).map(p => [p, emailAttendees(p.name, invitees)] as const)
  const claims = (invitee: Person) => matches.filter(([, m]) => m.includes(invitee)).length
  const into = new Map(matches.flatMap(([p, m]) => m.length === 1 && claims(m[0]) === 1 ? [[m[0], p] as const] : []))
  const merged = new Set(into.values())
  return people.filter(p => !merged.has(p)).map(p => into.has(p) ? { ...p, name: into.get(p)!.name } : p)
}

const personalDomains = new Set(['gmail.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'yahoo.com', 'proton.me', 'protonmail.com', 'mail.example'])
export function companyDomain(person: Pick<Person, 'email'>): string {
  const domain = normalizedEmail(person.email)?.split('@')[1]
  return domain && !personalDomains.has(domain) ? domain : ''
}

// shortcut: company labels use domain text, use verified organization metadata when available.
export function groupPeople<Row extends { p: Person }>(rows: Row[]) {
  const groups = new Map<string, { domain: string; label: string; people: Row[] }>()
  for (const row of rows) {
    const domain = companyDomain(row.p)
    // north-line.example is North-Line: a hyphen is part of the name
    const label = domain ? domain.split('.')[0].replace(/_+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : ''
    if (!groups.has(domain)) groups.set(domain, { domain, label, people: [] })
    groups.get(domain)!.people.push(row)
  }
  return [...groups.values()].sort((a, b) => !a.domain ? 1 : !b.domain ? -1 : a.label.localeCompare(b.label))
}

export function initials(name: string): string {
  return name.trim().split(/\s+/).filter(Boolean).filter((_, i, a) => i === 0 || i === a.length - 1).map(s => Array.from(s)[0]).join('').toLocaleUpperCase()
}
