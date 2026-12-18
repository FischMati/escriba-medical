import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const config = readFileSync(join(__dirname, '../../electron-builder.yml'), 'utf8')

it('ships the recording Dock image, its original, and Windows overlays at both display scales', () => {
  const block = (name: string) => config.match(new RegExp(`^${name}:\\n((?:  .*\\n|\\n)*)`, 'm'))?.[1] ?? ''
  expect(block('mac')).toContain('{ from: build/icons/512x512.png, to: dock.png }')
  expect(block('mac')).toContain('{ from: resources/dock-recording.png, to: dock-recording.png }')
  expect(block('win')).toContain('filter: ["recording-overlay*.png"]')
  for (const [file, size] of [['dock-recording.png', 512], ['recording-overlay.png', 16], ['recording-overlay@2x.png', 32]] as const) {
    const png = readFileSync(join(__dirname, '../../resources', file))
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size])
  }
})
