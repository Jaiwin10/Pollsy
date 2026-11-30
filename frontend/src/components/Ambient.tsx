import { useEffect, useRef } from 'react'

/*
  The ambient layer behind every screen: soft colour fields that flow slowly
  (with a couple of deep indigo/plum currents for a light–dark mix), faint
  contour lines drifting sideways, and minimal geometric figures that never
  stop moving. Everything animates `transform` only, so it runs on the
  compositor and costs almost nothing; reduced-motion visitors get it still.
*/

type Kind = 'ring' | 'dot' | 'squiggle' | 'plus' | 'square' | 'tri' | 'pill' | 'donut' | 'star' | 'half'

interface Fig { k: Kind; x: number; y: number; s: number; c: string; d: number; path: 'a' | 'b' | 'c'; spin?: number }

const FIGS: Fig[] = [
  { k: 'ring', x: 7, y: 16, s: 52, c: 'var(--cobalt)', d: 34, path: 'a' },
  { k: 'pill', x: 30, y: 28, s: 64, c: 'var(--lime)', d: 38, path: 'b', spin: 50 },
  { k: 'squiggle', x: 76, y: 14, s: 84, c: 'var(--ink)', d: 42, path: 'c' },
  { k: 'plus', x: 90, y: 58, s: 28, c: 'var(--coral)', d: 30, path: 'a', spin: 24 },
  { k: 'square', x: 54, y: 84, s: 40, c: 'var(--violet)', d: 40, path: 'b', spin: 36 },
  { k: 'tri', x: 64, y: 38, s: 34, c: 'var(--ink)', d: 46, path: 'c', spin: 60 },
  { k: 'donut', x: 93, y: 86, s: 46, c: 'var(--cobalt)', d: 44, path: 'a' },
  { k: 'star', x: 13, y: 52, s: 34, c: 'var(--coral)', d: 32, path: 'b', spin: 28 },
  { k: 'dot', x: 22, y: 76, s: 16, c: 'var(--coral)', d: 26, path: 'c' },
  { k: 'half', x: 40, y: 94, s: 50, c: 'var(--mint-d)', d: 48, path: 'a', spin: 70 },
  { k: 'dot', x: 71, y: 74, s: 11, c: 'var(--ink)', d: 24, path: 'b' },
  { k: 'ring', x: 46, y: 56, s: 24, c: 'var(--coral)', d: 29, path: 'a' },
  { k: 'plus', x: 58, y: 9, s: 20, c: 'var(--ink)', d: 27, path: 'c', spin: 30 },
  { k: 'squiggle', x: 3, y: 88, s: 64, c: 'var(--coral)', d: 39, path: 'b' },
  { k: 'square', x: 84, y: 34, s: 22, c: 'var(--lime-d)', d: 35, path: 'c', spin: 26 },
  { k: 'dot', x: 36, y: 64, s: 9, c: 'var(--cobalt)', d: 22, path: 'a' },
]

function Shape({ k, c }: { k: Kind; c: string }) {
  const stroke = { fill: 'none', stroke: c, strokeWidth: 9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  switch (k) {
    case 'ring': return <circle cx="50" cy="50" r="38" {...stroke} />
    case 'dot': return <circle cx="50" cy="50" r="48" fill={c} />
    case 'squiggle': return <path d="M6 50 Q 18 22 31 50 T 56 50 T 81 50 T 96 44" {...stroke} />
    case 'plus': return <path d="M50 12V88M12 50H88" {...stroke} strokeWidth={14} />
    case 'square': return <rect x="12" y="12" width="76" height="76" rx="20" {...stroke} />
    case 'tri': return <path d="M50 12 L88 84 H12 Z" {...stroke} />
    case 'pill': return <rect x="4" y="30" width="92" height="40" rx="20" fill={c} stroke="var(--ink)" strokeWidth="4" />
    case 'donut': return <circle cx="50" cy="50" r="30" fill="none" stroke={c} strokeWidth="24" />
    case 'star': return <path d="M50 10V90M10 50H90M22 22L78 78M78 22L22 78" {...stroke} />
    case 'half': return <path d="M8 62 A42 42 0 0 1 92 62 Z" fill={c} />
  }
}

/** quiet: fewer, fainter figures for screens where reading comes first. */
export default function Ambient({ quiet = false }: { quiet?: boolean }) {
  return (
    <div className={`ambient ${quiet ? 'quiet' : ''}`} aria-hidden="true">
      <FlowField />
      <div className="amb-dots" />
      <div className="amb-figs">
        {FIGS.map((f, i) => (
          <span key={i} className={`amb-fig drift-${f.path} ${f.c === 'var(--ink)' ? 'inky' : ''}`}
            style={{ left: `${f.x}%`, top: `${f.y}%`, width: f.s, height: f.s, animationDuration: `${f.d}s`, animationDelay: `-${(i * 7) % f.d}s` }}>
            <svg viewBox="0 0 100 100" style={f.spin ? { animation: `amb-spin ${f.spin}s linear infinite${i % 2 ? ' reverse' : ''}` } : undefined}>
              <Shape k={f.k} c={f.c} />
            </svg>
          </span>
        ))}
      </div>
    </div>
  )
}

/*
  Colour fields + contour lines, drawn into one small canvas (about a third of
  the screen resolution) and stretched to full size. The fields are soft by
  nature, so the low resolution is invisible, and the browser composites a
  single layer instead of many overlapping translucent ones. ~30 fps is plenty
  for motion this slow.
*/
const FIELDS = [
  // colour, radius (share of the long side), base x/y, wander x/y, period s, phase
  { c: '184,164,255', a: 0.85, r: 0.62, x: 0.12, y: 0.1, wx: 0.16, wy: 0.12, p: 46, ph: 0 },
  { c: '127,211,255', a: 0.75, r: 0.6, x: 0.92, y: 0.28, wx: 0.18, wy: 0.14, p: 52, ph: 1.3 },
  { c: '95,227,180', a: 0.55, r: 0.58, x: 0.18, y: 0.92, wx: 0.2, wy: 0.1, p: 58, ph: 2.1 },
  { c: '255,176,150', a: 0.7, r: 0.56, x: 0.82, y: 0.95, wx: 0.14, wy: 0.12, p: 50, ph: 3.4 },
  { c: '212,255,58', a: 0.34, r: 0.36, x: 0.55, y: 0.3, wx: 0.2, wy: 0.14, p: 40, ph: 4.2 },
  { c: '43,42,92', a: 0.2, r: 0.42, x: 0.95, y: 0.92, wx: 0.12, wy: 0.1, p: 64, ph: 5.0 },
  { c: '91,42,110', a: 0.13, r: 0.34, x: 0.02, y: 0.62, wx: 0.08, wy: 0.14, p: 70, ph: 0.7 },
]

function FlowField() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!
    const g = c.getContext('2d', { alpha: false })
    if (!g) return
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const scale = 0.34
    let w = 0, h = 0
    const size = () => {
      w = Math.max(64, Math.round(innerWidth * scale))
      h = Math.max(64, Math.round(innerHeight * scale))
      c.width = w
      c.height = h
    }
    const draw = (t: number) => {
      const s = t / 1000
      const long = Math.max(w, h)
      g.globalCompositeOperation = 'source-over'
      g.fillStyle = '#eceff8'
      g.fillRect(0, 0, w, h)
      for (const f of FIELDS) {
        const k = (s / f.p) * Math.PI * 2 + f.ph
        const x = (f.x + Math.sin(k) * f.wx + Math.sin(k * 0.53 + 1) * f.wx * 0.4) * w
        const y = (f.y + Math.cos(k * 0.8) * f.wy + Math.sin(k * 1.7) * f.wy * 0.3) * h
        const r = f.r * long * (1 + Math.sin(k * 1.3) * 0.12)
        const grad = g.createRadialGradient(x, y, 0, x, y, r)
        grad.addColorStop(0, `rgba(${f.c},${f.a})`)
        grad.addColorStop(1, `rgba(${f.c},0)`)
        g.fillStyle = grad
        g.fillRect(0, 0, w, h)
      }
      // slow contour lines drifting sideways
      g.lineWidth = 0.7
      g.strokeStyle = 'rgba(19,17,28,0.07)'
      for (let i = 0; i < 4; i++) {
        const y0 = h * (0.2 + i * 0.2)
        const drift = ((s * 6 + i * 40) % (w * 2)) - w
        g.beginPath()
        for (let x = -10; x <= w + 10; x += 6) {
          const yy = y0 + Math.sin((x + drift) / (w * 0.22) + i) * h * 0.05 + Math.sin((x - drift * 0.6) / (w * 0.5)) * h * 0.03
          if (x === -10) g.moveTo(x, yy)
          else g.lineTo(x, yy)
        }
        g.stroke()
      }
    }
    size()
    draw(performance.now())
    if (still) return
    let raf = 0, last = 0
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop)
      if (t - last < 33) return // ~30 fps is plenty for drift this slow
      last = t
      draw(t)
    }
    raf = requestAnimationFrame(loop)
    const onResize = () => { size(); draw(performance.now()) }
    window.addEventListener('resize', onResize)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', onResize) }
  }, [])
  return <canvas ref={ref} className="amb-canvas" />
}
