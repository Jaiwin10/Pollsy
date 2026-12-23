import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import QRCode from 'qrcode'
import type { ActStatus, PulseBucket } from '../lib/types'
import type { ConnState } from '../lib/live'

/* ------------------------------------------------------------------ brand */

export function Mark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="18" fill="var(--lime)" />
      <path d="M22 50V15h11a11.5 11.5 0 0 1 0 23H22" fill="none" stroke="var(--ink)" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="46.5" cy="47.5" r="5" fill="var(--coral)" />
    </svg>
  )
}

export function Wordmark({ to = '/' }: { to?: string }) {
  return (
    <Link to={to} className="wordmark" aria-label="Pollsy home">
      <Mark /> <span>Pollsy</span>
    </Link>
  )
}

/* ------------------------------------------------------------------ status */

const STATUS_TEXT: Record<string, string> = { live: 'Live', paused: 'Paused', closed: 'Closed', draft: 'Draft', ended: 'Ended' }

export function StatusChip({ status }: { status: ActStatus | 'ended' }) {
  const cls = status === 'ended' ? 'chip-closed' : `chip-${status}`
  return (
    <span className={`chip ${cls}`}>
      {status === 'live' && <span className="dot dot-live" />}
      {STATUS_TEXT[status]}
    </span>
  )
}

export function ConnBadge({ conn, degraded }: { conn: ConnState; degraded?: boolean }) {
  const map: Record<ConnState, [string, string]> = {
    live: ['Live sync', 'var(--lime)'],
    connecting: ['Connecting…', 'var(--fg-3)'],
    reconnecting: ['Reconnecting…', 'var(--butter)'],
    offline: ['Offline', 'var(--coral)'],
  }
  const [text, color] = degraded && conn === 'live' ? ['Catching up…', 'var(--butter)'] : map[conn]
  return (
    <span className="conn" role="status" aria-live="polite" title={conn === 'live' ? 'Updates arrive instantly' : 'Showing the latest saved state'}>
      <span className="conn-dot" style={{ background: color }} />
      {text}
    </span>
  )
}

/* ------------------------------------------------------------------ QR */

export function QR({ text, size = 220, dark = '#0e1220', light = '#ffffff' }: { text: string; size?: number; dark?: string; light?: string }) {
  const [svg, setSvg] = useState('')
  useEffect(() => {
    QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark, light } })
      .then(setSvg).catch(() => setSvg(''))
  }, [text, dark, light])
  return <div className="qr" style={{ width: size, height: size }} role="img" aria-label={`QR code for ${text}`} dangerouslySetInnerHTML={{ __html: svg }} />
}

/* ------------------------------------------------------------------ countdown */

export function Countdown({ left, total, big }: { left: number | null; total?: number; big?: boolean }) {
  if (left === null) return null
  const pct = total ? Math.max(0, Math.min(1, left / total)) : 1
  const urgent = left <= 5
  return (
    <div className={`countdown ${big ? 'big' : ''} ${urgent ? 'urgent' : ''}`} role="timer" aria-live="off" aria-label={left > 3599 ? `${Math.round(left / 3600)} hours left` : `${left} seconds left`}>
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle cx="22" cy="22" r="19" className="cd-track" />
        <circle cx="22" cy="22" r="19" className="cd-prog" style={{ strokeDashoffset: 119.4 * (1 - pct) }} />
      </svg>
      <span className="num">{left >= 86400 ? `${Math.round(left / 86400)}d` : left >= 3600 ? `${Math.round(left / 3600)}h` : left >= 60 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : left}</span>
    </div>
  )
}

/* ------------------------------------------------------------------ modal */

export function Modal({ open, onClose, title, children, labelledBy }: { open: boolean; onClose: () => void; title?: string; children: ReactNode; labelledBy?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const prev = document.activeElement as HTMLElement | null
    const t = window.setTimeout(() => ref.current?.querySelector<HTMLElement>('input, textarea, button:not([data-close])')?.focus(), 30)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'Tab' && ref.current) {
        const f = ref.current.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])')
        if (!f.length) return
        const first = f[0], last = f[f.length - 1]
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    }
    window.addEventListener('keydown', key)
    return () => { window.clearTimeout(t); window.removeEventListener('keydown', key); prev?.focus?.() }
  }, [open, onClose])
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby={labelledBy ?? 'modal-title'}
            initial={{ y: 30, scale: 0.96, opacity: 0 }} animate={{ y: 0, scale: 1, opacity: 1 }} exit={{ y: 20, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 380, damping: 32 }}>
            {title && <h2 id="modal-title" className="h3" style={{ marginBottom: 12 }}>{title}</h2>}
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export function Confirm({ open, title, body, confirm, danger, onConfirm, onClose, busy }: {
  open: boolean; title: string; body: ReactNode; confirm: string; danger?: boolean; busy?: boolean
  onConfirm: () => void; onClose: () => void
}) {
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <div className="muted" style={{ marginBottom: 24 }}>{body}</div>
      <div className="row gap-12" style={{ justifyContent: 'flex-end' }}>
        <button className="btn btn-ghost" data-close onClick={onClose}>Cancel</button>
        <button className={`btn ${danger ? 'btn-coral' : 'btn-lime'}`} onClick={onConfirm} disabled={busy}>{busy ? 'Working…' : confirm}</button>
      </div>
    </Modal>
  )
}

/* ------------------------------------------------------------------ pulse */

/** Live Pulse: a ribbon of real engagement events in 10-second buckets. */
export function PulseRibbon({ buckets, height = 72, live = false, span = 60 }: { buckets: PulseBucket[]; height?: number; live?: boolean; span?: number }) {
  const series = useMemo(() => {
    if (!buckets.length) return []
    const sorted = [...buckets].sort((a, b) => +new Date(a.t) - +new Date(b.t))
    const out: { t: number; v: number; r: number }[] = []
    const startAt = live ? Math.max(+new Date(sorted[0].t), Date.now() - span * 10000) : +new Date(sorted[0].t)
    const end = live ? Date.now() : +new Date(sorted[sorted.length - 1].t)
    const map = new Map(sorted.map((b) => [Math.floor(+new Date(b.t) / 10000), b]))
    for (let t = Math.floor(startAt / 10000); t <= Math.floor(end / 10000); t++) {
      const b = map.get(t)
      out.push({ t, v: (b?.votes ?? 0) + (b?.questions ?? 0) + (b?.joins ?? 0) * 0.5, r: b?.reactions ?? 0 })
    }
    const res = out.slice(-Math.max(span, 2))
    if (res.length === 1) return [{ t: res[0].t - 1, v: 0, r: 0 }, res[0], { t: res[0].t + 1, v: 0, r: 0 }]
    return res
  }, [buckets, live, span])
  if (series.length < 2) return <div className="pulse-empty faint" style={{ height }}>The pulse starts when people do.</div>
  const w = 600, h = height
  const max = Math.max(1, ...series.map((s) => s.v + s.r * 0.4))
  const pts = series.map((s, i) => [(i / (series.length - 1)) * w, h - ((s.v + s.r * 0.4) / max) * (h - 8) - 4])
  let d = `M ${pts[0][0]} ${pts[0][1]}`
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]
    const cx = (x0 + x1) / 2
    d += ` C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1}`
  }
  return (
    <svg className="pulse" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ height }} role="img" aria-label="Engagement over time">
      <defs>
        <linearGradient id="pulse-g" x1="0" x2="1">
          <stop offset="0" stopColor="var(--pulse-a)" />
          <stop offset="1" stopColor="var(--pulse-b)" />
        </linearGradient>
        <linearGradient id="pulse-f" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--pulse-b)" stopOpacity="0.22" />
          <stop offset="1" stopColor="var(--pulse-b)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d} L ${w} ${h} L 0 ${h} Z`} fill="url(#pulse-f)" />
      <path d={d} fill="none" stroke="url(#pulse-g)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
      {live && <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="4" fill="var(--pulse-b)" className="pulse-head" />}
    </svg>
  )
}

/* ------------------------------------------------------------------ reactions */

interface Floater { id: number; e: string; x: number; drift: number; dur: number; scale: number }

/** Reactions float up the screen with a little wobble, like bubbles. */
export function useFloaters(max = 40) {
  const [items, setItems] = useState<Floater[]>([])
  const push = (e: string, n = 1) => {
    const now = Date.now()
    const add: Floater[] = Array.from({ length: Math.min(n, 8) }, (_, i) => ({
      id: now + Math.random() + i, e, x: 6 + Math.random() * 88, drift: (Math.random() - 0.5) * 120,
      dur: 2.6 + Math.random() * 1.6, scale: 0.8 + Math.random() * 0.7,
    }))
    setItems((x) => [...x.slice(-max + add.length), ...add])
    window.setTimeout(() => setItems((x) => x.filter((f) => !add.includes(f))), 4400)
  }
  return { items, push }
}

export function FloatLayer({ items }: { items: Floater[] }) {
  return (
    <div className="floaters" aria-hidden="true">
      {items.map((f) => (
        <motion.span key={f.id} className="floater" style={{ left: `${f.x}%`, fontSize: `${2.2 * f.scale}rem` }}
          initial={{ y: 0, opacity: 0, x: 0 }} animate={{ y: '-85vh', opacity: [0, 1, 1, 0], x: [0, f.drift * 0.4, -f.drift * 0.3, f.drift] }}
          transition={{ duration: f.dur, ease: 'easeOut' }}>{f.e}</motion.span>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------ misc */

export function Empty({ title, body, action, art = 'drop' }: { title: string; body: ReactNode; action?: ReactNode; art?: 'drop' | 'room' }) {
  return (
    <div className="empty">
      <svg viewBox="0 0 120 120" className="empty-art" aria-hidden="true">
        {art === 'drop' ? (
          <>
            <path d="M60 14 C 60 14 28 52 28 74 a32 32 0 0 0 64 0 C 92 52 60 14 60 14 Z" fill="var(--lime)" />
            <circle cx="48" cy="76" r="6" fill="var(--ink)" /><circle cx="72" cy="76" r="6" fill="var(--ink)" />
            <path d="M50 92 q10 8 20 0" stroke="var(--ink)" strokeWidth="4" fill="none" strokeLinecap="round" />
          </>
        ) : (
          <>
            <rect x="14" y="30" width="92" height="64" rx="18" fill="var(--lavender)" />
            <rect x="26" y="44" width="40" height="8" rx="4" fill="var(--ink)" />
            <rect x="26" y="60" width="62" height="8" rx="4" fill="var(--ink)" opacity="0.4" />
            <circle cx="92" cy="30" r="14" fill="var(--coral)" />
          </>
        )}
      </svg>
      <h3 className="h3">{title}</h3>
      <p className="muted" style={{ maxWidth: 420, margin: '8px auto 20px' }}>{body}</p>
      {action}
    </div>
  )
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <span className="spinner" role="status" aria-label={label} />
}

export function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    // Not IntersectionObserver: Chromium measures the target's own clip-path,
    // so a fully clipped element never "intersects". Bounding boxes ignore it.
    let raf = 0
    const check = () => {
      raf = 0
      const limit = window.innerHeight * 0.92
      el.querySelectorAll('.reveal:not(.in), .reveal-img:not(.in)').forEach((n) => {
        const r = n.getBoundingClientRect()
        if (r.top < limit && r.bottom > 0) n.classList.add('in')
      })
    }
    const schedule = () => { if (!raf) raf = requestAnimationFrame(check) }
    check()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule) }
  }, [])
  return ref
}
