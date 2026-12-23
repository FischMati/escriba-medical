import { useEffect, useRef, useState } from 'react'
import { Loader } from '../components/Icons'

export function OptimizeTitle({ id, title, busy }: { id: string; title: string; busy: boolean }) {
  const [pending, setPending] = useState(false)
  const [suggestion, setSuggestion] = useState('')
  const [error, setError] = useState('')
  const button = useRef<HTMLButtonElement>(null)
  const apply = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (suggestion) apply.current?.focus({ preventScroll: true })
  }, [suggestion])

  function dismiss() {
    setSuggestion('')
    setError('')
    requestAnimationFrame(() => button.current?.focus({ preventScroll: true }))
  }

  async function preview() {
    setPending(true)
    setError('')
    try {
      const text = await window.escriba.session.suggestTitle(id, title)
      if (text) setSuggestion(text)
      else setError('No hay una sugerencia nueva. Se conserva el título actual.')
    } catch (e) {
      setError(String(e).includes('Terminá la grabación') ? 'Terminá la grabación antes de optimizar el título.'
        : 'No se pudo generar el título. Revisá el modelo de resumen en Ajustes.')
    } finally {
      setPending(false)
    }
  }

  async function save() {
    setPending(true)
    setError('')
    try {
      await window.escriba.session.rename(id, suggestion, title)
      dismiss()
    } catch {
      setError('No se pudo guardar. Revisá el título y la sincronización antes de volver a intentar.')
    } finally {
      setPending(false)
    }
  }

  const searching = pending && !suggestion
  const label = searching ? 'Buscando título…' : 'Actualizar título'
  return <>
    <button type="button" className="medical-title-action" ref={button}
      data-testid="optimize-title" aria-label={label} title={label} aria-busy={searching}
      disabled={busy || pending || !!suggestion} onClick={preview}>
      {searching ? <Loader size={16} aria-hidden="true" /> :
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 4v6h-6M3 20v-6h6M4 9a8.5 8.5 0 0 1 14-3l3 4M20 15a8.5 8.5 0 0 1-14 3l-3-4" />
        </svg>}
    </button>
    {(suggestion || error) && <div className="medical-title-result" onKeyDown={event => {
      if (event.key === 'Escape' && !pending) { event.stopPropagation(); dismiss() }
    }}>
      {suggestion && <p role="status">{suggestion}</p>}
      {error && <p role="alert">{error}</p>}
      <div>
        <button className="medical-title-action" disabled={pending} onClick={dismiss}>{suggestion ? 'Descartar' : 'Cerrar'}</button>
        {suggestion && <button className="medical-title-apply" ref={apply} disabled={pending || busy} onClick={save}>
          {pending ? 'Guardando…' : 'Usar título'}
        </button>}
      </div>
    </div>}
  </>
}
