import { _electron as electron, expect, test } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Run only with the debug bridge and a synthetic keyring, never with personal data.
test.skip(process.env.ESCRIBA_TEST_REMEMBER !== '1', 'Requiere el puente debug aislado')
const pass = 'acceso-sintetico-2026'
const open = (profile: string) => electron.launch({
  args: [join(import.meta.dirname, '../out/main/index.js')],
  env: {
    ...process.env, YOGURT_FAKE: '1', YOGURT_SYSTEM_LANGUAGES: 'es', YOGURT_FAKE_SPEECH: '1',
    YOGURT_BACKGROUND: '1', YOGURT_USER_DATA: profile, ESCRIBA_TEST_VAULT_GATE: '1',
    ESCRIBA_TEST_DEVICE_SECRET: 'test-remember-only', ESCRIBA_AUTOLOCK_MS: '86400000', ESCRIBA_FAST_KDF_FOR_TESTS: '1',
    ESCRIBA_LEGACY_DIR: join(profile, 'empty'), ESCRIBA_RELAY_URL: 'https://127.0.0.1:1',
  },
})

test('bloquear el equipo con el código de recuperación a la vista no lo hace perder', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'escriba-access-'))
  const instance = await open(profile)
  const lockScreen = () => instance.evaluate(({ powerMonitor }) => { powerMonitor.emit('lock-screen'); powerMonitor.emit('unlock-screen') })
  try {
    const page = await instance.firstWindow()
    await page.getByTestId('escriba-create-name').fill('Prueba')
    await page.getByTestId('escriba-create-pass').fill(pass)
    await page.getByTestId('escriba-create-pass2').fill(pass)
    await page.getByTestId('remember-access').check()
    await page.getByTestId('escriba-create-submit').click()
    await expect(page.getByTestId('escriba-recovery-code')).toBeVisible()
    await expect.poll(() => page.evaluate(async () => (await window.escriba.vault.access()).followsDevice)).toBe(true)
    await lockScreen()
    await page.getByRole('checkbox', { name: 'Lo guardé en un lugar seguro' }).check()
    await page.getByTestId('escriba-recovery-continue').click()
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
    await lockScreen()
    await expect(page.getByTestId('device-unlock')).toBeVisible()
  } finally {
    await instance.close()
    rmSync(profile, { recursive: true, force: true })
  }
})

test('recordar, reabrir, bloquear y olvidar respetan la decisión incluso al reiniciar', async () => {
  test.setTimeout(100_000)
  const profile = mkdtempSync(join(tmpdir(), 'escriba-access-'))
  const launch = () => open(profile)
  const shots = process.env.ESCRIBA_TEST_SHOTS
  const file = join(profile, 'medical-access.v2')
  const legacy = join(profile, 'medical-access.v1')
  let instance = await launch()
  try {
    let page = await instance.firstWindow()
    const restart = async () => {
      await instance.close()
      instance = await launch()
      page = await instance.firstWindow({ timeout: 10000 })
    }
    const remember = () => page.getByTestId('remember-access')
    const home = () => expect(page.getByTestId('home')).toBeVisible({ timeout: 15000 })
    const enter = async (text: string) => {
      await page.getByTestId('escriba-unlock-pass').fill(text)
      await page.getByTestId('escriba-unlock-submit').click()
    }
    await page.getByTestId('escriba-create-name').fill('Prueba')
    await page.getByTestId('escriba-create-pass').fill(pass)
    await page.getByTestId('escriba-create-pass2').fill(pass)
    await expect(remember()).not.toBeChecked()
    await page.getByTestId('escriba-create-submit').click()
    await page.getByRole('checkbox', { name: 'Lo guardé en un lugar seguro' }).check()
    await page.getByTestId('escriba-recovery-continue').click()
    await home()
    await instance.close()
    writeFileSync(legacy, 'legacy-placeholder')
    instance = await launch()
    page = await instance.firstWindow()
    await expect(remember()).toBeChecked()
    await expect(page.getByRole('button', { name: 'Abrir y recordar en este equipo' })).toBeVisible()
    await expect(page.getByTestId('escriba-unlock-pass')).toHaveCount(0)
    if (shots) await page.screenshot({ path: join(shots, 'acceso-anterior.png'), scale: 'css' })
    await page.getByRole('button', { name: 'Usar contraseña de Escriba' }).click()
    await expect(remember()).toBeChecked()
    await enter('otra-clave-de-prueba')
    await expect(page.getByRole('alert')).toBeVisible()
    expect(existsSync(file)).toBe(false)
    expect(existsSync(legacy)).toBe(true)
    await enter(pass)
    await home()
    expect(existsSync(legacy)).toBe(false)
    expect(readFileSync(file).includes(Buffer.from(pass))).toBe(false)
    await restart()
    await home()
    await restart()
    await home()
    await page.getByTestId('escriba-lock-btn').click()
    await expect(page.getByTestId('escriba-vault-gate')).toBeVisible()
    await restart()
    await expect(remember()).toBeChecked()
    await expect(page.getByTestId('escriba-unlock-pass')).toHaveCount(0)
    await expect(page.getByTestId('device-unlock')).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 'acceso-recordado.png'), scale: 'css' })
    await remember().uncheck()
    await expect(page.getByTestId('escriba-unlock-pass')).toBeVisible()
    await expect(remember()).not.toBeChecked()
    await expect(remember()).toBeEnabled()
    expect(existsSync(file)).toBe(false)
    await restart()
    await expect(remember()).not.toBeChecked()
    await remember().check()
    await enter(pass)
    await home()
    await restart()
    await home()
    expect(existsSync(file)).toBe(true)
  } finally {
    await instance.close()
    rmSync(profile, { recursive: true, force: true })
  }
})
