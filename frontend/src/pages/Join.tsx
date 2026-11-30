import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Wordmark } from '../components/ui'
import { api, errMsg } from '../lib/api'

/** Code entry, designed for a phone held in one hand in a dark lecture hall. */
export default function Join() {
  const [params] = useSearchParams()
  const [code, setCode] = useState((params.get('code') ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
  const [err, setErr] = useState<string | null>(params.get('error'))
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const nav = useNavigate()
  useEffect(() => { input.current?.focus() }, [])

  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    if (code.length !== 6) { setErr('Room codes have 6 characters.'); return }
    setBusy(true)
    setErr(null)
    try {
      await api(`/join/${code}`)
      nav(`/j/${code}?via=code`)
    } catch (e) {
      setErr(errMsg(e))
      setBusy(false)
    }
  }

  return (
    <div className="join-page grain">
      <header className="wrap row between" style={{ height: 72 }}>
        <Wordmark />
        <Link className="btn btn-ghost btn-sm" to="/signup">Host a room</Link>
      </header>
      <main className="wrap join-main">
        <form onSubmit={submit} className="join-form">
          <p className="eyebrow">Join a room</p>
          <h1 className="display join-title">Got a<br /><span className="lime">code?</span></h1>
          <label htmlFor="code" className="sr-only">Six-character room code</label>
          <div className="code-boxes" onClick={() => input.current?.focus()}>
            {Array.from({ length: 6 }, (_, i) => (
              <span key={i} className={`code-box ${i === code.length ? 'cur' : ''} ${code[i] ? 'full' : ''}`} aria-hidden="true">
                {code[i] ?? ''}
              </span>
            ))}
            <input id="code" ref={input} className="code-input" value={code} inputMode="text" autoComplete="one-time-code"
              autoCapitalize="characters" spellCheck={false} maxLength={8}
              aria-invalid={!!err} aria-describedby={err ? 'code-err' : 'code-hint'}
              onChange={(e) => { setErr(null); setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)) }} />
          </div>
          {err ? <p id="code-err" className="error-text" role="alert">{err}</p>
            : <p id="code-hint" className="hint">It's on the host's screen — six letters and numbers, like 7KQ 4ZP.</p>}
          <button className="btn btn-lime btn-lg btn-block" disabled={code.length !== 6 || busy}>{busy ? 'Finding your room…' : 'Join room →'}</button>
          <p className="hint center">No account needed. You can stay anonymous.</p>
        </form>
      </main>
    </div>
  )
}
