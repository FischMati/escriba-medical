import { dismissPause, pauseLength } from './SessionPause'
import { MedicalDialog } from './MedicalDialog'
import { errorText } from '../errorText'
import { Messages, SmallButton, useAction } from './MedicalTools'
import { useEffect, useState } from 'react'
import type { EscribaDivisionInfo } from '../../../escriba/preload'
import { clock } from '../../../shared/transcript'

/** Los minutos van siempre con dos cifras. */
const fmtTs = (ms: number) => clock(ms).padStart(5, '0')

function pendingCut(status: string) {
  if (status === 'unavailable') return 'No se pudo aplicar el corte. Elegí otro punto.'
  if (status === 'recording') return 'El corte espera a que termine la grabación.'
  return 'El corte se aplicará cuando sincronice quien grabó la sesión.'
}

export function SessionDivisionModal({
  meetingId,
  initialSeq,
  onClose,
}: {
  meetingId: string
  initialSeq?: number
  onClose: () => void
}) {
  const [info, setInfo] = useState<EscribaDivisionInfo | null>(null)
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null)
  const { busy, error, setError, run } = useAction()
  const [requested, setRequested] = useState(false)

  async function load() {
    const data = await window.escriba.division.info(meetingId)
    setInfo(data)
    return data
  }

  // Solo al abrir queda elegida la pausa desde la que se abrió. Después manda lo que elija la persona.
  useEffect(() => {
    void load().then(data => {
      if (initialSeq != null && data?.segments.some(row => row.boundary === initialSeq && row.pauseMs)) setSelectedSeq(initialSeq)
    }).catch(err => setError(errorText(err)))
  }, [meetingId, initialSeq])

  const confirmLabel = info?.mine ? 'Confirmar división' : 'Solicitar división'
  const selected = info?.segments.find(row => selectedSeq !== null && row.boundary === selectedSeq)
  useEffect(() => {
    if (initialSeq != null && selected?.boundary === initialSeq) {
      document.querySelector('[data-testid="escriba-division-modal"] [aria-pressed="true"]')?.scrollIntoView({ block: 'center' })
    }
  }, [initialSeq, selected])

  const confirmSplit = (seq: number) => run(async () => {
    if (info?.mine) {
      const childId = await window.escriba.division.split(meetingId, seq)
      onClose()
      window.yogurt.nav.go('/note/' + childId)
      return
    }
    await window.escriba.division.requestSplit(meetingId, seq)
    setRequested(true)
    setSelectedSeq(null)
    await load()
  })

  async function dismiss(seq: number) {
    setError('')
    try {
      await dismissPause(meetingId, seq)
      if (seq === selectedSeq) setSelectedSeq(null)
      await load()
    } catch (err) {
      setError(errorText(err))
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
            const isSelected = seg === selected
            return (
              <div key={seg.seq} className="escriba-stack" style={{ gap: 6 }}>
                {seg.pauseMs > 0 && (
                  <div className="escriba-notice escriba-row between">
                    <span>Pausa de {pauseLength(seg.pauseMs)}. ¿Es otra sesión?</span>
                    <div className="escriba-row">
                      <SmallButton kind="primary" onClick={() => setSelectedSeq(seg.boundary)}>Elegir este corte</SmallButton>
                      <SmallButton kind="ghost" onClick={() => void dismiss(seg.boundary!)}>Ignorar</SmallButton>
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
                    <SmallButton kind={isSelected ? 'primary' : 'ghost'} aria-pressed={isSelected} onClick={() => setSelectedSeq(seg.boundary)}>
                      {isSelected ? 'Corte elegido' : 'Cortar acá'}
                    </SmallButton>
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
            <SmallButton kind="ghost" disabled={busy} onClick={() => setSelectedSeq(null)}>Cancelar</SmallButton>
            <SmallButton kind="primary" disabled={busy} onClick={() => void confirmSplit(selected.boundary!)}>
              {busy ? 'Dividiendo…' : confirmLabel}
            </SmallButton>
          </div>
        </div>
      )}
    </MedicalDialog>
  )
}
