import { useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import Crowd from '../components/Crowd'
import { columns } from '../lib/crowd'
import { Wordmark } from '../components/ui'
import { useAuth } from '../lib/auth'
import { errMsg } from '../lib/api'

const crowd = columns([62, 38, 84, 50], (w, h) => ({ x: w * 0.08, y: h * 0.42, w: w * 0.84, h: h * 0.54 }))

export default function Auth({ mode }: { mode: 'login' | 'signup' }) {
  const { user, login, register } = useAuth()
  const [params] = useSearchParams()
  const next = /^\/(?![/\\])/.test(params.get('next') ?? '') ? params.get('next')! : '/app'
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const nav = useNavigate()
  if (user && !user.guest) return <Navigate to={next} replace />

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setErr(null)
    if (mode === 'signup' && password.length < 8) { setErr('Use at least 8 characters for your password.'); return }
    setBusy(true)
    try {
      if (mode === 'signup') await register(name, email, password)
      else await login(email, password)
      nav(next, { replace: true })
    } catch (e) {
      setErr(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  const signup = mode === 'signup'
  return (
    <div className="auth">
      <aside className="auth-art" aria-hidden="true">
        <Wordmark />
        <p className="auth-big">{signup ? 'Host the room.' : 'Back in the room.'}</p>
        <Crowd className="auth-crowd" former={crowd} count={420} interactive outline />
      </aside>
      <main className="auth-main" id="main">
        <form className="auth-form stack gap-16" onSubmit={submit} noValidate>
          <div className="show-sm"><Wordmark /></div>
          <h1 className="h2">{signup ? 'Create your account' : 'Sign in'}</h1>
          {user?.guest && <p className="auth-guest">The polls you made as a guest will move into {signup ? 'your new' : 'this'} account.</p>}
          {signup && (
            <div className="field">
              <label htmlFor="name">Your name</label>
              <input id="name" className="input" autoComplete="name" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
          )}
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <div className="pw">
              <input id="password" className="input" type={show ? 'text' : 'password'} autoComplete={signup ? 'new-password' : 'current-password'}
                required minLength={signup ? 8 : undefined} maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)}
                aria-describedby={signup ? 'pw-hint' : undefined} />
              <button type="button" className="pw-toggle" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? 'Hide' : 'Show'}</button>
            </div>
            {signup && <span id="pw-hint" className="hint">At least 8 characters.</span>}
          </div>
          {!signup && <Link className="link auth-forgot" to="/reset">Forgot your password?</Link>}
          {err && <p className="error-text" role="alert">{err}</p>}
          <button className="btn btn-ink btn-lg btn-block" disabled={busy || !email || !password || (signup && !name)}>
            {busy ? 'One moment…' : signup ? 'Create account' : 'Sign in'}
          </button>
          <p className="muted center">
            {signup ? <>Already hosting? <Link className="link" to={`/login${params.toString() ? `?${params}` : ''}`}>Sign in</Link></>
              : <>New here? <Link className="link" to={`/signup${params.toString() ? `?${params}` : ''}`}>Create an account</Link></>}
          </p>
          <p className="hint center">Joining someone's room? You don’t need an account. <Link className="link" to="/join">Enter the code</Link>.</p>
        </form>
      </main>
    </div>
  )
}
