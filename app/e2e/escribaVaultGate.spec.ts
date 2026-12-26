import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const main = join(import.meta.dirname, '../out/main/index.js')
const open = (userData: string, legacyDir: string) => electron.launch({
  args: [main],
  env: {
    ...process.env,
    YOGURT_FAKE: '1',
    YOGURT_FAKE_SPEECH: '1',
    YOGURT_FAKE_LLM_MS: '10',
    YOGURT_SYSTEM_LANGUAGES: 'es',
    YOGURT_USER_DATA: userData,
    ESCRIBA_TEST_VAULT_GATE: '1',
    ESCRIBA_TEST_DEVICE_SECRET: 'e2e-vault-gate-secret',
    ESCRIBA_FAST_KDF_FOR_TESTS: '1',
    ESCRIBA_LEGACY_DIR: legacyDir,
  },
})
async function createVault(page: Page) {
  await page.getByTestId('escriba-create-name').fill('Demo')
  await page.getByTestId('escriba-create-pass').fill('frase-clinica-segura-2026')
  await page.getByTestId('escriba-create-pass2').fill('frase-clinica-segura-2026')
  await page.getByTestId('escriba-create-submit').click()
  await expect(page.getByTestId('escriba-recovery-code')).toBeVisible()
}
async function confirmCode(page: Page) {
  await expect(page.getByTestId('escriba-recovery-continue')).toBeDisabled()
  await page.getByRole('checkbox', { name: 'Lo guardé en un lugar seguro' }).check()
  await page.getByTestId('escriba-recovery-continue').click()
}

test('una creación cortada se empieza de nuevo y el código se vuelve a ver al recargar o volver de salir, hasta confirmar que se guardó', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'escriba-gate-e2e-'))
  const legacyDir = mkdtempSync(join(tmpdir(), 'escriba-legacy-empty-'))
  // Lo que queda si la creación se corta antes de guardar algo.
  writeFileSync(join(userData, 'vault.db'), '')
  const app = await open(userData, legacyDir)
  try {
    const page = await app.firstWindow()
    await createVault(page)
    const code = page.getByTestId('escriba-recovery-code')
    const shown = await code.innerText()
    for (let i = 0; i < 2; i++) {
      await page.reload()
      await expect(code).toHaveText(shown)
    }
    await expect.poll(() => page.evaluate(async () => (await window.escriba.vault.status()).ready)).toBe(true)
    const asked = await app.evaluate(({ dialog, Menu }) => new Promise<string>(resolve => {
      dialog.showMessageBox = async (...args: unknown[]) => {
        resolve((args.at(-1) as Electron.MessageBoxOptions).message)
        return { response: 0, checkboxChecked: false }
      }
      Menu.getApplicationMenu()!.getMenuItemById('quit')!.click()
    }))
    expect(asked).toBe('Todavía no guardaste tu código de recuperación')
    await expect(code).toHaveText(shown)
    await confirmCode(page)
    const home = page.getByTestId('home')
    await expect(home).toBeVisible({ timeout: 15_000 })
    await page.reload()
    await expect(home).toBeVisible({ timeout: 15_000 })
    await expect(code).toHaveCount(0)
  } finally {
    await app.close()
    rmSync(userData, { recursive: true, force: true })
    rmSync(legacyDir, { recursive: true, force: true })
  }
})

test('si al cambiar la contraseña no se pudo borrar el acceso guardado, Cuenta lo sigue mostrando para poder quitarlo', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'escriba-gate-e2e-'))
  const legacyDir = mkdtempSync(join(tmpdir(), 'escriba-legacy-empty-'))
  const access = join(userData, 'medical-access.v1')
  const app = await open(userData, legacyDir)
  try {
    const page = await app.firstWindow()
    await createVault(page)
    await confirmCode(page)
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
    // El aviso real detiene la app hasta que alguien lo cierra.
    await app.evaluate(({ dialog }) => { dialog.showErrorBox = title => { (globalThis as { avisos?: string[] }).avisos = [title] } })
    // Una carpeta en lugar del archivo: figura como guardado y no se puede borrar.
    mkdirSync(access)
    await page.getByTestId('escriba-toolbar').getByRole('button', { name: 'Cuenta' }).click()
    const remembered = page.getByTestId('account-remember-access')
    await expect(remembered).toBeChecked()
    const change = async (from: string, to: string) => {
      await page.getByLabel('Contraseña actual').fill(from)
      await page.getByLabel('Nueva contraseña').fill(to)
      await page.getByRole('button', { name: 'Cambiar contraseña' }).click()
      await expect(page.getByLabel('Contraseña actual')).toHaveValue('')
      await expect(page.getByText('Cambiaste la contraseña de tu bóveda.')).toBeVisible()
    }
    await change('frase-clinica-segura-2026', 'otra-frase-segura-2026')
    expect(await app.evaluate(() => (globalThis as { avisos?: string[] }).avisos)).toEqual(['No se borró el acceso guardado'])
    await expect(remembered).toBeChecked()

    rmSync(access, { recursive: true })
    writeFileSync(access, 'inventado')
    await change('otra-frase-segura-2026', 'tercera-frase-segura-2026')
    await expect(remembered).toHaveCount(0)
    expect(existsSync(access)).toBe(false)
  } finally {
    await app.close()
    rmSync(userData, { recursive: true, force: true })
    rmSync(legacyDir, { recursive: true, force: true })
  }
})

test('Vault Gate bloquea arranque antes de abrir SQLCipher, cifra yogurt.db y permite bloquear', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'escriba-gate-e2e-'))
  const legacyDir = mkdtempSync(join(tmpdir(), 'escriba-legacy-empty-'))
  const app = await open(userData, legacyDir)
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('escriba-vault-gate')).toBeVisible()
    // Antes de desbloquear, yogurt.db NO debe haberse abierto ni creado todavía.
    expect(existsSync(join(userData, 'yogurt.db'))).toBe(false)

    // Muestra el código de recuperación de 30 símbolos y exige confirmación antes de entrar.
    await createVault(page)
    await confirmCode(page)

    // Una vez desbloqueada, carga el workspace de Yogurt sobre yogurt.db cifrado con SQLCipher.
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
    const dbPath = join(userData, 'yogurt.db')
    expect(existsSync(dbPath)).toBe(true)
    const header = readFileSync(dbPath).subarray(0, 16).toString('latin1')
    expect(header).not.toBe('SQLite format 3\0')

    // Controles de la bóveda integrados en la navegación.
    await expect(page.getByTestId('escriba-toolbar')).toBeVisible()
    await page.getByTestId('medical-contacts').click()
    await expect(page.getByTestId('escriba-contacts-page')).toBeVisible()
    await expect(page.getByTestId('medical-contacts')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.getByTestId('nav-home').click()

    await page.getByTestId('escriba-toolbar').getByRole('button', { name: 'Cuenta' }).click()
    await expect(page.getByTestId('escriba-settings-modal')).toBeVisible()
    await expect(page.getByTestId('escriba-settings-modal')).toContainText('Cuenta y bóveda')
    await expect(page.getByTestId('escriba-settings-modal')).not.toContainText('Plantilla')
    const profile = page.getByTestId('medical-profile-name')
    const saveName = page.getByRole('button', { name: 'Guardar nombre' })
    const identity = await page.evaluate(async () => (await window.escriba.vault.status()).identityFingerprint)
    const localName = await page.evaluate(async () => (await window.yogurt.settings.get()).myName)
    await expect(profile).toHaveValue('Demo')
    await profile.fill('   ')
    await expect(saveName).toBeDisabled()
    await profile.fill('Nuevo nombre')
    await saveName.click()
    await expect(page.getByText(/Nombre guardado/)).toBeVisible()
    const renamed = await page.evaluate(() => window.escriba.vault.status())
    expect(renamed.displayName).toBe('Nuevo nombre')
    expect(renamed.identityFingerprint).toBe(identity)
    expect(await page.evaluate(async () => (await window.yogurt.settings.get()).myName)).toBe(localName)

    await page.getByTestId('escriba-settings-modal').getByRole('button', { name: 'Cerrar' }).click()

    await page.getByTestId('new-note').click()
    await expect(page.getByTestId('medical-start')).toBeVisible()
    await expect(page.getByTestId('medical-confirm-start')).toHaveText('Grabar en privado')
    await page.getByTestId('medical-confirm-start').click()
    await expect(page.getByTestId('session-sync')).toHaveText('Compartir en vivo')
    await expect(page.getByTestId('note-transcript-toggle')).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('note-notes-tab').click()
    await page.getByTestId('note-pause').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-paused', 'true')
    await expect(page.getByTestId('note-notes-tab')).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('note-pause').click()
    await page.getByTestId('share-button').click()
    await page.getByTestId('medical-share').click()
    const dialog = page.getByTestId('medical-session')
    await expect(dialog).toContainText('esta sesión')
    await expect(dialog.locator('.medical-attendees')).not.toHaveAttribute('open', '')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await page.getByTestId('note-menu-button').click()
    await expect(page.getByTestId('medical-divide')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('transcript-bubble').first()).toBeAttached({ timeout: 10_000 })
    await page.getByTestId('note-stop').click()
    await expect(page.getByTestId('note-state')).not.toHaveAttribute('data-state', 'recording')
    await page.getByTestId('note-menu-button').click()
    await page.getByTestId('medical-divide').click()
    await expect(page.getByTestId('escriba-division-modal')).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByTestId('note-summary-tab').click()
    await page.getByTestId('note-transcript-toggle').click()
    for (const track of ['me', 'them']) {
      const player = page.getByTestId('player-audio-' + track)
      await expect.poll(() => player.evaluate((a: HTMLAudioElement) => a.readyState)).toBeGreaterThan(0)
    }
    const audio = page.getByTestId('player-audio-me')
    await page.locator('audio').evaluateAll(els => els.forEach(el => { if (el instanceof HTMLAudioElement) el.muted = true }))
    await page.getByTestId('player-toggle').click()
    await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime)).toBeGreaterThan(0)
    await page.getByTestId('player-toggle').click()
    const noteTitle = await page.getByTestId('note-title').boundingBox()
    expect(noteTitle!.y).toBeGreaterThanOrEqual(52)
    await page.getByTestId('note-summary-tab').click()
    await expect(page.getByTestId('note-resume')).toHaveAccessibleName('Reanudar grabación')
    const sessionId = await page.evaluate(async () => (await window.yogurt.nav.current()).slice('/note/'.length))
    const savedTitle = () => page.evaluate(id => window.yogurt.meetings.get(id), sessionId)
    await expect(page.getByTestId('note-title')).toHaveText('Launch plan and release notes')
    expect(await savedTitle()).toMatchObject({ title: 'Launch plan and release notes', titleSource: 'auto' })
    await expect(page.getByTestId('optimize-title')).toHaveCount(0)
    await page.getByTestId('note-title').getByRole('button').click()
    await page.getByTestId('note-title-input').fill('Título que elegí')
    await page.getByTestId('note-title-input').press('Enter')
    await expect(page.getByTestId('note-title')).toHaveText('Título que elegí')
    const refresh = page.getByRole('button', { name: 'Actualizar título' })
    await expect(refresh).toHaveAttribute('title', 'Actualizar título')
    await expect(refresh).toHaveText('')
    await refresh.press('Enter')
    const use = page.getByRole('button', { name: 'Usar título' })
    await expect(use).toBeFocused()
    await expect(page.getByTestId('note-title')).toHaveText('Título que elegí')
    await page.getByRole('button', { name: 'Descartar', exact: true }).click()
    await expect(page.getByTestId('note-title')).toHaveText('Título que elegí')
    await expect(refresh).toBeFocused()
    expect(await savedTitle()).toMatchObject({ title: 'Título que elegí', titleSource: 'user' })
    await refresh.click()
    await use.click()
    await expect(page.getByTestId('note-title')).toHaveText('Launch plan and release notes')
    expect(await savedTitle()).toMatchObject({ title: 'Launch plan and release notes', titleSource: 'user' })

    await page.getByTestId('note-resume').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect(page.getByTestId('note-transcript-toggle')).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('note-stop').click()
    await expect(page.getByTestId('note-resume')).toHaveAccessibleName('Reanudar grabación')
    await page.getByTestId('note-notes-tab').click()
    // Yogurt ignora 300 ms el botón que reemplaza a Detener, para que un doble clic no vuelva a grabar.
    await page.waitForTimeout(300)
    await page.getByTestId('note-resume').click()
    await expect(page.getByTestId('note-state')).toHaveAttribute('data-state', 'recording')
    await expect(page.getByTestId('note-notes-tab')).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('note-stop').click()
    await expect(page.getByTestId('note-resume')).toHaveAccessibleName('Reanudar grabación')
    await page.getByTestId('nav-home').click()
    await page.getByTestId('medical-contacts').click()
    await expect(page.getByTestId('escriba-contacts-page')).toBeVisible()
    await expect(dialog).toHaveCount(0)

    // An earlier version saved a summary, but the title was still the default.
    const old = await app.evaluate(() => {
      const fake = (globalThis as unknown as { __fake__: { bigMeeting(n: number, fixture: 'untitled'): string } }).__fake__
      return fake.bigMeeting(4, 'untitled')
    })
    const oldMeeting = () => page.evaluate(id => window.yogurt.meetings.get(id), old)
    const oldNotes = () => page.evaluate(id => window.yogurt.notes.get(id), old)
    expect(await oldNotes()).toMatchObject({ enhanced: 'Resumen anterior', edited: true })
    expect(await oldMeeting()).toMatchObject({ title: 'Sesión', titleSource: 'generic' })
    await page.evaluate(id => window.yogurt.nav.go('/note/' + id), old)
    await expect(page.getByTestId('note-title')).toHaveText('Launch plan and release notes')
    expect(await oldMeeting()).toMatchObject({ titleSource: 'auto' })
    expect(await oldNotes()).toMatchObject({ enhanced: 'Resumen anterior', edited: true })
    await expect(refresh).toHaveCount(0)
    await page.getByTestId('nav-home').click()

    await page.getByTestId('escriba-lock-btn').click()
    await expect(page.getByTestId('escriba-vault-gate')).toBeVisible()
  } finally {
    await app.close()
    rmSync(userData, { recursive: true, force: true })
    rmSync(legacyDir, { recursive: true, force: true })
  }
})

test('bloquear o salir guarda lo último que se escribió y lo prepara para quien comparte la sesión', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'escriba-gate-e2e-'))
  const legacyDir = mkdtempSync(join(tmpdir(), 'escriba-legacy-empty-'))
  let app = await open(userData, legacyDir)
  try {
    let page = await app.firstWindow()
    await createVault(page)
    await confirmCode(page)
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
    const id = await app.evaluate(() =>
      (globalThis as unknown as { __fake__: { bigMeeting(n: number, fixture: 'untitled'): string } }).__fake__.bigMeeting(4, 'untitled'))
    // Lo que recibe la bóveda para mandarle a un contacto. En un archivo, para leerlo también después de salir.
    const log = join(userData, 'enviado.txt')
    const sent = () => readFileSync(log, 'utf8').split('\n')
    const record = () => app.evaluate((_electron, [file, log]) => {
      const bridge = process.getBuiltinModule('node:module').createRequire(file)(file)
      const { appendFileSync } = process.getBuiltinModule('node:fs')
      const update = bridge.syncUpdateSharedMeeting
      bridge.syncUpdateSharedMeeting = (...args: unknown[]) => { appendFileSync(log, args[3] + '\n'); return update(...args) }
    }, [join(import.meta.dirname, '../resources/bin/escriba-bridge.node'), log])
    const type = async (tab: string, editor: string, text: string) => {
      await page.evaluate(id => window.yogurt.nav.go('/note/' + id), id)
      await page.getByTestId(tab).click()
      await page.getByRole('textbox', { name: editor }).fill(text)
      // Si algo quedó sin guardar, salir lo preguntaría y la prueba no terminaría.
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }) })
    }
    // Con el foco en el editor, como al bloquear la pantalla.
    const lock = async () => expect(await page.evaluate(() => window.escriba.vault.lock())).toBe(true)
    const notes = () => page.evaluate(id => window.yogurt.notes.get(id), id)
    const reopen = async () => {
      app = await open(userData, legacyDir)
      page = await app.firstWindow()
      await page.getByTestId('escriba-unlock-pass').fill('frase-clinica-segura-2026')
      await page.getByTestId('escriba-unlock-submit').click()
      await expect(page.getByTestId('home')).toBeVisible({ timeout: 15_000 })
      await record()
    }
    await record()
    await type('note-summary-tab', 'Resumen', 'Resumen corregido al final')
    await lock()
    expect(sent()).toContain('Resumen corregido al final')
    await app.close()
    await reopen()
    expect((await notes()).enhanced).toBe('Resumen corregido al final')

    // Ya guardado, pero todavía sin preparar para el contacto.
    await type('note-summary-tab', 'Resumen', 'Resumen guardado antes de bloquear')
    await expect.poll(async () => (await notes()).enhanced).toBe('Resumen guardado antes de bloquear')
    await lock()
    expect(sent()).toContain('Resumen guardado antes de bloquear')
    await app.close()
    await reopen()

    await type('note-summary-tab', 'Resumen', 'Resumen corregido al salir')
    await app.close()
    expect(sent()).toContain('Resumen corregido al salir')
    await reopen()
    expect((await notes()).enhanced).toBe('Resumen corregido al salir')

    await type('note-notes-tab', 'Mis notas', 'Apunte del último segundo')
    await lock()
    await app.close()
    await reopen()
    expect((await notes()).mine).toBe('Apunte del último segundo')
  } finally {
    await app.close()
    rmSync(userData, { recursive: true, force: true })
    rmSync(legacyDir, { recursive: true, force: true })
  }
})
