import { MedicalDialog } from './MedicalDialog'
import { useEffect, useState } from 'react'
import type { EscribaLicenseStatus } from '../../../escriba/preload'

function cleanError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '')
}

function ProfileName() {
  const [saved, setSaved] = useState<string>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let active = true
    void window.escriba.vault.status().then(status => {
      if (!active) return
      if (status.displayName == null) throw new Error('No se pudo leer el nombre.')
      setSaved(status.displayName)
      setName(status.displayName)
    }).catch(() => { if (active) setError('No se pudo leer tu nombre. Volvé a abrir Cuenta.') })
    return () => { active = false }
  }, [])
  const next = name.trim()
  const disabled = busy || saved === undefined || !next || next === saved
  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (disabled || saved === undefined) return
    setBusy(true)
    setError('')
    try {
      const result = await window.escriba.vault.renameProfile(saved, next)
      setName(result)
      setSaved(result)
      setNotice('Nombre guardado. Tus contactos verán el cambio cuando sincronicen con la versión 0.2.6 o posterior.')
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="medical-section escriba-stack" onSubmit={save}>
      <h3><label htmlFor="medical-profile-name">Nombre para tus contactos</label></h3>
      <div className="escriba-row medical-inputs">
        <input id="medical-profile-name" data-testid="medical-profile-name" value={name} maxLength={80}
          disabled={saved === undefined || busy} autoComplete="off" aria-describedby="medical-profile-hint" required
          onChange={event => { setName(event.target.value); setNotice(''); setError('') }} />
        <button type="submit" className="escriba-btn escriba-btn-primary escriba-btn-sm" disabled={disabled}>
          {busy ? 'Guardando…' : 'Guardar nombre'}
        </button>
      </div>
      <p className="escriba-muted" id="medical-profile-hint">
        Se actualiza en Contactos. Las sesiones y los nombres de las voces quedan como están.
      </p>
      {notice && <p role="status" className="escriba-notice">{notice}</p>}
      {error && <p role="alert" className="escriba-alert">{error}</p>}
    </form>
  )
}

export function LicenseAndVaultModal({
  onClose,
  onLicenseChange,
}: {
  onClose: () => void
  onLicenseChange: (st: EscribaLicenseStatus) => void
}) {
  const [license, setLicense] = useState<EscribaLicenseStatus | null>(null)
  const [keyInput, setKeyInput] = useState('')
  const [savedAccess, setSavedAccess] = useState(false)
  const [curPass, setCurPass] = useState('')
  const [newPass, setNewPass] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    void window.escriba.license.status().then(setLicense)
    void window.escriba.vault.access().then(x => setSavedAccess(x.saved)).catch(() => {})
  }, [])

  async function activateLicense(e: React.FormEvent) {
    e.preventDefault()
    if (!keyInput.trim() || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const st = await window.escriba.license.activate(keyInput.trim())
      setLicense(st)
      onLicenseChange(st)
      setKeyInput('')
      setNotice('Licencia activada y verificada.')
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  async function changePass(e: React.FormEvent) {
    e.preventDefault()
    if (!curPass || newPass.length < 10 || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await window.escriba.vault.changePassphrase(curPass, newPass)
      setSavedAccess(false)
      setCurPass('')
      setNewPass('')
      setNotice('Cambiaste la contraseña de tu bóveda.')
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <MedicalDialog title="Cuenta y bóveda" testId="escriba-settings-modal" onClose={onClose}>
      {error && (
        <div className="escriba-alert" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="escriba-notice" role="status">
          {notice}
        </div>
      )}

      <ProfileName />
      <div className="medical-section escriba-stack">
        <div className="escriba-row between">
          <h3>Licencia</h3>
          {license && (
            <span
              className={`escriba-chip ${license.state === 'valid' ? 'ok' : license.state === 'trial' ? 'warn' : 'err'}`}
            >
              {license.state === 'valid'
                ? `Activa (${license.name ?? license.plan ?? 'Escriba Medical'})`
                : license.state === 'trial'
                  ? `Prueba gratuita · ${license.daysLeft ?? 0} días`
                  : 'Acceso de solo lectura'}
            </span>
          )}
        </div>
        {license?.notice && <p className="escriba-error-inline">{license.notice}</p>}
        <form onSubmit={activateLicense} className="escriba-row medical-inputs">
          <input
            className="escriba-mono"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            aria-label="Clave de licencia"
            placeholder="Clave de licencia"
          />
          <button
            type="submit"
            className="escriba-btn escriba-btn-primary escriba-btn-sm"
            disabled={busy || !keyInput.trim()}
          >
            Activar
          </button>
          {license?.state === 'valid' && (
            <button
              type="button"
              className="escriba-btn escriba-btn-ghost escriba-btn-sm"
              onClick={async () => {
                if (busy) return
                setBusy(true)
                setError('')
                setNotice('')
                try {
                  const st = await window.escriba.license.remove()
                  setLicense(st)
                  onLicenseChange(st)
                } catch (err) {
                  setError(cleanError(err))
                } finally {
                  setBusy(false)
                }
              }}
            >
              Quitar
            </button>
          )}
        </form>
      </div>

      <form onSubmit={changePass} className="medical-section escriba-stack">
        <h3>Contraseña de la bóveda</h3>
        {savedAccess && <label className="escriba-check">
          <input type="checkbox" checked={savedAccess} disabled={busy} data-testid="account-remember-access" onChange={async () => {
            try {
              await window.escriba.vault.forget()
              setSavedAccess(false)
              setNotice('La próxima vez vas a necesitar la contraseña de Escriba.')
            } catch { setError('No se pudo quitar el acceso guardado.') }
          }} />
          <span>Recordar contraseña<br /><small>Destildá para borrar el acceso guardado en este equipo.</small></span>
        </label>}
        {!savedAccess && <p className="escriba-muted">Para recordar tu contraseña, marcá «Recordar contraseña» al desbloquear la bóveda.</p>}
        <div className="medical-passwords">
          <label className="escriba-field">
            Contraseña actual
            <input
              type="password"
              autoComplete="current-password"
              value={curPass}
              onChange={(e) => setCurPass(e.target.value)}
            />
          </label>
          <label className="escriba-field">
            Nueva contraseña
            <input
              type="password"
              autoComplete="new-password"
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              placeholder="Al menos 10 caracteres"
            />
          </label>
          <button
            type="submit"
            className="escriba-btn escriba-btn-ghost escriba-btn-sm"
            disabled={busy || !curPass || newPass.length < 10}
          >
            Cambiar contraseña
          </button>
        </div>
      </form>
    </MedicalDialog>
  )
}
