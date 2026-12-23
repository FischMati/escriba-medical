import { FolderGlyph, FolderPill } from './FolderAppearance'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, Folder as FolderIcon, Minus, Plus, X } from './Icons'
import type { Folder, MeetingCard } from '../../../shared/types'
import { moreItems, t } from '../../../shared/i18n'
import { compactCount } from '../i18n'
import { useNoteGlyphAlignment } from '../useNotePopover'
import { setMeetingsInFolder, useFolderRead, useFolders } from '../folders'
import { folderCheck, nextFolderCheck, reconcileFolderChecks, type FolderMemberships, type PendingFolderChecks } from '../folderSelection'
import { toasts } from './TrashToast'
import { motion, useReducedMotion, usePopoverPresence } from '../motion'
import { PopupLayer } from './PopupLayer'

export type FolderSuggestion = { folder: Folder; dismiss: () => void }

/**
 * A full check removes the selection; an empty or mixed check adds it. The picker stays open for the next toggle.
 */
export function FolderPicker({ meetingId, meetingIds, memberships, suggestedId, onNew, testId, autoFocus = false }: { autoFocus?: boolean; meetingId?: string; meetingIds?: string[]; memberships?: FolderMemberships; suggestedId?: string; onNew: () => void; testId: string }) {
  const all = useFolders()
  const list = useRef<HTMLDivElement>(null)
  const loaded = all !== undefined
  // the suggested folder keeps its place in the list (only tagged); the keyboard starts on it, so Enter takes it
  useEffect(() => {
    if (autoFocus && loaded) (list.current?.querySelector<HTMLElement>('[data-suggested]') ?? list.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"], [role="menuitem"]'))?.focus()
  }, [autoFocus, loaded])
  const mine = useFolders(memberships ? null : meetingId)
  const ids = useMemo(() => meetingIds ?? (meetingId ? [meetingId] : []), [meetingIds, meetingId])
  const real = useMemo(() => memberships ?? { [meetingId ?? '']: mine?.map(folder => folder.id) ?? [] }, [memberships, meetingId, mine])
  const [pending, setPending] = useState<PendingFolderChecks>({})
  const saving = useRef(false)
  const busy = Object.values(pending).some(change => change.saving)
  useEffect(() => { setPending(p => reconcileFolderChecks(p, ids, real)) }, [ids, real, pending])
  const inIt = (id: string) => id in pending ? pending[id].checked : folderCheck(ids, real, id)
  const toggle = async (id: string) => {
    if (saving.current || !ids.length || (!memberships && !mine)) return
    const on = nextFolderCheck(inIt(id))
    saving.current = true
    setPending(p => ({ ...p, [id]: { checked: on, saving: true, source: real } }))
    try {
      await setMeetingsInFolder(id, ids, on)
      setPending(p => ({ ...p, [id]: { ...p[id], saving: false } }))
    } catch {
      setPending(p => { const next = { ...p }; delete next[id]; return next })
      toasts.add({ type: 'error', title: t("Yogurt couldn't make that change. Try again.") })
    } finally { saving.current = false }
  }
  const row = 'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-start text-sm hover:bg-[var(--line)] focus-visible:bg-[var(--line)] focus-visible:outline-none'
  return <div ref={list} data-testid={testId} className="folder-picker" role="group" aria-label={t('Folders')}>
    <div className="folder-picker-list">{all?.map((s) => <button key={s.id} data-suggested={s.id === suggestedId || undefined} role="menuitemcheckbox" aria-checked={inIt(s.id)} aria-disabled={busy || (!memberships && !mine)} data-testid="folder-option" onClick={() => void toggle(s.id)} className={row}>
      <FolderGlyph appearance={s} size={15} />
      <span className="min-w-0 flex-1 truncate">{s.name}</span>
      {s.id === suggestedId && <span className="shrink-0 text-[10px] text-muted">{t('Suggested')}</span>}
      {inIt(s.id) === true && <Check size={15} aria-hidden="true" className="shrink-0 text-accent" />}
      {inIt(s.id) === 'mixed' && <Minus size={15} aria-hidden="true" className="shrink-0 text-accent" />}
    </button>)}</div>
    <button role="menuitem" data-testid="folder-new" disabled={busy} onClick={onNew} className={`${row} ${all?.length ? 'folder-picker-new' : ''}`}>
      <Plus size={15} aria-hidden="true" className="shrink-0 text-muted" />{t('New folder…')}
    </button>
  </div>
}

/**
 * The note's folders row: the folders it is in, or Add to folder. It opens the same list
 * as the note's menu.
 */
export function FolderChip({ meetingId, onNew, suggestion: manualSuggestion, row, rowFolders, children, onChoose }: { meetingId: string; onNew?: () => void; suggestion?: FolderSuggestion; row?: boolean; rowFolders?: MeetingCard['folders']; children?: ReactNode; onChoose?: (folderId: string) => void }) {
  const [automatic, setAutomatic] = useState<Folder | null>(null)
  useEffect(() => {
    setAutomatic(null)
    let seq = 0
    const load = () => {
      const current = ++seq
      void window.yogurt.folders.suggestion(meetingId).then(folder => { if (current === seq) setAutomatic(folder) }, () => {})
    }
    load()
    const off = window.yogurt.folders.onChange(load), offMeetings = window.yogurt.meetings.onChange(load)
    return () => { seq++; off(); offMeetings() }
  }, [meetingId])
  const suggestion = manualSuggestion ?? (automatic ? { folder: automatic, dismiss: () => setAutomatic(null) } : undefined)
  const { folders: mine, failed } = useFolderRead(row ? null : meetingId)
  const folders = row ? rowFolders : mine
  const reduced = useReducedMotion()
  const [transition, setTransition] = useState<{ folder: Folder; phase: 'saving' | 'accepted' | 'dismissed' | 'settled' } | null>(null)
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<false | 'pointer' | 'keyboard'>(false)
  const presence = usePopoverPresence(open)
  const root = useRef<HTMLDivElement>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const focusAfterCommit = useRef<HTMLButtonElement | null>(null)
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const focus = focusAfterCommit.current
    focusAfterCommit.current = null
    if (focus && document.activeElement === document.body) (row ? focus : chip.current)?.focus({ preventScroll: true })
  })
  useEffect(() => {
    if (suggestion && folders?.length) suggestion.dismiss()
    if (transition?.phase === 'settled' && folders?.length) setTransition(null)
  }, [folders, suggestion, transition])
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  const key = (e: KeyboardEvent) => {
    const list = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]:not(:disabled), [role="menuitem"]:not(:disabled)') ?? [])
    const at = list.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); chip.current?.focus() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(at + 1) % list.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus() }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); list[e.key === 'Home' ? 0 : list.length - 1]?.focus() }
    else if (e.key === 'Tab') { setOpen(false); chip.current?.focus({ preventScroll: true }) }
  }
  // Hold the clicked pill through independent suggestion/membership refreshes and the exit motion.
  const held = transition && !(transition.phase === 'settled' && folders?.length) ? transition : null
  const proposed = held?.folder ?? (folders?.length === 0 ? suggestion?.folder : undefined)
  const accepted = held?.phase === 'accepted' || held?.phase === 'settled'
  const shown = proposed ? [proposed] : folders?.slice(0, 3) ?? []
  const label = shown.map(folder => folder.name).reduce((a, b) => a ? t('{a}, {b}', { a, b }) : b, '') || t('Add to folder')
  const more = proposed ? 0 : Math.max(0, (folders?.length ?? 0) - shown.length)
  const focusAfterSuggestion = () => row ? root.current?.closest('li')?.querySelector<HTMLButtonElement>('.native-meeting-link') : chip.current
  const clearSuggestion = (focus: HTMLButtonElement | null | undefined) => {
    focusAfterCommit.current = focus ?? null
    toasts.close(`folder-suggestion-${meetingId}`); suggestion?.dismiss()
    setAutomatic(null); setOpen(false)
  }
  const dismissSuggestion = async () => {
    if (!proposed || adding || held) return
    const focus = focusAfterSuggestion()
    setAdding(true); setTransition({ folder: proposed, phase: 'saving' })
    try { await window.yogurt.folders.dismissSuggestion(meetingId); setTransition({ folder: proposed, phase: 'dismissed' }); clearSuggestion(focus) }
    catch { setTransition(null); toasts.add({ type: 'error', title: t("Yogurt couldn't make that change. Try again.") }) }
    finally { setAdding(false) }
  }
  const confirmSuggestion = async () => {
    if (!proposed || adding || held) return
    const focus = focusAfterSuggestion()
    const folderId = proposed.id
    setTransition({ folder: proposed, phase: 'saving' })
    setAdding(true); toasts.close(`folder-suggestion-${meetingId}`)
    try {
      await window.yogurt.folders.add(folderId, meetingId)
      // The folder may have disappeared since the proposal; never show a silent no-op as accepted.
      if (!(await window.yogurt.folders.of(meetingId)).some((folder) => folder.id === folderId)) throw new Error('Folder not added')
      setTransition({ folder: proposed, phase: 'accepted' }); clearSuggestion(focus)
    } catch {
      setTransition(null)
      toasts.add({ type: 'error', id: `folder-suggestion-${meetingId}`, data: { testId: 'folder-suggestion-error' }, title: t("Yogurt couldn't add this note to the folder. Try again.") })
    } finally { setAdding(false) }
  }
  useEffect(() => {
    if (!transition || transition.phase === 'saving' || transition.phase === 'settled') return
    const focus = focusAfterSuggestion()
    const finish = () => {
      focusAfterCommit.current = focus ?? null
      setTransition(transition.phase === 'accepted' ? { ...transition, phase: 'settled' } : null)
    }
    const timer = setTimeout(finish, reduced ? motion.micro : motion.base)
    return () => clearTimeout(timer)
  }, [transition, reduced])
  const appearance = proposed ?? folders?.[0]
  useNoteGlyphAlignment(chip, proposed ?? folders)
  if (row && !proposed) return children
  if (!row && !mine && !failed) return null
  const pills = !proposed && shown.length > 0
  const names = shown.map(folder => pills ? <FolderPill key={folder.id} folder={folder} showIcon /> : <span key={folder.id} className="truncate">{folder.name}</span>)
  const trigger = <button ref={chip} data-testid="note-folders" data-pills={pills || undefined} data-empty={!appearance || undefined} aria-label={more ? `${label} ${moreItems(more)}` : label} aria-haspopup="menu" aria-expanded={onChoose ? undefined : !!open} onClick={(e) => { if (onChoose && proposed) onChoose(proposed.id); else setOpen((o) => o ? false : e.detail > 0 ? 'pointer' : 'keyboard') }}
    title={proposed?.name ?? (folders?.map((s) => s.name).join(', ') || undefined)}
    className={proposed ? 'note-folder-name' : 'note-chip flex max-w-64 items-center gap-1.5 rounded-md border border-line px-2.5 text-[13px] text-muted'}>
    {!pills && (row && proposed ? <span className="meeting-folder-dot" data-folder-color={proposed.color} aria-hidden="true" /> : appearance ? <FolderGlyph appearance={appearance} size={14} /> : <FolderIcon size={14} aria-hidden="true" className="folder-glyph" />)}<span data-testid="note-folders-summary" className="flex min-w-0 items-center gap-1.5">{shown.length ? names : <span className="truncate">{label}</span>}{more > 0 && <> {compactCount(more)}</>}</span>
  </button>
  return (
    <div ref={root} className={row ? 'meeting-folder-suggestion' : 'relative'} onClick={row ? e => e.stopPropagation() : undefined}>
      {proposed ? <div data-testid="folder-suggestion" role="group" aria-label={accepted ? t('Folders') : t('Suggested')} inert={held?.phase === 'dismissed'} data-phase={held?.phase} className={row ? 'meeting-folder-pill meeting-folder-proposal' : 'note-chip note-folder-proposal flex items-center rounded-md border border-line text-[13px] text-muted'}>
        {trigger}
        <div className="note-folder-actions" inert={accepted || held?.phase === 'dismissed'}>
          <button data-testid="folder-suggestion-cancel" className="ghost-btn workspace-icon" disabled={adding || !!held} onClick={() => void dismissSuggestion()} aria-label={t('Dismiss suggestion')} title={t('Dismiss suggestion')}><X size={row ? 12 : 14} aria-hidden="true" /></button>
          <button data-testid="folder-suggestion-confirm" className="ghost-btn workspace-icon" disabled={adding || !!held} onClick={() => void confirmSuggestion()} aria-label={t('Add to folder')} title={t('Add to folder')}><Check size={row ? 12 : 14} aria-hidden="true" /></button>
        </div>
      </div> : trigger}
      {presence.value && <PopupLayer anchor={chip} align="start"><div ref={menu} data-testid="folder-menu" {...presence.props} data-anchor="start" role="menu" aria-label={t('Add to folder')} onKeyDown={key}
        className="menu-entry folder-chip-menu">
        <FolderPicker autoFocus testId="folder-chip-list" meetingId={meetingId} suggestedId={proposed?.id} onNew={() => { setOpen(false); onNew?.() }} />
      </div></PopupLayer>}
    </div>
  )
}
