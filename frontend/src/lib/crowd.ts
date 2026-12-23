/*
  The crowd: Pollsy's signature. Hundreds of tiny people who mill about, then
  run into formation: bars, a podium, a ranking, a word. One 2D canvas, sprites
  instead of paths, no per-frame allocation.
*/

export interface Formation {
  /** People per colour, positioned in CSS pixels. */
  x: Float32Array
  y: Float32Array
  c: Uint8Array
  /** Person height in CSS pixels. */
  size: number
}
export type Former = (n: number, w: number, h: number) => Formation
export interface Rect { x: number; y: number; w: number; h: number }

export const CROWD_COLORS = ['#d4ff3a', '#ff5c39', '#b8a4ff', '#7fd3ff', '#ffd84d', '#ff8ad8', '#5fe3b4', '#3a5bff', '#aab3cc', '#0e1220']
export const GREY = 8

/* ------------------------------------------------------------------ formations */

const alloc = (n: number, size: number): Formation => ({ x: new Float32Array(n), y: new Float32Array(n), c: new Uint8Array(n), size })

/** Split n people by share so the parts always add up to n. */
export function split(n: number, shares: number[]): number[] {
  const total = shares.reduce((a, b) => a + b, 0) || 1
  const raw = shares.map((s) => (s / total) * n)
  const out = raw.map(Math.floor)
  let left = n - out.reduce((a, b) => a + b, 0)
  raw.map((r, i) => [r - out[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { out[i]++; left-- } })
  return out
}

/** Stand people in packed blocks. up: blocks grow from the floor; otherwise from the left. */
function blocks(n: number, counts: number[], boxes: Rect[], up: boolean, colors: number[]): Formation {
  // One spacing for everyone, set by the fullest block, so area always equals people.
  let sp = 40
  counts.forEach((k, i) => { if (k) sp = Math.min(sp, Math.sqrt((boxes[i].w * boxes[i].h) / k)) })
  sp = Math.max(4, Math.min(24, sp * 0.97))
  // Whole people per row waste a little width: shrink until the fullest block fits.
  const long = (i: number) => Math.ceil(counts[i] / Math.max(1, Math.floor((up ? boxes[i].w : boxes[i].h) / sp))) * sp
  while (sp > 3 && counts.some((k, i) => k > 0 && long(i) > (up ? boxes[i].h : boxes[i].w))) sp *= 0.97
  const f = alloc(n, sp * 1.12)
  let p = 0
  counts.forEach((k, i) => {
    const b = boxes[i]
    const per = Math.max(1, Math.floor((up ? b.w : b.h) / sp))
    const cell = (up ? b.w : b.h) / per
    for (let j = 0; j < k && p < n; j++, p++) {
      const row = Math.floor(j / per), col = j % per
      const jitter = (((j * 7919) % 13) / 13 - 0.5) * sp * 0.22
      const across = (col + 0.5) * cell + jitter + (row % 2 ? sp * 0.16 : -sp * 0.16)
      f.x[p] = up ? b.x + across : b.x + (row + 0.5) * sp
      f.y[p] = up ? b.y + b.h - row * sp : b.y + across + sp * 0.4
      f.c[p] = colors[i % colors.length]
    }
  })
  return f
}

export const columns = (shares: number[], at: (w: number, h: number) => Rect, colors = [0, 1, 2, 3, 4, 5], gap = 0.16): Former => (n, w, h) => {
  const r = at(w, h), cw = r.w / shares.length
  return blocks(n, split(n, shares), shares.map((_, i) => ({ x: r.x + i * cw + (cw * gap) / 2, y: r.y, w: cw * (1 - gap), h: r.h })), true, colors)
}

export const rows = (shares: number[], at: (w: number, h: number) => Rect, colors = [0, 1, 2, 3]): Former => (n, w, h) => {
  const r = at(w, h), rh = r.h / shares.length
  return blocks(n, split(n, shares), shares.map((_, i) => ({ x: r.x, y: r.y + i * rh + rh * 0.12, w: r.w, h: rh * 0.76 })), false, colors)
}

/** Three steps with an audience of grey people in front. */
export const podium = (at: (w: number, h: number) => Rect): Former => (n, w, h) => {
  const r = at(w, h), sw = Math.min(r.w / 3.3, 190), cx = r.x + r.w / 2
  // Left to right: second, first, third.
  const order = [0.6, 0.84, 0.4].map((t, i) => ({ x: cx + (i - 1.5) * sw + 3, y: r.y + r.h * (0.88 - t), w: sw - 6, h: r.h * t }))
  const crowd = { x: r.x, y: r.y + r.h * 0.92, w: r.w, h: r.h * 0.08 }
  const area = order.reduce((a, b) => a + b.w * b.h, 0)
  const k = split(n, [...order.map((b) => (b.w * b.h) / area), 0.12])
  return blocks(n, k, [...order, crowd], true, [2, 0, 1, GREY])
}

interface Glyphs { pts: number[]; letter: number[]; top: number; bottom: number }
const wordCache = new Map<string, Glyphs>()

/** Sample a word from the display font: points as a fraction of its width. */
function glyphs(text: string): Glyphs {
  const hit = wordCache.get(text)
  if (hit) return hit
  const out: Glyphs = { pts: [], letter: [], top: 1, bottom: 0 }
  const c = document.createElement('canvas')
  const g = c.getContext('2d', { willReadFrequently: true })
  if (!g) return out
  const font = '800 200px "Funnel Display Variable", system-ui'
  g.font = font
  const ends = Array.from(text, (_, i) => 20 + g.measureText(text.slice(0, i + 1)).width)
  c.width = Math.ceil(ends[ends.length - 1]) + 20
  c.height = 260
  g.font = font
  g.textBaseline = 'middle'
  g.fillText(text, 20, 135)
  const d = g.getImageData(0, 0, c.width, c.height).data
  for (let y = 0; y < c.height; y += 5) for (let x = 0; x < c.width; x += 5) {
    if (d[(y * c.width + x) * 4 + 3] < 128) continue
    out.pts.push(x / c.width, y / c.width)
    out.letter.push(ends.findIndex((e) => x < e))
    out.top = Math.min(out.top, y / c.width); out.bottom = Math.max(out.bottom, y / c.width)
  }
  // Until the web font has loaded the shape is a fallback: don't keep it.
  if (document.fonts?.check?.(font)) wordCache.set(text, out)
  return out
}

/** People spell a word. colors: one per letter, repeating (or one for all). */
export const spell = (text: string, at: (w: number, h: number) => Rect, colors = [7, 1, 2, 6]): Former => (n, w, h) => {
  const r = at(w, h), { pts, letter, top, bottom } = glyphs(text), m = letter.length
  const scale = Math.min(r.w, r.h / Math.max(0.05, bottom - top))
  const ox = r.x + (r.w - scale) / 2, oy = r.y + r.h / 2 - ((top + bottom) / 2) * scale
  const f = alloc(n, 10)
  // Person size follows from the ink each one has to cover.
  if (m) { const cell = scale * 5 / Math.max(1, (text.length * 110)); f.size = Math.max(6, Math.min(16, Math.sqrt((m * cell * cell) / n) * 1.5)) }
  for (let i = 0; i < n; i++) {
    if (!m) { f.x[i] = r.x + Math.random() * r.w; f.y[i] = r.y + Math.random() * r.h; continue }
    const k = Math.floor((i / n) * m)
    f.x[i] = ox + pts[k * 2] * scale
    f.y[i] = oy + pts[k * 2 + 1] * scale + f.size / 2
    f.c[i] = colors[letter[k] % colors.length]
  }
  return f
}

/** Several formations at once, each with its share of the people. */
export const together = (parts: [Former, number][]): Former => (n, w, h) => {
  const f = alloc(n, 0)
  let at = 0
  split(n, parts.map((p) => p[1])).forEach((k, i) => {
    const g = parts[i][0](k, w, h)
    f.x.set(g.x, at); f.y.set(g.y, at); f.c.set(g.c, at)
    f.size += (g.size * k) / Math.max(1, n)
    at += k
  })
  return f
}

/** Loosely spread over an area: a crowd before the question. */
export const mingle = (at: (w: number, h: number) => Rect, colors = [GREY, GREY, 0, 1, 2, 3], size = 13): Former => (n, w, h) => {
  const r = at(w, h), f = alloc(n, size)
  for (let i = 0; i < n; i++) { // golden-ratio scatter: even, never a grid
    f.x[i] = r.x + ((i * 0.7548776662) % 1) * r.w
    f.y[i] = r.y + ((i * 0.569840291) % 1) * r.h
    f.c[i] = colors[i % colors.length]
  }
  return f
}

/* ------------------------------------------------------------------ engine */

function sprite(color: string, outline: boolean): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = 40; c.height = 48
  const g = c.getContext('2d')
  if (!g) return c
  const body = () => {
    g.beginPath(); g.arc(20, 12, 9, 0, 7)
    g.moveTo(5, 46); g.lineTo(5, 38); g.arc(20, 38, 15, Math.PI, 0); g.lineTo(35, 46); g.closePath()
  }
  if (outline) { g.lineWidth = 4; g.strokeStyle = 'rgba(14,18,32,.5)'; g.lineJoin = 'round'; body(); g.stroke() }
  g.fillStyle = color; body(); g.fill()
  return c
}

export interface CrowdOpts { count: number; former: Former; interactive?: boolean; wander?: number; outline?: boolean; still?: boolean; hurry?: number; you?: boolean }

export class Crowd {
  private g: CanvasRenderingContext2D | null
  private w = 0
  private h = 0
  private dpr = 1
  private n = 0
  private x = new Float32Array(0); private y = new Float32Array(0)
  private vx = new Float32Array(0); private vy = new Float32Array(0)
  private wait = new Float32Array(0)
  private loose = new Float32Array(0)
  private f: Formation
  private size = 12
  private raf = 0
  private last = 0
  private t = 0
  private px = -1e4; private py = -1e4
  private pv = 0
  private sprites: HTMLCanvasElement[]
  private perm = new Uint32Array(0)

  constructor(private cv: HTMLCanvasElement, private o: CrowdOpts) {
    this.g = cv.getContext('2d')
    this.sprites = CROWD_COLORS.map((c) => sprite(c, !!o.outline))
    this.f = alloc(0, 12)
  }

  resize(w: number, h: number) {
    if (!w || !h) return
    const first = !this.w
    this.w = w; this.h = h
    this.dpr = Math.min(2, window.devicePixelRatio || 1)
    this.cv.width = w * this.dpr; this.cv.height = h * this.dpr
    if (first) this.setCount(this.o.count)
    this.form(this.o.former, first ? 1 : 0)
  }

  setCount(count: number) {
    const old = this.n
    this.o.count = count
    if (!this.w || count === old) return
    const grow = (a: Float32Array) => { const b = new Float32Array(count); b.set(a.subarray(0, Math.min(old, count))); return b }
    this.x = grow(this.x); this.y = grow(this.y); this.vx = grow(this.vx); this.vy = grow(this.vy); this.wait = grow(this.wait); this.loose = grow(this.loose)
    for (let i = old; i < count; i++) { // newcomers walk in from an edge
      const side = i % 3
      this.x[i] = side === 0 ? -20 - Math.random() * 80 : side === 1 ? this.w + 20 + Math.random() * 80 : Math.random() * this.w
      this.y[i] = side === 2 ? this.h + 20 + Math.random() * 60 : this.h * (0.3 + Math.random() * 0.7)
    }
    this.n = count
    // A fixed shuffle decides who goes where, so every regrouping criss-crosses.
    this.perm = Uint32Array.from({ length: count }, (_, i) => i)
    let s = 9301
    for (let i = count - 1; i > 0; i--) { s = (s * 16807) % 2147483647; const j = s % (i + 1); const t = this.perm[i]; this.perm[i] = this.perm[j]; this.perm[j] = t }
    if (this.o.you) { const k = this.perm.indexOf(0); if (k > 0) { this.perm[k] = this.perm[0]; this.perm[0] = 0 } }
    this.form(this.o.former, 0.2)
  }

  /** Send everyone to a new formation. spread: seconds over which people react. */
  form(former: Former, spread = 0.9) {
    this.o.former = former
    if (!this.w) return
    this.f = former(this.n, this.w, this.h)
    for (let i = 0; i < this.n; i++) this.wait[i] = Math.random() * spread
    if (this.o.still) {
      for (let i = 0; i < this.n; i++) { this.x[i] = this.f.x[this.perm[i]]; this.y[i] = this.f.y[this.perm[i]] }
      this.size = this.f.size
      this.draw()
    }
  }

  /** Skip the running about: stand everyone in place and draw once. */
  settle() {
    if (!this.w) return
    for (let i = 0; i < this.n; i++) { const k = this.perm[i]; this.x[i] = this.f.x[k]; this.y[i] = this.f.y[k]; this.vx[i] = this.vy[i] = this.wait[i] = 0 }
    this.size = this.f.size
    this.draw()
  }

  pointer(x: number, y: number) { this.pv = Math.min(40, Math.hypot(x - this.px, y - this.py)); this.px = x; this.py = y }
  /** Everyone near (x, y) jumps out of the way. */
  blast(x: number, y: number, power = 1) {
    for (let i = 0; i < this.n; i++) {
      const dx = this.x[i] - x, dy = this.y[i] - y, d = Math.hypot(dx, dy) || 1
      if (d > 260) continue
      const f = (1 - d / 260) * 2600 * power
      this.vx[i] += (dx / d) * f; this.vy[i] += (dy / d) * f - f * 0.25
      this.wait[i] = Math.max(this.wait[i], 0.12 + (1 - d / 260) * 0.35)
      this.loose[i] = 1
    }
  }
  leave() { this.px = this.py = -1e4 }

  start() {
    if (this.raf || this.o.still) return
    this.last = performance.now()
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop)
      const dt = Math.min(0.034, (now - this.last) / 1000)
      this.last = now
      this.step(dt)
      this.draw()
    }
    this.raf = requestAnimationFrame(loop)
  }
  stop() { cancelAnimationFrame(this.raf); this.raf = 0 }

  private step(dt: number) {
    this.t += dt
    const { x, y, vx, vy, wait, f, perm } = this
    const max = (this.o.hurry ?? 1) * Math.max(520, this.w * 0.75), wander = this.o.wander ?? 0
    this.size += (f.size - this.size) * Math.min(1, dt * 5)
    const R = 86, R2 = R * R, ease = Math.min(1, dt * 7)
    for (let i = 0; i < this.n; i++) {
      if (wait[i] > 0) wait[i] -= dt
      const k = perm[i]
      let dx = 0, dy = 0
      if (wait[i] <= 0) {
        dx = f.x[k] - x[i]; dy = f.y[k] - y[i]
        if (wander) { dx += Math.sin(this.t * 0.5 + i * 1.7) * wander; dy += Math.cos(this.t * 0.37 + i * 2.3) * wander * 0.6 }
      }
      let sx = dx * 4.2, sy = dy * 4.2
      const sp = Math.hypot(sx, sy), lim = max * (0.7 + ((i * 37) % 60) / 100)
      if (sp > lim) { sx *= lim / sp; sy *= lim / sp }
      if (this.o.interactive) {
        const qx = x[i] - this.px, qy = y[i] - this.py, q = qx * qx + qy * qy
        if (q < R2 && q > 0.01) { const d = Math.sqrt(q), push = (1 - d / R) * (260 + this.pv * 26); sx += (qx / d) * push; sy += (qy / d) * push }
      }
      // Blown away: fly for a moment before getting your footing back.
      const e = this.loose[i] > 0 ? ease * 0.35 : ease
      if (this.loose[i] > 0) this.loose[i] -= dt * 2
      vx[i] += (sx - vx[i]) * e; vy[i] += (sy - vy[i]) * e
      x[i] += vx[i] * dt; y[i] += vy[i] * dt
    }
    this.pv *= 0.9
  }

  private draw() {
    const g = this.g
    if (!g) return
    const { x, y, vx, vy, f, perm, size: s } = this
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    g.clearRect(0, 0, this.w, this.h)
    const w = s * (40 / 48)
    for (let i = 0; i < this.n; i++) {
      const run = Math.min(1, (Math.abs(vx[i]) + Math.abs(vy[i])) / 160)
      const hop = run > 0.05 ? Math.abs(Math.sin(this.t * 13 + i)) * s * 0.28 * run : 0
      g.drawImage(this.sprites[f.c[perm[i]] ?? 0], x[i] - w / 2, y[i] - s - hop, w, s)
    }
    if (this.o.you && this.n) { // the one that's you
      g.fillStyle = CROWD_COLORS[9]
      g.beginPath(); g.moveTo(x[0] - 5, y[0] - s - 13); g.lineTo(x[0] + 5, y[0] - s - 13); g.lineTo(x[0], y[0] - s - 5); g.fill()
    }
  }
}
