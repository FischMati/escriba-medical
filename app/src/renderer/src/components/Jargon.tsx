import { LoadingContent } from './LoadingContent'
import { useEffect, useId, useRef, useState } from 'react'
import { BookA, Plus, X } from './Icons'
import { t } from '../../../shared/i18n'
import { addTerm, MAX_TERM, MAX_TERMS } from '../../../shared/jargon'

/** Settings → Language: names, products and acronyms the person wants spelled right. Enter adds, Backspace in the empty field takes the last one off */
export function Jargon({ description, icon = true, disabled = false }: { description?: string; icon?: boolean; disabled?: boolean }) {
  const [loaded, setLoaded] = useState(false)
  const [terms, setTerms] = useState<string[]>([])
  const [text, setText] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const id = useId()
  useEffect(() => {
    let current = true
    const off = window.yogurt.settings.onJargon((jargon) => { current = false; setTerms(jargon); setLoaded(true) })
    void window.yogurt.settings.get().then((p) => { if (current) { setTerms(p.jargon); setLoaded(true) } })
    return () => { current = false; off() }
  }, [])
  // main cleans the list the same way, so what is shown is what is saved
  const save = (next: string[]) => { setTerms(next); void window.yogurt.settings.setJargon(next) }
  const next = addTerm(terms, text)
  const fresh = next !== terms
  const full = terms.length >= MAX_TERMS
  const add = () => {
    if (fresh) save(next)
    // a term already there is let go (its chip is right there); with the list full, what was typed stays
    if (fresh || (text.trim() && !full)) setText('')
    input.current?.focus()
  }
  const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); add() }
    else if (e.key === 'Escape' && text) { e.preventDefault(); setText('') }
    else if (e.key === 'Backspace' && !text && terms.length) { e.preventDefault(); save(terms.slice(0, -1)) }
  }
  return (
    <LoadingContent pending={!loaded}><div className="settings-row">
      {icon && <span className="settings-permission-icon"><BookA size={17} aria-hidden="true" /></span>}
      <div className="settings-row-copy">
        <label htmlFor={id} className="settings-label">{t('Custom words')}</label>
        <p className="settings-description">{description ?? t('Yogurt uses these words to spell names and terms in your transcripts and notes.')}</p>
        <div data-testid="jargon-field" className="settings-jargon-field" data-disabled={disabled || undefined} inert={disabled || undefined} onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); input.current?.focus() } }}>
          {terms.map((term) => (
            <span key={term.toLowerCase()} data-testid="jargon-chip" className="settings-jargon-chip">
              <span dir="auto">{term}</span>
              <button type="button" aria-label={t('Remove {name}', { name: term })} onClick={() => { save(terms.filter((x) => x !== term)); input.current?.focus() }} className="settings-jargon-remove">
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ))}
          <input ref={input} id={id} data-testid="jargon-input" disabled={disabled} value={text} maxLength={MAX_TERM + 20} autoComplete="off" spellCheck={false}
            role="combobox" aria-expanded={fresh} aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={fresh ? `${id}-option` : undefined}
            placeholder={full ? t('The list is full.') : t('Add a term and press Enter')}
            onChange={(e) => setText(e.target.value)} onKeyDown={keys} className="settings-jargon-input" />
          <ul id={`${id}-list`} role="listbox" aria-label={t('Custom words')} hidden={!fresh} className="settings-jargon-suggest">
            {fresh && (
              // keeps the field focused, so the next term can be typed straight away
              <li id={`${id}-option`} data-testid="jargon-suggest" role="option" aria-selected="true" onMouseDown={(e) => e.preventDefault()} onClick={add} className="settings-jargon-option">
                <Plus size={14} aria-hidden="true" className="shrink-0 text-muted" />
                <span dir="auto" className="truncate">{t('Add "{term}"', { term: next.at(-1)! })}</span>
              </li>
            )}
          </ul>
        </div>
      </div>
    </div></LoadingContent>
  )
}
