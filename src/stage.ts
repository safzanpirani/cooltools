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
// Ready-made previews of every look on the opening picture, side by side in
// strip order. Rebuild them with scripts/make-stills.js after changing a look.
export const STILLS = { scene: "eye", url: "/looks-eye.webp" } as const;
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

interface Thumb {
  canvas: HTMLCanvasElement;
  pipeline: PipelineNode[];
  scope: string;
  dirty: boolean;
  // place in the ready-made row, or -1
  still: number;
  warm: boolean;
  // shows something: its own picture, or the plain one until that is ready
  filled: boolean;
}
interface Readback {
  buffer: WebGLBuffer;
  sync: WebGLSync;
  size: number;
  done: (pixels: Uint8ClampedArray<ArrayBuffer>) => void;
  // the graphics card dropped the pixels before they were read
  fail?: () => void;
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
  private ticking = false;
  private again = false;
  private box = { w: 800, h: 500, dpr: 1 };
  private source: Source | null = null;
  private dirty = true;
  private sharp = false;
  // where the compare line was in the last frame
  private wiped: number | null = null;
  private last = 0;
  private clock = 0;
  private touched = 0;
  private changed = 0;
  // last time the stack got other effects
  private restacked = 0;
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
  private query: { q: WebGLQuery; scale: number; at: number } | null = null;
  private samples: number[] = [];
  private batch: { target: Target; items: Thumb[] } | null = null;
  private thumbAt = 0;
  // the plain picture at preview size, shown in tiles that still wait
  private plain: ImageBitmap | null = null;
  private plainFor: Source | null = null;
  private stills: HTMLImageElement | "loading" | "none" = "none";
  private trimAt = 0;
  private idle: number[] = [];
  // frames handed to the GPU that it has not finished yet
  private inflight: WebGLSync[] = [];
  // Budget: start light, step up when the machine proves it can carry more.
  private auto = 0.5;
  private autoAt = 0;
  // seconds each recent frame took, or Infinity when the GPU was behind
  private steps: number[] = [];
  // battery savers refresh the page 30 times a second, whatever is drawn
  private saver = false;
  private raisedFrom = 0;
  private ceiling = 1;
  private ceilingUntil = 0;
  private hold: { w: number; h: number } | null = null;
  private listeners = new Set<() => void>();
  error: string | null = null;

  attach(canvas: HTMLCanvasElement): () => void {
    this.canvas = canvas;
    const lost = (e: Event) => {
      e.preventDefault();
      this.lost = true;
      const reads = this.reads;
      this.reads = [];
      for (const job of reads) job.fail?.();
      this.query = null;
      this.batch = null;
      this.inflight = [];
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
    this.loadStills();
    this.build();
    // less motion: samples and photos wait for Play; a video or camera was asked for
    const calm = (s: Source | null) => {
      if (reduced.matches && (s?.kind === "scene" || s?.kind === "photo")) useStore.getState().setPlaying(false);
    };
    calm(useStore.getState().source);
    const off = [
      useStore.subscribe((s, p) => {
        if (s.source !== p.source) {
          // first the pause, which ends all settling, then the picture that may settle
          calm(s.source);
          this.setSource(s.source);
        }
        if (s.pipeline !== p.pipeline) {
          this.touch();
          // a node that left takes its simulation and targets with it
          const live = new Set(s.pipeline.map((n) => `stage${n.uid}`));
          if (p.pipeline.some((n) => !live.has(`stage${n.uid}`))) {
            // another stack has another cost: measure it afresh
            this.samples = [];
            this.raisedFrom = this.ceilingUntil = 0;
            this.restacked = performance.now();
            this.renderer?.sweep((id) => !id.startsWith("stage") || live.has(id));
            // freed after a moment, so quick browsing reuses them instead
            this.trimAt = performance.now() + 700;
          }
        }
        else if (s.compare !== p.compare || s.playing !== p.playing || s.sound !== p.sound) {
          // Pause also stops what still settles from the last change
          if (p.playing && !s.playing) this.changed = -1e9;
          this.invalidate();
        }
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
    // a new picture starts calm: no stirs or echoes from the last one
    r.sweep(() => false);
    this.stirs.length = 0;
    // nor previews of it, which would land on the ready-made ones
    r.gpu.give(this.batch?.target);
    this.batch = null;
    for (const t of this.thumbs) t.dirty = true;
    this.touch();
  }

  private watchVideo(el: HTMLVideoElement) {
    if (!("requestVideoFrameCallback" in el)) return;
    // a turned phone brings the same camera as a new source: one watcher each
    const source = this.source;
    const next = () => {
      if (this.source !== source) return;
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
    // called from inside a frame it must not start a second loop beside this one
    if (this.ticking) this.again = true;
    else if (!this.raf && this.canvas && !document.hidden) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  // x, y in 0..1 with y up
  stir(x: number, y: number, dx: number, dy: number) {
    // a slow frame collects many moves; three strokes carry them all
    const last = this.stirs.at(-1);
    if (last && this.stirs.length >= 3) Object.assign(last, { x, y, dx: last.dx + dx, dy: last.dy + dy });
    else this.stirs.push({ x, y, dx, dy });
    this.touch();
  }
  lookAt(x: number, y: number) {
    this.aim = [Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, y))];
    this.aimAt = performance.now();
  }
  blink() {
    this.blinkAt = this.clock * 1000;
  }

  private loadStills() {
    // `?live` draws them for real, which is how the file is made
    if (new URLSearchParams(location.search).has("live")) return;
    const img = new Image();
    this.stills = "loading";
    img.onload = () => {
      this.stills = img;
      this.wake();
    };
    img.onerror = () => {
      this.stills = "none";
      this.wake();
    };
    img.src = STILLS.url;
  }

  addThumb(canvas: HTMLCanvasElement, pipeline: PipelineNode[], scope: string, still = -1): () => void {
    // setting the size clears a canvas, so a preview scrolled back in keeps its picture
    if (canvas.width !== THUMB.w) {
      canvas.width = THUMB.w;
      canvas.height = THUMB.h;
    }
    const t: Thumb = { canvas, pipeline, scope: `thumb.${scope}.`, dirty: true, still, warm: false, filled: false };
    this.thumbs.add(t);
    this.wake();
    return () => this.thumbs.delete(t);
  }

  // previews on screen that still wait to be drawn or read back
  get previewsLeft(): number {
    return [...this.thumbs].filter((t) => t.dirty).length + this.reads.length + (this.batch ? 1 : 0);
  }

  // seconds the picture has been playing
  get now(): number {
    return this.clock;
  }

  // ---- sizes ----

  get aspect(): number {
    const s = this.source;
    if (!s) return 1.5;
    if (s.kind !== "scene") return s.w / s.h;
    // a sample fills the screen, or the video being recorded
    const { w, h } = this.hold ?? this.box;
    return w / h;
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
    if (!this.renderer || this.lost || document.hidden || !this.source) return;
    this.ticking = true;
    this.again = false;
    const more = this.frame(this.renderer, this.source, now);
    this.ticking = false;
    if (more || this.again) this.raf = requestAnimationFrame(this.tick);
  };

  // One turn of the loop; true when another one is needed.
  private frame(r: Renderer, s: Source, now: number): boolean {
    const { pipeline, playing, sound, compare } = useStore.getState();
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (playing) this.clock += dt;
    if (sound) updateBands(now);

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
    const waves = hasLfoMods(pipeline);
    const lfo = playing && waves;
    const settle = r.settleTime(pipeline, "stage");
    const settling = settle > 0 && (settle === Infinity ? playing : now - this.changed < settle);
    const moving =
      (playing && (s.kind === "scene" || this.animated(pipeline))) || lfo || sound !== null || settling || this.hold !== null;
    if (s.kind === "scene" && playing) this.moveScene(now, dt);

    const live = video !== null && playing;
    const busy = moving || live || now - this.touched < 170;
    const want = this.hold || !busy ? 1 : this.auto;
    if (want !== this.quality) {
      this.quality = want;
      this.dirty = true;
    }
    const queued = this.queued(r);
    this.idle.push(queued === 0 ? 1 : 0);
    if (this.idle.length > 40) this.idle.shift();
    if (this.trimAt && now > this.trimAt) {
      this.trimAt = 0;
      r.gpu.trim(0);
    }
    if (busy) this.adapt(now, dt, queued >= 2);
    // two frames are already waiting for the GPU: a third would only pile up
    if (queued < 2 && (this.dirty || moving || !this.sharp)) {
      const [fw, fh] = this.hold ? [this.hold.w, this.hold.h] : this.restSize();
      const w = Math.max(16, Math.round(fw * want)), h = Math.max(16, Math.round(fh * want));
      const frame: Frame = {
        pipeline: sound || waves ? applyMods(pipeline, this.clock) : pipeline,
        time: this.clock,
        dt,
        w,
        h,
        virtual: this.virtual(),
        target: null,
        split: compare,
        scene: this.scene(),
        // moving only the compare line must not move a picture at rest
        step: busy || compare === this.wiped,
        still: s.kind === "photo" || !busy,
        scope: "stage",
        level: want,
        stirs: this.stirs,
      };
      if (this.draw(r, frame)) {
        this.dirty = false;
        this.sharp = !busy;
        this.wiped = compare;
        this.stirs.length = 0;
        this.frames++;
      }
    }
    this.pollQuery(r);
    this.pollReads(r);
    const more = this.drawThumbs(r, now, moving);
    return moving || this.trimAt > 0 || this.dirty || !this.sharp || more || this.reads.length > 0 || (busy && !live) || this.query !== null;
  }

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
      if (ok) this.query = { q, scale: this.quality, at: performance.now() };
      else gl.deleteQuery(q);
    }
    if (ok) {
      this.inflight.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!);
      gl.flush();
      // targets of the old size are of no use any more
      if (resize) r.gpu.trim(0);
    }
    return ok;
  }

  private pollQuery(r: Renderer) {
    if (!this.query) return;
    const gl = r.gpu.gl;
    if (!gl.getQueryParameter(this.query.q, gl.QUERY_RESULT_AVAILABLE)) return;
    if (!gl.getParameter(this.timer!.GPU_DISJOINT_EXT)) {
      const ms = gl.getQueryParameter(this.query.q, gl.QUERY_RESULT) / 1e6;
      // cost at full size, assuming work grows with the pixel count
      // cost at full size, assuming work grows with the pixel count; the low
      // end of recent samples is this page's own work, the rest is waiting
      this.samples.push(ms / (this.query.scale * this.query.scale));
      if (this.samples.length > 12) this.samples.shift();
      this.gpuMs = [...this.samples].sort((x, y) => x - y)[this.samples.length >> 2];
    }
    gl.deleteQuery(this.query.q);
    this.query = null;
  }

  private queued(r: Renderer): number {
    const gl = r.gpu.gl;
    while (this.inflight.length && gl.getSyncParameter(this.inflight[0], gl.SYNC_STATUS) === gl.SIGNALED) {
      gl.deleteSync(this.inflight.shift()!);
    }
    return this.inflight.length;
  }

  // One budget for the picture, the simulations and the previews: fall fast
  // when frames run long, rise slowly and only with room to spare.
  private adapt(now: number, dt: number, blocked: boolean) {
    const { steps } = this;
    steps.push(blocked ? Infinity : dt);
    if (steps.length > 14) steps.shift();
    if (this.saver && steps.length === 14 && steps.every((v) => v <= 0.0245)) this.saver = false;
    const limit = this.saver ? 0.049 : 0.0245;
    const misses = steps.reduce((n, v) => n + (v > limit ? 1 : 0), 0);
    const since = now - this.autoAt;
    const go = (level: number) => {
      this.auto = Math.round(level * 100) / 100;
      this.autoAt = now;
      this.steps = [];
    };
    // At the smallest size, with the GPU done before every frame, an even 30 a
    // second is the pace of the screen and not the cost of the picture.
    if (!this.saver && this.auto <= 0.3 && misses === 14 && steps.every((v) => v < 0.04) && !this.idle.slice(-14).includes(0)) {
      this.saver = true;
      return go(0.5);
    }
    if (misses >= 4 && since > 220 && this.auto > 0.3) {
      // the last step up was one too many: do not try it again for a while
      if (this.raisedFrom && since < 2500) {
        this.ceiling = this.raisedFrom;
        this.ceilingUntil = now + 20_000;
      }
      this.raisedFrom = 0;
      return go(Math.max(0.3, this.auto * (misses >= 9 ? 0.6 : 0.78)));
    }
    if (since < 800 || steps.length < 14 || misses > 0) return;
    const top = now < this.ceilingUntil ? this.ceiling : 1;
    const next = Math.min(top, this.auto * 1.22);
    if (next <= this.auto + 0.01) return;
    // A GPU that saves power stretches its work, so a timing alone can look too
    // slow; finishing every frame before the next refresh for 2 s counts too.
    const cost = this.gpuMs * next * next;
    const spare = since > 2000 && this.idle.length === 40 && this.idle.reduce((n, v) => n + v, 0) >= 38;
    if (this.timer && (this.gpuMs === 0 || cost > 8) && !(spare && cost < 22)) return;
    const from = this.auto;
    go(next);
    this.raisedFrom = from;
  }

  // ---- previews ----

  // Previews are still pictures, drawn once per source and only on screen: one
  // per tick at most, once the big picture runs smoothly, four to a read-back.
  private drawThumbs(r: Renderer, now: number, moving: boolean): boolean {
    const ready = this.source?.scene === STILLS.scene ? this.stills : "none";
    let waiting: Thumb[] = [];
    for (const t of this.thumbs) {
      if (!t.dirty) continue;
      if (t.still >= 0 && ready !== "none") {
        // the image wakes the loop once it is there
        if (ready === "loading") continue;
        t.canvas.getContext("2d")?.drawImage(ready, t.still * THUMB.w, 0, THUMB.w, THUMB.h, 0, 0, THUMB.w, THUMB.h);
        t.dirty = false;
        t.filled = true;
      } else waiting.push(t);
    }
    if (waiting.length === 0) {
      if (this.batch) this.sendBatch(r);
      else if (moving && now - this.thumbAt > 220 && now - this.touched > 1200 && this.auto > 0.6) {
        // spare time: compile the looks that came as ready-made stills, one by
        // one, so that picking one shows it at once
        this.thumbAt = now;
        for (const t of this.thumbs) {
          if (t.still < 0 || t.warm) continue;
          t.warm = true;
          r.warm(t.pipeline);
          break;
        }
      }
      return false;
    }
    const pause = !moving ? 12 : this.auto >= 0.9 ? 35 : 110;
    if (this.reads.length > 0 || now - this.thumbAt < pause) return true;
    if (this.plainFor !== this.source) {
      this.plainFor = this.source;
      this.plain?.close();
      this.plain = null;
      this.drawPlain(r);
      return true;
    }
    if (this.plain) {
      for (const t of waiting) {
        if (t.filled) continue;
        t.canvas.getContext("2d")?.drawImage(this.plain, 0, 0);
        t.filled = true;
      }
    }
    // never beside a look change, which may be compiling its own shader
    if (now - this.restacked < 500) return true;
    this.thumbAt = now;
    // left to right; asking for the next three starts their shaders together
    if (waiting.length > 1) {
      waiting = waiting.sort((a, b) => (a.canvas.compareDocumentPosition(b.canvas) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    }
    for (const t of waiting.slice(0, pause > 100 ? 2 : 4)) if (this.drawThumb(r, t)) break;
    return true;
  }

  private drawPlain(r: Renderer) {
    const target = r.gpu.take(THUMB.w, THUMB.h, "rgba8");
    const source = this.source;
    if (this.renderThumb(r, target, [], "thumb.plain.")) {
      this.read(r, target, (pixels) => {
        void createImageBitmap(new ImageData(pixels, THUMB.w, THUMB.h)).then((b) => {
          if (this.source !== source) return b.close();
          this.plain = b;
          for (const t of this.thumbs) t.filled = false;
          this.wake();
        });
      });
    } else this.plainFor = null;
    r.gpu.give(target);
  }

  private renderThumb(r: Renderer, target: Target, pipeline: PipelineNode[], scope: string): boolean {
    try {
      return r.render({
        pipeline,
        time: 4,
        dt: 1 / 60,
        w: THUMB.w,
        h: THUMB.h,
        virtual: [340, 255],
        target,
        split: null,
        scene: this.source?.kind === "scene" ? { id: this.source.scene!, look: [0.12, 0.05], blink: 0, level: 0 } : null,
        step: true,
        still: true,
        thumb: true,
        level: 1,
        scope,
      });
    } catch {
      return true;
    }
  }

  private drawThumb(r: Renderer, t: Thumb): boolean {
    const target = r.gpu.take(THUMB.w, THUMB.h, "rgba8");
    const ok = this.renderThumb(r, target, t.pipeline, t.scope);
    if (ok) {
      t.dirty = false;
      t.filled = true;
      const b = (this.batch ??= { target: r.gpu.take(THUMB.w * 2, THUMB.h * 2, "rgba8"), items: [] });
      const x = (b.items.length & 1) * THUMB.w, y = (b.items.length >> 1) * THUMB.h;
      const gl = r.gpu.gl;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b.target.fbo);
      gl.blitFramebuffer(0, 0, THUMB.w, THUMB.h, x, y, x + THUMB.w, y + THUMB.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      b.items.push(t);
      if (b.items.length === 4) this.sendBatch(r);
    }
    r.gpu.give(target);
    r.sweep((id) => !id.startsWith(t.scope));
    return ok;
  }

  private sendBatch(r: Renderer) {
    const { target, items } = this.batch!;
    this.batch = null;
    const source = this.source;
    this.read(r, target, (pixels) => {
      if (this.source !== source) return;
      const all = new ImageData(pixels, target.w, target.h);
      items.forEach((t, i) => {
        const x = (i & 1) * THUMB.w, y = (i >> 1) * THUMB.h;
        t.canvas.getContext("2d")?.putImageData(all, -x, -y, x, y, THUMB.w, THUMB.h);
      });
    });
    r.gpu.give(target);
  }

  // ---- reading pixels without stopping the page ----

  private read(r: Renderer, t: Target, done: Readback["done"], fail?: Readback["fail"]) {
    const gl = r.gpu.gl;
    const size = t.w * t.h * 4;
    const buffer = gl.createBuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) {
      gl.deleteBuffer(buffer);
      fail?.();
      return;
    }
    this.reads.push({ buffer, sync, size, done, fail });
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
      if (state === gl.WAIT_FAILED) {
        gl.deleteBuffer(job.buffer);
        gl.deleteSync(job.sync);
        job.fail?.();
        continue;
      }
      const pixels = new Uint8ClampedArray(job.size);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, job.buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(job.buffer);
      gl.deleteSync(job.sync);
      if (gl.isContextLost()) job.fail?.();
      else job.done(pixels);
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
          level: 1,
          wait: true,
        });
        if (!ok) throw new Error("nothing drawn");
        this.read(r, target, (pixels) => resolve({ pixels, w, h }), () => reject(new Error("no picture")));
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      } finally {
        r.gpu.give(target);
        // a 12-megapixel target is too big to keep around; the small ones of
        // a GIF are used again for its next frame
        if (w * h > 1e6) r.gpu.trim(0);
        else this.trimAt = performance.now() + 700;
        this.invalidate();
      }
    });
  }
}

export const stage = new Stage();

// numbers for measuring from the console: stage.gpuMs, stage.quality, ...
(window as unknown as { __stage: Stage }).__stage = stage;
(window as unknown as { __store: typeof useStore }).__store = useStore;
