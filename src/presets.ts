import type { ParamValue } from "./effects/types";

export interface Preset {
  name: string;
  nodes: { effectId: string; params?: Record<string, ParamValue> }[];
}

// Looks, best first. The first one is what a new visitor sees.
export const PRESETS: Preset[] = [
  {
    name: "Riptide",
    nodes: [
      { effectId: "liquid", params: { uDrift: 0.09, uGloss: 0.5, uSplit: 0.45, uHeal: 0.42 } },
      { effectId: "cmyk", params: { uCell: 7 } },
      { effectId: "glow", params: { uStrength: 0.35, uFrom: 0.6, uSize: 0.7 } },
    ],
  },
  {
    name: "Mercury",
    nodes: [
      { effectId: "liquid", params: { uDrift: 0.35, uGloss: 0.95, uSplit: 0.7, uSwirl: 0.5, uHeal: 0.4 } },
      { effectId: "glow", params: { uStrength: 0.7, uFrom: 0.55, uSize: 0.75 } },
      { effectId: "film", params: { uGrain: 0.22, uVignette: 0.5, uWarm: 0.1 } },
    ],
  },
  {
    name: "Meltdown",
    nodes: [
      { effectId: "pixelsort", params: { uLow: 0.22, uHigh: 0.95, uLength: 0.6 } },
      { effectId: "glow", params: { uStrength: 0.6, uFrom: 0.5, uSize: 0.6 } },
      { effectId: "film", params: { uGrain: 0.2, uVignette: 0.6, uWarm: 0.1 } },
    ],
  },
  {
    name: "Echo Chamber",
    nodes: [
      { effectId: "trails", params: { uKeep: 0.8, uZoom: 0.4, uSpin: 0.18, uHueDrift: 0.45 } },
      { effectId: "glow", params: { uStrength: 0.5, uFrom: 0.5 } },
    ],
  },
  {
    name: "Riso",
    nodes: [
      { effectId: "adjust", params: { uContrast: 1.15, uSaturation: 1.25 } },
      { effectId: "diffusion", params: { uPalette: 3, uPixel: 2, uMethod: 1 } },
    ],
  },
  {
    name: "Shower Door",
    nodes: [
      { effectId: "glass", params: { uRibs: 24, uBend: 0.7, uFrost: 0.14 } },
      { effectId: "glow", params: { uStrength: 0.45, uFrom: 0.5, uSize: 0.7 } },
    ],
  },
  {
    name: "Stone",
    nodes: [
      { effectId: "relief", params: { uDepth: 0.75, uClay: 1, uSmooth: 0.32, uShine: 0.25 } },
      { effectId: "film", params: { uGrain: 0.18, uVignette: 0.5, uWarm: 0.2 } },
    ],
  },
  {
    name: "Oil Lamp",
    nodes: [
      { effectId: "kuwahara", params: { uRadius: 6 } },
      { effectId: "relief", params: { uDepth: 0.45, uSmooth: 0.12, uShine: 0.7, uShade: 0.45 } },
      { effectId: "adjust", params: { uSaturation: 1.3, uBrightness: 0.06 } },
    ],
  },
  {
    name: "Newsprint",
    nodes: [
      { effectId: "adjust", params: { uContrast: 1.3 } },
      { effectId: "halftone", params: { uCell: 6 } },
    ],
  },
  {
    name: "Vaporwave",
    nodes: [
      { effectId: "gradientmap", params: { uShadow: "#160033", uMid: "#ff2e88", uHigh: "#22e1ff" } },
      { effectId: "chromatic", params: { uAmount: 10 } },
      { effectId: "crt", params: { uScan: 0.3, uCurve: 0.2 } },
    ],
  },
  {
    name: "Blueprint",
    nodes: [
      {
        effectId: "edge",
        params: { uStrength: 2.5, uInvert: 1, uLine: "#cfe8ff", uPaper: "#0a2a5e" },
      },
    ],
  },
  {
    name: "Comic",
    nodes: [
      { effectId: "posterize", params: { uLevels: 6 } },
      { effectId: "cmyk", params: { uCell: 6 } },
      { effectId: "edge", params: { uStrength: 3 } },
    ],
  },
  {
    name: "Pen & Ink",
    nodes: [{ effectId: "crosshatch" }],
  },
  {
    name: "Glitch",
    nodes: [
      { effectId: "chromatic", params: { uAmount: 16, uRadial: 1 } },
      { effectId: "scatter", params: { uShift: 0.08 } },
      { effectId: "crt", params: { uScan: 0.5 } },
    ],
  },
  {
    name: "Stipple",
    nodes: [{ effectId: "stipple", params: { uCell: 5 } }],
  },
  {
    name: "VHS Tape",
    nodes: [
      { effectId: "vhs" },
      { effectId: "adjust", params: { uSaturation: 1.2, uContrast: 1.1 } },
      { effectId: "film", params: { uGrain: 0.25, uVignette: 0.5, uWarm: 0.2 } },
    ],
  },
  {
    name: "Predator",
    nodes: [
      { effectId: "blur", params: { uRadius: 2 } },
      { effectId: "thermal", params: { uBands: 1 } },
    ],
  },
  {
    name: "Funhouse",
    nodes: [
      { effectId: "fisheye", params: { uAmount: 0.6 } },
      { effectId: "swirl", params: { uAmount: 2, uRadius: 0.6 } },
    ],
  },
  {
    name: "Oil",
    nodes: [
      { effectId: "kuwahara", params: { uRadius: 6 } },
      { effectId: "adjust", params: { uSaturation: 1.3 } },
    ],
  },
];
