import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// Windows checks the file out with CRLF line endings
const config = readFileSync(join(__dirname, '../electron-builder.yml'), 'utf8').replaceAll('\r\n', '\n')

it('declares the companion Bonjour service alongside its Local Network explanation', () => {
  expect(config).toContain('NSLocalNetworkUsageDescription:')
  expect(config).toMatch(/NSBonjourServices:\n      - _yogurt\._tcp\n/)
})

it('uninstalling on Windows never deletes the profile: it holds every meeting', () => {
  expect(config).toMatch(/^nsis:\n(?:  .*\n)*  deleteAppDataOnUninstall: false$/m)
  expect(config).not.toMatch(/deleteAppDataOnUninstall: true/)
})

it('Windows and Linux builds have fixed file names, like the Mac one', () => {
  expect(config).toContain('artifactName: Yogurt-mac-${arch}.${ext}')
  expect(config).toContain('artifactName: Yogurt-windows-${arch}.${ext}')
  expect(config).toContain('artifactName: Yogurt-linux-${arch}.${ext}')
})

it('ships the compact and titled Mac tray templates at both display scales', () => {
  for (const scale of [1, 2]) {
    for (const [name, width] of [['tray', 22], ['tray-titled', 23]] as const) {
      const file = name + (scale === 2 ? '@2x' : '') + '.png'
      expect(config).toContain('"' + file + '"')
      const png = readFileSync(join(__dirname, '../resources', file))
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([width * scale, 22 * scale])
    }
  }
})

it('ships the recording Dock image, its original, and Windows overlays at both display scales', () => {
  const block = (name: string) => config.match(new RegExp(`^${name}:\\n((?:  .*\\n|\\n)*)`, 'm'))?.[1] ?? ''
  expect(block('mac')).toContain('{ from: build/icons/512x512.png, to: dock.png }')
  expect(block('mac')).toContain('{ from: resources/dock-recording.png, to: dock-recording.png }')
  expect(block('win')).toContain('filter: ["recording-overlay*.png"]')
  for (const [file, size] of [['dock-recording.png', 512], ['recording-overlay.png', 16], ['recording-overlay@2x.png', 32]] as const) {
    const png = readFileSync(join(__dirname, '../resources', file))
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size])
  }
})

it("only Windows and Linux carry the colour tray icons (the Mac's package keeps its own files)", () => {
  const block = (name: string) => config.match(new RegExp(`^${name}:\\n((?:  .*\\n|\\n)*)`, 'm'))?.[1] ?? ''
  for (const os of ['win', 'linux']) expect(block(os)).toContain('filter: ["tray-color*.png", "tray-recording*.png"]')
  expect(config.split(/^win:$/m)[0]).not.toContain('tray-color')
  for (const state of ['color', 'recording']) for (const theme of ['', '-dark']) for (const [scale, size] of [['', 16], ['@2x', 32]] as const) {
    const png = readFileSync(join(__dirname, '../resources', `tray-${state}${theme}${scale}.png`))
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size])
  }
})

it("every system carries the speed check's clip: Windows and Linux time their speech models on it, and a Mac tries Parakeet on it before using it", () => {
  // in the list every system's package gets (a system's own extra resources are added to it)
  expect(config.split(/^electronFuses:$/m)[0]).toContain('{ from: resources/speed, to: speed }')
})

it('platform packaging runs before signing through the shared afterPack hook', () => {
  expect(config).toMatch(/^afterPack: scripts\/after-pack\.cjs$/m)
})

it("sherpa-onnx's addon and libraries (telling speakers apart) are kept outside app.asar on every system, each with only its own build", () => {
  const unpack = config.match(/^asarUnpack:\n((?:  .*\n)*)/m)?.[1] ?? ''
  expect(unpack).toContain('"**/node_modules/sherpa-onnx-node/**"')
  expect(unpack).toContain('"**/node_modules/sherpa-onnx-*/**"')
  const block = (name: string) => config.match(new RegExp(`^${name}:\\n((?:  .*\\n|\\n)*)`, 'm'))?.[1] ?? ''
  const dropped = (os: string) => block(os).match(/"!\*\*\/node_modules\/sherpa-onnx-\{([^}]+)\}\*\/\*\*"/)?.[1].split(',') ?? []
  const keeps = { mac: 'darwin-arm64', win: 'win-x64', linux: 'linux-x64' }
  for (const [os, own] of Object.entries(keeps)) {
    expect(dropped(os).length).toBeGreaterThan(0)
    // nothing dropped is a prefix of the build this system needs, and the loader package itself (sherpa-onnx-node) stays
    for (const d of dropped(os)) { expect(own.startsWith(d)).toBe(false); expect('node'.startsWith(d)).toBe(false) }
  }
  // a Windows release signs the addon and its DLLs (Code Integrity blocks unsigned ones, #99)
  expect(block('win')).toContain('signExts: [".dll", ".node"]')
})
