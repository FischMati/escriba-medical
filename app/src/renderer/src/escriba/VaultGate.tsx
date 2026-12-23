import { useEffect, useId, useRef, useState } from 'react'
import type { EscribaApi, EscribaVaultStatus } from '../../../escriba/preload'
import { Messages, useAction } from './MedicalTools'

function hardToGuess(value: string): boolean {
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((re) => re.test(value)).length
  return value.length >= 16 || (value.length >= 12 && classes >= 3)
}

function LogoMark() {
  return (
    <svg width="28" height="28" viewBox="0 0 1024 1024" aria-hidden="true">
      <rect x="64" y="64" width="896" height="896" rx="200" fill="var(--escriba-sello)" />
      <g fill="var(--escriba-hoja)">
        <rect x="262" y="430" width="64" height="164" rx="32" />
        <rect x="362" y="340" width="64" height="344" rx="32" />
        <rect x="462" y="262" width="64" height="500" rx="32" />
        <rect x="562" y="370" width="64" height="284" rx="32" />
        <rect x="662" y="452" width="64" height="120" rx="32" />
      </g>
    </svg>
  )
}

export function VaultGate({
  status,
  onUnlocked,
}: {
  status: EscribaVaultStatus
  onUnlocked: () => void
}) {
  const [recovering, setRecovering] = useState(false)
  const [name, setName] = useState('')
  const [pass, setPass] = useState('')
  const [pass2, setPass2] = useState('')
  const [code, setCode] = useState('')
  const { busy, error, setError, run } = useAction()
  const [recovery, setRecovery] = useState<string | null>(null)
  const [savedCode, setSavedCode] = useState(false)
  const [copied, setCopied] = useState(false)
  const passRef = useRef<HTMLInputElement>(null)
  const reqsId = useId()
  // undefined: todavía se está consultando. null: no se pudo consultar.
  const [access, setAccess] = useState<Awaited<ReturnType<EscribaApi['vault']['access']>> | null>()
  const [remember, setRemember] = useState(false)
  const [usePassword, setUsePassword] = useState(false)
  useEffect(() => {
    let active = true
    setAccess(undefined)
    void window.escriba.vault.access().then(result => {
      if (!active) return
      const saved = status.exists && result.saved
      setAccess({ ...result, saved })
      setRemember(saved)
    }).catch(() => {
      if (!active) return
      setAccess(null)
      setError('No se pudo consultar el acceso guardado.')
    })
    return () => { active = false }
  }, [status.exists, setError])
  function toggleRemember(checked: boolean) {
    setRemember(checked)
    if (checked || !access?.saved) return
    void run(async () => {
      try {
        await window.escriba.vault.forget()
      } catch {
        setRemember(true)
        throw new Error('No se pudo quitar el acceso guardado.')
      }
      setAccess({ ...access, saved: false })
      setUsePassword(false)
    })
  }
  const needsConsent = !!access?.saved && !access.followsDevice
  const option = access && (access.supported || access.saved) && <div>
    <label className="escriba-check">
      <input type="checkbox" data-testid="remember-access" checked={remember} disabled={busy}
        onChange={event => toggleRemember(event.target.checked)} />
      <span>Recordar contraseña</span>
    </label>
    {remember && (!access.saved || usePassword || !access.available) && <small>
      La bóveda quedará abierta mientras el equipo esté desbloqueado. Quien lo use podrá entrar.
    </small>}
  </div>
  const useDevice = (migrate: boolean) => run(async () => {
    await window.escriba.vault.unlockSaved(migrate)
    onUnlocked()
  })

  useEffect(() => {
    if (!recovery) return
    const timer = window.setInterval(() => {
      void window.escriba.vault.touch().catch(() => {})
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [recovery])

  const longEnough = pass.length >= 10
  const canCreate = !!name.trim() && longEnough && pass === pass2
  const canRecover = !!code.trim() && longEnough

  function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!canCreate) return
    void run(async () => {
      const res = await window.escriba.vault.create(name.trim(), pass, remember)
      setPass('')
      setPass2('')
      setRecovery(res.recoveryCode)
    })
  }

  function handleUnlock(e: React.FormEvent) {
    e.preventDefault()
    void run(async () => {
      try {
        await window.escriba.vault.unlock(pass, remember)
      } catch (err) {
        passRef.current?.focus()
        throw err
      } finally {
        setPass('')
      }
      onUnlocked()
    })
  }

  function handleRecover(e: React.FormEvent) {
    e.preventDefault()
    if (!canRecover) return
    void run(async () => {
      await window.escriba.vault.recover(code.trim(), pass)
      setCode('')
      setPass('')
      onUnlocked()
    })
  }

  return (
    <div className="escriba-gate" data-testid="escriba-vault-gate">
      <div className="drag fixed inset-x-0 top-0 h-10" />
      <div className="escriba-gate-card">
        <div className="escriba-gate-brand">
          <LogoMark />
          <span>Escriba Medical</span>
        </div>

        {recovery ? (
          <div className="escriba-stack">
            <h1>Tu código de recuperación</h1>
            <p className="escriba-muted">
              Guardá este código en un lugar seguro. Lo vas a necesitar si olvidás tu contraseña o cambiás de equipo.
            </p>
            <div className="escriba-recovery-code" data-testid="escriba-recovery-code">{recovery}</div>
            <button
              type="button"
              className="escriba-btn escriba-btn-ghost"
              onClick={() => {
                void navigator.clipboard?.writeText(recovery).then(() => setCopied(true)).catch(() => {})
              }}
            >
              {copied ? 'Código copiado' : 'Copiar código'}
            </button>
            <label className="escriba-check">
              <input type="checkbox" checked={savedCode} onChange={(e) => setSavedCode(e.target.checked)} />
              <span>Lo guardé en un lugar seguro</span>
            </label>
            <button
              type="button"
              className="escriba-btn escriba-btn-primary"
              disabled={!savedCode}
              data-testid="escriba-recovery-continue"
              onClick={onUnlocked}
            >
              Empezar
            </button>
          </div>
        ) : !status.exists ? (
          <form onSubmit={handleCreate} className="escriba-stack">
            <h1>Creá tu bóveda</h1>
            <p className="escriba-muted">
              Las sesiones se guardan cifradas en este equipo.
            </p>
            <label className="escriba-field">
              <span>Nombre para tus contactos</span>
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                placeholder="Nombre o alias"
                data-testid="escriba-create-name"
              />
            </label>
            <label className="escriba-field">
              <span>Contraseña</span>
              <input
                type="password"
                aria-describedby={reqsId}
                value={pass}
                onChange={(e) => setPass(e.target.value)}
                autoComplete="new-password"
                data-testid="escriba-create-pass"
              />
              <ul className="escriba-reqs" id={reqsId}>
                <li className={longEnough ? 'met' : ''}>Al menos 10 caracteres</li>
                <li className={hardToGuess(pass) ? 'met' : ''}>Usá una frase difícil de adivinar</li>
              </ul>
            </label>
            <label className="escriba-field">
              <span>Repetí la contraseña</span>
              <input
                type="password"
                value={pass2}
                onChange={(e) => setPass2(e.target.value)}
                autoComplete="new-password"
                data-testid="escriba-create-pass2"
              />
              {pass2 && pass2 !== pass && <small className="escriba-error-inline">Las contraseñas no coinciden</small>}
            </label>
            {option}
            <Messages error={error} />
            <button
              type="submit"
              className="escriba-btn escriba-btn-primary"
              disabled={!canCreate || busy}
              data-testid="escriba-create-submit"
            >
              {busy ? 'Protegiendo la bóveda…' : 'Crear bóveda'}
            </button>
          </form>
        ) : recovering ? (
          <form onSubmit={handleRecover} className="escriba-stack">
            <h1>Recuperar acceso</h1>
            <label className="escriba-field">
              <span>Código de recuperación</span>
              <input
                className="escriba-mono"
                autoFocus
                spellCheck={false}
                autoComplete="off"
                value={code}
                onChange={(e) => { setCode(e.target.value); setError('') }}
                placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
              />
            </label>
            <label className="escriba-field">
              <span>Contraseña nueva</span>
              <input
                type="password"
                aria-describedby={reqsId}
                value={pass}
                onChange={(e) => { setPass(e.target.value); setError('') }}
                autoComplete="new-password"
              />
              <ul className="escriba-reqs" id={reqsId}>
                <li className={longEnough ? 'met' : ''}>Al menos 10 caracteres</li>
              </ul>
            </label>
            <Messages error={error} />
            <button
              type="submit"
              className="escriba-btn escriba-btn-primary"
              disabled={!canRecover || busy}
            >
              {busy ? 'Recuperando…' : 'Recuperar'}
            </button>
            <button
              type="button"
              className="escriba-link"
              onClick={() => { setRecovering(false); setError(''); setPass('') }}
            >
              Volver
            </button>
          </form>
        ) : access === undefined ? (
          <p className="escriba-muted" role="status">Comprobando el acceso…</p>
        ) : access?.saved && access.available && !usePassword ? (
          <div className="escriba-stack">
            <h1>{needsConsent ? 'Abrir bóveda' : 'Bóveda bloqueada'}</h1>
            <p className="escriba-muted">
              {needsConsent
                ? `Confirmá con ${access.label}. La bóveda quedará abierta mientras el equipo esté desbloqueado y cualquiera que lo use podrá entrar.`
                : `Confirmá con ${access.label} para volver a entrar.`}
            </p>
            {option}
            <Messages error={error} />
            <button type="button" className="escriba-btn escriba-btn-primary" disabled={busy}
              data-testid="device-unlock" onClick={() => useDevice(needsConsent)}>
              {busy ? 'Verificando…' : needsConsent ? 'Abrir y recordar en este equipo' : 'Desbloquear'}
            </button>
            {needsConsent && <button type="button" className="escriba-link" disabled={busy}
              onClick={() => useDevice(false)}>Abrir solo esta vez</button>}
            <button type="button" className="escriba-link" disabled={busy}
              onClick={() => { setError(''); setUsePassword(true) }}>Usar contraseña de Escriba</button>
          </div>
        ) : (
          <form onSubmit={handleUnlock} className="escriba-stack">
            <h1>Desbloquear bóveda</h1>
            {access?.saved && !access.available &&
              <p className="escriba-muted">El equipo no pudo verificar tu identidad. Podés entrar con la contraseña de Escriba.</p>}
            {status.hasLegacy && (
              <div className="escriba-notice" role="status">
                Ingresá tu contraseña de Escriba para abrir tu bóveda anterior.
              </div>
            )}
            <label className="escriba-field">
              <span>Contraseña de Escriba</span>
              <input
                ref={passRef}
                type="password"
                autoFocus
                value={pass}
                onChange={(e) => { setPass(e.target.value); setError('') }}
                autoComplete="current-password"
                data-testid="escriba-unlock-pass"
              />
            </label>
            {option}
            <Messages error={error} />
            <button
              type="submit"
              className="escriba-btn escriba-btn-primary"
              disabled={!pass || busy}
              data-testid="escriba-unlock-submit"
            >
              {busy ? 'Verificando…' : 'Desbloquear'}
            </button>
            {access?.saved && access.available && <button type="button" className="escriba-link" disabled={busy}
              onClick={() => { setError(''); setPass(''); setUsePassword(false) }}>Volver al acceso guardado</button>}
            <button
              type="button"
              className="escriba-link"
              disabled={busy}
              onClick={() => { setRecovering(true); setError(''); setPass('') }}
            >
              Usar el código de recuperación
            </button>
          </form>
        )}
      </div>
    </div>
  )
}
