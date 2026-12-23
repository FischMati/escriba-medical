import { describe, expect, it, vi } from 'vitest'
import { openStore } from '../../src/escriba/medicalStore'
import type { EscribaNativeBridge } from '../../src/escriba/bridge'
import { SessionPlans } from '../../src/escriba/sessionPlans'

function sample() {
  const store = openStore(':memory:')
  const meeting = store.createMeeting({
    title: 'Prueba', state: 'recording', startedAt: 100, endedAt: null, app: null,
    attendees: [{ name: 'Sol', email: null }], eventId: null,
  })
  const id = meeting.id
  const bridge = {
    contactsList: () => ['uno', 'dos'].map(id => ({ id, displayName: 'Sol', status: 'active' })),
    divisionInfo: vi.fn((): { mine: boolean; participants: { id: string }[] } | null => null),
    vaultExportLegacySessions: () => [{ id, title: 'Prueba', isMine: false }],
    syncRequestTitle: vi.fn(),
  }
  const plans = new SessionPlans(store, () => bridge as unknown as EscribaNativeBridge)
  const stop = () => {
    store.updateMeeting(id, { state: 'done', endedAt: 5100 })
    store.addSegments([{ meetingId: id, text: 'Una frase de ejemplo.', track: 'them', startMs: 0, endMs: 5000, speaker: 'Sol' }])
  }
  return { id, store, plans, bridge, stop }
}

describe('Sincronizar una grabación', () => {
  it('la lista del resumen y el nombre de una voz nunca habilitan un envío', () => {
    const { id, plans, stop } = sample()
    const share = vi.fn()
    stop()
    expect(plans.finish(id, share)).toBe(false)
    expect(share).not.toHaveBeenCalled()
    expect(() => plans.plan(id, 'uno')).toThrow()
  })
  it('distingue contactos con el mismo nombre y espera el texto final', () => {
    const { id, store, plans, bridge, stop } = sample()
    const share = vi.fn()
    plans.plan(id, 'dos')
    expect(plans.finish(id, share)).toBe(false)
    stop()
    store.updateMeeting(id, { transcriptionPending: true })
    expect(plans.finish(id, share)).toBe(false)
    expect(share).not.toHaveBeenCalled()
    store.updateMeeting(id, { transcriptionPending: false })
    const reopened = new SessionPlans(store, () => bridge as unknown as EscribaNativeBridge)
    reopened.flush(share)
    reopened.flush(share)
    expect(share).toHaveBeenCalledExactlyOnceWith(id, ['dos'])
    expect(reopened.planned(id)).toBeNull()
  })
  it('cancelar, desvincular o mandar a la papelera impide compartir', () => {
    for (const how of ['cancelar', 'desvincular', 'papelera']) {
      const { id, store, plans, stop } = sample()
      const share = vi.fn()
      plans.plan(id, 'uno')
      if (how === 'cancelar') plans.plan(id, null)
      if (how === 'desvincular') plans.forget('uno')
      stop()
      if (how === 'papelera') store.db.prepare('UPDATE meetings SET trashed_at=9000 WHERE id=?').run(id)
      plans.flush(share)
      expect(share).not.toHaveBeenCalled()
    }
  })
  it('recupera un título pendiente y conserva el cambio concurrente del autor', () => {
    const { id, plans, bridge, stop } = sample()
    stop()
    bridge.divisionInfo.mockReturnValue({ mine: false, participants: [{ id: 'dos' }] })
    plans.propose(id, 'Segundo encuentro')
    expect(() => plans.propose(id, 'Otro')).toThrow()
    plans.flush(vi.fn())
    plans.flush(vi.fn())
    expect(bridge.syncRequestTitle).toHaveBeenCalledExactlyOnceWith(id, 'dos', 'Prueba', 'Segundo encuentro')
    expect(plans.reconcile(id, 'Prueba')).toBe('Segundo encuentro')
    expect(plans.reconcile(id, 'Nuevo')).toBe('Nuevo')
    expect(plans.pending(id)).toBeUndefined()
  })
})
