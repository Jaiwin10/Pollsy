import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { createFluid, type FluidHandle } from './fluid'
import { reducedMotion } from '../lib/format'

/*
  The opening. A cream "membrane" carries the welcome line. Moving the pointer
  stirs a real fluid simulation whose dye eats holes in the membrane, so the
  living product underneath (the actual landing page, not a picture of it)
  shows through and the type ripples around your cursor. Holding down pours:
  the opening floods outward and the page takes over.

  Never a wall: Skip and Enter work from the first frame, a room code can be
  typed straight away, Esc skips, Enter pours, and reduced-motion or no-WebGL
  visitors get a calm static version.
*/

interface Props { onDone: () => void }

const LINES_WIDE = ['Welcome to a', 'better way to bring', 'people together.']
const LINES_TALL = ['Welcome', 'to a better', 'way to bring', 'people', 'together.']

function drawWelcome(c: HTMLCanvasElement, w: number, h: number, dpr: number) {
  c.width = Math.floor(w * dpr)
  c.height = Math.floor(h * dpr)
  const g = c.getContext('2d')!
  g.scale(dpr, dpr)
  g.fillStyle = '#0d0c14'
  g.fillRect(0, 0, w, h)
  // faint editorial grid
  g.strokeStyle = 'rgba(243,237,224,0.07)'
  g.lineWidth = 1
  const step = Math.max(48, Math.round(w / 16))
  for (let x = step; x < w; x += step) { g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, h); g.stroke() }

  const tall = w / h < 0.9
  const lines = tall ? LINES_TALL : LINES_WIDE
  const pad = Math.max(18, w * 0.045)
  let size = tall ? w * 0.15 : Math.min(w * 0.088, h * 0.2)
  g.font = `800 ${size}px "Syne Variable", Syne, sans-serif`
  const widest = Math.max(...lines.map((l) => g.measureText(l).width))
  if (widest > w - pad * 2) size *= (w - pad * 2) / widest
  g.font = `800 ${size}px "Syne Variable", Syne, sans-serif`
  const lh = size * 0.9
  const blockH = lh * lines.length
  let y = Math.max(pad + size, (h - blockH) / 2 + size * 0.78)
  g.textBaseline = 'alphabetic'
  ;(g as any).letterSpacing = `${-size * 0.045}px`
  lines.forEach((line, i) => {
    const last = i === lines.length - 1
    if (last) {
      const word = 'together.'
      const before = line.slice(0, line.length - word.length)
      g.fillStyle = '#f3ede0'
      g.fillText(before, pad, y)
      const bw = g.measureText(before).width
      g.fillStyle = '#ff5c39'
      g.fillText(word, pad + bw, y)
    } else {
      g.fillStyle = '#f3ede0'
      g.fillText(line, pad, y)
    }
    y += lh
  })
  // stamp
  ;(g as any).letterSpacing = '0px'
  g.font = `600 ${Math.max(11, size * 0.11)}px "JetBrains Mono Variable", monospace`
  g.fillStyle = 'rgba(243,237,224,0.55)'
  g.fillText('POLLSY / LIVE ROOMS / Nº 001', pad, Math.max(pad + 70, (h - blockH) / 2 - size * 0.25))
}

export default function LiquidIntro({ onDone }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const fluid = useRef<FluidHandle | null>(null)
  const [mode, setMode] = useState<'fluid' | 'static'>('fluid')
  const [hold, setHold] = useState(0)
  const [leaving, setLeaving] = useState(false)
  const [touched, setTouched] = useState(false)
  const [code, setCode] = useState('')
  const finishing = useRef(false)
  const nav = useNavigate()

  const finish = () => {
    if (finishing.current) return
    finishing.current = true
    const f = fluid.current
    if (!f) { setLeaving(true); window.setTimeout(onDone, 450); return }
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 1100)
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
      f.setFlood(e)
      if (t < 1) requestAnimationFrame(tick)
      else { setLeaving(true); window.setTimeout(onDone, 380) }
    }
    requestAnimationFrame(tick)
  }

  useEffect(() => {
    const el = canvas.current!
    if (reducedMotion()) { setMode('static'); return }
    const f = createFluid(el)
    if (!f) { setMode('static'); return }
    fluid.current = f
    let alive = true
    const paint = () => {
      const off = document.createElement('canvas')
      drawWelcome(off, el.clientWidth, el.clientHeight, Math.min(window.devicePixelRatio || 1, 2))
      f.setWelcome(off)
    }
    document.fonts.load('800 100px "Syne Variable"').catch(() => undefined).finally(() => alive && paint())
    paint()

    // A ghost hand stirs for a moment so it's obvious the surface is alive.
    let ghost = 0
    const t0 = performance.now()
    let prev = { x: 0.2, y: 0.35 }
    const ghostLoop = (now: number) => {
      if (!alive || interacted) return
      const t = (now - t0) / 1000
      if (t > 3.2) return
      const x = 0.18 + 0.64 * (t / 3.2), y = 0.42 + Math.sin(t * 2.6) * 0.16
      f.splat(x, y, (x - prev.x) * 2600, (y - prev.y) * 2600, 0.38, 0.0014)
      prev = { x, y }
      ghost = requestAnimationFrame(ghostLoop)
    }
    let interacted = false
    ghost = requestAnimationFrame(ghostLoop)

    let last: { x: number; y: number; t: number } | null = null
    let down = false
    let holdStart = 0
    let pos = { x: 0.5, y: 0.5 }
    const toUv = (e: PointerEvent) => {
      const r = el.getBoundingClientRect()
      return { x: (e.clientX - r.left) / r.width, y: 1 - (e.clientY - r.top) / r.height }
    }
    const move = (e: PointerEvent) => {
      if (!interacted) { interacted = true; cancelAnimationFrame(ghost); setTouched(true) }
      const p = toUv(e)
      pos = p
      const now = performance.now()
      if (last) {
        const dt = Math.max(8, now - last.t)
        const dx = (p.x - last.x) * 1000 / dt, dy = (p.y - last.y) * 1000 / dt
        const speed = Math.min(1, Math.hypot(dx, dy) / 4)
        f.splat(p.x, p.y, dx * 9, dy * 9, 0.32 + speed * 1.1, 0.0014 + speed * 0.003)
      }
      last = { x: p.x, y: p.y, t: now }
    }
    const pdown = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest('[data-intro-ui]')) return
      down = true
      holdStart = performance.now()
      pos = toUv(e)
      if (!interacted) { interacted = true; cancelAnimationFrame(ghost); setTouched(true) }
    }
    const pup = () => { down = false; setHold(0) }
    let holdRaf = 0
    const holdLoop = () => {
      if (down && !finishing.current) {
        const p = Math.min(1, (performance.now() - holdStart) / 1100)
        setHold(p)
        const a = Math.random() * Math.PI * 2
        f.splat(pos.x, pos.y, Math.cos(a) * 260, Math.sin(a) * 260, 0.55, 0.003 + p * 0.03)
        if (p >= 1) { down = false; finish() }
      }
      holdRaf = requestAnimationFrame(holdLoop)
    }
    holdRaf = requestAnimationFrame(holdLoop)
    const cov = window.setInterval(() => {
      if (!finishing.current && f.coverage() > 0.52) finish()
    }, 450)
    const onResize = () => { f.resize(); paint() }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerdown', pdown)
    window.addEventListener('pointerup', pup)
    window.addEventListener('pointercancel', pup)
    window.addEventListener('resize', onResize)
    return () => {
      alive = false
      cancelAnimationFrame(ghost)
      cancelAnimationFrame(holdRaf)
      window.clearInterval(cov)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerdown', pdown)
      window.removeEventListener('pointerup', pup)
      window.removeEventListener('pointercancel', pup)
      window.removeEventListener('resize', onResize)
      f.destroy()
      fluid.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return
      if (e.key === 'Escape') { finishing.current = true; setLeaving(true); window.setTimeout(onDone, 300) }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        const f = fluid.current
        if (f) for (let i = 0; i < 10; i++) f.splat(0.5, 0.5, Math.cos(i) * 600, Math.sin(i) * 600, 1.2, 0.02)
        finish()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const join = (e: FormEvent) => {
    e.preventDefault()
    const c = code.replace(/[^a-z0-9]/gi, '').toUpperCase()
    if (c.length === 6) { onDone(); nav(`/j/${c}`) }
  }

  return (
    <div className={`intro ${leaving ? 'intro-leave' : ''} ${mode}`} role="dialog" aria-label="Welcome to Pollsy">
      <h1 className="sr-only">Welcome to a better way to bring people together.</h1>
      {mode === 'fluid' ? (
        <canvas ref={canvas} className="intro-canvas" aria-hidden="true" />
      ) : (
        <div className="intro-static" aria-hidden="true">
          <span className="eyebrow">Pollsy / Live rooms / Nº 001</span>
          <p className="display">Welcome to a better way to bring people <span className="coral">together.</span></p>
        </div>
      )}
      <div className="intro-top" data-intro-ui>
        <span className="intro-mark">Pollsy<span>.</span></span>
        <button className="btn btn-paper btn-sm" onClick={() => { finishing.current = true; setLeaving(true); window.setTimeout(onDone, 300) }}>
          Skip intro <span aria-hidden>→</span>
        </button>
      </div>
      <div className="intro-bottom" data-intro-ui>
        {mode === 'fluid' ? (
          <div className={`intro-hint ${touched ? 'touched' : ''}`}>
            <svg viewBox="0 0 36 36" className="hold-ring" aria-hidden="true">
              <circle cx="18" cy="18" r="15" />
              <circle cx="18" cy="18" r="15" className="prog" style={{ strokeDashoffset: 94.2 * (1 - hold) }} />
            </svg>
            <span><b>Move</b> to stir · <b>hold</b> to pour in · <span className="kbd">Enter</span></span>
          </div>
        ) : (
          <button className="btn btn-lime btn-lg" onClick={finish}>Come on in <span aria-hidden>→</span></button>
        )}
        <form className="intro-join" onSubmit={join}>
          <label htmlFor="intro-code" className="sr-only">Room code</label>
          <input id="intro-code" className="input mono" placeholder="Got a code?" maxLength={7} autoComplete="off"
            value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          <button className="btn btn-coral" disabled={code.replace(/[^a-z0-9]/gi, '').length !== 6}>Join</button>
        </form>
      </div>
    </div>
  )
}
