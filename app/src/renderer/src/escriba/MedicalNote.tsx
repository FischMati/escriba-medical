import { useEffect, useRef, useState } from 'react'
import type { MeetingView, NoteView } from '../../../shared/types'
import { t } from '../../../shared/i18n'
import { incomingTranscriptOpen } from '../../../escriba/incoming'
import { sessionTitleKind, type MedicalNoteView } from '../../../escriba/sessionTitle'
import { Modal, ModalClose } from '../components/Modal'
import { toasts } from '../components/TrashToast'
import { useMedical, type ShareChoice } from './MedicalTools'
import { OptimizeTitle } from './OptimizeTitle'
import { SessionLink } from './SessionDialog'
import { useSessionStart } from './SessionStart'

/** Lo que Medical agrega a la nota de Yogurt: con quién se comparte lo que se graba y qué se puede hacer con una sesión recibida. */
export function useMedicalNote(id: string, m: MeetingView | undefined) {
  const medical = useMedical()
  const begin = useSessionStart()
  const [received, setReceived] = useState(false)
  useEffect(() => {
    if (!medical) return
    void window.escriba.session.details(id).then(s => setReceived(s?.mine === false)).catch(() => {})
  }, [id, !!medical])
  // Quien solo lee lo que va llegando no toca nada, y la bóveda se le bloquearía en mitad de la sesión.
  const arriving = !!medical && m?.source === 'escriba-live'
  useEffect(() => {
    if (!arriving) return
    const watching = () => { if (document.visibilityState === 'visible') void window.escriba.vault.touch().catch(() => {}) }
    watching()
    const timer = setInterval(watching, 30_000)
    return () => clearInterval(timer)
  }, [arriving])
  const choice = useRef<ShareChoice>(null)
  const [again, setAgain] = useState<() => void>()

  return {
    medical,
    received,
    /** La otra computadora todavía manda la transcripción. */
    receiving: incomingTranscriptOpen(m?.source),
    open: () => window.escriba.session.open(id),
    startPrepared: () => begin(null, undefined, undefined, id),
    /** Al grabar se ve lo que se va diciendo; en Yogurt, las notas propias. */
    recordingTab: 'transcript' as const,

    /** Antes de volver a grabar una sesión compartida se confirma con quién. Falso: se arrepintió. */
    async askResume() {
      choice.current = null
      if (!medical) return true
      const info = await window.escriba.session.details(id)
      if (!info?.mine || info.live) throw new Error('La sesión no se puede volver a grabar')
      if (info.contacts.length) choice.current = await medical.choose(id, undefined, info.contacts)
      return choice.current !== undefined
    },
    async resume() {
      const result = await window.yogurt.meetings.resume(id)
      if (choice.current?.when === 'live' && !('error' in result) && result.id === id && !result.alreadyRecording) {
        try { await window.escriba.session.live(id, choice.current.recipients) }
        catch { toasts.add({ title: 'No se pudo confirmar el envío en vivo. Revisá la sesión compartida.' }) }
      }
      return result
    },

    /** Volver a transcribir pierde lo que se corrigió a mano: primero lo avisa. */
    async transcribeAgain(run: () => void) {
      const info = medical && await window.escriba.session.details(id).catch(() => null)
      if (info?.textCorrected) setAgain(() => run)
      else run()
    },
    dialog: again && <Modal testId="transcribe-again-confirm" role="alertdialog" title="¿Transcribir de nuevo?"
      description="Vas a perder lo que corregiste en esta transcripción." onCancel={() => setAgain(undefined)}>
      <div className="modal-actions">
        <button data-testid="transcribe-again-yes" onClick={() => { setAgain(undefined); again() }} className="modal-button primary">{t('Transcribe again')}</button>
        <ModalClose data-dialog-cancel data-testid="transcribe-again-cancel" className="workspace-button">{t('Cancel')}</ModalClose>
      </div>
    </Modal>,
  }
}

/** Junto al título, la acción para actualizarlo: solo si no lo eligió antes el resumen y hay de qué sacarlo. */
export function TitleAction({ meeting: m, notes, ready, busy }: { meeting: MeetingView; notes: NoteView; ready: boolean; busy: boolean }) {
  const medical = useMedical()
  if (!medical?.license?.allowsUse || !ready || m.transcriptionPending
    || (notes as MedicalNoteView).titlePending || sessionTitleKind(m) === 'generated') return null
  return <OptimizeTitle key={m.id + '/' + m.title} id={m.id} title={m.title} busy={busy} />
}

/** Medical muestra quién tiene acceso a la sesión donde Yogurt muestra los participantes. */
export function SessionAccess({ meeting: m }: { meeting: MeetingView }) {
  if (m.trashedAt != null) return null
  return <div><dt>Acceso</dt><dd className="medical-session-access"><SessionLink id={m.id} state={m.source === 'escriba-live' ? 'receiving' : m.state} /></dd></div>
}

/** Lo que escribe la app puede tener errores. Yogurt sacó este aviso de la nota. */
export const MistakesNotice = () => <span data-testid="mistakes-notice" className="medical-mistakes">Escriba Medical puede equivocarse.</span>
