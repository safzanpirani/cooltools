// Random stacks with taste: a recipe picks which roles take part, every role
// has its own good ranges, and all colors in one stack come from one palette.
import type { ParamValue } from "./effects/types";

interface RemixNode {
  effectId: string;
  params: Record<string, ParamValue>;
}

// seeded RNG (xmur3 string hash -> mulberry32) so remixes are reproducible
function seededRng(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = (h ^= h >>> 16) >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// dark, middle, light, paper
const PALETTES = [
  ["#14061f", "#ff3d6e", "#ffd166", "#fff4e3"],
  ["#07162c", "#0fa3b1", "#f7a072", "#fdf6e9"],
  ["#1b0f0a", "#d1495b", "#edae49", "#f6ecd8"],
  ["#0b1d14", "#2f9e6b", "#d9ed6b", "#f5f8e4"],
  ["#120b2e", "#e8478b", "#58e6d9", "#f3f0ff"],
  ["#0d0d12", "#ff5a1f", "#ffe8c2", "#f4efe6"],
  ["#101935", "#4f7cff", "#ff9fb2", "#f2f5ff"],
  ["#1d0b0b", "#e63946", "#a8dadc", "#f1faee"],
];

type Roll = {
  n: (lo: number, hi: number, digits?: number) => number;
  yes: (p: number) => boolean;
  c: string[];
};
type Recipe = (r: Roll) => RemixNode;
const use = (effectId: string, params: Record<string, ParamValue> = {}): RemixNode => ({ effectId, params });

const BEND: Recipe[] = [
  (r) => use("liquid", { uDrift: r.n(0.15, 0.45), uGloss: r.n(0.2, 0.9), uSplit: r.n(0.1, 0.7), uSwirl: r.n(0.2, 0.7), uHeal: r.n(0.18, 0.4) }),
  (r) => use("liquid", { uDrift: r.n(0.15, 0.45), uGloss: r.n(0.2, 0.9), uSplit: r.n(0.1, 0.7), uSwirl: r.n(0.2, 0.7), uHeal: r.n(0.18, 0.4) }),
  (r) => use("glass", { uRibs: r.n(12, 54, 0), uBend: r.n(0.35, 0.9), uTurn: r.yes(0.6) ? 0 : r.n(20, 160, 0), uFrost: r.n(0, 0.3), uEdge: r.n(0.2, 0.6) }),
  (r) => use("kaleidoscope", { uSegments: r.n(4, 10, 0), uSpin: r.n(0, 1), uZoom: r.n(0.7, 1.3) }),
  (r) => use("swirl", { uAmount: r.n(1.2, 3.6) * (r.yes(0.5) ? 1 : -1), uRadius: r.n(0.5, 0.95) }),
  (r) => use("mirror", { uPos: 0.5, uVertical: r.yes(0.7) ? 1 : 0, uFlip: r.yes(0.5) ? 1 : 0 }),
  (r) => use("wave", { uAmp: r.n(0.008, 0.03, 3), uFreq: r.n(5, 22), uSpeed: r.n(0.4, 1.4) }),
  (r) => use("fisheye", { uAmount: r.n(0.3, 0.8) }),
];
const TEXTURE: Recipe[] = [
  (r) => use("cmyk", { uCell: r.n(5, 11, 1) }),
  (r) => use("halftone", { uCell: r.n(5, 12, 0), uAngle: r.n(10, 50, 0), uFg: r.c[0], uBg: r.yes(0.5) ? r.c[3] : r.c[2] }),
  (r) => use("diffusion", { uPalette: r.yes(0.4) ? 0 : r.n(1, 6, 0), uColors: r.n(3, 9, 0), uPixel: r.n(2, 5, 0), uMethod: r.n(0, 2, 0) }),
  (r) => use("diffusion", { uPalette: r.yes(0.4) ? 0 : r.n(1, 6, 0), uColors: r.n(3, 9, 0), uPixel: r.n(2, 5, 0), uMethod: r.n(0, 2, 0) }),
  (r) => use("ascii", { uCell: r.n(10, 16, 0), uColor: r.yes(0.7) ? 1 : 0, uInvert: 1, uInk: r.c[2] }),
  (r) => use("stipple", { uCell: r.n(4, 8, 0), uSize: r.n(0.9, 1.3), uInk: r.c[0], uPaper: r.c[3] }),
  (r) => use("voronoi", { uScale: r.n(14, 40, 0), uEdge: r.n(0.2, 0.8) }),
  (r) => use("hexpixel", { uSize: r.n(9, 24, 0), uEdge: r.n(0.2, 0.7) }),
  (r) => use("lowpoly", { uSize: r.n(16, 46, 0), uEdge: r.n(0, 0.3) }),
  (r) => use("kuwahara", { uRadius: r.n(4, 8, 0) }),
  (r) => use("crosshatch", { uDensity: r.n(5, 9, 1), uStrength: r.n(0.9, 1.5), uInk: r.c[0], uPaper: r.c[3] }),
];
const ALIVE: Recipe[] = [
  (r) => use("pixelsort", { uLow: r.n(0.12, 0.4), uHigh: r.n(0.75, 1), uLength: r.n(0.25, 0.85), uDir: r.n(0, 3, 0) }),
  (r) => use("trails", { uKeep: r.n(0.6, 0.9), uZoom: r.n(0.15, 0.6), uSpin: r.n(-0.4, 0.4), uHueDrift: r.n(0.1, 0.7), uBlend: 0 }),
  (r) => use("relief", { uDepth: r.n(0.4, 0.8), uSmooth: r.n(0.15, 0.5), uShine: r.n(0.3, 0.9), uLx: r.n(0.15, 0.85), uLy: r.n(0.6, 0.95) }),
  (r) => use("chromatic", { uAmount: r.n(6, 18, 1), uRadial: r.yes(0.6) ? 1 : 0, uAngle: r.n(0, 1) }),
];
const COLOR: Recipe[] = [
  (r) => use("gradientmap", { uShadow: r.c[0], uMid: r.c[1], uHigh: r.c[2] }),
  (r) => use("gradientmap", { uShadow: r.c[0], uMid: r.c[1], uHigh: r.c[3] }),
  (r) => use("posterize", { uLevels: r.n(3, 6, 0), uDuotone: r.yes(0.5) ? 1 : 0, uDark: r.c[0], uLight: r.c[2] }),
  (r) => use("adjust", { uContrast: r.n(1.1, 1.4), uSaturation: r.n(1.1, 1.7), uHue: r.yes(0.6) ? r.n(0, 0.16) + (r.yes(0.5) ? 0 : 0.84) : 0 }),
];
const FINISH: Recipe[] = [
  (r) => use("glow", { uStrength: r.n(0.4, 1), uSize: r.n(0.4, 0.85), uFrom: r.n(0.45, 0.65) }),
  (r) => use("glow", { uStrength: r.n(0.4, 1), uSize: r.n(0.4, 0.85), uFrom: r.n(0.45, 0.65) }),
  (r) => use("film", { uGrain: r.n(0.15, 0.4), uVignette: r.n(0.3, 0.8), uWarm: r.n(0, 0.4) }),
  (r) => use("crt", { uScan: r.n(0.15, 0.4), uCurve: r.n(0.1, 0.35), uBleed: r.n(1, 4), uVignette: r.n(0.3, 0.7) }),
];
// which roles meet, in drawing order
const SHAPES: Recipe[][][] = [
  [BEND, TEXTURE, FINISH],
  [COLOR, BEND, TEXTURE],
  [BEND, ALIVE, FINISH],
  [COLOR, ALIVE, FINISH],
  [ALIVE, TEXTURE],
  [BEND, COLOR, FINISH],
  [COLOR, BEND, ALIVE, FINISH],
];

export function remixNodes(seed: string): RemixNode[] {
  const rng = seededRng(seed);
  const roll: Roll = {
    n: (lo, hi, digits = 2) => +(lo + rng() * (hi - lo)).toFixed(digits),
    yes: (p) => rng() < p,
    c: PALETTES[Math.floor(rng() * PALETTES.length)],
  };
  const pick = <T>(list: T[]) => list[Math.floor(rng() * list.length)];
  return pick(SHAPES).map((role) => pick(role)(roll));
}
