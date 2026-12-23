import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { motion } from 'framer-motion'
import { AppShell } from '../components/Shell'
import { ResultsView } from '../components/Results'
import { Empty, PulseRibbon, Spinner, StatusChip } from '../components/ui'
import { Leaderboard } from '../components/Leaderboard'
import { ShareModal } from './Studio'
import { ThinkingOrb } from 'thinking-orbs'
import { api, errMsg } from '../lib/api'
import { useToast } from '../lib/toast'
import type { Meta, RoomReport } from '../lib/types'
import { duration, fmtNum, formatCode, KIND_LABEL } from '../lib/format'

interface Insights { headline: string; highlights: string[]; patterns: string[]; nextTime: string[]; generatedAt: string }

export default function Recap() {
  const { id = '' } = useParams()
  const toast = useToast()
  const [rep, setRep] = useState<RoomReport | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [ins, setIns] = useState<Insights | null>(null)
  const [busy, setBusy] = useState(false)
  const [share, setShare] = useState(false)

  useEffect(() => {
    api<RoomReport>(`/rooms/${id}/report`).then(setRep).catch((e) => setErr(errMsg(e)))
    api<Meta>('/meta').then(setMeta).catch(() => undefined)
  }, [id])

  const insights = async () => {
    setBusy(true)
    try { setIns(await api<Insights>(`/rooms/${id}/insights`, { body: {} })) } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }

  if (err) return <AppShell><div className="wrap"><Empty title="Can't load this recap." body={err} action={<Link className="btn btn-lime" to="/app">Back to rooms</Link>} /></div></AppShell>
  if (!rep) return <AppShell><div className="center-screen"><Spinner /></div></AppShell>

  const { room, totals } = rep
  const ran = rep.activities.filter((a) => a.activity.status !== 'draft')
  const best = [...ran].sort((a, b) => b.participation - a.participation)[0]
  const date = room.startedAt ? new Date(room.startedAt) : new Date(room.createdAt)

  return (
    <AppShell actions={
      <div className="row gap-8">
        <a className="btn btn-ghost btn-sm" href={`/api/rooms/${id}/export/results.csv`} download>Results CSV</a>
        <a className="btn btn-ghost btn-sm hide-sm" href={`/api/rooms/${id}/export/answers.csv`} download>All answers CSV</a>
        <button className="btn btn-ink btn-sm" onClick={() => setShare(true)}>Share</button>
      </div>
    }>
      <div className="wrap recap">
        <Link to="/app" className="faint back">← Rooms</Link>
        <header className="recap-head">
          <p className="muted">{date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · {formatCode(room.code)}</p>
          <h1 className="h1">{room.title}</h1>
          <div className="row gap-8"><StatusChip status={room.status === 'ended' ? 'ended' : room.status === 'live' ? 'live' : 'draft'} />{totals.durationS > 0 && <span className="chip">{duration(totals.durationS)}</span>}</div>
        </header>

        <section className="recap-totals">
          {[
            [fmtNum(totals.joined), 'people joined', 'var(--lime)'],
            [`${totals.engagementRate}%`, 'answered at least once', 'var(--coral)'],
            [fmtNum(totals.answers), 'answers in total', 'var(--lavender)'],
            [`${totals.avgParticipation}%`, 'avg. participation per question', 'var(--sky)'],
          ].map(([n, l, c], i) => (
            <motion.div key={l} className="recap-stat" style={{ ['--c' as any]: c }} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.08 }}>
              <span className="num">{n}</span><span className="muted">{l}</span>
            </motion.div>
          ))}
        </section>

        {rep.leaderboard && <section className="card"><Leaderboard lb={rep.leaderboard} title="Final standings" /></section>}

        <section className="card recap-pulse">
          <div className="row between wrap-row gap-8"><h2 className="h3">Live pulse</h2><span className="faint">answers, questions and joins in 10-second beats</span></div>
          <PulseRibbon buckets={rep.pulse} height={120} span={2000} />
          {best && <p className="muted" style={{ margin: 0 }}>Most engaging moment: <b>“{best.activity.prompt}”</b> — {best.participation}% of the room answered{best.medianResponseS ? `, half of them within ${duration(Math.round(best.medianResponseS))}` : ''}.</p>}
        </section>

        {meta?.ai && (
          <section className="card insights">
            <div className="row between wrap-row gap-12">
              <div><h2 className="h3">What the room said</h2><p className="faint" style={{ margin: '4px 0 0' }}>An AI summary written only from this room’s real results.</p></div>
              <button className="btn btn-lime btn-sm" onClick={insights} disabled={busy || !ran.length}>{busy ? <><ThinkingOrb state="working" size={20} theme="light" /> Reading the room…</> : ins ? 'Regenerate' : 'Summarise'}</button>
            </div>
            {ins && (
              <motion.div className="insights-body" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                <p className="h3 insights-headline">{ins.headline}</p>
                <div className="insights-cols">
                  {[['Highlights', ins.highlights], ['Patterns', ins.patterns], ['Next time', ins.nextTime]].map(([t, l]) => (
                    <div key={t as string}><span className="eyebrow">{t as string}</span><ul>{(l as string[]).map((x, i) => <li key={i}>{x}</li>)}</ul></div>
                  ))}
                </div>
              </motion.div>
            )}
          </section>
        )}

        <section className="recap-acts">
          <h2 className="h2">Activity by activity</h2>
          {!rep.activities.length && <Empty title="Nothing ran yet." body="Launch an activity from the control center and its results land here." />}
          {rep.activities.map((ar, i) => (
            <article key={ar.activity.id} className="card recap-act">
              <div className="row between wrap-row gap-12">
                <div className="row gap-8 wrap-row"><span className="mono faint">{String(i + 1).padStart(2, '0')}</span><span className="chip">{KIND_LABEL[ar.activity.kind]}</span><StatusChip status={ar.activity.status} /></div>
                <div className="row gap-16 mono faint recap-act-stats">
                  <span>{ar.results.voters} answers</span><span>{ar.participation}% participation</span>
                  {ar.medianResponseS > 0 && <span>median {duration(Math.round(ar.medianResponseS))}</span>}
                  {ar.changed > 0 && <span>{ar.changed} changed their mind</span>}
                </div>
              </div>
              <h3 className="h3">{ar.activity.prompt}</h3>
              {ar.activity.status === 'draft' ? <p className="faint">Never launched.</p> : ar.results.voters === 0 ? <p className="faint">No answers.</p>
                : <ResultsView activity={{ ...ar.activity, status: 'closed' }} results={ar.results} orientation="horizontal" />}
            </article>
          ))}
        </section>

        {rep.questions.length > 0 && (
          <section className="card">
            <h2 className="h3" style={{ marginBottom: 12 }}>Questions from the room</h2>
            <div className="stack gap-8">
              {rep.questions.filter((q) => q.status !== 'hidden').map((q) => (
                <div key={q.id} className="qa-item"><span className="qa-up static">▲<span className="mono">{q.upvotes}</span></span>
                  <div className="grow"><p style={{ margin: 0 }}>{q.text}</p><span className="hint">{q.name || 'Anonymous'} · {q.status}</span></div></div>
              ))}
            </div>
          </section>
        )}
        {Object.keys(rep.reactions).length > 0 && (
          <section className="card">
            <h2 className="h3" style={{ marginBottom: 12 }}>How it felt</h2>
            <div className="react-totals big">{Object.entries(rep.reactions).sort((a, b) => b[1] - a[1]).map(([e, n]) => <span key={e}>{e}<small className="mono">{fmtNum(n)}</small></span>)}</div>
          </section>
        )}
      </div>
      <ShareModal open={share} onClose={() => setShare(false)} room={room} onRoom={(r) => setRep((x) => (x ? { ...x, room: r } : x))} />
    </AppShell>
  )
}
