import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// Windows checks the file out with CRLF line endings
const config = readFileSync(join(__dirname, '../electron-builder.yml'), 'utf8').replaceAll('\r\n', '\n')

it('uninstalling on Windows never deletes the profile: it holds every meeting', () => {
  expect(config).toMatch(/^nsis:\n(?:  .*\n)*  deleteAppDataOnUninstall: false$/m)
  expect(config).not.toMatch(/deleteAppDataOnUninstall: true/)
})

it('the Mac and Windows builds have the file names the releases use', () => {
  expect(config).toContain('artifactName: Escriba-mac-${arch}.${ext}')
  expect(config).toContain('artifactName: Escriba_${version}_x64-setup.${ext}')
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

it("only Windows carries the colour tray icons (the Mac's package keeps its own files)", () => {
  const block = (name: string) => config.match(new RegExp(`^${name}:\\n((?:  .*\\n|\\n)*)`, 'm'))?.[1] ?? ''
  expect(block('win')).toContain('filter: ["tray-color*.png", "tray-recording*.png"]')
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

it('a Windows release signs the native addons and their DLLs too (Code Integrity blocks unsigned ones, #99)', () => {
  const block = (name: string) => config.match(new RegExp(`^${name}:\\n((?:  .*\\n|\\n)*)`, 'm'))?.[1] ?? ''
  expect(block('win')).toContain('signExts: [".dll", ".node"]')
})
