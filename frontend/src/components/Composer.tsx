import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, errMsg } from '../lib/api'
import { useAuth } from '../lib/auth'
import type { HostRoom, User } from '../lib/types'
import { Icon } from './icons'

export interface Draft { prompt: string; options: string[] }

/** Type a question, get a live poll. No account needed. */
export default function Composer({ onChange, example }: { onChange: (d: Draft) => void; example: Draft }) {
  const [prompt, setPrompt] = useState('')
  const [options, setOptions] = useState(['', '', ''])
  const [multi, setMulti] = useState(false)
  const [close, setClose] = useState(0)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const q = useRef<HTMLInputElement>(null)
  const opts = useRef<(HTMLInputElement | null)[]>([])
  const { setUser } = useAuth()
  const nav = useNavigate()
  const id = useId()
  useEffect(() => { onChange({ prompt, options }) }, [prompt, options, onChange])

  const filled = options.filter((o) => o.trim())
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (prompt.trim().length < 3) { setErr('Type your question first.'); q.current?.focus(); return }
    if (filled.length < 2) { setErr('Add at least two answers.'); opts.current[options.findIndex((o) => !o.trim())]?.focus(); return }
    setBusy(true); setErr(null)
    try {
      const r = await api<{ user: User; room: HostRoom }>('/quick', { body: { prompt, options: filled, multi, closeInMin: close } })
      setUser(r.user)
      nav(`/app/rooms/${r.room.id}/poll`)
    } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }
  return (
    <form className="composer" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor={`${id}-q`}>Your question</label>
        <input id={`${id}-q`} ref={q} className="input composer-q" value={prompt} maxLength={200} placeholder={example.prompt} autoComplete="off"
          onChange={(e) => { setPrompt(e.target.value); setErr(null) }} />
      </div>
      <fieldset className="field">
        <legend className="label">Answers</legend>
        <div className="composer-opts">
          {options.map((o, i) => (
            <div key={i} className="composer-opt" style={{ ['--c' as any]: `var(--o${i})` }}>
              <span className="composer-dot" aria-hidden="true" />
              <input ref={(el) => { opts.current[i] = el }} className="input" value={o} maxLength={80} aria-label={`Answer ${i + 1}`} autoComplete="off"
                placeholder={example.options[i] ?? 'Another answer'}
                onChange={(e) => { setOptions((l) => l.map((x, j) => (j === i ? e.target.value : x))); setErr(null) }} />
            </div>
          ))}
          {options.length < 6 && (
            <button type="button" className="composer-add" onClick={() => { setOptions((l) => [...l, '']); window.setTimeout(() => opts.current[options.length]?.focus(), 30) }}>
              <Icon name="plus" size={15} /> Add answer
            </button>
          )}
        </div>
      </fieldset>
      <div className="composer-more">
        <label className="composer-check"><input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} /> Allow several answers</label>
        <label className="composer-check">Close voting <select value={close} onChange={(e) => setClose(+e.target.value)}><option value={0}>when I say</option><option value={60}>in an hour</option><option value={1440}>tomorrow</option><option value={10080}>in a week</option></select></label>
      </div>
      {err && <p className="error-text" role="alert">{err}</p>}
      <div className="composer-go">
        <button className="btn btn-lime btn-hero" disabled={busy}>{busy ? 'Opening your room…' : 'Start this poll'}</button>
        <p className="hint">Free. No sign-up, no app.</p>
      </div>
    </form>
  )
}
