// Loader and typed calls for the pixel kernel (source: wasm/pixels.rs).
// Embed the small kernel so the encoder and effects also work offline.
import wasmUrl from "./pixels.wasm?url&inline";

interface Kernel {
  memory: WebAssembly.Memory;
  reserve(bytes: number): number;
  index(pal: number, n: number, lut: number, colors: number): void;
  diffuse(px: number, w: number, h: number, lut: number, colors: number, method: number, spread: number, idx: number, err: number): void;
  palette(px: number, count: number, k: number, pal: number, warm: number, rounds: number, scratch: number): void;
  lzw(idx: number, count: number, out: number, table: number): number;
}

let kernel: Kernel | null = null;
let loading: Promise<void> | null = null;
const waiting = new Set<() => void>();

export function loadPixels(): Promise<void> {
  loading ??= (async () => {
    const bytes = await (await fetch(wasmUrl)).arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    kernel = instance.exports as unknown as Kernel;
    waiting.forEach((f) => f());
  })().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

export const onPixelsReady = (f: () => void) => {
  waiting.add(f);
  return () => waiting.delete(f);
};

export function pixelsReady(): boolean {
  if (!kernel) void loadPixels().catch(() => {});
  return kernel !== null;
}

const LANE = 256;
const FIXED: string[][] = [
  [],
  ["#17140f", "#f3ecdd"],
  ["#0f2a1d", "#2f5d3a", "#86a83a", "#d3e27a"],
  ["#1d2b6b", "#ff4f6d", "#ffb52e", "#2aa58a", "#f7efdf"],
  ["#160b12", "#5a1526", "#c73a1d", "#ff8a1f", "#ffd77a", "#fff6e0"],
  ["#0d0f1a", "#2a3568", "#7c2f5b", "#14805e", "#a8552f", "#5f584f", "#c3c5cc", "#fff3e6", "#f7164f", "#ffa216", "#ffe92e", "#18dd4c", "#35aefa", "#847a9c", "#ff78a8", "#ffcda9"],
  ["#2b1b4d", "#e6397c", "#ff8fb1", "#ffd23f", "#3bceac", "#f8f4ff"],
];

const lanes = (hexes: string[]) => {
  const out = new Float32Array(LANE * 3).fill(1e6);
  hexes.forEach((hex, i) => {
    const n = parseInt(hex.slice(1), 16);
    out[i] = (n >> 16) & 255;
    out[LANE + i] = (n >> 8) & 255;
    out[2 * LANE + i] = n & 255;
  });
  return out;
};
const fixedLanes = FIXED.map(lanes);
// which palette the lookup table in WASM memory was built for
let indexed: { n: number; lane: Float32Array } | null = null;
const align = (n: number) => (n + 15) & ~15;

interface DiffuseOptions {
  palette: number;
  colors: number;
  method: number;
  spread: number;
  // skip the search and use these colors
  reuse: Float32Array | null;
  // start the search from these colors, so they do not jump between frames
  previous: Float32Array | null;
}

export interface Diffused {
  pixels: Uint8Array;
  indexes: Uint8Array;
  palette: Float32Array;
}

// `pixels` in the result is a view into WASM memory: use it before the next call.
export function diffusePixels(rgba: Uint8Array, w: number, h: number, o: DiffuseOptions): Diffused {
  const k = kernel!;
  const count = w * h;
  const sampleMax = 6000;
  const palBytes = LANE * 3 * 4;
  const scratchBytes = Math.max(sampleMax, LANE * 4) * 4;
  // lookup table and color vectors sit first, so they outlive a call
  const tables = 32768 + LANE * 16;
  const total = tables + align(count * 4) + align(palBytes) + align(scratchBytes) + align(sampleMax * 4) + align((w + 4) * 3 * 16) + align(count);
  const lut = k.reserve(total);
  if (!lut) throw new Error("not enough memory");
  const colors = lut + 32768;
  const px = lut + tables;
  const pal = px + align(count * 4);
  const scratch = pal + align(palBytes);
  const sample = scratch + align(scratchBytes);
  const err = sample + align(sampleMax * 4);
  const idx = err + align((w + 4) * 3 * 16);
  const bytes = new Uint8Array(k.memory.buffer);
  bytes.set(rgba.subarray(0, count * 4), px);
  const lane = new Float32Array(k.memory.buffer, pal, LANE * 3);
  let n = o.colors;
  if (o.reuse) lane.set(o.reuse);
  else if (o.palette > 0) {
    lane.set(fixedLanes[o.palette]);
    n = FIXED[o.palette].length;
  } else {
    const all = new Uint32Array(k.memory.buffer, px, count);
    const some = new Uint32Array(k.memory.buffer, sample, sampleMax);
    const taken = Math.min(sampleMax, count);
    // a stride that shares no factor with common widths spreads the samples
    const hop = count / taken;
    for (let i = 0; i < taken; i++) some[i] = all[Math.min(count - 1, Math.floor(i * hop + ((i * 7) % 5)))];
    if (o.previous) lane.set(o.previous);
    k.palette(sample, taken, n, pal, o.previous ? 1 : 0, o.previous ? 2 : 4, scratch);
  }
  if (o.palette > 0 && o.reuse) n = FIXED[o.palette].length;
  const same = indexed !== null && indexed.n === n && lane.every((v, i) => v === indexed!.lane[i]);
  if (!same) {
    k.index(pal, n, lut, colors);
    indexed = { n, lane: lane.slice() };
  }
  k.diffuse(px, w, h, lut, colors, o.method, o.spread, idx, err);
  return {
    pixels: new Uint8Array(k.memory.buffer, px, count * 4),
    indexes: new Uint8Array(k.memory.buffer, idx, count),
    palette: lane.slice(),
  };
}

export function gifFrame(rgba: Uint8Array, w: number, h: number, previous: Float32Array | null): { data: Uint8Array; palette: Float32Array } {
  const { indexes, palette } = diffusePixels(rgba, w, h, { palette: 0, colors: 256, method: 0, spread: 0.75, reuse: null, previous });
  const k = kernel!;
  const count = w * h;
  const kept = indexes.slice();
  indexed = null;
  const base = k.reserve(align(count) + align(count * 2 + 1024) + 8192 * 4);
  if (!base) throw new Error("not enough memory");
  const out = base + align(count);
  const table = out + align(count * 2 + 1024);
  new Uint8Array(k.memory.buffer).set(kept, base);
  const len = k.lzw(base, count, out, table);
  return { data: new Uint8Array(k.memory.buffer, out, len).slice(), palette };
}
