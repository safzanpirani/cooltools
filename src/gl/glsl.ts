// Shader sources and the code generator that merges neighbouring effects.
import type { Effect } from "../effects/types";

export const VERT = `#version 300 es
uniform float uFlip;
out vec2 vTexCoord;
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vTexCoord = p;
  gl_Position = vec4((p * 2.0 - 1.0) * vec2(1.0, 1.0 - 2.0 * uFlip), 0.0, 1.0);
}`;

export const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
in vec2 vTexCoord;
`;

// shared helpers available to every effect's GLSL
export const PRELUDE = `
const vec3 LW = vec3(0.299, 0.587, 0.114);
float luma(vec3 c){ return dot(c, LW); }
float lumAt(vec2 uv){ return luma(texture(uTexture, uv).rgb); }
float hash11(float n){ return fract(sin(n*78.233)*43758.5453); }
float hash21(vec2 p){
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
mat2 rot(float a){ float c=cos(a), s=sin(a); return mat2(c,-s,s,c); }
`;

const MASK_FN = `
float coolMask(vec2 uv, vec4 a, vec3 b){
  float f = max(a.w, 0.001);
  float m;
  if (b.x < 1.5) {
    vec2 p = uv - vec2(a.x, 1.0 - a.y);
    p.x *= uResolution.x / uResolution.y;
    m = 1.0 - smoothstep(a.z - f, a.z + f, length(p));
  } else {
    float r = radians(b.y);
    m = 1.0 - smoothstep(-f, f, dot(uv - vec2(a.x, 1.0 - a.y), vec2(cos(r), sin(r))));
  }
  return b.z > 0.5 ? 1.0 - m : m;
}
`;

export const BLIT = `${HEAD}
out vec4 outColor;
uniform sampler2D uTexture;
void main(){ outColor = vec4(texture(uTexture, vTexCoord).rgb, 1.0); }`;

// source -> working picture. The upload is stored top row first; uRect crops,
// uLod picks the mip that matches the output size.
export const INTAKE = `${HEAD}
out vec4 outColor;
uniform sampler2D uTexture;
uniform vec4 uRect;
uniform float uLod;
uniform float uMirror;
void main(){
  vec2 p = vTexCoord;
  if (uMirror > 0.5) p.x = 1.0 - p.x;
  p.y = 1.0 - p.y;
  vec4 c = textureLod(uTexture, uRect.xy + p * uRect.zw, uLod);
  outColor = vec4(c.rgb, 1.0);
}`;

// before/after wipe: original left of uSplit, thin divider line
export const COMPARE = `${HEAD}
out vec4 outColor;
uniform sampler2D uTexture;
uniform sampler2D uOriginal;
uniform float uSplit;
void main(){
  outColor = vec4((vTexCoord.x < uSplit ? texture(uOriginal, vTexCoord) : texture(uTexture, vTexCoord)).rgb, 1.0);
}`;

// blends a multi-pass node's input with its output by a mask
export const MASK_MIX = `${HEAD}
out vec4 outColor;
uniform sampler2D uTexture;
uniform sampler2D uOriginal;
uniform vec2 uResolution;
uniform vec4 uMaskA;
uniform vec3 uMaskB;
${MASK_FN}
void main(){
  outColor = vec4(mix(texture(uOriginal, vTexCoord).rgb, texture(uTexture, vTexCoord).rgb, coolMask(vTexCoord, uMaskA, uMaskB)), 1.0);
}`;

const declare = (effect: Effect) =>
  effect.controls
    .map((c) => `uniform ${c.type === "color" ? "vec3" : "float"} ${c.uniform};`)
    .join("\n");

const COMMON = `out vec4 outColor;
uniform sampler2D uTexture;
uniform vec2 uResolution;
uniform float uTime;
${PRELUDE}${MASK_FN}`;

export interface StageCode {
  effect: Effect;
  body: string;
  masked: boolean;
}

// User-written code compiles alone and unchanged, exactly as it always did.
// Its lines count from 1, so an error names the line seen in the editor.
export function customShader(stage: StageCode): string {
  return `${HEAD}${COMMON}
${declare(stage.effect)}
uniform vec4 uMaskA; uniform vec3 uMaskB;
#line 1
${stage.body}
void main(){
  vec3 cool_c = effect(vTexCoord);
  ${stage.masked ? "cool_c = mix(texture(uTexture, vTexCoord).rgb, cool_c, coolMask(vTexCoord, uMaskA, uMaskB));" : ""}
  outColor = vec4(cool_c, 1.0);
}`;
}

const DEFINITION = /\b(?:float|int|bool|vec[234]|mat[234])\s+([A-Za-z_]\w*)\s*\(/g;
const EXTRA_UNIFORM = /\buniform\s+\w+\s+(\w+)\s*;/g;

// Merge a run of effects into one shader. Stage i reads the picture through
// S{i}(uv), which is the input texture for the first stage and the previous
// effect evaluated at uv for the rest. Nothing is written in between, so a
// stack of point effects costs one pass and warps never blur the picture.
export function mergedShader(stages: StageCode[]): string {
  let out = `${HEAD}${COMMON}`;
  stages.forEach((stage, i) => {
    const code = `${declare(stage.effect)}\n${stage.body}`;
    const names = new Set<string>();
    for (const m of code.matchAll(DEFINITION)) names.add(m[1]);
    for (const m of code.matchAll(EXTRA_UNIFORM)) names.add(m[1]);
    let body = code
      .replace(/\btexture\(\s*uTexture\s*,/g, `S${i}(`)
      .replace(/\blumAt\(/g, `L${i}(`);
    for (const name of names) body = body.replace(new RegExp(`\\b${name}\\b`, "g"), `${name}_${i}`);
    out += `
vec4 S${i}(vec2 uv){ return ${i === 0 ? "texture(uTexture, uv)" : `vec4(E${i - 1}(clamp(uv, 0.0, 1.0)), 1.0)`}; }
float L${i}(vec2 uv){ return luma(S${i}(uv).rgb); }
${body}
${stage.masked ? `uniform vec4 uMaskA_${i}; uniform vec3 uMaskB_${i};` : ""}
vec3 E${i}(vec2 uv){
  ${stage.masked ? `return mix(S${i}(uv).rgb, effect_${i}(uv), coolMask(uv, uMaskA_${i}, uMaskB_${i}));` : `return effect_${i}(uv);`}
}
`;
  });
  return `${out}\nvoid main(){ outColor = vec4(E${stages.length - 1}(vTexCoord), 1.0); }`;
}
