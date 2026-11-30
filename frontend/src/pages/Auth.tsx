import { useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { Wordmark } from '../components/ui'
import { useAuth } from '../lib/auth'
import { errMsg } from '../lib/api'

export default function Auth({ mode }: { mode: 'login' | 'signup' }) {
  const { user, login, register } = useAuth()
  const [params] = useSearchParams()
  const next = params.get('next')?.startsWith('/') ? params.get('next')! : '/app'
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const nav = useNavigate()
  if (user) return <Navigate to={next} replace />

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
      <aside className="auth-art paper" aria-hidden="true">
        <Wordmark />
        <h1 className="display auth-big">{signup ? <>Host the<br /><span className="coral">room.</span></> : <>Back in<br /><span className="coral">the room.</span></>}</h1>
        <div className="auth-drops">
          {['var(--lime)', 'var(--coral)', 'var(--lavender)', 'var(--sky)'].map((c, i) => <span key={i} style={{ background: c, height: `${[62, 38, 84, 50][i]}%` }} />)}
        </div>
      </aside>
      <main className="auth-main" id="main">
        <form className="auth-form stack gap-16" onSubmit={submit} noValidate>
          <div className="show-sm"><Wordmark /></div>
          <p className="eyebrow">{signup ? 'Create your host account' : 'Sign in'}</p>
          <h2 className="h2">{signup ? 'Start your first room in a minute.' : 'Good to see you.'}</h2>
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
            {signup && <span id="pw-hint" className="hint">8+ characters. Stored only as a bcrypt hash.</span>}
          </div>
          {err && <p className="error-text" role="alert">{err}</p>}
          <button className="btn btn-lime btn-lg btn-block" disabled={busy || !email || !password || (signup && !name)}>
            {busy ? 'One sec…' : signup ? 'Create account →' : 'Sign in →'}
          </button>
          <p className="muted center">
            {signup ? <>Already hosting? <Link className="link" to={`/login${params.toString() ? `?${params}` : ''}`}>Sign in</Link></>
              : <>New here? <Link className="link" to={`/signup${params.toString() ? `?${params}` : ''}`}>Create an account</Link></>}
          </p>
          <p className="hint center">Joining someone's room? You don't need an account — <Link className="link" to="/join">enter the code</Link>.</p>
        </form>
      </main>
    </div>
  )
}
