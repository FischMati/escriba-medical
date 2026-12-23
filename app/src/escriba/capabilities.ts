import { capabilities, type Capabilities } from '../shared/platform'

/**
 * What Medical takes from Yogurt on each computer. No calendar: sessions are started by hand.
 * Only tests that inject synthetic events can exercise the shared agenda controls.
 */
export function medicalCapabilities(platform: string, env: Record<string, string | undefined> = {}): Capabilities {
  const calendar = env.YOGURT_FAKE === '1' && env.YOGURT_FAKE_CALENDAR === 'granted'
  return { ...capabilities(platform), calendar, calendarLink: false }
}
