import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { World, type WorldMode } from '../lib/world'
import { reducedMotion } from '../lib/format'

/** How lively each part of the site is. Work screens get the liquid, not the toys. */
function modeFor(path: string): WorldMode | null {
  if (path.startsWith('/embed')) return null
  if (path === '/') return { shapes: 12, strength: 1 }
  if (path.startsWith('/app')) return { shapes: 0, strength: 0.62 }
  if (path.startsWith('/present')) return { shapes: 4, strength: 0.85 }
  if (path.startsWith('/j/')) return { shapes: 0, strength: 0.85 }
  if (/^\/(privacy|terms|results|reset)/.test(path)) return { shapes: 5, strength: 0.6 }
  return { shapes: 9, strength: 0.9 }
}

const BUSY = 'a,button,input,textarea,select,label,summary,form,[role=dialog],[data-solid],p,h1,h2,h3,li'

/** The living background behind every page. */
export default function Backdrop() {
  const { pathname } = useLocation()
  const cv = useRef<HTMLCanvasElement>(null)
  const world = useRef<World | null>(null)
  const mode = modeFor(pathname)
  const on = !!mode
  useEffect(() => {
    if (!on) return
    const w = World.make(cv.current!, reducedMotion())
    if (!w) return // no WebGL: the drifting CSS colours underneath stay
    world.current = w
    document.documentElement.classList.add('alive')
    const free = (e: PointerEvent) => !(e.target as HTMLElement).closest?.(BUSY)
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      w.move(e.clientX, e.clientY)
      const over = e.buttons === 0 && free(e) && !!w.hit(e.clientX, e.clientY)
      document.documentElement.classList.toggle('can-grab', over)
    }
    const down = (e: PointerEvent) => {
      if (!free(e)) return
      // Touch taps nudge things but never steal a scroll.
      if (w.press(e.clientX, e.clientY, e.pointerType !== 'touch')) { e.preventDefault(); document.documentElement.classList.add('grabbing') }
    }
    const up = (e: PointerEvent) => { w.release(); document.documentElement.classList.remove('grabbing'); if (e.pointerType === 'touch') w.move(-1e4, -1e4) }
    const size = () => w.resize()
    const vis = () => (document.hidden ? w.stop() : w.start())
    const lost = (e: Event) => { e.preventDefault(); w.stop(); document.documentElement.classList.remove('alive') }
    window.addEventListener('pointermove', move, { passive: true })
    window.addEventListener('pointerdown', down)
    window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up); window.addEventListener('blur', up as any)
    window.addEventListener('resize', size)
    document.addEventListener('visibilitychange', vis)
    const el = cv.current!
    el.addEventListener('webglcontextlost', lost)
    w.onGiveUp = () => { if (!sessionStorage.getItem('pollsy.world')) document.documentElement.classList.remove('alive'); else w.start() }
    w.start()
    return () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerdown', down)
      window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); window.removeEventListener('blur', up as any)
      window.removeEventListener('resize', size); document.removeEventListener('visibilitychange', vis)
      el.removeEventListener('webglcontextlost', lost)
      document.documentElement.classList.remove('alive', 'can-grab', 'grabbing')
      w.stop(); world.current = null
    }
  }, [on])
  useEffect(() => { if (mode) world.current?.setMode(mode) }, [pathname, on]) // eslint-disable-line react-hooks/exhaustive-deps
  return on ? <><div className="backdrop-css" aria-hidden="true" /><canvas ref={cv} className="backdrop" aria-hidden="true" /></> : null
}
