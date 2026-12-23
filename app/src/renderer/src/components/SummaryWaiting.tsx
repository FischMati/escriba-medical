import { t } from '../../../shared/i18n'
import type { NoteView } from '../../../shared/types'
import { summaryActivityLabel } from '../summaryPresentation'

export function SummaryWaiting({ part, outline = true, transcribing = false }: { part?: NoteView['part']; outline?: boolean; transcribing?: boolean }) {
  if (transcribing) return <p data-testid="note-summary-transcribing" role="status" className="text-[15px] text-muted">{t('Summary starts after the transcript')}</p>
  return <div data-testid="note-enhanced-waiting" className="summary-waiting" aria-live="polite">
    {outline && <div className="summary-outline" aria-hidden="true">
      {[0, 1].map(block => <div key={block} className="summary-outline-block">
        <div className="summary-outline-bar summary-outline-heading" />
        {[0, 1].map(bullet => <div key={bullet} className="summary-outline-bullet">
          <div className="summary-outline-bar" />
        </div>)}
      </div>)}
    </div>}
    <span className="sr-only">{summaryActivityLabel('summarizing')}{part && <> {t('Part {part} of {of}', { part: part.part, of: part.of })}</>}</span>
  </div>
}
