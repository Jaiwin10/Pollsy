import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import { AppShell } from '../components/Shell'
import { Confirm, Empty, StatusChip } from '../components/ui'
import { api, errMsg } from '../lib/api'
import { useAuth } from '../lib/auth'
import { useToast } from '../lib/toast'
import type { HostRoom, Overview } from '../lib/types'
import { fmtNum, formatCode, timeAgo } from '../lib/format'
import { createFromTemplate, TEMPLATES, type Template } from '../lib/templates'
import { GuestNote } from './Studio'

export default function Dashboard() {
  const { user } = useAuth()
  const toast = useToast()
  const nav = useNavigate()
  const [ov, setOv] = useState<Overview | null>(null)
  const [rooms, setRooms] = useState<HostRoom[] | null>(null)
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [creating, setCreating] = useState<string | null>(null)
  const [del, setDel] = useState<HostRoom | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (status) qs.set('status', status)
      const r = await api<{ rooms: HostRoom[] }>(`/rooms?${qs}`)
      setRooms(r.rooms)
    } catch (e) { toast(errMsg(e), 'error') }
  }, [q, status, toast])

  useEffect(() => { api<Overview>(`/overview?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC')}`).then(setOv).catch((e) => toast(errMsg(e), 'error')) }, [toast])
  useEffect(() => { const t = window.setTimeout(load, q ? 250 : 0); return () => window.clearTimeout(t) }, [load, q])

  const create = async (tpl?: Template) => {
    setCreating(tpl?.id ?? 'blank')
    try {
      const room = tpl ? await createFromTemplate(tpl) : (await api<{ room: HostRoom }>('/rooms', { body: { title: 'Untitled room' } })).room
      nav(`/app/rooms/${room.id}`)
    } catch (e) {
      toast(errMsg(e), 'error')
      setCreating(null)
    }
  }

  const duplicate = async (r: HostRoom) => {
    try { const d = await api<{ room: HostRoom }>(`/rooms/${r.id}/duplicate`, { body: {} }); toast('Copied without the answers. Ready to run again.', 'ok'); nav(`/app/rooms/${d.room.id}`) }
    catch (e) { toast(errMsg(e), 'error') }
  }

  const remove = async () => {
    if (!del) return
    setBusy(true)
    try {
      await api(`/rooms/${del.id}`, { method: 'DELETE' })
      setRooms((r) => r?.filter((x) => x.id !== del.id) ?? null)
      toast('Room deleted.', 'ok')
      setDel(null)
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }

  const hour = new Date().getHours()
  const greet = hour < 5 ? 'Up late' : hour < 12 ? 'Morning' : hour < 18 ? 'Afternoon' : 'Evening'
  const live = rooms?.filter((r) => r.status === 'live') ?? []
  const firstRun = ov && ov.rooms === 0

  return (
    <AppShell actions={<button className="btn btn-lime btn-sm" onClick={() => create()} disabled={!!creating}>{creating === 'blank' ? 'Creating…' : '+ New room'}</button>}>
      <div className="wrap dash">
        <section className="dash-hero">
          <p className="dash-greet">{greet}{user?.guest ? '' : `, ${user?.name.split(' ')[0]}`}</p>
          {ov && ov.participants > 0 ? (
            <h1 className="dash-sentence">
              Across <b className="hl">{fmtNum(ov.rooms)}</b> {ov.rooms === 1 ? 'room' : 'rooms'}, <b className="hl" style={{ ['--hl' as any]: 'var(--coral)' }}>{fmtNum(ov.participants)}</b> {ov.participants === 1 ? 'person' : 'people'}{' '}
              joined and answered <b className="hl" style={{ ['--hl' as any]: 'var(--lavender)' }}>{fmtNum(ov.answers)}</b> {ov.answers === 1 ? 'time' : 'times'}
              {ov.questions ? <>, asked <b className="hl" style={{ ['--hl' as any]: 'var(--sky)' }}>{fmtNum(ov.questions)}</b> questions</> : null}
              {ov.reactions ? <> and reacted <b className="hl" style={{ ['--hl' as any]: 'var(--butter)' }}>{fmtNum(ov.reactions)}</b> {ov.reactions === 1 ? 'time' : 'times'}</> : null}.
            </h1>
          ) : (
            <h1 className="dash-sentence">Your rooms live here. <span className="faint">Start one from a template or from scratch.</span></h1>
          )}
        </section>

        <GuestNote />
        {live.length > 0 && (
          <section className="live-strip" aria-label="Live now">
            {live.map((r) => (
              <Link key={r.id} to={`/app/rooms/${r.id}/${r.quick && r.activityCount === 1 ? 'poll' : 'live'}`} className="live-card">
                <span className="chip chip-live"><span className="dot dot-live" />Live now</span>
                <strong>{r.title}</strong>
                <span className="mono">{formatCode(r.code)}</span>
                <span className="live-go">{r.quick && r.activityCount === 1 ? 'Open poll' : 'Open control center'}</span>
              </Link>
            ))}
          </section>
        )}

        {(firstRun || (rooms && rooms.length < 3)) && (
          <section className="templates" aria-label="Templates">
            <div className="row between"><h2 className="h3">Start from a template</h2><Link className="btn btn-ghost btn-sm" to="/templates">See all templates</Link></div>
            <div className="tpl-grid">
              {['class', 'trivia', 'retro', 'talk'].map((x) => TEMPLATES.find((t) => t.id === x)!).map((t) => (
                <button key={t.id} className="tpl" style={{ ['--c' as any]: t.color }} onClick={() => create(t)} disabled={!!creating}>
                  <strong className="h3">{t.title}</strong>
                  <span className="muted">{t.blurb}</span>
                  <span className="tpl-go">{creating === t.id ? 'Setting up…' : 'Use template'}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {ov && !firstRun && <Calendar data={ov.calendar} />}

        <section className="rooms" aria-labelledby="rooms-h">
          <div className="rooms-bar">
            <h2 id="rooms-h" className="h2">Rooms</h2>
            <div className="row gap-12 wrap-row">
              <input className="input search" type="search" placeholder="Search by name or code" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search rooms" />
              <div className="seg" role="group" aria-label="Filter by status">
                {[['', 'All'], ['live', 'Live'], ['draft', 'Draft'], ['ended', 'Ended']].map(([v, l]) => (
                  <button key={v} aria-pressed={status === v} onClick={() => setStatus(v)}>{l}</button>
                ))}
              </div>
            </div>
          </div>
          {!rooms ? (
            <div className="stack gap-8">{[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 88 }} />)}</div>
          ) : rooms.length === 0 ? (
            q || status ? <Empty title={q ? `No rooms match “${q}”` : `No ${status} rooms`} body="Search looks at room names and codes." art="room" action={<button className="btn btn-ink" onClick={() => { setQ(''); setStatus('') }}>Clear filters</button>} />
              : <Empty title="No rooms yet" body="A room holds a whole session: questions, word clouds, rankings, Q&A. Make one and it’ll show up here." art="drop"
                action={<button className="btn btn-lime" onClick={() => create()}>Create your first room</button>} />
          ) : (
            <ul className="room-list">
              {rooms.map((r, i) => (
                <motion.li key={r.id} className="room-row" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 10) * 0.03 }}>
                  <Link to={r.status !== 'live' ? `/app/rooms/${r.id}` : r.quick && r.activityCount === 1 ? `/app/rooms/${r.id}/poll` : `/app/rooms/${r.id}/live`} className="room-main">
                    <span className="room-title">{r.title}</span>
                    <span className="row gap-8 wrap-row faint room-sub">
                      <StatusChip status={r.status === 'ended' ? 'ended' : r.status === 'live' ? 'live' : 'draft'} />
                      <span className="mono">{formatCode(r.code)}</span>
                      <span>· {r.activityCount} {r.activityCount === 1 ? 'activity' : 'activities'}</span>
                      <span>· updated {timeAgo(r.updatedAt)}</span>
                    </span>
                  </Link>
                  <div className="room-nums hide-sm">
                    <span><b className="num">{fmtNum(r.stats.participants)}</b><small>joined</small></span>
                    <span><b className="num">{fmtNum(r.stats.votes)}</b><small>answers</small></span>
                  </div>
                  <div className="row gap-8 room-actions">
                    <Link className="btn btn-ghost btn-sm" to={`/app/rooms/${r.id}`}>Edit</Link>
                    {r.status !== 'draft' && <Link className="btn btn-ghost btn-sm hide-sm" to={`/app/rooms/${r.id}/recap`}>Recap</Link>}
                    <button className="btn btn-ghost btn-sm hide-sm" onClick={() => void duplicate(r)}>Duplicate</button>
                    <button className="btn btn-quiet btn-sm room-del" aria-label={`Delete ${r.title}`} onClick={() => setDel(r)}>Delete</button>
                  </div>
                </motion.li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <Confirm open={!!del} title={`Delete “${del?.title}”?`} danger busy={busy} confirm="Delete room" onClose={() => setDel(null)} onConfirm={remove}
        body={<>This permanently removes the room, its activities, every answer and question. Export a CSV from the recap first if you need the data.</>} />
    </AppShell>
  )
}

/** Engagement calendar: answers per day over the last 18 weeks. */
function Calendar({ data }: { data: Record<string, number> }) {
  const { weeks, max, total } = useMemo(() => {
    const today = new Date()
    const start = new Date(today)
    start.setDate(start.getDate() - 7 * 17 - start.getDay())
    const weeks: { d: string; n: number; future: boolean }[][] = []
    let max = 0, total = 0
    for (let w = 0; w < 18; w++) {
      const col = []
      for (let i = 0; i < 7; i++) {
        const day = new Date(start)
        day.setDate(start.getDate() + w * 7 + i)
        const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
        const n = data[key] ?? 0
        max = Math.max(max, n)
        total += n
        col.push({ d: key, n, future: day > today })
      }
      weeks.push(col)
    }
    return { weeks, max, total }
  }, [data])
  return (
    <section className="cal card" aria-label="Engagement calendar">
      <div className="row between wrap-row gap-12">
        <div><h2 className="h3">Engagement calendar</h2><p className="faint" style={{ margin: '4px 0 0' }}>{fmtNum(total)} answers in the last 18 weeks</p></div>
        <div className="row gap-4 faint cal-legend" aria-hidden="true">less {[0, 0.25, 0.5, 0.75, 1].map((v) => <i key={v} style={{ opacity: v ? 0.25 + v * 0.75 : 1, background: v ? 'var(--cal)' : 'var(--ink-3)' }} />)} more</div>
      </div>
      <div className="cal-grid">
        {weeks.map((col, i) => (
          <div key={i} className="cal-col">
            {col.map((c) => (
              <i key={c.d} title={`${c.d}: ${c.n} answers`} className={c.future ? 'future' : ''}
                style={c.n ? { background: 'var(--cal)', opacity: 0.25 + (c.n / Math.max(1, max)) * 0.75 } : undefined} />
            ))}
          </div>
        ))}
      </div>
    </section>
  )
}
