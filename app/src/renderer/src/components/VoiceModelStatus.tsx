import { useEffect, useRef, useState } from 'react'
import type { VoiceModelState } from '../../../shared/beta'
import { t } from '../../../shared/i18n'
import { notesPercent } from '../notesSetup'
import { Check, CircleAlert, Clock } from './Icons'
import { SettingsStatus } from './SettingsKit'

export function VoiceModelStatus() {
  const [state, setState] = useState<VoiceModelState>({ phase: 'waiting' })
  const [retrying, setRetrying] = useState(false)
  const [retryFailed, setRetryFailed] = useState(false)
  const pending = useRef(false)
  useEffect(() => {
    let current = false, active = true
    const off = window.yogurt.voiceModel.onState(next => { current = true; setState(next); setRetryFailed(false) })
    void window.yogurt.voiceModel.state().then(next => { if (active && !current) setState(next) })
    return () => { active = false; off() }
  }, [])
  const retry = async () => {
    if (pending.current) return
    pending.current = true
    setRetrying(true); setRetryFailed(false)
    try { await window.yogurt.voiceModel.retry() } catch { setRetryFailed(true) }
    finally { pending.current = false; setRetrying(false) }
  }
  if (state.phase === 'off') return null
  const percent = state.phase === 'downloading' ? Math.floor(Math.max(0, Math.min(1, state.fraction)) * 100) : undefined
  const label = state.phase === 'waiting' ? t('Waiting to download')
    : state.phase === 'downloading' ? t('Downloading · {percent}', { percent: notesPercent(state.fraction) })
    : state.phase === 'ready' ? t('Ready') : t("Couldn't download")
  return <SettingsStatus data-testid="voice-model-status" className="voice-model-status tabular-nums">
    {state.phase === 'downloading'
      ? <span className="notes-download-progress" role="progressbar" aria-label={t('The voice model is downloading ({percent}).', { percent: notesPercent(state.fraction) })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <span style={{ width: `${percent}%` }} />
      </span>
      : state.phase === 'waiting' ? <Clock size={12} aria-hidden="true" />
      : state.phase === 'ready' ? <Check size={12} aria-hidden="true" />
      : <CircleAlert size={12} aria-hidden="true" className="text-danger" />}
    <span>{label}</span>
    {state.phase === 'failed' && <button type="button" data-testid="voice-model-retry" className="text-action" disabled={retrying} onClick={() => retry()}>
      {retrying ? t('Retrying…') : t('Retry download')}
    </button>}
    {retryFailed && <p className="basis-full text-danger">{t("Yogurt couldn't restart the download.")}</p>}
  </SettingsStatus>
}
