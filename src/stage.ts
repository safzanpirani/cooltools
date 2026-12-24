// The live picture: decides when to draw and at which size, feeds pointer and
// sound into the renderer, draws the small previews, and exports.
import { applyMods, getBands, hasLfoMods, updateBands } from "./audio";
import { EFFECT_BY_ID } from "./effects/list";
import type { PipelineNode } from "./effects/types";
import type { Target } from "./gl/gpu";
import type { Stir } from "./gl/preps";
import { onShaderErrors, Renderer, type Frame, type SceneState } from "./gl/renderer";
import { type Source, useStore } from "./store";
import { onPixelsReady } from "./wasm/pixels";

// effects think in pixels of a picture at most this long, so a stack looks the
// same on a phone, on a big screen and in the exported file
const VIRTUAL_LONG = 1600;
const MAX_LIVE_LONG = 2560;
const THUMB = { w: 216, h: 162 };
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

interface Thumb {
  canvas: HTMLCanvasElement;
  pipeline: PipelineNode[];
  scope: string;
  dirty: boolean;
  drawn: number;
}
interface Readback {
  buffer: WebGLBuffer;
  sync: WebGLSync;
  size: number;
  done: (pixels: Uint8ClampedArray<ArrayBuffer>) => void;
}
interface TimerQuery {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

export interface Picture {
  pixels: Uint8ClampedArray<ArrayBuffer>;
  w: number;
  h: number;
}

class Stage {
  canvas: HTMLCanvasElement | null = null;
  renderer: Renderer | null = null;
  // milliseconds the GPU spent on recent frames, when the browser tells
  gpuMs = 0;
  frames = 0;
  // share of full resolution being drawn right now
  quality = 1;
  lost = false;

  private raf = 0;
  private box = { w: 800, h: 500, dpr: 1 };
  private source: Source | null = null;
  private dirty = true;
  private sharp = false;
  private last = 0;
  private clock = 0;
  private touched = 0;
  private changed = 0;
  private stirs: Stir[] = [];
  private look: [number, number] = [0, 0];
  private aim: [number, number] = [0, 0];
  private aimAt = -1e9;
  private blinkAt = 2600;
  private newVideoFrame = false;
  private videoTime = -1;
  private thumbs = new Set<Thumb>();
  private reads: Readback[] = [];
  private timer: TimerQuery | null = null;
  private query: { q: WebGLQuery; scale: number } | null = null;
  private auto = 1;
  private autoAt = 0;
  private slow = 0;
  private hold: { w: number; h: number } | null = null;
  private listeners = new Set<() => void>();
  error: string | null = null;

  attach(canvas: HTMLCanvasElement): () => void {
    this.canvas = canvas;
    const lost = (e: Event) => {
      e.preventDefault();
      this.lost = true;
      this.reads = [];
      this.query = null;
      this.emit();
    };
    const restored = () => {
      this.lost = false;
      this.build();
      this.emit();
    };
    canvas.addEventListener("webglcontextlost", lost);
    canvas.addEventListener("webglcontextrestored", restored);
    const visible = () => this.wake();
    document.addEventListener("visibilitychange", visible);
    this.build();
    if (reduced.matches) useStore.getState().setPlaying(false);
    const off = [
      useStore.subscribe((s, p) => {
        if (s.source !== p.source) this.setSource(s.source);
        if (s.pipeline !== p.pipeline) this.touch();
        else if (s.compare !== p.compare || s.playing !== p.playing || s.sound !== p.sound) this.invalidate();
      }),
      onPixelsReady(() => {
        for (const t of this.thumbs) t.dirty = true;
        this.invalidate();
      }),
      onShaderErrors(() => this.emit()),
    ];
    this.setSource(useStore.getState().source);
    return () => {
      off.forEach((f) => f());
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
      document.removeEventListener("visibilitychange", visible);
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.renderer?.dispose();
      this.renderer = null;
      this.canvas = null;
    };
  }

  private build() {
    try {
      this.renderer = new Renderer(this.canvas!);
      this.timer = this.renderer.gpu.gl.getExtension("EXT_disjoint_timer_query_webgl2") as TimerQuery | null;
    } catch (e) {
      this.error = String(e);
      this.emit();
      return;
    }
    for (const t of this.thumbs) t.dirty = true;
    if (this.source) this.setSource(this.source);
    this.invalidate();
  }

  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => {
      this.listeners.delete(f);
    };
  };
  private version = 0;
  getVersion = () => this.version;
  private emit() {
    this.version++;
    this.listeners.forEach((f) => f());
  }

  // ---- inputs ----

  private setSource(source: Source | null) {
    this.source = source;
    const r = this.renderer;
    if (!source || !r || this.lost) return;
    if (source.kind === "scene") r.clearSource();
    else {
      r.mirror = source.mirror === true;
      r.setSource(source.el!, source.w, source.h, source.kind === "photo");
      this.videoTime = -1;
      if (source.el instanceof HTMLVideoElement) this.watchVideo(source.el);
    }
    r.sweep((id) => id.startsWith("stage"));
    for (const t of this.thumbs) t.dirty = true;
    this.touch();
  }

  private watchVideo(el: HTMLVideoElement) {
    if (!("requestVideoFrameCallback" in el)) return;
    const next = () => {
      if (this.source?.el !== el) return;
      this.newVideoFrame = true;
      this.wake();
      el.requestVideoFrameCallback(next);
    };
    el.requestVideoFrameCallback(next);
  }

  setBox(w: number, h: number, dpr: number) {
    if (w === this.box.w && h === this.box.h && dpr === this.box.dpr) return;
    this.box = { w, h, dpr };
    this.invalidate();
  }

  // the stack changed: keep the hand feeling fast, sharpen once it rests
  touch() {
    this.touched = this.changed = performance.now();
    this.invalidate();
  }
  invalidate() {
    this.dirty = true;
    this.wake();
  }
  wake() {
    if (!this.raf && this.canvas && !document.hidden) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  // x, y in 0..1 with y up
  stir(x: number, y: number, dx: number, dy: number) {
    this.stirs.push({ x, y, dx, dy });
    if (this.stirs.length > 12) this.stirs.splice(0, this.stirs.length - 12);
    this.touch();
  }
  lookAt(x: number, y: number) {
    this.aim = [Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, y))];
    this.aimAt = performance.now();
  }
  blink() {
    this.blinkAt = this.clock * 1000;
  }

  addThumb(canvas: HTMLCanvasElement, pipeline: PipelineNode[], scope: string): () => void {
    // setting the size clears a canvas, so a preview scrolled back in keeps its picture
    if (canvas.width !== THUMB.w) {
      canvas.width = THUMB.w;
      canvas.height = THUMB.h;
    }
    const t: Thumb = { canvas, pipeline, scope: `thumb.${scope}.`, dirty: true, drawn: 0 };
    this.thumbs.add(t);
    this.wake();
    return () => this.thumbs.delete(t);
  }

  // seconds the picture has been playing
  get now(): number {
    return this.clock;
  }

  // ---- sizes ----

  get aspect(): number {
    const s = this.source;
    if (!s) return 1.5;
    return s.kind === "scene" ? this.box.w / this.box.h : s.w / s.h;
  }
  private virtual(): [number, number] {
    const s = this.source;
    if (!s || s.kind === "scene") {
      const a = this.aspect;
      return a >= 1 ? [VIRTUAL_LONG, Math.round(VIRTUAL_LONG / a)] : [Math.round(VIRTUAL_LONG * a), VIRTUAL_LONG];
    }
    const k = Math.min(1, VIRTUAL_LONG / Math.max(s.w, s.h));
    return [Math.round(s.w * k), Math.round(s.h * k)];
  }
  private restSize(): [number, number] {
    const v = this.virtual();
    const shown = Math.max(this.box.w, this.box.h) * this.box.dpr;
    const long = Math.min(MAX_LIVE_LONG, Math.max(shown, Math.max(v[0], v[1])));
    const k = long / Math.max(v[0], v[1]);
    return [Math.round(v[0] * k), Math.round(v[1] * k)];
  }

  // Pixels a saved picture gets: all of the photo, or a large scene.
  saveSize(): [number, number] {
    const s = this.source;
    const max = Math.min(this.renderer?.maxSize ?? 4096, 8192);
    let [w, h] = s && s.kind !== "scene" ? [s.w, s.h] : this.virtual().map((n) => Math.round(n * 2.4));
    // small pictures grow to the size the effects are drawn for
    const long = Math.max(w, h);
    const k = Math.min(max / long, Math.max(1, VIRTUAL_LONG / long));
    [w, h] = [Math.round(w * k), Math.round(h * k)];
    const area = Math.sqrt(36e6 / (w * h));
    return area < 1 ? [Math.round(w * area), Math.round(h * area)] : [w, h];
  }

  // fixed size while a video is being recorded
  lockSize(on: boolean) {
    if (on) {
      const [w, h] = this.restSize();
      const k = Math.min(1, 1920 / Math.max(w, h));
      this.hold = { w: Math.round((w * k) / 2) * 2, h: Math.round((h * k) / 2) * 2 };
    } else this.hold = null;
    this.invalidate();
  }

  // ---- the loop ----

  private animated(pipeline: PipelineNode[]): boolean {
    return pipeline.some(
      (n) => n.enabled && (EFFECT_BY_ID[n.effectId]?.animated || (n.code !== undefined && n.code.includes("uTime"))),
    );
  }

  private scene(): SceneState | null {
    const s = this.source;
    if (s?.kind !== "scene") return null;
    const since = this.clock * 1000 - this.blinkAt;
    const blink = since < 0 || since > 340 ? 0 : since < 110 ? since / 110 : 1 - (since - 110) / 230;
    return { id: s.scene!, look: this.look, blink: blink * blink * (3 - 2 * blink), level: getBands().bass };
  }

  private moveScene(now: number, dt: number) {
    // follow the pointer; when it has been away, look around alone
    if (now - this.aimAt > 2600) {
      const k = Math.floor(this.clock / 1.7);
      const r = (n: number) => ((Math.sin(n * 127.1) * 43758.5453) % 1) * 1;
      this.aim = [r(k + 1) * 0.75, r(k + 77) * 0.6];
    }
    const ease = 1 - Math.exp(-dt * 13);
    this.look[0] += (this.aim[0] - this.look[0]) * ease;
    this.look[1] += (this.aim[1] - this.look[1]) * ease;
    const t = this.clock * 1000;
    if (t - this.blinkAt > 3200 + 2400 * Math.abs(Math.sin(this.blinkAt))) this.blinkAt = t;
  }

  private tick = (now: number) => {
    this.raf = 0;
    const r = this.renderer;
    if (!r || this.lost || document.hidden || !this.source) return;
    const { pipeline, playing, sound, compare } = useStore.getState();
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (playing) this.clock += dt;
    if (sound) updateBands(now);

    const s = this.source;
    const video = s.el instanceof HTMLVideoElement ? s.el : null;
    if (video) {
      const announced = typeof HTMLVideoElement.prototype.requestVideoFrameCallback === "function";
      const fresh = this.newVideoFrame || (!announced && video.currentTime !== this.videoTime);
      if (fresh && video.readyState >= 2) {
        this.newVideoFrame = false;
        this.videoTime = video.currentTime;
        r.upload(video);
        this.dirty = true;
      }
    }
    const lfo = playing && hasLfoMods(pipeline);
    const settle = r.settleTime(pipeline, "stage");
    const settling = settle > 0 && (settle === Infinity ? playing : now - this.changed < settle);
    const moving =
      (playing && (s.kind === "scene" || this.animated(pipeline))) || lfo || sound !== null || settling || this.hold !== null;
    if (s.kind === "scene" && playing) this.moveScene(now, dt);

    const busy = moving || video !== null || now - this.touched < 170;
    this.adapt(now, dt, busy);
    const want = this.hold || !busy ? 1 : this.auto;
    if (want !== this.quality) {
      this.quality = want;
      this.dirty = true;
    }
    if (this.dirty || moving || !this.sharp) {
      const [fw, fh] = this.hold ? [this.hold.w, this.hold.h] : this.restSize();
      const w = Math.max(16, Math.round(fw * want)), h = Math.max(16, Math.round(fh * want));
      const frame: Frame = {
        pipeline: sound || lfo ? applyMods(pipeline, this.clock) : pipeline,
        time: this.clock,
        dt,
        w,
        h,
        virtual: this.virtual(),
        target: null,
        split: compare,
        scene: this.scene(),
        step: true,
        still: s.kind === "photo",
        scope: "stage",
        stirs: this.stirs,
      };
      if (this.draw(r, frame)) {
        this.dirty = false;
        this.sharp = !busy;
        this.stirs.length = 0;
        this.frames++;
      }
    }
    this.pollQuery(r);
    this.pollReads(r);
    const more = this.drawThumbs(r, now, playing && s.kind !== "photo", now - this.touched < 120);
    if (moving || this.dirty || !this.sharp || more || this.reads.length || (busy && !video) || this.query) {
      this.raf = requestAnimationFrame(this.tick);
    }
  };

  private draw(r: Renderer, f: Frame): boolean {
    const gl = r.gpu.gl;
    const c = this.canvas!;
    // resizing clears the canvas, so do it only in the tick that redraws it
    const resize = c.width !== f.w || c.height !== f.h;
    if (resize) {
      c.width = f.w;
      c.height = f.h;
    }
    const timer = this.timer;
    let q: WebGLQuery | null = null;
    if (timer && !this.query) {
      q = gl.createQuery();
      if (q) gl.beginQuery(timer.TIME_ELAPSED_EXT, q);
    }
    let ok = false;
    try {
      ok = r.render(f);
      if (!ok && resize) {
        // shaders are still compiling and the canvas is blank: finish now
        ok = r.render({ ...f, wait: true });
      }
      if (ok && this.error) {
        this.error = null;
        this.emit();
      }
    } catch (e) {
      ok = true;
      const text = String(e);
      if (text !== this.error) {
        console.error(e);
        this.error = text;
        this.emit();
      }
    }
    if (q) {
      gl.endQuery(timer!.TIME_ELAPSED_EXT);
      if (ok) this.query = { q, scale: this.quality };
      else gl.deleteQuery(q);
    }
    if (resize && r.gpu.stats.targetMB > 90) r.gpu.trim(4);
    return ok;
  }

  private pollQuery(r: Renderer) {
    if (!this.query) return;
    const gl = r.gpu.gl;
    if (!gl.getQueryParameter(this.query.q, gl.QUERY_RESULT_AVAILABLE)) return;
    if (!gl.getParameter(this.timer!.GPU_DISJOINT_EXT)) {
      const ms = gl.getQueryParameter(this.query.q, gl.QUERY_RESULT) / 1e6;
      // cost at full size, assuming work grows with the pixel count
      const full = ms / (this.query.scale * this.query.scale);
      this.gpuMs = this.gpuMs === 0 ? full : this.gpuMs + (full - this.gpuMs) * 0.2;
    }
    gl.deleteQuery(this.query.q);
    this.query = null;
  }

  // Pick the resolution that keeps 60 frames a second while things move. Only
  // missed frames lower it: GPU timings also count other programs' work.
  private adapt(now: number, dt: number, busy: boolean) {
    if (!busy) return;
    this.slow += ((dt > 0.0215 ? 1 : 0) - this.slow) * 0.08;
    const since = now - this.autoAt;
    let want = this.auto;
    if (this.slow > 0.35 && since > 450) {
      const guess = this.gpuMs > 0 ? Math.sqrt(11 / this.gpuMs) : 0;
      want = this.auto * Math.min(0.85, Math.max(0.6, guess / this.auto));
    } else if (this.slow < 0.04 && since > 1600 && this.auto < 1) want = this.auto * 1.15;
    want = Math.round(Math.min(1, Math.max(0.35, want)) * 20) / 20;
    if (want !== this.auto) {
      this.auto = want;
      this.autoAt = now;
      this.slow = 0.12;
    }
  }

  // ---- previews ----

  private drawThumbs(r: Renderer, now: number, live: boolean, hands: boolean): boolean {
    if (this.thumbs.size === 0 || this.reads.length > 4) return this.thumbs.size > 0;
    let left = hands ? 0 : 2;
    let more = false;
    let oldest: Thumb | null = null;
    for (const t of this.thumbs) {
      if (t.dirty) {
        if (left <= 0) {
          more = true;
          continue;
        }
        if (this.drawThumb(r, t, now)) left--;
        else more = true;
      } else if (live && now - t.drawn > 900 && (!oldest || t.drawn < oldest.drawn)) oldest = t;
    }
    if (oldest && left === 2) this.drawThumb(r, oldest, now);
    return more;
  }

  private drawThumb(r: Renderer, t: Thumb, now: number): boolean {
    const target = r.gpu.take(THUMB.w, THUMB.h, "rgba8");
    let ok = false;
    try {
      ok = r.render({
        pipeline: t.pipeline,
        time: this.clock + 1,
        dt: 1 / 60,
        w: THUMB.w,
        h: THUMB.h,
        virtual: [340, 255],
        target,
        split: null,
        scene: this.scene(),
        step: true,
        still: true,
        thumb: true,
        scope: t.scope,
      });
    } catch {
      ok = true;
    }
    if (ok) {
      t.dirty = false;
      t.drawn = now;
      this.read(r, target, (pixels) => t.canvas.getContext("2d")?.putImageData(new ImageData(pixels, THUMB.w, THUMB.h), 0, 0));
    }
    r.gpu.give(target);
    r.sweep((id) => !id.startsWith(t.scope));
    return ok;
  }

  // ---- reading pixels without stopping the page ----

  private read(r: Renderer, t: Target, done: Readback["done"]) {
    const gl = r.gpu.gl;
    const size = t.w * t.h * 4;
    const buffer = gl.createBuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.reads.push({ buffer, sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!, size, done });
    gl.flush();
    this.wake();
  }

  private pollReads(r: Renderer) {
    const gl = r.gpu.gl;
    while (this.reads.length) {
      const job = this.reads[0];
      const state = gl.clientWaitSync(job.sync, 0, 0);
      if (state === gl.TIMEOUT_EXPIRED) return;
      this.reads.shift();
      const pixels = new Uint8ClampedArray(job.size);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, job.buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(job.buffer);
      gl.deleteSync(job.sync);
      job.done(pixels);
    }
  }

  // The picture on screen, drawn again at any size, without touching the stage.
  capture(w: number, h: number): Promise<Picture> {
    const r = this.renderer;
    if (!r || !this.source || this.lost) return Promise.reject(new Error("no picture"));
    const { pipeline, sound } = useStore.getState();
    return new Promise((resolve, reject) => {
      const target = r.gpu.take(w, h, "rgba8");
      try {
        const ok = r.render({
          pipeline: sound || hasLfoMods(pipeline) ? applyMods(pipeline, this.clock) : pipeline,
          time: this.clock,
          dt: 0,
          w,
          h,
          virtual: this.virtual(),
          target,
          split: null,
          scene: this.scene(),
          step: false,
          still: true,
          scope: "stage",
          wait: true,
        });
        if (!ok) throw new Error("nothing drawn");
        this.read(r, target, (pixels) => resolve({ pixels, w, h }));
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      } finally {
        r.gpu.give(target);
        // a 12-megapixel target is too big to keep around
        r.gpu.trim(0);
        this.invalidate();
      }
    });
  }
}

export const stage = new Stage();

// numbers for measuring from the console: stage.gpuMs, stage.quality, ...
(window as unknown as { __stage: Stage }).__stage = stage;
