// Verify the real installed detector and model, including binary stdin on Windows.
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { strict as assert } from 'node:assert'

const bin = resolve(process.argv[2])
const vad = join(bin, 'whisper-vad-speech-segments' + (process.platform === 'win32' ? '.exe' : ''))
const model = join(bin, 'ggml-silero-v6.2.0.bin')
const input = Buffer.alloc(44 + 32000)
input.write('RIFF')
input.writeUInt32LE(input.length - 8, 4)
input.write('WAVEfmt ', 8)
input.writeUInt32LE(16, 16)
input.writeUInt16LE(1, 20)
input.writeUInt16LE(1, 22)
input.writeUInt32LE(16000, 24)
input.writeUInt32LE(32000, 28)
input.writeUInt16LE(2, 32)
input.writeUInt16LE(16, 34)
input.write('data', 36)
input.writeUInt32LE(input.length - 44, 40)
const output = execFileSync(vad, ['-f', '-', '-vm', model, '-np', '-t', '1'], {
  input, timeout: 15000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
})
assert.match(output, /^Detected 0 speech segments:/m)
console.log('Silero OK · 1 s de silencio, sin voz')
