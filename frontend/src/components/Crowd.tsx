import { useEffect, useRef } from 'react'
import { Crowd as Engine, mingle, type Former } from '../lib/crowd'
import { reducedMotion } from '../lib/format'

/** Canvas host for the crowd. Pass a new `former` to make everyone regroup. */
export default function Crowd({ former, count, interactive, wander, outline, you, run = true, className = '' }: {
  former: Former; count: number; interactive?: boolean; wander?: number; outline?: boolean; you?: boolean; className?: string
  /** false: stand still in formation, costing nothing per frame. */
  run?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const eng = useRef<Engine | null>(null)
  const first = useRef(true)
  const seen = useRef(false)
  const go = useRef(run)
  go.current = run
  useEffect(() => {
    const cv = ref.current!
    const e = new Engine(cv, { count, former, interactive, wander, outline, you, still: reducedMotion() })
    eng.current = e
    const size = () => { e.resize(cv.clientWidth, cv.clientHeight); if (!go.current) e.settle() }
    const sync = () => (seen.current && !document.hidden && go.current ? e.start() : e.stop())
    const ro = new ResizeObserver(size)
    ro.observe(cv)
    const io = new IntersectionObserver(([x]) => { seen.current = x.isIntersecting; sync() })
    io.observe(cv)
    const vis = sync
    document.addEventListener('visibilitychange', vis)
    const move = (p: PointerEvent) => { const r = cv.getBoundingClientRect(); e.pointer(p.clientX - r.left, p.clientY - r.top) }
    const leave = () => e.leave()
    const down = (p: PointerEvent) => {
      if ((p.target as HTMLElement).closest?.('form,a,button,[role=dialog]')) return
      const r = cv.getBoundingClientRect()
      if (p.clientY > r.top && p.clientY < r.bottom) e.blast(p.clientX - r.left, p.clientY - r.top)
    }
    if (interactive) { window.addEventListener('pointermove', move, { passive: true }); window.addEventListener('pointerdown', down, { passive: true }); document.addEventListener('pointerleave', leave) }
    void document.fonts?.ready.then(size) // words are sampled from the display font
    return () => {
      e.stop(); ro.disconnect(); io.disconnect()
      document.removeEventListener('visibilitychange', vis)
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerdown', down); document.removeEventListener('pointerleave', leave)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { if (first.current) { first.current = false; return } eng.current?.form(former); if (!go.current) eng.current?.settle() }, [former])
  useEffect(() => { eng.current?.setCount(count) }, [count])
  useEffect(() => {
    const e = eng.current
    if (!e) return
    if (run) { if (seen.current && !document.hidden) e.start() } else { e.stop(); e.settle() }
  }, [run])
  return <canvas ref={ref} className={`crowd ${className}`} aria-hidden="true" />
}

// A handful of people stand close and large; a full hall gets smaller.
const everywhere: Former = (n, w, h) => mingle((W, H) => ({ x: 28, y: 48, w: W - 56, h: H - 56 }), undefined, Math.max(15, Math.min(38, 46 - Math.sqrt(n) * 2.6)))(n, w, h)

/** One little person for each person who is really in the room. */
export function RoomCrowd({ online, you }: { online: number; you?: boolean }) {
  return <Crowd className="room-crowd" former={everywhere} count={Math.max(you ? 1 : 0, Math.min(400, online))} wander={26} you={you} />
}
