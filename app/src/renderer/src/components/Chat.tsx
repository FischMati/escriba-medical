import { InlineError } from './InlineError'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LibrarySource } from '../../../shared/types'
import { t } from '../../../shared/i18n'
import { keys, onMac } from '../keys'
import { AskBubble } from './Icons'
import { setToastDialog } from './TrashToast'
import { AskConversation } from './AskConversation'
import { motion as timing } from '../motion'
import { rememberScrollPositions } from '../useScrollMemory'

/** The existing panel shell; its conversation and composer are shared with the Ask page. */
export function Ask({ id, recording, anchor, onSource }: { id: string; recording: boolean; anchor: HTMLElement | null; onSource: (s: LibrarySource, match?: string) => void }) {
  const [open, setOpen] = useState(false)
  const [conversationId, setConversationId] = useState<string>()
  const [conversationVersion, setConversationVersion] = useState(0)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 999px)').matches)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const contents = useRef<HTMLDivElement>(null)
  const animations = useRef<Animation[]>([])
  const animateOpen = useRef(false)
  const closing = useRef(false)
  useEffect(() => { setOpen(false); setConversationId(undefined); setError(false); closing.current = false }, [id])
  useLayoutEffect(() => { if (!open) setToastDialog(null) }, [open, id])
  useEffect(() => {
    const media = window.matchMedia('(max-width: 999px)')
    const change = () => setNarrow(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    if (!open || conversationId) return
    let active = true
    setError(false)
    void window.yogurt.conversations.current([{ kind: 'meeting', id }]).then(cid => { if (active) setConversationId(cid) }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [open, id, conversationId, attempt])
  // Ask grows out of its button and folds back into it. The surface clips its own full-size conversation as its border moves.
  const morph = (expand: boolean, animate = true) => {
    const shell = surface.current, body = contents.current, dialog = panel.current, button = trigger.current
    if (!shell || !body || !dialog || !button) return
    setToastDialog(dialog, expand && !narrow, animate)
    const running = animations.current.some(animation => animation.playState === 'running')
    const style = getComputedStyle(shell)
    // Computed radii retain values like 999px; animate the radius the box can actually paint.
    const interrupted = running ? { '--ask-left': style.left, '--ask-top': style.top, width: style.width, height: style.height, borderRadius: `${Math.min(parseFloat(style.borderRadius), parseFloat(style.width) / 2, parseFloat(style.height) / 2)}px` } : undefined
    const was = { shell: style.opacity,
      dialog: getComputedStyle(dialog).opacity, body: getComputedStyle(body).opacity, button: getComputedStyle(button).opacity }
    animations.current.forEach(animation => animation.cancel()); animations.current = []
    shell.style.overflow = ''
    if (!animate) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const fade = dialog.animate([{ opacity: running ? was.dialog : expand ? 0 : 1 }, { opacity: expand ? 1 : 0 }],
        { duration: timing.micro, easing: timing.ease, fill: 'both' })
      animations.current = [fade]
      return fade
    }
    const from = button.getBoundingClientRect(), to = dialog.getBoundingClientRect()
    const buttonRadius = Math.min(parseFloat(getComputedStyle(button).borderRadius), from.width / 2, from.height / 2)
    const collapsed = { '--ask-left': `${from.x - to.x - 1}px`, '--ask-top': `${from.y - to.y - 1}px`, width: `${from.width}px`, height: `${from.height}px`, borderRadius: `${buttonRadius}px` }
    const expanded = { '--ask-left': '-1px', '--ask-top': '-1px', width: 'calc(100% + 2px)', height: 'calc(100% + 2px)', borderRadius: '12px' }
    shell.style.overflow = 'clip'
    const duration = expand ? timing.base : timing.askExit, easing = timing.ease, handoff = timing.micro
    const shape = shell.animate([
      interrupted ?? (expand ? collapsed : expanded),
      expand ? expanded : collapsed,
    ], { duration, easing, fill: 'both' })
    const content = body.animate([{ opacity: running ? was.body : expand ? 0 : 1 }, { opacity: expand ? 1 : 0 }],
      { duration: timing.micro, easing, fill: 'both' })
    // opening: the button fades as the surface appears over it; closing: the surface fades as it lands on the button
    const trade = { duration: handoff, delay: expand ? 0 : duration - handoff, easing, fill: 'both' as const }
    const cover = shell.animate([{ opacity: running ? was.shell : expand ? 0 : 1 }, { opacity: expand ? 1 : 0 }], trade)
    const label = button.animate([{ opacity: running ? was.button : expand ? 1 : 0 }, { opacity: expand ? 0 : 1 }], trade)
    animations.current = [shape, content, cover, label]
    if (expand) void shape.finished.then(() => {
      if (animations.current.includes(shape)) shell.style.overflow = ''
    }, () => {})
    return shape
  }
  useEffect(() => () => animations.current.forEach((animation) => animation.cancel()), [])
  useLayoutEffect(() => {
    if (!open || !anchor || !panel.current) return
    if (closing.current) {
      // A breakpoint change during exit must finish closing before changing the dialog mode.
      animations.current.forEach(animation => animation.finish())
      return
    }
    const dialog = panel.current
    const footer = anchor.parentElement?.querySelector<HTMLElement>('.note-footer')
    const position = () => {
      const bounds = anchor.getBoundingClientRect()
      const playerInset = parseFloat(footer?.style.getPropertyValue('--playback-inset') || '0')
      const bottom = Math.max(16, innerHeight - bounds.bottom + 12,
        playerInset ? innerHeight - footer!.getBoundingClientRect().bottom + playerInset : 0)
      dialog.style.setProperty('--chat-bottom', `${bottom}px`)
      // Reminders and download notices must not push Ask over the recording controls.
      dialog.style.setProperty('--chat-height', `${narrow ? 440 : Math.max(0, innerHeight - bottom - bounds.top - 12)}px`)
    }
    position()
    // Native modal behavior makes the covered note inert at narrow widths; desktop stays editable.
    if (narrow) dialog.showModal(); else dialog.show()
    dialog.querySelector('textarea')?.focus({ preventScroll: true })
    morph(true, animateOpen.current)
    animateOpen.current = false
    const observer = new ResizeObserver(position)
    observer.observe(anchor)
    // The player can appear or change rows while chat is open.
    const playerObserver = new MutationObserver(position)
    if (footer) playerObserver.observe(footer, { attributes: true, attributeFilter: ['style'] })
    window.addEventListener('resize', position)
    return () => { observer.disconnect(); playerObserver.disconnect(); window.removeEventListener('resize', position); setToastDialog(null); dialog.close() }
  }, [open, narrow, anchor])
  const close = (animate = true) => {
    if (closing.current) return
    closing.current = true
    const exit = morph(false, animate)
    const done = () => {
      if (!closing.current) return
      closing.current = false
      setToastDialog(null)
      panel.current?.close(); setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    if (exit) void exit.finished.then(done, () => {})
    else done()
  }

  const conversation = open && <dialog id="meeting-chat" ref={panel} data-testid="chat-panel" className="chat-panel no-drag"
    aria-labelledby="meeting-chat-title" aria-modal={narrow || undefined}
    onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented && !panel.current?.querySelector('.citation-card:not([data-ending-style])') && !(event.target as HTMLElement).closest('[role="alertdialog"], [role="dialog"], [role="menu"]')) { event.preventDefault(); event.stopPropagation(); close() } }}
    onCancel={event => { event.preventDefault(); close() }}>
    <div className="chat-panel-viewport">
      <div ref={surface} className="chat-morph-surface">
        <div ref={contents} className="chat-panel-contents">
          {error && <InlineError testId="chat-open-error"><span>{t("Couldn't load this conversation.")}</span>
            <button className="workspace-button" onClick={() => setAttempt(n => n + 1)}>{t('Try again')}</button>
          </InlineError>}
          <AskConversation key={`${id}/${conversationVersion}`} id={conversationId ?? ''} pendingDraftKey={`meeting/${id}`} loadError={error} panel recording={recording} onSelect={next => { setConversationId(next); setConversationVersion(version => version + 1) }} onClose={() => close()}
            onExpand={conversationId ? () => { rememberScrollPositions(); close(false); window.yogurt.nav.go(`/chat/${conversationId}`) } : undefined}
            onDeleted={() => { close(false); setConversationId(undefined); window.yogurt.nav.go('/chat') }}
            onSource={(source, match) => { close(false); onSource(source, match) }} />
        </div>
      </div>
    </div>
  </dialog>
  return <>
    <button id="meeting-ask" ref={trigger} data-testid="chat-open" className="workspace-button chat-trigger" type="button" aria-expanded={open} aria-controls="meeting-chat"
      title={onMac() ? t('Ask Yogurt (⌘J)') : `${t('Ask Yogurt')} (${keys('⌘J')})`} onClick={() => {
        if (open && !closing.current) { close(); return }
        // Programmatic and pointer opens share the same anchored motion.
        if (closing.current) { closing.current = false; morph(true) }
        animateOpen.current = true; setError(false); setOpen(true)
        panel.current?.querySelector('textarea')?.focus({ preventScroll: true })
      }}><AskBubble className="flex-none" size={16} aria-hidden="true" /><span>{t('Ask Yogurt')}</span><kbd aria-hidden="true">{keys('⌘J')}</kbd></button>
    {anchor && createPortal(conversation, anchor)}
  </>
}
