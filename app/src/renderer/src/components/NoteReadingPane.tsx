import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowDown } from './Icons'
import { t } from '../../../shared/i18n'
import { useFollowLatest } from '../useFollowLatest'
import { createPortal } from 'react-dom'

export function NoteReadingPane({ active, summary, generating, writing, resetting = false, scroll, floating, children }: {
  active: boolean; summary: boolean; generating: boolean; writing: boolean; resetting?: boolean; scroll: RefObject<HTMLElement | null>; floating?: HTMLElement | null; children: ReactNode
}) {
  const frame = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!active || !generating || !frame.current) { setVisible(false); return }
    let intersecting = false
    const sync = () => setVisible(intersecting && !document.hidden)
    const observer = new IntersectionObserver(([entry]) => { intersecting = entry.isIntersecting; sync() })
    observer.observe(frame.current)
    document.addEventListener('visibilitychange', sync)
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', sync) }
  }, [active, generating])
  const follow = useFollowLatest(scroll, content, active && writing && visible, false)
  useLayoutEffect(() => {
    const el = scroll.current
    if (active && writing && visible && el && el.scrollHeight - el.scrollTop - el.clientHeight < 24) follow.resume()
  }, [active, writing, visible])
  useLayoutEffect(() => { if (active && resetting && scroll.current) scroll.current.scrollTop = 0 }, [active, resetting, scroll])
  return <div ref={frame} className="note-reading-frame" hidden={!active} data-resetting={resetting} data-generating={generating} data-active={active && generating && visible}>
    <div className="note-reading-clip">
      <section id="note-notes-panel" role="tabpanel" aria-labelledby={summary ? 'note-summary-tab' : 'note-notes-tab'} className="note-content note-notes-pane">
        <div ref={content} className="note-page-width note-notes-body">{children}</div>
      </section>
    </div>
    {active && follow.behind && floating && createPortal(<button type="button" className="workspace-button note-latest" data-testid="note-summary-latest" onClick={follow.latest}><ArrowDown size={12} aria-hidden="true" />{t('Latest')}</button>, floating)}
  </div>
}
