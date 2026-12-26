import { create } from "zustand";
import { CUSTOM_DEFAULT, EFFECT_BY_ID } from "./effects/list";
import {
  defaultMask,
  type MaskParams,
  type ModSource,
  type ParamValue,
  type PipelineNode,
} from "./effects/types";
import { MOD_SOURCES, startSound, stopSound, type SoundKind } from "./audio";
import { SCENE_NAMES, type SceneId } from "./gl/scenes";
import type { Preset } from "./presets";
import { remixNodes } from "./remix";

export interface Source {
  kind: "scene" | "photo" | "video" | "camera";
  scene?: SceneId;
  el?: ImageBitmap | HTMLCanvasElement | HTMLVideoElement;
  w: number;
  h: number;
  name: string;
  // front cameras read as a mirror
  mirror?: boolean;
}

interface State {
  source: Source | null;
  pipeline: PipelineNode[];
  // the node whose controls are open and which dragging on the picture plays
  selected: string | null;
  // the look the stack came from, until it is edited by hand
  look: string | null;
  seed: string | null;
  sound: SoundKind | null;
  compare: number | null;
  playing: boolean;
  past: PipelineNode[][];
  future: PipelineNode[][];

  select: (uid: string | null) => void;
  setCompare: (v: number | null) => void;
  setPlaying: (v: boolean) => void;
  undo: () => void;
  redo: () => void;
  endEdit: () => void;

  addEffect: (effectId: string, at?: number) => void;
  removeNode: (uid: string) => void;
  toggleNode: (uid: string) => void;
  moveNode: (uid: string, to: number) => void;
  duplicateNode: (uid: string) => void;
  resetNode: (uid: string) => void;
  setParam: (uid: string, uniform: string, value: ParamValue) => void;
  setParams: (uid: string, values: Record<string, ParamValue>) => void;
  setMod: (uid: string, uniform: string, source: ModSource | null) => void;
  setReach: (uid: string, uniform: string, reach: number) => void;
  setCode: (uid: string, code: string) => void;
  setMask: (uid: string, mask: Partial<MaskParams> | null) => void;
  clear: () => void;
  load: (pipeline: PipelineNode[]) => void;
  applyLook: (preset: Preset | null) => void;
  remix: (seed?: string) => void;

  startSound: (kind: SoundKind, file?: File) => Promise<void>;
  stopSound: () => void;

  setScene: (id: SceneId) => void;
  setPhoto: (el: ImageBitmap | HTMLCanvasElement, w: number, h: number, name: string) => void;
  loadVideo: (file: File) => Promise<void>;
  startCamera: (facing?: "user" | "environment") => Promise<void>;
}

let cameraStream: MediaStream | null = null;
let videoUrl: string | null = null;
let videoEl: HTMLVideoElement | null = null;
let photo: ImageBitmap | null = null;
let mediaRequestGeneration = 0;
// Reserve the source when decoding starts, not when the first photo finishes.
export function beginPhotoRequest() {
  const generation = ++mediaRequestGeneration;
  return () => generation === mediaRequestGeneration;
}

function stopVideo(video: HTMLVideoElement, url?: string | null) {
  video.pause();
  video.srcObject = null;
  video.removeAttribute("src");
  video.load();
  if (url) URL.revokeObjectURL(url);
}

// release whatever the previous source held (camera, looping file, bitmap)
function releaseMedia() {
  cameraStream?.getTracks().forEach((t) => t.stop());
  cameraStream = null;
  if (videoEl) stopVideo(videoEl, videoUrl);
  videoEl = null;
  videoUrl = null;
  photo?.close();
  photo = null;
}

let counter = 0;
const uid = () => `n${Date.now().toString(36)}${(counter++).toString(36)}`;

export function defaultParams(effectId: string): Record<string, ParamValue> {
  const p: Record<string, ParamValue> = {};
  for (const c of EFFECT_BY_ID[effectId].controls) p[c.uniform] = c.default;
  return p;
}

export const makeNode = (effectId: string, params: Record<string, ParamValue> = {}): PipelineNode => ({
  uid: uid(),
  effectId,
  enabled: true,
  params: { ...defaultParams(effectId), ...params },
  ...(effectId === "custom" ? { code: CUSTOM_DEFAULT } : {}),
});

export const nodesFromPreset = (preset: Preset): PipelineNode[] => preset.nodes.map((n) => makeNode(n.effectId, n.params));

// sound moves a slider noticeably without throwing the picture away
const LINK_REACH = 0.35;
const MAX_HISTORY = 200;
// one drag, or quick steps on the same control, make one undo step
let editKey: string | null = null;
let editAt = 0;

export const useStore = create<State>((set, get) => {
  // every change to the stack goes through here, so everything can be undone
  // which look or remix a stack in the history was, so Undo marks its tile and
  // shows its code again
  const lookOf = new WeakMap<PipelineNode[], Pick<State, "look" | "seed">>();
  const edit = (pipeline: PipelineNode[], extra: Partial<State> = {}, key: string | null = null) => {
    const s = get();
    if (pipeline === s.pipeline) return;
    const now = performance.now();
    const joined = key !== null && key === editKey && now - editAt < 900 && s.past.length > 0;
    editKey = key;
    editAt = now;
    if (s.look) lookOf.set(s.pipeline, { look: s.look, seed: s.seed });
    set({
      pipeline,
      look: null,
      past: joined ? s.past : [...s.past.slice(-MAX_HISTORY + 1), s.pipeline],
      future: [],
      ...extra,
    });
  };
  const change = (id: string, f: (n: PipelineNode) => PipelineNode, key: string | null = null) =>
    edit(get().pipeline.map((n) => (n.uid === id ? f(n) : n)), {}, key);
  const travel = (from: "past" | "future", to: "past" | "future") => {
    const s = get();
    const pipeline = s[from].at(-1);
    if (!pipeline) return;
    editKey = null;
    if (s.look) lookOf.set(s.pipeline, { look: s.look, seed: s.seed });
    set({
      pipeline,
      look: null,
      ...lookOf.get(pipeline),
      [from]: s[from].slice(0, -1),
      [to]: [...s[to], s.pipeline],
      selected: pipeline.some((n) => n.uid === s.selected) ? s.selected : null,
    } as Partial<State>);
  };

  return {
    source: null,
    pipeline: [],
    selected: null,
    look: null,
    seed: null,
    sound: null,
    compare: null,
    playing: true,
    past: [],
    future: [],

    select: (id) => set({ selected: id }),
    setCompare: (v) => set({ compare: v }),
    setPlaying: (v) => {
      if (v) void videoEl?.play().catch(() => {});
      else videoEl?.pause();
      set({ playing: v });
    },
    undo: () => travel("past", "future"),
    redo: () => travel("future", "past"),
    endEdit: () => {
      editKey = null;
    },

    addEffect: (effectId, at) => {
      const node = makeNode(effectId);
      const next = [...get().pipeline];
      next.splice(at ?? next.length, 0, get().sound ? linkNode(node) : node);
      edit(next, { selected: node.uid });
    },
    removeNode: (id) => {
      const s = get();
      edit(s.pipeline.filter((n) => n.uid !== id), { selected: s.selected === id ? null : s.selected });
    },
    toggleNode: (id) => change(id, (n) => ({ ...n, enabled: !n.enabled })),
    moveNode: (id, to) => {
      const next = [...get().pipeline];
      const from = next.findIndex((n) => n.uid === id);
      if (from < 0 || to < 0 || to >= next.length || from === to) return;
      next.splice(to, 0, ...next.splice(from, 1));
      edit(next);
    },
    duplicateNode: (id) => {
      const next = [...get().pipeline];
      const i = next.findIndex((n) => n.uid === id);
      if (i < 0) return;
      const copy = { ...next[i], uid: uid() };
      next.splice(i + 1, 0, copy);
      edit(next, { selected: copy.uid });
    },
    resetNode: (id) =>
      change(id, (n) => ({
        ...n,
        params: defaultParams(n.effectId),
        mods: undefined,
        reach: undefined,
        mask: undefined,
        ...(n.effectId === "custom" ? { code: CUSTOM_DEFAULT } : {}),
      })),
    setParam: (id, uniform, value) => change(id, (n) => ({ ...n, params: { ...n.params, [uniform]: value } }), `${id}.${uniform}`),
    setParams: (id, values) => change(id, (n) => ({ ...n, params: { ...n.params, ...values } }), `${id}.${Object.keys(values).join()}`),
    setMod: (id, uniform, source) =>
      change(id, (n) => {
        const mods = { ...n.mods };
        if (source) mods[uniform] = source;
        else delete mods[uniform];
        const reach = { ...n.reach };
        if (!source) delete reach[uniform];
        else reach[uniform] ??= LINK_REACH;
        return { ...n, mods: Object.keys(mods).length ? mods : undefined, reach: Object.keys(reach).length ? reach : undefined };
      }),
    setReach: (id, uniform, reach) => change(id, (n) => ({ ...n, reach: { ...n.reach, [uniform]: reach } }), `${id}.${uniform}.reach`),
    setCode: (id, code) => change(id, (n) => ({ ...n, code })),
    setMask: (id, mask) =>
      change(
        id,
        (n) => ({ ...n, mask: mask === null ? undefined : { ...(n.mask ?? defaultMask()), ...mask } }),
        mask === null || "type" in mask || "invert" in mask ? null : `${id}.mask.${Object.keys(mask).join()}`,
      ),
    clear: () => {
      if (get().pipeline.length) edit([], { selected: null, look: "Original" });
    },
    load: (pipeline) => edit(pipeline, { selected: null }),
    applyLook: (preset) => {
      const nodes = preset ? nodesFromPreset(preset) : [];
      edit(get().sound ? linkSound(nodes) : nodes, { selected: null, look: preset?.name ?? "Original" });
    },
    remix: (seedArg) => {
      const seed = seedArg?.trim() || Math.random().toString(36).slice(2, 8);
      const nodes = remixNodes(seed).map((n) => makeNode(n.effectId, n.params));
      edit(get().sound ? linkSound(nodes) : nodes, { selected: null, look: "Remix", seed });
    },

    startSound: async (kind, file) => {
      let started = false;
      try {
        started = await startSound(kind, file);
      } catch (error) {
        // a failed song or beat has already stopped the previous sound; a
        // refused microphone is asked for before stopping it, so it still plays
        if (kind !== "mic") set({ sound: null });
        throw error;
      }
      if (!started) return;
      const s = get();
      set({ sound: kind });
      // something should move at once, even before anyone links a slider
      const linked = linkSound(s.pipeline);
      if (linked !== s.pipeline) edit(linked, { look: s.look });
    },
    stopSound: () => {
      stopSound();
      set({ sound: null });
    },

    setScene: (id) => {
      mediaRequestGeneration++;
      releaseMedia();
      set({ source: { kind: "scene", scene: id, w: 1600, h: 1000, name: SCENE_NAMES[id] }, playing: true });
    },
    setPhoto: (el, w, h, name) => {
      mediaRequestGeneration++;
      releaseMedia();
      if (el instanceof ImageBitmap) photo = el;
      set({ source: { kind: "photo", el, w, h, name }, playing: true });
    },
    loadVideo: async (file) => {
      const generation = ++mediaRequestGeneration;
      const url = URL.createObjectURL(file);
      const video = document.createElement("video");
      video.src = url;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      try {
        await video.play();
      } catch (error) {
        stopVideo(video, url);
        throw error;
      }
      if (generation !== mediaRequestGeneration) return stopVideo(video, url);
      releaseMedia();
      videoEl = video;
      videoUrl = url;
      set({ source: { kind: "video", el: video, w: video.videoWidth || 1280, h: video.videoHeight || 720, name: file.name }, playing: true });
    },
    startCamera: async (facing = "user") => {
      const generation = ++mediaRequestGeneration;
      // many phones open the other camera only once the first one is off
      cameraStream?.getTracks().forEach((t) => t.stop());
      const failed = (error: unknown): never => {
        // A failed switch cannot leave the stopped camera selected.
        if (generation === mediaRequestGeneration && cameraStream) get().setScene("eye");
        throw error;
      };
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: facing },
        audio: false,
      }).catch(failed);
      const video = document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      const drop = () => {
        stopVideo(video);
        stream.getTracks().forEach((t) => t.stop());
      };
      try {
        await video.play();
      } catch (error) {
        drop();
        failed(error);
      }
      if (generation !== mediaRequestGeneration) return drop();
      releaseMedia();
      cameraStream = stream;
      videoEl = video;
      const activeFacing = stream.getVideoTracks()[0]?.getSettings().facingMode ?? facing;
      set({
        source: { kind: "camera", el: video, w: video.videoWidth || 1280, h: video.videoHeight || 720, name: "Camera", mirror: activeFacing === "user" },
        playing: true,
      });
      // turning the phone turns the camera's picture with it
      video.addEventListener("resize", () => {
        const source = get().source;
        const w = video.videoWidth, h = video.videoHeight;
        if (source?.el === video && w && h && (w !== source.w || h !== source.h)) set({ source: { ...source, w, h } });
      });
    },
  };
});

function linkNode(n: PipelineNode): PipelineNode {
  const a = EFFECT_BY_ID[n.effectId].audio;
  if (!a || !n.enabled || n.mods?.[a.uniform]) return n;
  return { ...n, mods: { ...n.mods, [a.uniform]: a.band }, reach: { ...n.reach, [a.uniform]: LINK_REACH } };
}

// Give every effect that has a good slider for it a band, unless the stack
// already listens to something.
export function linkSound(pipeline: PipelineNode[]): PipelineNode[] {
  if (pipeline.some((n) => n.mods && Object.values(n.mods).some((m) => m !== "sine" && m !== "saw"))) return pipeline;
  let left = 3;
  return pipeline.map((n) => {
    const linked = left ? linkNode(n) : n;
    if (linked !== n) left--;
    return linked;
  });
}

// ---- URL share (encode pipeline into the hash) ----
type Encoded = {
  e: string;
  on: number;
  p: Record<string, ParamValue>;
  m?: Record<string, ModSource>;
  r?: Record<string, number>;
  c?: string;
  k?: MaskParams;
}[];

// defaults are filled in again on decode, which keeps links short
function changedParams(n: PipelineNode): Record<string, ParamValue> {
  const base = defaultParams(n.effectId);
  return Object.fromEntries(Object.entries(n.params).filter(([k, v]) => v !== base[k]));
}

export function encodeState(pipeline: PipelineNode[]): string {
  const min: Encoded = pipeline.map((n) => ({
    e: n.effectId,
    on: n.enabled ? 1 : 0,
    p: changedParams(n),
    ...(n.mods && Object.keys(n.mods).length ? { m: n.mods, ...(n.reach ? { r: n.reach } : {}) } : {}),
    ...(n.code !== undefined ? { c: n.code } : {}),
    ...(n.mask && n.mask.type > 0 ? { k: n.mask } : {}),
  }));
  return btoa(encodeURIComponent(JSON.stringify(min)));
}

const MAX_SHARED_NODES = 100;
const MAX_SHARED_CODE_LENGTH = 100_000;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function decodedParams(effectId: string, value: unknown): Record<string, ParamValue> {
  const params = defaultParams(effectId);
  if (!isRecord(value)) return params;
  for (const control of EFFECT_BY_ID[effectId].controls) {
    const candidate = value[control.uniform];
    if (control.type === "color") {
      if (typeof candidate === "string" && HEX_COLOR.test(candidate)) {
        params[control.uniform] = candidate;
      }
      continue;
    }
    const n = finiteNumber(candidate);
    if (n === null) continue;
    if (control.type === "slider") {
      params[control.uniform] = clamp(n, control.min, control.max);
    } else if (control.type === "toggle") {
      params[control.uniform] = n > 0.5 ? 1 : 0;
    } else {
      params[control.uniform] = clamp(Math.round(n), 0, control.options.length - 1);
    }
  }
  return params;
}

function decodedMods(effectId: string, value: unknown): Record<string, ModSource> | null {
  if (!isRecord(value)) return null;
  const mods: Record<string, ModSource> = {};
  for (const control of EFFECT_BY_ID[effectId].controls) {
    if (control.type !== "slider") continue;
    const candidate = value[control.uniform];
    if (MOD_SOURCES.some((source) => source === candidate)) {
      mods[control.uniform] = candidate as ModSource;
    }
  }
  return Object.keys(mods).length ? mods : null;
}

function decodedReach(mods: Record<string, ModSource>, value: unknown): Record<string, number> | null {
  if (!isRecord(value)) return null;
  const reach: Record<string, number> = {};
  for (const uniform in mods) {
    const n = finiteNumber(value[uniform]);
    if (n !== null) reach[uniform] = clamp(n, 0, 1);
  }
  return Object.keys(reach).length ? reach : null;
}

function decodedMask(value: unknown): MaskParams | null {
  if (!isRecord(value)) return null;
  const mask = defaultMask();
  const type = finiteNumber(value.type);
  const invert = finiteNumber(value.invert);
  const cx = finiteNumber(value.cx);
  const cy = finiteNumber(value.cy);
  const size = finiteNumber(value.size);
  const feather = finiteNumber(value.feather);
  const angle = finiteNumber(value.angle);
  if (type !== null) mask.type = clamp(Math.round(type), 0, 2);
  if (invert !== null) mask.invert = invert > 0.5 ? 1 : 0;
  if (cx !== null) mask.cx = clamp(cx, 0, 1);
  if (cy !== null) mask.cy = clamp(cy, 0, 1);
  if (size !== null) mask.size = clamp(size, 0.02, 1);
  if (feather !== null) mask.feather = clamp(feather, 0.001, 0.5);
  if (angle !== null) mask.angle = clamp(angle, 0, 360);
  return mask.type > 0 ? mask : null;
}

export function decodeState(hash: string): PipelineNode[] | null {
  try {
    const decoded: unknown = JSON.parse(decodeURIComponent(atob(hash)));
    if (!Array.isArray(decoded) || decoded.length > MAX_SHARED_NODES) return null;
    const pipeline: PipelineNode[] = [];
    for (const item of decoded) {
      if (!isRecord(item) || typeof item.e !== "string" || !EFFECT_BY_ID[item.e]) {
        continue;
      }
      const mods = decodedMods(item.e, item.m);
      const reach = mods ? decodedReach(mods, item.r) : null;
      const mask = decodedMask(item.k);
      const code =
        item.e === "custom" &&
        typeof item.c === "string" &&
        item.c.length <= MAX_SHARED_CODE_LENGTH
          ? item.c
          : null;
      pipeline.push({
        uid: uid(),
        effectId: item.e,
        enabled: item.on === 1,
        params: decodedParams(item.e, item.p),
        ...(mods ? { mods } : {}),
        ...(reach ? { reach } : {}),
        ...(code !== null ? { code } : {}),
        ...(mask ? { mask } : {}),
      });
    }
    return pipeline;
  } catch {
    return null;
  }
}
