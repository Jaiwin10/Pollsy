import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useSpring, useTransform } from 'framer-motion'
import type { Activity, Results as R } from '../lib/types'
import { colorFor } from '../lib/format'
import { Icon } from './icons'

/* ------------------------------------------------------------------ numbers */

export function AnimatedNumber({ value, decimals = 0, suffix = '' }: { value: number; decimals?: number; suffix?: string }) {
  const spring = useSpring(value, { stiffness: 120, damping: 22 })
  const text = useTransform(spring, (v) => `${v.toFixed(decimals)}${suffix}`)
  useEffect(() => { spring.set(value) }, [value, spring])
  return <motion.span className="tnum">{text}</motion.span>
}

/* ------------------------------------------------------------------ vessel */

interface VesselProps {
  label: string
  pct: number
  count: number
  color: string
  orientation: 'vertical' | 'horizontal'
  leader?: boolean
  winner?: boolean
  size?: 'md' | 'xl'
  mine?: boolean
  verdict?: 'right' | 'wrong'
  index: number
}

/** One answer rendered as a glass vessel of liquid. Every rise drops a droplet in. */
export function Vessel({ label, pct, count, color, orientation, leader, winner, size = 'md', mine, verdict, index }: VesselProps) {
  const level = useSpring(pct, { stiffness: 70, damping: 16, mass: 0.9 })
  useEffect(() => { level.set(pct) }, [pct, level])
  const fill = useTransform(level, (v) => `${Math.max(0, Math.min(100, v))}%`)
  const [drops, setDrops] = useState<number[]>([])
  const prev = useRef(count)
  useEffect(() => {
    if (count > prev.current) {
      const n = Math.min(3, count - prev.current)
      const ids = Array.from({ length: n }, (_, i) => Date.now() + i)
      setDrops((d) => [...d.slice(-6), ...ids])
      window.setTimeout(() => setDrops((d) => d.filter((x) => !ids.includes(x))), 900)
    }
    prev.current = count
  }, [count])

  const vertical = orientation === 'vertical'
  return (
    <div className={`vessel ${orientation} ${size} ${leader ? 'leader' : ''} ${winner ? 'winner' : ''} ${verdict ?? ''}`} style={{ ['--c' as any]: color, ['--i' as any]: index }}>
      <div className="vessel-glass" role="img" aria-label={`${label}: ${count} (${pct.toFixed(0)}%)${verdict === 'right' ? ', right answer' : ''}`}>
        <motion.div className="vessel-liquid" style={vertical ? { height: fill } : { width: fill }}>
          <svg className="vessel-wave" viewBox="0 0 120 12" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 6 Q 15 0 30 6 T 60 6 T 90 6 T 120 6 V12 H0 Z" />
          </svg>
          <svg className="vessel-wave back" viewBox="0 0 120 12" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 6 Q 15 0 30 6 T 60 6 T 90 6 T 120 6 V12 H0 Z" />
          </svg>
        </motion.div>
        <AnimatePresence>
          {drops.map((d, i) => (
            <motion.span key={d} className="drop" aria-hidden="true"
              initial={vertical ? { y: -40, opacity: 0, x: (i % 3 - 1) * 14 } : { x: -30, opacity: 0, y: (i % 3 - 1) * 8 }}
              animate={vertical ? { y: 40, opacity: [0, 1, 1, 0] } : { x: 40, opacity: [0, 1, 1, 0] }}
              transition={{ duration: 0.75, ease: [0.5, 0, 0.75, 0] }} />
          ))}
        </AnimatePresence>
        <div className="vessel-pct num"><AnimatedNumber value={pct} suffix="%" /></div>
      </div>
      <div className="vessel-meta">
        <span className="vessel-label">{verdict === 'right' && <span className="right-mark"><Icon name="check" size={16} /></span>}{label}{mine && <span className="mine-tag">you</span>}</span>
        <span className="vessel-count mono"><AnimatedNumber value={count} /></span>
      </div>
      {winner && <span className="pick-sticker" aria-label="The room's pick">Room’s pick</span>}
    </div>
  )
}

/* ------------------------------------------------------------------ option results */

function OptionResults({ a, r, orientation, size, mine }: { a: Activity; r: R; orientation: 'vertical' | 'horizontal'; size: 'md' | 'xl'; mine?: string[] }) {
  const opts = r.options ?? []
  const max = Math.max(0, ...opts.map((o) => (a.kind === 'rank' ? o.points ?? 0 : o.count)))
  const closed = a.status === 'closed'
  const idx = (id: string) => (a.options ?? []).findIndex((o) => o.id === id)
  if (a.kind === 'rank') {
    const sorted = [...opts].sort((x, y) => (y.points ?? 0) - (x.points ?? 0))
    return (
      <ol className={`rank-list ${size}`}>
        {sorted.map((o, i) => (
          <motion.li key={o.id} layout transition={{ type: 'spring', stiffness: 260, damping: 28 }} className="rank-item" style={{ ['--c' as any]: colorFor(idx(o.id)) }}>
            <span className="rank-pos num">{i + 1}</span>
            <div className="rank-body">
              <div className="row between gap-12"><span className="rank-label">{o.label}</span>
                <span className="mono faint">{o.points ?? 0} pts · {o.firsts ?? 0}× #1</span></div>
              <div className="rank-bar"><motion.div className="rank-fill" animate={{ width: `${o.pct}%` }} transition={{ type: 'spring', stiffness: 80, damping: 18 }} /></div>
            </div>
            {closed && i === 0 && (o.points ?? 0) > 0 && <span className="pick-sticker inline">Room’s pick</span>}
          </motion.li>
        ))}
      </ol>
    )
  }
  const key = a.kind === 'quiz' && a.settings.correct?.length ? a.settings.correct : null
  return (
    <div className={`vessels ${orientation} n${opts.length}`}>
      {opts.map((o, i) => (
        <Vessel key={o.id + orientation} index={i} label={o.label} pct={o.pct} count={o.count} color={colorFor(idx(o.id))}
          orientation={orientation} size={size} leader={max > 0 && o.count === max}
          winner={a.kind !== 'quiz' && closed && max > 0 && o.count === max} verdict={key ? (key.includes(o.id) ? 'right' : 'wrong') : undefined} mine={mine?.includes(o.id)} />
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------ scale */

function ScaleResults({ a, r, size }: { a: Activity; r: R; size: 'md' | 'xl' }) {
  const s = r.scale!
  const peak = Math.max(1, ...s.buckets)
  const pos = s.max > s.min ? ((s.average - s.min) / (s.max - s.min)) * 100 : 0
  return (
    <div className={`scale-res ${size}`}>
      <div className="scale-avg">
        <span className="num scale-avg-n">{r.voters ? <AnimatedNumber value={s.average} decimals={1} /> : '–'}</span>
        <span className="faint mono">average of {s.min}–{s.max}</span>
      </div>
      <div className="scale-cols">
        {s.buckets.map((n, i) => (
          <div key={i} className="scale-col">
            <div className="scale-col-glass">
              <motion.div className="scale-col-fill" animate={{ height: `${(n / peak) * 100}%` }}
                transition={{ type: 'spring', stiffness: 90, damping: 18 }}
                style={{ background: `color-mix(in srgb, var(--lime) ${30 + (i / Math.max(1, s.buckets.length - 1)) * 70}%, var(--lavender))` }} />
            </div>
            <span className="mono scale-col-n">{n}</span>
            <span className="num scale-col-v">{s.min + i}</span>
          </div>
        ))}
      </div>
      <div className="scale-track">
        <span className="faint">{a.settings.minLabel || s.min}</span>
        <div className="scale-line"><motion.span className="scale-dot" animate={{ left: `${pos}%` }} transition={{ type: 'spring', stiffness: 90, damping: 16 }} /></div>
        <span className="faint">{a.settings.maxLabel || s.max}</span>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ word cloud */

interface Placed { word: string; count: number; x: number; y: number; size: number; color: string; rot: number }

function layoutCloud(words: { word: string; count: number }[], w: number, h: number, scale: number): Placed[] {
  if (!words.length) return []
  const max = words[0].count, min = words[words.length - 1].count
  const placed: (Placed & { bw: number; bh: number })[] = []
  words.forEach((wd, i) => {
    const t = max === min ? 1 : (wd.count - min) / (max - min)
    const size = (14 + t * 46) * scale
    // Syne 800 is a wide face: ~0.78em per character, plus breathing room.
    const bw = wd.word.length * size * 0.9 + 16, bh = size * 1.18
    for (let k = 0; k < 2400; k++) {
      const ang = k * 0.28, rad = 1.6 * k * scale * 0.3
      const x = w / 2 + Math.cos(ang) * rad * 1.5 - bw / 2
      const y = h / 2 + Math.sin(ang) * rad - bh / 2
      if (x < 0 || y < 0 || x + bw > w || y + bh > h) continue
      const hit = placed.some((p) => x < p.x + p.bw && x + bw > p.x && y < p.y + p.bh && y + bh > p.y)
      if (!hit) {
        placed.push({ word: wd.word, count: wd.count, x, y, size, bw, bh, color: `var(--t${i % 8})`, rot: 0 })
        break
      }
    }
  })
  return placed
}

function WordCloud({ r, size, onWord }: { r: R; size: 'md' | 'xl'; onWord?: (w: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [dim, setDim] = useState({ w: 600, h: 320 })
  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setDim({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const words = r.words ?? []
  const placed = useMemo(() => layoutCloud(words, dim.w, dim.h, size === 'xl' ? 1.7 : dim.w < 420 ? 0.75 : 1), [words, dim, size])
  return (
    <div className={`cloud ${size}`} ref={box}>
      {!words.length && <p className="cloud-empty faint">Words land here as people answer.</p>}
      <AnimatePresence>
        {placed.map((p) => (
          <motion.button key={p.word} type="button" className="cloud-word" tabIndex={onWord ? 0 : -1}
            onClick={onWord ? () => onWord(p.word) : undefined}
            title={onWord ? `Hide “${p.word}”` : `${p.count}`}
            initial={{ opacity: 0, scale: 0.3 }} animate={{ opacity: 1, scale: 1, left: p.x, top: p.y }} exit={{ opacity: 0, scale: 0.2 }}
            transition={{ type: 'spring', stiffness: 200, damping: 20 }}
            style={{ fontSize: p.size, color: p.color, cursor: onWord ? 'pointer' : 'default' }}>
            {p.word}
          </motion.button>
        ))}
      </AnimatePresence>
    </div>
  )
}

/* ------------------------------------------------------------------ switch */

export function ResultsView({ activity, results, size = 'md', orientation, mine, onHideWord }: {
  activity: Activity
  results: R | null
  size?: 'md' | 'xl'
  orientation?: 'vertical' | 'horizontal'
  mine?: string[]
  onHideWord?: (w: string) => void
}) {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.innerWidth < 640)
  useEffect(() => {
    const on = () => setNarrow(window.innerWidth < 640)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  if (!results) return null
  const orient = orientation ?? (narrow || (activity.options?.length ?? 0) > 5 ? 'horizontal' : 'vertical')
  switch (activity.kind) {
    case 'scale':
      return results.scale ? <ScaleResults a={activity} r={results} size={size} /> : null
    case 'words':
      return <WordCloud r={results} size={size} onWord={onHideWord} />
    default:
      return results.options ? <OptionResults a={activity} r={results} orientation={orient} size={size} mine={mine} /> : null
  }
}
