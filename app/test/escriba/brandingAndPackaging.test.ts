import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { brandText } from '../../src/escriba/brand'
import { setLanguage, t } from '../../src/shared/i18n'

afterEach(() => setLanguage('en'))

describe('Fase 4: Rebranding Escriba, español por defecto, limpieza y empaquetado', () => {
  it('reemplaza menciones visibles de Yogurt por Escriba Medical sin cambiar el identificador de instalación', () => {
    expect(brandText('Abrir Yogurt')).toBe('Abrir Escriba Medical')
    setLanguage('es')
    expect(t('Open Yogurt')).toBe('Abrir Escriba Medical')
    expect(t('Ask Yogurt')).toBe('Preguntar')
    expect(t('In Microphone, find Yogurt and turn it on.')).toContain('Escriba')
    expect(t('In Microphone, find Yogurt and turn it on.')).not.toContain('Yogurt')
  })

  it('reemplaza el nombre en todos los idiomas, también donde lleva una terminación', () => {
    const locales = join(__dirname, '../../src/shared/locales')
    for (const file of readdirSync(locales)) {
      const lines = brandText(readFileSync(join(locales, file), 'utf8')).split('\n')
      expect(lines.filter(line => line.includes('Yogurt')), file).toEqual([])
    }
    setLanguage('fi')
    expect(t('Connect Granola to bring your meetings into Yogurt.')).toBe('Yhdistä Granola ja tuo kokouksesi Escriba Medicaliin.')
  })

  it('mantiene atribución MIT de FrigadeHQ/yogurt en LICENSE y Credits.html', () => {
    const license = readFileSync(join(__dirname, '../../../LICENSE'), 'utf8')
    expect(license).toContain('MIT License')
    const credits = readFileSync(join(__dirname, '../../resources/about/Credits.html'), 'utf8')
    expect(credits).toContain('Escriba')
    expect(credits).toContain('FrigadeHQ/yogurt')
    expect(credits).toContain('MIT')
  })

  it('electron-builder.yml y package.json configuran Escriba sin sherpa-onnx y protegen datos del usuario', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'))
    expect(pkg.productName).toBe('Escriba Medical')
    expect(pkg.dependencies['sherpa-onnx-node']).toBeUndefined()

    const builder = readFileSync(join(__dirname, '../../electron-builder.yml'), 'utf8')
    const paths = readFileSync(join(__dirname, '../../src/main/paths.ts'), 'utf8')
    expect(paths).toContain("getPath('appData'), 'Escriba'")
    expect(builder).toContain('appId: com.fischmati.escriba')
    expect(builder).toContain('productName: Escriba Medical')
    expect(builder).toContain('deleteAppDataOnUninstall: false')
    expect(builder).toContain('artifactName: Escriba-mac-${arch}.${ext}')
    expect(builder).toContain('artifactName: Escriba_${version}_x64-setup.${ext}')
    expect(builder).not.toContain('sherpa-onnx')
    expect(existsSync(join(__dirname, '../../build/icon.icns'))).toBe(true)
    expect(existsSync(join(__dirname, '../../build/icon.ico'))).toBe(true)
    expect(existsSync(join(__dirname, '../../build/icon.png'))).toBe(true)

    const workflow = readFileSync(join(__dirname, '../../../.github/workflows/escriba-release.yml'), 'utf8')
    expect(workflow).toContain('node-version: 24')
    expect(workflow).not.toContain('codesign --force --deep --sign -')
    expect(workflow).toContain('medical-needs-signing.zip')
    const updater = readFileSync(join(__dirname, '../../scripts/escriba-prepare-update.mjs'), 'utf8')
    expect(updater).toContain("medical-sign-mac.mjs'), 'verify', macApp")
    expect(workflow).not.toContain('node-version: 22')
    expect(workflow).toContain('jakoch/install-vulkan-sdk-action')
    expect(workflow).toContain('ilammy/msvc-dev-cmd')
    expect(workflow).toContain('strawberryperl')
    expect(workflow).toContain('nasm')
    expect(workflow).toContain('LIBCLANG_PATH')
    expect(workflow).toContain('ggml-portable.cmake')
    expect(workflow).toContain('vulkan-1.dll')
    expect(existsSync(join(__dirname, '../../../ci/ggml-portable.cmake'))).toBe(true)
  })

  it('solo Windows lleva los íconos de color de la bandeja y firma también los módulos nativos (Yogurt #99)', () => {
    const builder = readFileSync(join(__dirname, '../../electron-builder.yml'), 'utf8').replaceAll('\r\n', '\n')
    const [shared, windows] = builder.split(/^win:$/m)
    expect(shared).not.toContain('tray-color')
    expect(windows).toContain('filter: ["tray-color*.png", "tray-recording*.png"]')
    expect(windows).toContain('signExts: [".dll", ".node"]')
  })

  it('Ajustes dice cuándo se borra el audio si los resúmenes se generan a mano', () => {
    const settings = readFileSync(join(__dirname, '../../src/renderer/src/screens/Settings.tsx'), 'utf8')
    setLanguage('es')
    expect(t(/t\("(When off, new meetings' audio[^"]+)"\)/.exec(settings)![1])).toContain('Si generás los resúmenes manualmente, se borra al terminar la transcripción.')
  })
})
