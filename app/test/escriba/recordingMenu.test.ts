import { expect, it, vi } from 'vitest'
import { createRecordingMenu } from '../../src/escriba/recordingMenu'
import { medicalCapabilities } from '../../src/escriba/capabilities'
import type { CalEvent } from '../../src/main/calendar'

const event: CalEvent = { id: 'scheduled', title: 'Synthetic event', start: 20, end: 120, attendees: [], url: ' https://example.test/join ' }
const setup = () => {
  const menu = createRecordingMenu()
  const actions = {
    active: vi.fn<() => string | undefined>(),
    events: vi.fn(async () => [event]),
    now: () => 50,
    existing: vi.fn<() => string | undefined>(),
    begin: vi.fn(() => ({ id: 'created' })),
    join: vi.fn(),
  }
  return { menu, actions }
}

it('keeps a native request until the main window is ready and consumes confirmation only once', async () => {
  const { menu, actions } = setup()
  expect(menu.current()).toBeUndefined()
  menu.request()
  const request = menu.current()!
  expect(menu.current()).toEqual(request)
  expect(actions.begin).not.toHaveBeenCalled()
  expect(await menu.respond(request.token, true, actions)).toEqual({ id: 'created' })
  expect(await menu.respond(request.token, true, actions)).toBeUndefined()
  expect(actions.begin).toHaveBeenCalledExactlyOnceWith(null)
  expect(actions.events).not.toHaveBeenCalled()
})

it.each([false, 'true', 1, null])('does not record or join after cancellation or invalid confirmation (%s)', async answer => {
  const { menu, actions } = setup()
  menu.request(event.id, undefined, true)
  const { token } = menu.current()!
  expect(await menu.respond(token, answer, actions)).toBeUndefined()
  expect(await menu.respond(token, true, actions)).toBeUndefined()
  expect(actions.begin).not.toHaveBeenCalled()
  expect(actions.join).not.toHaveBeenCalled()
})

it('never uses a previous confirmation for a different meeting or exposes its URL to the renderer', async () => {
  const { menu, actions } = setup()
  menu.request()
  const previous = menu.current()!
  menu.request(event.id, undefined, true)
  const request = menu.current()!
  expect(request).toEqual({ token: expect.any(Number), existing: false, eventId: event.id })
  expect(await menu.respond(previous.token, true, actions)).toBeUndefined()
  expect(actions.begin).not.toHaveBeenCalled()
  const moved = { ...event, id: 'moved', aliases: [event.id], url: ' https://example.test/moved ' }
  actions.events.mockResolvedValue([moved])
  expect(await menu.respond(request.token, true, actions)).toEqual({ id: 'created' })
  expect(actions.begin).toHaveBeenCalledExactlyOnceWith(moved)
  expect(actions.join).toHaveBeenCalledExactlyOnceWith('created', 'https://example.test/moved')
})

it.each([[], [{ ...event, declined: true }], [{ ...event, allDay: true }], [{ ...event, end: 49 }], [{ ...event, url: null }]])
  ('does not start or join if the event changed during the choice (%#)', async (...events: CalEvent[]) => {
    const { menu, actions } = setup()
    menu.request(event.id, undefined, true)
    actions.events.mockResolvedValue(events)
    expect(await menu.respond(menu.current()!.token, true, actions)).toEqual({ error: 'gone' })
    expect(actions.begin).not.toHaveBeenCalled()
    expect(actions.join).not.toHaveBeenCalled()
  })

it('never replaces a previously saved session with a new one without asking about recipients', async () => {
  const { menu, actions } = setup()
  menu.request(event.id, 'saved')
  const request = menu.current()!
  expect(request.existing).toBe(true)
  expect(await menu.respond(request.token, true, actions)).toEqual({ error: 'gone' })
  expect(actions.begin).not.toHaveBeenCalled()
})

it('does not join or retarget another session that started while waiting for confirmation', async () => {
  const { menu, actions } = setup()
  menu.request(event.id, undefined, true)
  actions.active.mockReturnValue('other')
  expect(await menu.respond(menu.current()!.token, true, actions)).toEqual({ id: 'other', alreadyRecording: true })
  expect(actions.begin).not.toHaveBeenCalled()
  expect(actions.join).not.toHaveBeenCalled()
})

it.each(['close', 'replace'])('invalidates even an in-flight calendar read on %s', async action => {
  const { menu, actions } = setup()
  menu.request(event.id, undefined, true)
  const result = menu.respond(menu.current()!.token, true, actions)
  if (action === 'close') menu.clear()
  else menu.request()
  expect(await result).toBeUndefined()
  expect(actions.begin).not.toHaveBeenCalled()
  expect(actions.join).not.toHaveBeenCalled()
})

it('keeps the Medical calendar off outside the explicit synthetic agenda fixture', () => {
  const granted = { YOGURT_FAKE_CALENDAR: 'granted' }
  for (const os of ['darwin', 'win32', 'linux']) {
    expect(medicalCapabilities(os).calendar).toBe(false)
    expect(medicalCapabilities(os, granted).calendar).toBe(false)
    expect(medicalCapabilities(os, { YOGURT_FAKE: '1' }).calendar).toBe(false)
    expect(medicalCapabilities(os, { YOGURT_FAKE: '1', ...granted })).toMatchObject({ calendar: true, calendarLink: false })
  }
})
