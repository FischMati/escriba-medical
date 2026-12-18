import { useEffect, useState } from 'react'
import { language, t } from '../../../shared/i18n'
import type { PreCallState } from '../../../shared/preCall'

export function preCallStatus(state: PreCallState, now: number) {
  if (state.phase === 'failed') return t('Recording could not start automatically.')
  if (state.phase === 'changed') return t('The calendar event changed, so recording is waiting.')
  if (state.phase === 'cancelled') return t('Recording won’t start automatically.')
  if (state.phase === 'waiting' || now >= state.start) return t('Waiting for your call.')
  const seconds = Math.max(0, Math.ceil((state.start - now) / 1000))
  const unit = (value: number, name: string) => new Intl.NumberFormat(language(), { style: 'unit', unit: name, unitDisplay: 'narrow' }).format(value)
  const time = `${unit(Math.floor(seconds / 60), 'minute')} ${unit(seconds % 60, 'second')}`
  return t('Meeting starts in {time}', { time })
}

export function PreCallStatus({ state }: { state: PreCallState }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (state.phase !== 'countdown') return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [state.phase, state.start])
  const pending = state.phase === 'countdown' || state.phase === 'waiting'
  return <div className="pre-call-copy">
      <p data-testid="pre-call-status" role={pending ? 'timer' : 'status'} aria-live={pending ? 'off' : 'polite'}>{preCallStatus(state, now)}</p>
      {state.phase === 'countdown' && now < state.start && <p className="settings-description">{state.earlyStart
        ? t('Recording can start early when another participant is detected.') : t('Recording waits for a detected call.')}</p>}
    </div>
}
