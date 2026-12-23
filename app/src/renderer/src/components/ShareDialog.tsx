import { useEffect, useRef, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { Menu } from '@base-ui/react/menu'
import { Popover } from '@base-ui/react/popover'
import { Tooltip } from '@base-ui/react/tooltip'
import { Modal, ModalClose } from './Modal'
import { Check, ChevronDown, Info, Link as LinkIcon, Loader, Lock, X } from './Icons'
import { SharePreview } from './SharePreview'
import { ScrollFade } from './ScrollFade'
import { osWords } from '../keys'
import { language, t } from '../../../shared/i18n'
import { tx } from '../i18n'
import { SHARE_DAYS, type ShareDays, type ShareProblem, type ShareView } from '../../../shared/sharing'
import { flushOpenNotes } from '../noteAutosave'
import type { NoteView } from '../../../shared/types'

export const shareDate = (at: number, time = false) => new Date(at).toLocaleString(language(), { month: 'short', day: 'numeric', ...(time ? { hour: 'numeric', minute: '2-digit' } as const : {}) })
const problemText = (problem: ShareProblem) => ({
  network: t("Couldn't reach the share server. Your note is still saved here."),
  storage: t("Couldn't save or unlock this link on this computer."),
  'too-large': t('This note is too large to share. Shorten it or leave out the transcript.'),
  unavailable: t('This note is no longer available to share.'), busy: t('Still generating your summary'),
  clipboard: t("Couldn't copy."),
  expired: t('This link has expired. Create a new link to share this note again.'),
  pending: t("Couldn't finish. Your note is still saved here."),
})[problem]

/** Both the note and Shared links open this dialog; no upload can originate in the renderer. */
export function ShareDialog({ id, onClose }: { id: string; onClose(): void }) {
  const [view, setView] = useState<ShareView>(), [failed, setFailed] = useState(false)
  const [days, setDays] = useState<ShareDays>(30), [transcript, setTranscript] = useState(false)
  const [expiryNow, setExpiryNow] = useState(Date.now)
  const [busy, setBusy] = useState(false), [creating, setCreating] = useState(false)
  const [waiting, setWaiting] = useState(false), [summaryFailed, setSummaryFailed] = useState(false)
  const [phase, setPhase] = useState<'encrypting' | 'uploading'>('encrypting')
  const [stopping, setStopping] = useState(false), [copied, setCopied] = useState<'link' | 'button' | false>(false)
  const [overflow, setOverflow] = useState(false)
  const cancelStop = useRef<HTMLButtonElement>(null), url = useRef<HTMLButtonElement>(null), linkLabel = useRef<HTMLSpanElement>(null)
  const busyRef = useRef(false), alive = useRef(true), sequence = useRef(0)
  const cancelWait = useRef<(() => void) | undefined>(undefined), body = useRef<HTMLDivElement>(null)
  const load = async () => {
    const version = ++sequence.current
    try { const value = await window.yogurt.share.get(id); if (alive.current && sequence.current === version && !busyRef.current) { setView(value); setFailed(false) } }
    catch { if (alive.current && sequence.current === version) setFailed(true) }
  }
  useEffect(() => {
    alive.current = true; void load()
    const off = window.yogurt.share.onChange(() => { if (!busyRef.current) void load() })
    const progress = window.yogurt.share.onProgress((meetingId, phase) => { if (meetingId === id && busyRef.current) setPhase(phase) })
    const timer = setInterval(() => { if (!busyRef.current) void load() }, 30_000)
    return () => { alive.current = false; sequence.current++; cancelWait.current?.(); off(); progress(); clearInterval(timer) }
  }, [id])
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(timer) }, [copied])
  useEffect(() => {
    const el = body.current
    if (!el) return
    const measure = () => setOverflow(el.scrollHeight > el.clientHeight + 1)
    const resize = new ResizeObserver(measure)
    resize.observe(el)
    for (const child of el.children) resize.observe(child)
    measure()
    return () => resize.disconnect()
  }, [view])
  const waitForSummary = () => new Promise<boolean>((resolve, reject) => {
    let changed = false, finished = false
    const finish = (ready: boolean, error?: unknown) => {
      if (finished) return
      finished = true; off(); cancelWait.current = undefined
      if (error) reject(error); else resolve(ready)
    }
    const inspect = (note: NoteView) => {
      if (finished || note.meetingId !== id) return
      if (note.status === 'waiting' || note.status === 'writing') { setWaiting(true); return }
      const failed = note.status === 'failed' || note.status === 'stopped'
      setSummaryFailed(failed); finish(!failed)
    }
    const off = window.yogurt.notes.onChange(note => { if (note.meetingId === id) { changed = true; inspect(note) } })
    cancelWait.current = () => finish(false)
    // Subscribe before reading so completion cannot fall between the snapshot and listener.
    void window.yogurt.notes.get(id).then(note => { if (!changed) inspect(note) }, error => finish(false, error))
  })
  const run = async (action: () => Promise<ShareView>, make = false, needsSummary = make, copyFrom: 'link' | 'button' = 'button') => {
    if (busyRef.current) return
    sequence.current++
    busyRef.current = true; setBusy(true); setCreating(false); setCopied(false); setPhase('encrypting')
    setWaiting(needsSummary && view?.available !== false); setSummaryFailed(false); setFailed(false)
    setView(value => value && { ...value, problem: undefined })
    try {
      if (make && !await flushOpenNotes()) { setFailed(true); return }
      let value: ShareView
      do {
        if (!alive.current || body.current?.closest('[data-closed]')) return
        if (needsSummary && view?.available !== false && !await waitForSummary()) return
        // A closing modal stays mounted for its exit animation; it must not start an upload.
        if (!alive.current || body.current?.closest('[data-closed]')) return
        setWaiting(false); setCreating(make)
        value = await action()
      } while (needsSummary && value.problem === 'busy' && alive.current)
      if (alive.current) { setView(value); setFailed(false); setCopied(value.copied ? copyFrom : false); if (value.problem === 'clipboard') { url.current?.focus() } }
    } catch { if (alive.current) setFailed(true) }
    finally { busyRef.current = false; if (alive.current) { setBusy(false); setCreating(false); setWaiting(false) } }
  }
  const shared = view?.share, linked = shared?.status === 'live', expired = shared?.status === 'expired' || view?.problem === 'expired', ended = shared?.status === 'ended' || expired
  const problem = view?.problem
  const computer = osWords({ mac: t('this Mac'), other: t('this computer') })
  const choices = { 1: t('In 1 day'), 7: t('In 7 days'), 30: t('In 30 days') }
  const expiryChoice = (day: ShareDays) => `${choices[day]} · ${shareDate(expiryNow + day * 86_400_000)}`
  const expiryControl = <Menu.Root modal={false} onOpenChange={open => { if (open) setExpiryNow(Date.now()) }}>
    <Menu.Trigger aria-label={t('Link expires')} disabled={busy} data-dialog-focus={linked ? undefined : ''} className="share-row-control">
      <span className="share-value"><span>{linked ? shareDate(shared.expiresAt, true) : choices[days]}</span><ChevronDown size={13} aria-hidden="true" /></span>
    </Menu.Trigger>
    <Menu.Portal><Menu.Positioner align="end" sideOffset={6} className="ask-menu-positioner"><Menu.Popup aria-label={t('Link expires')} className="menu-entry workspace-menu">
      <Menu.RadioGroup value={linked ? undefined : String(days)} onValueChange={value => {
        const picked = Number(value) as ShareDays
        if (linked) void run(() => window.yogurt.share.update(id, { days: picked }), false, true)
        else setDays(picked)
      }}>{SHARE_DAYS.map(day => <Menu.RadioItem key={day} value={String(day)} label={expiryChoice(day)} closeOnClick className="flex items-center justify-between gap-2">
        {expiryChoice(day)}<Menu.RadioItemIndicator keepMounted className="invisible data-checked:visible"><Check size={13} aria-hidden="true" /></Menu.RadioItemIndicator>
      </Menu.RadioItem>)}</Menu.RadioGroup>
    </Menu.Popup></Menu.Positioner></Menu.Portal>
  </Menu.Root>
  return <Modal testId="share-modal" title={linked ? t('Manage link') : ended ? expired ? t('Link expired') : t('Sharing stopped') : t('Create link')} busy={busy && !waiting} onCancel={() => { cancelWait.current?.(); onClose() }}>
    <ModalClose disabled={busy && !waiting} onClick={() => cancelWait.current?.()} className="ghost-btn workspace-icon share-close" aria-label={t('Close')}><X size={16} aria-hidden="true" /></ModalClose>
    <ScrollFade><div className="share-body" ref={body}>
      <Dialog.Description className="share-about">
        {linked ? t('Only you and people with the link can read this note. It was encrypted on {computer} before it was uploaded, and the shared copy is deleted when the link expires or you stop sharing.', { computer })
          : ended ? expired ? t('This link has expired. Create a new link to share this note again.') : t('This note is no longer shared. Anyone with the old link has lost access.')
          : t('Your note stays on {computer} until you create a link. It’s encrypted here before it’s uploaded, so only you and people with the link can read it. The shared copy is deleted when the link expires or you stop sharing.', { computer })}{' '}
        <a className="text-action" href="https://yogurt.so/sharing" target="_blank" rel="noopener noreferrer">{t('Learn more')}</a>
      </Dialog.Description>
      {view && <SharePreview title={view.title} startedAt={view.startedAt} summary={view.summary} transcript={linked ? shared.transcript : transcript} working={creating && !waiting} />}
    </div></ScrollFade>
    <div className="share-stage" data-linked={!!linked}>
      {!view ? !failed && <p role="status">{t('Loading…')}</p> : creating && !waiting ? <div className="share-working" role="status">
        {phase === 'encrypting' ? t('Encrypting on {computer}…', { computer }) : t('Uploading the encrypted copy…')}<div className="share-bar share-indeterminate"><i /></div>
      </div> : <div className="share-settings">
        {linked && <div className="share-setting-row"><span ref={linkLabel} id="share-link-label" className="inline-flex items-center gap-1.5">{t('Link')}<Tooltip.Root>
          <Tooltip.Trigger render={<span />} tabIndex={0} role="img" data-testid="share-link-info" aria-label={t('Link information')}
            aria-description={t('The shared page updates when you edit or rename this meeting.')} className="share-link-info" delay={180} closeOnClick={false}>
            <Info size={12} aria-hidden="true" />
          </Tooltip.Trigger><Tooltip.Portal><Tooltip.Positioner anchor={linkLabel} align="start" side="top" sideOffset={6} collisionBoundary={body.current?.closest('.app-modal') ?? undefined} collisionPadding={20} className="ask-menu-positioner">
            <Tooltip.Popup role="tooltip" render={(props, { open }) => <div {...props} aria-hidden={!open} inert={!open} />}
              className="rounded-md border border-line bg-float px-2 py-1 text-xs max-w-[var(--available-width)] whitespace-normal text-ink shadow-[var(--shadow)]">{t('The shared page updates when you edit or rename this meeting.')}</Tooltip.Popup>
          </Tooltip.Positioner></Tooltip.Portal>
        </Tooltip.Root></span><Tooltip.Root>
          <Tooltip.Trigger ref={url} data-testid="share-url" aria-label={t('Copy link')} aria-description={t('Click to copy')} className="share-value share-address" delay={180} closeOnClick={false} onClick={() => void run(() => window.yogurt.share.copyLink(id), false, false, 'link')}>
            <Lock size={13} aria-hidden="true" /><span className="share-url-preview" dir="ltr" aria-hidden="true">{view.url ? `yogurt.so/s/${shared.id.slice(0, 6)}…` : t('Unavailable')}</span>
          </Tooltip.Trigger><Tooltip.Portal><Tooltip.Positioner side="top" sideOffset={6} className="ask-menu-positioner">
            <Tooltip.Popup role="tooltip" render={(props, { open }) => <div {...props} aria-hidden={!open} inert={!open} />}
              className="rounded-md border border-line bg-float px-2 py-1 text-xs whitespace-nowrap text-ink shadow-[var(--shadow)]">{copied === 'link' ? t('Copied') : t('Click to copy')}</Tooltip.Popup>
          </Tooltip.Positioner></Tooltip.Portal>
        </Tooltip.Root></div>}
        {(!ended || view.available) && <>
          <div className="share-setting-row"><span className="share-setting-label">{t('Expires')}</span>{expiryControl}</div>
          <div className="share-setting-row"><span className="share-setting-label">{t('Transcript')}</span>
            <Menu.Root modal={false}>
              <Menu.Trigger className="share-row-control" data-testid="share-transcript" aria-label={t('Include transcript')} disabled={busy}>
                <span className="share-value"><span>{(linked ? shared.transcript : transcript) ? t('Included') : t('Not included')}</span><ChevronDown size={13} aria-hidden="true" /></span>
              </Menu.Trigger>
              <Menu.Portal><Menu.Positioner align="end" sideOffset={6} className="ask-menu-positioner"><Menu.Popup aria-label={t('Include transcript')} className="menu-entry workspace-menu">
                <Menu.RadioGroup value={String(linked ? shared.transcript : transcript)} onValueChange={value => {
                  const included = value === 'true'
                  if (linked) void run(() => window.yogurt.share.update(id, { transcript: included }), false, true)
                  else setTranscript(included)
                }}>{[true, false].map(included => <Menu.RadioItem key={String(included)} value={String(included)} label={included ? t('Included') : t('Not included')} disabled={included && !view.available && !shared?.transcript} closeOnClick className="flex items-center justify-between gap-2">
                  {included ? t('Included') : t('Not included')}<Menu.RadioItemIndicator keepMounted className="invisible data-checked:visible"><Check size={13} aria-hidden="true" /></Menu.RadioItemIndicator>
                </Menu.RadioItem>)}</Menu.RadioGroup>
              </Menu.Popup></Menu.Positioner></Menu.Portal>
            </Menu.Root>
          </div>
        </>}
        {linked && !view.available && <p className="share-unavailable">{t('Meeting deleted. This link is still shared until you stop sharing or it expires.')}</p>}
      </div>}
      {(summaryFailed || failed || problem && problem !== 'expired' && problem !== 'busy') && <p role="alert" className="share-error">{summaryFailed ? t("Yogurt couldn't finish the summary.") : failed ? view ? t("Couldn't finish. Your note is still saved here.") : t("Couldn't load this link.") : problemText(problem!)}{' '}
        {!summaryFailed && <button disabled={busy} data-testid="share-retry" className="text-action" onClick={() => {
          if (!view) void load()
          else if (problem === 'clipboard') void run(() => window.yogurt.share.copyLink(id))
          else if (linked) void run(() => window.yogurt.share.retry(id), false, true)
          else void run(() => window.yogurt.share.create(id, { days, transcript }), true)
        }}>{t('Retry')}</button>}</p>}
    </div>
    <footer className="modal-actions share-actions" data-overflow={overflow}>
      {view && !linked && <p className="share-agreement">{tx('By creating a link, you agree to our {terms} and {privacy}.', {
        terms: <a className="text-action" href="https://yogurt.so/terms" target="_blank" rel="noopener noreferrer">{t('Terms')}</a>,
        privacy: <a className="text-action" href="https://yogurt.so/privacy" target="_blank" rel="noopener noreferrer">{t('Privacy Policy')}</a>,
      })}</p>}
      {linked && <Popover.Root open={stopping} onOpenChange={setStopping} modal="trap-focus">
        <Popover.Trigger disabled={busy} className="workspace-button share-stop" data-testid="share-stop">{t('Stop sharing')}</Popover.Trigger>
        <Popover.Portal><Popover.Positioner side="top" align="end" sideOffset={4} collisionPadding={24} className="ask-menu-positioner"><Popover.Popup className="menu-entry notes-download-menu share-stop-confirm" aria-label={t('Stop sharing')} initialFocus={cancelStop}>
          <Popover.Arrow className="share-confirm-arrow" /><p>{t('Anyone with this link loses access.')}</p><div className="share-confirm-actions">
            <Popover.Close ref={cancelStop} className="workspace-button">{t('Cancel')}</Popover.Close><button className="modal-button danger" onClick={() => { setStopping(false); void run(() => window.yogurt.share.stop(id)) }}>{t('Stop sharing')}</button>
          </div>
        </Popover.Popup></Popover.Positioner></Popover.Portal>
      </Popover.Root>}
      <button data-testid="share-action" data-dialog-focus={linked ? '' : undefined} aria-disabled={busy || undefined} aria-busy={busy || undefined} disabled={!view || (linked ? !view.url : !view.available)} className={`workspace-button ${waiting ? '' : 'primary '}share-primary`}
        onClick={() => void run(() => linked ? window.yogurt.share.copyLink(id) : window.yogurt.share.create(id, { days, transcript }), !linked)}>
        {waiting ? <><Loader size={14} aria-hidden="true" />{t('Waiting for the summary…')}</> : busy ? creating ? t('Encrypting…') : t('Saving…') : linked ? <>{copied === 'button' ? <Check size={14} aria-hidden="true" /> : <LinkIcon size={14} aria-hidden="true" />}{copied === 'button' ? t('Copied') : t('Copy link')}</> : ended ? t('Share again') : t('Create link')}
      </button>
    </footer>
    <span className="sr-only" role="status">{waiting ? t('Waiting for the summary…') : copied ? t('Copied') : linked ? t('Encrypted link ready') : ''}</span>
  </Modal>
}
