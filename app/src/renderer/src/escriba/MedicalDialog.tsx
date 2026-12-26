import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from '../components/Icons'

/** Los abiertos, del primero al último: una propuesta puede llegar sobre otro panel. */
const shown: HTMLDialogElement[] = []

/** El diálogo nativo mantiene el foco dentro del panel y lo devuelve al control de origen. */
export function MedicalDialog({
  title,
  testId,
  onClose,
  children,
}: {
  title: string
  testId: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    shown.push(dialog)
    // Los globos de la nota están siempre montados y le sacarían el Escape al diálogo nativo.
    const page = document.documentElement
    const keepEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (e.defaultPrevented || e.isComposing || shown.at(-1) !== dialog) return
      // Chromium cierra el diálogo al repetir Escape aunque se cancele el evento: decide solo quien lo abrió.
      e.preventDefault()
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    }
    page.addEventListener('keydown', keepEscape)
    return () => {
      page.removeEventListener('keydown', keepEscape)
      shown.splice(shown.indexOf(dialog), 1)
      dialog.close()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className="escriba-modal"
      aria-modal="true"
      aria-labelledby={testId + '-title'}
      data-testid={testId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="escriba-stack medical-panel">
        <div className="escriba-row between">
          <h2 id={testId + '-title'}>{title}</h2>
          <button
            type="button"
            className="ghost-btn workspace-icon"
            aria-label="Cerrar"
            title="Cerrar"
            onClick={onClose}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
