import { useContext, useEffect, useState } from 'react'
import { MedicalContext } from './MedicalTools'
import { X } from '../components/Icons'

type Pause = { seq: number; startMs: number; pauseMs: number }
const refreshPauses = 'medical:pauses'

export function pauseLength(ms: number) {
  const minutes = Math.floor(ms / 60_000)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days) return days === 1 ? '1 día' : days + ' días'
  if (!hours) return minutes + ' min'
  return hours + ' h' + (minutes % 60 ? ' ' + minutes % 60 + ' min' : '')
}

/** Una pausa larga empieza otra intervención, aunque siga hablando la misma persona. */
export function splitAtPauses<L extends { startMs: number }>(turns: L[][], pauses: ReadonlyMap<number, unknown>): L[][] {
  if (!pauses.size) return turns
  return turns.flatMap(turn => turn.reduce<L[][]>((out, line) => {
    if (!out.length || pauses.has(line.startMs)) out.push([line])
    else out[out.length - 1].push(line)
    return out
  }, []))
}

export function useSessionPauses(id: string, ready: boolean, count: number) {
  const medical = !!useContext(MedicalContext)
  const [pauses, setPauses] = useState<Map<number, Pause>>(new Map())
  useEffect(() => {
    let active = true, revision = 0
    setPauses(new Map())
    if (!medical || !ready || count < 2) return
    const load = () => {
      const request = ++revision
      void window.escriba.division.pauses(id).then(rows => {
        if (active && request === revision) setPauses(new Map(rows.map(row => [row.startMs, row])))
      }).catch(() => { /* The session may have been removed or locked. */ })
    }
    const off = window.escriba.division.onPausesChanged(meetingId => {
      if (meetingId === id) load()
    })
    window.addEventListener(refreshPauses, load)
    load()
    return () => { active = false; off(); window.removeEventListener(refreshPauses, load) }
  }, [medical, id, ready, count])
  return pauses
}

export const dismissPause = async (id: string, seq: number) => {
  await window.escriba.division.dismissSplit(id, seq)
  window.dispatchEvent(new Event(refreshPauses))
}

export function SessionPause({ id, pause }: { id: string; pause: Pause }) {
  const medical = useContext(MedicalContext)
  const [error, setError] = useState(false)
  return <li className="medical-pause" data-testid="medical-pause">
    <span>{error ? 'No se pudo ocultar la sugerencia.' : 'Pausa de ' + pauseLength(pause.pauseMs) + '. ¿Empezó otra sesión?'}</span>
    <button type="button" onClick={() => medical?.open({ kind: 'division', id, seq: pause.seq })}>Dividir acá</button>
    <button type="button" aria-label="Cerrar sugerencia" onClick={() => void dismissPause(id, pause.seq).catch(() => setError(true))}>
      <X size={14} aria-hidden="true" />
    </button>
  </li>
}
