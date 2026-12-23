import { useCallback, useEffect, useRef } from 'react'
import { motion, useReducedMotion } from '../motion'
import { Logo } from './Logo'
import { language } from '../../../shared/i18n'
import lightPoster from '../assets/sharing/light.webp'
import darkPoster from '../assets/sharing/dark.webp'
import lightSky from '../assets/sharing/light.webm'
import darkSky from '../assets/sharing/dark.webm'

const COLS = 34, END = 38, DELAY = [0, 72, 120, 150]
const glyphs = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const smooth = (n: number) => { const p = Math.max(0, Math.min(1, n)); return p * p * (3 - 2 * p) }
const Line = ({ className, text, lines = 1 }: { className: string; text: string; lines?: number }) =>
  <span className={'share-line ' + className}><span>{text}</span><i className="share-cipher">{Array.from({ length: lines }, (_, i) => <i key={i} />)}</i></span>

/** The paper's encryption treatment is isolated so its appearance can change without touching sharing. */
export function SharePreview({ title, startedAt, summary, transcript, working }: { title: string; startedAt: number; summary: string; transcript: boolean; working: boolean }) {
  const reduced = useReducedMotion(), note = useRef<HTMLDivElement>(null)
  const body = summary.split('\n').filter(line => line && !line.startsWith('# '))
  const heading = body[0]?.startsWith('#') ? body[0].replace(/^#+\s*/, '') : ''
  // the words of the first line, without a list marker (- * + 1. or a checkbox)
  const opening = (body.find(line => !line.startsWith('#')) ?? '').replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
  const date = new Date(startedAt).toLocaleDateString(language(), { month: 'short', day: 'numeric', year: 'numeric' })
  const rows = [[title.slice(0, COLS)], [date], ...(heading ? [[heading.slice(0, COLS)]] : []), [opening.slice(0, COLS), opening.slice(COLS, COLS * 2).trimStart(), opening.slice(COLS * 2, COLS * 3).trimStart()]]
  const content = useRef(rows), begun = useRef(0)
  content.current = rows
  useEffect(() => {
    if (working) begun.current = performance.now()
    if (!begun.current) return
    let frame = 0
    const from = begun.current, returned = working ? undefined : performance.now() - from
    const draw = () => {
      const elapsed = performance.now() - from
      note.current?.querySelectorAll<HTMLElement>('.share-cipher').forEach((el, row) => {
        const delay = DELAY[row], span = 700 - DELAY[content.current.length - 1]
        const b = reduced ? END : smooth(((returned ?? elapsed) - 150 - delay) / span) * END
        const a = returned === undefined ? 0 : reduced ? END : smooth((elapsed - returned) / motion.micro) * END
        el.style.setProperty('--a', String(a)); el.style.setProperty('--b', String(b)); el.style.setProperty('--on', a < END ? '1' : '0')
        content.current[row]?.forEach((text, line) => {
          el.children[line].textContent = [...text].map((char, i) => char === ' ' ? ' ' : glyphs[(Math.imul((i + 1) ^ Math.imul(row * 97 + line + (b - i < 4 || a > 0 && i - a < 4 ? Math.floor(elapsed / 40) : 0) + 1, 0x9E3779B1), 0x85EBCA6B) >>> 9) % glyphs.length]).join('')
        })
      })
      if (returned === undefined || elapsed < returned + motion.micro) frame = requestAnimationFrame(draw)
      else begun.current = 0
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [working, reduced])
  const mountVideo = useCallback((video: HTMLVideoElement | null) => {
    if (!video) return
    let visible = false
    const sync = () => { if (!visible || document.hidden) video.pause(); else void video.play().catch(() => {}) }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync() })
    observer.observe(video); document.addEventListener('visibilitychange', sync)
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', sync); video.pause() }
  }, [])
  return <div className="share-preview" aria-hidden="true">
    {reduced ? <picture><source media="(prefers-color-scheme: dark)" srcSet={darkPoster} /><img className="share-sky" src={lightPoster} alt="" /></picture> : <>
      <video className="share-sky share-sky-light" ref={mountVideo} src={lightSky} poster={lightPoster} muted loop playsInline />
      <video className="share-sky share-sky-dark" ref={mountVideo} src={darkSky} poster={darkPoster} muted loop playsInline />
    </>}
    <div className="share-stack" data-both={transcript}><i className="share-sheet" /><div ref={note} className="share-note">
      <Logo size={20} className="share-yogurt-mark" /><div className="share-paper-copy">
        <Line className="share-note-title" text={title} /><div className="share-note-meta"><Line className="share-note-date" text={date} /></div>
        {heading && <Line className="share-note-heading" text={heading} />}<Line className="share-note-text" text={opening} lines={3} />
      </div>
    </div></div>
  </div>
}
