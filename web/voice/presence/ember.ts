// The Ember look: a slow, smoke-like white body with a warm amber heart, drawn by one WebGL shader.
// The person's voice ripples inward through the smoke; Sullam's voice blooms outward from the heart,
// its edge shaped by the voice's frequency bands; while it thinks, the amber gathers and turns. It has
// no face to mis-time, so it stays convincing on Bluetooth, with no output signal, and when small.
// Kept diffuse and a little off-centre on purpose: a hard amber dot in the middle of black stares back.
import type { Signal } from '../signal.ts';
import { tokenRgb } from './colors.ts';
import { asleep, type PresenceVisual } from './types.ts';

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAG = `
precision mediump float;
uniform vec2 uRes;
uniform float uTime, uEnergy, uIn, uOut, uOutSlow, uFloor, uLean, uLift, uBreath, uThink, uSleep, uOnset;
uniform vec4 uBands; uniform float uBand4;
uniform vec2 uDrift;
uniform vec3 uInk, uSpark, uDeep;
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y); }
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return v; }
void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  uv -= uDrift * 0.012;
  uv.y += uLean * 0.014;
  float scale = 1.0 + uBreath * 0.012 * (0.6 + 0.4 * uEnergy) + uLean * 0.03 + uLift * 0.035 + uOutSlow * 0.06;
  uv /= scale;
  float r = length(uv);
  float a = atan(uv.y, uv.x);
  float t = uTime;
  // Thinking: the inside turns, more near the heart than at the edge.
  float ang = uThink * (0.55 - r) * 2.2 + t * 1.9 * uThink;
  float ca = cos(ang), sa = sin(ang);
  vec2 q = mat2(ca, -sa, sa, ca) * uv;
  vec2 w = vec2(fbm(q * 3.0 + t * 0.07), fbm(q * 3.0 + vec2(5.2, 1.3) - t * 0.06));
  float n = fbm(q * 2.4 + w * 1.4 + t * 0.05);
  // The edge: still and round when listening, shaped by the voice's bands when Sullam speaks.
  float speak = max(0.0, uFloor);
  float edge = uBands.x * sin(a * 2.0 + t * 0.8) * 0.5 + uBands.y * sin(a * 3.0 - t * 1.1) * 0.4
             + uBands.z * sin(a * 5.0 + t * 1.7) * 0.3 + uBands.w * sin(a * 7.0 - t * 2.3) * 0.2 + uBand4 * sin(a * 11.0 + t * 3.0) * 0.12;
  float radius = 0.31 + 0.06 * (n - 0.5) + 0.035 * speak * edge * (0.4 + uOut);
  // Wisps, not fog: the noise is pulled apart so the smoke has darker lanes running through it.
  float wisp = smoothstep(0.3, 0.72, n);
  float body = smoothstep(radius + 0.02, radius - 0.11, r) * (0.28 + 0.72 * wisp);
  // The person's voice: ripples travelling inward through the smoke.
  float rip = (0.5 + 0.5 * sin(r * 40.0 + t * 7.0)) * uIn * smoothstep(0.44, 0.16, r) * (1.0 - speak);
  // Sullam's voice: the smoke brightens with each syllable and a faint amber wave leaves the heart.
  float voice = uOut * speak;
  float bloom = (0.5 + 0.5 * sin(r * 30.0 - t * 6.0)) * voice * smoothstep(0.3, 0.05, r);
  // The heart: small and diffuse, a little up and to one side. It follows the voice syllable by
  // syllable; it never floods the body, which stays white smoke (the spark is an accent, not a fill).
  vec2 hc = uv - vec2(-0.025, 0.035) - uDrift * 0.01;
  float heat = min(0.85, 0.3 + 0.15 * uOutSlow + 0.4 * voice + 0.3 * uThink + 0.2 * uOnset);
  float heart = exp(-dot(hc, hc) / (0.007 + 0.004 * uOutSlow + 0.006 * voice + 0.006 * uThink)) * heat;
  vec3 col = mix(uDeep, uInk * 0.92, body * (0.66 + 0.24 * voice));
  col += uInk * rip * 0.18 * body;
  col = mix(col, uSpark, clamp((heart + bloom * 0.22) * (1.0 - uSleep), 0.0, 1.0));
  // Muted or away: the spark goes out, the smoke dims.
  col = mix(col, mix(uDeep, uInk, body * 0.16), uSleep * 0.85);
  gl_FragColor = vec4(col, 1.0);
}`;

export function ember(): PresenceVisual {
  let canvas: HTMLCanvasElement | null = null;
  let gl: WebGLRenderingContext | null = null;
  let host: HTMLElement | null = null;
  let u: Record<string, WebGLUniformLocation | null> = {};
  let think = 0;
  let sleep = 0;
  let lost = false;

  function setup(size: number, dpr: number) {
    if (!canvas || !gl) return;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function draw(s: Signal, still: boolean) {
    if (!gl || lost) return;
    // Thinking and sleeping fade in and out over about a quarter of a second.
    const k = 1 - Math.exp(-s.dt / 0.25);
    think += ((s.pose === 'thinking' ? 1 : 0) - think) * (still ? 1 : k);
    sleep += ((asleep(s.pose) ? 1 : 0) - sleep) * (still ? 1 : k);
    gl.uniform2f(u.uRes, canvas!.width, canvas!.height);
    // Wrapped, so the shader's half-precision time never runs out of digits on a long call.
    gl.uniform1f(u.uTime, still ? 0 : s.t % 600);
    gl.uniform1f(u.uEnergy, s.energy);
    gl.uniform1f(u.uIn, still ? 0 : s.in);
    gl.uniform1f(u.uOut, still ? 0 : s.out);
    gl.uniform1f(u.uOutSlow, s.outSlow);
    gl.uniform1f(u.uFloor, s.floor);
    gl.uniform1f(u.uLean, still ? 0 : s.lean);
    gl.uniform1f(u.uLift, still ? 0 : s.lift);
    gl.uniform1f(u.uBreath, still ? 0 : s.breath);
    gl.uniform1f(u.uThink, think);
    gl.uniform1f(u.uSleep, sleep);
    gl.uniform1f(u.uOnset, still ? 0 : s.onset);
    gl.uniform4f(u.uBands, s.bands[0], s.bands[1], s.bands[2], s.bands[3]);
    gl.uniform1f(u.uBand4, s.bands[4]);
    gl.uniform2f(u.uDrift, still ? 0 : s.drift[0], still ? 0 : s.drift[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  return {
    mount(el, o) {
      host = el;
      canvas = document.createElement('canvas');
      const ctx = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power', premultipliedAlpha: false, preserveDrawingBuffer: false });
      if (!ctx) throw new Error('no webgl');
      gl = ctx;
      const shader = (type: number, src: string) => {
        const sh = ctx.createShader(type)!;
        ctx.shaderSource(sh, src);
        ctx.compileShader(sh);
        if (!ctx.getShaderParameter(sh, ctx.COMPILE_STATUS)) throw new Error(ctx.getShaderInfoLog(sh) || 'shader');
        return sh;
      };
      const prog = ctx.createProgram()!;
      ctx.attachShader(prog, shader(ctx.VERTEX_SHADER, VERT));
      ctx.attachShader(prog, shader(ctx.FRAGMENT_SHADER, FRAG));
      ctx.linkProgram(prog);
      if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) throw new Error('link');
      ctx.useProgram(prog);
      // One triangle that covers the whole square.
      const buf = ctx.createBuffer();
      ctx.bindBuffer(ctx.ARRAY_BUFFER, buf);
      ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), ctx.STATIC_DRAW);
      const loc = ctx.getAttribLocation(prog, 'p');
      ctx.enableVertexAttribArray(loc);
      ctx.vertexAttribPointer(loc, 2, ctx.FLOAT, false, 0, 0);
      u = Object.fromEntries(['uRes', 'uTime', 'uEnergy', 'uIn', 'uOut', 'uOutSlow', 'uFloor', 'uLean', 'uLift', 'uBreath', 'uThink', 'uSleep', 'uOnset', 'uBands', 'uBand4', 'uDrift', 'uInk', 'uSpark', 'uDeep'].map((n) => [n, ctx.getUniformLocation(prog, n)]));
      el.appendChild(canvas);
      // The tile's own colours: white ink, the spark at full strength, the black tile.
      ctx.uniform3f(u.uInk, ...tokenRgb(el, '--brand-deep-ink'));
      ctx.uniform3f(u.uSpark, ...tokenRgb(el, '--brand-glow'));
      ctx.uniform3f(u.uDeep, ...tokenRgb(el, '--brand-deep'));
      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        lost = true;
        host?.dispatchEvent(new Event('presence-fallback'));
      });
      setup(o.size, o.dpr);
    },
    frame: (s) => draw(s, false),
    still: (s) => draw(s, true),
    resize: setup,
    unmount() {
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      canvas?.remove();
      canvas = null;
      gl = null;
      host = null;
    },
  };
}
