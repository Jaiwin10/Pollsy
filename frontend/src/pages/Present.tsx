import { useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { api } from '../lib/api'
import { useCountdown, useLiveRoom, type LiveEvent } from '../lib/live'
import type { Activity, PulseBucket, Snapshot } from '../lib/types'
import { colorFor, formatCode, KIND_LABEL, plural } from '../lib/format'
import { RoomCrowd } from '../components/Crowd'
import { Leaderboard } from '../components/Leaderboard'
import { AnimatedNumber, ResultsView } from '../components/Results'
import { ConnBadge, Countdown, FloatLayer, Mark, PulseRibbon, QR, useFloaters } from '../components/ui'

export default function Present() {
  const { code: raw = '' } = useParams()
  const code = raw.toUpperCase()
  const [params] = useSearchParams()
  const key = params.get('k') ?? undefined
  const floaters = useFloaters(60)
  const [pulse, setPulse] = useState<PulseBucket[]>([])
  const [burst, setBurst] = useState(0)
  const [showQR, setShowQR] = useState(true)
  const [idle, setIdle] = useState(false)

  const onEvent = (e: LiveEvent) => {
    if (e.t === 'reactions') for (const [emoji, n] of Object.entries(e.d.burst as Record<string, number>)) floaters.push(emoji, n)
    if (e.t === 'pulse') setPulse((p) => mergePulse(p, e.d as PulseBucket))
    if (e.t === 'activity.closed') setBurst((b) => b + 1)
  }
  const live = useLiveRoom({
    code, role: 'presenter', presenterKey: key, onEvent,
    fetchSnapshot: () => api<Snapshot>(`/live/${code}/state?${key ? `k=${encodeURIComponent(key)}` : 'role=presenter'}`),
  })
  const { snap } = live
  const left = useCountdown(snap?.activity)

  useEffect(() => {
    let t = 0
    const wake = () => { setIdle(false); window.clearTimeout(t); t = window.setTimeout(() => setIdle(true), 2500) }
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'f' || e.key === 'F') toggleFullscreen()
      if (e.key === 'q' || e.key === 'Q') setShowQR((s) => !s)
    }
    window.addEventListener('pointermove', wake)
    window.addEventListener('keydown', keys)
    wake()
    return () => { window.removeEventListener('pointermove', wake); window.removeEventListener('keydown', keys); window.clearTimeout(t) }
  }, [])

  if (live.gone) return <div className="present center-screen"><h1 className="h1">This screen link has expired</h1><p className="muted">{live.gone}</p></div>
  if (!snap) return <div className="present center-screen"><Mark size={64} /><p className="faint mono">Connecting to {formatCode(code)}…</p></div>

  const { room, activity: a, results } = snap
  const joinHost = location.host.replace(/^www\./, '')
  const joinURL = `${location.origin}/j/${room.code}?via=qr`
  const spotlight = snap.questions.find((q) => q.spotlight && q.status === 'open')
  const lobby = !a || room.status === 'draft'
  const quizDone = a?.kind === 'quiz' && a.status === 'closed'

  return (
    <div className={`present ${idle ? 'idle' : ''}`} style={{ ['--accent' as any]: `var(--${room.settings.accent || 'lime'})` }}>
      <header className="pr-head">
        <div className="row gap-16"><Mark size={40} /><span className="pr-room">{room.title}</span></div>
        {!lobby && room.status !== 'ended' && (
          <div className="pr-join">
            <span className="faint">Join at <b>{joinHost}/join</b> with</span>
            <span className="pr-code mono">{formatCode(room.code)}</span>
            {showQR && <QR text={joinURL} size={84} />}
          </div>
        )}
      </header>

      {lobby && room.status !== 'ended' && <RoomCrowd online={snap.online} />}
      <main className="pr-main">
        <AnimatePresence mode="wait">
          {room.status === 'ended' ? (
            <motion.section key="ended" className="pr-lobby" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
              {snap.leaderboard ? <Leaderboard lb={snap.leaderboard} title="Final standings" size="xl" limit={5} /> : <h1 className="display pr-big">Thank you.</h1>}
              <p className="pr-sub">{plural(snap.room.joined, 'person', 'people')} took part.</p>
            </motion.section>
          ) : lobby ? (
            <motion.section key="lobby" className="pr-lobby" initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -30 }}>
              <div className="pr-lobby-grid">
                <div>
                  <p className="pr-sub">Join at</p>
                  <h1 className="display pr-big">{joinHost}<span className="lime">/join</span></h1>
                  <p className="pr-code-xl mono">{formatCode(room.code)}</p>
                  <p className="pr-sub"><AnimatedNumber value={snap.online} /> {snap.online === 1 ? 'person is' : 'people are'} here</p>
                </div>
                <QR text={joinURL} size={Math.min(420, Math.round(window.innerHeight * 0.45))} />
              </div>
            </motion.section>
          ) : (
            <motion.section key={a!.id} className="pr-act" initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -40 }}
              transition={{ type: 'spring', stiffness: 120, damping: 20 }}>
              <div className="pr-act-head">
                <div className="row gap-12 wrap-row">
                  <span className="chip">{KIND_LABEL[a!.kind]}</span>
                  <span className="mono faint">{snap.position} / {snap.total}</span>
                  {a!.status === 'paused' && <span className="chip chip-paused">Paused</span>}
                  {a!.status === 'closed' && <span className="chip chip-closed">Final</span>}
                </div>
                <Countdown left={left} total={a!.settings.timerSec} big />
              </div>
              <h1 className="pr-prompt">{a!.prompt}</h1>
              {quizDone && a!.settings.explain && <p className="pr-explain">{a!.settings.explain}</p>}
              <div className={`pr-results ${quizDone && snap.leaderboard ? 'with-lb' : ''}`}>
                {a!.kind === 'quiz' && !quizDone ? <QuizWaiting a={a!} voters={results?.voters ?? 0} online={snap.online} />
                  : a!.screenHidden || !results?.options && !results?.scale && !results?.words ? (
                  <div className="pr-hidden">
                    <span className="num pr-count"><AnimatedNumber value={results?.voters ?? 0} /></span>
                    <span className="pr-sub">{(results?.voters ?? 0) === 1 ? 'answer' : 'answers'} in. Results are hidden for now.</span>
                  </div>
                ) : (
                  <ResultsView activity={a!} results={results} size="xl" orientation={quizDone && snap.leaderboard ? 'horizontal' : undefined} />
                )}
                {quizDone && snap.leaderboard && <Leaderboard lb={snap.leaderboard} size="xl" limit={5} />}
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </main>

      <footer className="pr-foot">
        <div className="row gap-24">
          <span className="pr-stat"><span className="num"><AnimatedNumber value={snap.online} /></span> here</span>
          {a && <span className="pr-stat"><span className="num"><AnimatedNumber value={results?.voters ?? 0} /></span> answered</span>}
        </div>
        <div className="pr-pulse"><PulseRibbon buckets={pulse} height={40} live span={30} /></div>
        <div className="row gap-16 pr-tools">
          <ConnBadge conn={live.conn} degraded={snap.degraded} />
          <button className="btn btn-ghost btn-sm" onClick={() => setShowQR((s) => !s)}>{showQR ? 'Hide QR' : 'Show QR'} <span className="kbd">Q</span></button>
          <button className="btn btn-ghost btn-sm" onClick={toggleFullscreen}>Full screen <span className="kbd">F</span></button>
        </div>
      </footer>

      <AnimatePresence>
        {spotlight && (
          <motion.aside key={spotlight.id} className="pr-spot" initial={{ y: 120, opacity: 0, rotate: 2 }} animate={{ y: 0, opacity: 1, rotate: -1 }} exit={{ y: 120, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 160, damping: 18 }}>
            <span className="eyebrow">From the room · ▲ {spotlight.upvotes}</span>
            <p>{spotlight.text}</p>
            <span className="faint">— {spotlight.name || 'Anonymous'}</span>
          </motion.aside>
        )}
      </AnimatePresence>
      <FloatLayer items={floaters.items} />
      <Burst k={burst} />
    </div>
  )
}

/** While a quiz question runs the screen shows the choices, never the split. */
function QuizWaiting({ a, voters, online }: { a: Activity; voters: number; online: number }) {
  return (
    <div className="quiz-wait">
      <ul>{(a.options ?? []).map((o, i) => <li key={o.id} style={{ ['--c' as any]: colorFor(i) }}><span className="opt-key">{String.fromCharCode(65 + i)}</span>{o.label}</li>)}</ul>
      <p className="pr-sub"><b className="num"><AnimatedNumber value={voters} /></b> of {Math.max(voters, online)} answered</p>
    </div>
  )
}

function mergePulse(list: PulseBucket[], b: PulseBucket): PulseBucket[] {
  const i = list.findIndex((x) => x.t === b.t)
  if (i < 0) return [...list.slice(-80), b]
  const n = [...list]
  n[i] = { ...n[i], votes: n[i].votes + b.votes, reactions: n[i].reactions + b.reactions, joins: n[i].joins + b.joins, questions: n[i].questions + b.questions }
  return n
}

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen()
  else void document.documentElement.requestFullscreen?.().catch(() => undefined)
}

/** When a question closes, the liquid bursts into droplets. */
function Burst({ k }: { k: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!k || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const c = ref.current!
    const g = c.getContext('2d')!
    c.width = innerWidth; c.height = innerHeight
    const parts = Array.from({ length: 160 }, (_, i) => ({
      x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.5, y: innerHeight * 0.55,
      vx: (Math.random() - 0.5) * 16, vy: -Math.random() * 18 - 6, r: 3 + Math.random() * 7, c: colorFor(i), life: 1,
    }))
    let raf = 0
    const tick = () => {
      g.clearRect(0, 0, c.width, c.height)
      let alive = 0
      for (const p of parts) {
        p.vy += 0.45; p.x += p.vx; p.y += p.vy; p.life -= 0.009
        if (p.life <= 0) continue
        alive++
        g.globalAlpha = Math.max(0, p.life)
        g.fillStyle = p.c
        g.beginPath(); g.ellipse(p.x, p.y, p.r, p.r * 1.25, Math.atan2(p.vy, p.vx), 0, Math.PI * 2); g.fill()
      }
      if (alive) raf = requestAnimationFrame(tick)
      else g.clearRect(0, 0, c.width, c.height)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [k])
  return <canvas ref={ref} className="burst" aria-hidden="true" />
}
