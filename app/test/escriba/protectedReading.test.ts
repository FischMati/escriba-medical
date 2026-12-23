import { describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { configureAntigravity } from '../../src/escriba/antigravityConfig'
import { protectedDocument, protectedServer } from '../../src/escriba/protectedReading'

const protectedReading = (lines: Parameters<typeof protectedDocument>[0], otherNames: string[] = []) =>
  protectedDocument(lines, otherNames, { title: 'Ensayo', summary: null })?.text.replace('Título\nEnsayo\n\nTranscripción\n', '') ?? null
const noEdits = { tools: [], call: () => null }

describe('Lectura protegida en Antigravity', () => {
  it('entrega la conversación en orden y solo cambia nombres de participantes', () => {
    const text = '  ¿Viernes 10:30?  Laura y Farida, DNI 44000333, +54 11 5555 5555.\nhttps://ejemplo.test/nota  '
    const lines = [
      { track: 'me', speaker: 'Matías', text: 'vos sos Farid y sos un buen psicólogo' },
      { track: 'them', speaker: 'Farid', text: 'Matias, no. No me ayudó. ¿Me siento mejor?' },
      { track: 'them', speaker: 'Farid', text },
      { track: 'me', speaker: null, text: 'eco', hidden: true },
      { track: 'me', speaker: 'Matías', text: 'Sin palabras clave.' },
    ]
    expect(protectedReading(lines)).toBe([
      'M: vos sos F y sos un buen psicólogo', 'F: M, no. No me ayudó. ¿Me siento mejor?',
      'F: ' + text, 'M: Sin palabras clave.',
    ].join('\n'))
    expect(protectedDocument([lines[0]], ['Laura'], { title: 'Matías y Laura', summary: 'Farid citó a Laura.' })?.text)
      .toBe('Título\nM y L\n\nResumen\nFarid citó a L.\n\nTranscripción\nM: vos sos Farid y sos un buen psicólogo')
    expect(lines[0].text).toContain('Farid')
    expect(protectedReading([lines[3]])).toBeNull()
  })

  it('respeta los límites de palabra, tildes, nombres compuestos, honoríficos y varias voces', () => {
    const text = 'Dra. A\u0301ngela de la Vega, ANGELA, Vega. ¿Ana? Mañana, Anabel, de la casa. ¡Farid-Matías!'
    expect(protectedReading([
      { speaker: 'Dra. Ángela de la Vega / Ana', track: 'them', text },
      { speaker: 'Farid', track: 'them', text: 'Ana.' },
      { speaker: 'Matías', track: 'me', text: 'Ángela' },
    ])).toBe('Á / A: Dra. Á, Á, Á. ¿A? Mañana, Anabel, de la casa. ¡F-M!\nF: A.\nM: Á')
  })

  it('deja las voces sin nombre y admite apodos opcionales', () => {
    const lines = [
      { speaker: 'Farid', track: 'them', text: 'Mati, ¿cómo estás?' },
      { speaker: 'Voz 1', track: 'me', text: 'Farid saludó a María.' },
    ]
    expect(protectedReading(lines)).toBe('F: Mati, ¿cómo estás?\nVoz 1: F saludó a María.')
    expect(protectedReading([{ track: 'me', speaker: 'me', text: 'Esa voz es tuya' },
      { track: 'them', speaker: null, text: 'Otra persona más' }])).toBe('Voz 1: Esa voz es tuya\nOtra persona: Otra persona más')
    lines[1].speaker = 'Matías'
    expect(protectedReading(lines, ['Mati'])).toBe('F: M, ¿cómo estás?\nM: F saludó a María.')
    expect(protectedReading(lines, ['a\nb'])).toBeNull()
    expect(protectedReading(lines, [])).toContain('Mati,')
  })

  it('conserva las intervenciones de cada persona dentro de un mismo segmento', () => {
    expect(protectedReading([{
      speaker: 'Varias voces', track: 'them', text: '👋 Hola.¿Cómo va, Ana?',
      turns: [[0, 'Ana'], [7, 'Pablo']],
    }])).toBe('A: 👋 Hola.\nP: ¿Cómo va, A?')
  })

  it('devuelve hasta el último turno de las sesiones largas por la única herramienta de lectura', async () => {
    const first = { speaker: 'Farid', track: 'them', text: 'No se confirmó. '.repeat(30) }
    const last = { speaker: 'Matías', track: 'me', text: 'Farid, el jueves a las seis.' }
    const text = protectedReading([...Array(2500).fill(first), last])
    expect(text?.length).toBeGreaterThan(1024 * 1024)
    expect(text?.endsWith('\nM: F, el jueves a las seis.')).toBe(true)
    expect(await protectedServer(() => text, noEdits).handle({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'leer_sesion_protegida' },
    })).toMatchObject({ result: { isError: false, content: [{ text }] } })
  })

  it('conserva cada sección y recupera la misma vista por partes si el cliente recorta respuestas', async () => {
    const text = 'a'.repeat(7999) + '👋' + 'b'.repeat(7999) + 'Fin'
    let allowed = true
    const mcp = protectedServer(() => allowed ? text : null, noEdits)
    const part = (parte: number) => mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'leer_sesion_protegida', arguments: { parte } } })
    for (const i of [0, -1, 1.1, Infinity]) expect(await part(i)).toHaveProperty('error')
    for (const [i, expected] of ['a'.repeat(7999), '👋' + 'b'.repeat(7999), 'Fin', ''].entries()) {
      expect(await part(i + 1)).toMatchObject({ result: { isError: false, content: [{ text: expected }] } })
    }
    allowed = false
    expect(await part(2)).toMatchObject({ result: { isError: true } })
  })

  it('rechaza accesos arbitrarios, excepciones internas y búsquedas de personas', async () => {
    const read = vi.fn(() => { throw new Error('secreto') })
    const mcp = protectedServer(read, noEdits)
    const rpc = (method: string, params = {}) => mcp.handle({ jsonrpc: '2.0', id: 1, method, params })
    const name = 'leer_sesion_protegida'
    expect(await rpc('tools/list')).toMatchObject({ result: { tools: [{ name }] } })
    for (const other of ['get_transcript', 'get_audio', 'rename_meeting', 'search', '__proto__']) {
      expect(await rpc('tools/call', { name: other })).toHaveProperty('error')
    }
    expect(await rpc('tools/call', { name, arguments: { id: 'x' } })).toHaveProperty('error')
    expect(read).not.toHaveBeenCalled()
    const reply = await rpc('tools/call', { name })
    expect(reply).toMatchObject({ result: { isError: true } })
    expect(JSON.stringify(reply)).not.toContain('secreto')
  })

  it('instala y quita solo su servidor, sin pisar archivos inválidos ni entradas ajenas', () => {
    const dir = mkdtempSync(join(tmpdir(), 'medical-'))
    try {
      const command = join(dir, 'escriba-medical-mcp')
      const configure = (install?: boolean) => configureAntigravity(dir, command, 'socket', install)
      const path = join(dir, '.gemini/config/mcp_config.json')
      writeFileSync(command, '')
      expect(configure()).toBe(false)
      mkdirSync(join(dir, '.gemini/config'), { recursive: true })
      const other = { mcpServers: { other: { command: 'otra', args: ['abc'] } }, option: true }
      writeFileSync(path, JSON.stringify(other))
      expect(configure(true)).toBe(true)
      expect(configure(true)).toBe(true)
      expect(configure()).toBe(true)
      expect(configure(false)).toBe(false)
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(other)
      for (const input of ['{', '[]', '{"mcpServers":{"escriba-medical":{"command":"distinto"}}}']) {
        writeFileSync(path, input)
        expect(() => configure(true)).toThrow()
        expect(readFileSync(path, 'utf8')).toBe(input)
      }
      if (process.platform !== 'win32') {
        rmSync(path)
        symlinkSync(command, path)
        expect(() => configure(true)).toThrow()
      }
    } finally { rmSync(dir, { force: true, recursive: true }) }
  })
})
