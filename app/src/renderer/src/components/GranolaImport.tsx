import { useEffect, useId, useRef, useState } from 'react'
import { GRANOLA_CSV_BYTES, type GranolaMethod, type GranolaStatus } from '../../../shared/granola'
import { language, t } from '../../../shared/i18n'
import { SettingsActions, SettingsSelect, SettingsStatus } from './SettingsKit'

export function ImportSettings() {
  return <section data-testid="import-settings">
    <div className="settings-group settings-import">
      <div className="settings-row">
        <label htmlFor="import-source" className="settings-label settings-row-copy" data-settings-keywords={['Granola', t('Import'), 'CSV', t('API key')].join(' ')}>{t('Import from')}</label>
        <SettingsSelect id="import-source" value="granola" items={[{ value: 'granola', label: 'Granola' }]} onValueChange={() => {}} />
      </div>
      <GranolaMethods />
    </div>
  </section>
}

export function useGranolaImport() {
  const file = useRef<HTMLInputElement>(null)
  const [status, setStatus] = useState<GranolaStatus>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [pending, setPending] = useState(false)
  const [key, setKey] = useState('')
  useEffect(() => {
    let sequence = 0
    const refresh = () => {
      const token = ++sequence
      void window.yogurt.granola.status().then(s => { if (token === sequence) setStatus(s) }, () => { if (token === sequence) setError(t("Couldn't load this content.")) })
    }
    refresh()
    const off = window.yogurt.granola.onChange(refresh)
    return () => { sequence++; off() }
  }, [attempt])
  const busy = pending || !status || status.phase !== 'idle'
  const act = async (fn: () => Promise<void>) => {
    if (busy) return
    setPending(true); setError('')
    try { await fn() } catch { setError(t("The import didn't finish.")) }
    finally { setPending(false) }
  }
  const pick = (files: FileList | null) => {
    if (!files?.length || busy) return
    const chosen = files[0]
    if (files.length !== 1 || !/\.csv$/i.test(chosen.name) || chosen.size > GRANOLA_CSV_BYTES) { setError(t('Choose a CSV file under 128 MB.')); return }
    void act(async () => { await window.yogurt.granola.importCsv(await chosen.text()) })
  }
  const input = <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={e => { pick(e.target.files); e.target.value = '' }} />
  const find = () => act(async () => {
    const value = key.trim()
    setKey('')
    await window.yogurt.granola.list(value || undefined)
  })
  return { status, error, retryStatus: () => { setError(''); setAttempt(n => n + 1) }, clearError: () => setError(''), busy, act, pick, input, choose: () => file.current?.click(), key, setKey, find }
}

export function quotaMessage(until: number) {
  const time = new Intl.DateTimeFormat(language(), { timeStyle: 'short' }).format(until)
  return t("Granola paused the import. Yogurt will try again at {time}.", { time })
}

export function GranolaMethodPicker({ method, onChange, disabled = false }: { method: GranolaMethod; onChange(method: GranolaMethod): void; disabled?: boolean }) {
  const name = useId()
  return <fieldset className="granola-picker" disabled={disabled}><legend className="sr-only">{t('Import')}</legend>
    {(['connect', 'csv', 'key'] as const).map(id => <label key={id}>
      <input type="radio" className="sr-only" name={name} checked={id === method} onChange={() => onChange(id)} />
      {id === 'connect' ? t('Connect') : id === 'csv' ? 'CSV' : t('API key')}
    </label>)}
  </fieldset>
}

export function GranolaFeedback({ status, error }: { status?: GranolaStatus; error: string }) {
  const result = status?.result
  const active = !!status && status.phase !== 'idle'
  const progress = result ? result.added + result.skipped + result.failures.length : 0
  return <div className="granola-result">
    <div role="status">
      {status?.phase === 'connecting' && <p>{t("Finish signing in to Granola in your browser.")}</p>}
      {(status?.phase === 'finding' || status?.phase === 'listing') && <p>{t('Searching your meetings…')}</p>}
      {status?.phase === 'waiting' && <p>{t('Import paused')}</p>}
      {status?.phase === 'importing' && <p>{t('Importing…')}</p>}
      {status?.stopped && !active && <p>{t('Import cancelled.')}</p>}
      {status?.cancelled && <p>{t('Sign-in cancelled.')}</p>}
      {result && <p className="granola-count">{active
        ? t('{current} of {count}', { current: progress, count: result.total })
        : t('Added {count} meetings', { count: result.added })}</p>}
      {result && !active && !!result.skipped && <p>{t('{count} were already here.', { count: result.skipped })}</p>}
    </div>
    {active && result && result.total > 0 && <div className="ob-progress-track" role="progressbar" aria-label={t('Import notes')} aria-valuemin={0} aria-valuemax={result.total} aria-valuenow={progress}>
      <div className="ob-progress-fill" style={{ transform: `scaleX(${progress / result.total})` }} />
    </div>}
    {status?.retryAt && <p className="settings-description">{quotaMessage(status.retryAt)}</p>}
    {!!result?.failures.length && <details><summary>{t('Failed imports · {n}', { n: result.failures.length })}</summary>
      <ul>{result.failures.map((f, i) => <li key={i}><strong>{f.title}</strong> — {f.reason}</li>)}</ul>
    </details>}
    {(error || status?.error) && <p role="alert">{error || status?.error}</p>}
  </div>
}

function GranolaMethods() {
  const { status, error, retryStatus, clearError, busy, act, pick, input, choose, key, setKey, find } = useGranolaImport()
  const [drag, setDrag] = useState(false)
  const [method, setMethod] = useState<GranolaMethod>('connect')
  useEffect(() => { if (status?.source) setMethod(status.source) }, [status?.source])
  const active = !!status && status.phase !== 'idle'
  const matching = status?.source === method
  const result = matching ? status.result : null
  const problem = error || (matching && status.error)
  const found = method === 'key' && status?.available != null ? status.available : null
  const feedback = matching || !!error
  const description = method === 'connect'
    ? status?.connected ? t('Connected') : t("Sign in to Granola and Yogurt brings in your meetings.")
    : method === 'csv' ? t("Works on any Granola plan. In Granola, open Settings → Profile → Generate CSV, then choose the file Granola emails you.")
    : t("For Granola Business and Enterprise. In Granola, open Settings → Connectors → API keys and create a key.")
  const label = problem ? t('Try again') : result ? t('Import again')
    : method === 'connect' ? status?.connected ? t('Import notes') : t('Connect Granola')
    : method === 'csv' ? t('Choose CSV') : found ? t('Import notes') : t('Find meetings')
  const submit = () => {
    if (!status) retryStatus()
    else if (method === 'csv') choose()
    else if (method === 'key') { if (found) void act(() => window.yogurt.granola.importApi()); else void find() }
    else void act(() => status.connected ? window.yogurt.granola.importConnected() : window.yogurt.granola.connect(true))
  }
  return <div className="granola-methods granola-drop" data-drag={drag}
    onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = busy || method !== 'csv' ? 'none' : 'copy'; setDrag(!busy && method === 'csv') }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false) }}
    onDrop={e => { e.preventDefault(); setDrag(false); if (method === 'csv') pick(e.dataTransfer.files) }}>
    <GranolaMethodPicker method={method} disabled={busy} onChange={value => { setMethod(value); setKey(''); clearError() }} />
    {!active && !result && !problem && !(method === 'connect' && status?.connected) && <p className="settings-description" id="granola-method-description">{description}</p>}
    {feedback && <GranolaFeedback status={matching ? status : undefined} error={error} />}
    {method === 'connect' && status?.notice && <p className="settings-description" role="status">{status.notice}</p>}
    {!active && method === 'key' && found != null && !result && <p className="settings-description" role="status">{found ? t('{count} meetings', { count: found }) : t('No meetings found in Granola.')}</p>}
    {input}
    <form className="granola-settings-actions" onSubmit={e => { e.preventDefault(); submit() }}>
      {!active && method === 'key' && !status?.hasKey && <label className="settings-label">{t('API key')}
        <input type="password" className="settings-name-field" value={key} onChange={e => setKey(e.target.value)} autoComplete="off" spellCheck={false} disabled={busy} />
      </label>}
      <SettingsActions>
        {!active && method === 'connect' && status?.connected && <SettingsStatus>{t('Connected')}</SettingsStatus>}
        {active ? <button type="button" className="workspace-button" onClick={() => void (status.phase === 'connecting' ? window.yogurt.granola.cancelConnect() : window.yogurt.granola.cancel())}>{t('Cancel')}</button>
          : <button className="workspace-button" disabled={status ? busy || (method === 'key' && !status.hasKey && !key.trim()) : !error}>{label}</button>}
        {!active && method === 'connect' && status?.connected && <button type="button" className="ghost-btn" disabled={busy} onClick={() => void act(() => window.yogurt.granola.disconnect())}>{t('Disconnect')}</button>}
        {!active && method === 'key' && status?.hasKey && <button type="button" className="ghost-btn" disabled={busy} aria-label={t('Remove {name}', { name: t('API key') })} onClick={() => void act(() => window.yogurt.granola.remove())}>{t('Remove')}</button>}
      </SettingsActions>
    </form>
  </div>
}
