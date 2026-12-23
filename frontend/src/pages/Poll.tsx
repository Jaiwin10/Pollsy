import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AppShell } from '../components/Shell'
import { Icon } from '../components/icons'
import { AnimatedNumber, ResultsView } from '../components/Results'
import { ConnBadge, Empty, QR, Spinner } from '../components/ui'
import { api, errMsg } from '../lib/api'
import { useAuth } from '../lib/auth'
import { formatCode, joinUrl, resultsUrl } from '../lib/format'
import { useLiveRoom } from '../lib/live'
import { useToast } from '../lib/toast'
import type { Activity, HostRoom, Snapshot } from '../lib/types'

/** The simple host view for an instant poll: share it, watch it, close it. */
export default function Poll() {
  const { id = '' } = useParams()
  const { user } = useAuth()
  const toast = useToast()
  const [room, setRoom] = useState<HostRoom | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { api<{ room: HostRoom }>(`/rooms/${id}`).then((r) => setRoom(r.room)).catch((e) => setErr(errMsg(e))) }, [id])
  const live = useLiveRoom({ code: room?.code ?? '', role: 'host', enabled: !!room, fetchSnapshot: () => api<Snapshot>(`/rooms/${id}/state`) })
  const { snap } = live
  if (err) return <AppShell><div className="wrap"><Empty title="Can't open this poll" body={err} action={<Link className="btn btn-ink" to="/app">Back to rooms</Link>} /></div></AppShell>
  if (!room || !snap) return <AppShell><div className="center-screen"><Spinner /></div></AppShell>
  const a = snap.activity
  if (!a) return <AppShell><div className="wrap"><Empty title="Nothing is running here" body="Open the editor to add a question and launch it." action={<Link className="btn btn-ink" to={`/app/rooms/${id}`}>Open the editor</Link>} /></div></AppShell>

  const url = joinUrl(room.code)
  const copy = (t: string, what: string) => { void navigator.clipboard?.writeText(t); toast(`${what} copied.`, 'ok') }
  const share = async () => { try { await navigator.share({ title: a.prompt, url }) } catch { /* closed the sheet */ } }
  const act = async (action: string) => {
    try { await api<{ activity: Activity }>(`/activities/${a.id}/control`, { body: { action } }) } catch (e) { toast(errMsg(e), 'error') }
  }
  const closed = a.status === 'closed'
  return (
    <AppShell actions={<ConnBadge conn={live.conn} degraded={snap.degraded} />}>
      <div className="wrap poll">
        <section className="poll-main">
          <h1 className="h2">{a.prompt}</h1>
          <p className="poll-count"><b className="num"><AnimatedNumber value={snap.results?.voters ?? 0} /></b> {(snap.results?.voters ?? 0) === 1 ? 'vote' : 'votes'}{closed ? ', final' : a.deadline ? `, closes ${new Date(a.deadline).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}</p>
          <ResultsView activity={a} results={snap.results} />
          <div className="row gap-8 wrap-row">
            {closed ? <button className="btn btn-ghost" onClick={() => act('launch')}>Reopen voting</button> : <button className="btn btn-ink" onClick={() => act('close')}>Close voting</button>}
            <button className="btn btn-ghost" onClick={() => copy(resultsUrl(room.code), 'Results link')}>Copy results link</button>
            <Link className="btn btn-ghost" to={`/app/rooms/${id}`}>Add more questions</Link>
          </div>
        </section>
        <aside className="poll-share card">
          <h2 className="h3">{(snap.results?.voters ?? 0) ? 'Keep sharing it' : 'It’s live. Share it.'}</h2>
          <QR text={`${url}?via=qr`} size={208} />
          <p className="poll-url"><span>{url.replace(/^https?:\/\//, '')}</span></p>
          <button className="btn btn-lime btn-block" onClick={() => copy(url, 'Poll link')}><Icon name="copy" /> Copy poll link</button>
          <div className="row gap-8">
            <a className="btn btn-ghost grow" target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(`${a.prompt} Vote here: ${url}`)}`}>Send on WhatsApp</a>
            {'share' in navigator && <button className="btn btn-ghost btn-icon" onClick={share} aria-label="Share another way"><Icon name="share" /></button>}
          </div>
          <p className="hint">Or give people the code <b>{formatCode(room.code)}</b>.</p>
        </aside>
        {user?.guest && (
          <aside className="poll-keep">
            <p><b>Want to keep this poll?</b> Guest polls are deleted after 30 days. An account is free, and everything you’ve made moves with you.</p>
            <Link className="btn btn-ink" to={`/signup?next=/app/rooms/${id}/poll`}>Create free account</Link>
          </aside>
        )}
      </div>
    </AppShell>
  )
}
