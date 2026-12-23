import { describe, expect, it } from 'vitest'
import { markWords } from '../src/shared/highlight'

describe('markWords', () => {
  it('marks each word of the query, any case, the last as a beginning', () => {
    expect(markWords('Budget review', 'budg')).toEqual([{ text: 'Budg', hit: true }, { text: 'et review', hit: false }])
    expect(markWords('Weekly budget sync', 'sync BUDGET')).toEqual([
      { text: 'Weekly ', hit: false }, { text: 'budget', hit: true }, { text: ' ', hit: false }, { text: 'sync', hit: true },
    ])
  })
  it('leaves text alone when nothing matches, and never treats the query as a pattern', () => {
    expect(markWords('a.b (c)', '(.*)')).toEqual([{ text: 'a.b (c)', hit: false }])
    expect(markWords('Plan', '')).toEqual([{ text: 'Plan', hit: false }])
  })
  it('marks Chinese inside a run', () => {
    expect(markWords('下周预算会', '预算')).toEqual([{ text: '下周', hit: false }, { text: '预算', hit: true }, { text: '会', hit: false }])
  })
  it('marks only word prefixes in titles, including non-Latin word boundaries', () => {
    expect(markWords('Vector discovery review', 'v', true)).toEqual([
      { text: 'V', hit: true }, { text: 'ector discovery review', hit: false },
    ])
    expect(markWords('Discovery review', 'view', true)).toEqual([{ text: 'Discovery review', hit: false }])
    expect(markWords('Revisión · résumé', 'ré', true)).toEqual([
      { text: 'Revisión · ', hit: false }, { text: 'ré', hit: true }, { text: 'sumé', hit: false },
    ])
    expect(markWords('下周预算会', '预算', true)).toEqual(markWords('下周预算会', '预算'))
    expect(markWords('İstanbul review', 'review', true)).toEqual([{ text: 'İstanbul review', hit: false }])
  })
})
