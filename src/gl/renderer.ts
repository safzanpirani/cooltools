// Turns a pipeline into as few GPU passes as possible and runs them.
import type { Effect, EffectResources, PipelineNode, ParamValue } from "../effects/types";
import { EFFECT_BY_ID } from "../effects/list";
import { BLIT, COMPARE, customShader, INTAKE, MASK_MIX, mergedShader, type StageCode } from "./glsl";
import { Gpu, type Prog, type Target } from "./gpu";
import { createPrep, needsInput, type Prep, type Stir } from "./preps";
import { SCENES, type SceneId } from "./scenes";

export interface SceneState {
  id: SceneId;
  // where the scene looks, -1..1
  look: readonly [number, number];
  // 0 open .. 1 shut, and 0..1 loudness
  blink: number;
  level: number;
}

export interface Frame {
  pipeline: PipelineNode[];
  time: number;
  dt: number;
  w: number;
  h: number;
  // pixel units in effects refer to this size, whatever the output size is
  virtual: readonly [number, number];
  target: Target | null;
  split: number | null;
  scene: SceneState | null;
  step: boolean;
  still: boolean;
  thumb?: boolean;
  level: number;
  // state key for simulations: the stage and the previews never share one
  scope: string;
  // block until every shader is compiled (exports, or a canvas just cleared by a resize)
  wait?: boolean;
  stirs?: readonly Stir[];
}

interface Stage extends StageCode {
  node: PipelineNode;
  pass: number;
  custom: boolean;
  scale: number;
}
interface Group {
  key: string;
  stages: Stage[];
  // mask that needs the picture from before a multi-pass node
  mixMask: PipelineNode | null;
  startsNode: boolean;
}

// the drawn scenes are soft; more pixels than this only cost time
const MAX_SCENE_LONG = 1600;
const MAX_MERGED = 8;
const VIRTUAL = 1600;
const MAX_READS = 10;

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + s.length.toString(36);
}

// compile errors for custom shader bodies, keyed by the code itself
const shaderErrors = new Map<string, string>();
const errorListeners = new Set<() => void>();
export const getShaderError = (code: string): string | null => shaderErrors.get(code) ?? null;
export const onShaderErrors = (f: () => void) => {
  errorListeners.add(f);
  return () => {
    errorListeners.delete(f);
  };
};

const colors = new Map<string, readonly [number, number, number]>();
function rgb(hex: string): readonly [number, number, number] {
  let c = colors.get(hex);
  if (!c) {
    let h = hex.replace("#", "");
    if (h.length === 3) h = h.replace(/./g, "$&$&");
    const n = parseInt(h, 16);
    c = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    if (colors.size > 500) colors.clear();
    colors.set(hex, c);
  }
  return c;
}

const isMasked = (n: PipelineNode) => n.mask !== undefined && n.mask.type > 0;
const PASSTHROUGH = "vec3 effect(vec2 uv){ return texture(uTexture, uv).rgb; }";

export class Renderer {
  readonly gpu: Gpu;
  readonly maxSize: number;
  private gl: WebGL2RenderingContext;
  private src: WebGLTexture | null = null;
  private srcSize: [number, number] = [0, 0];
  private srcMips = false;
  private srcVersion = 0;
  mirror = false;
  private intake: { target: Target; version: number } | null = null;
  private preps = new Map<string, { prep: Prep; frame: number }>();
  private resources = new Map<string, EffectResources>();
  private plans = new Map<string, Group[]>();
  private frame = 0;
  // passes drawn by the last full frame, for measuring
  passes = 0;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error("WebGL2 not supported");
    this.gl = gl;
    this.gpu = new Gpu(gl);
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    // start these now, so the first look change does not wait for them
    this.gpu.program("intake", INTAKE);
    this.gpu.program("blit", BLIT);
    this.gpu.program("compare", COMPARE);
    this.gpu.program("mask", MASK_MIX);
  }

  // ---- source ----

  setSource(img: TexImageSource, w: number, h: number, still: boolean) {
    const gl = this.gl;
    if (this.src) gl.deleteTexture(this.src);
    this.src = this.gpu.createTexture(gl.LINEAR);
    this.srcSize = [w, h];
    this.srcMips = false;
    this.upload(img);
    if (still) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.srcMips = true;
    }
  }

  // next frame of a video or camera
  upload(img: TexImageSource) {
    const gl = this.gl;
    if (!this.src) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    this.srcVersion++;
  }

  clearSource() {
    if (this.src) this.gl.deleteTexture(this.src);
    this.src = null;
    this.srcVersion++;
  }

  private drawIntake(target: Target, f: Frame): boolean {
    const gpu = this.gpu;
    if (f.scene) {
      const s = f.scene;
      const p = gpu.program(`scene.${s.id}`, SCENES[s.id], f.wait);
      if (!p.ready) return false;
      if (p.error) throw new Error(p.error);
      gpu.bind(p, target);
      gpu.set(p, "uResolution", [target.w, target.h]);
      gpu.set(p, "uTime", f.time);
      gpu.set(p, "uLook", s.look);
      gpu.set(p, "uBlink", s.blink);
      gpu.set(p, "uLevel", s.level);
      gpu.draw();
      return true;
    }
    const p = gpu.program("intake", INTAKE, true);
    const [sw, sh] = this.srcSize;
    // cover-crop only matters for previews, whose shape differs from the source
    const want = target.w / target.h, have = sw / sh;
    const rw = f.thumb && have > want ? want / have : 1;
    const rh = f.thumb && have < want ? have / want : 1;
    gpu.bind(p, target);
    gpu.tex(p, "uTexture", this.src!, 0);
    gpu.set(p, "uRect", [(1 - rw) / 2, (1 - rh) / 2, rw, rh]);
    gpu.set(p, "uLod", this.srcMips ? Math.max(0, Math.log2((sh * rh) / target.h)) : 0);
    gpu.set(p, "uMirror", this.mirror ? 1 : 0);
    gpu.draw();
    return true;
  }

  // ---- planning ----

  private stagesOf(node: PipelineNode, scaleHint: number): Stage[] {
    const effect = EFFECT_BY_ID[node.effectId];
    const custom = node.code !== undefined;
    const bodies = custom ? [node.code!] : (effect.passes ?? [effect.glsl!]);
    return bodies.map((body, pass) => ({
      node,
      effect,
      body,
      pass,
      custom,
      masked: isMasked(node) && bodies.length === 1,
      scale: bodies.length > 1 ? scaleHint : 1,
    }));
  }

  // blur far wider than a pixel looks the same from fewer pixels
  private blurScale(node: PipelineNode, f: Frame): number {
    if (node.effectId !== "blur") return 1;
    const sigma = (Number(node.params.uRadius) / 2) * (Math.max(f.w, f.h) / Math.max(f.virtual[0], f.virtual[1]));
    return sigma >= 12 ? 0.25 : sigma >= 5 ? 0.5 : 1;
  }

  private plan(active: PipelineNode[], f: Frame, merge: boolean): Group[] {
    let key = merge ? "m" : "s";
    for (const n of active) {
      key += `|${n.effectId}${isMasked(n) ? "~" : ""}${n.code !== undefined ? `@${hash(n.code)}` : ""}${n.effectId === "blur" ? this.blurScale(n, f) : ""}`;
    }
    const known = this.plans.get(key);
    if (known) {
      // same shape, new params: point the stages at the current nodes
      let i = -1;
      for (const g of known) {
        for (const s of g.stages) {
          if (s.pass === 0) i++;
          s.node = active[i];
        }
        if (g.mixMask) g.mixMask = active[i];
      }
      return known;
    }
    const groups: Group[] = [];
    let open: { group: Group; reads: number } | null = null;
    const start = (stage: Stage) => {
      const group: Group = { key: "", stages: [stage], mixMask: null, startsNode: stage.pass === 0 };
      groups.push(group);
      return { group, reads: stage.effect.taps ?? 99 };
    };
    for (const node of active) {
      const stages = this.stagesOf(node, this.blurScale(node, f));
      for (const stage of stages) {
        const taps = stage.effect.taps ?? 99;
        const alone = stage.custom || stage.scale < 1 || (stage.effect.prep !== undefined && needsInput(stage.effect.prep));
        const reads: number = open ? open.reads * (taps + (stage.masked ? 1 : 0)) : 0;
        const fits =
          merge &&
          open !== null &&
          !alone &&
          open.group.stages.length < MAX_MERGED &&
          // one read keeps the cost of everything before it unchanged
          (taps === 1 && !stage.masked ? true : reads <= MAX_READS) &&
          !open.group.stages[0].custom &&
          open.group.stages[0].scale === 1 &&
          open.group.mixMask === null;
        if (fits) {
          open!.group.stages.push(stage);
          open!.reads = reads;
        } else open = start(stage);
      }
      if (stages.length > 1 && isMasked(node)) open!.group.mixMask = node;
    }
    for (const g of groups) {
      g.key = g.stages.map((s) => `${s.node.effectId}.${s.pass}${s.masked ? "~" : ""}${s.custom ? `@${hash(s.body)}` : ""}`).join("+");
    }
    if (this.plans.size > 80) this.plans.clear();
    this.plans.set(key, groups);
    return groups;
  }

  private programFor(g: Group, wait: boolean): Prog {
    const s = g.stages[0];
    if (!s.custom) return this.gpu.program(g.key, () => mergedShader(g.stages), wait);
    const p = this.gpu.program(g.key, () => customShader(s), wait);
    if (!p.ready) return p;
    // user code: a compile error shows the picture unchanged and is reported
    const before = shaderErrors.get(s.body);
    if (p.error) {
      const line = p.error.split("\n").find((l) => l.includes("ERROR")) ?? p.error.split("\n")[0];
      if (before !== line) {
        shaderErrors.set(s.body, line);
        errorListeners.forEach((f) => f());
      }
      return this.gpu.program(g.key + "!", () => customShader({ ...s, body: PASSTHROUGH }), true);
    }
    if (before !== undefined) {
      shaderErrors.delete(s.body);
      errorListeners.forEach((f) => f());
    }
    return p;
  }

  private programs(groups: Group[], wait: boolean): Prog[] | null {
    const out = groups.map((g) => this.programFor(g, wait));
    return out.every((p) => p.ready) ? out : null;
  }

  // Start compiling what a stack needs, without drawing it.
  warm(pipeline: PipelineNode[]) {
    const f = { w: VIRTUAL, h: VIRTUAL, virtual: [VIRTUAL, VIRTUAL] } as unknown as Frame;
    this.programs(this.plan(pipeline.filter((n) => n.enabled), f, true), false);
  }

  // ---- drawing ----

  private feed(p: Prog, g: Group, f: Frame, scope: string) {
    const gpu = this.gpu;
    gpu.set(p, "uResolution", f.virtual);
    gpu.set(p, "uTime", f.time);
    let unit = 1;
    g.stages.forEach((s, i) => {
      const tail = s.custom ? "" : `_${i}`;
      for (const c of s.effect.controls) {
        const v: ParamValue | undefined = s.node.params[c.uniform];
        if (c.type === "color") gpu.set(p, c.uniform + tail, rgb(typeof v === "string" ? v : c.default));
        else gpu.set(p, c.uniform + tail, typeof v === "number" ? v : 0);
      }
      if (s.masked) {
        const m = s.node.mask!;
        gpu.set(p, "uMaskA" + tail, [m.cx, m.cy, m.size, m.feather]);
        gpu.set(p, "uMaskB" + tail, [m.type, m.angle, m.invert]);
      }
      if (s.effect.resources) {
        let r = this.resources.get(s.effect.id);
        if (!r) {
          // building resources may bind textures; keep them off unit 0 where uTexture lives
          this.gl.activeTexture(this.gl.TEXTURE0 + unit);
          r = s.effect.resources(this.gl);
          this.resources.set(s.effect.id, r);
        }
        for (const t of r.textures ?? []) gpu.tex(p, t.uniform + tail, t.texture, unit++);
        for (const u of r.uniforms ?? []) gpu.set(p, u.name + tail, u.value);
      }
      if (s.effect.prep) {
        const t = this.preps.get(scope + s.node.uid)?.prep.textures ?? {};
        for (const name in t) gpu.tex(p, name + tail, t[name], unit++);
      }
    });
  }

  private prepare(g: Group, input: Target, original: Target, f: Frame) {
    for (const s of g.stages) {
      if (!s.effect.prep) continue;
      const id = f.scope + s.node.uid;
      let entry = this.preps.get(id);
      if (!entry) this.preps.set(id, (entry = { prep: createPrep(s.effect.prep), frame: 0 }));
      entry.frame = this.frame;
      entry.prep.run({
        gpu: this.gpu,
        node: s.node,
        input,
        source: original.tex,
        virtual: f.virtual,
        time: f.time,
        dt: f.dt,
        step: f.step,
        still: f.still,
        thumb: f.thumb === true,
        level: f.level,
        stirs: f.stirs ?? [],
      });
    }
  }

  // Longest time (ms) any active simulation keeps moving without new input.
  settleTime(pipeline: PipelineNode[], scope: string): number {
    let ms = 0;
    for (const n of pipeline) {
      if (!n.enabled) continue;
      ms = Math.max(ms, this.preps.get(scope + n.uid)?.prep.settle ?? (EFFECT_BY_ID[n.effectId]?.prep ? 200 : 0));
    }
    return ms;
  }

  // Draws one frame. False means a shader is still compiling and nothing was
  // drawn, so the last frame stays up; ask again on the next tick.
  render(f: Frame): boolean {
    const gpu = this.gpu;
    if (!f.scene && !this.src) return false;
    this.frame++;
    const active = f.pipeline.filter((n) => n.enabled && EFFECT_BY_ID[n.effectId]);
    const wait = f.wait === true;
    gpu.wait = wait;
    gpu.missing = false;
    let groups = this.plan(active, f, true);
    let progs = this.programs(groups, wait);
    if (!progs) {
      // previews can wait; compiling more shaders for them would only add load
      if (f.thumb) return false;
      // the merged shader is still compiling: run the effects one by one
      groups = this.plan(active, f, false);
      progs = this.programs(groups, false);
      if (!progs) return false;
    }

    // the source at output size, kept while nothing about it changes
    let picture: Target;
    const main = f.scope === "stage" && f.scene === null && f.target === null;
    if (main && this.intake && this.intake.version === this.srcVersion && this.intake.target.w === f.w && this.intake.target.h === f.h) {
      picture = this.intake.target;
    } else {
      if (main && this.intake) gpu.give(this.intake.target);
      if (main) this.intake = null;
      const k = f.scene && !wait ? Math.min(1, MAX_SCENE_LONG / Math.max(f.w, f.h)) : 1;
      picture = gpu.take(f.w * k, f.h * k, "rgba8");
      if (!this.drawIntake(picture, f)) {
        gpu.give(picture);
        return false;
      }
      if (main) this.intake = { target: picture, version: this.srcVersion };
    }

    let passes = 0;
    let read = picture;
    let before: Target | null = null;
    const drop = (t: Target | null) => {
      if (t && t !== picture && t !== before) gpu.give(t);
    };
    const wipe = f.split !== null;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.startsNode && (g.mixMask || groups[i + 1]?.mixMask === g.stages[0].node)) before = read;
      this.prepare(g, read, picture, f);
      if (gpu.missing) {
        // a simulation shader is still compiling: keep the last frame up
        drop(read);
        const kept = before;
        before = null;
        drop(kept);
        if (!main) gpu.give(picture);
        return false;
      }
      const last = i === groups.length - 1 && !wipe && !g.mixMask;
      const scale = g.stages[0].scale;
      const out = last ? f.target : gpu.take(f.w * scale, f.h * scale);
      const p = progs[i];
      gpu.bind(p, out, out?.w ?? f.w, out?.h ?? f.h);
      gpu.set(p, "uFlip", last && f.target ? 1 : 0);
      gpu.tex(p, "uTexture", read.tex, 0);
      this.feed(p, g, f, f.scope);
      gpu.draw();
      passes++;
      if (last) {
        drop(read);
        read = picture;
        break;
      }
      drop(read);
      read = out!;
      if (g.mixMask) {
        const m = g.mixMask.mask!;
        const mixed = gpu.take(f.w, f.h);
        gpu.run("mask", MASK_MIX, mixed, { uTexture: read.tex, uOriginal: before!.tex }, {
          uResolution: f.virtual,
          uMaskA: [m.cx, m.cy, m.size, m.feather],
          uMaskB: [m.type, m.angle, m.invert],
        });
        passes++;
        drop(read);
        const old = before;
        before = null;
        drop(old);
        read = mixed;
      }
    }
    if (wipe || groups.length === 0 || read !== picture) {
      const p = wipe ? gpu.program("compare", COMPARE, true) : gpu.program("blit", BLIT, true);
      gpu.bind(p, f.target, f.w, f.h);
      gpu.set(p, "uFlip", f.target ? 1 : 0);
      gpu.tex(p, "uTexture", read.tex, 0);
      if (wipe) {
        gpu.tex(p, "uOriginal", picture.tex, 1);
        gpu.set(p, "uSplit", f.split!);
      }
      gpu.draw();
      passes++;
      drop(read);
    }
    if (!main) gpu.give(picture);
    if (f.scope === "stage") this.passes = passes;
    return true;
  }

  // Free state of nodes that have not been drawn for a while.
  sweep(keep: (id: string) => boolean) {
    for (const [id, { prep }] of this.preps) {
      if (keep(id)) continue;
      prep.dispose(this.gpu);
      this.preps.delete(id);
    }
    this.gpu.trim(12);
  }

  dispose() {
    for (const { prep } of this.preps.values()) prep.dispose(this.gpu);
    this.preps.clear();
    for (const r of this.resources.values()) for (const t of r.textures ?? []) this.gl.deleteTexture(t.texture);
    this.resources.clear();
    if (this.src) this.gl.deleteTexture(this.src);
    this.src = null;
    this.gpu.dispose();
  }
}

export type { Effect };
