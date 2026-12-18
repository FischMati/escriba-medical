import { useEffect } from 'react'
import { t } from '../../../shared/i18n'
import type { WidgetView } from '../../../shared/types'
import { toasts } from '../components/TrashToast'

/** The active note has an inline warning. Keep it reachable while browsing the rest of Medical. */
export function useRecordingNotice(view: WidgetView | null | undefined, route: string) {
  const target = view && `/note/${view.meetingId}`
  const away = target !== route
  const warning = view?.note?.text ?? (view?.micState === 'unconfirmed' ? t('Mic mute couldn’t be confirmed.')
    : view?.micState === 'still-off' ? t('Mic is still off.') : undefined)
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
