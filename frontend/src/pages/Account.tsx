import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AppShell } from '../components/Shell'
import { Modal } from '../components/ui'
import { api, errMsg } from '../lib/api'
import { useAuth } from '../lib/auth'
import { useToast } from '../lib/toast'
import type { User } from '../lib/types'

export default function Account() {
  const { user, setUser } = useAuth()
  const toast = useToast()
  const nav = useNavigate()
  const [name, setName] = useState(user?.name ?? '')
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [del, setDel] = useState(false)
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { document.title = 'Account · Pollsy'; return () => { document.title = 'Pollsy' } }, [])
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn() } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) } }
  const saveName = (e: FormEvent) => { e.preventDefault(); void run(async () => { const r = await api<{ user: User }>('/account', { method: 'PATCH', body: { name } }); setUser(r.user); toast('Name saved.', 'ok') }) }
  const savePw = (e: FormEvent) => { e.preventDefault(); void run(async () => { await api('/account/password', { body: { current: cur, next } }); setCur(''); setNext(''); toast('Password changed. Other devices were signed out.', 'ok') }) }
  const remove = (e: FormEvent) => { e.preventDefault(); void run(async () => { await api('/account/delete', { body: { password: pw } }); setUser(null); nav('/'); toast(user?.guest ? 'Guest data deleted.' : 'Account deleted.', 'ok') }) }
  return (
    <AppShell>
      <div className="wrap account">
        <h1 className="h1">Account</h1>
        {user?.guest ? (
          <section className="card acc-sec">
            <h2 className="h3">You’re using Pollsy as a guest</h2>
            <p className="muted">Your polls are kept for 30 days in this browser only. Create an account to keep them and open them anywhere.</p>
            <div className="row gap-8"><Link className="btn btn-lime" to="/signup">Create free account</Link><Link className="btn btn-ghost" to="/login">Sign in</Link></div>
          </section>
        ) : (
          <>
            <form className="card acc-sec" onSubmit={saveName}>
              <h2 className="h3">Profile</h2>
              <div className="field"><label htmlFor="acc-name">Name</label><input id="acc-name" className="input" value={name} maxLength={60} autoComplete="name" onChange={(e) => setName(e.target.value)} /></div>
              <p className="hint">Signed in as {user?.email}</p>
              <button className="btn btn-ink" disabled={busy || !name.trim() || name === user?.name}>Save name</button>
            </form>
            <form className="card acc-sec" onSubmit={savePw}>
              <h2 className="h3">Password</h2>
              <input type="email" autoComplete="username" value={user?.email ?? ''} readOnly hidden />
              <div className="field"><label htmlFor="acc-cur">Current password</label><input id="acc-cur" className="input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></div>
              <div className="field"><label htmlFor="acc-next">New password</label><input id="acc-next" className="input" type="password" autoComplete="new-password" minLength={8} maxLength={72} value={next} onChange={(e) => setNext(e.target.value)} aria-describedby="acc-hint" /></div>
              <p id="acc-hint" className="hint">At least 8 characters. Changing it signs you out everywhere else.</p>
              <button className="btn btn-ink" disabled={busy || !cur || next.length < 8}>Change password</button>
            </form>
          </>
        )}
        <section className="card acc-sec">
          <h2 className="h3">{user?.guest ? 'Delete guest data' : 'Delete account'}</h2>
          <p className="muted">Removes {user?.guest ? 'your polls' : 'your account, every room'} and all their answers straight away. There’s no undo, so export anything you need from the recap first.</p>
          <button className="btn btn-danger" onClick={() => { setPw(''); setDel(true) }}>{user?.guest ? 'Delete guest data' : 'Delete account'}</button>
        </section>
      </div>
      <Modal open={del} onClose={() => setDel(false)} title={user?.guest ? 'Delete all your polls?' : 'Delete your account?'}>
        <form className="stack gap-16" onSubmit={remove}>
          <p className="muted" style={{ margin: 0 }}>Every room, question and answer goes with it. This can’t be undone.</p>
          {!user?.guest && <div className="field"><label htmlFor="del-pw">Your password</label><input id="del-pw" className="input" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>}
          <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ghost" onClick={() => setDel(false)}>Cancel</button>
            <button className="btn btn-coral" disabled={busy || (!user?.guest && !pw)}>{user?.guest ? 'Delete my polls' : 'Delete my account'}</button>
          </div>
        </form>
      </Modal>
    </AppShell>
  )
}
