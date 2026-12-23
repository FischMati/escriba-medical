import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { vadModelPath } from '../asr/server'

// Silero v6.2, 16 kHz. This reads the same pinned GGML weights that ship with Whisper.
const MODEL_SHA256 = '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987'
export const SILERO_FRAME_SAMPLES = 512
const HIDDEN = 128

function decodeModel(bytes: Buffer) {
  if (createHash('sha256').update(bytes).digest('hex') !== MODEL_SHA256) throw new Error('Invalid dictation speech model')
  // The architecture header has 22 integers after the model type string.
  let at = 8 + bytes.readInt32LE(4) + 22 * 4
  const weights = new Map<string, Float32Array>()
  while (at < bytes.length) {
    const dims = bytes.readInt32LE(at), nameLength = bytes.readInt32LE(at + 4), type = bytes.readInt32LE(at + 8)
    at += 12
    let count = 1
    for (let i = 0; i < dims; i++, at += 4) count *= bytes.readInt32LE(at)
    const name = bytes.toString('utf8', at, at + nameLength)
    at += nameLength
    const values = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      if (type === 0) { values[i] = bytes.readFloatLE(at); at += 4 }
      else {
        const half = bytes.readUInt16LE(at), exp = (half >>> 10) & 31, fraction = half & 1023
        values[i] = (half & 32768 ? -1 : 1) * (exp ? 1024 + fraction : fraction) * 2 ** ((exp || 1) - 25)
        at += 2
      }
    }
    weights.set(name, values)
  }
  const tensor = (name: string) => weights.get('_model.' + name)!
  const layers = [0, 1, 2, 3].map(i => ({
    weights: tensor(`encoder.${i}.reparam_conv.weight`), bias: tensor(`encoder.${i}.reparam_conv.bias`),
    stride: i === 1 || i === 2 ? 2 : 1,
  }))
  return { basis: tensor('stft.forward_basis_buffer'), layers,
    input: tensor('decoder.rnn.weight_ih'), hidden: tensor('decoder.rnn.weight_hh'),
    inputBias: tensor('decoder.rnn.bias_ih'), hiddenBias: tensor('decoder.rnn.bias_hh'),
    output: tensor('decoder.decoder.2.weight'), bias: tensor('decoder.decoder.2.bias')[0] }
}

type Model = ReturnType<typeof decodeModel>
let loading: Promise<Model> | undefined
async function model() {
  if (!loading) {
    const path = vadModelPath()
    if (!path) throw new Error('Dictation speech model unavailable')
    loading = readFile(path).then(decodeModel).catch(error => { loading = undefined; throw error })
  }
  return loading
}

function spectrum(samples: Float32Array, offset: number, basis: Float32Array) {
  // The pinned model uses 64 reflected samples at either edge and four 256-sample Fourier windows.
  const padded = new Float32Array(SILERO_FRAME_SAMPLES + 128)
  padded.set(samples.subarray(offset, offset + SILERO_FRAME_SAMPLES), 64)
  for (let i = 0; i < 64; i++) {
    padded[63 - i] = padded[65 + i]
    padded[576 + i] = padded[574 - i]
  }
  const bands = new Float32Array(129 * 4)
  for (let band = 0; band < 129; band++) {
    for (let frame = 0; frame < 4; frame++) {
      let real = 0, imag = 0
      for (let i = 0; i < 256; i++) {
        const x = padded[frame * 128 + i]
        real += x * basis[band * 256 + i]
        imag += x * basis[(129 + band) * 256 + i]
      }
      bands[band * 4 + frame] = Math.sqrt(real * real + imag * imag)
    }
  }
  return bands
}

function encode(values: Float32Array, layers: Model['layers']) {
  let width = 4
  for (const { weights, bias, stride } of layers) {
    const channels = values.length / width, nextWidth = Math.ceil(width / stride)
    const next = new Float32Array(bias.length * nextWidth)
    for (let out = 0; out < bias.length; out++) {
      for (let x = 0; x < nextWidth; x++) {
        let sum = bias[out]
        for (let k = 0; k < 3; k++) {
          const column = x * stride + k - 1
          if (column < 0 || column >= width) continue
          for (let c = 0; c < channels; c++) sum += values[c * width + column] * weights[(out * channels + c) * 3 + k]
        }
        next[out * nextWidth + x] = Math.max(0, sum)
      }
    }
    values = next
    width = nextWidth
  }
  return values
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))
function probability(m: Model, samples: Float32Array, offset: number, hidden: Float32Array, cell: Float32Array) {
  const features = encode(spectrum(samples, offset, m.basis), m.layers)
  const gates = new Float32Array(4 * HIDDEN)
  for (let row = 0; row < gates.length; row++) {
    let sum = m.inputBias[row] + m.hiddenBias[row]
    for (let j = 0; j < HIDDEN; j++) {
      const w = row * HIDDEN + j
      sum += features[j] * m.input[w] + hidden[j] * m.hidden[w]
    }
    gates[row] = sum
  }
  let score = m.bias
  for (let j = 0; j < HIDDEN; j++) {
    cell[j] = sigmoid(gates[HIDDEN + j]) * cell[j] + sigmoid(gates[j]) * Math.tanh(gates[2 * HIDDEN + j])
    hidden[j] = sigmoid(gates[3 * HIDDEN + j]) * Math.tanh(cell[j])
    score += Math.max(0, hidden[j]) * m.output[j]
  }
  return sigmoid(score)
}

/** Stop as soon as Silero confirms speech. Keep each capture's recurrent state private to this read. */
export async function hasDictationSpeech(samples: Float32Array, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  const m = await model(), hidden = new Float32Array(HIDDEN), cell = new Float32Array(HIDDEN)
  let consecutive = 0, yieldAt = performance.now() + 6
  for (let at = 0; at < samples.length; at += SILERO_FRAME_SAMPLES) {
    if (performance.now() >= yieldAt) { await setImmediate(); yieldAt = performance.now() + 6 }
    signal.throwIfAborted()
    const p = probability(m, samples, at, hidden, cell)
    // Four 32 ms speech frames keep short words, including a single “And”.
    consecutive = p >= 0.5 || (consecutive && p >= 0.35) ? consecutive + 1 : 0
    if (consecutive >= 4) return true
  }
  return false
}
