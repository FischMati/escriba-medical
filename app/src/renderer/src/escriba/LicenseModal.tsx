import { MedicalDialog } from './MedicalDialog'
import { Messages, useAction } from './MedicalTools'
import { useEffect, useState } from 'react'
import type { EscribaLicenseStatus } from '../../../escriba/preload'

function ProfileName() {
  const [saved, setSaved] = useState<string>()
  const [name, setName] = useState('')
  const { busy, error, setError, notice, setNotice, run } = useAction()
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
  function save(event: React.FormEvent) {
    event.preventDefault()
    if (saved === undefined) return
    void run(async () => {
      const result = await window.escriba.vault.renameProfile(saved, next)
      setName(result)
      setSaved(result)
      setNotice('Nombre guardado. Tus contactos verán el cambio cuando sincronicen con la versión 0.2.6 o posterior.')
    })
  }
  return (
    <form className="medical-section escriba-stack" onSubmit={save}>
      <h3><label htmlFor="medical-profile-name">Nombre para tus contactos</label></h3>
      <div className="escriba-row medical-inputs">
        <input id="medical-profile-name" data-testid="medical-profile-name" value={name} maxLength={80}
          disabled={saved === undefined || busy} autoComplete="off" aria-describedby="medical-profile-hint" required
          onChange={event => { setName(event.target.value); setNotice(''); setError('') }} />
        <button type="submit" className="escriba-btn escriba-btn-primary escriba-btn-sm"
          disabled={busy || saved === undefined || !next || next === saved}>
          {busy ? 'Guardando…' : 'Guardar nombre'}
        </button>
      </div>
      <p className="escriba-muted" id="medical-profile-hint">
        Se actualiza en Contactos. Las sesiones y los nombres de las voces quedan como están.
      </p>
      <Messages error={error} notice={notice} />
    </form>
  )
}

function LicenseChip({ license }: { license: EscribaLicenseStatus }) {
  if (license.state === 'valid') {
    return <span className="escriba-chip ok">{`Activa (${license.name ?? license.plan ?? 'Escriba Medical'})`}</span>
  }
  if (license.state === 'trial') return <span className="escriba-chip warn">{`Prueba gratuita · ${license.daysLeft ?? 0} días`}</span>
  return <span className="escriba-chip err">Acceso de solo lectura</span>
}

export function LicenseAndVaultModal({
  license,
  onClose,
  onLicenseChange,
}: {
  license: EscribaLicenseStatus | null
  onClose: () => void
  onLicenseChange: (st: EscribaLicenseStatus) => void
}) {
  const [keyInput, setKeyInput] = useState('')
  const [savedAccess, setSavedAccess] = useState(false)
  const [curPass, setCurPass] = useState('')
  const [newPass, setNewPass] = useState('')
  const { busy, error, setError, notice, setNotice, run } = useAction()

  useEffect(() => {
    void window.escriba.license.status().then(onLicenseChange)
    void window.escriba.vault.access().then(x => setSavedAccess(x.saved)).catch(() => {})
  }, [onLicenseChange])

  function activateLicense(e: React.FormEvent) {
    e.preventDefault()
    void run(async () => {
      onLicenseChange(await window.escriba.license.activate(keyInput.trim()))
      setKeyInput('')
      setNotice('Licencia activada y verificada.')
    })
  }

  function changePass(e: React.FormEvent) {
    e.preventDefault()
    void run(async () => {
      await window.escriba.vault.changePassphrase(curPass, newPass)
      setSavedAccess(false)
      setCurPass('')
      setNewPass('')
      setNotice('Cambiaste la contraseña de tu bóveda.')
    })
  }

  return (
    <MedicalDialog title="Cuenta y bóveda" testId="escriba-settings-modal" onClose={onClose}>
      <Messages error={error} notice={notice} />
      <ProfileName />
      <div className="medical-section escriba-stack">
        <div className="escriba-row between">
          <h3>Licencia</h3>
          {license && <LicenseChip license={license} />}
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
              onClick={() => void run(async () => onLicenseChange(await window.escriba.license.remove()))}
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
