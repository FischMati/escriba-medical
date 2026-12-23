import { useCallback, useLayoutEffect, type RefObject } from 'react'

/** The metadata cards can mount after their owner, through the shared popup portal. */
export function useNotePopover(card: RefObject<HTMLDivElement | null>, chip: RefObject<HTMLButtonElement | null>, onClose: (restore?: boolean) => void, active = true) {
  return useCallback((el: HTMLDivElement | null) => {
    card.current = el
    const anchor = chip.current
    if (!el || !anchor || !active) return
    (el.querySelector<HTMLElement>('input') ?? el.querySelector<HTMLElement>('button, [tabindex="-1"]'))?.focus({ preventScroll: true })
    const away = (e: PointerEvent) => { if (!el.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose(false) }
    document.addEventListener('pointerdown', away)
    return () => { card.current = null; document.removeEventListener('pointerdown', away) }
  }, [card, chip, onClose, active])
}

/** Align identifying ink to the name's capital height without changing its line box. */
export function alignNoteGlyphs(button: HTMLElement | null) {
  if (!button?.closest('.note-properties')) return
  const glyphs = Array.from(button.querySelectorAll<HTMLElement | SVGSVGElement>('.note-date-chip-icon,.note-people-icon,.folder-glyph,.meeting-folder-dot'))
  if (!glyphs.length) return
  for (const glyph of glyphs) glyph.style.translate = 'none'
  const measure = document.createElement('canvas').getContext('2d')
  if (!measure) return
  for (const glyph of glyphs) {
    const text = glyph.matches('.note-date-chip-icon') ? button.querySelector('.note-date-chip-name')
      : glyph.matches('.note-people-icon') ? button.querySelector('[data-testid=note-attendees-summary]>span')
      : glyph.nextElementSibling?.matches('.truncate,.meeting-folder-name') ? glyph.nextElementSibling
      : button.querySelector('[data-testid=note-folders-summary] .truncate')
    if (!text) continue
    const probe = document.createElement('span')
    probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'
    text.prepend(probe)
    const baseline = probe.getBoundingClientRect().top
    probe.remove()
    const font = getComputedStyle(text)
    measure.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`
    const middle = baseline - measure.measureText('H').actualBoundingBoxAscent / 2
    const rect = glyph.getBoundingClientRect()
    const svg = glyph.matches('svg') ? glyph as SVGSVGElement : glyph.querySelector('svg')
    let center = rect.top + rect.height / 2
    if (svg) {
      const ink = svg.getBBox(), frame = svg.getBoundingClientRect(), view = svg.viewBox.baseVal
      if (view.height) center = frame.top + (ink.y + ink.height / 2 - view.y) * frame.height / view.height
    }
    glyph.style.translate = `0 ${middle - center}px`
  }
}

export function useNoteGlyphAlignment(button: RefObject<HTMLButtonElement | null>, content: unknown) {
  useLayoutEffect(() => { alignNoteGlyphs(button.current) }, [button, content])
}
