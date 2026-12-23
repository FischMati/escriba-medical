import { expect, it } from 'vitest'
import { openStore } from '../../src/escriba/medicalStore'
import { hookNotes } from '../../src/main/notes'
import { FOLLOW_UP_HEAD } from '../../src/main/notes/enhance'
import { createQueue } from '../../src/main/notes/queue'

it.each([
  ['es', '## Descanso\n- Durmió mejor que la semana anterior y volvió a cocinar.', '- **Ana:** Traer el cuaderno el martes.', '## Próximos pasos'],
  ['pt', '## Descanso\n- Dormiu melhor do que na semana passada e voltou a cozinhar.', '- **Ana:** Trazer o caderno na terça-feira.', '## Próximos passos'],
  ['en', '## Rest\n- Slept better than the week before and started to cook again.', '- **Ana:** Bring the notebook on Tuesday.', '## Next steps'],
])('suma los próximos pasos con el título en el idioma del resumen y sin un párrafo vacío (%s)', async (language, topic, step, heading) => {
  const store = openStore(':memory:')
  const { id } = store.createMeeting({ title: 'Ejemplo', startedAt: 1, endedAt: 2, eventId: null, state: 'done', app: null, attendees: [] })
  store.addSegments([{ meetingId: id, track: 'me', startMs: 0, endMs: 50, text: 'Frase inventada.', speaker: null }])
  const written = (prompt: string) => prompt.startsWith(FOLLOW_UP_HEAD) ? `## Next steps\n${step}` : `${topic}\n${heading}\n${step}`
  const notes = hookNotes({
    store, privateNotes: true, queue: createQueue({ recording: () => false, smallMac: false }),
    model: { llm: async () => ({ contextSize: 32_000, count: async xs => xs.map(x => x.length), chat: async prompt => written(prompt) }) },
    language: () => language, transcribed: async () => {}, onStop: () => {}, send: () => {}, changed: () => {},
  })
  await notes.writeAgain(id)
  expect(store.notes(id).enhanced).toBe(`${topic}\n${heading}\n${step}`)
  store.close()
})
