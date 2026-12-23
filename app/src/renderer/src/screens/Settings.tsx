import { SettingsActions, SettingsDisclosure, SettingsStatus, SettingsSelect } from '../components/SettingsKit'
import { DictationSettings } from '../components/DictationSettings'
import { MicShortcutSetting } from '../components/MicShortcutSetting'
import { RecordingShortcutSetting } from '../components/RecordingShortcutSetting'
import { OpenShortcutSetting } from '../components/OpenShortcutSetting'
import { MeetingReminderSetting } from '../components/MeetingReminderSetting'
import { ModelsSettings } from '../components/ModelsSettings'
import { settingsSections, type SettingsSection } from '../../../shared/routes'
import { MedicalConnections } from '../escriba/MedicalConnections'
import { medicalFeature } from '../../../escriba/sections'
import { TRASH_DAYS } from '../../../shared/trash'
import { sectionFor, sections } from '../settingsSections'
import { BETA_FEATURES } from '../../../shared/beta'
import { ImportSettings } from '../components/GranolaImport'
import { AboutYogurt } from '../components/AboutYogurt'
import { SharedLinks } from './SharedLinks'
import { retryToast, toasts } from '../components/TrashToast'
import { LoadingContent } from '../components/LoadingContent'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, Download, FileText, Folder, Lock, Upload } from '../components/Icons'
import type { RecordingIndicator, AppVisibility, CalendarStatus, AutoExportState, McpStatus, PermissionKind, PermissionStatus, SetupState, Theme, UpdateStatus } from '../../../shared/types'
import { notesDownloadText, notesUpgradeSize } from '../notesSetup'
import { PermissionRow } from '../components/PermissionRow'
import { LOCALES, t } from '../../../shared/i18n'
import { onMac, osWords } from '../keys'
import { applyLanguage } from '../i18n'
import { flushOpenNotes } from '../noteAutosave'
import { Jargon } from '../components/Jargon'
import { SpokenSetting } from '../components/SpokenSetting'
import { rememberedScroll, useScrollMemory } from '../useScrollMemory'
import { MicMenu } from '../components/MicMenu'
import { SettingsToggle } from '../components/SettingsToggle'
import { VoiceModelStatus } from '../components/VoiceModelStatus'
import { CalendarSettings } from '../components/CalendarSettings'
import { PhoneSettings } from '../components/PhoneSettings'
import { supportedKinds } from '../../../shared/platform'
import { Swap, SwapText } from '../components/Swap'
import { earlierStep, savingText, type Earlier } from '../autoExportProgress'

export function NextMeetingSetting({ visible, on, onChange }: { visible: boolean; on: boolean; onChange(on: boolean): void | Promise<void> }) {
  if (!visible) return null
  return <div className="settings-row">
    <div className="settings-row-copy">
      <label htmlFor="settings-next-meeting" className="settings-label">{t('Show the next meeting')}</label>
      <p id="next-meeting-description" className="settings-description">{osWords({
        mac: t('Beside the Yogurt icon in the menu bar.'),
        windows: t('In the tooltip of the Yogurt icon in the notification area.'),
        linux: t('In the tooltip of the Yogurt icon in the tray.'),
      })}</p>
    </div>
    <SettingsToggle id="settings-next-meeting" role="switch" aria-checked={on} aria-describedby="next-meeting-description" onClick={() => onChange(!on)} className="settings-toggle">
      <span className="settings-toggle-knob" />
    </SettingsToggle>
  </div>
}

const THEMES = () => [['system', osWords({ mac: t('Match my Mac'), windows: t('Match Windows'), linux: t('Match my system') })], ['light', t('Light')], ['dark', t('Dark')]] as const
// each computer's own words for starting at login and its icon's place: the menu bar, the notification area, the tray
const loginLabel = () => osWords({ mac: t('Open Yogurt when your Mac starts'), windows: t('Open Yogurt when Windows starts'), linux: t('Open Yogurt when you log in') })
const trayLabel = () => window.yogurt.os === 'win32' ? t('Show Yogurt in the notification area') : t('Show Yogurt in the tray')

const settingsRetried = new EventTarget()

/** A retry repeats the requested value, including after navigation. */
function useSettingSave(actionId: string, refresh: () => void) {
  const [busy, setBusy] = useState(new Set<string>())
  const pending = useRef(new Set<string>())
  const mounted = useRef(true)
  // A toast survives navigation. Refresh the mounted panel if a previous instance retries.
  useEffect(() => {
    mounted.current = true
    settingsRetried.addEventListener(actionId, refresh)
    return () => {
      mounted.current = false
      settingsRetried.removeEventListener(actionId, refresh)
    }
  }, [actionId, refresh])
  const save = async (write: () => Promise<void>, retryId = actionId, retry = false) => {
    const id = retryId + '-error'
    if (pending.current.has(id)) return
    pending.current.add(id)
    setBusy(new Set(pending.current))
    toasts.close(id)
    try {
      await write()
      if (retry && !mounted.current) settingsRetried.dispatchEvent(new Event(actionId))
    }
    catch { retryToast(id, t("Couldn't save your changes"), retryId, () => save(write, retryId, true)) }
    finally {
      pending.current.delete(id)
      setBusy(new Set(pending.current))
    }
  }
  return { save, busy: (id: string) => busy.has(id + '-error') }
}

export function Settings({ revision = 0, indexing = false, focus, shortcuts }: { revision?: number; indexing?: boolean; focus?: string; shortcuts?(): void }) {
  const section = sectionFor(focus)
  const [perms, setPerms] = useState<PermissionStatus>()
  const [calendar, setCalendar] = useState<CalendarStatus>()
  const [prefs, setPrefs] = useState<Awaited<ReturnType<typeof window.yogurt.settings.get>>>()
  // The deep link takes focus after the loading mask lifts and scroll restoration finishes.
  const [storageReady, setStorageReady] = useState(false)
  const [name, setName] = useState('')
  const scrollKey = 'settings/' + (focus ?? 'general')
  const scroll = useScrollMemory<HTMLDivElement>(scrollKey, !!prefs && !!perms)
  useLayoutEffect(() => { if (scroll.current && rememberedScroll(scrollKey) === undefined) scroll.current.scrollTop = 0 }, [scrollKey])
  useEffect(() => { void window.yogurt.settings.get().then(setPrefs) }, [revision])
  const reload = useCallback(() => {
    void window.yogurt.permissions.status().then(setPerms)
    void window.yogurt.calendar.list().then(result => setCalendar(result.status === 'granted' && !result.calendars.some(c => c.enabled) ? 'notDetermined' : result.status), () => setCalendar('error'))
  }, [])
  useEffect(() => window.yogurt.calendar.onChange(reload), [reload])
  useEffect(() => {
    reload()
    void window.yogurt.settings.get().then((p) => { setPrefs(p); setName(p.myName) })
    // back from System Settings: show what changed there
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])
  useEffect(() => window.yogurt.settings.onNotchAvailable(available => {
    setPrefs(p => p && { ...p, notchAvailable: available })
  }), [])
  const refreshGeneral = useCallback(() => {
    void window.yogurt.settings.get().then(p => { setPrefs(p); setName(p.myName) })
  }, [])
  const general = useSettingSave('settings-save-retry', refreshGeneral)
  const theme = (v: Theme) => general.save(async () => {
    await window.yogurt.settings.setTheme(v)
    setPrefs(p => p && { ...p, theme: v })
  }, 'settings-theme-retry')
  /** saved when they leave the field or press Return; blank goes back to the Mac's name */
  const saveName = () => {
    if (!prefs) return
    const clean = name.replace(/\s+/g, ' ').trim()
    const next = clean || prefs.macName
    if (next === prefs.myName) { setName(next); return }
    return general.save(async () => {
      await window.yogurt.settings.setName(clean)
      setName(next); setPrefs(p => p && { ...p, myName: next })
    }, 'settings-name-retry')
  }
  const login = () => {
    if (!prefs) return
    const on = !prefs.openAtLogin
    return general.save(async () => { await window.yogurt.settings.setOpenAtLogin(on); setPrefs(p => p && { ...p, openAtLogin: on }) }, 'settings-login-retry')
  }
  const autoStop = () => {
    if (!prefs) return
    const on = !prefs.stopWhenCallEnds
    return general.save(async () => { await window.yogurt.settings.setStopWhenCallEnds(on); setPrefs(p => p && { ...p, stopWhenCallEnds: on }) }, 'settings-auto-stop-retry')
  }
  const menuBar = () => {
    if (!prefs) return
    const on = !prefs.showInMenuBar
    return general.save(async () => {
      await window.yogurt.settings.setShowInMenuBar(on)
      setPrefs(p => p && { ...p, showInMenuBar: on })
    }, 'settings-menu-bar-retry')
  }
  const visibility = async (choice: AppVisibility) => {
    await window.yogurt.settings.setAppVisibility(choice)
    setPrefs(await window.yogurt.settings.get())
  }

  const permissions = (kinds: PermissionKind[], heading = t('What Yogurt can use')) => {
    const supported = supportedKinds(window.yogurt.capabilities).filter(k => kinds.includes(k))
    return supported.length > 0 && <>
      <h2 className="settings-section-heading">{heading}</h2>
      <LoadingContent pending={!perms}><ul className="settings-group">
        {supported.map(k => <PermissionRow key={k} kind={k} status={perms?.[k]} onAsk={() => void window.yogurt.permissions.request(k).then(reload)} />)}
      </ul></LoadingContent>
    </>
  }
  const detectionOff = prefs?.detectMeetingsAutomatically === false
  const transcriptionTiming = prefs?.transcriptionTiming ?? 'live'
  const summaryTiming = prefs?.summaryTiming ?? 'after-call'
  const transcriptionDescription = transcriptionTiming === 'live' ? t('Yogurt transcribes while you record.') : transcriptionTiming === 'after-call' ? t('Yogurt transcribes after you stop recording.') : t('You can transcribe each call when you are ready.')
  const summaryDescription = summaryTiming === 'after-call' ? t('Yogurt writes a summary when the transcript is ready.') : t('You can generate each summary when you are ready.')
  const detectionOffText = t('Automatic meeting detection is off.')
  const heading = useRef<HTMLHeadingElement>(null)
  const previousPage = useRef(focus)
  useEffect(() => {
    if (previousPage.current !== focus && focus !== 'recordings' && focus !== 'calendar') heading.current?.focus({ preventScroll: true })
    previousPage.current = focus
  }, [focus])

  // While filtering, index the same localized rows and platform-specific controls the person can open.
  const page = (id: SettingsSection, content: () => ReactNode) => (id === section || indexing && settingsSections.includes(id)) && (
    <div key={id} hidden={id !== section} className="settings-content" data-settings-section={id} data-testid={`settings-page-${id}`}>
      <h2 className="settings-heading" ref={id === section ? heading : undefined} tabIndex={-1}>{sections[id].label()}</h2>
      {content()}
    </div>
  )

  return (
    <main data-testid="settings" className="settings-screen">
      {section === 'shared-links' && <SharedLinks headingRef={heading} />}
      <div className="settings-scroll" ref={scroll} hidden={section === 'shared-links'}>
        {page('general', () => <>
          <div className="settings-group"><LoadingContent pending={!prefs} testId="settings-loading">
            <div className="settings-row">
              <label htmlFor="settings-theme" data-settings-keywords={[t('Light theme'), t('Dark theme')].join(' ')} className="settings-label settings-row-copy">{t('Appearance')}</label>
              <SettingsSelect id="settings-theme" data-testid="settings-theme" value={prefs?.theme ?? 'system'} disabled={!prefs || general.busy('settings-theme-retry')}
                  onValueChange={value => theme(value as Theme)} items={THEMES().map(([value, label]) => ({ value, label }))} />
            </div>
            <AppLanguage language={prefs?.language ?? ''} systemLocale={prefs?.systemLocale} onChange={value => {
              void window.yogurt.settings.setLanguage(value).then(locale => {
                setPrefs(p => p && { ...p, language: value, locale })
                applyLanguage(locale)
              })
            }} />
            <div className="settings-row">
              <div className="settings-row-copy">
                <p className="settings-label">{loginLabel()}</p>
                <p className="settings-description">{t('Closing the window keeps Yogurt running.')}</p>
              </div>
              <SettingsToggle data-testid="login-toggle" disabled={!prefs} role="switch" aria-checked={!!prefs?.openAtLogin} aria-label={loginLabel()} onClick={login}
                className="settings-toggle">
                <span className="settings-toggle-knob" />
              </SettingsToggle>
            </div>
            {onMac() ? <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="settings-visibility" className="settings-label">{t('Show Yogurt in')}</label>
                {prefs?.appVisibility === 'none' && <p id="settings-visibility-description" data-testid="settings-visibility-description" className="settings-description">
                  {t('To bring Yogurt back, open it from Spotlight or Applications, or use the Open Yogurt shortcut in Recording & notes. To quit, press ⌘Q in its window.')}</p>}
              </div>
              <SettingsSelect id="settings-visibility" data-testid="settings-visibility" value={prefs?.appVisibility ?? 'both'} disabled={!prefs}
                  aria-describedby={prefs?.appVisibility === 'none' ? 'settings-visibility-description' : undefined}
                  onValueChange={value => void visibility(value as AppVisibility)} items={[{ value: 'both', label: t('Menu bar and Dock') }, { value: 'menu-bar', label: t('Menu bar only') }, { value: 'dock', label: t('Dock only') }, { value: 'none', label: t('Neither') }]} />
            </div> : <div className="settings-row">
              <p className="settings-label settings-row-copy truncate">{trayLabel()}</p>
              <SettingsToggle data-testid="menu-bar-toggle" role="switch" aria-checked={!!prefs?.showInMenuBar} aria-label={trayLabel()} onClick={menuBar}
                className="settings-toggle"><span className="settings-toggle-knob" /></SettingsToggle>
            </div>}
            <NextMeetingSetting visible={window.yogurt.capabilities.calendar && !!prefs?.showInMenuBar} on={prefs?.showNextMeeting ?? true} onChange={on => general.save(async () => {
              await window.yogurt.settings.setShowNextMeeting(on)
              setPrefs(p => p && { ...p, showNextMeeting: on })
            }, 'settings-next-meeting-retry')} />
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="recording-indicator" className="settings-label">{t('Background recording indicator')}</label>
                <p id="recording-indicator-description" className="settings-description">
                  {osWords({
                    mac: prefs?.appVisibility === 'menu-bar' || prefs?.appVisibility === 'none' ? t('Appears while you record with Yogurt in the background.') : t('When off, the Dock icon shows you’re recording.'),
                    windows: t('When off, the taskbar icon shows you’re recording.'),
                    linux: t('Appears while you record with Yogurt in the background.'),
                  })}
                  {onMac() && (prefs?.notchAvailable || prefs?.recordingIndicator === 'notch') && ` ${t('The Notch option uses your MacBook’s built-in screen.')}`}
                </p>
              </div>
              <SettingsSelect id="recording-indicator" data-testid="recording-indicator" aria-describedby="recording-indicator-description"
                  value={prefs?.recordingIndicator === 'notch' && !prefs.notchAvailable ? 'pill' : prefs?.recordingIndicator ?? 'pill'}
                  disabled={!prefs || general.busy('recording-indicator-retry')} onValueChange={next => {
                    const value = next as RecordingIndicator
                    void general.save(async () => {
                      await window.yogurt.settings.setRecordingIndicator(value)
                      setPrefs(await window.yogurt.settings.get())
                    }, 'recording-indicator-retry')
                  }} items={[{ value: 'pill', label: t('Pill') }, ...(onMac() && prefs?.notchAvailable ? [{ value: 'notch', label: t('Notch') }] : []), { value: 'off', label: t('Off') }]} />
            </div>
            {/* Linux has no way to keep a window out of a capture */}
            {(window.yogurt.platform === 'darwin' || window.yogurt.platform === 'win32') && <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="hide-when-sharing" className="settings-label">{t('Hide Yogurt from screen shares during calls')}</label>
                <p id="hide-when-sharing-description" className="settings-description">{osWords({
                  mac: t('Works while a call app is using your mic or Yogurt is recording. The menu bar icon hides then too. Screenshots and screen recordings outside calls still show Yogurt.'),
                  other: t('Works while a call app is using your mic or Yogurt is recording. The notification area icon hides then too. Screenshots and screen recordings outside calls still show Yogurt.'),
                })}</p>
              </div>
              <SettingsToggle id="hide-when-sharing" data-testid="hide-when-sharing-toggle" role="switch" aria-checked={!!prefs?.hideWhenSharing} aria-describedby="hide-when-sharing-description"
                disabled={!prefs} className="settings-toggle" onClick={() => {
                  if (!prefs) return
                  const on = !prefs.hideWhenSharing
                  return general.save(async () => {
                    await window.yogurt.settings.setHideWhenSharing(on)
                    setPrefs(p => p && { ...p, hideWhenSharing: on })
                  }, 'hide-when-sharing-retry')
                }}><span className="settings-toggle-knob" /></SettingsToggle>
            </div>}
          </LoadingContent>
            <SettingsDisclosure data-testid="settings-shortcuts" onClick={shortcuts}>
              <span className="settings-label settings-row-copy">{t('Keyboard shortcuts')}</span>
            </SettingsDisclosure>
          </div>
          <Updates />
          <AboutYogurt />
          {!window.escriba && <p className="settings-description settings-legal">
            <a data-settings-item className="text-action" href="https://yogurt.so/terms" target="_blank" rel="noopener noreferrer">{t('Terms of Service')}</a>
            <a data-settings-item className="text-action" href="https://yogurt.so/privacy" target="_blank" rel="noopener noreferrer">{t('Privacy Policy')}</a>
          </p>}
        </>)}
        {page('recording', () => <>
          <div className="settings-group"><LoadingContent pending={!prefs} testId="settings-loading">
            <div className="settings-row">
              <span className="settings-label settings-row-copy">{t('Microphone')}</span>
              <MicMenu recording={false} placement="below" />
            </div>
            <MicShortcutSetting />
            {!window.escriba && <div className="settings-row" data-testid="settings-speakers-apart">
              <div className="settings-row-copy">
                <label htmlFor="speakers-apart" className="settings-label">{t('Tell speakers apart')}</label>
                <p id="speakers-apart-description" className="settings-description">{t('For in-person meetings recorded on one microphone. After the meeting, Yogurt tells people apart by their voices and labels them.')}</p>
                {prefs?.tellSpeakersApart && <VoiceModelStatus />}
              </div>
              <SettingsToggle id="speakers-apart" data-testid="settings-speakers-apart-toggle" role="switch" aria-checked={!!prefs?.tellSpeakersApart} aria-describedby="speakers-apart-description"
                disabled={!prefs} className="settings-toggle" onClick={() => {
                  if (!prefs) return
                  const on = !prefs.tellSpeakersApart
                  return general.save(async () => {
                    await window.yogurt.settings.setSpeakersApart(on)
                    setPrefs(p => p && { ...p, tellSpeakersApart: on })
                  }, 'speakers-apart-retry')
                }}><span className="settings-toggle-knob" /></SettingsToggle>
            </div>}
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="settings-transcription-timing" className="settings-label" data-settings-keywords={t('Battery, live transcript')}>{t('Transcribe')}</label>
                <p id="transcription-timing-description" className="settings-description">{transcriptionDescription}</p>
              </div>
              <SettingsSelect id="settings-transcription-timing" data-testid="settings-transcription-timing" aria-describedby="transcription-timing-description" value={transcriptionTiming} disabled={!prefs || general.busy('transcription-timing-retry')} onValueChange={next => {
                  const value = next as typeof transcriptionTiming
                  void general.save(async () => { await window.yogurt.settings.setTranscriptionTiming(value); setPrefs(p => p && { ...p, transcriptionTiming: value, liveTranscript: value === 'live' }) }, 'transcription-timing-retry')
                }} items={[{ value: 'live', label: t('During the call') }, { value: 'after-call', label: t('After the call') }, { value: 'manual', label: t('Manually') }]} />
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="settings-summary-timing" className="settings-label">{t('Summary')}</label>
                <p id="summary-timing-description" className="settings-description">{summaryDescription}</p>
              </div>
              <SettingsSelect id="settings-summary-timing" data-testid="settings-summary-timing" aria-describedby="summary-timing-description" value={summaryTiming} disabled={!prefs || general.busy('summary-timing-retry')} onValueChange={next => {
                  const value = next as typeof summaryTiming
                  void general.save(async () => { await window.yogurt.settings.setSummaryTiming(value); setPrefs(p => p && { ...p, summaryTiming: value }) }, 'summary-timing-retry')
                }} items={[{ value: 'after-call', label: t('After the call') }, { value: 'manual', label: t('Manually') }]} />
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <p className="settings-label" data-settings-keywords={detectionOffText}>{t('Stop recording when the call ends')}</p>
                <p id="auto-stop-description" className="settings-description">{detectionOff ? t('Turn on Meeting reminders in Notifications to use this.') : t('Automatically end the recording a few seconds after you hang up.')}</p>
              </div>
              <SettingsToggle data-testid="autostop-toggle" aria-describedby="auto-stop-description" disabled={!prefs || detectionOff} role="switch" aria-checked={!!prefs?.stopWhenCallEnds} aria-label={t('Stop recording when the call ends')} onClick={autoStop}
                className="settings-toggle">
                <span className="settings-toggle-knob" />
              </SettingsToggle>
            </div>
            <RecordingShortcutSetting />
            <OpenShortcutSetting />
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="settings-name" className="settings-label">{t('Your name')}</label>
                <p className="settings-description">{t('Helps Yogurt tell which speaker is you and spell your name right.')}</p>
              </div>
              <input id="settings-name" data-testid="settings-name" disabled={general.busy('settings-name-retry')} value={name} maxLength={80} autoComplete="name" spellCheck={false}
                onChange={(e) => setName(e.target.value)} onBlur={saveName} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                className="settings-name-field" />
            </div>
          </LoadingContent></div>
          {permissions(['mic', 'systemAudio', 'accessibility'])}
          <h2 className="settings-section-heading">{t('Language')}</h2>
          <div data-testid="settings-language" className="settings-group">
            <SummaryLanguage />
            <SpokenSetting />
            <Jargon />
          </div>
          <h2 className="settings-section-heading">{t('Summary')}</h2>
          <div className="settings-group">
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="recording-credit" className="settings-label">{t('Add “{credit}”', { credit: t('Recorded with {app}', { app: 'Yogurt' }) })}</label>
                <p id="recording-credit-description" className="settings-description">{t('On copied summaries and downloaded copies.')}</p>
              </div>
              <SettingsToggle id="recording-credit" role="switch" aria-checked={prefs?.includeRecordingCredit ?? true} aria-describedby="recording-credit-description"
                disabled={!prefs} className="settings-toggle" onClick={() => {
                  if (!prefs) return
                  const on = !prefs.includeRecordingCredit
                  return general.save(async () => {
                    await window.yogurt.settings.setIncludeRecordingCredit(on)
                    setPrefs(p => p && { ...p, includeRecordingCredit: on })
                  }, 'recording-credit-retry')
                }}><span className="settings-toggle-knob" /></SettingsToggle>
            </div>
            <NotesModel reveal={focus === 'notes-model'} />
          </div>
        </>)}
        {page('notifications', () => <>
          <div className="settings-group"><LoadingContent pending={!prefs} testId="settings-loading">
            <MeetingReminderSetting value={prefs?.meetingReminders ?? (detectionOff ? 'off' : 'on-call')} disabled={!prefs || general.busy('detect-meetings-retry')}
              calendar={calendar} onConnect={() => window.yogurt.nav.go('/settings/calendar')} onChange={value => { void general.save(async () => {
                await window.yogurt.settings.setMeetingReminders(value)
                reload()
                setPrefs(p => p && { ...p, meetingReminders: value, detectMeetingsAutomatically: value !== 'off' })
              }, 'detect-meetings-retry') }} />
            <div className="settings-row">
              <div className="settings-row-copy">
                <p className="settings-label">{t('Remind me to tell others I’m recording')}</p>
                <p className="settings-description">{t('Show a brief reminder when recording starts.')}</p>
              </div>
              <SettingsToggle data-testid="recording-reminder-toggle" disabled={!prefs} role="switch" aria-checked={!!prefs?.recordingReminder} aria-label={t('Remind me to tell others I’m recording')}
                onClick={() => { if (!prefs) return; const on = !prefs.recordingReminder; return general.save(async () => { await window.yogurt.settings.setRecordingReminder(on); setPrefs(p => p && { ...p, recordingReminder: on }) }, 'recording-reminder-retry') }}
                className="settings-toggle"><span className="settings-toggle-knob" /></SettingsToggle>
            </div>
          </LoadingContent></div>
          {permissions(['notifications'], t('System notifications'))}
        </>)}
        {page('dictation', () => <DictationSettings />)}
        {page('connections', () => <>
          {window.yogurt.capabilities.calendar && <CalendarSettings connect={focus === 'calendar'} access={perms?.calendar} onAccessChanged={reload} />}
          <MedicalConnections />
          {medicalFeature('mcp') && <AiApps />}

          {onMac() && medicalFeature('companion') && <PhoneSettings />}
        </>)}
        {page('import', () => <ImportSettings />)}
        {page('storage', () => <>
          <div className="settings-group"><LoadingContent pending={!prefs} testId="settings-loading" onReady={() => setStorageReady(true)}>
            <RecordingSetting reveal={focus === 'recordings' && storageReady && !!perms} on={prefs?.keepRecordings ?? true} disabled={!prefs} onChange={async on => {
              await window.yogurt.settings.setKeepRecordings(on)
              setPrefs(p => p && { ...p, keepRecordings: on })
            }} />
          </LoadingContent></div>
          <ModelsSettings />
          <Backup onImported={() => { void window.yogurt.settings.get().then(setPrefs) }} />
          <p className="settings-privacy">{t("Meetings you remove stay in the Trash for {count} days, then they're deleted for good.", { count: TRASH_DAYS })}</p>
          <p className="settings-privacy"><Lock size={12} aria-hidden="true" />{t('Yogurt stores your meetings, notes and audio on this computer.')}</p>
        </>)}
        {page('beta', () => <>
          <p data-testid="settings-beta-intro" className="settings-description settings-beta-intro">{t('Try things we’re still working on. They may change or have rough edges.')}</p>
          <div className="settings-group"><LoadingContent pending={!prefs} testId="settings-loading">
            {BETA_FEATURES.map(({ key, title, description }) => {
              const on = !!prefs?.beta?.[key]
              return (
                <div key={key} className="settings-row" data-testid={`settings-beta-${key}`}>
                  <div className="settings-row-copy">
                    <label htmlFor={`beta-${key}`} className="settings-label">{t(title)}</label>
                    <p id={`beta-${key}-description`} className="settings-description">{t(description)}</p>
                  </div>
                  <SettingsToggle id={`beta-${key}`} data-testid={`settings-beta-${key}-toggle`} role="switch" aria-checked={on} aria-describedby={`beta-${key}-description`}
                    disabled={!prefs} className="settings-toggle" onClick={() => {
                      if (!prefs) return
                      return general.save(async () => {
                        await window.yogurt.settings.setBeta(key, !on)
                        setPrefs(p => p && { ...p, beta: { ...p.beta, [key]: !on } })
                      }, `beta-${key}-retry`)
                    }}><span className="settings-toggle-knob" /></SettingsToggle>
                </div>
              )
            })}
          </LoadingContent></div>
        </>)}
      </div>
    </main>
  )
}

function NotesModel({ reveal = false }: { reveal?: boolean }) {
  const [setup, setSetup] = useState<SetupState>()
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => { if (reveal && setup?.notesUpgradeBytes) row.current?.scrollIntoView({ block: 'center', behavior: 'instant' }) }, [reveal, setup?.notesUpgradeBytes])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = false, active = true
    const off = window.yogurt.setup.onState(state => { current = true; setSetup(state) })
    void window.yogurt.setup.state().then(state => { if (active && !current) setSetup(state) })
    return () => { active = false; off() }
  }, [])
  if (!setup?.notesUpgradeBytes) return null
  const downloading = setup.notesUpgradePending || setup.notesUpgradeDownloading
  const act = async () => {
    setBusy(true); setFailed(false)
    try {
      if (setup.notesUpgradeInstalled) await window.yogurt.setup.removeUpgrade()
      else if (downloading) await window.yogurt.setup.skipUpgrade()
      else await window.yogurt.setup.downloadUpgrade()
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return <div ref={row} className="settings-row" data-testid="settings-notes-model">
    <div className="settings-row-copy">
      <p className="settings-label">{t('Better notes model')}</p>
      <p className="settings-description">{setup.notesRestoreFraction !== undefined
        ? t('Getting the smaller model · {progress}', { progress: notesDownloadText(setup).detail })
        : downloading ? notesDownloadText(setup).detail : setup.notesUpgradeInstalled
        ? t('Removing this model restores the smaller one.')
        : t("More detailed, accurate notes. Replaces the current model, so you don't keep both.")}</p>
      {setup.notesRestoreFraction !== undefined && <p className="settings-description">{t('The larger model keeps running summaries and Ask until then, and is removed after.')}</p>}
      {setup.notesUpgradeError && <p className="settings-description">{setup.notesUpgradeError}</p>}
      {failed && <p role="alert" className="settings-description">{t("Yogurt couldn't change the notes model.")}</p>}
    </div>
    <button data-testid="settings-notes-model-action" className="workspace-button settings-action" aria-busy={busy || setup.notesUpgradeChanging} disabled={busy || setup.notesUpgradeChanging} onClick={() => void act()}>
      {setup.notesUpgradeInstalled ? (busy || setup.notesUpgradeChanging ? t('Removing…') : t('Remove')) : downloading ? t('Skip') : t('Download ({size} GB)', { size: notesUpgradeSize(setup.notesUpgradeBytes) })}
    </button>
  </div>
}

/** Settings → Language: the interface's language, the Mac's unless one is picked. It changes at once, in every window */
function AppLanguage({ language, systemLocale, onChange }: { language: string; systemLocale?: string; onChange(value: string): void }) {
  const system = LOCALES.find(l => l.id === systemLocale)?.name ?? 'English'
  return (
    <div className="settings-row">
      <div className="settings-row-copy">
        <label htmlFor="settings-app-language" className="settings-label">{t('App language')}</label>
        <p className="settings-description">{t("This changes the language of Yogurt's menus and buttons.")}</p>
      </div>
      <SettingsSelect id="settings-app-language" data-testid="settings-app-language" value={language} onValueChange={onChange} items={[{ value: '', label: t('System language ({name})', { name: system }) }, ...LOCALES.map(l => ({ value: l.id, label: l.name, lang: l.id }))]} />
    </div>
  )
}

function SummaryLanguage() {
  const [language, setLanguage] = useState<string>()
  useEffect(() => { void window.yogurt.settings.get().then((s) => setLanguage(s.summaryLanguage)) }, [])
  const pick = (value: string) => {
    setLanguage(value)
    void window.yogurt.settings.setSummaryLanguage(value)
  }
  return (
    <LoadingContent pending={language === undefined}><div className="settings-row">
      <span className="settings-permission-icon"><FileText size={17} aria-hidden="true" /></span>
      <div className="settings-row-copy">
        <label htmlFor="settings-summary-language" className="settings-label">{t('Summary language')}</label>
        <p id="settings-summary-language-description" className="settings-description">{t('Used for new summaries and when you write them again.')}</p>
      </div>
      <SettingsSelect id="settings-summary-language" data-testid="settings-summary-language" aria-describedby="settings-summary-language-description" value={language ?? ''} disabled={language === undefined} onValueChange={pick} items={[{ value: '', label: t('Same as the meeting') }, ...LOCALES.map(l => ({ value: l.id, label: l.name, lang: l.id }))]} />
    </div></LoadingContent>
  )
}

type Said = { kind: 'exported'; count: number } | { kind: 'imported'; added: number; skipped: number } | { kind: 'error'; text: string; meetingId?: string }

/** every meeting to one file, and back: for a new Mac or after reinstalling */
function Backup({ onImported }: { onImported(): void }) {
  const [recording, setRecording] = useState(false)
  const [busy, setBusy] = useState<'export' | 'import' | null>(null)
  const [said, setSaid] = useState<Said | null>(null)
  useEffect(() => {
    const check = () => void window.yogurt.backup.status().then((s) => setRecording(s.recording))
    check()
    return window.yogurt.meetings.onChange(check)
  }, [])
  const exportAll = async () => {
    setBusy('export'); setSaid(null)
    // A failed navigation handoff may still be retained by the renderer rather than main.
    if (!await flushOpenNotes().catch(() => false)) {
      setBusy(null); setSaid({ kind: 'error', text: t("Couldn't save your latest changes. Return to your note.") }); return
    }
    const r = await window.yogurt.backup.export().catch(() => ({ ok: false, error: 'failed' } as const)).finally(() => setBusy(null))
    if (r.ok) setSaid({ kind: 'exported', count: r.meetings })
    else if (r.error === 'failed') setSaid({ kind: 'error', text: t("Couldn't save the backup. Pick another place.") })
    else if (r.error === 'unsaved') setSaid({ kind: 'error', text: t("Save your latest note changes before exporting a backup."), meetingId: r.meetingId })
  }
  const importAll = async () => {
    setBusy('import'); setSaid(null)
    const r = await window.yogurt.backup.import().catch(() => ({ ok: false, error: 'failed' } as const)).finally(() => setBusy(null))
    if (r.ok) { onImported(); setSaid({ kind: 'imported', added: r.added, skipped: r.skipped }); return }
    const text = {
      cancelled: '', recording: t('You can import once the recording stops.'),
      newer: t('This backup is from a newer Yogurt. Update Yogurt.'),
      invalid: t("That file isn't a Yogurt backup."),
      failed: t("Couldn't import that backup."),
    }[r.error]
    if (text) setSaid({ kind: 'error', text })
  }
  const pill = 'workspace-button'
  return (
    <>
      <h2 className="settings-section-heading">{t('Backup')}</h2>
      <div data-testid="backup" className="settings-group settings-backup">
        <p className="settings-description">{t('You can back up meetings, notes, transcripts and saved audio in one file.')}</p>
        <SettingsActions>
          <button data-testid="backup-export" disabled={!!busy} onClick={() => void exportAll()} className={pill}>
            <Download size={14} aria-hidden="true" className="text-muted" />{busy === 'export' ? t('Exporting…') : t('Export backup')}
          </button>
          <button data-testid="backup-import" disabled={!!busy || recording} onClick={() => void importAll()} className={pill}>
            <Upload size={14} aria-hidden="true" className="text-muted" />{busy === 'import' ? t('Importing…') : t('Import notes')}
          </button>
          {recording && <span data-testid="backup-wait" className="settings-description">{t('You can import once the recording stops.')}</span>}
        </SettingsActions>
        <div aria-live="polite">
          {said && (
            <SettingsStatus data-testid="backup-said" data-kind={said.kind} className={` ${said.kind === 'error' ? 'text-danger' : 'text-ink'}`}>
              {said.kind === 'exported' && <>
                <span className="flex items-center gap-1.5"><Check size={14} aria-hidden="true" className="text-muted" />{t('Exported {count} meetings', { count: said.count })}</span>
                <button data-testid="backup-show" onClick={() => window.yogurt.backup.show()} className="ghost-btn">{osWords({ mac: t('Show in Finder'), windows: t('Show in File Explorer'), linux: t('Show in Files') })}</button>
              </>}
              {said.kind === 'imported' && <span className="flex items-center gap-1.5"><Check size={14} aria-hidden="true" className="text-muted" />
                {said.added ? t('Added {count} meetings.', { count: said.added }) : t('Nothing new in this backup.')}
                {said.skipped > 0 && ' ' + t('{count} were already here.', { count: said.skipped })}</span>}
              {said.kind === 'error' && <>{said.text}{said.meetingId && <button data-testid="backup-open-note" className="ghost-btn" onClick={() => window.yogurt.nav.go(`/note/${said.meetingId}`)}>{t('Open note')}</button>}</>}
            </SettingsStatus>
          )}
        </div>
      </div>
      {medicalFeature('autoExport') && <AutoExport />}
    </>
  )
}

/** a copy of each meeting in a folder of the person's (Obsidian, Dropbox, Google Drive), kept up to date by main */
function AutoExport() {
  const [s, setS] = useState<AutoExportState>()
  const [busy, setBusy] = useState(false)
  const [earlier, setEarlier] = useState<Earlier>(null)
  useEffect(() => {
    void window.yogurt.autoExport.get().then(setS)
    const offState = window.yogurt.autoExport.onState(setS)
    const offProgress = window.yogurt.autoExport.onProgress((progress) => setEarlier((s) => earlierStep(s, { progress })))
    return () => { offState(); offProgress() }
  }, [])
  const act = async (f: () => Promise<AutoExportState>) => {
    setBusy(true)
    try { setS(await f()) } catch (e) { console.warn('auto export setting failed', e) } finally { setBusy(false) }
  }
  const answer = async (save: boolean) => {
    setS((p) => p && { ...p, offerEarlier: false })
    if (save) setEarlier((s) => earlierStep(s, { start: true }))
    const r = await window.yogurt.autoExport.earlier(save).catch(() => ({ saved: 0, failed: true }))
    setEarlier((s) => earlierStep(s, { finished: save && !r.failed }))
  }
  const label = t('Save a copy of each meeting to a folder')
  const audioLabel = t('Save audio recordings')
  return (
    <LoadingContent pending={!s} testId="auto-export-loading"><div data-testid="auto-export" className="settings-group mt-3">
      <div className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label" data-settings-keywords={t('Each meeting is saved as a Markdown file and kept up to date. Works with Obsidian, Dropbox and Google Drive.')}>{label}</p>
          <p id="auto-export-description" className="settings-description">{t('Each meeting is saved as a text file and kept up to date. Works with Obsidian, Dropbox and Google Drive.')}</p>
        </div>
        <SettingsToggle data-testid="auto-export-toggle" role="switch" aria-checked={!!s?.on} aria-label={label} aria-describedby="auto-export-description" disabled={!s || busy}
          onClick={() => { if (s) return act(() => window.yogurt.autoExport.set(!s.on)) }} className="settings-toggle"><span className="settings-toggle-knob" /></SettingsToggle>
      </div>
      {s?.on && s.folder && <div data-testid="auto-export-folder-row" className="settings-row settings-row-inline">
        <span className="settings-permission-icon"><Folder size={17} aria-hidden="true" /></span>
        <div className="settings-row-copy">
          {/* cut at the start, so the folder's own name always shows */}
          <p data-testid="auto-export-folder" title={s.folder} className="settings-label settings-path"><bdi dir="ltr">{s.folder}</bdi></p>
          {s.failed && <p data-testid="auto-export-failed" role="alert" className="settings-description text-danger">{t("Couldn't save to this folder. Choose another.")}</p>}
        </div>
        <div className="settings-row-actions">
          <button data-testid="auto-export-open" onClick={() => void window.yogurt.autoExport.open()} className="workspace-button settings-action">{t('Open folder')}</button>
          <button data-testid="auto-export-change" disabled={busy} onClick={() => void act(() => window.yogurt.autoExport.choose())} className="workspace-button settings-action">{t('Change')}</button>
        </div>
      </div>}
      {s?.on && s.folder && <div data-testid="auto-export-audio-row" className="settings-row">
        <div className="settings-row-copy">
          <p className="settings-label">{audioLabel}</p>
        </div>
        <SettingsToggle data-testid="auto-export-audio-toggle" role="switch" aria-checked={s.audio} aria-label={audioLabel} disabled={busy}
          onClick={() => act(() => window.yogurt.autoExport.audio(!s.audio))} className="settings-toggle"><span className="settings-toggle-knob" /></SettingsToggle>
      </div>}
      {s?.on && s.folder && !s.failed && s.offerEarlier && <div data-testid="auto-export-earlier" className="settings-row settings-row-inline">
        <div className="settings-row-copy"><p className="settings-label">{t('Save earlier meetings')}</p></div>
        <div className="settings-row-actions">
          <button data-testid="auto-export-earlier-skip" onClick={() => void answer(false)} className="ghost-btn settings-action">{t('Not now')}</button>
          <button data-testid="auto-export-earlier-save" onClick={() => void answer(true)} className="workspace-button settings-action primary">{t('Save')}</button>
        </div>
      </div>}
      {s?.on && s.folder && !s.failed && !s.offerEarlier && earlier && <div className="settings-row settings-row-inline">
        <SettingsStatus data-testid="auto-export-earlier-status">
          {earlier === 'done' ? <><Check size={14} aria-hidden="true" />{t('Earlier meetings saved.')}</> : savingText(earlier)}
        </SettingsStatus>
      </div>}
    </div></LoadingContent>
  )
}

/** AI apps on this Mac using meetings through MCP: reading off until turned on, changes off until turned on too, with what that means */
function AiApps() {
  const [status, setStatus] = useState<McpStatus>()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    void window.yogurt.mcp.status().then(setStatus)
    return window.yogurt.mcp.onClients((clients) => setStatus((s) => s && { ...s, clients }))
  }, [])
  const change = useSettingSave('ai-apps-retry', useCallback(() => { void window.yogurt.mcp.status().then(setStatus) }, []))
  const toggle = () => status && change.save(async () => {
    const next = await window.yogurt.mcp.set(!status.enabled)
    setStatus(s => s && { ...s, enabled: next.enabled, command: next.command })
  })
  const toggleChanges = () => status && change.save(async () => {
    const next = await window.yogurt.mcp.setChanges(!status.changes)
    setStatus(s => s && { ...s, changes: next.changes })
  }, 'ai-apps-changes-retry')
  const copy = () => { if (status) void navigator.clipboard.writeText(status.command).then(() => setCopied(true)) }
  const on = !!status?.enabled
  return (
    <>
      <h2 className="settings-section-heading">{t('AI apps')}</h2>
      <LoadingContent pending={!status} testId="ai-apps-loading"><div data-testid="ai-apps" className="settings-group">
        <div className="settings-row">
          <div className="settings-row-copy">
            <p className="settings-label">{t('Let AI apps read your meetings')}</p>
            <p className="settings-description">{osWords({ mac: t('Apps on this Mac can read your meetings, notes, transcripts and recordings. If an app uses an online AI, what it reads goes to that AI.'), other: t('Apps on this computer can read your meetings, notes, transcripts and recordings. If an app uses an online AI, what it reads goes to that AI.') })}</p>
          </div>
          <SettingsToggle data-testid="ai-apps-toggle" role="switch" aria-checked={on} aria-label={t('Let AI apps read your meetings')} onClick={toggle} className="settings-toggle">
            <span className="settings-toggle-knob" />
          </SettingsToggle>
        </div>

        {on && status &&
          <div className="settings-row">
            <div className="settings-row-copy">
              <p className="settings-label">{t('Let AI apps make changes')}</p>
              <p className="settings-description">{t('They can file and rename meetings, edit notes, start and stop recording, and bring in meetings from other notes apps. Nothing is deleted for good: removed meetings go to the Trash.')}</p>
            </div>
            <SettingsToggle data-testid="ai-apps-changes-toggle" role="switch" aria-checked={status.changes} aria-label={t('Let AI apps make changes')} onClick={toggleChanges} className="settings-toggle">
              <span className="settings-toggle-knob" />
            </SettingsToggle>
          </div>
        }
        {on && status &&
          <div className="settings-row">
            <div className="settings-row-copy">
              <p className="settings-description">{t('Copy this command and add it as a local MCP server in your AI app.')}</p>
              <div className="mt-3 flex min-w-0 items-center gap-2 rounded-md border border-line bg-bg p-1.5">
                <input data-testid="ai-apps-command" data-settings-item aria-label={t('MCP command')} dir="ltr" readOnly value={status.command} className="min-w-0 flex-1 bg-transparent px-2 font-mono text-[12px] text-muted" />
                <button data-testid="ai-apps-copy" onClick={copy} className="workspace-button shrink-0">
                  <Swap show={copied ? 'done' : 'copy'} options={{ copy: <Copy size={14} className="text-muted" />, done: <Check size={14} className="text-muted" /> }} /><SwapText text={copied ? t('Copied') : t('Copy')} widest={t('Copied')} />
                </button>
              </div>
              {status.clients.length > 0 && <p data-testid="ai-apps-clients" data-settings-item aria-live="polite" className="mt-3 text-[12px] leading-[18px] text-muted">
                {t('Connected apps · {apps}', { apps: [...new Set(status.clients)].join(', ') })}
              </p>}
            </div>
          </div>
        }
      </div></LoadingContent>
    </>
  )
}

/** the version, and in a build that updates itself: the switch, what it's doing, Check now, and Restart Yogurt once a new version is ready */
function Updates() {
  const [status, setStatus] = useState<UpdateStatus>()
  const [blocked, setBlocked] = useState(false)
  useEffect(() => {
    void window.yogurt.updates.status().then(setStatus)
    return window.yogurt.updates.onStatus(setStatus)
  }, [])
  const change = useSettingSave('updates-save-retry', useCallback(() => { void window.yogurt.updates.status().then(setStatus) }, []))
  const toggle = () => status && change.save(async () => { setStatus(await window.yogurt.updates.set(!status.on)) })
  const restart = () => void window.yogurt.updates.restart().then((ok) => setBlocked(!ok))
  const said = status?.available ? {
    idle: '', latest: t('Up to date'), checking: t('Checking for updates…'), error: t("Couldn't check for updates."),
    downloading: t('Downloading version {version}…', { version: status.next ?? '' }), ready: t('Yogurt {version} is ready', { version: status.next ?? '' }),
  }[status.state] : ''
  return (
    <>
      <h2 className="settings-section-heading">{t('Updates')}</h2>
      <LoadingContent pending={!status} testId="updates-loading"><div data-testid="updates" className="settings-group">
        {status?.available &&
          <div className="settings-row">
            <div className="settings-row-copy">
              <p className="settings-label">{t('Update Yogurt automatically')}</p>
              <p className="settings-description">{t('New versions download in the background and install when you quit.')}</p>
            </div>
            <SettingsToggle data-testid="updates-toggle" role="switch" aria-checked={status.on} aria-label={t('Update Yogurt automatically')} onClick={toggle} className="settings-toggle">
              <span className="settings-toggle-knob" />
            </SettingsToggle>
          </div>}

        <div className="settings-row">
          <div className="settings-row-copy" aria-live="polite">
            <p data-testid="updates-version" className="settings-label">{t('Version {version}', { version: status?.version ?? '' })}</p>
            {said && <SettingsStatus data-testid="updates-state" data-state={status?.state}>{status?.state === 'latest' && <Check size={14} aria-hidden="true" />}{said}</SettingsStatus>}
            {blocked && <p className="settings-description">{t('You can restart once the recording stops.')}</p>}
          </div>
          {status?.state === 'ready' &&
            <button data-settings-item data-testid="updates-restart" onClick={restart} className="workspace-button settings-action primary">{t('Restart Yogurt')}</button>}
          {status?.available && status.on && (status.state === 'idle' || status.state === 'latest' || status.state === 'error') &&
            <button data-settings-item data-testid="updates-check" onClick={() => void window.yogurt.updates.check()} className="workspace-button settings-action">{status.state === 'error' ? t('Try again') : t('Check now')}</button>}
        </div>
      </div></LoadingContent>
    </>
  )
}

/** The recording preference uses the same switch row as the other meeting settings. */
export function RecordingSetting({ on, disabled, onChange, reveal = false }: { on: boolean; disabled?: boolean; onChange: (on: boolean) => Promise<void>; reveal?: boolean }) {
  const [failed, setFailed] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!reveal || disabled) return
    row.current?.scrollIntoView({ block: 'center', behavior: 'instant' })
    row.current?.querySelector<HTMLButtonElement>('[role="switch"]')?.focus({ preventScroll: true })
  }, [reveal, disabled])
  return <div ref={row} data-testid="recording-setting" className="settings-row">
    <div className="settings-row-copy">
      <p className="settings-label">{t('Keep audio recordings after meetings')}</p>
      <p className="settings-description">{t("When off, new meetings' audio is deleted once the summary is saved.")}</p>
      {failed && <p role="alert" className="text-danger text-xs">{t("Couldn't save your changes")}</p>}
    </div>
    <SettingsToggle data-testid="keep-recordings-toggle" role="switch" aria-checked={on} aria-label={t('Keep audio recordings after meetings')}
      disabled={disabled} onClick={async () => {
        setFailed(false)
        try { await onChange(!on) } catch { setFailed(true) }
      }} className="settings-toggle"><span className="settings-toggle-knob" /></SettingsToggle>
  </div>
}
