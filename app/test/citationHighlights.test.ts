import { afterEach, expect, it, vi } from 'vitest'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AnswerText } from '../src/renderer/src/components/AnswerText'
import { agentCitationDoc, citationDoc } from '../src/shared/citations'
import { citationHighlights } from '../src/shared/citationHighlights'
import type { PMNode } from '../src/shared/markdown'
const sources=[{n:1,meetingId:'release'},{n:2,meetingId:'planning'},{n:3,meetingId:'budget'}]
const nodes=(n:PMNode):PMNode[]=>[n,...(n.content??[]).flatMap(nodes)]
const plain=(n:PMNode):string=>n.text??(n.content??[]).map(plain).join('')
function passages(text:string){return nodes(citationHighlights(citationDoc(text,sources,false,false))).filter(n=>n.type==='citationPassageTrigger')}
it('keeps exact sentence ranges, multiple sources, formatting and unsupported text intact', () => {
assert.deepEqual(passages('An uncited opening. The pilot launches Thursday. [1] Research writes the survey. [2] Nothing was said about costs.').map(plain),['The pilot launches Thursday.','Research writes the survey.'])
const multi=passages('The survey and budget are settled. [2, 3]');assert.equal(multi.length,1);assert.deepEqual(multi[0].attrs!.marks,[{source:2,number:1},{source:3,number:2}])
assert.deepEqual(passages('**The pilot** launches Thursday. [1]').map(plain),['The pilot launches Thursday.']);assert.equal(nodes(passages('**The pilot** launches Thursday. [1]')[0]).find(n=>n.type==='text')?.marks?.[0].type,'bold')
assert.equal(passages('First statement is supported. [1] Second statement is supported. [1]').length,2)
assert.equal(nodes(citationDoc('First statement is supported. [1] Second statement is supported. [1]',sources)).filter(n=>n.type==='citation'&&(n.attrs!.marks as unknown[]).length).length,1)
assert.equal(passages('Unknown reference stays plain. [99]').length,0)
assert.equal(passages('- A cited bullet wraps over several lines. [1]\n- An unsupported bullet.').length,1)
assert.equal(passages('Use the **Thursday** release, after review [1].').length,1)
const forged:PMNode={type:'paragraph',content:[{type:'text',text:'Actual sentence.'},{type:'citation',attrs:{sentence:'Different sentence.',marks:[{source:1,number:1}]}}]};assert.equal(nodes(citationHighlights(forged)).filter(n=>n.type==='citationPassageTrigger').length,0)

})

afterEach(() => vi.unstubAllGlobals())
const markerSources = [1, 2].map(n => ({ n, meetingId: `fiction-${n}`, title: `Reading room ${n}`, startedAt: 1, atMs: null, excerpt: 'The guide arrives Monday.' }))
function answerMarkup(md: string, wordLimit?: number) {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
  return renderToStaticMarkup(createElement(AnswerText, { md, wordLimit, live: false, sources: markerSources, onSource() {} }))
}
it.each([undefined, Infinity])('renders a native numbered chip per source with formatted final-word glue (wordLimit: %s)', wordLimit => {
  const html = answerMarkup('The revised guide arrives **Mon**day. [1][2]', wordLimit)
  expect(html.match(/data-testid="source-citation"/g)).toHaveLength(2)
  expect(html).toContain('role="group"')
  expect(html).toContain('tabindex="-1"')
  expect(html).toContain('class="citation-tail"><span class="citation-words"><strong>Mon</strong>day.</span><span class="citation-chips"')
  expect(html.match(/<button /g)).toHaveLength(2)
  expect(html).toContain('data-source-number="1"')
  expect(html).toContain('data-source-number="2"')
  expect(html).toContain('aria-label="Open 1 · Reading room 1')
  expect(html).toContain('aria-label="Open 2 · Reading room 2')
})
it('does not attach chips to an unfinished claim during word reveal', () => {
  const md = 'The revised guide arrives Monday. [1]'
  expect(answerMarkup(md, 4)).not.toContain('source-citation')
  expect(answerMarkup(md, 5)).toContain('source-citation')
  expect(answerMarkup('Uncited text.')).not.toContain('citation-chip')
})

const paragraphAnswer = 'The team chose a small trial. [1][2] Nia will send the prototype on Thursday [1], ahead of the next review. The team meets Friday. [1]\n\nThe guide will use a blue cover. [2] Larger labels were easier to read. [2]'
it.each([['Classic', citationDoc], ['Improved', agentCitationDoc]] as const)('keeps each paragraph claim and a citation before a comma (%s)', (_name, parse) => {
  for (const live of [false, true]) {
    const raw = parse(paragraphAnswer, markerSources, live, false), doc = citationHighlights(raw)
    expect(doc.content?.filter(n => n.content?.length).map(n => n.type)).toEqual(['paragraph', 'paragraph'])
    const claims = nodes(doc).filter(n => n.type === 'citationPassageTrigger')
    expect(claims.map(n => n.attrs!.sentence)).toEqual(['The team chose a small trial.', 'Nia will send the prototype on Thursday', 'The team meets Friday.', 'The guide will use a blue cover.', 'Larger labels were easier to read.'])
    expect(claims[0].attrs!.marks).toHaveLength(2)
    expect(claims[1].content!.at(-1)).toEqual({ type: 'citationPunctuation', content: [{ type: 'text', text: ',' }] })
    expect(doc.content![0].content).toContainEqual({ type: 'text', text: ' ahead of the next review. ' })
    expect(plain(doc)).toBe(paragraphAnswer.replace(/\s*\[[\d,]+\]/g, '').replace(/\n\n/g, ''))
    expect(nodes(raw).find(n => n.type === 'citation' && n.attrs!.passage === 'Nia will send the prototype on Thursday')?.attrs!.sentence).toBe('Nia will send the prototype on Thursday, ahead of the next review.')
  }
})
it.each([undefined, Infinity])('keeps the mid-sentence chip with its last word and the following comma outside the wash (%s)', wordLimit => {
  const html = answerMarkup(paragraphAnswer, wordLimit)
  expect(html.match(/<p>/g)).toHaveLength(2)
  expect(html.match(/class="citation-tail"/g)).toHaveLength(5)
  expect(html.match(/data-testid="source-citation"/g)).toHaveLength(6)
  expect(html).toMatch(/class="citation-words">Thursday<\/span><span class="citation-chips"[^>]*>.*?<\/button><\/span>,<\/span><\/span> ahead of the next review\./s)
})
it('keeps separately cited clauses disjoint and leaves the uncited continuation outside the wash', () => {
  const doc = citationHighlights(citationDoc('One source [1], **another** [2] and a third.', markerSources, false, false))
  const claims = nodes(doc).filter(n => n.type === 'citationPassageTrigger')
  expect(claims.map(plain)).toEqual(['One source,', ' another'])
  expect(claims.map(n => n.attrs!.sentence)).toEqual(['One source', ' another'])
  expect(plain(doc)).toBe('One source, another and a third.')
  expect(doc.content![0].content!.at(-1)).toEqual({ type: 'text', text: ' and a third.' })
  for (const wordLimit of [undefined, Infinity]) {
    const html = answerMarkup('One source [1], **another** [2] and a third.', wordLimit)
    expect(html.match(/data-testid="source-citation"/g)).toHaveLength(2)
    expect(html).toContain('</button></span>,</span></span>')
    expect(html).toContain('<strong>another</strong></span><span class="citation-chips"')
  }
})
it('reveals a mid-sentence chip only when its whole supporting clause is visible', () => {
  const md = 'Nia will send the prototype on Thursday [1], ahead of the next review.'
  expect(answerMarkup(md, 6)).not.toContain('source-citation')
  expect(answerMarkup(md, 7)).toContain('source-citation')
  expect(answerMarkup(md, 7)).not.toContain(', ahead')
})

it.each(['.', ',', ';', ')', '"', '”'])('glues following %s to the citation without including it in the claim wash', punctuation => {
  const doc = citationHighlights({ type: 'paragraph', content: [
    { type: 'text', text: 'The guide arrives Monday' },
    { type: 'citation', attrs: { sentence: 'The guide arrives Monday', marks: [{ source: 1, number: 1 }] } },
    { type: 'text', text: `${punctuation} Next comes the review.` },
  ] })
  const claim = doc.content![0]
  expect(claim.attrs!.sentence).toBe('The guide arrives Monday')
  expect(claim.content!.at(-1)).toEqual({ type: 'citationPunctuation', content: [{ type: 'text', text: punctuation }] })
  expect(doc.content![1]).toEqual({ type: 'text', text: ' Next comes the review.' })
  expect(plain(doc)).toBe(`The guide arrives Monday${punctuation} Next comes the review.`)
})
it.each([undefined, Infinity])('keeps inline punctuation directly after the chip inside the nonbreaking tail (%s)', wordLimit => {
  for (const punctuation of [',', ';', ')', '"', '”']) {
    const html = answerMarkup(`The guide arrives Monday [1]${punctuation} ahead of the review.`, wordLimit)
    const encoded = punctuation === '"' ? '&quot;' : punctuation
    expect(html).toContain(`</button></span>${encoded}</span></span> ahead of the review.`)
    expect(html).toContain('class="citation-words">Monday</span><span class="citation-chips"')
  }
  // Sentence punctuation already normalized before a marker stays with its word.
  expect(answerMarkup('The guide arrives Monday [1]. Next comes the review.', wordLimit)).toMatch(/class="citation-words">Monday\.<\/span><span class="citation-chips".*?<\/button><\/span><\/span><\/span> Next comes the review\./s)
})
it('keeps formatted punctuation runs and adjacent word reveal intact', () => {
  const md = 'The guide arrives Monday [1][2]*,”* ahead of the review.'
  for (const wordLimit of [undefined, Infinity]) {
    const html = answerMarkup(md, wordLimit)
    expect(html).toContain('</button></span><em>,”</em></span></span> ahead of the review.')
    expect(html.match(/data-testid="source-citation"/g)).toHaveLength(2)
  }
  const inline = 'The guide arrives Monday [1], ahead of the review.'
  expect(answerMarkup(inline, 3)).not.toContain('source-citation')
  expect(answerMarkup(inline, 4)).toContain('source-citation')
  expect(answerMarkup(inline, 4)).not.toContain('</span>,')
  expect(answerMarkup(inline, 5)).toContain('</button></span>,</span></span>')
  expect(answerMarkup(inline, 5)).not.toContain(' ahead')
  expect(answerMarkup(inline, 6)).toContain('</span> ahead ')
})
