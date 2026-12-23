import { dismissPause, pauseLength } from './SessionPause'
import { MedicalDialog } from './MedicalDialog'
import { cleanError, Messages, useAction } from './MedicalTools'
import { useCallback, useEffect, useState } from 'react'
import type { EscribaDivisionInfo } from '../../../escriba/preload'

function fmtTs(ms: number): string {
  const s = Math.floor(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

function pendingCut(status: string) {
  if (status === 'unavailable') return 'No se pudo aplicar el corte. Elegí otro punto.'
  if (status === 'recording') return 'El corte espera a que termine la grabación.'
  return 'El corte se aplicará cuando sincronice quien grabó la sesión.'
}

export function SessionDivisionModal({
  meetingId,
  initialSeq,
  onClose,
  onSplitDone,
}: {
  meetingId: string
  initialSeq?: number
  onClose: () => void
  onSplitDone: (childId: string) => void
}) {
  const [info, setInfo] = useState<EscribaDivisionInfo | null>(null)
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null)
  const { busy, error, setError, run } = useAction()
  const [requested, setRequested] = useState(false)

  const load = useCallback(async () => {
    try {
      const data = await window.escriba.division.info(meetingId)
      setInfo(data)
      if (initialSeq != null && data?.segments.some(row => row.boundary === initialSeq && row.pauseMs)) {
        setSelectedSeq(initialSeq)
      }
    } catch (err) {
      setError(cleanError(err))
    }
  }, [meetingId, initialSeq])

  useEffect(() => {
    void load()
  }, [load])

  const confirmLabel = info?.mine ? 'Confirmar división' : 'Solicitar división'
  const selected = info?.segments.find(row => selectedSeq !== null && row.boundary === selectedSeq)
  useEffect(() => {
    if (initialSeq != null && selected?.boundary === initialSeq) {
      document.querySelector('[data-testid="escriba-division-modal"] [aria-pressed="true"]')?.scrollIntoView({ block: 'center' })
    }
  }, [initialSeq, selected])

  const confirmSplit = (seq: number) => run(async () => {
    if (info?.mine) return onSplitDone(await window.escriba.division.split(meetingId, seq))
    await window.escriba.division.requestSplit(meetingId, seq)
    setRequested(true)
    setSelectedSeq(null)
    await load()
  })

  async function dismiss(seq: number) {
    try {
      await dismissPause(meetingId, seq)
      if (seq === selectedSeq) setSelectedSeq(null)
      await load()
    } catch (err) {
      setError(cleanError(err))
    }
  }

  return (
    <MedicalDialog title="Dividir sesión" testId="escriba-division-modal" onClose={onClose}>
      <p className="escriba-muted">Elegí dónde empieza la segunda sesión. Las notas quedan en la primera.
        {info?.mine && info.summaryStays && ' El resumen también, tal como está: revisá si habla de las dos.'}
        {!!info?.participants.length && ' El corte se aplica en los dos equipos al sincronizar.'}</p>

      {info?.pendingSplitRequest && <div className="escriba-notice" role="status">{pendingCut(info.pendingSplitRequest.status)}</div>}

      <Messages error={error} notice={requested ? 'Solicitud de división enviada. Se aplicará cuando ambos equipos sincronicen.' : ''} />

      {!info && !error && <p className="escriba-muted">Cargando transcripción…</p>}
      {info && info.segments.length < 2 && <p className="escriba-muted">Se necesitan dos fragmentos de transcripción para dividir la sesión.</p>}
      {info && info.segments.length > 1 && (
        <div className="escriba-stack" style={{ maxHeight: '46vh', overflowY: 'auto' }}>
          {info.segments.map(seg => {
            const gap = seg.pauseMs
            const isSelected = selectedSeq !== null && selectedSeq === seg.boundary
            return (
              <div key={seg.seq} className="escriba-stack" style={{ gap: 6 }}>
                {gap > 0 && seg.boundary != null && (
                  <div className="escriba-notice escriba-row between">
                    <span>Pausa de {pauseLength(gap)}. ¿Es otra sesión?</span>
                    <div className="escriba-row">
                      <button
                        type="button"
                        className="escriba-btn escriba-btn-primary escriba-btn-sm"
                        onClick={() => setSelectedSeq(seg.boundary)}
                      >
                        Elegir este corte
                      </button>
                      <button
                        type="button"
                        className="escriba-btn escriba-btn-ghost escriba-btn-sm"
                        onClick={() => void dismiss(seg.boundary!)}
                      >
                        Ignorar
                      </button>
                    </div>
                  </div>
                )}
                <div
                  className="escriba-list-item escriba-row between"
                  style={
                    isSelected
                      ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' }
                      : undefined
                  }
                >
                  <div style={{ flex: 1 }}>
                    <span className="escriba-mono escriba-muted" style={{ marginRight: 8 }}>
                      [{fmtTs(seg.startMs)}]
                    </span>
                    <span>{seg.text}</span>
                  </div>
                  {seg.boundary != null && (
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      className={`escriba-btn escriba-btn-sm ${isSelected ? 'escriba-btn-primary' : 'escriba-btn-ghost'}`}
                      onClick={() => setSelectedSeq(seg.boundary)}
                    >
                      {isSelected ? 'Corte elegido' : 'Cortar acá'}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {selected && (
        <div className="escriba-row between">
          <span className="escriba-muted">
            La segunda sesión empieza en {fmtTs(selected.startMs)}.
          </span>
          <div className="escriba-row">
            <button
              type="button"
              className="escriba-btn escriba-btn-ghost escriba-btn-sm"
              disabled={busy}
              onClick={() => setSelectedSeq(null)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="escriba-btn escriba-btn-primary escriba-btn-sm"
              disabled={busy}
              onClick={() => void confirmSplit(selected.boundary!)}
            >
              {busy ? 'Dividiendo…' : confirmLabel}
            </button>
          </div>
        </div>
      )}
    </MedicalDialog>
  )
}
