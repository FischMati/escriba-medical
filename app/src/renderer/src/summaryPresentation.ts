import { useEffect, useState } from 'react'
import { motion } from './motion'
import type { NoteView, SetupState } from '../../shared/types'
import { t } from '../../shared/i18n'

/** A queued summary is not running while its transcript or model is unavailable. */
export function summaryActivity(notes?: Pick<NoteView, 'status' | 'step'>, setup?: Pick<SetupState, 'notesDownloading' | 'notesError'>) {
  if (notes?.status === 'writing') return 'summarizing'
  if (notes?.status !== 'waiting') return null
  if (notes.step === 'transcribing') return 'transcribing'
  if (setup?.notesError) return 'model-error'
  if (setup?.notesDownloading) return 'model-download'
  if (notes.step === 'loading') return 'model-wait'
  return 'summarizing'
}

export function summaryActivityLabel(activity: ReturnType<typeof summaryActivity>): string | undefined {
  switch (activity) {
    case 'summarizing': return t('Summarizing…')
    case 'transcribing': return t('Transcribing…')
    case 'model-error': return t('AI download stopped')
    case 'model-download': return t('Waiting for Yogurt AI to download')
    case 'model-wait': return t('Preparing…')
    default: return undefined
  }
}

/** A saved result stays on screen until the replacement starts writing. */
export function summaryPresentation(notes: Pick<NoteView, 'status' | 'enhanced' | 'draft'>, transcribing = false) {
  if (transcribing) return 'transcribing'
  if (notes.status === 'waiting' || notes.status === 'writing') {
    if (notes.enhanced != null && !/[\p{L}\p{N}]/u.test(notes.draft)) return 'rewriting'
    return notes.draft ? 'streaming' : 'waiting'
  }
  if (notes.enhanced != null) return 'saved'
  if (notes.status === 'failed') return 'failed'
  if (notes.status === 'empty') return 'empty'
  if (notes.status === 'stopped') return 'stopped'
  return 'saved'
}

/** Start the first-summary sequence only after the old reading surface has faded. */
export function useSummaryPresentation(notes: NoteView | undefined, reduced: boolean, transcribing = false) {
  const presentation = notes ? summaryPresentation(notes, transcribing) : 'saved'
  const id = notes?.meetingId
  const [last, setLast] = useState({ id, presentation, fading: false, resetting: false })
  if (last.id !== id || last.presentation !== presentation) {
    setLast({ id, presentation, resetting: reduced && last.id === id && last.presentation === 'rewriting' && presentation === 'streaming', fading: !reduced && last.id === id && last.presentation === 'rewriting' && presentation === 'streaming' })
  }
  useEffect(() => {
    if (last.resetting) {
      const frame = requestAnimationFrame(() => setLast(s => ({ ...s, resetting: false })))
      return () => cancelAnimationFrame(frame)
    }
    if (!last.fading) return
    if (reduced) { setLast(s => ({ ...s, fading: false, resetting: true })); return }
    const timer = setTimeout(() => setLast(s => ({ ...s, fading: false, resetting: true })), motion.micro)
    return () => clearTimeout(timer)
  }, [last.fading, last.resetting, reduced, id])
  return last.resetting || last.fading && reduced ? 'reset' : last.fading ? 'handoff' : presentation
}
