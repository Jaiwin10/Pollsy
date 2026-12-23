import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Wordmark } from '../components/ui'
import { api, errMsg } from '../lib/api'
import { useAuth } from '../lib/auth'
import type { Meta, User } from '../lib/types'

/** Ask for a reset link, or (with a token in the URL) choose the new password. */
export default function Reset() {
  const [token] = useState(() => location.hash.slice(1))
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [sent, setSent] = useState(false)
  const [mail, setMail] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { setUser } = useAuth()
  const nav = useNavigate()
  useEffect(() => {
    if (token) history.replaceState(null, '', '/reset')
    api<Meta>('/meta').then((m) => setMail(m.mail)).catch(() => undefined)
  }, [token])
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setErr(null)
    try {
      if (token) { const r = await api<{ user: User }>('/auth/reset', { body: { token, password } }); setUser(r.user); nav('/app', { replace: true }) }
      else { await api('/auth/forgot', { body: { email } }); setSent(true) }
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <div className="solo">
      <Wordmark />
      <form className="solo-form" onSubmit={submit}>
        {sent ? (
          <><h1 className="h2">Check your email</h1><p className="muted">If {email} has an account, a reset link is on its way. It works once, for 30 minutes.</p><Link className="btn btn-ghost" to="/login">Back to sign in</Link></>
        ) : token ? (
          <>
            <h1 className="h2">Choose a new password</h1>
            <div className="field"><label htmlFor="np">New password</label><input id="np" className="input" type="password" autoComplete="new-password" minLength={8} maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="np-h" /><span id="np-h" className="hint">At least 8 characters.</span></div>
            {err && <p className="error-text" role="alert">{err} <Link className="link" to="/reset" reloadDocument>Get a new link</Link></p>}
            <button className="btn btn-ink btn-block" disabled={busy || password.length < 8}>Save new password</button>
          </>
        ) : (
          <>
            <h1 className="h2">Forgot your password?</h1>
            {mail ? <p className="muted">Tell us your email and we’ll send a link to choose a new one.</p> : <p className="muted">Password reset by email isn’t set up on this site yet. Contact whoever runs it and they can help.</p>}
            {mail && <div className="field"><label htmlFor="em">Email</label><input id="em" className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>}
            {err && <p className="error-text" role="alert">{err}</p>}
            {mail && <button className="btn btn-ink btn-block" disabled={busy || !email.includes('@')}>Send reset link</button>}
            <Link className="link" to="/login">Back to sign in</Link>
          </>
        )}
      </form>
    </div>
  )
}
