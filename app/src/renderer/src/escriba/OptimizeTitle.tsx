import { useEffect, useRef, useState } from 'react'
import { Loader, RotateCw } from '../components/Icons'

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
      await window.yogurt.meetings.rename(id, suggestion, title)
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
      {searching ? <Loader size={16} aria-hidden="true" /> : <RotateCw size={18} aria-hidden="true" />}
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
