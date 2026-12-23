import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion, Reorder } from 'framer-motion'
import { api, ApiError, errMsg, newRequestId } from '../lib/api'
import { useCountdown, useLiveRoom } from '../lib/live'
import { store, tokenKey } from '../lib/storage'
import type { Activity, Payload, Question, RoomPublic, Snapshot } from '../lib/types'
import { colorFor, formatCode, KIND_LABEL, ordinal, plural } from '../lib/format'
import { RoomCrowd } from '../components/Crowd'
import { Icon } from '../components/icons'
import { Leaderboard } from '../components/Leaderboard'
import { ResultsView } from '../components/Results'
import { ConnBadge, Countdown, Mark, Modal, Spinner } from '../components/ui'
import { useToast } from '../lib/toast'

const REACTIONS = ['🔥', '👏', '😂', '🤯', '💜', '👀']

export default function Participant({ embed }: { embed?: boolean }) {
  const { code: raw = '' } = useParams()
  const code = raw.toUpperCase()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const [token, setToken] = useState<string | null>(null)
  const [room, setRoom] = useState<RoomPublic | null>(null)
  const [needName, setNeedName] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const join = useCallback(async (name = '') => {
    const existing = store.get(tokenKey(code)) ?? ''
    const via = embed ? 'embed' : params.get('via') ?? 'link'
    try {
      const r = await api<{ token: string; room: RoomPublic }>(`/join/${code}`, { body: { name, via, token: existing } })
      store.set(tokenKey(code), r.token)
      setRoom(r.room)
      setToken(r.token)
      setNeedName(false)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'name_required') { setNeedName(true); return }
      if (e instanceof ApiError && existing && e.status === 401) { store.del(tokenKey(code)); return join(name) }
      setError(errMsg(e))
    }
  }, [code, params, embed])

  // Instant entry: no name required -> straight in, anonymously.
  useEffect(() => {
    api<{ room: RoomPublic }>(`/join/${code}`)
      .then((r) => { setRoom(r.room); return join() })
      .catch((e) => setError(errMsg(e)))
  }, [code, join])

  if (error) {
    return (
      <div className="p-shell center-screen">
        <Mark size={44} />
        <h1 className="h2">{error.includes('ended') ? 'That room has ended' : error.includes('taken down') ? 'This room isn’t available' : 'No room with that code'}</h1>
        <p className="muted">{error}</p>
        <button className="btn btn-ink" onClick={() => nav('/join')}>Try another code</button>
      </div>
    )
  }
  if (needName) return <NameGate room={room} onJoin={join} />
  if (!token || !room) return <div className="p-shell center-screen"><Spinner label="Joining room" /><p className="faint">Joining {formatCode(code)}…</p></div>
  return <Room code={code} token={token} embed={embed} onReset={() => { store.del(tokenKey(code)); setToken(null); void join() }} />
}

function NameGate({ room, onJoin }: { room: RoomPublic | null; onJoin: (n: string) => Promise<void> }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <div className="p-shell center-screen">
      <form className="stack gap-16 name-gate" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onJoin(name); setBusy(false) }}>
        <p className="eyebrow">You’re joining</p>
        <h1 className="h2">{room?.title ?? 'a room'}</h1>
        <div className="field">
          <label htmlFor="pname">Your name (this room asks for it)</label>
          <input id="pname" className="input" value={name} maxLength={32} autoFocus onChange={(e) => setName(e.target.value)} placeholder="e.g. Priya" />
        </div>
        <button className="btn btn-ink btn-lg" disabled={!name.trim() || busy}>Enter the room</button>
        <p className="hint">The host sees names on questions that aren’t anonymous. In a quiz, everyone sees them on the leaderboard.</p>
      </form>
    </div>
  )
}

/* ------------------------------------------------------------------ room */

function Room({ code, token, onReset, embed }: { code: string; token: string; onReset: () => void; embed?: boolean }) {
  const [reportOpen, setReportOpen] = useState(false)
  const toast = useToast()
  const [qaOpen, setQaOpen] = useState(false)
  const [nameOpen, setNameOpen] = useState(false)
  const live = useLiveRoom({
    code, role: 'participant', token,
    fetchSnapshot: () => api<Snapshot>(`/live/${code}/state`, { token }),
  })
  const { snap, conn, send } = live
  useEffect(() => { if (live.gone) toast(live.gone, 'error') }, [live.gone, toast])

  const [lastReact, setLastReact] = useState(0)
  const react = (e: string) => {
    if (Date.now() - lastReact < 350) return
    setLastReact(Date.now())
    if (navigator.vibrate) navigator.vibrate(8)
    if (!send({ t: 'react', e })) void api('/live/react', { token, body: { e } }).catch((err) => toast(errMsg(err), 'error'))
  }

  if (live.gone) {
    return (
      <div className="p-shell center-screen">
        <h1 className="h2">This room is closed.</h1>
        <p className="muted">{live.gone}</p>
        <button className="btn btn-lime" onClick={onReset}>Try rejoining</button>
        <Link className="link" to="/join">Join another room</Link>
      </div>
    )
  }
  if (!snap) return <div className="p-shell center-screen"><Spinner /></div>

  const { room, activity } = snap
  const openQs = snap.questions.filter((q) => q.status === 'open' || q.status === 'answered')
  return (
    <div className={`p-shell ${embed ? 'embed' : ''}`} style={{ ['--accent' as any]: `var(--${room.settings.accent || 'lime'})` }}>
      {!embed && <header className="p-head">
        <div className="row gap-12 grow">
          <Mark size={28} />
          <div className="stack" style={{ minWidth: 0 }}>
            <strong className="p-title">{room.title}</strong>
            <span className="mono faint p-code">{formatCode(room.code)} · {snap.online || 1} here</span>
          </div>
        </div>
        <button className="chip p-name" onClick={() => setNameOpen(true)} aria-label="Set your display name">
          <Icon name="person" size={15} />{snap.participant?.name || (activity?.kind === 'quiz' ? snap.nickname : 'Anonymous')}
        </button>
        <ConnBadge conn={conn} degraded={snap.degraded} />
      </header>}

      <main className="p-main">
        {room.status === 'ended' ? (
          <Ended snap={snap} />
        ) : !activity ? (
          <Waiting snap={snap} />
        ) : (
          <ActivityPane key={activity.id} snap={snap} activity={activity} token={token} setSnap={live.setSnap} />
        )}
        <footer className="p-foot">
          <a href="/" target={embed ? '_blank' : undefined} rel="noreferrer">Made with Pollsy</a>
          {!room.system && <button className="linklike" onClick={() => setReportOpen(true)}><Icon name="flag" size={13} /> Report this room</button>}
        </footer>
      </main>

      {!embed && room.status !== 'ended' && (room.settings.reactions || room.settings.questions) && (
        <nav className="p-dock" aria-label="Room actions">
          {room.settings.reactions && room.status === 'live' && (
            <div className="react-bar" role="group" aria-label="Send a reaction">
              {REACTIONS.map((e) => (
                <motion.button key={e} whileTap={{ scale: 1.5, rotate: -12 }} className="react-btn" onClick={() => react(e)} aria-label={`React ${e}`}>{e}</motion.button>
              ))}
            </div>
          )}
          {room.settings.questions && (
            <button className="btn btn-paper btn-sm qa-open" onClick={() => setQaOpen(true)}>
              Ask{openQs.length ? <span className="qa-count">{openQs.length}</span> : null}
            </button>
          )}
        </nav>
      )}
      <QASheet open={qaOpen} onClose={() => setQaOpen(false)} questions={openQs} myUpvotes={snap.myUpvotes ?? []} token={token}
        moderated={room.settings.moderateQuestions}
        onUpvoted={(id) => live.setSnap((s) => s ? { ...s, myUpvotes: [...(s.myUpvotes ?? []), id] } : s)} />
      <ReportModal open={reportOpen} onClose={() => setReportOpen(false)} token={token} />
      <NameModal open={nameOpen} onClose={() => setNameOpen(false)} code={code} token={token} current={snap.participant?.name ?? ''}
        onSaved={(n) => live.setSnap((s) => s ? { ...s, participant: { ...(s.participant ?? { id: '' }), name: n } } : s)} />
    </div>
  )
}

function Waiting({ snap }: { snap: Snapshot }) {
  return (
    <div className="waiting">
      <RoomCrowd online={snap.online || 1} you />
      <h1 className="h1">You’re in</h1>
      <p className="muted">{snap.room.status === 'draft' ? 'The host hasn’t started yet.' : 'The next question will appear here by itself.'} No need to refresh.</p>
      <p className="faint">{snap.online > 1 ? `You and ${plural(snap.online - 1, 'other person', 'other people')} are here` : 'You’re the first one here'}</p>
    </div>
  )
}

function Ended({ snap }: { snap: Snapshot }) {
  const lb = snap.leaderboard
  return (
    <div className="waiting">
      <h1 className="h1">{lb?.me ? (lb.me.rank === 1 ? 'You won!' : `You finished ${ordinal(lb.me.rank)}`) : 'Thanks for being in the room.'}</h1>
      <p className="muted">“{snap.room.title}” has ended.{lb?.me ? ` You got ${lb.me.correct} of ${lb.questions} right.` : ''}</p>
      {lb && <Leaderboard lb={lb} title="Final standings" />}
      <div className="row gap-8 wrap-row">
        {snap.room.settings.publicResults && <Link to={`/results/${snap.room.code}`} className="btn btn-ink">See all results</Link>}
        <Link to="/" className="btn btn-ghost">Make your own poll</Link>
      </div>
    </div>
  )
}

/** After a quiz question closes: were you right, what was it, where are you now. */
function QuizVerdict({ snap, a }: { snap: Snapshot; a: Activity }) {
  const right = a.settings.correct ?? []
  const mine = snap.myVote?.choices?.[0]
  const ok = !!mine && right.includes(mine)
  const me = snap.leaderboard?.me
  const names = (a.options ?? []).filter((o) => right.includes(o.id)).map((o) => o.label).join(' or ')
  return (
    <motion.div className={`verdict ${ok ? 'ok' : 'no'}`} initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: 'spring', stiffness: 300, damping: 24 }}>
      <span className="verdict-ico"><Icon name={ok ? 'check' : 'cross'} size={26} /></span>
      <div className="grow">
        <h2 className="h3">{ok ? 'Right!' : mine ? 'Not this time' : 'Out of time'}</h2>
        {!ok && <p>The answer was {names}.</p>}
        {a.settings.explain && <p>{a.settings.explain}</p>}
      </div>
      {me && <div className="verdict-pts"><b className="num">{ok ? `+${me.gained}` : me.points}</b><span>{ok ? 'points' : 'points so far'}</span></div>}
    </motion.div>
  )
}

function ReportModal({ open, onClose, token }: { open: boolean; onClose: () => void; token: string }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const send = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try { await api('/live/report', { token, body: { reason } }); toast('Thanks. We’ll take a look.', 'ok'); setReason(''); onClose() } catch (err) { toast(errMsg(err), 'error') } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title="Report this room">
      <form className="stack gap-16" onSubmit={send}>
        <div className="field"><label htmlFor="rep">What’s wrong?</label><textarea id="rep" className="textarea" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: it asks for passwords, or it targets someone" /></div>
        <p className="hint">This goes to the people who run Pollsy, not to the host.</p>
        <div className="row gap-8" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn btn-ink" disabled={busy || reason.trim().length < 3}>Send report</button></div>
      </form>
    </Modal>
  )
}

/* ------------------------------------------------------------------ activity */

function ActivityPane({ snap, activity: a, token, setSnap }: { snap: Snapshot; activity: Activity; token: string; setSnap: (fn: (s: Snapshot | null) => Snapshot | null) => void }) {
  const toast = useToast()
  const left = useCountdown(a)
  const [editing, setEditing] = useState(!snap.myVote)
  const [busy, setBusy] = useState(false)
  const [celebrate, setCelebrate] = useState(0)
  const voted = !!snap.myVote
  const open = a.status === 'live' && left !== 0
  const isQuiz = a.kind === 'quiz'

  const submit = async (payload: Payload) => {
    setBusy(true)
    const requestId = newRequestId() // reused on retry: the server counts it once
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await api<{ status: string; payload: Payload }>(`/live/activities/${a.id}/votes`, { token, body: { payload, requestId } })
        setSnap((s) => (s ? { ...s, myVote: r.payload } : s))
        setEditing(false)
        setCelebrate((c) => c + 1)
        if (navigator.vibrate) navigator.vibrate([10, 40, 14])
        break
      } catch (e) {
        if (e instanceof ApiError && e.status === 0 && attempt < 2) { await new Promise((r) => setTimeout(r, 600 * (attempt + 1))); continue }
        toast(errMsg(e), 'error')
        break
      }
    }
    setBusy(false)
  }

  const visible = a.settings.results === 'live' || (a.settings.results === 'after_vote' && voted) || a.status === 'closed'
  const showResults = !!snap.results && visible && !!(snap.results.options || snap.results.scale || snap.results.words)
  const mineChoices = snap.myVote?.choices ?? snap.myVote?.ranking?.slice(0, 1) ?? []
  const agreement = useMemo(() => {
    if (!snap.results?.options || !snap.myVote?.choices?.length || a.kind !== 'choice') return null
    const o = snap.results.options.find((x) => x.id === snap.myVote!.choices![0])
    return o ? Math.round(o.pct) : null
  }, [snap.results, snap.myVote, a.kind])

  return (
    <section className="act" aria-labelledby="prompt">
      <div className="row between gap-12 act-meta">
        <span className="chip">{KIND_LABEL[a.kind]}{snap.total > 1 ? ` · ${snap.position}/${snap.total}` : ''}</span>
        {a.status === 'paused' && <span className="chip chip-paused">Paused</span>}
        {a.status === 'closed' && <span className="chip chip-closed">Closed</span>}
        <Countdown left={left} total={a.settings.timerSec} />
      </div>
      <h1 id="prompt" className="act-prompt">{a.prompt}</h1>
      {a.description && <p className="muted act-desc">{a.description}</p>}

      <AnimatePresence mode="wait">
        {open && (editing || !voted) ? (
          <motion.div key="answer" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12 }}>
            <Answer a={a} busy={busy} initial={snap.myVote} onSubmit={submit} />
            {voted && <button className="btn btn-ghost btn-sm" style={{ marginTop: 12 }} onClick={() => setEditing(false)}>Keep my answer</button>}
          </motion.div>
        ) : isQuiz && a.status === 'closed' && a.settings.correct ? (
          <QuizVerdict key="verdict" snap={snap} a={a} />
        ) : voted ? (
          <motion.div key="done" className="voted" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }}>
            <Splash k={celebrate} />
            <div className="voted-inner">
              <span className="voted-check" aria-hidden="true">✓</span>
              <div>
                <strong>{isQuiz ? 'Locked in.' : 'Counted.'}</strong>
                <p className="muted" style={{ margin: 0 }}>
                  {isQuiz ? 'We’ll see in a moment…' : agreement !== null && showResults ? `You're with ${agreement}% of the room.` : a.status === 'closed' ? 'Voting has closed.' : 'Your answer is in. Watch the screen.'}
                </p>
              </div>
            </div>
            {open && a.settings.allowChange && <button className="btn btn-ghost btn-sm" onClick={() => setEditing(true)}>Change answer</button>}
          </motion.div>
        ) : a.status === 'paused' ? (
          <motion.p key="paused" className="act-note">The host paused this one. Hold that thought.</motion.p>
        ) : (
          <motion.p key="closed" className="act-note">Voting has closed for this question.</motion.p>
        )}
      </AnimatePresence>

      <div className="act-results">
        {showResults ? (
          <>
            <div className="row between"><span className="eyebrow">{a.status === 'closed' ? 'The room has spoken' : 'Live results'}</span>
              <span className="mono faint">{snap.results!.voters} answered</span></div>
            <ResultsView activity={a} results={snap.results} orientation="horizontal" mine={mineChoices} />
            {isQuiz && snap.leaderboard && <Leaderboard lb={snap.leaderboard} limit={5} />}
          </>
        ) : (
          <p className="faint mono act-hidden">
            {snap.results ? `${snap.results.voters} answered · ` : ''}
            {a.settings.results === 'never' ? 'Results are on the big screen.' : a.settings.results === 'after_vote' ? 'Answer to see the results.' : isQuiz ? 'The answer appears when time is up.' : 'Results appear when voting closes.'}
          </p>
        )}
      </div>
    </section>
  )
}

function Splash({ k }: { k: number }) {
  if (!k) return null
  return (
    <div className="splash" key={k} aria-hidden="true">
      {Array.from({ length: 14 }, (_, i) => {
        const ang = (i / 14) * Math.PI * 2
        return <motion.span key={i} style={{ background: colorFor(i) }} initial={{ x: 0, y: 0, scale: 1, opacity: 1 }}
          animate={{ x: Math.cos(ang) * (60 + (i % 3) * 30), y: Math.sin(ang) * (60 + (i % 3) * 30), scale: 0, opacity: 0 }}
          transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }} />
      })}
    </div>
  )
}

/* ------------------------------------------------------------------ answer inputs */

export function Answer({ a, busy, initial, onSubmit }: { a: Activity; busy: boolean; initial?: Payload; onSubmit: (p: Payload) => void }) {
  const opts = a.options ?? []
  const [picked, setPicked] = useState<string[]>(initial?.choices ?? [])
  const [order, setOrder] = useState<string[]>(() => initial?.ranking ?? opts.map((o) => o.id))
  const [words, setWords] = useState<string[]>(() => {
    const n = a.settings.maxWords ?? 1
    return Array.from({ length: n }, (_, i) => initial?.words?.[i] ?? '')
  })

  if (a.kind === 'choice' || a.kind === 'quiz') {
    return (
      <div className="opts" role="group" aria-label="Answers">
        {a.kind === 'quiz' && <p className="hint">Your first tap is final{a.settings.timerSec ? ', and faster answers score more' : ''}.</p>}
        {opts.map((o, i) => (
          <motion.button key={o.id} whileTap={{ scale: 0.97 }} className={`opt ${initial?.choices?.[0] === o.id ? 'on' : ''}`} style={{ ['--c' as any]: colorFor(i) }}
            disabled={busy} onClick={() => onSubmit({ choices: [o.id] })}>
            <span className="opt-key mono">{String.fromCharCode(65 + i)}</span><span className="grow">{o.label}</span>
          </motion.button>
        ))}
      </div>
    )
  }
  if (a.kind === 'multi') {
    const max = a.settings.maxPicks ?? opts.length
    return (
      <div className="stack gap-12">
        <p className="hint">Pick up to {max}.</p>
        <div className="opts" role="group" aria-label="Answers">
          {opts.map((o, i) => {
            const on = picked.includes(o.id)
            return (
              <button key={o.id} className={`opt ${on ? 'on' : ''}`} style={{ ['--c' as any]: colorFor(i) }} aria-pressed={on}
                onClick={() => setPicked((p) => on ? p.filter((x) => x !== o.id) : p.length >= max ? p : [...p, o.id])}>
                <span className="opt-key mono">{on ? '✓' : String.fromCharCode(65 + i)}</span><span className="grow">{o.label}</span>
              </button>
            )
          })}
        </div>
        <button className="btn btn-ink btn-lg btn-block" disabled={!picked.length || busy} onClick={() => onSubmit({ choices: picked })}>
          {busy ? 'Sending…' : `Send ${picked.length === 1 ? '1 answer' : `${picked.length || ''} answers`}`}
        </button>
      </div>
    )
  }
  if (a.kind === 'scale') {
    const min = a.settings.scaleMin ?? 1, max = a.settings.scaleMax ?? 5
    const vals = Array.from({ length: max - min + 1 }, (_, i) => min + i)
    return (
      <div className="stack gap-12">
        <div className="scale-pick" role="group" aria-label={`Rate from ${min} to ${max}`}>
          {vals.map((v, i) => (
            <motion.button key={v} whileTap={{ scale: 0.9 }} className={`scale-btn ${initial?.value === v ? 'on' : ''}`} disabled={busy}
              style={{ ['--c' as any]: `color-mix(in srgb, var(--lime) ${30 + (i / Math.max(1, vals.length - 1)) * 70}%, var(--lavender))` }}
              onClick={() => onSubmit({ value: v })}>{v}</motion.button>
          ))}
        </div>
        <div className="row between hint"><span>{a.settings.minLabel}</span><span>{a.settings.maxLabel}</span></div>
      </div>
    )
  }
  if (a.kind === 'rank') {
    const label = (id: string) => opts.find((o) => o.id === id)?.label ?? ''
    const move = (i: number, d: number) => setOrder((o) => {
      const j = i + d
      if (j < 0 || j >= o.length) return o
      const n = [...o]; [n[i], n[j]] = [n[j], n[i]]; return n
    })
    return (
      <div className="stack gap-12">
        <p className="hint">Drag, or use the arrows. Top = most important.</p>
        <Reorder.Group axis="y" values={order} onReorder={setOrder} className="rank-pick">
          {order.map((id, i) => (
            <Reorder.Item key={id} value={id} className="rank-pick-item" style={{ ['--c' as any]: colorFor(opts.findIndex((o) => o.id === id)) }}>
              <span className="num rank-pick-n">{i + 1}</span>
              <span className="grow">{label(id)}</span>
              <span className="row gap-4">
                <button className="btn btn-ghost btn-icon btn-sm" aria-label={`Move ${label(id)} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                <button className="btn btn-ghost btn-icon btn-sm" aria-label={`Move ${label(id)} down`} disabled={i === order.length - 1} onClick={() => move(i, 1)}>↓</button>
              </span>
            </Reorder.Item>
          ))}
        </Reorder.Group>
        <button className="btn btn-ink btn-lg btn-block" disabled={busy} onClick={() => onSubmit({ ranking: order })}>{busy ? 'Sending…' : 'Send my ranking'}</button>
      </div>
    )
  }
  // words
  const filled = words.filter((w) => w.trim())
  return (
    <form className="stack gap-12" onSubmit={(e: FormEvent) => { e.preventDefault(); if (filled.length) onSubmit({ words: filled }) }}>
      {words.map((w, i) => (
        <input key={i} className="input input-big" value={w} maxLength={28} placeholder={i === 0 ? 'Type a word or two' : 'Another (optional)'}
          aria-label={`Answer ${i + 1}`} autoFocus={i === 0}
          onChange={(e) => setWords((ws) => ws.map((x, j) => (j === i ? e.target.value : x)))} />
      ))}
      <button className="btn btn-ink btn-lg btn-block" disabled={!filled.length || busy}>{busy ? 'Sending…' : 'Send to the cloud'}</button>
    </form>
  )
}

/* ------------------------------------------------------------------ Q&A */

function QASheet({ open, onClose, questions, myUpvotes, token, onUpvoted, moderated }: {
  open: boolean; onClose: () => void; questions: Question[]; myUpvotes: string[]; token: string; moderated: boolean
  onUpvoted: (id: string) => void
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const sorted = [...questions].sort((a, b) => Number(b.spotlight) - Number(a.spotlight) || Number(a.status === 'answered') - Number(b.status === 'answered') || b.upvotes - a.upvotes)
  const ask = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await api('/live/questions', { token, body: { text } })
      setText('')
      toast(moderated ? 'Sent to the host for approval.' : 'Question posted.', 'ok')
    } catch (err) { toast(errMsg(err), 'error') } finally { setBusy(false) }
  }
  const up = async (id: string) => {
    try { await api(`/live/questions/${id}/upvote`, { token, body: {} }); onUpvoted(id) } catch (err) { toast(errMsg(err), 'error') }
  }
  return (
    <Modal open={open} onClose={onClose} title="Questions">
      <form onSubmit={ask} className="stack gap-8" style={{ marginBottom: 20 }}>
        <div className="field"><label htmlFor="ask">Your question for the host</label><textarea id="ask" className="textarea" value={text} maxLength={280} onChange={(e) => setText(e.target.value)} /></div>
        <div className="row between"><span className="hint">{280 - text.length} left{moderated ? ' · the host approves questions first' : ''}</span>
          <button className="btn btn-ink btn-sm" disabled={text.trim().length < 3 || busy}>Ask question</button></div>
      </form>
      <div className="stack gap-8 qa-list">
        {!sorted.length && <p className="faint center">No questions yet. Yours could be the first.</p>}
        {sorted.map((q) => {
          const mine = myUpvotes.includes(q.id)
          return (
            <div key={q.id} className={`qa-item ${q.spotlight ? 'spot' : ''} ${q.status === 'answered' ? 'answered' : ''}`}>
              <button className={`qa-up ${mine ? 'on' : ''}`} disabled={mine || q.status !== 'open'} onClick={() => up(q.id)} aria-label={`Upvote (${q.upvotes})`}>
                ▲<span className="mono">{q.upvotes}</span>
              </button>
              <div className="grow">
                <p style={{ margin: 0 }}>{q.text}</p>
                <span className="hint">{q.name || 'Anonymous'}{q.status === 'answered' ? ' · answered' : ''}{q.spotlight ? ' · on screen now' : ''}</span>
              </div>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}

function NameModal({ open, onClose, code, token, current, onSaved }: { open: boolean; onClose: () => void; code: string; token: string; current: string; onSaved: (n: string) => void }) {
  const [name, setName] = useState(current)
  const toast = useToast()
  const first = useRef(true)
  useEffect(() => { if (open && first.current) { setName(current); first.current = false } if (!open) first.current = true }, [open, current])
  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await api(`/join/${code}`, { body: { name, token, via: 'link' } })
      onSaved(name.trim())
      toast('Name saved.', 'ok')
      onClose()
    } catch (err) { toast(errMsg(err), 'error') }
  }
  return (
    <Modal open={open} onClose={onClose} title="Your name">
      <form onSubmit={save} className="stack gap-16">
        <div className="field"><label htmlFor="dname">Display name</label><input id="dname" className="input" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} /></div>
        <p className="hint">The host sees it on questions that aren’t anonymous. Everyone sees it on Q&A posts and quiz leaderboards.</p>
        <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-ink" disabled={!name.trim()}>Save name</button>
        </div>
      </form>
    </Modal>
  )
}
