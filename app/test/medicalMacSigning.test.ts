import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// @ts-expect-error plain release script, no types
import { medicalUpdateFeed } from '../scripts/medical-update-feed.mjs'

const script = resolve(__dirname, '../scripts/medical-sign-mac.mjs')
const name = 'Escriba Medical'
const id = 'com.fischmati.escriba'
const mac = process.platform === 'darwin'
let home: string

beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'medical-sign-test-')) })
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

// The test runner never has to unlock an identity. All sign calls use dummy files and an empty HOME.
function run(command: string, app: string) {
  return spawnSync(process.execPath, [script, command, app], {
    encoding: 'utf8', env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin' },
  })
}

function fixture(bundleId = id) {
  const app = join(home, name + '.app')
  const bin = join(app, 'Contents/Resources/bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(app, 'Contents/Info.plist'), JSON.stringify({
    CFBundleIdentifier: bundleId, CFBundleName: name, CFBundleExecutable: name,
  }))
  for (const helper of ['escriba-bridge.node', 'escriba-unlock']) {
    writeFileSync(join(bin, helper), Buffer.from('cffaedfe', 'hex'))
  }
  return app
}

describe.skipIf(!mac)('Medical macOS, rechazos previos a la firma', () => {
  it('rechaza otra app antes de consultar la identidad', () => {
    const result = run('sign', fixture('invalid.example.other'))
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Se esperaba Escriba Medical.app')
  })
  it('rechaza enlaces a archivos externos al paquete', () => {
    const app = fixture()
    symlinkSync(home, join(app, 'Contents/Resources/outside'))
    const result = run('sign', app)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Enlace fuera del paquete')
  })
  it('no genera ni sustituye la identidad si falta el llavero', () => {
    const dir = join(home, '.escriba-medical-signing')
    mkdirSync(dir, { mode: 0o700 })
    const result = run('sign', fixture())
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('medical.keychain-db')
    expect(readdirSync(dir)).toEqual([])
  })
  it('rechaza una carpeta de firma con permisos abiertos', () => {
    const dir = join(home, '.escriba-medical-signing')
    mkdirSync(dir)
    chmodSync(dir, 0o755)
    const result = run('sign', fixture())
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('privada del usuario')
  })
})

it('incluye el canal oficial antes de firmar y rechaza un paquete sin canal o con otro destino', () => {
  const app = fixture()
  const file = join(app, 'Contents/Resources/app-update.yml')
  expect(() => medicalUpdateFeed(app)).toThrow('Falta app-update.yml')
  medicalUpdateFeed(app, { create: true })
  medicalUpdateFeed(app)
  writeFileSync(file, 'provider: github\nowner: incorrecto\nrepo: otro\n')
  expect(() => medicalUpdateFeed(app, { create: true })).toThrow('canal de actualizaciones')
  expect(() => medicalUpdateFeed(app)).toThrow('canal de actualizaciones')
})

it.skipIf(!mac)('deja el paquete legible para todo el sistema, y recién después lo firma', () => {
  const steps = /function signPackage[^]+?\n}\n/.exec(readFileSync(script, 'utf8'))![0]
  const [step, command, args] = /execFileSync\('([^']+)', \[(.+), app\]\)/.exec(steps) ?? ['falta el paso', '', '']
  expect(steps.indexOf(step)).toBeGreaterThan(steps.indexOf('medicalUpdateFeed('))
  expect(steps.indexOf(step)).toBeLessThan(steps.indexOf('execFileSync(codesign'))
  const app = fixture(), bin = join(app, 'Contents/Resources/bin'), helper = join(bin, 'escriba-unlock'), icon = join(bin, 'icon.icns')
  writeFileSync(icon, '')
  chmodSync(icon, 0o600); chmodSync(helper, 0o700); chmodSync(bin, 0o700)
  execFileSync(command, [...args.split(', ').map(arg => arg.slice(1, -1)), app])
  expect([bin, helper, icon].map(path => (statSync(path).mode & 0o777).toString(8))).toEqual(['755', '755', '644'])
})

const { MEDICAL_TEST_SIGNED_A: a, MEDICAL_TEST_SIGNED_B: b } = process.env
it.runIf(mac && !!(a || b))('dos paquetes distintos de Medical cumplen el mismo requisito en ambos sentidos', () => {
  if (!a || !b) throw new Error('Indicá las dos apps de prueba firmadas')
  const inspect = (app: string) => {
    const result = run('verify', app)
    expect(result.status, result.stderr).toBe(0)
    const dr = result.stdout.match(/^designated => (.+)$/m)?.[1]
    expect(dr).toMatch(/^identifier "com\.fischmati\.escriba" and certificate leaf = H"[0-9a-f]{40}"$/)
    const details = spawnSync('/usr/bin/codesign', ['-dvvv', app], { encoding: 'utf8' }).stderr
    expect(details).toContain('(runtime)')
    const hash = details.match(/^CDHash=(\w+)$/m)?.[1]
    expect(hash).toBeTruthy()
    return { dr, hash }
  }
  const first = inspect(a), second = inspect(b)
  expect(first.hash).not.toEqual(second.hash)
  expect(first.dr).toEqual(second.dr)
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R=' + first.dr, b])
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R=' + second.dr, a])
}, 30_000)
