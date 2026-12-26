// GPU (and one WASM) work that runs ahead of an effect's shader: fluid
// simulation, echoes, wide glow, height maps, sorting and error diffusion.
// State lives per pipeline node and is dropped when the node goes away.
import type { PipelineNode, PrepKind } from "../effects/types";
import { diffusePixels, pixelsReady } from "../wasm/pixels";
import { HEAD } from "./glsl";
import type { Gpu, Target } from "./gpu";

export interface Stir {
  // pointer travel since the last frame, 0..1 with y up
  x: number;
  y: number;
  dx: number;
  dy: number;
}

export interface PrepContext {
  gpu: Gpu;
  node: PipelineNode;
  // the picture as this node receives it (only for kinds that need it)
  input: { tex: WebGLTexture; w: number; h: number } | null;
  // the untouched source picture, for motion
  source: WebGLTexture;
  virtual: readonly [number, number];
  time: number;
  dt: number;
  // false for an export or a redraw at rest: use the state on screen, do not advance it
  step: boolean;
  still: boolean;
  thumb: boolean;
  // 0..1, how much of the frame budget the machine has shown it can carry
  level: number;
  stirs: readonly Stir[];
}

export interface Prep {
  run(c: PrepContext): void;
  textures: Record<string, WebGLTexture>;
  // ms after the last change during which the node still moves by itself
  settle: number;
  dispose(gpu: Gpu): void;
}

const num = (node: PipelineNode, name: string) => Number(node.params[name] ?? 0);
const OUT4 = "out vec4 outColor;\n";
const fit = (long: number, v: readonly [number, number]): [number, number] => {
  const k = long / Math.max(v[0], v[1]);
  return [Math.max(4, Math.round(v[0] * k)), Math.max(4, Math.round(v[1] * k))];
};

class Pair {
  a: Target | null = null;
  b: Target | null = null;
  ensure(gpu: Gpu, w: number, h: number): boolean {
    if (this.a && this.a.w === w && this.a.h === h) return false;
    this.free(gpu);
    this.a = gpu.take(w, h);
    this.b = gpu.take(w, h);
    gpu.clear(this.a);
    gpu.clear(this.b);
    return true;
  }
  swap() {
    [this.a, this.b] = [this.b, this.a];
  }
  free(gpu: Gpu) {
    gpu.give(this.a);
    gpu.give(this.b);
    this.a = this.b = null;
  }
}

// ---------------------------------------------------------------- liquid

const FLUID_HEAD = `${HEAD}${OUT4}
uniform sampler2D uVel, uAux;
uniform vec2 uCell, uAsp;
uniform float uDt;
`;

const FLUID = {
  advect: `${FLUID_HEAD}
uniform float uDamp;
void main(){
  vec2 v = texture(uVel, vTexCoord).xy;
  vec2 p = vTexCoord - v / uAsp * uDt;
  outColor = vec4(texture(uVel, p).xy * uDamp, 0.0, 1.0);
}`,
  splat: `${FLUID_HEAD}
uniform vec4 uSeg;
uniform vec2 uPush;
uniform float uRadius;
void main(){
  vec2 p = vTexCoord * uAsp, a = uSeg.xy * uAsp, b = uSeg.zw * uAsp;
  vec2 ab = b - a;
  float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  float d = length(p - a - ab * t);
  vec2 v = texture(uVel, vTexCoord).xy;
  float w = exp(-d * d / (uRadius * uRadius));
  outColor = vec4(mix(v, uPush, w * 0.85), 0.0, 1.0);
}`,
  forces: `${FLUID_HEAD}
uniform float uCurl, uDrift, uTime, uMotion;
uniform sampler2D uNow, uThen;
float curlAt(vec2 p){
  return (texture(uVel, p + vec2(uCell.x, 0.0)).y - texture(uVel, p - vec2(uCell.x, 0.0)).y)
       - (texture(uVel, p + vec2(0.0, uCell.y)).x - texture(uVel, p - vec2(0.0, uCell.y)).x);
}
float hill(vec2 p, float t){
  return sin(p.x * 3.1 + t) * cos(p.y * 2.7 - t * 0.8) + 0.6 * sin(p.x * 6.3 - t * 1.3 + p.y * 4.1) + 0.4 * cos(p.y * 9.1 + t * 0.9 - p.x * 5.3);
}
void main(){
  vec2 p = vTexCoord;
  vec2 v = texture(uVel, p).xy;
  float c = curlAt(p);
  vec2 n = vec2(abs(curlAt(p + vec2(0.0, uCell.y))) - abs(curlAt(p - vec2(0.0, uCell.y))),
                abs(curlAt(p - vec2(uCell.x, 0.0))) - abs(curlAt(p + vec2(uCell.x, 0.0))));
  n /= length(n) + 1e-4;
  v += n * c * uCurl * uDt;
  vec2 q = p * uAsp; float e = 0.02;
  vec2 swirl = vec2(hill(q + vec2(0.0, e), uTime) - hill(q - vec2(0.0, e), uTime),
                    hill(q - vec2(e, 0.0), uTime) - hill(q + vec2(e, 0.0), uTime)) / (2.0 * e);
  v += swirl * uDrift * uDt;
  if (uMotion > 0.0) {
    vec2 s = uCell * 1.5;
    float now = texture(uNow, p).r;
    vec2 g = vec2(texture(uNow, p + vec2(s.x, 0.0)).r - texture(uNow, p - vec2(s.x, 0.0)).r,
                  texture(uNow, p + vec2(0.0, s.y)).r - texture(uNow, p - vec2(0.0, s.y)).r);
    float it = now - texture(uThen, p).r;
    // film grain and compression noise are not motion
    it = sign(it) * max(abs(it) - 0.025, 0.0);
    v += clamp(-it * g / (dot(g, g) + 0.012), -1.5, 1.5) * uMotion * 0.5;
  }
  outColor = vec4(clamp(v, -4.0, 4.0), 0.0, 1.0);
}`,
  divergence: `${FLUID_HEAD}
void main(){
  float l = texture(uVel, vTexCoord - vec2(uCell.x, 0.0)).x, r = texture(uVel, vTexCoord + vec2(uCell.x, 0.0)).x;
  float b = texture(uVel, vTexCoord - vec2(0.0, uCell.y)).y, t = texture(uVel, vTexCoord + vec2(0.0, uCell.y)).y;
  vec2 c = texture(uVel, vTexCoord).xy;
  if (vTexCoord.x < uCell.x) l = -c.x; if (vTexCoord.x > 1.0 - uCell.x) r = -c.x;
  if (vTexCoord.y < uCell.y) b = -c.y; if (vTexCoord.y > 1.0 - uCell.y) t = -c.y;
  outColor = vec4(0.5 * (r - l + t - b), 0.0, 0.0, 1.0);
}`,
  pressure: `${FLUID_HEAD}
void main(){
  float l = texture(uVel, vTexCoord - vec2(uCell.x, 0.0)).x, r = texture(uVel, vTexCoord + vec2(uCell.x, 0.0)).x;
  float b = texture(uVel, vTexCoord - vec2(0.0, uCell.y)).x, t = texture(uVel, vTexCoord + vec2(0.0, uCell.y)).x;
  outColor = vec4((l + r + b + t - texture(uAux, vTexCoord).x) * 0.25, 0.0, 0.0, 1.0);
}`,
  project: `${FLUID_HEAD}
void main(){
  vec2 g = vec2(texture(uAux, vTexCoord + vec2(uCell.x, 0.0)).x - texture(uAux, vTexCoord - vec2(uCell.x, 0.0)).x,
                texture(uAux, vTexCoord + vec2(0.0, uCell.y)).x - texture(uAux, vTexCoord - vec2(0.0, uCell.y)).x);
  outColor = vec4(texture(uVel, vTexCoord).xy - 0.5 * g, 0.0, 1.0);
}`,
  // uAux carries, for every point, how far its pixel has been dragged
  carry: `${FLUID_HEAD}
uniform float uKeep;
void main(){
  vec2 move = texture(uVel, vTexCoord).xy / uAsp * uDt;
  outColor = vec4((texture(uAux, vTexCoord - move).xy - move) * uKeep, 0.0, 1.0);
}`,
  luma: `${HEAD}${OUT4}
uniform sampler2D uTexture;
void main(){ outColor = vec4(dot(texture(uTexture, vTexCoord).rgb, vec3(0.299, 0.587, 0.114)), 0.0, 0.0, 1.0); }`,
  // a fixed stir, so the small preview shows what the effect does
  demo: `${HEAD}${OUT4}
void main(){
  vec2 p = vTexCoord - vec2(0.55, 0.48);
  float r = length(p);
  float a = 2.6 * exp(-r * r * 14.0);
  mat2 m = mat2(cos(a), sin(a), -sin(a), cos(a));
  outColor = vec4(m * p - p + 0.03 * sin(vTexCoord.yx * 14.0), 0.0, 1.0);
}`,
};

class Liquid implements Prep {
  textures: Record<string, WebGLTexture> = {};
  settle = 0;
  private vel = new Pair();
  private field = new Pair();
  private pressure = new Pair();
  private luma = new Pair();
  private hasLuma = false;

  run(c: PrepContext) {
    const { gpu, node } = c;
    const [vw, vh] = fit(160, c.virtual);
    const [fw, fh] = fit(c.thumb ? 128 : 384, c.virtual);
    this.field.ensure(gpu, fw, fh);
    if (c.thumb) {
      gpu.run("fluid.demo", FLUID.demo, this.field.a!, {});
      this.textures = { uField: this.field.a!.tex };
      return;
    }
    this.vel.ensure(gpu, vw, vh);
    this.pressure.ensure(gpu, vw, vh);
    const drift = num(node, "uDrift"), motion = num(node, "uMotion"), heal = num(node, "uHeal");
    this.settle = drift > 0 ? Infinity : heal > 0.02 ? 1500 + 3500 / heal : 9000;
    if (c.step && c.dt > 0) {
      const dt = Math.min(c.dt, 1 / 30);
      const cell = [1 / vw, 1 / vh] as const;
      const long = Math.max(c.virtual[0], c.virtual[1]);
      const asp = [c.virtual[0] / long, c.virtual[1] / long] as const;
      const base = { uCell: cell, uDt: dt, uAsp: asp };
      const vel = this.vel;
      const step = (key: keyof typeof FLUID, tex: Record<string, WebGLTexture>, u: Record<string, number | readonly number[]> = {}) => {
        gpu.run(`fluid.${key}`, FLUID[key], vel.b!, { uVel: vel.a!.tex, ...tex }, { ...base, ...u });
        vel.swap();
      };
      step("advect", {}, { uDamp: Math.exp(-dt * (0.7 + heal * 1.4)) });
      const force = num(node, "uForce");
      for (const s of c.stirs) {
        const push = [((s.dx * asp[0]) / dt) * force * 0.9, ((s.dy * asp[1]) / dt) * force * 0.9];
        const len = Math.hypot(push[0], push[1]);
        const cap = len > 5 ? 5 / len : 1;
        step("splat", {}, { uSeg: [s.x - s.dx, s.y - s.dy, s.x, s.y], uPush: [push[0] * cap, push[1] * cap], uRadius: 0.05 });
      }
      let motionTex: Record<string, WebGLTexture> = {};
      if (motion > 0) {
        this.luma.ensure(gpu, vw, vh);
        this.luma.swap();
        gpu.run("fluid.luma", FLUID.luma, this.luma.a!, { uTexture: c.source });
        motionTex = { uNow: this.luma.a!.tex, uThen: this.luma.b!.tex };
      }
      step("forces", motionTex, {
        uCurl: num(node, "uSwirl") * 9,
        uDrift: drift * 0.4,
        uTime: c.time * 0.35,
        uMotion: motion > 0 && this.hasLuma ? motion : 0,
      });
      this.hasLuma = motion > 0;
      const div = gpu.take(vw, vh);
      gpu.run("fluid.divergence", FLUID.divergence, div, { uVel: vel.a!.tex }, base);
      // the last frame's pressure is the first guess, so few rounds are enough
      for (let i = c.level < 0.6 ? 5 : 9; i > 0; i--) {
        gpu.run("fluid.pressure", FLUID.pressure, this.pressure.b!, { uVel: this.pressure.a!.tex, uAux: div.tex }, base);
        this.pressure.swap();
      }
      step("project", { uAux: this.pressure.a!.tex });
      gpu.give(div);
      gpu.run("fluid.carry", FLUID.carry, this.field.b!, { uVel: vel.a!.tex, uAux: this.field.a!.tex }, { uDt: dt, uAsp: asp, uKeep: Math.exp(-dt * (0.08 + heal * heal * 7)) });
      this.field.swap();
    }
    this.textures = { uField: this.field.a!.tex };
  }

  dispose(gpu: Gpu) {
    this.vel.free(gpu);
    this.field.free(gpu);
    this.pressure.free(gpu);
    this.luma.free(gpu);
  }
}

// ---------------------------------------------------------------- trails

const TRAIL = `${HEAD}${OUT4}
uniform sampler2D uTexture, uOld;
uniform float uKeep, uZoom, uSpin, uHue, uBlend, uFresh, uAspect;
vec3 turn(vec3 c, float h){
  const vec3 k = vec3(0.57735);
  float ca = cos(h), sa = sin(h);
  return c * ca + cross(k, c) * sa + k * dot(k, c) * (1.0 - ca);
}
void main(){
  vec3 now = texture(uTexture, vTexCoord).rgb;
  vec2 p = (vTexCoord - 0.5) * vec2(uAspect, 1.0);
  float c = cos(uSpin), s = sin(uSpin);
  p = mat2(c, s, -s, c) * p * uZoom / vec2(uAspect, 1.0) + 0.5;
  vec3 old = max(turn(texture(uOld, p).rgb, uHue), 0.0);
  vec2 inside = step(vec2(0.0), p) * step(p, vec2(1.0));
  float in01 = inside.x * inside.y;
  vec3 r;
  if (uFresh > 0.5) r = now;
  else if (uBlend < 0.5) r = max(now, old * uKeep * in01);
  else if (uBlend < 1.5) r = min(now, 1.0 - (1.0 - old) * uKeep * in01);
  else r = mix(now, old, uKeep * in01);
  outColor = vec4(r, 1.0);
}`;

class Trails implements Prep {
  textures: Record<string, WebGLTexture> = {};
  settle = 4000;
  private hist = new Pair();

  run(c: PrepContext) {
    const { gpu, node } = c;
    const input = c.input!;
    const long = Math.max(input.w, input.h);
    const [w, h] = c.step || !this.hist.a ? fit(Math.min(long, 1600), [input.w, input.h]) : [this.hist.a.w, this.hist.a.h];
    // quality changes while playing must not wipe the echo
    const keepSize = this.hist.a && Math.abs(this.hist.a.w / this.hist.a.h - w / h) < 0.02;
    const fresh = keepSize ? false : this.hist.ensure(gpu, w, h);
    // it sharpens with the picture though, and stays that sharp
    const old = this.hist.a!;
    const [tw, th] = w > old.w ? [w, h] : [old.w, old.h];
    if (c.step || fresh) {
      if (this.hist.b!.w !== tw || this.hist.b!.h !== th) {
        gpu.give(this.hist.b);
        this.hist.b = gpu.take(tw, th);
      }
      const k = Math.min(3, Math.max(0.2, c.dt * 60)) || 1;
      const pass = (first: boolean, kk: number) => {
        gpu.run("trail", TRAIL, this.hist.b!, { uTexture: input.tex, uOld: this.hist.a!.tex }, {
          uKeep: Math.pow(0.8 + 0.195 * Math.pow(num(node, "uKeep"), 0.7), kk),
          uZoom: 1 - num(node, "uZoom") * 0.045 * kk,
          uSpin: num(node, "uSpin") * 0.06 * kk,
          uHue: num(node, "uHueDrift") * 0.13 * kk,
          uBlend: num(node, "uBlend"),
          uFresh: first ? 1 : 0,
          uAspect: input.w / input.h,
        });
        this.hist.swap();
      };
      pass(fresh, k);
      if (c.thumb) for (let i = 0; i < 26; i++) pass(false, 1.4);
    }
    this.textures = { uTrail: this.hist.a!.tex };
  }

  dispose(gpu: Gpu) {
    this.hist.free(gpu);
  }
}

// ---------------------------------------------------------------- glow

const GLOW = {
  first: `${HEAD}${OUT4}
uniform sampler2D uTexture; uniform vec2 uCell; uniform float uFrom;
void main(){
  vec3 s = vec3(0.0);
  for (int x = 0; x < 3; x++) for (int y = 0; y < 3; y++)
    s += min(texture(uTexture, vTexCoord + (vec2(float(x), float(y)) - 1.0) * uCell * 0.34).rgb, 1.5);
  s /= 9.0;
  float l = max(s.r, max(s.g, s.b));
  float k = smoothstep(uFrom - 0.12, uFrom + 0.22, l);
  outColor = vec4(s * k * k, 1.0);
}`,
  down: `${HEAD}${OUT4}
uniform sampler2D uTexture; uniform vec2 uCell;
void main(){
  vec3 s = texture(uTexture, vTexCoord).rgb * 4.0;
  for (int i = 0; i < 4; i++) {
    vec2 o = vec2(i < 2 ? -1.0 : 1.0, (i & 1) == 0 ? -1.0 : 1.0);
    s += texture(uTexture, vTexCoord + o * uCell * 0.5).rgb * 1.0;
    s += texture(uTexture, vTexCoord + o.yx * uCell * 0.25).rgb * 1.0;
  }
  outColor = vec4(s / 12.0, 1.0);
}`,
  up: `${HEAD}${OUT4}
uniform sampler2D uTexture, uBase; uniform vec2 uCell; uniform float uWide, uOwn;
void main(){
  vec3 s = texture(uTexture, vTexCoord).rgb * 4.0;
  s += (texture(uTexture, vTexCoord + vec2(uCell.x, 0.0)).rgb + texture(uTexture, vTexCoord - vec2(uCell.x, 0.0)).rgb
     + texture(uTexture, vTexCoord + vec2(0.0, uCell.y)).rgb + texture(uTexture, vTexCoord - vec2(0.0, uCell.y)).rgb) * 2.0;
  s += texture(uTexture, vTexCoord + uCell).rgb + texture(uTexture, vTexCoord - uCell).rgb
     + texture(uTexture, vTexCoord + vec2(uCell.x, -uCell.y)).rgb + texture(uTexture, vTexCoord + vec2(-uCell.x, uCell.y)).rgb;
  outColor = vec4(texture(uBase, vTexCoord).rgb * uOwn + s / 16.0 * uWide, 1.0);
}`,
};

class Glow implements Prep {
  textures: Record<string, WebGLTexture> = {};
  settle = 0;
  private out: Target | null = null;

  run(c: PrepContext) {
    const { gpu, node } = c;
    const input = c.input!;
    gpu.give(this.out);
    // the halo is smooth, so its size never depends on the output size
    const sizes: [number, number][] = [];
    for (let long = c.thumb ? 128 : 512; sizes.length < 7 && long >= 10; long /= 2) sizes.push(fit(long, c.virtual));
    const levels = sizes.map(([w, h]) => gpu.take(w, h));
    const cell = (t: Target) => [1 / t.w, 1 / t.h] as const;
    gpu.run("glow.first", GLOW.first, levels[0], { uTexture: input.tex }, { uCell: cell(levels[0]), uFrom: num(node, "uFrom") });
    for (let i = 1; i < levels.length; i++) {
      gpu.run("glow.down", GLOW.down, levels[i], { uTexture: levels[i - 1].tex }, { uCell: cell(levels[i]) });
    }
    const size = num(node, "uSize");
    let acc = levels[levels.length - 1];
    for (let i = levels.length - 2; i >= 0; i--) {
      const next = gpu.take(levels[i].w, levels[i].h);
      gpu.run("glow.up", GLOW.up, next, { uTexture: acc.tex, uBase: levels[i].tex }, {
        uCell: cell(acc),
        uWide: 0.35 + size * 0.62,
        uOwn: 0.75 - size * 0.5,
      });
      if (acc !== levels[levels.length - 1]) gpu.give(acc);
      acc = next;
    }
    levels.forEach((l) => gpu.give(l));
    this.out = acc;
    this.textures = { uHalo: acc.tex };
  }

  dispose(gpu: Gpu) {
    gpu.give(this.out);
    this.out = null;
  }
}

// ---------------------------------------------------------------- relief

const HEIGHT = `${HEAD}${OUT4}
uniform sampler2D uTexture; uniform vec2 uStep; uniform float uFirst;
void main(){
  float s = 0.0, w = 0.0;
  for (int i = -7; i <= 7; i++) {
    float k = exp(-float(i * i) / 18.0);
    vec4 t = texture(uTexture, vTexCoord + uStep * float(i));
    s += (uFirst > 0.5 ? dot(t.rgb, vec3(0.299, 0.587, 0.114)) : t.r) * k; w += k;
  }
  outColor = vec4(s / w, 0.0, 0.0, 1.0);
}`;

class Relief implements Prep {
  textures: Record<string, WebGLTexture> = {};
  settle = 0;
  private out: Target | null = null;

  run(c: PrepContext) {
    const { gpu, node } = c;
    gpu.give(this.out);
    const [w, h] = fit(c.thumb ? 200 : 720, c.virtual);
    const a = gpu.take(w, h);
    const b = gpu.take(w, h);
    const r = 0.35 + num(node, "uSmooth") * 3.2;
    gpu.run("height", HEIGHT, a, { uTexture: c.input!.tex }, { uStep: [r / w, 0], uFirst: 1 });
    gpu.run("height", HEIGHT, b, { uTexture: a.tex }, { uStep: [0, r / h], uFirst: 0 });
    gpu.give(a);
    this.out = b;
    this.textures = { uHeight: b.tex };
  }

  dispose(gpu: Gpu) {
    gpu.give(this.out);
    this.out = null;
  }
}

// ---------------------------------------------------------------- pixel sort
// A bitonic network over whole lines. Every texel carries a 32-bit key,
// (start of its streak << 16 | brightness), so one sort of the full line
// sorts each streak in place and leaves the rest where it was.

const SORT_HEAD = `${HEAD}
out uvec2 outKey;
uniform highp usampler2D uKeys;
uniform int uAxis, uLen;
ivec2 at(int i){ ivec2 p = ivec2(gl_FragCoord.xy); if (uAxis == 0) p.x = i; else p.y = i; return p; }
int here(){ return uAxis == 0 ? int(gl_FragCoord.x) : int(gl_FragCoord.y); }
uint pack(vec3 c){ uvec3 q = uvec3(clamp(c, 0.0, 1.0) * vec3(2047.0, 2047.0, 1023.0) + 0.5); return (q.r << 21) | (q.g << 10) | q.b; }
`;
const SORT = {
  start: `${SORT_HEAD}
uniform sampler2D uTexture;
uniform float uLow, uHigh, uLength, uUp;
vec3 pick(int i){ ivec2 p = at(i); return clamp(texture(uTexture, (vec2(p) + 0.5) / vec2(textureSize(uKeys, 0))).rgb, 0.0, 1.0); }
bool inRange(vec3 c){ float l = dot(c, vec3(0.299, 0.587, 0.114)); return l >= uLow && l <= uHigh; }
float h(float n){ return fract(sin(n * 78.233) * 43758.5453); }
void main(){
  int i = here();
  float line = uAxis == 0 ? floor(gl_FragCoord.y) : floor(gl_FragCoord.x);
  vec3 c = pick(i);
  bool on = inRange(c);
  float len = max(4.0, uLength * float(uLen) * (0.35 + 0.65 * h(line + 0.5)));
  float shift = h(line + 17.0) * len;
  bool cut = floor((float(i) + shift) / len) != floor((float(i) - 1.0 + shift) / len);
  bool edge = i == 0 || cut || inRange(pick(i - 1)) != on;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  if (uUp > 0.5) l = 1.0 - l;
  uint v = on ? uint(l * 65535.0) : uint(i);
  outKey = uvec2((edge ? uint(i) << 16 : 0u) | v, pack(c));
}`,
  spread: `${SORT_HEAD}
uniform int uHop;
void main(){
  int i = here();
  uvec2 k = texelFetch(uKeys, at(i), 0).xy;
  uint s = k.x >> 16;
  for (int n = 1; n < 4; n++) { int j = i - uHop * n; if (j >= 0) s = max(s, texelFetch(uKeys, at(j), 0).x >> 16); }
  outKey = uvec2((s << 16) | (k.x & 0xffffu), k.y);
}`,
  // compare with a partner; keep the smaller key on the lower side
  swap: `${SORT_HEAD}
uniform int uFlipMask;
void main(){
  int i = here();
  int j = i ^ uFlipMask;
  uvec2 a = texelFetch(uKeys, at(i), 0).xy;
  if (j >= uLen) { outKey = a; return; }
  uvec2 b = texelFetch(uKeys, at(j), 0).xy;
  bool keep = i < j ? a.x <= b.x : a.x >= b.x;
  outKey = keep ? a : b;
}`,
  // two compare steps in one pass (4 reads, half the passes)
  swap2: `${SORT_HEAD}
uniform int uFlipMask, uNext;
uvec2 get(int i){ return texelFetch(uKeys, at(i), 0).xy; }
uvec2 step1(int i){
  int j = i ^ uFlipMask;
  uvec2 a = get(i), b = get(j);
  return (i < j ? a.x <= b.x : a.x >= b.x) ? a : b;
}
void main(){
  int i = here();
  int j = i ^ uNext;
  uvec2 a = step1(i), b = step1(j);
  outKey = (i < j ? a.x <= b.x : a.x >= b.x) ? a : b;
}`,
  show: `${HEAD}${OUT4}
uniform highp usampler2D uKeys;
void main(){
  uint q = texelFetch(uKeys, ivec2(gl_FragCoord.xy), 0).y;
  outColor = vec4(vec3(float(q >> 21), float((q >> 10) & 2047u), float(q & 1023u)) / vec3(2047.0, 2047.0, 1023.0), 1.0);
}`,
};

class PixelSort implements Prep {
  textures: Record<string, WebGLTexture> = {};
  settle = 0;
  private out: Target | null = null;

  run(c: PrepContext) {
    const { gpu, node } = c;
    const input = c.input!;
    gpu.give(this.out);
    const dir = num(node, "uDir");
    const axis = dir < 1.5 ? 1 : 0;
    // moving pictures sort half as many pixels per line, a quarter of the work
    const fine = !c.step || (c.still && c.level >= 1);
    const len = c.thumb ? 128 : fine ? 1024 : 512;
    const ratio = c.virtual[0] / c.virtual[1];
    // the sorted axis is a power of two; the other keeps the picture's detail
    const cross = Math.min(c.thumb ? 180 : fine ? 1600 : 900, axis === 1 ? input.w : input.h, Math.round(len * (axis === 1 ? ratio : 1 / ratio) * 1.4));
    const w = axis === 1 ? cross : len;
    const h = axis === 1 ? len : cross;
    let a = gpu.take(w, h, "rg32ui");
    let b = gpu.take(w, h, "rg32ui");
    const go = (key: keyof typeof SORT, ints: Record<string, number>, tex: Record<string, WebGLTexture> = {}, u: Record<string, number> = {}) => {
      gpu.run(`sort.${key}`, SORT[key], b, { uKeys: a.tex, ...tex }, u, { uAxis: axis, uLen: len, ...ints });
      [a, b] = [b, a];
    };
    // rows run bottom to top in GL, so "Down" and "Left" put light pixels first
    go("start", {}, { uTexture: input.tex }, {
      uLow: num(node, "uLow"),
      uHigh: num(node, "uHigh"),
      uLength: num(node, "uLength"),
      uUp: dir === 0 || dir === 3 ? 0 : 1,
    });
    for (let hop = 1; hop < len; hop *= 4) go("spread", { uHop: hop });
    for (let k = 2; k <= len; k *= 2) {
      const masks = [k - 1];
      for (let j = k / 4; j >= 1; j /= 2) masks.push(j);
      let i = 0;
      for (; i + 1 < masks.length; i += 2) go("swap2", { uFlipMask: masks[i], uNext: masks[i + 1] });
      if (i < masks.length) go("swap", { uFlipMask: masks[i] });
    }
    this.out = gpu.take(w, h, "rgba8");
    gpu.run("sort.show", SORT.show, this.out, { uKeys: a.tex });
    gpu.give(a);
    gpu.give(b);
    this.textures = { uSorted: this.out.tex };
  }

  dispose(gpu: Gpu) {
    gpu.give(this.out);
    this.out = null;
  }
}

// ---------------------------------------------------------------- diffusion
// Error diffusion feeds every pixel's rounding error to its neighbours, one
// after another, which a GPU cannot do. The small grid is read back and run
// through the WASM kernel, then drawn with hard pixels at any output size.

const SHRINK = `${HEAD}${OUT4}
uniform sampler2D uTexture; uniform vec2 uCell;
void main(){
  vec3 s = vec3(0.0);
  for (int x = 0; x < 2; x++) for (int y = 0; y < 2; y++)
    s += texture(uTexture, vTexCoord + (vec2(float(x), float(y)) - 0.5) * uCell * 0.5).rgb;
  outColor = vec4(clamp(s * 0.25, 0.0, 1.0), 1.0);
}`;

class Diffusion implements Prep {
  textures: Record<string, WebGLTexture> = {};
  settle = 0;
  private tex: WebGLTexture | null = null;
  private size = "";
  private pixels = new Uint8Array(0);
  // a moving picture is read back one frame late, so the page never waits
  private beat = false;
  private late: { buffer: WebGLBuffer; sync: WebGLSync; size: string } | null = null;
  private palette: { key: string; at: number; data: Float32Array | null } = { key: "", at: -1, data: null };

  run(c: PrepContext) {
    const { gpu, node } = c;
    const gl = gpu.gl;
    const px = Math.max(1, num(node, "uPixel"));
    const w = Math.max(8, Math.round(c.virtual[0] / px));
    const h = Math.max(8, Math.round(c.virtual[1] / px));
    if (!pixelsReady()) {
      this.textures = { uDots: c.input!.tex };
      return;
    }
    const size = `${w}x${h}`;
    // below full size a photo is being changed too; at rest it is read at once
    const moving = c.step && (!c.still || c.level < 1) && !c.thumb && this.tex !== null && this.size === size;
    if (this.pixels.length !== w * h * 4) this.pixels = new Uint8Array(w * h * 4);
    // big grids and slower machines redraw the dots at half the rate
    if (moving && (c.level < 0.75 || w * h > 200_000) && (this.beat = !this.beat)) return;
    if (moving && this.late && gl.clientWaitSync(this.late.sync, 0, 0) === gl.TIMEOUT_EXPIRED) return;
    const small = gpu.take(w, h, "rgba8");
    gpu.run("shrink", SHRINK, small, { uTexture: c.input!.tex }, { uCell: [1 / w, 1 / h] });
    if (moving) {
      const got = this.collect(gl, size);
      const buffer = gl.createBuffer()!;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, this.pixels.length, gl.STREAM_READ);
      gl.bindFramebuffer(gl.FRAMEBUFFER, small.fbo);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.late = { buffer, sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!, size };
      gpu.give(small);
      if (!got) return;
    } else {
      this.collect(gl, "");
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
      gpu.give(small);
    }
    const which = num(node, "uPalette"), count = Math.round(num(node, "uColors"));
    const key = `${which}/${count}`;
    // colors from a moving picture follow it a few times a second
    const refresh = which === 0 && (this.palette.key !== key || !c.step || c.still || c.time - this.palette.at > 0.4 || c.time < this.palette.at);
    const out = diffusePixels(this.pixels, w, h, {
      palette: which,
      colors: count,
      method: Math.round(num(node, "uMethod")),
      spread: num(node, "uSpread"),
      reuse: refresh || this.palette.key !== key ? null : this.palette.data,
      previous: this.palette.key === key ? this.palette.data : null,
    });
    if (refresh || this.palette.key !== key) this.palette = { key, at: c.time, data: out.palette };
    if (!this.tex || this.size !== size) {
      if (this.tex) gl.deleteTexture(this.tex);
      this.tex = gpu.createTexture(gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      this.size = size;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out.pixels);
    this.textures = { uDots: this.tex };
  }

  // takes the pixels asked for last frame; false when there are none that fit
  private collect(gl: WebGL2RenderingContext, size: string): boolean {
    const late = this.late;
    if (!late) return false;
    this.late = null;
    const fits = late.size === size;
    if (fits) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, late.buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.pixels);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    }
    gl.deleteBuffer(late.buffer);
    gl.deleteSync(late.sync);
    return fits;
  }

  dispose(gpu: Gpu) {
    this.collect(gpu.gl, "");
    if (this.tex) gpu.gl.deleteTexture(this.tex);
    this.tex = null;
  }
}

const KINDS: Record<PrepKind, new () => Prep> = {
  liquid: Liquid,
  trails: Trails,
  glow: Glow,
  relief: Relief,
  sort: PixelSort,
  diffuse: Diffusion,
};

// the fluid only looks at the source, so it can sit inside a merged shader
export const needsInput = (kind: PrepKind) => kind !== "liquid";
export const createPrep = (kind: PrepKind): Prep => new KINDS[kind]();
