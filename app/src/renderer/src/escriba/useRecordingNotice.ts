import { useEffect } from 'react'
import { t } from '../../../shared/i18n'
import type { WidgetView } from '../../../shared/types'
import { toasts } from '../components/TrashToast'

function micWarning(view: WidgetView | null | undefined) {
  if (view?.micState === 'unconfirmed') return t('Mic mute couldn’t be confirmed.')
  if (view?.micState === 'still-off') return t('Mic is still off.')
}

/** The active note has an inline warning. Keep it reachable while browsing the rest of Medical. */
export function useRecordingNotice(view: WidgetView | null | undefined, route: string) {
  const target = view && `/note/${view.meetingId}`
  const away = target !== route
  const warning = view?.note?.text ?? micWarning(view)
  const temporary = view?.note?.tone === 'hiccup'
  useEffect(() => {
    if (!away || !target || !warning) return
    const id = toasts.add({
      type: temporary ? 'info' : 'warning', title: warning, timeout: temporary ? 4000 : 0,
      data: { testId: 'recording-warning', actionTestId: 'recording-warning-open', noteRoute: target },
      actionProps: { children: t('Open note'), onClick: () => window.yogurt.nav.go(target) },
    })
    return () => { toasts.close(id) }
  }, [target, away, warning, temporary])
}
