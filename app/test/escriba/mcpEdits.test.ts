import { describe, expect, it, vi } from 'vitest'
import { listTurns, proposal, type EditSnapshot } from '../../src/escriba/mcpEdits'
import { protectedDocument } from '../../src/escriba/protectedReading'

function fixture(): EditSnapshot {
  const rows: EditSnapshot['rows'] = [{ localId: 9, seq: 41, startMs: 12, endMs: 500, hidden: false,
    text: '👋 Hola, Ana. Hola, 💡', speaker: 'Ana / Raúl', track: 'them', turns: [[0, 'Raúl'], [13, 'Ana']] }]
  return { ...protectedDocument(rows, [], { title: 'Ensayo', summary: null })!, rows, title: 'Ensayo', shared: true, mine: true }
}

describe('propuestas de cambios protegidos', () => {
  it('lista solo el texto autorizado, con grupos estables y sin nombres', () => {
    const data = fixture()
    const page = listTurns(data, 'rev', {}, false)!
    expect(page).not.toMatch(/Ana|Raúl|localId|original/)
    expect(JSON.parse(page).turnos[0]).toEqual({ turno: 1, grupo: 1, voz: 'R', texto: '👋 Hola, A. ' })
    expect(listTurns(data, 'rev', { desde: 0 }, false)).toBeNull()
    expect(listTurns(data, 'rev', { id: 1 }, false)).toBeNull()
  })
  it('conserva la inicial original y recalcula el límite de voz en puntos Unicode', () => {
    const data = fixture()
    const correctText = vi.fn()
    const edit = proposal(data, 'proponer_texto', { turno: 1, buscar: '. ', reemplazo: ' 👋. ' })!
    expect(edit.changes[0].after).toBe('👋 Hola, Ana 👋. ')
    edit.apply({ correctText, applyAssignments: vi.fn() }, 'solo-esta', 6)
    expect(correctText).toHaveBeenCalledWith('solo-esta', 6, data.rows[0], '👋 Hola, Ana 👋. Hola, 💡', [0, 15])
    for (const buscar of ['A', 'A.', 'Ana', 'inexistente']) {
      expect(proposal(data, 'proponer_texto', { turno: 1, buscar, reemplazo: 'otro' })).toBeNull()
    }
    expect(proposal({ ...data, mine: false }, 'proponer_texto', { turno: 1, buscar: 'Hola', reemplazo: 'Buen día' })).toBeNull()
  })
  it('permite reasignar un turno sin tocar los demás y rechaza campos ambiguos', () => {
    const data = fixture()
    const applyAssignments = vi.fn()
    const edit = proposal(data, 'proponer_voz', { turnos: [2], vozDestino: 1 })!
    edit.apply({ correctText: vi.fn(), applyAssignments }, 'solo-esta', 6)
    expect(applyAssignments).toHaveBeenCalledWith('solo-esta', 6, { 41: [[0, 'Raúl'], [13, 'Raúl']] })
    for (const input of [{ grupo: 1, turnos: [1] }, { turnos: [3] }, { turnos: [1, 1] }, { grupo: 1, vozDestino: 2 }, { grupo: 1, id: 'otro' }]) {
      expect(proposal(data, 'proponer_voz', { ...input, nombre: 'Voz 2' })).toBeNull()
    }
  })
})
