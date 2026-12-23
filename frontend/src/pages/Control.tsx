import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { AppShell } from '../components/Shell'
import { AnimatedNumber, ResultsView } from '../components/Results'
import { Confirm, ConnBadge, Countdown, Empty, FloatLayer, PulseRibbon, QR, Spinner, StatusChip, useFloaters } from '../components/ui'
import { ShareModal } from './Studio'
import { api, errMsg } from '../lib/api'
import { useCountdown, useLiveRoom, type LiveEvent } from '../lib/live'
import { useToast } from '../lib/toast'
import type { Activity, HostRoom, PulseBucket, Question, Snapshot } from '../lib/types'
import { formatCode, joinUrl, KIND_LABEL, plural, presentUrl } from '../lib/format'
import { Leaderboard } from '../components/Leaderboard'

export default function Control() {
  const { id = '' } = useParams()
  const toast = useToast()
  const nav = useNavigate()
  const [room, setRoom] = useState<HostRoom | null>(null)
  const [acts, setActs] = useState<Activity[]>([])
  const [pulse, setPulse] = useState<PulseBucket[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<null | 'end' | 'close'>(null)
  const [share, setShare] = useState(false)
  const [qaTab, setQaTab] = useState<'open' | 'pending' | 'answered'>('open')
  const [err, setErr] = useState<string | null>(null)
  const floaters = useFloaters(30)

  const loadActs = useCallback(async () => {
    const a = await api<{ activities: Activity[] }>(`/rooms/${id}/activities`)
    setActs(a.activities)
  }, [id])
  useEffect(() => {
    Promise.all([api<{ room: HostRoom }>(`/rooms/${id}`), loadActs(), api<{ pulse: PulseBucket[] }>(`/rooms/${id}/pulse`)])
      .then(([r, , p]) => { setRoom(r.room); setPulse(p.pulse) })
      .catch((e) => setErr(errMsg(e)))
  }, [id, loadActs])

  const onEvent = (e: LiveEvent) => {
    if (e.t === 'activity') setActs((l) => l.map((a) => (a.id === e.d.id ? { ...a, ...e.d, settings: { ...e.d.settings, correct: a.settings.correct, explain: a.settings.explain } } : a)))
    if (e.t === 'activities.order') void loadActs()
    if (e.t === 'pulse') setPulse((p) => {
      const i = p.findIndex((x) => x.t === e.d.t)
      if (i < 0) return [...p, e.d]
      const n = [...p]; const b = n[i]
      n[i] = { ...b, votes: b.votes + e.d.votes, reactions: b.reactions + e.d.reactions, joins: b.joins + e.d.joins, questions: b.questions + e.d.questions }
      return n
    })
    if (e.t === 'reactions') for (const [em, n] of Object.entries(e.d.burst as Record<string, number>)) floaters.push(em, Math.min(3, n))
    if (e.t === 'qa.host' && e.d.status === 'pending') toast('New question waiting for approval.')
  }
  const live = useLiveRoom({
    code: room?.code ?? '', role: 'host', enabled: !!room, onEvent,
    fetchSnapshot: () => api<Snapshot>(`/rooms/${id}/state`),
  })
  const snap = live.snap
  const cur = snap?.activity ?? null
  const left = useCountdown(cur)
  const curIdx = cur ? acts.findIndex((a) => a.id === cur.id) : -1
  const next = acts.find((a, i) => i > curIdx && a.status === 'draft') ?? acts.find((_, i) => i > curIdx)

  const control = useCallback(async (aid: string, action: string, label?: string) => {
    setBusy(action + aid)
    try {
      const r = await api<{ activity: Activity }>(`/activities/${aid}/control`, { body: { action } })
      setActs((l) => l.map((a) => (a.id === aid ? r.activity : a)))
      if (label) toast(label, 'ok')
      if (action === 'launch') void loadActs() // previous one may have been auto-closed
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(null) }
  }, [toast, loadActs])

  const roomStatus = async (status: 'live' | 'ended') => {
    try {
      const r = await api<{ room: HostRoom }>(`/rooms/${id}/status`, { body: { status } })
      setRoom(r.room)
      if (status === 'ended') { toast('Session ended. Here’s how it went.', 'ok'); nav(`/app/rooms/${id}/recap`) }
    } catch (e) { toast(errMsg(e), 'error') }
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || e.metaKey || e.ctrlKey) return
      if (e.key === 'n' && next) void control(next.id, 'launch', 'Next one is live.')
      if (e.key === 'p' && cur) void control(cur.id, cur.status === 'paused' ? 'resume' : 'pause')
      if (e.key === 'c' && cur && (cur.status === 'live' || cur.status === 'paused')) setConfirm('close')
      if (e.key === 'h' && cur) void control(cur.id, cur.screenHidden ? 'show_results' : 'hide_results')
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [cur, next, control])

  if (err) return <AppShell><div className="wrap"><Empty title="Can't open the control center." body={err} action={<Link className="btn btn-lime" to="/app">Back to rooms</Link>} /></div></AppShell>
  if (!room || !snap) return <AppShell><div className="center-screen"><Spinner /></div></AppShell>

  const results = snap.results
  const participation = snap.online > 0 && results ? Math.min(100, Math.round((results.voters / Math.max(snap.online, results.voters)) * 100)) : 0
  // The live feed never carries the answer key; the host's own copy does.
  const key = acts.find((x) => x.id === cur?.id)?.settings
  const shown: Activity = cur && cur.kind === 'quiz' && key ? { ...cur, settings: { ...cur.settings, correct: key.correct } } : cur!
  const pending = snap.questions.filter((q) => q.status === 'pending')
  const qs = snap.questions.filter((q) => (qaTab === 'open' ? q.status === 'open' : qaTab === 'pending' ? q.status === 'pending' : q.status === 'answered'))
    .sort((a, b) => Number(b.spotlight) - Number(a.spotlight) || b.upvotes - a.upvotes)

  return (
    <AppShell wide actions={
      <div className="row gap-8">
        <ConnBadge conn={live.conn} degraded={snap.degraded} />
        <a className="btn btn-ghost btn-sm hide-sm" href={presentUrl(room.code, room.presenterKey)} target="_blank" rel="noreferrer">Present ↗</a>
        {room.status === 'ended'
          ? <button className="btn btn-lime btn-sm" onClick={() => roomStatus('live')}>Reopen room</button>
          : <button className="btn btn-danger btn-sm" onClick={() => setConfirm('end')}>End session</button>}
      </div>
    }>
      <div className="wrap-wide control">
        <div className="studio-head">
          <Link to={`/app/rooms/${id}`} className="faint back">← Edit room</Link>
          <div className="row gap-12 wrap-row">
            <h1 className="h3">{room.title}</h1>
            <StatusChip status={snap.room.status === 'ended' ? 'ended' : snap.room.status === 'live' ? 'live' : 'draft'} />
            <span className="faint hide-sm">Shortcuts: <span className="kbd">N</span> next · <span className="kbd">P</span> pause · <span className="kbd">C</span> close · <span className="kbd">H</span> hide on screen</span>
          </div>
        </div>

        <div className="control-grid">
          {/* run of show */}
          <aside className="runlist" aria-label="Run of show">
            <span className="eyebrow">Run of show</span>
            <div className="run-items">
              {acts.map((a, i) => (
                <div key={a.id} className={`run-item ${cur?.id === a.id ? 'on' : ''}`}>
                  <div className="run-btn">
                    <span className="run-n mono">{String(i + 1).padStart(2, '0')}</span>
                    <span className="grow run-text"><span className="run-kind">{KIND_LABEL[a.kind]}</span><span className="run-prompt">{a.prompt}</span></span>
                    {a.status !== 'draft' ? <StatusChip status={a.status} /> : null}
                  </div>
                  {cur?.id !== a.id && (
                    <div className="run-acts">
                      {!(a.kind === 'quiz' && a.status === 'closed') && <button className="btn btn-sm btn-lime" disabled={!!busy} onClick={() => control(a.id, 'launch', 'Live now.')}>{a.status === 'closed' ? 'Reopen' : 'Launch'}</button>}
                      {a.status === 'closed' && <button className="btn btn-sm btn-ghost" onClick={() => control(a.id, 'focus', 'Showing results on screens.')}>Show results</button>}
                    </div>
                  )}
                </div>
              ))}
              {!acts.length && <Empty title="No activities yet" body="Add some in the editor first." action={<Link className="btn btn-lime btn-sm" to={`/app/rooms/${id}`}>Open editor</Link>} />}
            </div>
          </aside>

          {/* stage */}
          <section className="stage card" aria-label="Current activity">
            {!cur ? (
              <div className="stage-empty">
                <h2 className="h1">{snap.online ? `${plural(snap.online, 'person', 'people')} waiting` : 'Nobody’s here yet'}</h2>
                <p className="muted">Launch the first activity and it appears on every phone and screen instantly.</p>
                {acts[0] && <button className="btn btn-lime btn-lg btn-wrap" onClick={() => control(acts[0].id, 'launch', 'You’re live.')}>Launch “{acts[0].prompt.slice(0, 40)}{acts[0].prompt.length > 40 ? '…' : ''}” →</button>}
              </div>
            ) : (
              <>
                <div className="row between gap-12 wrap-row">
                  <div className="row gap-8 wrap-row">
                    <StatusChip status={cur.status} />
                    <span className="chip">{KIND_LABEL[cur.kind]}</span>
                    <span className="mono faint">{snap.position}/{snap.total}</span>
                    {cur.screenHidden && <span className="chip chip-paused">Hidden on screen</span>}
                  </div>
                  <Countdown left={left} total={cur.settings.timerSec} />
                </div>
                <h2 className="stage-prompt">{cur.prompt}</h2>
                <div className="stage-btns">
                  {cur.status === 'live' && <button className="btn btn-ghost" disabled={!!busy} onClick={() => control(cur.id, 'pause')}>Pause</button>}
                  {cur.status === 'paused' && <button className="btn btn-lime" disabled={!!busy} onClick={() => control(cur.id, 'resume')}>Resume</button>}
                  {(cur.status === 'live' || cur.status === 'paused') && <button className="btn btn-ghost" disabled={!!busy} onClick={() => setConfirm('close')}>Close voting</button>}
                  {cur.status === 'closed' && !(cur.kind === 'quiz' && results?.voters) && <button className="btn btn-ghost" disabled={!!busy} onClick={() => control(cur.id, 'launch', 'Reopened.')}>Reopen voting</button>}
                  {cur.status === 'draft' && <button className="btn btn-lime" disabled={!!busy} onClick={() => control(cur.id, 'launch')}>Launch</button>}
                  <button className="btn btn-ghost" disabled={!!busy} onClick={() => control(cur.id, cur.screenHidden ? 'show_results' : 'hide_results')}>{cur.screenHidden ? 'Reveal on screen' : 'Hide on screen'}</button>
                  <div className="grow" />
                  {next && <button className="btn btn-lime" disabled={!!busy} onClick={() => control(next.id, 'launch', 'Next one is live.')}>Next: {next.prompt.slice(0, 26)}{next.prompt.length > 26 ? '…' : ''} →</button>}
                </div>
                <div className="stage-meter">
                  <div><span className="num stage-n"><AnimatedNumber value={results?.voters ?? 0} /></span><span className="faint"> answered</span></div>
                  <div className="meter" role="meter" aria-valuenow={participation} aria-valuemin={0} aria-valuemax={100} aria-label="Share of people here who answered">
                    <motion.span animate={{ width: `${participation}%` }} transition={{ type: 'spring', stiffness: 80, damping: 18 }} />
                  </div>
                  <span className="mono faint">{participation}% of {Math.max(snap.online, results?.voters ?? 0)} here</span>
                </div>
                {cur.kind === 'quiz' && cur.status !== 'closed' && <p className="hint">Only you can see the split and the right answer. Everyone else sees them when you close voting.</p>}
                <div className="stage-results">
                  <ResultsView activity={shown} results={results} onHideWord={cur.kind === 'words' ? (w) => api(`/activities/${cur.id}/words`, { body: { word: w, hide: true } }).then(() => toast(`“${w}” hidden.`, 'ok')).catch((e) => toast(errMsg(e), 'error')) : undefined} />
                  {cur.kind === 'words' && <p className="hint">Click a word to hide it everywhere.{(cur.hiddenWords?.length ?? 0) > 0 && <> Hidden: {cur.hiddenWords!.map((w) => <button key={w} className="chip" style={{ marginLeft: 6 }} onClick={() => api(`/activities/${cur.id}/words`, { body: { word: w, hide: false } }).catch(() => undefined)}>{w} ↺</button>)}</>}</p>}
                </div>
                {cur.kind === 'quiz' && snap.leaderboard && <Leaderboard lb={snap.leaderboard} />}
              </>
            )}
          </section>

          {/* side */}
          <aside className="ctl-side">
            <div className="card ctl-join">
              <QR text={`${joinUrl(room.code)}?via=qr`} size={132} />
              <div className="stack gap-4">
                <span className="eyebrow">Join code</span>
                <span className="num ctl-code">{formatCode(room.code)}</span>
                <button className="btn btn-ghost btn-sm" onClick={() => setShare(true)}>Share…</button>
              </div>
            </div>
            <div className="card ctl-people">
              <div className="row between"><span className="eyebrow">Room</span><span className="mono faint">peak {Math.max(room.stats.peakOnline, snap.online)}</span></div>
              <div className="row gap-24">
                <span><b className="num ctl-big"><AnimatedNumber value={snap.online} /></b><small className="faint"> here now</small></span>
                <span><b className="num ctl-big"><AnimatedNumber value={snap.room.joined} /></b><small className="faint"> joined</small></span>
              </div>
              <span className="eyebrow" style={{ marginTop: 8 }}>Live pulse</span>
              <PulseRibbon buckets={pulse} height={56} live span={36} />
              {Object.keys(snap.reactions).length > 0 && (
                <div className="react-totals">{Object.entries(snap.reactions).sort((a, b) => b[1] - a[1]).map(([e, n]) => <span key={e}>{e}<small className="mono">{n}</small></span>)}</div>
              )}
            </div>
            {snap.room.settings.questions && (
              <div className="card ctl-qa">
                <div className="row between"><span className="eyebrow">Q&A</span>
                  <div className="seg" role="tablist">
                    <button role="tab" aria-pressed={qaTab === 'open'} onClick={() => setQaTab('open')}>Open</button>
                    {snap.room.settings.moderateQuestions && <button role="tab" aria-pressed={qaTab === 'pending'} onClick={() => setQaTab('pending')}>Review{pending.length ? ` ${pending.length}` : ''}</button>}
                    <button role="tab" aria-pressed={qaTab === 'answered'} onClick={() => setQaTab('answered')}>Done</button>
                  </div>
                </div>
                <div className="stack gap-8 ctl-qa-list">
                  <AnimatePresence initial={false}>
                    {qs.map((q) => <QItem key={q.id} q={q} />)}
                  </AnimatePresence>
                  {!qs.length && <p className="faint center" style={{ fontSize: 14 }}>{qaTab === 'pending' ? 'Nothing waiting for review.' : qaTab === 'answered' ? 'No answered questions yet.' : 'No questions yet.'}</p>}
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
      <FloatLayer items={floaters.items} />
      <ShareModal open={share} onClose={() => setShare(false)} room={room} onRoom={setRoom} />
      <Confirm open={confirm === 'close'} title="Close voting?" confirm="Close & lock results" onClose={() => setConfirm(null)}
        onConfirm={() => { if (cur) void control(cur.id, 'close', 'Closed. Results are final.'); setConfirm(null) }}
        body="No more answers will be accepted. Final results are computed from the saved record and shown everywhere. You can reopen it later." />
      <Confirm open={confirm === 'end'} danger title="End this session?" confirm="End session" onClose={() => setConfirm(null)}
        onConfirm={() => { setConfirm(null); void roomStatus('ended') }}
        body="Anything still running is closed, the audience sees a thank-you screen, and new people can’t join. You can reopen the room later." />
    </AppShell>
  )
}

function QItem({ q }: { q: Question }) {
  const toast = useToast()
  const act = (action: string) => api(`/questions/${q.id}/moderate`, { body: { action } }).catch((e) => toast(errMsg(e), 'error'))
  return (
    <motion.div layout className={`qa-item ${q.spotlight ? 'spot' : ''}`} initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, height: 0 }}>
      <span className="qa-up static">▲<span className="mono">{q.upvotes}</span></span>
      <div className="grow">
        <p style={{ margin: 0 }}>{q.text}</p>
        <span className="hint">{q.name || 'Anonymous'}</span>
        <div className="row gap-4 wrap-row" style={{ marginTop: 6 }}>
          {q.status === 'pending' && <button className="btn btn-lime btn-sm" onClick={() => act('approve')}>Approve</button>}
          {q.status === 'open' && <button className="btn btn-ghost btn-sm" onClick={() => act(q.spotlight ? 'unspotlight' : 'spotlight')}>{q.spotlight ? 'Off screen' : 'Put on screen'}</button>}
          {q.status === 'open' && <button className="btn btn-ghost btn-sm" onClick={() => act('answer')}>Answered</button>}
          {q.status === 'answered' && <button className="btn btn-ghost btn-sm" onClick={() => act('reopen')}>Reopen</button>}
          <button className="btn btn-ghost btn-sm" onClick={() => act('hide')}>Hide</button>
        </div>
      </div>
    </motion.div>
  )
}
