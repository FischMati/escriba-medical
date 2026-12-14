// Lista cerrada. Ningún fragmento, nombre, número, identificador o valor libre
// de la bóveda se copia a la respuesta, aunque falle el reconocimiento de voz.
const topics: [string, RegExp][] = [
  ['Sueño y descanso', /\b(sueño|insomnio|descans\w*|dorm\w*|despert\w*|sleep)\b/],
  ['Estado de ánimo', /\b(animo|triste\w*|depres\w*|decaimiento|desgano|mood)\b/],
  ['Estrés y preocupaciones', /\b(angustia\w*|estres\w*|ansied\w*|ansios\w*|preocupa\w*|anxiety|stress|panico)\b/],
  ['Vínculos personales', /\b(vinculos?|pareja|familia\w*|amistad\w*|relaciones|family|relationships?)\b/],
  ['Trabajo y estudio', /\b(trabajo|laboral\w*|estudio\w*|estudiar|escuela|work|school)\b/],
  ['Comunicación y límites', /\b(comunicacion|limites?|dialogo|conflicto\w*|discut\w*|discusion\w*|boundaries)\b/],
  ['Hábitos y rutinas', /\b(habitos?|rutina\w*|costumbre\w*|organiza\w*|routine|habits?)\b/],
  ['Actividad física', /\b(ejercicios?|entren\w*|caminar|deportes?|actividad fisica|exercise)\b/],
  ['Alimentación', /\b(aliment\w*|comidas?|dieta\w*|apetito|nutrition)\b/],
  ['Dolor y malestar', /\b(dolor\w*|duele\w*|malestar|molestia\w*|pain)\b/],
  ['Energía y cansancio', /\b(energia|cansad\w*|cansancio|fatiga|agotamiento|fatigue)\b/],
  ['Atención y memoria', /\b(concentra\w*|atencion|memoria|distraccion\w*|memory)\b/],
  ['Respiración', /\b(respira\w*|ahogo|breathing)\b/],
  ['Medicación', /\b(medicamento\w*|medicacion|dosis|farmaco\w*|pastilla\w*|medication)\b/],
  ['Evaluación y controles', /\b(controles|analisis|laboratorio|resultados?|evaluacion|examen\w*|checkup)\b/],
  ['Tratamiento y seguimiento', /\b(tratamiento\w*|terapia\w*|seguimiento|proxima sesion|proxima consulta|treatment|follow.up)\b/],
  ['Objetivos y próximos pasos', /\b(objetivos?|metas?|propositos?|proximo paso|plan de accion|goals?)\b/],
  ['Estrategias de cuidado', /\b(relajacion|meditacion|autocuidado|herramientas|estrategias|mindfulness)\b/],
]

// Solo se reconocen oraciones completas. Evita convertir una pregunta o una
// negación en una afirmación al quitar palabras de una frase clínica.
const phrases: [string, RegExp][] = [
  ['No puedo dormir.', /^no (puedo|logro) dormir$/],
  ['Me cuesta dormir.', /^me cuesta (dormir(me)?|conciliar el sueño)$/],
  ['Duermo mejor.', /^(duermo|estoy durmiendo) mejor$/],
  ['Duermo peor.', /^(duermo|estoy durmiendo) peor$/],
  ['No tengo dolor.', /^(no tengo dolor|no me duele)$/],
  ['Tengo dolor.', /^(tengo dolor|siento dolor)$/],
  ['Me siento mejor.', /^me siento (mucho |un poco )?mejor$/],
  ['Me siento peor.', /^me siento (mucho |un poco )?peor$/],
  ['No noto cambios.', /^(no noto cambios|sigo igual)$/],
  ['Me cuesta concentrarme.', /^me cuesta concentrarme$/],
  ['Me falta energía.', /^(me falta|no tengo) energia$/],
  ['Siento ansiedad.', /^(siento|tengo) ansiedad$/],
  ['Me cuesta poner límites.', /^me cuesta poner limites$/],
  ['Me cuesta pedir ayuda.', /^me cuesta pedir ayuda$/],
  ['Necesito descansar.', /^necesito descansar$/],
  ['Quiero hablar de esto.', /^quiero hablar de (esto|eso)$/],
  ['Lo voy a intentar.', /^(lo voy a intentar|voy a intentarlo)$/],
  ['Me ayudó.', /^(me ayudo|me sirvio)$/],
  ['No me ayudó.', /^no me (ayudo|sirvio)$/],
  ['Lo retomamos en la próxima sesión.', /^lo (vemos|retomamos) (en )?la proxima sesion$/],
]

type Line = { speaker: string | null; track: string; text: string; hidden?: boolean }
export function protectedReading(lines: Line[]): string | null {
  const speakers = new Map<string, Set<string>>()
  for (const line of lines) {
    if (line.hidden) continue
    const text = line.text.toLowerCase().normalize('NFKD').replace(/n\u0303/g, 'ñ').replace(/\p{M}/gu, '')
      .replace(/\S*(@|:\/\/|www\.|\.com\b|\.ar\b)\S*/g, ' ')
    const key = line.speaker || line.track
    const sentences = /[@:/\d]/.test(line.text) ? [] : text.split(/(?<=[?])|[.!\n]+/).map(s => s.trim())
    const mentions = speakers.get(key) ?? new Set<string>()
    for (const [label, pattern] of topics) if (pattern.test(text)) mentions.add(label)
    for (const [label, pattern] of phrases) {
      if (sentences.some(sentence => pattern.test(sentence))) mentions.add(label)
    }
    if (mentions.size) speakers.set(key, mentions)
  }
  if (!speakers.size) return null
  // El orden es fijo y se agrupan las voces adicionales. No hay marcas de tiempo,
  // conteos, secuencias de palabras ni seudónimos reutilizables entre sesiones.
  const groups = [new Set<string>(), new Set<string>(), new Set<string>()]
  let index = 0
  for (const set of speakers.values()) {
    const group = groups[Math.min(index++, 2)]
    for (const label of set) group.add(label)
  }
  return [
    'Temas y frases generales por voz, sin orden temporal. Las menciones pueden ser preguntas o negaciones. No confirman síntomas ni diagnósticos.',
    ...groups.flatMap((set, i) => set.size ? [
      ['Voz A', 'Voz B', 'Otras voces'][i],
      ...topics.flatMap(([label]) => set.has(label) ? ['• ' + label] : []),
      ...phrases.flatMap(([label]) => set.has(label) ? ['– ' + label] : []),
    ] : []),
  ].join('\n')
}

export function protectedServer(read: () => string | null) {
  const name = 'leer_sesion_protegida'
  return {
    async handle(message: unknown) {
      const m = message as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Record<string, unknown> } | null
      if (m?.id === undefined) return null
      const id = typeof m.id === 'string' || typeof m.id === 'number' ? m.id : null
      const ok = (result: object) => ({ jsonrpc: '2.0', id, result })
      const error = (code: number) => ({ jsonrpc: '2.0', id, error: { code, message: 'Solicitud no admitida' } })
      if (id === null || m.jsonrpc !== '2.0') return error(-32600)
      if (m.method === 'initialize') {
        const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
        const requested = m.params?.protocolVersion
        return ok({
          protocolVersion: typeof requested === 'string' && versions.includes(requested) ? requested : versions[0],
          capabilities: { tools: {} }, serverInfo: { name: 'escriba-medical', version: '1.0.0' },
        })
      }
      if (m.method === 'ping') return ok({})
      if (m.method === 'tools/list') return ok({ tools: [{
        name, description: 'Lee solo los temas por voz que autorizaste en Escriba Medical. No identifica personas.',
        annotations: { readOnlyHint: true, openWorldHint: false },
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      }] })
      if (m.method !== 'tools/call') return error(-32601)
      const args = m.params?.arguments ?? {}
      if (m.params?.name !== name || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) return error(-32602)
      let text: string | null = null
      try { text = read() } catch { /* La bóveda se cerró. */ }
      return ok({ isError: !text, content: [{ type: 'text', text: text || 'Sin acceso. En Escriba Medical, elegí Compartir → Antigravity y revisá los temas.' }] })
    },
  }
}
