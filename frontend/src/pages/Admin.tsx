import { useCallback, useEffect, useState } from 'react'
import { AppShell } from '../components/Shell'
import { Empty, Spinner } from '../components/ui'
import { api, errMsg } from '../lib/api'
import { fmtNum, formatCode, plural, timeAgo } from '../lib/format'
import { useToast } from '../lib/toast'
import { Link } from 'react-router-dom'

interface Overview {
  users: number; guests: number; rooms: number; participants: number; votes: number; rooms24h: number; votes24h: number
  reported: { roomId: string; title: string; code: string; blocked: boolean; joined: number; reasons: string[]; latest: string }[]
}

export default function Admin() {
  const [o, setO] = useState<Overview | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const toast = useToast()
  const load = useCallback(() => api<Overview>('/admin').then(setO).catch((e) => setErr(errMsg(e))), [])
  useEffect(() => { void load() }, [load])
  const decide = async (id: string, blocked: boolean) => {
    try { await api(`/admin/rooms/${id}`, { body: { blocked } }); toast(blocked ? 'Room taken down.' : 'Reports dismissed.', 'ok'); void load() } catch (e) { toast(errMsg(e), 'error') }
  }
  if (err) return <AppShell><div className="wrap"><Empty title="Nothing here" body={err} action={<Link className="btn btn-ink" to="/app">Back to rooms</Link>} /></div></AppShell>
  if (!o) return <AppShell><div className="center-screen"><Spinner /></div></AppShell>
  const rows: [string, number][] = [['Accounts', o.users], ['Guests, last 30 days', o.guests], ['Rooms', o.rooms], ['People who joined', o.participants], ['Answers', o.votes], ['Rooms made in 24 hours', o.rooms24h], ['Answers in 24 hours', o.votes24h]]
  return (
    <AppShell>
      <div className="wrap admin">
        <h1 className="h1">Site admin</h1>
        <table className="table"><tbody>{rows.map(([l, n]) => <tr key={l}><th scope="row">{l}</th><td>{fmtNum(n)}</td></tr>)}</tbody></table>
        <h2 className="h2">Reported rooms</h2>
        {!o.reported.length && <Empty title="No open reports" body="When someone reports a room, it shows up here for you to check." art="room" action={<button className="btn btn-ink" onClick={() => void load()}>Check again</button>} />}
        {o.reported.map((r) => (
          <article key={r.roomId} className="card adm-row">
            <div className="grow"><h3 className="h3">{r.title}</h3><p className="faint">{formatCode(r.code)}, {plural(r.joined, 'person', 'people')} joined, reported {timeAgo(r.latest)}{r.blocked && ', already taken down'}</p>
              <ul>{r.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
            <div className="row gap-24"><button className="btn btn-ghost" onClick={() => decide(r.roomId, false)}>{r.blocked ? 'Restore room' : 'Dismiss reports'}</button><button className="btn btn-danger" onClick={() => decide(r.roomId, true)}>Take room down</button></div>
          </article>
        ))}
      </div>
    </AppShell>
  )
}
