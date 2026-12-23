import { describe, expect, it } from 'vitest'
import { emailName, matchingEmailAttendee, mergeNamedPeople } from '../src/shared/people'

describe('matchingEmailAttendee', () => {
  it.each(['jamie', 'jamie.quill', 'jamie_quill', 'jamie-quill', 'jamiequill', 'jquill', 'jamieq', 'quill.jamie', 'quill'])('matches the %s local part with either email-only name representation', local => {
    const email = `${local}@example.test`
    for (const name of [email, emailName(email)]) {
      const person = { name, email }
      expect(matchingEmailAttendee('Jamie Quill', [person])).toBe(person)
      expect(person).toEqual({ name, email })
    }
  })

  it('matches case-insensitively and uses the first and last words of longer names', () => {
    const person = { name: 'JQUILL@EXAMPLE.TEST', email: ' JQUILL@EXAMPLE.TEST ' }
    expect(matchingEmailAttendee('  Jamie  Robin Quill  ', [person])).toBe(person)
  })

  it.each([
    ['rené.álvarez', 'Rene Alvarez'], ['rene.alvarez', 'René Álvarez'], ['rene.alvarez', 'Rene\u0301 A\u0301lvarez'],
  ])('ignores accents in %s and %s', (local, name) => {
    const person = { name: `${local}@example.test`, email: `${local}@example.test` }
    expect(matchingEmailAttendee(name, [person])).toBe(person)
  })

  it('leaves two matching invitees ambiguous in either order', () => {
    const people = ['jamie', 'jquill'].map(local => ({ name: `${local}@example.test`, email: `${local}@example.test` }))
    expect(matchingEmailAttendee('Jamie Quill', people)).toBeUndefined()
    expect(matchingEmailAttendee('Jamie Quill', [...people].reverse())).toBeUndefined()
  })

  it.each(['Jamie Quinn', 'Jamie Quill', 'JQuill'])('preserves the real name %s', name => {
    expect(matchingEmailAttendee('Jamie Quill', [{ name, email: 'jquill@example.test' }])).toBeUndefined()
  })

  it('preserves real capitalization of a full-name fallback', () => {
    expect(matchingEmailAttendee('Jamie Robin Quill', [{ name: 'Jamie Quill', email: 'jamie.quill@example.test' }])).toBeUndefined()
  })

  it('matches a one-word call name only to that whole local part', () => {
    const person = { name: 'jamie@example.test', email: 'jamie@example.test' }
    expect(matchingEmailAttendee('Jamie', [person])).toBe(person)
    for (const local of ['jquill', 'jamieq', 'jamie.quill']) {
      expect(matchingEmailAttendee('Jamie', [{ name: `${local}@example.test`, email: `${local}@example.test` }])).toBeUndefined()
    }
  })

  it('does not match an absent address, unrelated local part, suffix, or empty call name', () => {
    const people = [{ name: 'Jamie', email: null }, ...['someone', 'jquill2', 'jquill+sales'].map(local => ({ name: `${local}@example.test`, email: `${local}@example.test` }))]
    expect(matchingEmailAttendee('Jamie Quill', people)).toBeUndefined()
    expect(matchingEmailAttendee(' ', [{ name: 'jamie@example.test', email: 'jamie@example.test' }])).toBeUndefined()
    expect(matchingEmailAttendee('Jamie Quill', [])).toBeUndefined()
  })
})

describe('a surname of several words', () => {
  const name = 'Marina Costa de Souza'
  it.each(['mcostadesouza', 'marinacostadesouza', 'marina.costa', 'mcosta', 'msouza', 'marina.de.souza', 'MCostaDeSouza', 'm_costa_de_souza'])('matches %s', local => {
    const person = { name: `${local}@q-r.example`, email: `${local}@q-r.example` }
    expect(matchingEmailAttendee(name, [person])).toBe(person)
    expect(matchingEmailAttendee('Marína Cósta de Sóuza', [person])).toBe(person)
  })
  it.each(['mcostad', 'costadesouza', 'mdesouzacosta', 'marinac', 'mcosta2', 'mcosta+x'])('does not match %s', local => {
    expect(matchingEmailAttendee(name, [{ name: `${local}@q-r.example`, email: `${local}@q-r.example` }])).toBeUndefined()
  })
})

describe('mergeNamedPeople', () => {
  const bare = (local: string, domain = 'q-r.example') => ({ name: `${local}@${domain}`, email: `${local}@${domain}` })
  const named = (name: string) => ({ name, email: null })

  it('folds a name into the bare address it matches, in the address row', () => {
    const people = [bare('mcostadesouza'), { name: 'Pat Reyes', email: 'preyes@q-r.example' }, named('Marina Costa de Souza')]
    expect(mergeNamedPeople(people)).toEqual([{ name: 'Marina Costa de Souza', email: 'mcostadesouza@q-r.example' }, people[1]])
    expect(people[0]).toEqual(bare('mcostadesouza'))
    const fallback = { name: emailName('mcosta@q-r.example'), email: 'mcosta@q-r.example' }
    expect(mergeNamedPeople([named('Marina Costa'), fallback])).toEqual([{ name: 'Marina Costa', email: 'mcosta@q-r.example' }])
  })

  it('never merges two addresses, or into an address with a real name', () => {
    const people = [{ name: 'Marina Costa', email: 'mcosta@q-r.example' }, bare('mcosta', 'other.example')]
    expect(mergeNamedPeople(people)).toEqual(people)
    const real = [{ name: 'Milo Costa', email: 'mcosta@q-r.example' }, named('Marina Costa')]
    expect(mergeNamedPeople(real)).toEqual(real)
  })

  it('leaves both when two names could be the same address', () => {
    const people = [bare('mcosta'), named('Marina Costa'), named('Milo Costa')]
    expect(mergeNamedPeople(people)).toEqual(people)
    // one name is sure of the address, the other could be it or another: neither merges
    const shared = [bare('jamie', 'example.test'), bare('jquill', 'example.test'), named('Jamie North'), named('Jamie Quill')]
    expect(mergeNamedPeople(shared)).toEqual(shared)
  })

  it('leaves a name that matches two addresses, and an address the caller skips', () => {
    const people = [bare('mcosta'), bare('marina.costa'), named('Marina Costa')]
    expect(mergeNamedPeople(people)).toEqual(people)
    const own = [bare('mcosta'), named('Marina Costa')]
    expect(mergeNamedPeople(own, p => p.email === 'mcosta@q-r.example')).toEqual(own)
  })
})
