import { useCallback, useEffect, useState } from 'react'
import { type Dictation, type DictationSettings as Settings } from '../../../shared/dictation'
import { t } from '../../../shared/i18n'
import { ShortcutSetting } from './ShortcutSetting'
import { Check, Copy, Trash2 } from './Icons'
import { Jargon } from './Jargon'
import { SpokenSetting } from './SpokenSetting'
import { SettingsToggle } from './SettingsToggle'
import { TurnOn } from './TurnOn'
import type { Access } from '../../../shared/types'

const mac = () => window.yogurt.platform === 'darwin'

/** When a dictation was made, short: 2:41 PM today, or the date */
function when(at: number): string {
  const d = new Date(at)
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Settings → Dictation: the switch, the shortcut, Mac's permission to paste, and the dictations so far */
export function DictationSettings() {
  const [s, setS] = useState<Settings>()
  const [items, setItems] = useState<Dictation[]>([])
  const [copyError, setCopyError] = useState<string>()
  const [copied, setCopied] = useState<string>()
  /** Mac: call audio access, which muting other apps needs */
  const [callAudio, setCallAudio] = useState<Access>()
  const refresh = useCallback(() => { void window.yogurt.dictation.history().then(setItems) }, [])
  const changeShortcut = useCallback((shortcut: string) => window.yogurt.dictation.set({ shortcut }).then(next => { setS(next); return next }), [])
  const refreshSettings = useCallback(() => {
    void window.yogurt.dictation.settings().then(setS)
    if (mac()) void window.yogurt.permissions.status().then(p => setCallAudio(p.systemAudio), () => {})
  }, [])
  useEffect(() => {
    refreshSettings()
    refresh()
    // Accessibility is switched on in System Settings: the row updates when the person comes back
    window.addEventListener('focus', refreshSettings)
    const off = window.yogurt.dictation.onHistory(refresh)
    const offSettings = window.yogurt.dictation.onSettings(refreshSettings)
    return () => { window.removeEventListener('focus', refreshSettings); off(); offSettings() }
  }, [refresh, refreshSettings])

  if (!s) return null
  if (!s.available) return <div className="settings-group"><div className="settings-row"><p className="settings-description" data-testid="dictation-unavailable">{t('Dictation is not available on Linux.')}</p></div></div>

  const copy = (d: Dictation) => { void window.yogurt.dictation.copy(d.id).then((ok) => { setCopyError(ok ? undefined : d.id); if (!ok) return; setCopied(d.id); setTimeout(() => setCopied((c) => (c === d.id ? undefined : c)), 1500) }) }
  return <>
    <div className="settings-group" data-testid="dictation-settings">
      <div className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label">{t('Type with your voice')}</p>
          <p className="settings-description">{t('Works wherever you can type, with the shortcut below. Speech is processed on this computer.')} {!s.shortcut && t('No shortcut set.')}</p>
        </div>
        <SettingsToggle data-testid="dictation-toggle" role="switch" aria-checked={s.on} aria-label={t('Type with your voice')} className="settings-toggle"
          onClick={() => window.yogurt.dictation.set({ on: !s.on }).then(setS)}>
          <span className="settings-toggle-knob" />
        </SettingsToggle>
      </div>
      <ShortcutSetting kind="dictation" s={s} onChange={changeShortcut} onRefresh={refreshSettings} />
      <div className="settings-row">
        <div className="settings-row-copy"><p className="settings-label" id="dictation-sounds-label">{t('Play sounds')}</p></div>
        <SettingsToggle data-testid="dictation-sounds" disabled={!s.on} role="switch" aria-checked={s.playSounds} aria-labelledby="dictation-sounds-label" className="settings-toggle"
          onClick={() => window.yogurt.dictation.set({ playSounds: !s.playSounds }).then(setS)}>
          <span className="settings-toggle-knob" />
        </SettingsToggle>
      </div>
      {mac() && <div className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label" id="dictation-mute-label">{t('Mute other audio while dictating')}</p>
          <p className="settings-description" id="dictation-mute-description">{!callAudio || callAudio === 'granted'
            ? t("Other apps stay silent until you stop, so a call can't distract you or get into your words.")
            : t('Yogurt needs call audio access to mute other apps. Nothing is recorded.')}</p>
          {/* Yogurt's words first; the Mac's prompt (or System Settings) only from this button, never from a dictation */}
          {s.on && callAudio && callAudio !== 'granted' && <TurnOn kind="systemAudio" status={callAudio} label={t('Turn on call audio')}
            className="text-action" testId="dictation-allow-mute" descriptionId="dictation-mute-description"
            onOn={() => { setCallAudio('granted'); void window.yogurt.dictation.set({ muteOthers: true }).then(setS) }} />}
        </div>
        <SettingsToggle data-testid="dictation-mute" disabled={!s.on || callAudio !== 'granted'} role="switch" aria-checked={s.muteOthers && callAudio === 'granted'}
          aria-labelledby="dictation-mute-label" aria-describedby="dictation-mute-description" className="settings-toggle"
          onClick={() => window.yogurt.dictation.set({ muteOthers: !s.muteOthers }).then(setS)}>
          <span className="settings-toggle-knob" />
        </SettingsToggle>
      </div>}
      <div className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label" id="dictation-paste-label">{t('Paste automatically')}</p>
          <p className="settings-description" id="dictation-paste-description">{mac() && !s.canPaste
            ? t('Allow Accessibility to paste into other apps.') : t("Put your words in the field you're typing in.")}</p>
          {mac() && !s.canPaste && <button className="text-action" disabled={!s.on} data-testid="dictation-allow-paste" onClick={() =>
            window.yogurt.dictation.pasteExplanation(true).then(() => window.yogurt.dictation.allowPaste())
              .then(() => window.yogurt.dictation.settings()).then(setS)
          }>{t('Allow pasting')}</button>}
        </div>
        <SettingsToggle data-testid="dictation-auto-paste" disabled={!s.on} role="switch" aria-checked={s.pasteAutomatically}
          aria-labelledby="dictation-paste-label" aria-describedby="dictation-paste-description" className="settings-toggle"
          onClick={() => window.yogurt.dictation.set({ pasteAutomatically: !s.pasteAutomatically }).then(setS)}>
          <span className="settings-toggle-knob" />
        </SettingsToggle>
      </div>
      <div className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label" id="dictation-restore-label">{t('Restore clipboard')}</p>
          <p className="settings-description" id="dictation-restore-description">{t('After pasting, put back what was on the clipboard.')}</p>
        </div>
        <SettingsToggle data-testid="dictation-restore-clipboard" disabled={!s.on || !s.pasteAutomatically || !s.canPaste} role="switch" aria-checked={s.restoreClipboard}
          aria-labelledby="dictation-restore-label" aria-describedby="dictation-restore-description" className="settings-toggle"
          onClick={() => window.yogurt.dictation.set({ restoreClipboard: !s.restoreClipboard }).then(setS)}>
          <span className="settings-toggle-knob" />
        </SettingsToggle>
      </div>
      {/* shared with meetings, so they stay shown, but greyed out like the rest while dictation is off */}
      <SpokenSetting icon={false} disabled={!s.on} description={t('The same language is used for meeting transcripts.')} />
      <Jargon icon={false} disabled={!s.on} description={t('The same list is used for meeting transcripts.')} />
    </div>

    <div className="dictation-history-head">
      <h2 id="dictation-history-heading" className="settings-section-heading">{t('Recent dictations')}</h2>
      {items.length > 0 && <button className="ghost-btn dictation-clear" data-testid="dictation-clear" onClick={() => { void window.yogurt.dictation.clear().then(setItems) }}>{t('Clear all')}</button>}
    </div>
    <ul className="settings-group dictation-history" aria-labelledby="dictation-history-heading" data-testid="dictation-history">
      {items.length === 0
        ? <li className="settings-row"><p className="settings-description">{t('What you dictate shows up here, so you can copy it again.')}</p></li>
        : items.map((d) => <li className="settings-row settings-row-inline" key={d.id} data-testid="dictation-item">
          <div className="settings-row-copy">
            <p className="dictation-text">{d.text}</p>
            {copyError === d.id && <p role="alert" className="settings-description">{t('Couldn’t copy.')}</p>}
          </div>
          <div className="dictation-actions">
            <time className="dictation-time" dateTime={new Date(d.at).toISOString()}>{when(d.at)}</time>
            <button className="ghost-btn" aria-label={t('Copy')} title={t('Copy')} onClick={() => copy(d)}>{copied === d.id ? <Check size={14} /> : <Copy size={14} />}</button>
            <button className="ghost-btn" aria-label={t('Delete')} title={t('Delete')} onClick={() => { void window.yogurt.dictation.remove(d.id).then(setItems) }}><Trash2 size={14} /></button>
          </div>
        </li>)}
    </ul>
  </>
}
