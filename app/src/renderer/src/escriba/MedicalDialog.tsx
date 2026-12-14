import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from '../components/Icons'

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
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="escriba-modal"
      aria-modal="true"
      aria-labelledby={testId + '-title'}
      data-testid={testId}
      onCancel={onClose}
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
