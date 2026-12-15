import { existsSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { decryptedTrackIterable } from '../../src/escriba/encryptedAudio'
import { feedRecording } from '../../src/main/asr/backfill'

it('borra el temporal descifrado de la primera pista si falla la segunda', async () => {
  let temporary = '', closed = false
  const me = decryptedTrackIterable('me.ogg.enc', async function* () {
    try { yield new Float32Array(3200) } finally { closed = true }
  }, { decryptAudioToFile: async (_source, file) => {
    temporary = file
    writeFileSync(file, 'prueba')
    return { plainSize: 6, ext: 'ogg', chunkSize: 65536 }
  } })
  const them = (async function* () { throw new Error('pista dañada') })()
  await expect(feedRecording({ tracks: { me, them }, push() {}, backlogMs: () => 0 })).rejects.toThrow('pista dañada')
  expect(closed).toBe(true)
  expect(temporary).not.toBe('')
  expect(existsSync(temporary)).toBe(false)
})

it('cierra ambos lectores aunque uno falle al cerrar', async () => {
  const closed: string[] = []
  async function* audio(name: string) {
    try { yield new Float32Array(3200) } finally {
      closed.push(name)
      if (name === 'me') throw new Error('cierre')
    }
  }
  let fed = 0
  await expect(feedRecording({ tracks: { me: audio('me'), them: audio('them') },
    push: () => { fed++ }, backlogMs: () => 0, stopped: () => fed >= 2 })).rejects.toThrow('cierre')
  expect(closed.sort()).toEqual(['me', 'them'])
})
