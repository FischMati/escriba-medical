import { visibleFocus } from './focusNavigation'

/** One feedback surface; the rows and their immediate focus rings never move. */
export function installSharedLinkHover(highlight: HTMLDivElement | null) {
  if (!highlight) return
  const group = highlight.parentElement!, doc = highlight.ownerDocument, win = doc.defaultView!
  const fine = win.matchMedia('(hover:hover) and (pointer:fine)')
  const events = new AbortController(), options = { signal: events.signal }
  let active: HTMLElement | null = null, pointer: { x: number; y: number } | undefined, keyboard = false
  const rowFor = (element: Element | null) => {
    const row = element?.closest<HTMLElement>('.native-meeting-row')
    return row && group.contains(row) ? row : null
  }
  const target = (row: HTMLElement | null) => {
    if (events.signal.aborted) return
    if (highlight.dataset.paused === 'true' || group.closest('[inert]') || !row?.isConnected) row = null
    if (!row) { active = null; highlight.style.opacity = '0'; return }
    const r = row.getBoundingClientRect(), g = group.getBoundingClientRect()
    // After a full fade-out, enter at the new row instead of travelling from an invisible old position.
    const fresh = !active && Number(win.getComputedStyle(highlight).opacity) === 0
    if (fresh) highlight.style.transition = 'none'
    highlight.style.clipPath = `inset(${r.top - g.top}px 0px ${g.bottom - r.bottom}px 0px round 7px)`
    if (fresh) { win.getComputedStyle(highlight).clipPath; highlight.style.transition = '' }
    highlight.style.opacity = '1'
    active = row
  }
  const refresh = () => target(keyboard ? rowFor(doc.activeElement?.matches(visibleFocus) ? doc.activeElement : null)
    : pointer && fine.matches ? rowFor(doc.elementFromPoint(pointer.x, pointer.y)) : null)
  const move = (event: PointerEvent) => {
    keyboard = false
    pointer = event.pointerType === 'mouse' && fine.matches ? { x: event.clientX, y: event.clientY } : undefined
    const row = pointer ? rowFor(event.target instanceof Element ? event.target : null) : null
    if (row !== active) target(row)
  }
  const clear = () => { pointer = undefined; target(null) }
  doc.addEventListener('pointermove', move, options)
  doc.addEventListener('pointerdown', move, options)
  doc.addEventListener('pointerout', event => { if (!event.relatedTarget && !keyboard) clear() }, options)
  doc.addEventListener('keydown', event => {
    if (['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) keyboard = true
  }, { ...options, capture: true })
  doc.addEventListener('focusin', () => { if (keyboard) refresh() }, options)
  doc.addEventListener('focusout', () => { if (keyboard) queueMicrotask(refresh) }, options)
  doc.addEventListener('scroll', refresh, { ...options, capture: true })
  win.addEventListener('resize', refresh, options)
  win.addEventListener('blur', clear, options)
  fine.addEventListener('change', () => { if (!fine.matches) pointer = undefined; refresh() }, options)
  const resize = new ResizeObserver(refresh)
  resize.observe(group)
  const changes = new MutationObserver(refresh)
  changes.observe(group, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-paused'] })
  refresh()
  return () => { events.abort(); resize.disconnect(); changes.disconnect() }
}
