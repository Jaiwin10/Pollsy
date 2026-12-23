/*
  The living background: a satin liquid surface with inflated 3D objects adrift
  in it. Raw WebGL2, no library.

  - The liquid is a domain-warped height field, lit from its slope. It renders
    small (it is smooth, so nobody can tell) and is coloured at full size, where
    the day/night edge of dark sections stays crisp.
  - The objects are real meshes with simple physics: they drift home, bump into
    each other, get pushed by the cursor, and can be grabbed and thrown.
  - It watches its own frame time and does less work on slow machines.
*/

export interface WorldMode { shapes: number; strength: number }

/* ------------------------------------------------------------------ shaders */

const QUAD = `#version 300 es
in vec2 p; out vec2 v; void main(){ v = p*.5+.5; gl_Position = vec4(p,0.,1.); }`

const FLOW = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform vec2 res; uniform float t, scroll; uniform vec4 drops[12];
float height(vec2 p, out float hue){
  vec2 q = p*1.55 + vec2(0., scroll*.35);
  float a = .75;
  for(int i=0;i<4;i++){
    q += a*vec2(sin(q.y*1.35 + t*.23 + float(i)*1.7), cos(q.x*1.18 - t*.19 + float(i)*2.3));
    a *= .82;
  }
  hue = .5+.5*sin(q.x*.95+q.y*.62);
  float h = sin(q.x*1.25+q.y*.5)*.42 + sin(q.y*1.9-q.x*.7)*.16;
  for(int i=0;i<12;i++){
    vec4 d = drops[i]; if(d.w <= 0.) continue;
    float r = length(p-d.xy), age = d.z;
    h += d.w*sin(r*17. - age*9.)*exp(-pow((r-age*.52)*4.2,2.))*exp(-age*1.5);
  }
  return h;
}
void main(){
  vec2 p = v; p.x *= res.x/res.y;
  float hue, x; float h = height(p,hue);
  const float e = .012;
  vec2 g = vec2(height(p+vec2(e,0.),x)-h, height(p+vec2(0.,e),x)-h)/e;
  vec3 n = normalize(vec3(-g*.40, 1.));
  float lit = dot(n, normalize(vec3(-.45,.6,.75)));
  float spec = pow(max(0., dot(n, normalize(vec3(-.3,.5,1.)))), 42.);
  o = vec4(hue, clamp(lit,0.,1.), spec, clamp(h*.5+.5,0.,1.));
}`

const PAINT = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform sampler2D f; uniform vec2 res; uniform float strength, dpr; uniform vec2 nights[3];
float hash(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
void main(){
  vec4 s = texture(f, v);
  float hue = s.r, lit = s.g, sp = s.b, h = s.a;
  float y = (1.-v.y)*res.y/dpr, night = 0.;
  for(int i=0;i<3;i++) night = max(night, step(nights[i].x,y)*step(y,nights[i].y));
  vec3 day = mix(vec3(.80,.76,1.), vec3(.70,.88,1.), smoothstep(.12,.55,hue));
  day = mix(day, vec3(1.,.83,.78), smoothstep(.74,1.,hue));
  day = mix(day, vec3(.90,1.,.60), smoothstep(.62,.92,h)*.9);
  day = mix(vec3(.933,.945,.969), day, .30+.42*strength);
  day *= mix(vec3(.80,.80,.95), vec3(1.05), smoothstep(.35,.92,lit)); day += sp*.4;
  day = mix(vec3(.933,.945,.969), day, strength);
  vec3 dark = mix(vec3(.050,.060,.115), vec3(.17,.12,.36), smoothstep(.15,.6,hue));
  dark = mix(dark, vec3(.05,.21,.29), smoothstep(.6,.95,hue));
  dark = mix(vec3(.043,.055,.10), dark, .75) * (.42 + .75*lit) + sp*vec3(.30,.28,.46);
  vec3 c = mix(day, dark, night);
  o = vec4(c + (hash(gl_FragCoord.xy)-.5)/110., 1.);
}`

const MESH_V = `#version 300 es
in vec3 p; in vec3 n; out vec3 N; out vec3 P;
uniform mat3 rot; uniform vec3 at; uniform vec2 view; uniform float size;
void main(){
  N = rot*n; vec3 w = rot*p*size + at; P = rot*p;
  float persp = 1200./(1200.-w.z);
  vec2 c = view*.5 + (w.xy-view*.5)*persp;
  gl_Position = vec4(c.x/view.x*2.-1., 1.-c.y/view.y*2., -w.z/3000., 1.);
}`
const MESH_F = `#version 300 es
precision highp float;
in vec3 N; in vec3 P; out vec4 o; uniform vec3 color; uniform float fade;
void main(){
  vec3 n = normalize(N), l = normalize(vec3(-.5,-.75,.8)), e = vec3(0.,0.,1.);
  float d = dot(n,l)*.5+.5;
  float rim = pow(1.-max(0.,n.z), 2.6);
  vec3 sky = mix(vec3(1.), vec3(.66,.72,1.), n.y*.5+.5);
  vec3 c = color*mix(vec3(.50,.47,.72), vec3(1.06), smoothstep(.12,.92,d));
  c += sky*rim*.34;
  c += pow(max(0.,dot(reflect(-l,n),e)), 46.)*.95;                         // key light
  c += smoothstep(.93,.97,dot(n,normalize(vec3(.55,.35,.75))))*.16;        // window
  o = vec4(c, 1.)*fade;
}`

/* ------------------------------------------------------------------ meshes */

interface Mesh { v: number[]; i: number[] }
type V3 = [number, number, number]

/** Inflate a star-shaped outline, r(angle), into a foil-balloon solid. */
function puff(r: (a: number) => number, depth = 0.42, seg = 96, rings = 14): Mesh {
  const pos: V3[] = [], idx: number[] = []
  for (const s of [1, -1]) {
    const base = pos.length
    for (let k = 0; k <= rings; k++) for (let j = 0; j < seg; j++) {
      const a = (j / seg) * Math.PI * 2, m = Math.sin((k / rings) * Math.PI * 0.5), q = r(a)
      pos.push([Math.cos(a) * m * q, Math.sin(a) * m * q, s * depth * Math.pow(Math.max(0, 1 - m ** 2.6), 0.62)])
    }
    for (let k = 0; k < rings; k++) for (let j = 0; j < seg; j++) {
      const a = base + k * seg + j, b = base + k * seg + ((j + 1) % seg), c = a + seg, d = b + seg
      if (s > 0) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c)
    }
  }
  return smooth(pos, idx)
}

/** A round tube along a path, with ball ends (or closed into a loop). */
function tube(path: [number, number][], rad: number, closed = false, seg = 20): Mesh {
  const pos: V3[] = [], idx: number[] = [], n = path.length
  const cap = closed ? 0 : 7
  const rows: { x: number; y: number; tx: number; ty: number; r: number }[] = []
  for (let i = 0; i < n; i++) {
    const a = path[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = path[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    rows.push({ x: path[i][0], y: path[i][1], tx: (b[0] - a[0]) / L, ty: (b[1] - a[1]) / L, r: rad })
  }
  if (cap) {
    const f = rows[0], l = rows[rows.length - 1]
    const end = (o: typeof f, s: number) => Array.from({ length: cap }, (_, k) => { const a = ((k + 1) / cap) * Math.PI * 0.5; return { ...o, x: o.x + s * o.tx * Math.sin(a) * rad, y: o.y + s * o.ty * Math.sin(a) * rad, r: Math.max(0.001, Math.cos(a) * rad) } })
    rows.unshift(...end(f, -1).reverse()); rows.push(...end(l, 1))
  }
  rows.forEach((q) => { for (let j = 0; j < seg; j++) { const a = (j / seg) * Math.PI * 2, c = Math.cos(a) * q.r; pos.push([q.x - q.ty * c, q.y + q.tx * c, Math.sin(a) * q.r]) } })
  const m = rows.length
  for (let i = 0; i < (closed ? m : m - 1); i++) for (let j = 0; j < seg; j++) {
    const a = i * seg + j, b = i * seg + ((j + 1) % seg), c = ((i + 1) % m) * seg + j, d = ((i + 1) % m) * seg + ((j + 1) % seg)
    idx.push(a, c, b, b, c, d)
  }
  return smooth(pos, idx)
}

const join = (...ms: Mesh[]): Mesh => { const o: Mesh = { v: [], i: [] }; ms.forEach((m) => { const b = o.v.length / 6; o.v.push(...m.v); m.i.forEach((x) => o.i.push(x + b)) }); return o }

/** Interleave positions with smooth normals (welding coincident points). */
function smooth(pos: V3[], idx: number[]): Mesh {
  const key = (p: V3) => p.map((x) => Math.round(x * 2000)).join()
  const sum = new Map<string, V3>()
  for (let k = 0; k < idx.length; k += 3) {
    const [a, b, c] = [pos[idx[k]], pos[idx[k + 1]], pos[idx[k + 2]]]
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const n: V3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
    for (const p of [a, b, c]) { const q = key(p), s = sum.get(q); if (s) { s[0] += n[0]; s[1] += n[1]; s[2] += n[2] } else sum.set(q, [...n]) }
  }
  const v: number[] = []
  // Make every normal point outwards whatever the winding was.
  let out = 0
  pos.forEach((p) => { const n = sum.get(key(p)) ?? [0, 0, 1]; out += Math.sign(n[2] * p[2]) })
  pos.forEach((p) => { const n = sum.get(key(p)) ?? [0, 0, 1], L = (Math.hypot(...n) || 1) * (out < 0 ? -1 : 1); v.push(...p, n[0] / L, n[1] / L, n[2] / L) })
  return { v, i: idx }
}

/** Turn a closed outline into r(angle) around the origin. */
function outline(pts: [number, number][]) {
  const p = pts.map(([x, y]) => [Math.atan2(y, x), Math.hypot(x, y)]).sort((a, b) => a[0] - b[0])
  return (ang: number) => {
    const a = Math.atan2(Math.sin(ang), Math.cos(ang)), k = p.findIndex((q) => q[0] >= a)
    const hi = p[k < 0 ? 0 : k], lo = p[(k <= 0 ? p.length : k) - 1], gap = hi[0] - lo[0] || 1, t = k <= 0 ? 0.5 : (a - lo[0]) / gap
    return lo[1] + (hi[1] - lo[1]) * t
  }
}

const line = (pts: [number, number][], per = 14): [number, number][] => pts.slice(1).flatMap((b, i) => Array.from({ length: per }, (_, k) => { const a = pts[i], t = k / per; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as [number, number] })).concat([pts[pts.length - 1]])
const arc = (cx: number, cy: number, r: number, a0: number, a1: number, n = 40): [number, number][] => Array.from({ length: n + 1 }, (_, i) => { const a = a0 + ((a1 - a0) * i) / n; return [cx + Math.cos(a) * r, cy + Math.sin(a) * r] })
const ball = () => puff(() => 1, 1)

/* y points down, as on screen */
const MODELS: Record<string, () => Mesh> = {
  heart: () => puff(outline(Array.from({ length: 240 }, (_, i) => { const a = (i / 240) * Math.PI * 2; return [Math.sin(a) ** 3 * 1.02, -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) / 15.5 - 0.05] })), 0.42, 120),
  bubble: () => puff((a) => {
    const c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a)), box = 1 / Math.pow(Math.pow(c / 1.05, 4) + Math.pow(s / 0.78, 4), 0.25)
    let d = a - 2.2; d = Math.atan2(Math.sin(d), Math.cos(d))
    return box + 0.42 * Math.exp(-(d * d) / 0.022)
  }, 0.36, 128),
  star: () => puff((a) => 0.8 + 0.25 * Math.cos(5 * (a + Math.PI / 2)), 0.36, 120),
  ring: () => tube(arc(0, 0, 0.72, 0, Math.PI * 2 * (1 - 1 / 72), 71), 0.29, true, 26),
  check: () => tube(line([[-0.78, 0.05], [-0.22, 0.6], [0.82, -0.62]]), 0.25),
  ask: () => join(tube([...arc(0, -0.42, 0.44, -Math.PI * 0.95, Math.PI * 0.42, 34), [0.05, 0.14], [0, 0.34]], 0.2), (() => { const b = ball(); return { v: b.v.map((x, i) => (i % 6 < 3 ? x * 0.25 + (i % 6 === 1 ? 0.86 : 0) : x)), i: b.i } })()),
  ball,
  wave: () => tube(Array.from({ length: 60 }, (_, i) => [-1.05 + (i / 59) * 2.1, Math.sin((i / 59) * Math.PI * 3) * 0.34] as [number, number]), 0.19),
}

/* ------------------------------------------------------------------ cast */

const LIME = [0.8, 1, 0.12], CORAL = [1, 0.33, 0.2], LAV = [0.67, 0.56, 1], SKY = [0.4, 0.79, 1], SUN = [1, 0.8, 0.2], PINK = [1, 0.5, 0.82], MINT = [0.28, 0.87, 0.65]
// x, y: home as a share of the window; s: size as a share of its smaller side; z: depth
const CAST: { m: string; c: number[]; x: number; y: number; s: number; z: number }[] = [
  { m: 'heart', c: CORAL, x: 0.955, y: 0.3, s: 0.085, z: 60 },
  { m: 'ring', c: LAV, x: 0.04, y: 0.66, s: 0.092, z: 40 },
  { m: 'check', c: LIME, x: 0.5, y: 0.13, s: 0.066, z: 0 },
  { m: 'bubble', c: SKY, x: 0.945, y: 0.8, s: 0.09, z: 80 },
  { m: 'star', c: SUN, x: 0.055, y: 0.2, s: 0.07, z: -40 },
  { m: 'ask', c: PINK, x: 0.485, y: 0.9, s: 0.068, z: 20 },
  { m: 'ball', c: MINT, x: 0.33, y: 0.09, s: 0.026, z: -80 },
  { m: 'wave', c: CORAL, x: 0.27, y: 0.97, s: 0.055, z: -30 },
  { m: 'ball', c: CORAL, x: 0.985, y: 0.55, s: 0.028, z: -60 },
  { m: 'ball', c: LIME, x: 0.015, y: 0.43, s: 0.033, z: 90 },
  { m: 'ring', c: SUN, x: 0.74, y: 0.965, s: 0.036, z: -90 },
  { m: 'ball', c: LAV, x: 0.69, y: 0.07, s: 0.022, z: 30 },
]

const TEXT = 'main h1, main h2, .lede, .hero-labels, .hero-q, .story-list, .land-links, .facts summary, .facts details[open] p, .shot figcaption, .join-form, .auth-form, .solo-form, .legal-body li, .pr-lobby-grid, .present .countdown, .pr-join, .pr-prompt, .pr-foot'

interface Body { x: number; y: number; vx: number; vy: number; r: number; sx: number; sy: number; sz: number; wx: number; wy: number; held: boolean }

export class World {
  private gl: WebGL2RenderingContext
  private flow; private paint; private mesh
  private fbo: WebGLFramebuffer; private tex: WebGLTexture
  private fw = 1; private fh = 1
  private models = new Map<string, { vao: WebGLVertexArrayObject; n: number }>()
  private quad: WebGLVertexArrayObject
  private bodies: Body[] = []
  private w = 1; private h = 1; private dpr = 1
  private raf = 0; private last = 0; private t = 40
  private drops = new Float32Array(48); private di = 0
  private px = -1e4; private py = -1e4; private lx = 0; private ly = 0; private pvx = 0; private pvy = 0
  private strength = 0; private shapes = 0
  private quality = 1; private slow = 0; private frame = 0
  private nights = new Float32Array(6)
  private grab: Body | null = null
  /** Called once if this machine can't keep up even at the lowest quality. */
  onGiveUp?: () => void
  private clear: { l: number; t: number; r: number; b: number }[] = []
  mode: WorldMode = { shapes: 0, strength: 0.5 }

  static make(cv: HTMLCanvasElement, still: boolean): World | null {
    try {
      const gl = cv.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: false })
      return gl ? new World(cv, gl, still) : null
    } catch { return null }
  }

  private constructor(private cv: HTMLCanvasElement, gl: WebGL2RenderingContext, private still: boolean) {
    this.gl = gl
    this.flow = this.program(QUAD, FLOW, ['res', 't', 'scroll', 'drops'])
    this.paint = this.program(QUAD, PAINT, ['f', 'res', 'strength', 'dpr', 'nights'])
    this.mesh = this.program(MESH_V, MESH_F, ['rot', 'at', 'view', 'size', 'color', 'fade'])
    this.quad = gl.createVertexArray()!
    gl.bindVertexArray(this.quad)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.tex = gl.createTexture()!; this.fbo = gl.createFramebuffer()!
    this.resize()
  }

  private program(vs: string, fs: string, names: string[]) {
    const gl = this.gl, p = gl.createProgram()!
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src); gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
      gl.attachShader(p, s)
    }
    gl.bindAttribLocation(p, 0, 'p'); gl.bindAttribLocation(p, 1, 'n')
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link')
    const u: Record<string, WebGLUniformLocation | null> = {}
    names.forEach((n) => { u[n] = gl.getUniformLocation(p, n) })
    return { p, u }
  }

  private model(name: string) {
    let m = this.models.get(name)
    if (m) return m
    const gl = this.gl, d = MODELS[name](), vao = gl.createVertexArray()!
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(d.v), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0)
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(d.i), gl.STATIC_DRAW)
    m = { vao, n: d.i.length }
    this.models.set(name, m)
    return m
  }

  resize() {
    const gl = this.gl
    this.w = window.innerWidth; this.h = window.innerHeight
    this.dpr = Math.min(this.quality < 0.7 ? 1 : 1.75, window.devicePixelRatio || 1)
    this.cv.width = Math.round(this.w * this.dpr); this.cv.height = Math.round(this.h * this.dpr)
    const k = Math.min(1, (420 * this.quality) / Math.max(this.w, this.h))
    this.fw = Math.max(8, Math.round(this.w * k)); this.fh = Math.max(8, Math.round(this.h * k))
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.fw, this.fh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, a, b)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0)
    const small = Math.min(this.w, this.h * 1.15)
    CAST.forEach((c, i) => {
      const r = c.s * small * (this.w < 720 ? 1.05 : 1.12), b = this.bodies[i]
      if (b) b.r = r
      else this.bodies.push({ x: c.x * this.w, y: c.y * this.h - this.h * 0.25, vx: 0, vy: 0, r, sx: i * 1.3, sy: i * 0.9, sz: 0, wx: 0, wy: 0, held: false })
    })
    if (this.still) { this.strength = this.mode.strength; this.render(0) }
  }

  setMode(m: WorldMode) { this.mode = m; if (this.still) { this.strength = m.strength; this.shapes = m.shapes; this.render(0) } }

  start() {
    if (this.raf || this.still) return
    this.last = performance.now()
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop)
      const ms = now - this.last
      // Slow machine: draw every other frame, then at lower resolution.
      this.frame++
      if (this.quality < 0.5 && this.frame % 2) return
      this.last = now
      if (ms < 250) {
        this.slow = this.slow * 0.96 + (ms > (this.quality < 0.5 ? 50 : 25) ? 1 : 0) * 0.04
        if (this.slow > 0.6) {
          this.slow = 0
          if (this.quality > 0.4) { this.quality -= 0.35; this.resize() } else { this.stop(); this.onGiveUp?.(); return }
        }
      }
      this.step(Math.min(0.04, ms / 1000))
      this.render(ms)
    }
    this.raf = requestAnimationFrame(loop)
  }
  stop() { cancelAnimationFrame(this.raf); this.raf = 0 }
  destroy() { this.stop(); this.gl.getExtension('WEBGL_lose_context')?.loseContext() }

  /* ---------------------------------------------------------------- input */

  private drop(x: number, y: number, s: number) {
    const a = this.w / this.h, k = this.di * 4
    this.drops.set([(x / this.w) * a, 1 - y / this.h, 0, s], k)
    this.di = (this.di + 1) % 12
  }
  move(x: number, y: number) {
    this.pvx = x - this.px; this.pvy = y - this.py
    if (Math.abs(this.pvx) > 600) this.pvx = this.pvy = 0
    this.px = x; this.py = y
    if (Math.hypot(x - this.lx, y - this.ly) > 70) { this.lx = x; this.ly = y; this.drop(x, y, 0.05) }
  }
  /** What is under the pointer? */
  hit(x: number, y: number): Body | null {
    let best: Body | null = null, near = 1.15 // a little generous: they move
    for (const b of this.bodies.slice(0, Math.round(this.shapes))) { const d = Math.hypot(b.x - x, b.y - y) / Math.max(b.r, 34); if (d < near) { near = d; best = b } }
    return best
  }
  press(x: number, y: number, grab: boolean) {
    const b = this.hit(x, y)
    this.move(x, y)
    this.drop(x, y, 0.2)
    if (b && grab) { this.grab = b; b.held = true }
    this.bodies.forEach((o) => { // everything nearby gets a shove
      if (o === b && grab) return
      const dx = o.x - x, dy = o.y - y, d = Math.hypot(dx, dy) || 1, f = Math.max(0, 1 - d / 420) * 900
      o.vx += (dx / d) * f; o.vy += (dy / d) * f; o.wx += (dy / d) * f * 0.012; o.wy += (dx / d) * f * 0.012
    })
    return !!(b && grab)
  }
  release() { if (this.grab) { this.grab.held = false; this.grab = null } }

  /* ---------------------------------------------------------------- frame */

  /** Where bare text is on screen, so nothing drifts behind words people are reading. */
  private readText() {
    const range = document.createRange()
    this.clear = []
    document.querySelectorAll<HTMLElement>(TEXT).forEach((e) => {
      range.selectNodeContents(e)
      const r = range.getBoundingClientRect()
      if (r.width && r.bottom > -80 && r.top < this.h + 80 && this.clear.length < 24) this.clear.push({ l: r.left, t: r.top, r: r.right, b: r.bottom })
    })
  }

  private step(dt: number) {
    this.t += dt
    this.strength += (this.mode.strength - this.strength) * Math.min(1, dt * 2.5)
    this.shapes += (this.mode.shapes - this.shapes) * Math.min(1, dt * 4)
    for (let i = 0; i < 12; i++) { const k = i * 4; if (this.drops[k + 3] > 0) { this.drops[k + 2] += dt; if (this.drops[k + 2] > 3.2) this.drops[k + 3] = 0 } }
    const n = this.bodies.length, scr = window.scrollY
    if (this.shapes > 0.1 && this.frame % 8 === 0) this.readText()
    for (let i = 0; i < n; i++) {
      const b = this.bodies[i], c = CAST[i]
      if (b.held) {
        const nx = (this.px - b.x) * 16, ny = (this.py - b.y) * 16
        b.vx += (nx - b.vx) * Math.min(1, dt * 18); b.vy += (ny - b.vy) * Math.min(1, dt * 18)
      } else {
        // Depth sets how fast each one passes as you scroll; they come round again.
        const span = this.h + b.r * 5, home = c.y * this.h - scr * (0.16 + (c.z + 90) * 0.0009)
        const wrapped = ((((home + b.r * 2.5) % span) + span) % span) - b.r * 2.5
        if (Math.abs(wrapped - b.y) > span * 0.6) b.y = wrapped + (wrapped > this.h / 2 ? b.r : -b.r) // it left one edge: enter from the other
        const hx = c.x * this.w + Math.sin(this.t * 0.31 + i * 2.1) * 26, hy = wrapped + Math.cos(this.t * 0.37 + i * 1.3) * 24
        b.vx += (hx - b.x) * 2.1 * dt; b.vy += (hy - b.y) * 5.5 * dt
        const dx = b.x - this.px, dy = b.y - this.py, d = Math.hypot(dx, dy) || 1, reach = b.r + 30
        // A quick swipe bats things away; a slow approach lets you pick them up.
        const swipe = Math.hypot(this.pvx, this.pvy)
        if (d < reach && swipe > 30) { const f = (1 - d / reach) * swipe * 55; b.vx += (dx / d) * f * dt * 6; b.vy += (dy / d) * f * dt * 6; b.wx += this.pvy * 0.03; b.wy += this.pvx * 0.03 }
        for (const q of this.clear) {
          const m = b.r * 0.92, l = b.x + m - q.l, r = q.r - (b.x - m), t = b.y + m - q.t, u = q.b - (b.y - m)
          if (l <= 0 || r <= 0 || t <= 0 || u <= 0) continue
          // Leave by the shortest way out; sideways is favoured, since text scrolls up and down.
          const k = Math.min(l, r, t * 1.6, u * 1.6), f = 950 * dt * (0.4 + Math.min(1, k / b.r))
          if (k === l) b.vx -= f; else if (k === r) b.vx += f; else if (k === t * 1.6) b.vy -= f; else b.vy += f
        }
        const drag = Math.exp(-dt * 1.7); b.vx *= drag; b.vy *= drag
      }
      b.x += b.vx * dt; b.y += b.vy * dt
      if (b.x < b.r * 0.1 && b.vx < 0) b.vx *= -0.7
      if (b.x > this.w - b.r * 0.1 && b.vx > 0) b.vx *= -0.7
      const spin = Math.exp(-dt * 1.4); b.wx = Math.max(-9, Math.min(9, b.wx * spin)); b.wy = Math.max(-9, Math.min(9, b.wy * spin))
      b.sx += (b.wx + b.vy * 0.0025) * dt; b.sy += (b.wy + b.vx * 0.0025) * dt
      // Left alone, they settle to face you with a gentle sway, so they stay readable.
      const calm = Math.min(1, dt * 0.9), near = (a: number, to: number) => a + Math.atan2(Math.sin(to - a), Math.cos(to - a)) * calm
      b.sx = near(b.sx, Math.sin(this.t * 0.5 + i) * 0.38 + (c.m === 'ring' ? 0.75 : 0)); b.sy = near(b.sy, Math.sin(this.t * 0.41 + i * 1.7) * 0.6); b.sz = Math.sin(this.t * 0.33 + i * 2.6) * 0.24
      for (let j = i + 1; j < n; j++) {
        const o = this.bodies[j], dx = o.x - b.x, dy = o.y - b.y, d = Math.hypot(dx, dy) || 1, gap = (b.r + o.r) * 0.95 - d
        if (gap <= 0) continue
        const ux = dx / d, uy = dy / d, rel = (b.vx - o.vx) * ux + (b.vy - o.vy) * uy, m = b.r ** 2 / (b.r ** 2 + o.r ** 2)
        b.x -= ux * gap * (1 - m); b.y -= uy * gap * (1 - m); o.x += ux * gap * m; o.y += uy * gap * m
        if (rel > 0) { const k = rel * 1.75; b.vx -= ux * k * (1 - m); b.vy -= uy * k * (1 - m); o.vx += ux * k * m; o.vy += uy * k * m; o.wy += rel * 0.004; b.wx -= rel * 0.004 }
      }
    }
    this.pvx *= 0.8; this.pvy *= 0.8
  }

  private render(_ms: number) {
    const gl = this.gl
    this.nights.fill(-1)
    document.querySelectorAll<HTMLElement>('[data-night]').forEach((e, i) => { if (i < 3) { const r = e.getBoundingClientRect(); if (r.bottom > 0 && r.top < this.h) { this.nights[i * 2] = r.top; this.nights[i * 2 + 1] = r.bottom } } })
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
    gl.bindVertexArray(this.quad)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.viewport(0, 0, this.fw, this.fh)
    gl.useProgram(this.flow.p)
    gl.uniform2f(this.flow.u.res, this.fw, this.fh); gl.uniform1f(this.flow.u.t, this.t); gl.uniform1f(this.flow.u.scroll, -window.scrollY / this.h); gl.uniform4fv(this.flow.u.drops, this.drops)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.cv.width, this.cv.height)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.useProgram(this.paint.p)
    gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.uniform1i(this.paint.u.f, 0)
    gl.uniform2f(this.paint.u.res, this.cv.width, this.cv.height); gl.uniform1f(this.paint.u.strength, this.strength); gl.uniform1f(this.paint.u.dpr, this.dpr); gl.uniform2fv(this.paint.u.nights, this.nights)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (this.shapes < 0.02) return
    gl.enable(gl.DEPTH_TEST)
    gl.useProgram(this.mesh.p)
    gl.uniform2f(this.mesh.u.view, this.w, this.h)
    this.bodies.forEach((b, i) => {
      const grow = Math.max(0, Math.min(1, this.shapes - i))
      if (grow < 0.02 || b.y < -b.r * 2 || b.y > this.h + b.r * 2) return
      const c = CAST[i], m = this.model(c.m)
      const [cx, sx, cy, sy, cz, sz] = [Math.cos(b.sx), Math.sin(b.sx), Math.cos(b.sy), Math.sin(b.sy), Math.cos(b.sz), Math.sin(b.sz)]
      gl.uniformMatrix3fv(this.mesh.u.rot, false, [cy * cz, sx * sy * cz + cx * sz, -cx * sy * cz + sx * sz, -cy * sz, -sx * sy * sz + cx * cz, cx * sy * sz + sx * cz, sy, -sx * cy, cx * cy])
      gl.uniform3f(this.mesh.u.at, b.x, b.y, c.z); gl.uniform1f(this.mesh.u.size, b.r * grow * (b.held ? 1.06 : 1))
      gl.uniform3f(this.mesh.u.color, c.c[0], c.c[1], c.c[2]); gl.uniform1f(this.mesh.u.fade, 1)
      gl.bindVertexArray(m.vao)
      gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_SHORT, 0)
    })
  }
}
