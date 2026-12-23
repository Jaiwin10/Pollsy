import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Lenis from 'lenis'
import LiquidIntro from '../components/LiquidIntro'
import Lobby from '../components/Lobby'
import Crowd from '../components/Crowd'
import Composer, { type Draft } from '../components/Composer'
import { SiteFooter, SiteNav } from '../components/Site'
import { useReveal } from '../components/ui'
import { useAuth } from '../lib/auth'
import { store } from '../lib/storage'
import { api } from '../lib/api'
import type { Meta } from '../lib/types'
import { reducedMotion } from '../lib/format'
import { columns, GREY, podium, rows, spell, split, together, type Former, type Rect } from '../lib/crowd'
import { TEMPLATES } from '../lib/templates'

const INTRO_KEY = 'pollsy.intro.v1'

export default function Landing() {
  // The liquid intro plays once on a computer; /?intro always replays it.
  const [intro, setIntro] = useState(() => new URLSearchParams(location.search).has('intro') || (store.get(INTRO_KEY) !== 'seen' && innerWidth > 860))
  const [meta, setMeta] = useState<Meta | null>(null)
  const { user } = useAuth()
  const root = useReveal<HTMLDivElement>()

  useEffect(() => { api<Meta>('/meta').then(setMeta).catch(() => undefined) }, [])
  useEffect(() => {
    if (intro || reducedMotion()) return
    const lenis = new Lenis({ lerp: 0.12, anchors: true } as any)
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

  return (
    <div className="landing" ref={root}>
      {intro && <LiquidIntro onDone={done} />}
      <a className="skip-link" href="#main">Skip to content</a>
      <SiteNav />
      <main id="main">
        <Hero />
        <Story />
        <section id="demo" className="land-sec">
          <div className="wrap">
            <div className="sec-head">
              <h2 className="h1 reveal">Today’s question</h2>
              <p className="lede reveal">A new one every day, for everyone who visits. This is a real room: vote, and watch other people’s answers arrive.</p>
            </div>
            {meta?.demoCode ? <Lobby code={meta.demoCode} /> : <div className="lobby-skel skeleton" />}
          </div>
        </section>
        <Screens />
        <TemplateTeaser />
        <Facts />
        <Closing signedIn={!!user && !user.guest} />
      </main>
      <SiteFooter onReplay={() => { window.scrollTo({ top: 0 }); setIntro(true) }} />
    </div>
  )
}

/* ------------------------------------------------------------------ hero */

const EXAMPLES: Draft[] = [
  { prompt: 'Where should we eat tonight?', options: ['Dosa place', 'Pizza', 'Cook at home'] },
  { prompt: 'Ship it on Friday?', options: ['Yes', 'Absolutely not', 'Ask me Monday'] },
  { prompt: 'Which chapter was hardest?', options: ['Vectors', 'Limits', 'Probability', 'All of them'] },
  { prompt: 'Who wins the final?', options: ['Home team', 'Away team', 'It goes to penalties'] },
]

/** The preview audience's opinion: made up, but stable for the same words. */
function imagine(d: Draft): number[] {
  return d.options.map((o, i) => {
    let h = 2166136261
    for (const c of `${d.prompt}|${o}|${i}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
    return 0.35 + (((h >>> 7) % 1000) / 1000) * (i === 0 ? 1.15 : 0.95)
  })
}

function Hero() {
  const [ex, setEx] = useState(0)
  const [touched, setTouched] = useState(false) // stop cycling examples once someone is playing
  const [draft, setDraft] = useState<Draft>({ prompt: '', options: [] })
  const stage = useRef<HTMLDivElement>(null)
  const hero = useRef<HTMLElement>(null)
  const onChange = useCallback((d: Draft) => setDraft(d), [])
  const typed = draft.prompt.trim() !== '' || draft.options.some((o) => o.trim())
  useEffect(() => {
    if (typed || touched || reducedMotion()) return
    const t = window.setInterval(() => { if (!document.hidden && scrollY < innerHeight) setEx((e) => (e + 1) % EXAMPLES.length) }, 6500)
    return () => window.clearInterval(t)
  }, [typed, touched])

  const shown = useMemo<Draft>(() => {
    if (!typed) return EXAMPLES[ex]
    const o = draft.options.filter((x) => x.trim())
    return { prompt: draft.prompt || 'Your question', options: o.length >= 2 ? o : [...o, ...['…', '…']].slice(0, 2) }
  }, [typed, draft, ex])
  const key = shown.prompt + '|' + shown.options.join('|')
  const [settled, setSettled] = useState(shown)
  useEffect(() => { const t = window.setTimeout(() => setSettled(shown), typed ? 350 : 0); return () => window.clearTimeout(t) }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const count = innerWidth < 720 ? 360 : innerWidth < 1200 ? 700 : 1100
  const [sway, setSway] = useState<number[]>([])
  useEffect(() => setSway([]), [settled])
  const shares = useMemo(() => imagine(settled).map((v, i) => v + (sway[i] ?? 0)), [settled, sway])
  const pct = useMemo(() => split(100, shares), [shares])
  const former = useMemo<Former>(() => columns(shares, () => {
    const s = stage.current!.getBoundingClientRect(), h = hero.current!.getBoundingClientRect()
    return { x: s.left - h.left, y: s.top - h.top, w: s.width, h: s.height }
  }), [shares])

  return (
    <section className="hero" ref={hero}>
      <Crowd className="hero-crowd" former={former} count={count} interactive outline />
      <div className="wrap hero-grid">
        <div className="hero-copy">
          <h1 className="hero-title">Ask the room. <span>Watch it answer.</span></h1>
          <p className="lede">Type a question, share one link, and see every answer land live. Polls, quizzes, word clouds and Q&A for whoever you’ve got in front of you.</p>
          <Composer onChange={onChange} example={EXAMPLES[ex]} />
        </div>
        <div className="hero-stage">
          <p className="hero-q">{shown.prompt}</p>
          <div className="hero-floor" ref={stage} />
          <div className="hero-labels" style={{ gridTemplateColumns: `repeat(${settled.options.length}, 1fr)` }}>
            {settled.options.map((o, i) => (
              <button key={i} type="button" onClick={() => { setTouched(true); setSway((s) => settled.options.map((_, j) => (s[j] ?? 0) + (j === i ? 0.45 : 0))) }} aria-label={`Send people to “${o}”, now ${pct[i]}%`}>
                <b className="num">{pct[i]}%</b><span>{o}</span>
              </button>
            ))}
          </div>
          <p className="hero-note">A pretend crowd. Tap an answer to win them over.</p>
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ story: one crowd, six ways to answer */

const stageRect = (w: number, h: number): Rect => (w < 720 ? { x: 20, y: h * 0.1, w: w - 40, h: h * 0.8 } : { x: w * 0.06, y: h * 0.14, w: w * 0.88, h: h * 0.72 })
const word = (t: string, c: number, x: number, y: number, w: number, h: number): Former => spell(t, (W, H) => { const r = stageRect(W, H); return { x: r.x + r.w * x, y: r.y + r.h * y, w: r.w * w, h: r.h * h } }, [c])
const wordCloud = together([[word('curious', 0, 0, 0.36, 1, 0.42), 50], [word('calm', 3, 0.02, 0, 0.42, 0.3), 23], [word('brave', 1, 0.5, 0, 0.5, 0.3), 27]])
const STORY: { t: string; b: string; f: Former }[] = [
  { t: 'Polls that settle it', b: 'Pick one, or pick several. The result fills in as people tap, and the winner gets stamped when you close it.', f: columns([44, 27, 18, 11], stageRect) },
  { t: 'Quizzes with a podium', b: 'Set the right answer and a timer. Faster answers score more, and the leaderboard reshuffles after every question.', f: podium(stageRect) },
  { t: 'Scales that show the spread', b: 'Not just an average. See whether the room agrees, or is split down the middle.', f: columns([3, 5, 9, 14, 22, 26, 18, 10, 6, 3], stageRect, [2, 2, 2, 3, 3, 6, 6, 0, 0, 0], 0.12) },
  { t: 'Rankings, minus the shouting', b: 'Everyone puts the options in their own order. You get the group’s real priorities.', f: rows([42, 31, 19, 8], stageRect, [3, 0, 1, 4]) },
  { t: 'Word clouds that grow', b: 'Short answers, big picture. The more people say it, the bigger it gets. Hide anything you don’t want on screen.', f: wordCloud },
  { t: 'Questions from the back row', b: 'People ask, everyone upvotes, and the best question rises to the top. Approve them first if you’d rather.', f: spell('why?', stageRect, [3, 3, 3, 1]) },
]

function Story() {
  const [i, setI] = useState(0)
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const on = () => {
      const r = ref.current?.getBoundingClientRect()
      if (!r) return
      const p = -r.top / Math.max(1, r.height - innerHeight)
      setI(Math.max(0, Math.min(STORY.length - 1, Math.floor(p * STORY.length))))
    }
    on()
    window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])
  const go = (k: number) => {
    const r = ref.current!.getBoundingClientRect()
    window.scrollTo({ top: scrollY + r.top + ((k + 0.5) / STORY.length) * (r.height - innerHeight), behavior: reducedMotion() ? 'auto' : 'smooth' })
  }
  return (
    <section id="ways" className="story dark" data-night ref={ref} style={{ height: `${STORY.length * 75 + 100}vh` }}>
      <div className="story-pin">
        <div className="wrap story-grid">
          <div className="story-copy">
            <h2 className="h2">One crowd, six ways to answer</h2>
            <ol className="story-list">
              {STORY.map((s, k) => (
                <li key={s.t} className={k === i ? 'on' : ''}>
                  <button onClick={() => go(k)} aria-current={k === i ? 'step' : undefined}>{s.t}</button>
                  <p>{s.b}</p>
                </li>
              ))}
            </ol>
          </div>
          <div className="story-stage"><Crowd former={STORY[i].f} count={innerWidth < 720 ? 320 : 820} interactive /></div>
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ the real product */

function Screens() {
  return (
    <section id="screens" className="land-sec">
      <div className="wrap">
        <div className="sec-head">
          <h2 className="h1 reveal">Three screens, always in step.</h2>
          <p className="lede reveal">You run it from one, the room watches another, and everybody answers on their own phone.</p>
        </div>
        <div className="shots">
          <figure className="shot shot-present"><img src="/shots/present.webp" width="1600" height="900" loading="lazy" alt="The big screen showing live poll results filling up as votes arrive" /><figcaption><b>The big screen</b> Built to be read from the back row, with a QR code people can join from at any time.</figcaption></figure>
          <figure className="shot shot-phone"><img src="/shots/phone.webp" width="780" height="1560" loading="lazy" alt="A phone showing a quiz question with four answers" /><figcaption><b>Every phone</b> Scan, tap, done.</figcaption></figure>
          <figure className="shot shot-control"><img src="/shots/control.webp" width="1600" height="1000" loading="lazy" alt="The host’s control center with the running question, join code and audience questions" /><figcaption><b>Your control center</b> Launch, pause, reveal and move on. Audience questions sit alongside.</figcaption></figure>
        </div>
      </div>
    </section>
  )
}

function TemplateTeaser() {
  const pick = ['class', 'trivia', 'retro', 'feedback'].map((id) => TEMPLATES.find((t) => t.id === id)!)
  return (
    <section className="land-sec land-tpls">
      <div className="wrap">
        <div className="sec-head row-head">
          <h2 className="h1 reveal">Start from something good.</h2>
          <Link className="btn btn-ghost" to="/templates">See all {TEMPLATES.length} templates</Link>
        </div>
        <div className="tpl-grid">
          {pick.map((t) => <Link key={t.id} to={`/templates#${t.id}`} className="tpl" style={{ ['--c' as any]: t.color }}><strong className="h3">{t.title}</strong><span className="muted">{t.blurb}</span></Link>)}
        </div>
      </div>
    </section>
  )
}

function Facts() {
  const items = [
    ['Do people need an account to answer?', 'No. They open a link or type a six-letter code, and they’re in. They can stay anonymous.'],
    ['Do I need one to ask?', 'Not to start. Polls you make as a guest are kept for 30 days. Create a free account and they’re yours for as long as you want them.'],
    ['Can someone vote twice?', 'Each browser gets one vote per question, and double taps or bad Wi-Fi never count twice. Someone determined could use a second device, so don’t use Pollsy for formal elections.'],
    ['Can I put a poll on my own site?', 'Yes. Every room has an embed code, and a results page you can choose to share.'],
    ['Who sees the answers?', 'Polls are anonymous unless you turn names on. Quiz players show up on the leaderboard under a name they pick, or a nickname.'],
  ]
  return (
    <section className="land-sec facts">
      <div className="wrap facts-grid">
        <h2 className="h1 reveal">Good to know</h2>
        <div>{items.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}</div>
      </div>
    </section>
  )
}

const closingRect = (w: number, h: number): Rect => ({ x: w * 0.06, y: h * 0.12, w: w * 0.88, h: h * 0.8 })
const wide = spell('your people', closingRect, [0, 0, 0, 0, 0, GREY, GREY, GREY, GREY, GREY, GREY]), slim = spell('people', closingRect, [0])
const closing: Former = (n, w, h) => (w < 720 ? slim : wide)(n, w, h)

function Closing({ signedIn }: { signedIn: boolean }) {
  const [code, setCode] = useState('')
  const nav = useNavigate()
  const clean = code.replace(/[^a-z0-9]/gi, '').toUpperCase()
  const join = (e: FormEvent) => { e.preventDefault(); if (clean.length === 6) nav(`/j/${clean}`) }
  return (
    <section className="closing dark" data-night>
      <h2 className="sr-only">Your room. Your people.</h2>
      <Crowd className="closing-crowd" former={closing} count={innerWidth < 720 ? 420 : 1000} interactive />
      <div className="wrap closing-row">
        <Link className="btn btn-lime btn-hero" to={signedIn ? '/app' : '/signup'}>{signedIn ? 'Open your rooms' : 'Create your room'}</Link>
        <form className="closing-join" onSubmit={join}>
          <label htmlFor="close-code">Joining someone else’s?</label>
          <div className="row gap-8">
            <input id="close-code" className="input mono" placeholder="Room code" maxLength={7} autoComplete="off" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
            <button className="btn btn-ghost" disabled={clean.length !== 6}>Join room</button>
          </div>
        </form>
      </div>
    </section>
  )
}
