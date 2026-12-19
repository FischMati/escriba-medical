import type { Meeting } from '../main/store'

/** Medical keeps a supplied title even when its text looks like a placeholder. */
export function sessionTitleKind(m: Pick<Meeting, 'titleSource' | 'source'>) {
  if (m.source === 'escriba-vault' || m.source === 'import') return 'prior'
  if (m.titleSource === 'auto') return 'generated'
  if (m.titleSource === 'generic') return 'placeholder'
  return 'prior'
}
