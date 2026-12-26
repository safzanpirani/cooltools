// Thin layer over WebGL2: programs that compile without blocking, and a pool
// of render targets shared by every effect.
import { VERT } from "./glsl";

export type Format = "rgba16f" | "rgba8" | "rg32ui";

export interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
  fmt: Format;
}

export interface Prog {
  prog: WebGLProgram;
  ready: boolean;
  error: string | null;
  used: number;
  locs: Map<string, WebGLUniformLocation | null>;
  shaders: WebGLShader[];
  src: string;
}

type Value = number | readonly number[];

const COMPLETION_STATUS = 0x91b1;
const MAX_PROGRAMS = 140;

export class Gpu {
  readonly gl: WebGL2RenderingContext;
  readonly float: boolean;
  private parallel: boolean;
  private vao: WebGLVertexArrayObject;
  private vert: WebGLShader;
  private programs = new Map<string, Prog>();
  private free: Target[] = [];
  private live = new Set<Target>();
  private clock = 0;
  // exports, and a canvas just cleared by a resize, set `wait` and block on
  // shaders; other live frames learn from `missing` that a pass was skipped
  // because its shader is not ready
  wait = false;
  missing = false;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.float = !!gl.getExtension("EXT_color_buffer_float") || !!gl.getExtension("EXT_color_buffer_half_float");
    this.parallel = !!gl.getExtension("KHR_parallel_shader_compile");
    this.vao = gl.createVertexArray()!;
    this.vert = gl.createShader(gl.VERTEX_SHADER)!;
    gl.shaderSource(this.vert, VERT);
    gl.compileShader(this.vert);
  }

  // Returns a program, starting its compile on first sight. `ready` turns true
  // once the driver has finished; `wait` blocks until it has.
  program(key: string, src: string | (() => string), wait = false): Prog {
    const gl = this.gl;
    let p = this.programs.get(key);
    if (!p) {
      const text = typeof src === "string" ? src : src();
      const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
      gl.shaderSource(fs, text);
      gl.compileShader(fs);
      const prog = gl.createProgram()!;
      gl.attachShader(prog, this.vert);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      p = { prog, ready: false, error: null, used: ++this.clock, locs: new Map(), shaders: [fs], src: text };
      this.programs.set(key, p);
      if (this.programs.size > MAX_PROGRAMS) this.evict();
    }
    p.used = ++this.clock;
    if (!p.ready) {
      if (!wait && this.parallel && !gl.getProgramParameter(p.prog, COMPLETION_STATUS)) return p;
      if (!gl.getProgramParameter(p.prog, gl.LINK_STATUS) && !gl.isContextLost()) {
        p.error = gl.getShaderInfoLog(p.shaders[0]) || gl.getProgramInfoLog(p.prog) || "shader failed";
        // "@" marks code written by the user, whose errors show in the editor
        if (!key.includes("@")) console.error(`shader ${key}: ${p.error}`);
      }
      p.shaders.forEach((s) => gl.deleteShader(s));
      p.shaders = [];
      p.ready = true;
    }
    return p;
  }

  private evict() {
    const old = [...this.programs.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, 30);
    for (const [key, p] of old) {
      this.gl.deleteProgram(p.prog);
      this.programs.delete(key);
    }
  }

  loc(p: Prog, name: string): WebGLUniformLocation | null {
    let l = p.locs.get(name);
    if (l === undefined) {
      l = this.gl.getUniformLocation(p.prog, name);
      p.locs.set(name, l);
    }
    return l;
  }

  set(p: Prog, name: string, v: Value) {
    const l = this.loc(p, name);
    if (!l) return;
    const gl = this.gl;
    if (typeof v === "number") gl.uniform1f(l, v);
    else if (v.length === 2) gl.uniform2f(l, v[0], v[1]);
    else if (v.length === 3) gl.uniform3f(l, v[0], v[1], v[2]);
    else gl.uniform4f(l, v[0], v[1], v[2], v[3]);
  }

  setInt(p: Prog, name: string, v: number) {
    const l = this.loc(p, name);
    if (l) this.gl.uniform1i(l, v);
  }

  tex(p: Prog, name: string, texture: WebGLTexture, unit: number) {
    const l = this.loc(p, name);
    if (!l) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(l, unit);
  }

  bind(p: Prog, target: Target | null, w = target?.w ?? 0, h = target?.h ?? 0) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
    // tile-based phone GPUs skip loading the old pixels back
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [target ? gl.COLOR_ATTACHMENT0 : gl.COLOR]);
    gl.viewport(0, 0, w, h);
    gl.useProgram(p.prog);
    gl.bindVertexArray(this.vao);
  }

  draw() {
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }

  // One-line full-screen pass for the preps.
  run(
    key: string,
    src: string,
    target: Target,
    textures: Record<string, WebGLTexture>,
    uniforms: Record<string, Value> = {},
    ints: Record<string, number> = {},
  ) {
    const p = this.program(key, src, this.wait);
    if (!p.ready) {
      this.missing = true;
      return;
    }
    this.bind(p, target);
    let unit = 0;
    for (const name in textures) this.tex(p, name, textures[name], unit++);
    for (const name in uniforms) this.set(p, name, uniforms[name]);
    for (const name in ints) this.setInt(p, name, ints[name]);
    this.draw();
  }

  createTexture(filter: number): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  take(w: number, h: number, fmt: Format = "rgba16f"): Target {
    const gl = this.gl;
    if (fmt === "rgba16f" && !this.float) fmt = "rgba8";
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    const i = this.free.findIndex((t) => t.w === w && t.h === h && t.fmt === fmt);
    let t: Target;
    if (i >= 0) t = this.free.splice(i, 1)[0];
    else {
      const internal = fmt === "rgba16f" ? gl.RGBA16F : fmt === "rgba8" ? gl.RGBA8 : gl.RG32UI;
      const tex = this.createTexture(fmt === "rg32ui" ? gl.NEAREST : gl.LINEAR);
      gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      t = { tex, fbo, w, h, fmt };
    }
    this.live.add(t);
    return t;
  }

  give(t: Target | null | undefined) {
    if (!t || !this.live.delete(t)) return;
    this.free.push(t);
  }

  clear(t: Target) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  // Drop pooled targets nobody took since the last trim.
  trim(keep = 0) {
    while (this.free.length > keep) {
      const t = this.free.shift()!;
      this.gl.deleteFramebuffer(t.fbo);
      this.gl.deleteTexture(t.tex);
    }
  }

  get stats() {
    const bytes = (t: Target) => t.w * t.h * (t.fmt === "rgba8" ? 4 : 8);
    const all = [...this.live, ...this.free];
    return { programs: this.programs.size, targets: all.length, targetMB: all.reduce((s, t) => s + bytes(t), 0) / 1e6 };
  }

  dispose() {
    const gl = this.gl;
    for (const p of this.programs.values()) gl.deleteProgram(p.prog);
    this.programs.clear();
    for (const t of this.live) this.free.push(t);
    this.live.clear();
    this.trim();
    gl.deleteShader(this.vert);
    gl.deleteVertexArray(this.vao);
  }
}
