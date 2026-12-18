import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { formatTrayTime, hasTrayHost, nextTrayEvent, trayItems, trayLook, trayTitle } from '../src/main/trayMenu'
import { LOCALES, setLanguage, t } from '../src/shared/i18n'
import type { MicsView } from '../src/shared/types'
const now = new Date(2026, 10, 9, 13).getTime()
const event = { id: 'event', title: 'Launch planning', start: now + 3600000, end: now + 7200000, attendees: [], url: 'https://example.com/call' }
const mics: MicsView = { choice: null, using: 'Built-in microphone', defaultName: 'Built-in microphone', devices: [
  { id: 'built-in', name: 'Built-in microphone', isDefault: true }, { id: 'usb', name: 'USB microphone', isDefault: false },
] }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); setLanguage('en') })
afterEach(() => vi.useRealTimers())
it('idle has recording, Ask, disabled empty Recent and navigation in the approved order', () => {
  const items = trayItems(null)
  expect(items.map(i => i.id)).toEqual(['new', 'ask', 'recent', 'microphone', 'sep', 'open', 'settings', 'sep', 'quit'])
  expect(items[0]).toMatchObject({ label: 'New recording', enabled: true })
  expect(items.find(i => i.id === 'recent')).toMatchObject({ enabled: false, submenu: [] })
  expect(items.find(i => i.id === 'settings')?.accelerator).toBe('Command+,')
})
it('includes solo blocks and puts each timed event’s call actions in its own submenu', () => {
  const personal = { ...event, attendees: [], url: null }
  expect(nextTrayEvent([personal], now)).toBe(personal)
  expect(nextTrayEvent([{ ...event, end: now }], now)).toBeUndefined()
  expect(nextTrayEvent([event, { ...event, id: 'live', start: now - 1000 }], now)?.id).toBe('live')
  const menu = trayItems(null, [event])
  expect(menu.slice(0, 4).map(i => i.id)).toEqual(['day', 'next', 'sep', 'new'])
  expect(menu[0]).toMatchObject({ label: 'Today', enabled: false })
  expect(menu[1]).toMatchObject({ label: '2:00 PM · Launch planning', enabled: true, submenu: [
    { id: 'join', label: 'Join and record', enabled: true, eventId: event.id },
    { id: 'record', label: 'Record', enabled: true, eventId: event.id },
  ] })
})
it('offers Record for a solo block before and during it, but not after it ends', () => {
  for (const start of [event.start, now - 1000]) {
    const row = trayItems(null, [{ ...event, start, url: null }])[1]
    expect(row.submenu).toEqual([{ id: 'record', label: 'Record', enabled: true, eventId: event.id }])
  }
  const ended = trayItems(null, [{ ...event, start: now - 3600000, end: now, url: null }])[1]
  expect(ended).toMatchObject({ label: '12:00 PM · Launch planning', enabled: false })
  expect(ended.submenu).toBeUndefined()
})
it('shows the same remaining time in the title and every ongoing menu row, rounding up the last minute', () => {
  for (const [remaining, time] of [[65 * 60_000, '1h 5m'], [8 * 60_000, '8m'], [60_000, '1m'], [1, '1m']] as const) {
    const live = { ...event, start: now - 60_000, end: now + remaining }
    expect(trayTitle(null, live, now)).toBe(`Launch planning · ${time} left`)
    expect(trayTitle(null, live, now, formatTrayTime, false)).toBe(`${time} left`)
    expect(trayItems(null, [live], [], now).find(i => i.id === 'next')?.label).toBe(`12:59 PM · Launch planning · ${time} left`)
  }
  expect(trayTitle(null, { ...event, start: now - 60_000, end: now }, now)).toBe('')
})
it('prefers a linked ongoing meeting, then the later start, with a stable tie and future meetings still chronological', () => {
  const earlier = { ...event, id: 'earlier', title: 'Earlier', start: now - 30 * 60_000, end: now + 8 * 60_000 }
  const later = { ...earlier, id: 'later', title: 'Later', start: now - 10 * 60_000, end: now + 15 * 60_000 }
  const noLink = { ...later, url: null, attendees: [{ name: 'Guest', email: null }] }
  expect(nextTrayEvent([noLink, earlier, event], now)).toBe(earlier)
  expect(nextTrayEvent([earlier, later, event], now)).toBe(later)
  expect(nextTrayEvent([noLink, { ...earlier, url: null, attendees: noLink.attendees }], now)).toBe(noLink)
  const tied = { ...later, id: 'z' }
  expect(nextTrayEvent([tied, later], now)).toBe(later)
  expect(nextTrayEvent([later, tied], now)).toBe(later)
  const future = { ...event, id: 'sooner', start: now + 60_000, url: null, attendees: noLink.attendees }
  expect(nextTrayEvent([event, future], now)).toBe(future)
  expect(trayItems(null, [earlier, later, future], [], now).filter(i => i.id === 'next').map(i => i.label)).toEqual([
    '12:30 PM · Earlier · 8m left', '12:50 PM · Later · 15m left', '1:01 PM · Launch planning',
  ])
})
it('localizes remaining time with and without a title in all interface languages', () => {
  const live = { ...event, start: now, end: now + 65 * 60_000 }
  for (const { id } of LOCALES) {
    setLanguage(id)
    const title = trayTitle(null, live, now)
    const hidden = trayTitle(null, live, now, formatTrayTime, false)
    expect(title).toContain(hidden)
    expect(title).not.toMatch(/\{(?:title|time)\}/)
    if (id !== 'en') expect(title).not.toContain(' left')
    expect(trayItems(null, [live], [], now).find(i => i.id === 'next')?.label).toBe(`${formatTrayTime(now, false)} · ${title}`)
  }
})
it('keeps recording controls first and the agenda read-only while recording or paused', () => {
  const next = { ...event, start: now + 25 * 60_000 }
  const later = { ...event, id: 'later', title: 'Review' }
  for (const paused of [false, true]) {
    const items = trayItems({ elapsedMs: 723000, title: 'Standup', paused }, [later, next])
    expect(items.map(i => i.id)).toEqual(['status', 'pause', 'stop', 'sep', 'day', 'next', 'next', 'sep', 'ask', 'recent', 'microphone', 'sep', 'open', 'settings', 'sep', 'quit'])
    expect(items[0]).toMatchObject({ enabled: false, label: `${paused ? 'Paused' : 'Recording'} · Standup · 12:03` })
    expect(items[1].label).toBe(paused ? 'Resume recording' : 'Pause recording')
    expect(items[2].label).toBe('Stop recording')
    expect(items[4]).toEqual({ id: 'day', label: 'Today', enabled: false })
    expect(items.filter(i => i.id === 'next').every(i => !i.enabled && !i.submenu)).toBe(true)
    expect(trayItems({ elapsedMs: 723000, title: 'Standup', paused }).map(i => i.id)).toEqual(['status', 'pause', 'stop', 'sep', 'ask', 'recent', 'microphone', 'sep', 'open', 'settings', 'sep', 'quit'])
  }
})
it('prioritizes a recorded ongoing event by alias, while a future recording never beats an ongoing event', () => {
  const own = { ...event, id: 'copy', aliases: ['own'], start: now - 60_000, url: null }
  const linked = { ...event, id: 'call', start: now - 60_000 }
  expect(nextTrayEvent([linked, own], now, { eventId: 'own' })).toBe(own)
  expect(nextTrayEvent([linked, { ...own, start: now + 60_000 }], now, { eventId: 'own' })).toBe(linked)
  expect(nextTrayEvent([linked, own], now, { eventId: null })).toBe(linked)
  expect(nextTrayEvent([{ ...own, declined: true }, { ...linked, allDay: true }], now)).toBeUndefined()
})
it.each([null, { title: 'Notes', elapsedMs: 723000, paused: false }, { title: 'Notes', elapsedMs: 723000, paused: true }])('puts microphone choices after the recording group for %j', active => {
  const items = trayItems(active, [event], [], now, 'darwin', undefined, mics)
  const at = items.findIndex(i => i.id === 'microphone')
  expect(items.slice(at - 2, at + 3).map(i => i.id)).toEqual(['ask', 'recent', 'microphone', 'sep', 'open'])
  expect(items[at]).toMatchObject({ label: 'Microphone', enabled: true, submenu: [
    { id: 'mic:', label: 'Auto · Built-in microphone', checked: true, enabled: true },
    { id: 'mic:built-in', label: 'Built-in microphone', checked: false, enabled: true },
    { id: 'mic:usb', label: 'USB microphone', checked: false, enabled: true },
  ] })
})
it('checks only the chosen microphone and keeps Auto available without devices', () => {
  const choices = (view?: MicsView) => trayItems(null, undefined, [], now, 'darwin', undefined, view).find(i => i.id === 'microphone')!.submenu!
  expect(choices({ ...mics, choice: 'usb', using: 'USB microphone' }).filter(i => i.checked).map(i => i.id)).toEqual(['mic:usb'])
  expect(choices({ devices: [], choice: null, using: null, defaultName: null })).toEqual([
    { id: 'mic:', label: 'Auto', checked: true, enabled: true },
  ])
  expect(choices()[0].enabled).toBe(false)
})
it.each(['darwin', 'win32', 'linux'])('%s keeps Auto’s resolved device in its label without native subtitles', os => {
  const auto = trayItems(null, undefined, [], now, os, undefined, mics).find(i => i.id === 'microphone')!.submenu![0]
  expect(auto).toMatchObject({ label: 'Auto · Built-in microphone', checked: true })
})
it('Recent keeps the last five by start, with reusable dates and note targets', () => {
  const recent = Array.from({ length: 7 }, (_, i) => ({ id: String(i), title: `Note ${i}`, startedAt: now - i * 86400000 })).reverse()
  const submenu = trayItems(null, undefined, recent).find(i => i.id === 'recent')!.submenu!
  expect(submenu).toHaveLength(5)
  expect(submenu[0]).toMatchObject({ id: 'note:0', label: 'Note 0 · Today' })
  expect(submenu[1].label).toBe('Note 1 · Yesterday')
  expect(submenu[4].label).toBe('Note 4 · Nov 5')
})
it('lists only today chronologically, including ended and overnight blocks, and rolls over at local midnight', () => {
  const at = new Date(2026, 11, 8, 23, 30).getTime()
  const meeting = (id: string, day: number, hour: number) => {
    const start = new Date(2026, 11, day, hour).getTime()
    return { ...event, id, title: id, start, end: start + 3600000 }
  }
  const events = [meeting('Earlier', 8, 9), meeting('Overnight', 8, 23), meeting('Tomorrow', 9, 9)]
  events[1].end += 3600000
  const menu = trayItems(null, [...events].reverse(), [], at)
  expect(menu.filter(i => i.id === 'next').map(i => i.label)).toEqual(['9:00 AM · Earlier', '11:00 PM · Overnight · 1h 30m left'])
  expect(menu[1].enabled).toBe(false)
  expect(menu[2].submenu?.map(i => i.eventId)).toEqual(['Overnight', 'Overnight'])
  const midnight = new Date(2026, 11, 9).getTime()
  expect(trayItems(null, events, [], midnight).filter(i => i.id === 'next').map(i => i.label)).toEqual(['11:00 PM · Overnight · 1h left', '9:00 AM · Tomorrow'])
})
it('keeps every timed event today, including blocks, with no eight-row cap', () => {
  const meetings = Array.from({ length: 12 }, (_, i) => ({ ...event, id: String(i), start: now + (i + 1) * 60_000 }))
  const menu = trayItems(null, [{ ...event, declined: true }, { ...event, id: 'block', url: null }, ...meetings.reverse()])
  expect(menu.filter(i => i.id === 'next')).toHaveLength(13)
  expect(menu.filter(i => i.id === 'next').map(i => i.submenu?.[0]?.eventId)).toEqual([...Array.from({ length: 12 }, (_, i) => String(i)), 'block'])
})
it('says No events for an empty day and omits the agenda when disabled', () => {
  expect(trayItems(null, [{ ...event, declined: true }]).slice(0, 2).map(i => i.label)).toEqual(['Today', 'No events'])
  expect(trayItems(null).some(i => i.id === 'day')).toBe(false)
})
it('uses the supplied regional clock for meeting rows and the interface language for day labels', () => {
  setLanguage('fr')
  const tomorrow = new Date(2026, 10, 10, 14, 30).getTime()
  const events = [event, { ...event, id: 'later', start: tomorrow, end: tomorrow + 60_000 }]
  const menu = trayItems(null, events, [], now, 'darwin', (ms, dated) => formatTrayTime(ms, dated, 'en-GB'))
  expect(menu[1].label).toBe('14:00 · Launch planning')
  expect(menu.find(i => i.id === 'day')?.label).toBe(t('Today'))
})
it('localizes today’s all-day summary in every interface language', () => {
  for (const { id } of LOCALES) {
    setLanguage(id)
    const menu = trayItems(null, [{ ...event, title: 'Holiday', allDay: true }])
    expect(menu[0].label).toBe(t('All day · {titles}', { titles: 'Holiday' }))
    expect(menu[0].label).not.toMatch(/\{titles\}/)
    if (id !== 'en') expect(menu[0].label).not.toContain('All day')
  }
})
it('keeps elapsed time out of the recording title and names the paused state', () => {
  expect(trayTitle(null)).toBe('')
  expect(trayTitle({ paused: false })).toBe('')
  expect(trayTitle({ paused: true })).toBe('Paused')
  expect(trayLook('darwin', { paused: false }, 3661000).tooltip).toBe('Escriba Medical is recording · 1:01:01')
})

describe('Windows and Linux tray', () => {
  it('Settings shows Ctrl there and ⌘ on a Mac', () => {
    const settings = (os?: string) => trayItems(null, undefined, [], Date.now(), os).find(i => i.id === 'settings')?.accelerator
    expect([settings(), settings('darwin'), settings('win32'), settings('linux')]).toEqual(['Command+,', 'Command+,', 'Ctrl+,', 'Ctrl+,'])
  })
  it('a Mac keeps its template icon and moves recording elapsed time into the tooltip', () => {
    expect(trayLook('darwin', null, 0)).toEqual({ icon: 'tray', template: true, title: '', tooltip: 'Yogurt' })
    expect(trayLook('darwin', { paused: false }, 723000)).toEqual({ icon: 'tray', template: true, title: '', tooltip: 'Escriba Medical is recording · 12:03' })
    expect(trayLook('darwin', { paused: true }, 723000)).toEqual({ icon: 'tray-titled', template: true, title: 'Paused', tooltip: 'Recording paused · 12:03' })
  })
  // Each tooltip change makes Electron's Linux tray send its whole menu again, and GNOME redraws an open menu: a clock in
  // the tooltip made the open menu blink every second while recording (#265). So the Linux tooltip doesn't tick.
  it('on Linux the tooltip of a running recording stays the same from second to second', () => {
    const at = (ms: number) => trayLook('linux', { paused: false }, ms).tooltip
    expect(new Set([at(723000), at(724000), at(3_600_000)]).size).toBe(1)
  })

  it('shows the selected live calendar event during recording, keeping Paused ahead of it', () => {
    const live = { ...event, start: now - 60_000, end: now + 8 * 60_000 }
    const active = { paused: false, eventId: live.id }
    expect(trayLook('darwin', active, 723000, live, now)).toMatchObject({ title: 'Launch planning · 8m left', tooltip: 'Escriba Medical is recording · 12:03' })
    expect(trayLook('darwin', active, 723000, live, now, formatTrayTime, false).title).toBe('8m left')
    for (const next of [undefined, event, { ...live, end: now }]) {
      expect(trayLook('darwin', active, 723000, next, now).title).toBe('')
    }
    expect(trayLook('darwin', { paused: false, eventId: null }, 723000, live, now).title).toBe('Launch planning · 8m left')
    expect(trayLook('darwin', { ...active, paused: true }, 723000, live, now).title).toBe('Paused')
  })
  it('elsewhere a colour icon, a recording one while it records, and the time in the tooltip (no title there)', () => {
    for (const os of ['win32', 'linux']) {
      expect(trayLook(os, null, 0)).toEqual({ icon: 'tray-color', template: false, title: null, tooltip: 'Yogurt' })
      // Linux: no running clock (#265), see the next test
      expect(trayLook(os, { paused: false }, 723000)).toEqual({ icon: 'tray-recording', template: false, title: null, tooltip: os === 'linux' ? 'Escriba Medical is recording' : '● 12:03' })
      expect(trayLook(os, { paused: true }, 723000)).toEqual({ icon: 'tray-color', template: false, title: null, tooltip: 'Paused' })
    }
  })
  it('Linux has a tray only when a StatusNotifier host answers (GNOME needs its AppIndicator extension)', () => {
    expect(hasTrayHost('method return time=1 sender=org.freedesktop.DBus\n   boolean true\n')).toBe(true)
    expect(hasTrayHost('method return\n   boolean false\n')).toBe(false)
    expect(hasTrayHost('')).toBe(false)
  })
})

describe('idle meeting title', () => {
  const min = 60_000
  it.each([
    [1440 + 1 / 60, 'Nov 10 1:00 PM'], [1440, 'in 24 h'], [1439, 'in 23 h 59 m'],
    [530, 'in 8 h 50 m'], [360, 'in 6 h'], [121, 'in 2 h 1 m'], [83, 'in 1 h 23 m'], [60 + 1 / 60, 'in 1 h 1 m'], [60, 'in 1 h'], [30, 'in 30 m'],
    [5, 'in 5 m'], [1, 'in 1 m'], [1 / 60, 'in 1 m'], [0, '30m left'], [-29, '1m left'], [-30, ''],
  ] as const)('%s minutes until the meeting', (offset, when) => {
    const start = now + offset * min
    const next = nextTrayEvent([{ ...event, start, end: start + 30 * min }], now)
    const line = when ? `Launch planning · ${when}` : ''
    expect(trayLook('darwin', null, 0, next, now)).toMatchObject({ title: line, icon: line ? 'tray-titled' : 'tray' })
    for (const os of ['linux', 'win32']) {
      const look = trayLook(os, null, 0, next, now)
      expect(look.title).toBeNull()
      expect(look.tooltip).toBe(line || trayLook(os, null, 0).tooltip)
    }
  })

  // Settings → General "Hide Yogurt from screen shares during calls": the icon steps aside during calls only, so it shows no meeting name
  it.each([
    [360, 'in 6 h'], [30, 'in 30 m'], [0, '30m left'], [24 * 60, 'in 24 h'],
    [24 * 60 + 1 / 60, 'Nov 10 1:00 PM'], [-30, ''],
  ] as const)('names no meeting %s minutes before it while Yogurt hides from screen sharing', (offset, when) => {
    const start = now + offset * min
    const next = nextTrayEvent([{ ...event, start, end: start + 30 * min }], now)
    expect(trayTitle(null, next, now, formatTrayTime, false)).toBe(when)
    expect(trayLook('darwin', null, 0, next, now, formatTrayTime, false)).toMatchObject({ title: when, icon: when ? 'tray-titled' : 'tray' })
    for (const os of ['linux', 'win32']) expect(trayLook(os, null, 0, next, now, formatTrayTime, false).tooltip).toBe(when || 'Yogurt')
    // Elapsed time stays in the tooltip when names are hidden.
    expect(trayLook('darwin', { paused: false }, 723000, undefined, now, formatTrayTime, false).title).toBe('')
    expect(trayLook('win32', { paused: false }, 723000, undefined, now, formatTrayTime, false).tooltip).toBe('● 12:03')
  })

  it('shows the next date after the last meeting ends, through the seventh local date', () => {
    const at = new Date(2026, 10, 19, 17, 15).getTime()
    const meeting = (day: number, hour: number) => {
      const start = new Date(2026, 10, day, hour).getTime()
      return { ...event, title: 'Quarterly review', start, end: start + 30 * min }
    }
    const ended = meeting(19, 16), tomorrow = meeting(20, 9), monday = meeting(23, 14)
    const last = meeting(26, 23), outside = meeting(27, 0)
    expect(nextTrayEvent([ended, outside], at)).toBeUndefined()
    expect(nextTrayEvent([outside, last], at)).toBe(last)
    expect(nextTrayEvent([last, monday], at)).toBe(monday)
    const next = nextTrayEvent([monday, ended, tomorrow], at)
    for (const os of ['darwin', 'linux', 'win32']) {
      const look = trayLook(os, null, 0, next, at)
      expect(look.title ?? look.tooltip).toBe('Quarterly review · in 15 h 45 m')
    }
    const menu = trayItems(null, next ? [next] : [], [], at)
    expect(menu[0]).toMatchObject({ id: 'day', label: 'Today', enabled: false })
    expect(menu[1]).toMatchObject({ id: 'day', label: 'No events', enabled: false })
    expect(menu.slice(0, 4).map(i => i.id)).toEqual(['day', 'day', 'sep', 'new'])
    expect(trayTitle(null, { ...monday, title: 'W'.repeat(40) }, at)).toBe('W'.repeat(21) + '… · Nov 23 2:00 PM')
  })

  it('keeps a meeting that started yesterday until its actual end', () => {
    const at = new Date(2026, 10, 20, 0, 5).getTime()
    const overnight = { ...event, start: at - 15 * min, end: at + 5 * min }
    expect(trayTitle(null, nextTrayEvent([overnight], at), at)).toBe('Launch planning · 5m left')
    expect(trayItems(null, [overnight], [], at)[1].submenu?.[0]).toMatchObject({ id: 'join', enabled: true })
  })

  it('uses regional date order and a 24-hour clock', () => {
    const at = new Date(2026, 10, 19, 10).getTime(), start = new Date(2026, 10, 20, 14, 30).getTime()
    const next = { ...event, start, end: start + 30 * min }
    expect(trayTitle(null, next, at, (ms, dated) => formatTrayTime(ms, dated, 'en-GB'))).toBe('Launch planning · 20 Nov 14:30')
    expect(formatTrayTime(start, false, 'en-US', false)).toBe('14:30')
    expect(formatTrayTime(start, false, 'en-GB', true)).toMatch(/2:30\s*pm/i)
  })

  it('reads a system locale with keywords, such as the Mac region override en-US@rg=eszzzz, instead of throwing', () => {
    const start = new Date(2026, 10, 20, 14, 30).getTime()
    expect(formatTrayTime(start, true, 'en-US@rg=eszzzz')).toBe('20 Nov 14:30')
    expect(formatTrayTime(start, false, 'en-US@calendar=gregorian;rg=gbzzzz')).toBe('14:30')
    expect(formatTrayTime(start, false, 'en-US@calendar=gregorian')).toMatch(/2:30\s*pm/i)
  })

  it('keeps the countdown and whole characters when shortening a single-line title', () => {
    const cluster = '👩🏽‍💻'
    const title = (name: string) => trayTitle(null, { ...event, title: name }, now)
    expect(title(cluster.repeat(22))).toBe(cluster.repeat(22) + ' · in 1 h')
    expect(title(cluster.repeat(23))).toBe(cluster.repeat(21) + '… · in 1 h')
    expect(title('    ')).toBe('Meeting · in 1 h')
    expect(title('Weekly\n sync')).toBe('Weekly sync · in 1 h')
  })

  it('uses the interface language for the sentence and compact time units', () => {
    setLanguage('zh-TW')
    expect(trayTitle(null, { ...event, start: now + 45 * min }, now).replace(/\s/g, '')).toBe('Launchplanning·45分鐘後')
  })

  it('keeps the localized pause label and elapsed hover details during a live meeting', () => {
    setLanguage('fr')
    const live = { ...event, start: now }
    for (const paused of [false, true]) {
      expect(trayLook('darwin', { paused, eventId: live.id }, 754000, live, now).title).toBe(paused ? 'En pause' : trayTitle(null, live, now))
      expect(trayLook('win32', { paused }, 754000, live, now).tooltip).toBe(paused ? 'En pause' : '● 12:34')
      expect(trayLook('linux', { paused }, 754000, live, now).tooltip).toBe(paused ? 'En pause' : t('Yogurt is recording'))
    }
  })

  it('omits a declined invitation and stays empty without an eligible event', () => {
    const declined = { ...event, start: now, declined: true }
    expect(nextTrayEvent([declined, event], now)).toBe(event)
    expect(trayTitle(null, nextTrayEvent([declined], now), now)).toBe('')
    expect(trayTitle(null, nextTrayEvent([], now), now)).toBe('')
  })
})

it('picks a noon 1:1 over lunch and a long travel block, then returns to the travel block', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 11, h, m).getTime()
  const travel = { ...event, id: 'travel', title: 'Travel day', start: at(3, 45), end: at(17, 15), url: null }
  const lunch = { ...travel, id: 'lunch', title: 'Lunch block', start: at(12), end: at(13) }
  const weekly = { ...lunch, id: 'weekly', title: 'Weekly sync', attendees: [{ name: 'Guest', email: 'guest@example.test' }] }
  const events = [travel, lunch, weekly]
  expect(nextTrayEvent(events, at(12, 52))).toBe(weekly)
  expect(trayTitle(null, nextTrayEvent(events, at(12, 52)), at(12, 52))).toBe('Weekly sync · 8m left')
  expect(trayTitle(null, nextTrayEvent(events, at(13, 30)), at(13, 30))).toBe('Travel day · 3h 45m left')
  expect(trayItems(null, events, [], at(12, 52)).filter(i => i.id === 'next').map(i => i.label)).toEqual([
    '3:45 AM · Travel day · 4h 23m left', '12:00 PM · Lunch block · 8m left', '12:00 PM · Weekly sync · 8m left',
  ])
  const call = { ...lunch, id: 'call', url: 'https://example.com/call' }
  expect(nextTrayEvent([...events, call], at(12, 52))).toBe(call)
  expect(nextTrayEvent([...events, call], at(12, 52), { eventId: travel.id })).toBe(travel)
  const self = { ...lunch, ownEmail: 'self@example.test', attendees: [{ name: 'Self', email: 'SELF@example.test' }] }
  expect(nextTrayEvent([self, weekly], at(12, 52))).toBe(weekly)
  expect(nextTrayEvent([lunch, { ...travel, solo: true, attendees: weekly.attendees }], at(12, 52))).toBe(lunch)
  const shorter = { ...lunch, id: 'shorter', end: at(12, 55) }
  expect(nextTrayEvent([lunch, shorter], at(12, 52))).toBe(shorter)
  const later = { ...lunch, id: 'later', start: at(12, 30), end: at(15) }
  expect(nextTrayEvent([shorter, later], at(12, 52))).toBe(later)
  expect(nextTrayEvent([lunch, weekly, call], at(11))).toBe(call)
  expect(nextTrayEvent([lunch, weekly], at(11))).toBe(weekly)
})

it('summarizes all-day events once at the top, including multiday events, but never selects them for the title', () => {
  const start = new Date(2026, 11, 11).getTime(), end = new Date(2026, 11, 12).getTime(), at = start + 12 * 3600000
  const holiday = { ...event, id: 'holiday', title: 'Holiday', start, end, allDay: true }
  const trip = { ...holiday, id: 'trip', title: 'Trip', start: new Date(2026, 11, 10).getTime() }
  const tomorrow = { ...holiday, id: 'tomorrow', title: 'Tomorrow', start: end, end: new Date(2026, 11, 13).getTime() }
  const events = [holiday, trip, tomorrow, { ...holiday, id: 'declined', title: 'Declined', declined: true }]
  const menu = trayItems({ title: 'Notes', elapsedMs: 1000 }, events, [], at)
  expect(menu[0]).toMatchObject({ label: 'All day · Trip, Holiday', enabled: false })
  expect(menu[2]).toMatchObject({ id: 'status' })
  expect(menu.filter(i => i.id === 'next')).toEqual([])
  expect(menu.some(i => /Tomorrow|Declined/.test(i.label))).toBe(false)
  expect(nextTrayEvent(events, at)).toBeUndefined()
  expect(trayTitle(null, holiday, at)).toBe('')
  expect(trayItems(null, events, [], end)[0].label).toBe('All day · Tomorrow')
})
