import { expect, it } from 'vitest'
import { createPipeline } from '../../src/main/yogurt/pipeline'

const RATE = 16000
const tone = Float32Array.from({ length: 2 * RATE }, (_, i) => i < RATE ? .3 * Math.sin(i / 10) : 0)

/** Sin auriculares: el micrófono escucha los parlantes mientras la otra persona dice `them`. */
async function overSpeakers(me: string, them: string) {
  const seen: Array<{ track: string; text: string }> = []
  const p = createPipeline({
    meetingId: 'sesion', holdMs: 20, extraWaitMs: 100, emit: () => {},
    echoForTests: { echo: true, correlatedAt: () => true, over: () => ({ correlated: true, loud: true, pure: true }) },
    transcribe: async c => [{ track: c.track, startMs: c.startMs, endMs: c.startMs + 1000, text: c.track === 'me' ? me : them }],
    save: lines => { seen.push(...lines.filter(line => !line.hidden && !line.echoConfident)) },
  })
  for (let i = 0; i < tone.length; i += 1600) {
    p.push('them', i / 16, tone.subarray(i, i + 1600))
    p.push('me', i / 16, tone.subarray(i, i + 1600))
  }
  await p.finish()
  return seen.filter(line => line.track === 'me').map(line => line.text)
}

it.each(['Sí.', 'Claro, dale.', 'De acuerdo.', 'Sim.', 'Okay.'])('sin auriculares, una respuesta corta sobre la voz del otro queda escrita: %s', async reply => {
  expect(await overSpeakers(reply, `${reply} Entonces seguimos con la misma dosis hasta el martes.`)).toEqual([reply])
})

it('sin auriculares, la frase del otro que copia el micrófono sigue oculta', async () => {
  const said = 'Seguimos con la misma dosis hasta el martes.'
  expect(await overSpeakers(said, said)).toEqual([])
})
