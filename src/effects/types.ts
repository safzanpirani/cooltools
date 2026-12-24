// An effect = a fragment-shader snippet + a schema of controls.
// The renderer auto-declares a `uniform` for every control and feeds it the
// current param value. Each effect's `glsl` must define `vec3 effect(vec2 uv)`.

export type ControlType = "slider" | "toggle" | "select" | "color";

interface ControlBase {
  type: ControlType;
  uniform: string; // also used as the param key
  label: string;
  // only shown while another param has this value
  when?: { uniform: string; is: number };
}

export interface SliderControl extends ControlBase {
  type: "slider";
  min: number;
  max: number;
  step: number;
  default: number;
}
export interface ToggleControl extends ControlBase {
  type: "toggle";
  default: number; // 0 | 1
}
export interface SelectControl extends ControlBase {
  type: "select";
  options: string[];
  default: number; // index
}
export interface ColorControl extends ControlBase {
  type: "color";
  default: string; // hex, e.g. "#ff0000"
}

export type Control =
  | SliderControl
  | ToggleControl
  | SelectControl
  | ColorControl;

// Work a node needs before its shader runs: simulations, wide blurs, sorting.
// Each kind is implemented in gl/preps.ts and hands extra textures to the GLSL.
export type PrepKind = "liquid" | "trails" | "glow" | "relief" | "sort" | "diffuse";

export interface EffectResources {
  // extra textures (bound to units >= 1) the effect's glsl declares itself
  textures?: { uniform: string; texture: WebGLTexture }[];
  // constant uniforms the effect's glsl declares itself
  uniforms?: { name: string; value: number }[];
}

export interface Effect {
  id: string;
  name: string;
  category: string;
  blurb: string;
  controls: Control[];
  // true if the effect uses uTime — render loop keeps animating it
  animated?: boolean;
  // GLSL body: helper fns + `vec3 effect(vec2 uv)`. May read uTexture,
  // uResolution, uTime and any control uniform. Shared helpers from the
  // renderer's PRELUDE (luma, lumAt, hash11, hash21, rot, LW) are available.
  glsl?: string;
  // multi-pass variant: each entry is a full GLSL body; passes run in order
  // through the ping-pong targets, sharing the same control uniforms.
  passes?: string[];
  // reads of the input per pixel; cheap neighbours are merged into one shader
  taps?: number;
  prep?: PrepKind;
  // dragging on the picture plays these params (right / up increases)
  play?: { x?: string; y?: string; absolute?: boolean };
  // the slider that sounds best when linked to audio, and its band
  audio?: { uniform: string; band: ModSource };
  // optional one-time GPU resources (e.g. a glyph atlas)
  resources?: (gl: WebGL2RenderingContext) => EffectResources;
}

export type ParamValue = number | string;

// frequency band a slider param can be linked to when the mic is live
export type AudioBand = "level" | "bass" | "mid" | "treble" | "beat";
// a param can also be driven by a time-based oscillator (no mic needed)
export type ModSource = AudioBand | "sine" | "saw";

export interface MaskParams {
  type: number; // 0 off, 1 radial, 2 linear
  cx: number; // 0..1
  cy: number; // 0..1
  size: number; // 0..1
  feather: number; // 0..0.5
  angle: number; // degrees, linear only
  invert: number; // 0 | 1
}

export const defaultMask = (): MaskParams => ({
  type: 0,
  cx: 0.5,
  cy: 0.5,
  size: 0.35,
  feather: 0.15,
  angle: 0,
  invert: 0,
});

export interface PipelineNode {
  uid: string;
  effectId: string;
  enabled: boolean;
  params: Record<string, ParamValue>;
  // slider uniform -> mod source driving it
  mods?: Record<string, ModSource>;
  // how much of the way to the maximum that source may push it (default all)
  reach?: Record<string, number>;
  // GLSL body override (custom shader node only)
  code?: string;
  // limits where the effect applies
  mask?: MaskParams;
}

// helpers for terse control declarations
export const slider = (
  uniform: string,
  label: string,
  min: number,
  max: number,
  step: number,
  def: number,
): SliderControl => ({ type: "slider", uniform, label, min, max, step, default: def });

export const toggle = (uniform: string, label: string, def = 0): ToggleControl => ({
  type: "toggle",
  uniform,
  label,
  default: def,
});

export const select = (
  uniform: string,
  label: string,
  options: string[],
  def = 0,
): SelectControl => ({ type: "select", uniform, label, options, default: def });

export const color = (uniform: string, label: string, def: string): ColorControl => ({
  type: "color",
  uniform,
  label,
  default: def,
});
