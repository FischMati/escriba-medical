import { useLayoutEffect, useRef, type RefObject } from 'react'

// Reading positions last for this app session, without keeping hidden pages or subscriptions alive.
const positions = new Map<string, { top: number; bottom: boolean }>()
const visible = new Map<string, HTMLElement>()
export const rememberedScroll = (key: string) => positions.get(key)?.top
export const forgetScroll = (key: string) => positions.delete(key)
function savePosition(key: string, el: HTMLElement) {
  if (el.clientHeight) positions.set(key, { top: el.scrollTop, bottom: el.scrollHeight - el.scrollTop - el.clientHeight < 24 })
}
export function rememberScrollPositions() {
  for (const [key, el] of visible) savePosition(key, el)
}

export function useScrollMemory<T extends HTMLElement>(key: string, ready = true, shared?: RefObject<T | null>, followBottom = false) {
  const own = useRef<T>(null), ref = shared ?? own
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !ready) return
    visible.set(key, el)
    const saved = positions.get(key)
    el.scrollTop = followBottom && (!saved || saved.bottom) ? el.scrollHeight : saved?.top ?? 0
    const save = () => savePosition(key, el)
    el.addEventListener('scroll', save, { passive: true })
    return () => { visible.delete(key); el.removeEventListener('scroll', save) }
  }, [key, ready, ref, followBottom])
  return ref
}
