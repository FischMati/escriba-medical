import { useEffect, useId, useRef, useState } from 'react'
import { Logo } from '../components/Logo'
import type { EscribaApi, EscribaVaultStatus } from '../../../escriba/preload'
import { Field, Messages, useAction } from './MedicalTools'

function hardToGuess(value: string): boolean {
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((re) => re.test(value)).length
  return value.length >= 16 || (value.length >= 12 && classes >= 3)
}

/** El código se muestra una sola vez: mientras está a la vista, la bóveda no se bloquea por inactividad. */
function RecoveryCode({ code, onContinue }: { code: string; onContinue: () => void }) {
  const [saved, setSaved] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    const timer = window.setInterval(() => {
      void window.escriba.vault.touch().catch(() => {})
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [])
  return (
    <div className="escriba-stack">
      <h1>Tu código de recuperación</h1>
      <p className="escriba-muted">
        Guardá este código en un lugar seguro. Lo vas a necesitar si olvidás tu contraseña o cambiás de equipo.
      </p>
      <div className="escriba-recovery-code" data-testid="escriba-recovery-code">{code}</div>
      <button
        type="button"
        className="escriba-btn escriba-btn-ghost"
        onClick={() => {
          void navigator.clipboard?.writeText(code).then(() => setCopied(true)).catch(() => {})
        }}
      >
        {copied ? 'Código copiado' : 'Copiar código'}
      </button>
      <label className="escriba-check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>Lo guardé en un lugar seguro</span>
      </label>
      <button
        type="button"
        className="escriba-btn escriba-btn-primary"
        disabled={!saved}
        data-testid="escriba-recovery-continue"
        onClick={onContinue}
      >
        Empezar
      </button>
    </div>
  )
}

export function VaultGate({
  status,
  onUnlocked,
}: {
  status: EscribaVaultStatus
  onUnlocked: () => void
}) {
  // Cómo se entra. Si no hay un acceso guardado que se pueda usar, «saved» también pide la contraseña.
  const [mode, setMode] = useState<'saved' | 'password' | 'recover'>('saved')
  const [name, setName] = useState('')
  const [pass, setPass] = useState('')
  const [pass2, setPass2] = useState('')
  const [code, setCode] = useState('')
  const { busy, error, setError, run } = useAction()
  const [recovery, setRecovery] = useState<string | null>(null)
  const passRef = useRef<HTMLInputElement>(null)
  const reqsId = useId()
  // undefined: todavía se está consultando. null: no se pudo consultar.
  const [access, setAccess] = useState<Awaited<ReturnType<EscribaApi['vault']['access']>> | null>()
  const [remember, setRemember] = useState(false)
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
    })
  }
  function switchTo(next: typeof mode) {
    setMode(next)
    setError('')
    setPass('')
  }
  const needsConsent = !!access?.saved && !access.followsDevice
  const option = access && (access.supported || access.saved) && <div>
    <label className="escriba-check">
      <input type="checkbox" data-testid="remember-access" checked={remember} disabled={busy}
        onChange={event => toggleRemember(event.target.checked)} />
      <span>Recordar contraseña</span>
    </label>
    {remember && (!access.saved || mode === 'password' || !access.available) && <small>
      La bóveda quedará abierta mientras el equipo esté desbloqueado. Quien lo use podrá entrar.
    </small>}
  </div>
  const useDevice = (migrate: boolean) => run(async () => {
    await window.escriba.vault.unlockSaved(migrate)
    onUnlocked()
  })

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

  function screen() {
    if (recovery) return <RecoveryCode code={recovery} onContinue={onUnlocked} />
    if (!status.exists) return (
      <form onSubmit={handleCreate} className="escriba-stack">
        <h1>Creá tu bóveda</h1>
        <p className="escriba-muted">
          Las sesiones se guardan cifradas en este equipo.
        </p>
        <Field label="Nombre para tus contactos" autoFocus value={name} onValue={setName}
          maxLength={80} placeholder="Nombre o alias" data-testid="escriba-create-name" />
        <Field label="Contraseña" type="password" aria-describedby={reqsId} value={pass} onValue={setPass}
          autoComplete="new-password" data-testid="escriba-create-pass">
          <ul className="escriba-reqs" id={reqsId}>
            <li className={longEnough ? 'met' : ''}>Al menos 10 caracteres</li>
            <li className={hardToGuess(pass) ? 'met' : ''}>Usá una frase difícil de adivinar</li>
          </ul>
        </Field>
        <Field label="Repetí la contraseña" type="password" value={pass2} onValue={setPass2}
          autoComplete="new-password" data-testid="escriba-create-pass2">
          {pass2 && pass2 !== pass && <small className="escriba-error-inline">Las contraseñas no coinciden</small>}
        </Field>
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
    )
    if (mode === 'recover') return (
      <form onSubmit={handleRecover} className="escriba-stack">
        <h1>Recuperar acceso</h1>
        <Field label="Código de recuperación" className="escriba-mono" autoFocus spellCheck={false} autoComplete="off"
          value={code} onValue={(value) => { setCode(value); setError('') }} placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" />
        <Field label="Contraseña nueva" type="password" aria-describedby={reqsId}
          value={pass} onValue={(value) => { setPass(value); setError('') }} autoComplete="new-password">
          <ul className="escriba-reqs" id={reqsId}>
            <li className={longEnough ? 'met' : ''}>Al menos 10 caracteres</li>
          </ul>
        </Field>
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
          onClick={() => switchTo('password')}
        >
          Volver
        </button>
      </form>
    )
    if (access === undefined) return <p className="escriba-muted" role="status">Comprobando el acceso…</p>
    if (access?.saved && access.available && mode === 'saved') {
      const openLabel = needsConsent ? 'Abrir y recordar en este equipo' : 'Desbloquear'
      return (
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
            {busy ? 'Verificando…' : openLabel}
          </button>
          {needsConsent && <button type="button" className="escriba-link" disabled={busy}
            onClick={() => useDevice(false)}>Abrir solo esta vez</button>}
          <button type="button" className="escriba-link" disabled={busy}
            onClick={() => switchTo('password')}>Usar contraseña de Escriba</button>
        </div>
      )
    }
    return (
      <form onSubmit={handleUnlock} className="escriba-stack">
        <h1>Desbloquear bóveda</h1>
        {access?.saved && !access.available &&
          <p className="escriba-muted">El equipo no pudo verificar tu identidad. Podés entrar con la contraseña de Escriba.</p>}
        {status.hasLegacy && (
          <div className="escriba-notice" role="status">
            Ingresá tu contraseña de Escriba para abrir tu bóveda anterior.
          </div>
        )}
        <Field label="Contraseña de Escriba" ref={passRef} type="password" autoFocus
          value={pass} onValue={(value) => { setPass(value); setError('') }}
          autoComplete="current-password" data-testid="escriba-unlock-pass" />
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
          onClick={() => switchTo('saved')}>Volver al acceso guardado</button>}
        <button
          type="button"
          className="escriba-link"
          disabled={busy}
          onClick={() => switchTo('recover')}
        >
          Usar el código de recuperación
        </button>
      </form>
    )
  }

  return (
    <div className="escriba-gate" data-testid="escriba-vault-gate">
      <div className="drag fixed inset-x-0 top-0 h-10" />
      <div className="escriba-gate-card">
        <div className="escriba-gate-brand">
          <span aria-hidden="true"><Logo size={28} /></span>
          <span>Escriba Medical</span>
        </div>

        {screen()}
      </div>
    </div>
  )
}
