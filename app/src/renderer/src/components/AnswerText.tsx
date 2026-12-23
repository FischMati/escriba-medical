import { revealAnswerDoc } from '../../../shared/answerReveal'
import { visibleFocus } from '../focusNavigation'
import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Popover } from '@base-ui/react/popover'
import type { LibrarySource } from '../../../shared/types'
import type { PMNode } from '../../../shared/markdown'
import { citationDoc, agentCitationDoc, type CitationMark } from '../../../shared/citations'
import { citationHighlights } from '../../../shared/citationHighlights'
import { t } from '../../../shared/i18n'
import { dayLabel } from '../dates'
import { clock } from '../../../shared/transcript'
import { SourceCitationCard } from './SourceCitation'
import { useCitationIntent } from '../useCitationIntent'
import { InlineText } from './InlineText'

/** The shared streamed/saved Markdown answer. Word and citation keys stay stable as the answer grows. */
export function AnswerText({ md, live, sources, onSource, wordLimit, animate = live }: {
  wordLimit?: number; animate?: boolean
  md: string; live: boolean; sources: LibrarySource[]
  onSource: (s: LibrarySource, match?: string) => void
}) {
  const id = useId(), [open, setOpen] = useState(false), [triggerId, setTriggerId] = useState<string | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const births = useRef(new Map<number, number>())
  const suppressed = useRef<string | null>(null)
  const actions = useRef<Popover.Root.Actions>(null)
  const intent = useCitationIntent({ owner: id, enabled: sources.length > 0, open, pinned, triggerId, show: (next, pin) => { setTriggerId(next); setPinned(pin ? next : null); setOpen(true) }, close: () => { setPinned(null); setOpen(false) } })
  const doc = useMemo(() => {
    const doc = citationHighlights((wordLimit === undefined ? citationDoc : agentCitationDoc)(md, sources, live, false))
    const prepare = (node: PMNode) => {
      // Base UI stores trigger payloads; their identity must survive popover state updates.
      if (node.type === 'citationPassageTrigger') {
        const cited = (node.attrs!.marks as CitationMark[]).map(mark => sources.find(s => s.n === mark.source)!)
        node.attrs!.payload = { source: cited[0], sources: cited, sentence: String(node.attrs!.sentence ?? '') }
        node.attrs!.chipPayloads = cited.map(source => ({ source, sources: [source], sentence: String(node.attrs!.sentence ?? '') }))
      }
      node.content?.forEach(prepare)
    }
    prepare(doc)
    return doc
  }, [md, sources, live, wordLimit === undefined])
  useLayoutEffect(() => {
    // A later streamed citation can replace the highlight that owns the current preview.
    if (triggerId && !document.getElementById(triggerId)) {
      setPinned(null)
      if (open) actions.current?.close()
      else { actions.current?.unmount(); setTriggerId(null) }
    }
  }, [doc, open, triggerId])
  const ctx: Ctx = { enhanced: wordLimit !== undefined, births: births.current, intent, live: animate, at: { n: 0 }, id, sources, pinned, focus: (element) => {
    if (!element.matches(visibleFocus)) return
    if (suppressed.current === element.id) { suppressed.current = null; return }
    intent.focus(element)
  }, blur: () => { suppressed.current = null },
  dismiss: element => {
    if (!open || triggerId !== element.id) return false
    intent.cancel(true); setPinned(null); setOpen(false)
    return true
  } }
  return <Popover.Root<{ source: LibrarySource; sources?: LibrarySource[]; sentence: string }> actionsRef={actions} open={open} triggerId={triggerId} onOpenChange={(next, details) => {
    if (!next) intent.cancel(details.reason === 'escape-key')
    const trigger = triggerId ? document.getElementById(triggerId) : null
    const popup = document.getElementById(trigger?.getAttribute('aria-controls') ?? '')
    const focused = open && (trigger === document.activeElement || !!popup?.contains(document.activeElement))
    if (details.reason === 'trigger-hover' && (pinned || focused && (!next || details.trigger?.id !== triggerId))) { details.cancel(); return }
    if (!next && details.reason === 'focus-out' && (pinned || trigger?.matches(':hover') || popup?.matches(':hover'))) { details.cancel(); return }
    if (details.reason === 'trigger-press') {
      // Base UI lets a patient click close a hover preview; our first click always pins it.
      const pin = pinned !== details.trigger?.id
      if (next !== pin) details.cancel()
      setPinned(pin ? details.trigger?.id ?? triggerId : null)
      next = pin
    } else if (!next) setPinned(null)
    if (details.reason === 'escape-key' && document.activeElement?.closest('.citation-card')) {
      suppressed.current = triggerId
      if (triggerId) document.getElementById(triggerId)?.focus({ preventScroll: true })
    }
    if (next) {
      setTriggerId(details.trigger?.id ?? triggerId)
    }
    setOpen(next)
  }}>{({ payload }) => { ctx.at.n = 0; return <>
    {((wordLimit === undefined ? doc : revealAnswerDoc(doc, wordLimit)).content ?? []).map(n => render(n, ctx))}
    {payload && <SourceCitationCard key={triggerId} source={payload.source} additionalSources={payload.sources?.slice(1)} sentence={payload.sentence} triggerId={triggerId} open={open} animate onOpen={(match, source, atMs) => { setPinned(null); setOpen(false); onSource(atMs == null ? source : { ...source, atMs }, match) }} />}
  </> }}</Popover.Root>
}

type Ctx = { enhanced: boolean; births: Map<number, number>; intent: ReturnType<typeof useCitationIntent>; live: boolean; at: { n: number }; id: string; sources: LibrarySource[]; pinned: string | null; focus: (element: HTMLElement) => void; blur: () => void; dismiss: (element: HTMLElement) => boolean }

function render(node: PMNode, c: Ctx): ReactNode {
  const key = `${node.type}-${c.at.n}`
  if (node.type === 'citationPassageTrigger') {
    const payload = node.attrs!.payload as { source: LibrarySource; sources: LibrarySource[]; sentence: string }
    const chipPayloads = node.attrs!.chipPayloads as typeof payload[]
    const id = `${c.id}-${key}-passage`
    const before = (node.content ?? []).filter(n => n.type !== 'citationPunctuation'), tail: PMNode[] = []
    const punctuation = node.content?.find(n => n.type === 'citationPunctuation')?.content ?? []
    // Do not attach the marker to a partial claim during Improved Ask's word reveal.
    if (before.map(n => n.text ?? '').join('') !== payload.sentence) return <Fragment key={key}>{before.map(n => render(n, c))}</Fragment>
    // A final word can cross Markdown marks; glue all of its spans to the chips.
    while (before.length) {
      const last = before.at(-1)!, word = /\S+$/.exec(last.text ?? '')
      if (!word) break
      before.pop(); tail.unshift({ ...last, text: word[0] })
      if (word.index) { before.push({ ...last, text: last.text!.slice(0, word.index) }); break }
    }
    return <Popover.Trigger key={key} id={id} render={<span />} nativeButton={false} role="group" tabIndex={-1} payload={payload}
      className="citation-passage citation-claim" data-intent-owner={c.id} aria-label={payload.sentence}
      onClick={e => { e.preventBaseUIHandler(); if (!(e.target as Element).closest('.citation-chip')) c.intent.activate(e.currentTarget, e.detail === 0) }}
      onKeyDown={e => e.preventBaseUIHandler()}>
      <span className="citation-words">{before.map(n => render(n, c))}</span><span className="citation-tail"><span className="citation-words">{tail.map(n => render(n, c))}</span><span className="citation-chips" style={{ width: payload.sources.length * 24 - 2 }}>
        {payload.sources.map((source, i) => {
          const chipId = `${id}-${source.n}`
          return <Popover.Trigger key={chipId} id={chipId} type="button" className="citation-passage citation-chip" style={{ insetInlineStart: i * 24 - 1 }} payload={chipPayloads[i]}
            data-intent-owner={c.id} data-testid="source-citation" data-sources={source.meetingId} data-source-number={source.n} aria-pressed={c.pinned === chipId}
            aria-label={t('Open {source}', { source: `${source.n} · ${source.title || t('Untitled')} · ${source.atMs !== null ? clock(source.atMs) + ' · ' : ''}${dayLabel(source.startedAt)}` })}
            onFocus={e => c.focus(e.currentTarget)} onBlur={c.blur}
            onClick={e => { e.preventBaseUIHandler(); c.intent.activate(e.currentTarget, e.detail === 0) }}
            onKeyDown={e => { if (e.key === 'Escape' && c.dismiss(e.currentTarget)) { e.preventBaseUIHandler(); e.preventDefault(); e.stopPropagation() } }}>
            <span className="citation-chip-face" aria-hidden="true">{source.n}</span>
          </Popover.Trigger>
        })}
      </span>{punctuation.map(n => render(n, c))}</span>
    </Popover.Trigger>
  }
  if (node.type === 'codeBlock') {
    const at = c.at.n; c.at.n += (node.text?.length ?? 0) + 1
    return c.live ? <Word key={key} at={at} c={c} block><code>{node.text}</code></Word> : <pre key={key}><code>{node.text}</code></pre>
  }
  if (node.type === 'text') {
    const text = node.text ?? ''
    const out = node.marks?.some(mark => mark.type === 'code') && c.live && c.enhanced ? <Word at={c.at.n} c={c}>{text}</Word> : words(text, c.at.n, c)
    c.at.n += text.length
    return <InlineText key={key} marks={node.marks}>{out}</InlineText>
  }
  const kids = (node.content ?? []).map(n => render(n, c))
  c.at.n += 1
  switch (node.type) {
    case 'heading': return <h3 key={key}>{kids}</h3>
    case 'bulletList': return <ul key={key}>{kids}</ul>
    case 'orderedList': return <ol key={key} start={Number(node.attrs?.start ?? 1)}>{kids}</ol>
    case 'listItem': return <li key={key}>{kids}</li>
    case 'paragraph': return node.content ? <p key={key}>{kids}</p> : null
    default: return <Fragment key={key}>{kids}</Fragment>
  }
}

function words(text: string, from: number, c: Ctx): ReactNode[] {
  if (!c.live) return text ? [text] : []
  const out: ReactNode[] = []
  let at = from
  for (const w of text.split(/(\s+)/)) {
    if (w) out.push(/^\s+$/.test(w) ? w : c.enhanced ? <Word key={at} at={at} c={c}>{w}</Word> : <span key={at} className="fw">{w}</span>)
    at += w.length
  }
  return out
}

/** A later citation can reparent words; resume their original entrance instead of replaying it. */
function Word({ at, c, block = false, children }: { at: number; c: Ctx; block?: boolean; children: ReactNode }) {
  const [delay] = useState(() => {
    const now = performance.now(), born = c.births.get(at) ?? now
    c.births.set(at, born)
    return -Math.max(0, now - born)
  })
  const Tag = block ? 'pre' : 'span'
  return <Tag className="answer-word" style={{ animationDelay: `${delay}ms` }}>{children}</Tag>
}
