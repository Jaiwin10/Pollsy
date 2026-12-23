import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { CROWD_COLORS, GREY, mingle, type Former } from '../lib/crowd'
import { reducedMotion } from '../lib/format'
import Crowd from './Crowd'

export interface Slide { t: string; b: string; f: Former }

const loose = mingle((w, h) => ({ x: w * 0.06, y: h * 0.14, w: w * 0.88, h: h * 0.78 }), [GREY, 0, 1, 2, 3])
const mod = (a: number, n: number) => ((a % n) + n) % n

/** One card's crowd: when its card reaches the front, everyone breaks up and regroups. */
function Troupe({ f, front, near }: { f: Former; front: boolean; near: boolean }) {
  const [former, setFormer] = useState<Former>(() => f)
  useEffect(() => {
    if (!front || reducedMotion()) return
    setFormer(() => loose)
    const t = window.setTimeout(() => setFormer(() => f), 420)
    return () => { window.clearTimeout(t); setFormer(() => f) }
  }, [front, f])
  return <Crowd former={former} count={innerWidth < 720 ? 240 : 420} run={front || (near && former !== f)} />
}

/**
 * A ring of cards. With a mouse, moving left or right of centre spins it that
 * way and the middle lets it settle on a card. Drag, swipe, arrow keys and the
 * buttons work too. It never holds up the page.
 */
export default function Carousel({ items }: { items: Slide[] }) {
  const n = items.length, step = 360 / n
  const [front, setFront] = useState(0)
  const ring = useRef<HTMLDivElement>(null)
  const spin = useRef<HTMLDivElement>(null)
  // angle: where the ring is; goal: a card we were asked for; steer: -1..1 from the cursor
  const s = useRef({ angle: 0, vel: 0, goal: null as number | null, steer: 0, tilt: 0, tiltTo: 0, drag: null as null | { x: number; a: number; moved: number }, idle: 0, used: false })

  useEffect(() => {
    const el = ring.current!, still = reducedMotion()
    let raf = 0, last = 0, shown = 0
    const cards = Array.from(spin.current!.children) as HTMLElement[]
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      const dt = Math.min(0.04, (now - (last || now)) / 1000), q = s.current
      last = now
      if (!q.drag) {
        if (q.goal !== null) {
          q.vel += ((q.goal - q.angle) * 9 - q.vel) * Math.min(1, dt * 9)
          if (Math.abs(q.goal - q.angle) < 0.05 && Math.abs(q.vel) < 1) { q.angle = q.goal; q.goal = null; q.vel = 0 }
        } else if (q.steer) {
          q.vel += (-q.steer * 105 - q.vel) * Math.min(1, dt * 5)
        } else {
          // Coast, then come to rest facing the nearest card.
          const rest = Math.round((q.angle + q.vel * 0.22) / step) * step
          q.vel += ((rest - q.angle) * 6 - q.vel) * Math.min(1, dt * 5)
        }
        if (!q.used && !still) { q.idle += dt; if (q.idle > 4.5) { q.idle = 0; q.goal = Math.round(q.angle / step) * step - step } } // a nudge, so it's clear it turns
        q.angle += q.vel * dt
      }
      q.tilt += (q.tiltTo - q.tilt) * Math.min(1, dt * 5)
      spin.current!.style.transform = `translateZ(calc(var(--w) * -1.04)) rotateX(${q.tilt.toFixed(2)}deg) rotateY(${q.angle.toFixed(2)}deg)`
      cards.forEach((c, i) => { const off = Math.abs(mod(q.angle + i * step + 180, 360) - 180); c.style.setProperty('--shade', Math.min(0.62, off / 105).toFixed(2)) })
      const f = mod(-Math.round(q.angle / step), n)
      if (f !== shown) { shown = f; setFront(f) }
    }
    const io = new IntersectionObserver(([e]) => { cancelAnimationFrame(raf); last = 0; if (e.isIntersecting) raf = requestAnimationFrame(loop) })
    io.observe(el)
    return () => { cancelAnimationFrame(raf); io.disconnect() }
  }, [n, step])

  const turn = (d: number) => { const q = s.current; q.used = true; q.steer = 0; q.goal = Math.round((q.goal ?? q.angle) / step) * step - d * step }
  const show = (i: number) => {
    const q = s.current, now = mod(-Math.round(q.angle / step), n)
    let d = mod(i - now, n); if (d > n / 2) d -= n // the short way round
    if (d) { q.goal = null; turn(d) }
  }
  const down = (e: PointerEvent) => {
    if (e.button) return
    const q = s.current
    q.used = true; q.goal = null; q.vel = 0; q.steer = 0
    q.drag = { x: e.clientX, a: q.angle, moved: 0 }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: PointerEvent) => {
    const q = s.current, r = ring.current!.getBoundingClientRect()
    if (q.drag) {
      const a = q.drag.a + (e.clientX - q.drag.x) * 0.24
      q.vel = q.vel * 0.6 + (a - q.angle) * 60 * 0.4
      q.drag.moved = Math.max(q.drag.moved, Math.abs(e.clientX - q.drag.x))
      q.angle = a
      return
    }
    if (e.pointerType === 'touch') return
    q.used = true
    const x = ((e.clientX - r.left) / r.width) * 2 - 1, y = ((e.clientY - r.top) / r.height) * 2 - 1
    const edge = Math.max(0, (Math.abs(x) - 0.26) / 0.74) // the middle quarter is for reading
    const steer = Math.sign(x) * Math.pow(edge, 1.25)
    if (steer && q.goal !== null && Math.abs(e.movementX) < 2) return // let a click finish
    q.steer = steer
    if (steer) q.goal = null
    q.tiltTo = -y * 5
  }
  const up = (e: PointerEvent) => {
    const q = s.current, d = q.drag
    q.drag = null
    q.vel = Math.max(-190, Math.min(190, q.vel))
    if (d && d.moved < 6) { // a tap: bring the card you tapped to the front
      const r = ring.current!.getBoundingClientRect(), x = (e.clientX - r.left - r.width / 2) / spin.current!.offsetWidth
      if (Math.abs(x) > 0.52) turn(Math.sign(x))
    }
  }
  const leave = () => { const q = s.current; q.steer = 0; q.tiltTo = 0 }
  const key = (e: KeyboardEvent) => { if (e.key === 'ArrowRight') { e.preventDefault(); turn(1) } if (e.key === 'ArrowLeft') { e.preventDefault(); turn(-1) } }

  return (
    <section id="ways" className="story dark" data-night aria-roledescription="carousel" aria-label="One crowd, six ways to answer">
      <div className="wrap story-head">
        <h2 className="h1">One crowd, six ways to answer</h2>
        <div className="row gap-8 hide-sm">
          <button className="btn btn-ghost" onClick={() => turn(-1)}>← Previous</button>
          <button className="btn btn-ghost" onClick={() => turn(1)}>Next →</button>
        </div>
      </div>
      <div className="ring" ref={ring} data-solid tabIndex={0} role="group" aria-label="Use the left and right arrow keys to turn"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { s.current.drag = null }} onPointerLeave={leave} onKeyDown={key}>
        <div className="ring-spin" ref={spin}>
          {items.map((it, i) => {
            const gap = Math.min(mod(i - front, n), mod(front - i, n))
            return (
              <article key={it.t} className="ring-card" aria-hidden={i !== front} style={{ ['--c' as any]: CROWD_COLORS[i], transform: `rotateY(${i * step}deg) translateZ(calc(var(--w) * 1.04))` }}>
                <div className="ring-face">
                  <div className="ring-crowd"><Troupe f={it.f} front={i === front} near={gap === 1} /></div>
                  <div className="ring-text"><h3>{it.t}</h3><p>{it.b}</p></div>
                  <span className="ring-shade" />
                </div>
                <div className="ring-back" />
              </article>
            )
          })}
        </div>
      </div>
      <nav className="wrap ring-nav" aria-label="Ways to answer">
        {items.map((it, i) => <button key={it.t} aria-label={it.t} aria-current={i === front ? 'true' : undefined} onClick={() => show(i)}>{it.t}</button>)}
      </nav>
      <p className="hint ring-hint"><span className="hide-sm">Move your cursor left or right to spin it, or drag.</span><span className="show-sm">Swipe to spin it.</span></p>
      <p className="sr-only" aria-live="polite">{items[front].t}. {items[front].b}</p>
    </section>
  )
}
