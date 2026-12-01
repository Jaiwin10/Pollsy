import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Lenis from 'lenis'
import LiquidIntro from '../components/LiquidIntro'
import Lobby from '../components/Lobby'
import { Mark, useReveal, Wordmark } from '../components/ui'
import { useAuth } from '../lib/auth'
import { store } from '../lib/storage'
import { api } from '../lib/api'
import type { Meta } from '../lib/types'
import { KIND_BLURB, reducedMotion } from '../lib/format'

const INTRO_KEY = 'pollsy.intro.v1'

export default function Landing() {
  // Plays once per browser; /?intro always replays it (handy for demos).
  const [intro, setIntro] = useState(() => new URLSearchParams(location.search).has('intro') || store.get(INTRO_KEY) !== 'seen')
  const [meta, setMeta] = useState<Meta | null>(null)
  const { user } = useAuth()
  const root = useReveal<HTMLDivElement>()

  useEffect(() => { api<Meta>('/meta').then(setMeta).catch(() => undefined) }, [])
  useEffect(() => {
    if (intro || reducedMotion()) return
    const lenis = new Lenis({ lerp: 0.11 })
    let raf = 0
    const loop = (t: number) => { lenis.raf(t); raf = requestAnimationFrame(loop) }
    raf = requestAnimationFrame(loop)
    return () => { cancelAnimationFrame(raf); lenis.destroy() }
  }, [intro])
  useEffect(() => {
    document.body.style.overflow = intro ? 'hidden' : ''
    return () => { document.body.style.overflow = '' }
  }, [intro])

  const done = () => {
    store.set(INTRO_KEY, 'seen')
    setIntro(false)
    if (location.search.includes('intro')) history.replaceState(null, '', location.pathname + location.hash)
  }
  const replay = () => { window.scrollTo({ top: 0 }); setIntro(true) }

  return (
    <div className="landing grain" ref={root}>
      {intro && <LiquidIntro onDone={done} />}
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="land-nav" aria-hidden={intro}>
        <div className="wrap row between gap-16" style={{ height: 76 }}>
          <Wordmark />
          <nav className="row gap-24 hide-sm land-links" aria-label="Sections">
            <a href="#demo">Live demo</a><a href="#how">How it works</a><a href="#activities">Activities</a><a href="#screens">Presenter</a>
          </nav>
          <div className="row gap-8">
            {user ? (
              <Link className="btn btn-lime btn-sm" to="/app">Your rooms →</Link>
            ) : (
              <>
                <Link className="btn btn-ghost btn-sm hide-sm" to="/login">Sign in</Link>
                <Link className="btn btn-lime btn-sm" to="/signup">Create a room</Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main id="main">
        <Hero />
        <div className="marquee land-marquee" aria-hidden="true">
          <div className="marquee-track">
            {[0, 1].map((k) => (
              <span key={k} className="row gap-32">
                {['Classrooms', 'All-hands', 'Conferences', 'Workshops', 'Hackathons', 'Meetups', 'Webinars', 'Research sessions', 'Town halls', 'Lectures'].map((w) => (
                  <span key={w} className="row gap-32"><span>{w}</span><span className="lime">✺</span></span>
                ))}
              </span>
            ))}
          </div>
        </div>

        <section id="demo" className="paper land-demo">
          <div className="wrap">
            <div className="demo-head">
              <p className="eyebrow reveal">Don't take our word for it</p>
              <h2 className="h1 reveal">This is a real room.<br /><span className="ink-hl">Vote.</span></h2>
              <p className="lede reveal">Everyone reading this page is in the same lobby. Your answer goes through the exact engine your audience will use — saved, counted once, and on every screen in milliseconds.</p>
            </div>
            {meta?.demoCode ? <Lobby code={meta.demoCode} /> : <div className="lobby-skel skeleton" />}
          </div>
        </section>

        <HowItWorks />
        <Activities />
        <Screens />
        <UseCases />
        <Integrity />

        <section className="land-cta">
          <div className="wrap center">
            <p className="eyebrow reveal">Your room. Your people.</p>
            <h2 className="display cta-title reveal">Make the room<br /><span className="lime">talk back.</span></h2>
            <div className="row gap-12 cta-actions">
              <Link className="btn btn-lime btn-lg" to={user ? '/app' : '/signup'}>Create a room — free</Link>
              <Link className="btn btn-ghost btn-lg" to="/join">Join with a code</Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="land-foot">
        <div className="wrap row between gap-24 wrap-row">
          <div className="row gap-12"><Mark size={26} /><span className="faint">Pollsy — live rooms for real-time audiences.</span></div>
          <nav className="row gap-24 wrap-row" aria-label="Footer">
            <Link to="/join">Join a room</Link>
            <Link to={user ? '/app' : '/login'}>{user ? 'Dashboard' : 'Sign in'}</Link>
            <Link to="/privacy">Privacy</Link>
            <Link to="/terms">Terms</Link>
            <button className="linklike" onClick={replay}>Replay intro</button>
          </nav>
        </div>
      </footer>
    </div>
  )
}

/* ------------------------------------------------------------------ hero */

function Hero() {
  const [code, setCode] = useState('')
  const nav = useNavigate()
  const blob = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (reducedMotion()) return
    let x = innerWidth * 0.7, y = innerHeight * 0.4, tx = x, ty = y, raf = 0
    const move = (e: PointerEvent) => { tx = e.clientX; ty = e.clientY }
    const loop = () => {
      x += (tx - x) * 0.06; y += (ty - y) * 0.06
      if (blob.current) blob.current.style.transform = `translate3d(${x - 260}px, ${y - 260}px, 0)`
      raf = requestAnimationFrame(loop)
    }
    window.addEventListener('pointermove', move)
    raf = requestAnimationFrame(loop)
    return () => { window.removeEventListener('pointermove', move); cancelAnimationFrame(raf) }
  }, [])
  const clean = code.replace(/[^a-z0-9]/gi, '').toUpperCase()
  const submit = (e: FormEvent) => { e.preventDefault(); if (clean.length === 6) nav(`/j/${clean}`) }
  return (
    <section className="hero">
      <div className="hero-blobs" aria-hidden="true">
        <span className="hb hb1" /><span className="hb hb2" /><span className="hb hb3" />
        <div className="hb-cursor" ref={blob} />
      </div>
      <div className="wrap hero-inner">
        <p className="eyebrow hero-eyebrow"><span className="chip chip-live"><span className="dot dot-live" />Live rooms</span> polls · word clouds · rankings · Q&A · reactions</p>
        <h1 className="display hero-word" aria-label="Pollsy">
          <span className="hw-p">P</span><span className="hw-rest">ollsy</span><span className="hw-dot">.</span>
        </h1>
        <div className="hero-row">
          <p className="hero-tag">Your room.<br /><span className="lime">Your people.</span></p>
          <div className="hero-side">
            <p className="lede">Open a room, put one code on the screen, and watch a whole audience answer at once — every vote landing live, like ink in water.</p>
            <form className="hero-join" onSubmit={submit}>
              <label htmlFor="hero-code" className="sr-only">Room code</label>
              <input id="hero-code" className="input mono" placeholder="ROOM CODE" maxLength={7} value={code}
                autoComplete="off" inputMode="text" onChange={(e) => setCode(e.target.value.toUpperCase())} />
              <button className="btn btn-lime btn-lg" disabled={clean.length !== 6}>Join →</button>
            </form>
            <p className="hint">No app, no account to join. Hosts <Link className="link" to="/signup">create a room free</Link>.</p>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ how */

function HowItWorks() {
  const steps = [
    { n: '01', t: 'Build a room, not a poll.', b: 'Line up a whole session — openers, check-ins, rankings, a word cloud to close. One room holds the lot, and keeps the history.', c: 'var(--lime)' },
    { n: '02', t: 'Share one code. Once.', b: 'A six-letter code and a QR on the big screen. People join from any phone in seconds and stay in for every question that follows.', c: 'var(--coral)' },
    { n: '03', t: 'Watch the room decide.', b: 'Answers pour into the results as they happen. Pause, reveal, move on. When you close a question, the winning answer is stamped as the room’s pick.', c: 'var(--lavender)' },
  ]
  return (
    <section id="how" className="land-how">
      <div className="wrap">
        <p className="eyebrow reveal">How it works</p>
        <h2 className="h1 reveal" style={{ maxWidth: '12ch' }}>Three moves. No friction.</h2>
        <div className="how-grid">
          {steps.map((s, i) => (
            <article key={s.n} className="how-step reveal-img" style={{ ['--c' as any]: s.c, transitionDelay: `${i * 120}ms` }}>
              <span className="how-n num">{s.n}</span>
              <h3 className="h3">{s.t}</h3>
              <p className="muted">{s.b}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ activities: cylinder carousel */

const CARDS = [
  { k: 'Pick one', b: KIND_BLURB.choice, c: 'var(--lime)', art: 'choice' },
  { k: 'Pick many', b: KIND_BLURB.multi, c: 'var(--coral)', art: 'multi' },
  { k: 'Scale', b: KIND_BLURB.scale, c: 'var(--lavender)', art: 'scale' },
  { k: 'Rank', b: KIND_BLURB.rank, c: 'var(--sky)', art: 'rank' },
  { k: 'Word cloud', b: KIND_BLURB.words, c: 'var(--butter)', art: 'words' },
  { k: 'Q&A', b: 'Questions from the floor, upvoted by the room, spotlit on screen. Moderation if you want it.', c: 'var(--pink)', art: 'qa' },
  { k: 'Reactions', b: 'A live emotional backchannel. Six emoji, rate-limited, floating up the big screen.', c: 'var(--mint)', art: 'react' },
  { k: 'AI assist', b: 'Draft questions from a topic, de-bias wording, summarise what the room said. Optional.', c: 'var(--paper)', art: 'ai' },
]

function CardArt({ art }: { art: string }) {
  switch (art) {
    case 'choice': return <div className="ca ca-bars">{[72, 38, 54].map((h, i) => <span key={i} style={{ height: `${h}%` }} />)}</div>
    case 'multi': return <div className="ca ca-checks">{['✓', '✓', ''].map((c, i) => <span key={i}>{c}</span>)}</div>
    case 'scale': return <div className="ca ca-scale"><b className="num">4.2</b><span /></div>
    case 'rank': return <ol className="ca ca-rank"><li>1</li><li>2</li><li>3</li></ol>
    case 'words': return <div className="ca ca-words"><b>bold</b><i>calm</i><span>fun</span><em>loud</em></div>
    case 'qa': return <div className="ca ca-qa"><span>▲ 24</span><span>▲ 11</span></div>
    case 'react': return <div className="ca ca-react">🔥👏🤯</div>
    default: return <div className="ca ca-ai">✺</div>
  }
}

function Activities() {
  const [angle, setAngle] = useState(0)
  const drag = useRef<{ x: number; a: number } | null>(null)
  const vel = useRef(0)
  const sectionRef = useRef<HTMLElement>(null)
  const n = CARDS.length
  const step = 360 / n

  useEffect(() => {
    let raf = 0
    let lastScroll = scrollY
    const loop = () => {
      if (!drag.current) {
        const ds = scrollY - lastScroll
        vel.current = vel.current * 0.92 + (reducedMotion() ? 0 : ds * 0.04 + 0.02)
        setAngle((a) => a - vel.current)
      }
      lastScroll = scrollY
      raf = requestAnimationFrame(loop)
    }
    const io = new IntersectionObserver(([e]) => {
      cancelAnimationFrame(raf)
      if (e.isIntersecting) raf = requestAnimationFrame(loop)
    })
    if (sectionRef.current) io.observe(sectionRef.current)
    return () => { cancelAnimationFrame(raf); io.disconnect() }
  }, [])

  const front = ((Math.round(-angle / step) % n) + n) % n
  const go = (d: number) => setAngle((a) => Math.round(a / step) * step - d * step)
  return (
    <section id="activities" className="land-acts" ref={sectionRef}>
      <div className="wrap">
        <div className="row between wrap-row gap-24 acts-head">
          <div>
            <p className="eyebrow reveal">Activities</p>
            <h2 className="h1 reveal">Eight ways<br />to hear a room.</h2>
          </div>
          <div className="row gap-8">
            <button className="btn btn-ghost btn-icon" aria-label="Previous activity" onClick={() => go(-1)}>←</button>
            <button className="btn btn-ghost btn-icon" aria-label="Next activity" onClick={() => go(1)}>→</button>
          </div>
        </div>
      </div>
      <div className="cyl-stage"
        onPointerDown={(e) => { drag.current = { x: e.clientX, a: angle }; (e.target as HTMLElement).setPointerCapture?.(e.pointerId) }}
        onPointerMove={(e) => { if (drag.current) { const a = drag.current.a + (e.clientX - drag.current.x) * 0.25; vel.current = (angle - a); setAngle(a) } }}
        onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}>
        <div className="cyl" style={{ transform: `translateZ(calc(var(--r) * -1)) rotateY(${angle}deg)` }}>
          {CARDS.map((c, i) => (
            <article key={c.k} className={`cyl-card ${i === front ? 'front' : ''}`} aria-hidden={i !== front}
              style={{ ['--c' as any]: c.c, transform: `rotateY(${i * step}deg) translateZ(var(--r))` }}>
              <CardArt art={c.art} />
              <div>
                <h3 className="h3">{c.k}</h3>
                <p>{c.b}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
      <p className="sr-only" aria-live="polite">{CARDS[front].k}: {CARDS[front].b}</p>
    </section>
  )
}

/* ------------------------------------------------------------------ screens */

function Screens() {
  return (
    <section id="screens" className="paper land-screens">
      <div className="wrap">
        <p className="eyebrow reveal">Three screens, one room</p>
        <h2 className="h1 reveal" style={{ maxWidth: '14ch' }}>Built for whoever’s holding it.</h2>
        <div className="screens-grid">
          <article className="scr scr-host reveal-img">
            <div className="scr-frame dark">
              <div className="mock-host">
                <div className="mh-side">{['Opener', 'Confidence', 'Priorities', 'One word'].map((t, i) => <span key={t} className={i === 1 ? 'on' : ''}>{t}</span>)}</div>
                <div className="mh-main"><span className="chip chip-live"><span className="dot dot-live" />Live</span><b>How confident are you?</b><div className="mh-bars">{[20, 45, 80, 60, 30].map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}</div><div className="mh-btns"><span>Pause</span><span>Close</span><span className="go">Next →</span></div></div>
              </div>
            </div>
            <h3 className="h3">Host — control</h3>
            <p className="muted">Build the run of show, launch, pause, reveal, moderate, move on. Every control one tap away, with a live pulse of how engaged the room is.</p>
          </article>
          <article className="scr scr-phone reveal-img">
            <div className="scr-frame phone dark">
              <div className="mock-phone">
                <span className="mp-code mono">ROOM 7KQ 4ZP</span>
                <b>What should we fix first?</b>
                {['Onboarding', 'Pricing page', 'Search'].map((t, i) => <span key={t} className={`mp-opt ${i === 0 ? 'on' : ''}`}>{t}</span>)}
                <span className="mp-react">🔥 👏 😂 🤯 💜 👀</span>
              </div>
            </div>
            <h3 className="h3">Audience — speed</h3>
            <p className="muted">Scan, tap, done. No app, no sign-up, one-thumb answers, and instant feedback that your vote counted.</p>
          </article>
          <article className="scr scr-present reveal-img">
            <div className="scr-frame wide dark">
              <div className="mock-present">
                <div className="mpr-top"><span>pollsy.app/j</span><b className="mono">7KQ 4ZP</b></div>
                <b className="mpr-q">One word for this quarter?</b>
                <div className="mpr-cloud"><span style={{ fontSize: 34, color: 'var(--lime)' }}>momentum</span><span style={{ fontSize: 20, color: 'var(--coral)' }}>chaos</span><span style={{ fontSize: 24, color: 'var(--lavender)' }}>growth</span><span style={{ fontSize: 16, color: 'var(--sky)' }}>focus</span></div>
              </div>
            </div>
            <h3 className="h3">Presenter — scale</h3>
            <p className="muted">A full-screen stage built to be read from the back row: giant type, the QR, a live headcount, results that pour in, reactions that float up.</p>
          </article>
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ use cases */

function UseCases() {
  const items = [
    ['Classrooms', 'Check understanding without singling anyone out. Anonymous by default; names only when you ask.'],
    ['Conferences', 'Hundreds of phones, one code on the projector. Q&A upvoting puts the best question first.'],
    ['Team meetings', 'Decide in the meeting, not after it. Ranking turns opinions into priorities.'],
    ['Workshops', 'Run the whole agenda as one room — and export every answer as CSV after.'],
    ['Hackathons', 'Crowd-judge demos live, with a timer and a one-vote-per-person guarantee.'],
    ['Research', 'Quick structured signal from a live group, with response times and answer changes in the recap.'],
  ]
  return (
    <section className="land-uses">
      <div className="wrap">
        <p className="eyebrow reveal">Who it's for</p>
        <h2 className="h1 reveal">Any room with<br />something to say.</h2>
        <div className="uses-grid">
          {items.map(([t, b], i) => (
            <article key={t} className="use reveal-img" style={{ transitionDelay: `${(i % 3) * 90}ms` }}>
              <span className="mono faint">0{i + 1}</span>
              <h3 className="h3">{t}</h3>
              <p className="muted">{b}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ integrity */

function Integrity() {
  return (
    <section className="land-integrity dark">
      <div className="wrap integrity-grid">
        <div>
          <p className="eyebrow reveal">Under the surface</p>
          <h2 className="h1 reveal">Every vote,<br /><span className="lime">counted once.</span></h2>
        </div>
        <div className="stack gap-24">
          {[
            ['Saved before it’s shown', 'A vote only reaches the live numbers after it is durably stored. What you see on screen is never ahead of the record.'],
            ['Double-taps don’t double count', 'Each answer carries a one-time ID and each person gets one vote per question. Retries and flaky Wi-Fi can’t inflate a result.'],
            ['Survives the bad day', 'If the live layer hiccups, votes still save and the counters rebuild themselves from the record. Screens reconnect and catch up on their own.'],
            ['Private by default', 'Joining needs no account. Activities are anonymous unless you choose otherwise, and the audience never sees who answered what.'],
          ].map(([t, b]) => (
            <div key={t} className="integrity-item reveal">
              <h3 className="h3">{t}</h3>
              <p className="muted">{b}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
