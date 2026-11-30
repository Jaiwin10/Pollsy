/*
  A compact stable-fluids solver (Stam 1999) on WebGL2, used as a reveal mask.

  Per frame: curl -> vorticity confinement -> divergence -> Jacobi pressure
  solve -> gradient subtraction -> advect velocity -> advect dye -> display.

  The "dye" field is not drawn as colour: it is a mask. Where dye is dense the
  cream welcome layer turns transparent and the real page underneath shows
  through; the velocity field refracts the welcome typography so the text
  ripples like a membrane, and an iridescent rim marks the boundary.
*/

const VERT = `#version 300 es
in vec2 aPos;
uniform vec2 texel;
out vec2 vUv; out vec2 vL; out vec2 vR; out vec2 vT; out vec2 vB;
void main(){
  vUv = aPos*0.5+0.5;
  vL = vUv - vec2(texel.x,0.); vR = vUv + vec2(texel.x,0.);
  vT = vUv + vec2(0.,texel.y); vB = vUv - vec2(0.,texel.y);
  gl_Position = vec4(aPos,0.,1.);
}`

const head = `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 vUv; in vec2 vL; in vec2 vR; in vec2 vT; in vec2 vB;
out vec4 o;
`

const SPLAT = head + `
uniform sampler2D uTarget; uniform float aspect; uniform vec3 color; uniform vec2 point; uniform float radius;
void main(){
  vec2 p = vUv - point; p.x *= aspect;
  vec3 s = exp(-dot(p,p)/radius) * color;
  o = vec4(texture(uTarget, vUv).xyz + s, 1.);
}`

const ADVECT = head + `
uniform sampler2D uVelocity; uniform sampler2D uSource; uniform vec2 simTexel; uniform float dt; uniform float dissipation;
void main(){
  vec2 coord = vUv - dt * texture(uVelocity, vUv).xy * simTexel;
  o = vec4(dissipation * texture(uSource, coord).xyz, 1.);
}`

const DIVERGENCE = head + `
uniform sampler2D uVelocity;
void main(){
  float L = texture(uVelocity, vL).x; float R = texture(uVelocity, vR).x;
  float T = texture(uVelocity, vT).y; float B = texture(uVelocity, vB).y;
  vec2 C = texture(uVelocity, vUv).xy;
  if (vL.x < 0.) L = -C.x; if (vR.x > 1.) R = -C.x;
  if (vT.y > 1.) T = -C.y; if (vB.y < 0.) B = -C.y;
  o = vec4(0.5*(R-L+T-B), 0., 0., 1.);
}`

const CURL = head + `
uniform sampler2D uVelocity;
void main(){
  float L = texture(uVelocity, vL).y; float R = texture(uVelocity, vR).y;
  float T = texture(uVelocity, vT).x; float B = texture(uVelocity, vB).x;
  o = vec4(0.5*(R-L-T+B), 0., 0., 1.);
}`

const VORTICITY = head + `
uniform sampler2D uVelocity; uniform sampler2D uCurl; uniform float curl; uniform float dt;
void main(){
  float L = texture(uCurl, vL).x; float R = texture(uCurl, vR).x;
  float T = texture(uCurl, vT).x; float B = texture(uCurl, vB).x;
  float C = texture(uCurl, vUv).x;
  vec2 f = 0.5*vec2(abs(T)-abs(B), abs(R)-abs(L));
  f /= length(f) + 1e-4; f *= curl*C; f.y *= -1.;
  vec2 v = texture(uVelocity, vUv).xy + f*dt;
  o = vec4(clamp(v, -1000., 1000.), 0., 1.);
}`

const PRESSURE = head + `
uniform sampler2D uPressure; uniform sampler2D uDivergence;
void main(){
  float L = texture(uPressure, vL).x; float R = texture(uPressure, vR).x;
  float T = texture(uPressure, vT).x; float B = texture(uPressure, vB).x;
  float d = texture(uDivergence, vUv).x;
  o = vec4((L+R+B+T-d)*0.25, 0., 0., 1.);
}`

const GRADIENT = head + `
uniform sampler2D uPressure; uniform sampler2D uVelocity;
void main(){
  float L = texture(uPressure, vL).x; float R = texture(uPressure, vR).x;
  float T = texture(uPressure, vT).x; float B = texture(uPressure, vB).x;
  vec2 v = texture(uVelocity, vUv).xy - vec2(R-L, T-B);
  o = vec4(v, 0., 1.);
}`

const SCALE = head + `
uniform sampler2D uTexture; uniform float value;
void main(){ o = value * texture(uTexture, vUv); }`

const DISPLAY = head + `
uniform sampler2D uDye; uniform sampler2D uVelocity; uniform sampler2D uWelcome;
uniform float uTime; uniform float uFlood; uniform float uMaskOnly;
void main(){
  vec2 vel = texture(uVelocity, vUv).xy;
  float d = texture(uDye, vUv).r;
  float wave = sin(vUv.x*11.+uTime*2.3)*0.05 + sin(vUv.y*8.-uTime*1.9)*0.05 + sin((vUv.x+vUv.y)*17.+uTime)*0.03;
  float m = clamp(d, 0., 3.) + uFlood*(1.9 + wave*3.) ;
  float hole = smoothstep(0.46, 0.7, m);
  if (uMaskOnly > 0.5) { o = vec4(hole, 0., 0., 1.); return; }
  // refraction: the membrane bends the type where the fluid moves
  vec2 uv = vUv - vel * 0.00045 * (1. - hole);
  vec3 w = texture(uWelcome, uv).rgb;
  float rim = smoothstep(0.3, 0.46, m) * (1. - smoothstep(0.46, 0.72, m));
  vec3 irid = 0.55 + 0.45*cos(6.2831*(vec3(0.0, 0.33, 0.67) + m*1.3 + uTime*0.12 + vUv.x*0.4));
  vec3 lime = vec3(0.831, 1.0, 0.227);
  vec3 rimCol = mix(lime, irid, 0.55);
  // faint ink stain where the membrane is thinning, a bright rim at the edge
  float stain = smoothstep(0.08, 0.55, m) * (1. - hole);
  vec3 col = mix(w, vec3(0.62, 0.55, 0.95), stain * 0.22);
  col = mix(col, rimCol, rim * 0.95);
  float a = clamp(1. - hole + rim * 0.6, 0., 1.);
  o = vec4(col*a, a);
}`

type FBO = { tex: WebGLTexture; fb: WebGLFramebuffer; w: number; h: number }
type Double = { read: FBO; write: FBO; swap: () => void }

export interface FluidHandle {
  splat: (x: number, y: number, dx: number, dy: number, amount: number, radius?: number) => void
  setWelcome: (c: HTMLCanvasElement) => void
  setFlood: (v: number) => void
  coverage: () => number
  resize: () => void
  destroy: () => void
}

export function createFluid(canvas: HTMLCanvasElement): FluidHandle | null {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false })
  if (!gl) return null
  if (!gl.getExtension('EXT_color_buffer_float')) return null
  gl.getExtension('OES_texture_float_linear')

  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
    return s
  }
  const vs = compile(gl.VERTEX_SHADER, VERT)
  const program = (fs: string) => {
    const p = gl.createProgram()!
    gl.attachShader(p, vs)
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs))
    gl.bindAttribLocation(p, 0, 'aPos')
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link')
    const u: Record<string, WebGLUniformLocation | null> = {}
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS)
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i)!.name
      u[name] = gl.getUniformLocation(p, name)
    }
    return { p, u }
  }

  let P: Record<string, ReturnType<typeof program>>
  try {
    P = {
      splat: program(SPLAT), advect: program(ADVECT), div: program(DIVERGENCE), curl: program(CURL),
      vort: program(VORTICITY), pressure: program(PRESSURE), grad: program(GRADIENT), scale: program(SCALE), display: program(DISPLAY),
    }
  } catch (e) {
    console.warn('fluid shaders unavailable', e)
    return null
  }

  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

  const fbo = (w: number, h: number, internal: number = gl.RGBA16F, format: number = gl.RGBA, type: number = gl.HALF_FLOAT): FBO => {
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null)
    const fb = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.viewport(0, 0, w, h)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    return { tex, fb, w, h }
  }
  const double = (w: number, h: number): Double => {
    const d = { read: fbo(w, h), write: fbo(w, h), swap() { const t = d.read; d.read = d.write; d.write = t } }
    return d
  }

  const dims = (res: number) => {
    const aspect = gl.drawingBufferWidth / gl.drawingBufferHeight
    return aspect >= 1 ? { w: Math.round(res * aspect), h: res } : { w: res, h: Math.round(res / aspect) }
  }

  let vel: Double, dye: Double, divergence: FBO, curl: FBO, pressure: Double, probe: FBO
  const welcome = gl.createTexture()!
  const alloc = () => {
    const s = dims(128), d = dims(512)
    vel = double(s.w, s.h)
    pressure = double(s.w, s.h)
    divergence = fbo(s.w, s.h)
    curl = fbo(s.w, s.h)
    dye = double(d.w, d.h)
    probe = fbo(24, 24, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
  }

  const resize = (force = false) => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr)), h = Math.max(1, Math.floor(canvas.clientHeight * dpr))
    if (force || canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
      alloc()
    }
  }
  resize(true)

  const draw = (target: FBO | null) => {
    if (target) { gl.viewport(0, 0, target.w, target.h); gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb) }
    else { gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight); gl.bindFramebuffer(gl.FRAMEBUFFER, null) }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }
  const use = (prog: ReturnType<typeof program>, texel: [number, number]) => {
    gl.useProgram(prog.p)
    gl.uniform2f(prog.u.texel, texel[0], texel[1])
  }
  let unit = 0
  const bind = (prog: ReturnType<typeof program>, name: string, tex: WebGLTexture) => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.uniform1i(prog.u[name], unit)
    unit++
  }

  const splats: [number, number, number, number, number, number][] = []
  let flood = 0
  let last = performance.now()
  let raf = 0
  let time = 0

  const step = (dt: number) => {
    const st: [number, number] = [1 / vel.read.w, 1 / vel.read.h]
    gl.disable(gl.BLEND)
    // splats
    for (const [x, y, dx, dy, amt, r] of splats.splice(0)) {
      const aspect = canvas.width / canvas.height
      unit = 0; use(P.splat, st); bind(P.splat, 'uTarget', vel.read.tex)
      gl.uniform1f(P.splat.u.aspect, aspect); gl.uniform2f(P.splat.u.point, x, y)
      gl.uniform3f(P.splat.u.color, dx, dy, 0); gl.uniform1f(P.splat.u.radius, r)
      draw(vel.write); vel.swap()
      unit = 0; use(P.splat, [1 / dye.read.w, 1 / dye.read.h]); bind(P.splat, 'uTarget', dye.read.tex)
      gl.uniform1f(P.splat.u.aspect, aspect); gl.uniform2f(P.splat.u.point, x, y)
      gl.uniform3f(P.splat.u.color, amt, 0, 0); gl.uniform1f(P.splat.u.radius, r)
      draw(dye.write); dye.swap()
    }
    unit = 0; use(P.curl, st); bind(P.curl, 'uVelocity', vel.read.tex); draw(curl)
    unit = 0; use(P.vort, st); bind(P.vort, 'uVelocity', vel.read.tex); bind(P.vort, 'uCurl', curl.tex)
    gl.uniform1f(P.vort.u.curl, 22); gl.uniform1f(P.vort.u.dt, dt); draw(vel.write); vel.swap()
    unit = 0; use(P.div, st); bind(P.div, 'uVelocity', vel.read.tex); draw(divergence)
    unit = 0; use(P.scale, st); bind(P.scale, 'uTexture', pressure.read.tex); gl.uniform1f(P.scale.u.value, 0.8); draw(pressure.write); pressure.swap()
    for (let i = 0; i < 20; i++) {
      unit = 0; use(P.pressure, st); bind(P.pressure, 'uDivergence', divergence.tex); bind(P.pressure, 'uPressure', pressure.read.tex)
      draw(pressure.write); pressure.swap()
    }
    unit = 0; use(P.grad, st); bind(P.grad, 'uPressure', pressure.read.tex); bind(P.grad, 'uVelocity', vel.read.tex); draw(vel.write); vel.swap()
    unit = 0; use(P.advect, st); bind(P.advect, 'uVelocity', vel.read.tex); bind(P.advect, 'uSource', vel.read.tex)
    gl.uniform2f(P.advect.u.simTexel, st[0], st[1]); gl.uniform1f(P.advect.u.dt, dt); gl.uniform1f(P.advect.u.dissipation, 0.985)
    draw(vel.write); vel.swap()
    unit = 0; use(P.advect, [1 / dye.read.w, 1 / dye.read.h]); bind(P.advect, 'uVelocity', vel.read.tex); bind(P.advect, 'uSource', dye.read.tex)
    gl.uniform2f(P.advect.u.simTexel, st[0], st[1]); gl.uniform1f(P.advect.u.dt, dt)
    // The membrane slowly heals: revealed holes close again unless you keep stirring.
    gl.uniform1f(P.advect.u.dissipation, 0.9925)
    draw(dye.write); dye.swap()
  }

  const render = (maskOnly: boolean, target: FBO | null) => {
    unit = 0; use(P.display, [1 / dye.read.w, 1 / dye.read.h])
    bind(P.display, 'uDye', dye.read.tex); bind(P.display, 'uVelocity', vel.read.tex)
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, welcome); gl.uniform1i(P.display.u.uWelcome, unit); unit++
    gl.uniform1f(P.display.u.uTime, time); gl.uniform1f(P.display.u.uFlood, flood); gl.uniform1f(P.display.u.uMaskOnly, maskOnly ? 1 : 0)
    draw(target)
  }

  const frame = (now: number) => {
    const dt = Math.min((now - last) / 1000, 1 / 30)
    last = now
    time += dt
    step(dt)
    render(false, null)
    raf = requestAnimationFrame(frame)
  }
  raf = requestAnimationFrame(frame)

  return {
    splat(x, y, dx, dy, amount, radius = 0.0022) {
      splats.push([x, y, dx, dy, amount, radius])
    },
    setWelcome(c) {
      gl.bindTexture(gl.TEXTURE_2D, welcome)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    },
    setFlood(v) { flood = v },
    coverage() {
      render(true, probe)
      const px = new Uint8Array(24 * 24 * 4)
      gl.readPixels(0, 0, 24, 24, gl.RGBA, gl.UNSIGNED_BYTE, px)
      let sum = 0
      for (let i = 0; i < px.length; i += 4) sum += px[i]
      return sum / (24 * 24 * 255)
    },
    resize: () => resize(),
    destroy() {
      cancelAnimationFrame(raf)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}
