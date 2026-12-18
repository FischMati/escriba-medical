import { usePopoverPresence } from '../motion'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Languages } from './Icons'
import { WHISPER_LANGUAGES, pickableLanguages, spokenLanguageName, type Spoken } from '../../../shared/spoken'
import { language, t } from '../../../shared/i18n'
import { retryToast, toasts } from './TrashToast'

/** the spoken language picked (none until it is read), and how to pick another: saved, and heard from the next words on */
export function useSpoken(): readonly [Spoken | undefined, (v: Spoken) => Promise<boolean>] {
  const [spoken, setSpoken] = useState<Spoken>()
  const revision = useRef(0)
  const saving = useRef(false)
  useEffect(() => {
    // the note's menu and Settings both change it: read again when the window comes back
    const load = async () => {
      if (saving.current) return
      const request = ++revision.current
      try {
        const prefs = await window.yogurt.settings.get()
        if (request === revision.current) { setSpoken(prefs.spoken); toasts.close('spoken-read-error') }
      } catch { if (request === revision.current) retryToast('spoken-read-error', t("Couldn't load the spoken language."), 'spoken-read-retry', load) }
    }
    load()
    window.addEventListener('focus', load)
    return () => { revision.current++; window.removeEventListener('focus', load) }
  }, [])
  const pick = async (v: Spoken): Promise<boolean> => {
    const request = ++revision.current
    saving.current = true
    try {
      await window.yogurt.settings.setSpoken(v)
      if (request === revision.current) { setSpoken(v); toasts.close('spoken-save-error') }
      return true
    } catch {
      if (request === revision.current) retryToast('spoken-save-error', t("Couldn't change the spoken language."), 'spoken-save-retry', async () => { await pick(v) })
      return false
    } finally { if (request === revision.current) saving.current = false }
  }
  return [spoken, pick]
}

/** the spoken language under the note's bar, beside the mic */
export const SpokenMenu = () => <SpokenPicker state={useSpoken()} />

/**
 * The spoken language as a menu: English only (faster, nothing guessed) or Other language, which turns the menu into
 * the list to pick from, in the style of the one Ask picks meetings from: Auto (Yogurt hears which
 * language it is) and every language to pin instead, so none is guessed. Choosing counts for the recording going on
 * from its next words, and is remembered for the next ones. settings: the control in Settings, which opens downward.
 */
export function SpokenPicker({ state: [spoken, pick], settings = false }: { state: ReturnType<typeof useSpoken>; settings?: boolean }) {
  const [open, setOpen] = useState<false | 'pointer' | 'keyboard'>(false)
  /** the list of languages is showing in place of the two choices */
  const [listing, setListing] = useState(false)
  /** the row the arrow keys are on, among Auto and the languages */
  const [active, setActive] = useState(0)
  /** just opened by a click: under the note the rows land beneath the pointer, and a double click must not pick one */
  const [still, setStill] = useState(false)
  const presence = usePopoverPresence(open)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const ui = language()
  const languages = useMemo(() => pickableLanguages(ui), [ui])
  const rows: Array<{ code: Spoken; name: string }> = [{ code: 'multi', name: t('Auto') }, ...languages]

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  useEffect(() => {
    if (!open) return
    const q = (sel: string) => root.current?.querySelector<HTMLElement>(sel)
    // in Settings the page scrolls until the whole menu shows
    q('[data-testid="spoken-menu"]')?.scrollIntoView({ block: 'nearest' })
    // the list, or the checked one of the two choices (one selector list would give whichever comes first on the page)
    ;(q('[role="listbox"]') ?? q('[role="menuitemradio"][aria-checked="true"]'))?.focus()
  }, [open, listing])
  useEffect(() => { root.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }) }, [active, listing])
  // the list opens with the one picked in its middle
  useEffect(() => {
    const on = root.current?.querySelector<HTMLElement>('[data-active]'), box = on?.parentElement
    if (on && box) box.scrollTop = on.offsetTop - box.offsetTop - (box.clientHeight - on.offsetHeight) / 2
  }, [listing])

  const choose = (v: Spoken) => { setOpen(false); button.current?.focus(); pick(v) }
  const list = (e: React.MouseEvent) => {
    if (e.detail > 0) { setStill(true); setTimeout(() => setStill(false), 400) }
    // on the one picked: Auto leads, then the languages
    setActive(languages.findIndex((l) => l.code === spoken) + 1); setListing(true)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Tab') return setOpen(false)
    if (!['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(e.key) || e.nativeEvent.isComposing) return
    if (listing) {
      e.preventDefault(); e.stopPropagation()
      if (e.key === 'Escape') setListing(false)
      else if (e.key === 'Enter') choose(rows[active].code)
      else if (e.key === 'Home' || e.key === 'End') setActive(e.key === 'Home' ? 0 : rows.length - 1)
      else setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
      return
    }
    if (e.key === 'Enter') return
    e.preventDefault()
    const choices = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])
    const at = choices.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); button.current?.focus() }
    else if (e.key === 'ArrowDown') choices[(at + 1) % choices.length]?.focus()
    else if (e.key === 'ArrowUp') choices[(at - 1 + choices.length) % choices.length]?.focus()
    else if (e.key === 'Home') choices[0]?.focus()
    else choices.at(-1)?.focus()
  }

  if (!spoken) return null
  const picked = spoken === 'multi' ? t('Auto') : spokenLanguageName(spoken, ui)
  const name = spoken === 'en' ? (settings ? t('English only') : t('English')) : picked
  const row = 'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-start text-sm hover:bg-[var(--line)] focus-visible:bg-[var(--line)] focus-visible:outline-none'
  const tick = (on: boolean) => <Check size={15} aria-hidden="true" className={`ms-auto shrink-0 ${on ? '' : 'invisible'}`} />
  const about = t('Yogurt listens for the language being spoken. Pick it for meetings that are not in English.')
  const toggle = (e: React.MouseEvent) => { setListing(false); setOpen((o) => o ? false : e.detail > 0 ? 'pointer' : 'keyboard') }
  const place = settings ? 'top-full end-0 mt-1' : 'bottom-full start-0 mb-2'
  const anchor = settings ? 'end' : 'bottom-start'
  return (
    <div ref={root} className={settings ? 'settings-select-wrap' : 'relative flex min-w-0 items-center'}>
      {settings
        ? <>
          <button ref={button} id="settings-spoken" data-testid="settings-spoken" aria-haspopup="menu" aria-expanded={!!open} aria-describedby="settings-spoken-description"
            onClick={toggle} className="settings-select truncate text-start">{name}</button>
          <ChevronDown size={14} aria-hidden="true" />
        </>
        : <button ref={button} data-testid="spoken-chip" aria-haspopup="menu" aria-expanded={!!open} title={t('Spoken language')}
          onClick={toggle} className="bar-btn flex items-center gap-1.5 rounded-md px-1.5 py-0.5 hover:text-ink aria-expanded:text-ink">
          <Languages size={11} aria-hidden="true" className="shrink-0" />
          <span data-testid="spoken-name" className="truncate">{name}</span>
          <ChevronDown size={11} aria-hidden="true" className="shrink-0" />
        </button>}
      {presence.value && !listing && (
        <div data-testid="spoken-menu" {...presence.props} data-anchor={anchor} role="menu" aria-label={t('Spoken language')} onKeyDown={onKey}
          className={`menu-entry absolute z-30 w-64 rounded-xl border border-line bg-float p-1.5 text-ink shadow-[var(--shadow)] ${place}`}>
          <button role="menuitemradio" aria-checked={spoken === 'en'} data-testid="spoken-en" onClick={() => choose('en')} className={row}>
            <span className="flex min-w-0 flex-col">
              <span>{t('English only')}</span>
              <span className="text-xs text-muted">{t('Highest quality')}</span>
            </span>
            {tick(spoken === 'en')}
          </button>
          <button role="menuitemradio" aria-checked={spoken !== 'en'} aria-haspopup="listbox" data-testid="spoken-multi" title={about} onClick={list} className={`group ${row}`}>
            <span className="flex min-w-0 flex-col">
              <span>{t('Other language')}</span>
              <span className="flex items-center gap-1.5 text-xs text-muted">
                {spoken === 'en' ? t('{count} languages supported', { count: WHISPER_LANGUAGES }) : <span data-testid="spoken-picked" className="truncate">{picked}</span>}
              </span>
            </span>
            {/* one mark at the row's end: the tick when it is picked, which turns into the arrow while the row is pointed at or focused */}
            <span className="ms-auto grid shrink-0 place-items-center *:col-start-1 *:row-start-1">
              <Check size={15} aria-hidden="true" className={`group-hover:opacity-0 group-focus-visible:opacity-0 ${spoken !== 'en' ? '' : 'invisible'}`} />
              <ChevronRight size={15} aria-hidden="true" className="text-muted opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 rtl:-scale-x-100" />
            </span>
          </button>
        </div>
      )}
      {presence.value && listing && (
        <div data-testid="spoken-menu" {...presence.props} data-anchor={anchor} onKeyDown={onKey} className={`menu-entry absolute z-30 ${place}`}>
          <div className="ask-picker ask-selector" style={{ width: 256, maxHeight: 'none' }}>
            <button type="button" tabIndex={-1} data-testid="spoken-back" aria-label={t('Back')} onClick={() => setListing(false)}>
              <ChevronLeft size={14} aria-hidden="true" className="rtl:-scale-x-100" /><span>{t('Other language')}</span>
            </button>
            <div id="spoken-languages" data-testid="spoken-languages" role="listbox" tabIndex={-1} aria-label={t('Spoken language')} aria-activedescendant={`spoken-${rows[active].code}`} className={`ask-picker-results h-52 focus-visible:outline-none ${still ? 'pointer-events-none' : ''}`}>
              {rows.map((l, i) => (
                <button type="button" key={l.code} id={`spoken-${l.code}`} role="option" tabIndex={-1} aria-selected={spoken === l.code} data-active={active === i || undefined}
                  data-testid={l.code === 'multi' ? 'spoken-auto' : 'spoken-language'} data-code={l.code} onClick={() => choose(l.code)}>
                  <span>{l.name}{l.code === 'multi' && <small data-testid="spoken-auto-about" className="block truncate">{t('Detects the language as it changes')}</small>}</span>{spoken === l.code && <Check size={14} aria-hidden="true" />}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
