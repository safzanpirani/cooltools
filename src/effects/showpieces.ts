import { type Effect, color, select, slider, toggle } from "./types";

// Effects with their own GPU work ahead of the shader (see gl/preps.ts), plus
// the glass. Textures declared here are filled by the prep of the same node.
export const PALETTE_NAMES = ["Picture", "Ink", "Pocket", "Riso", "Ember", "Arcade", "Candy"];

export const SHOWPIECES: Effect[] = [
  {
    id: "liquid",
    name: "Liquid",
    category: "Alive",
    blurb: "The picture becomes a fluid you stir with the pointer.",
    taps: 3,
    prep: "liquid",
    audio: { uniform: "uDrift", band: "bass" },
    controls: [
      slider("uForce", "Stir", 0, 2, 0.01, 1),
      slider("uSwirl", "Swirl", 0, 1, 0.01, 0.35),
      slider("uHeal", "Settle", 0, 1, 0.01, 0.3),
      slider("uDrift", "Drift", 0, 1, 0.01, 0.15),
      slider("uMotion", "Follow motion", 0, 1, 0.01, 0),
      slider("uGloss", "Gloss", 0, 1, 0.01, 0.35),
      slider("uSplit", "Color split", 0, 1, 0.01, 0.25),
    ],
    glsl: `
    uniform sampler2D uField;
    vec2 fold(vec2 p){ p = abs(p); return 1.0 - abs(1.0 - p); }
    vec3 effect(vec2 uv){
      vec2 e = 1.0 / vec2(textureSize(uField, 0));
      vec2 d = texture(uField, uv).xy;
      vec2 l = texture(uField, uv - vec2(e.x, 0.0)).xy, r = texture(uField, uv + vec2(e.x, 0.0)).xy;
      vec2 b = texture(uField, uv - vec2(0.0, e.y)).xy, t = texture(uField, uv + vec2(0.0, e.y)).xy;
      vec2 g = vec2(length(r) - length(l), length(t) - length(b)) / (2.0 * e);
      vec2 s = d * uSplit * 0.22;
      vec3 c = vec3(texture(uTexture, fold(uv + d + s)).r, texture(uTexture, fold(uv + d)).g, texture(uTexture, fold(uv + d - s)).b);
      vec3 n = normalize(vec3(-g * 0.55, 1.0));
      float lit = dot(n, normalize(vec3(-0.45, 0.65, 0.75)));
      float spec = pow(max(dot(n, normalize(vec3(-0.35, 0.5, 1.0))), 0.0), 60.0);
      float wet = smoothstep(0.02, 0.35, length(g));
      c *= mix(1.0, clamp(0.45 + 0.8 * lit, 0.4, 1.5), uGloss * wet);
      c += spec * wet * uGloss * 0.55;
      return c;
    }`,
  },
  {
    id: "trails",
    name: "Trails",
    category: "Alive",
    blurb: "Every frame leaves an echo that zooms, spins and changes color.",
    taps: 1,
    prep: "trails",
    play: { x: "uSpin", y: "uZoom" },
    audio: { uniform: "uZoom", band: "beat" },
    controls: [
      slider("uKeep", "Length", 0, 1, 0.01, 0.75),
      slider("uZoom", "Zoom", -1, 1, 0.01, 0.35),
      slider("uSpin", "Spin", -1, 1, 0.01, 0.12),
      slider("uHueDrift", "Color drift", 0, 1, 0.01, 0.35),
      select("uBlend", "Echo", ["Light", "Dark", "Mix"], 0),
    ],
    glsl: `
    uniform sampler2D uTrail;
    vec3 effect(vec2 uv){
      vec3 c = texture(uTexture, uv).rgb;
      vec3 t = texture(uTrail, uv).rgb;
      if (uBlend < 0.5) return max(c, t);
      if (uBlend < 1.5) return min(c, t);
      return t;
    }`,
  },
  {
    id: "pixelsort",
    name: "Pixel Sort",
    category: "Alive",
    blurb: "Rows of pixels put in order of brightness, so the picture melts.",
    taps: 1,
    prep: "sort",
    play: { x: "uLength", y: "uLow" },
    audio: { uniform: "uLength", band: "bass" },
    controls: [
      slider("uLow", "From", 0, 1, 0.01, 0.25),
      slider("uHigh", "To", 0, 1, 0.01, 0.9),
      slider("uLength", "Longest streak", 0.02, 1, 0.01, 0.5),
      select("uDir", "Direction", ["Down", "Up", "Right", "Left"], 0),
    ],
    glsl: `
    uniform sampler2D uSorted;
    vec3 effect(vec2 uv){ return texture(uSorted, uv).rgb; }`,
  },
  {
    id: "relief",
    name: "Relief",
    category: "Alive",
    blurb: "Carves the picture into a surface and lights it. Drag the light.",
    taps: 2,
    prep: "relief",
    play: { x: "uLx", y: "uLy", absolute: true },
    audio: { uniform: "uDepth", band: "bass" },
    controls: [
      slider("uDepth", "Depth", 0, 1, 0.01, 0.55),
      slider("uSmooth", "Smooth", 0, 1, 0.01, 0.3),
      slider("uShine", "Shine", 0, 1, 0.01, 0.45),
      slider("uShade", "Shadow", 0, 1, 0.01, 0.6),
      slider("uLx", "Light left to right", 0, 1, 0.005, 0.25),
      slider("uLy", "Light low to high", 0, 1, 0.005, 0.8),
      toggle("uClay", "Bare clay", 0),
    ],
    glsl: `
    uniform sampler2D uHeight;
    float hgt(vec2 p){ return texture(uHeight, p).r; }
    vec3 effect(vec2 uv){
      vec2 asp = vec2(uResolution.x / uResolution.y, 1.0);
      vec2 lp = vec2(uLx, uLy);
      vec2 view = (vec2(0.5) - lp) * uDepth * 0.07;
      vec2 q = uv; float layer = 1.0;
      for (int i = 0; i < 16; i++){
        q = uv + view * (layer - 0.5);
        if (hgt(q) >= layer) break;
        layer -= 1.0 / 16.0;
      }
      vec2 e = 1.5 / vec2(textureSize(uHeight, 0));
      float h = hgt(q);
      vec2 g = vec2(hgt(q + vec2(e.x, 0.0)) - hgt(q - vec2(e.x, 0.0)), hgt(q + vec2(0.0, e.y)) - hgt(q - vec2(0.0, e.y))) / (2.0 * e * asp.yx / asp.y);
      vec3 n = normalize(vec3(-g * uDepth * 0.22, 1.0));
      vec3 L = vec3((lp - q) * asp, 0.38);
      float dist = length(L); vec3 ld = L / dist;
      float occ = 0.0;
      vec2 st = (lp - q) * 0.16;
      for (int i = 1; i <= 12; i++){
        float k = float(i) / 12.0;
        occ = max(occ, (hgt(q + st * k) - h - k * 0.32) * (1.6 - k));
      }
      float shadow = 1.0 - clamp(occ * 4.0, 0.0, 1.0) * uShade;
      float diff = max(dot(n, ld), 0.0) * shadow / (0.55 + dist * dist * 1.1);
      float spec = pow(max(dot(n, normalize(ld + vec3(0.0, 0.0, 1.0))), 0.0), 48.0) * shadow;
      vec3 base = uClay > 0.5 ? vec3(0.78, 0.74, 0.70) : texture(uTexture, q).rgb;
      return base * (0.16 + 1.15 * diff) + vec3(1.0, 0.95, 0.88) * spec * uShine;
    }`,
  },
  {
    id: "glow",
    name: "Glow",
    category: "Alive",
    blurb: "Wide, soft light that spills out of everything bright.",
    taps: 1,
    prep: "glow",
    play: { x: "uSize", y: "uStrength" },
    audio: { uniform: "uStrength", band: "beat" },
    controls: [
      slider("uStrength", "Strength", 0, 2, 0.01, 0.8),
      slider("uSize", "Size", 0, 1, 0.01, 0.6),
      slider("uFrom", "Only above", 0, 1, 0.01, 0.55),
      color("uTint", "Tint", "#ffd9c2"),
    ],
    glsl: `
    uniform sampler2D uHalo;
    vec3 effect(vec2 uv){
      vec3 c = texture(uTexture, uv).rgb;
      vec3 g = texture(uHalo, uv).rgb * uTint * uStrength;
      return 1.0 - (1.0 - clamp(c, 0.0, 1.0)) * exp(-g * 1.6);
    }`,
  },
  {
    id: "diffusion",
    name: "True Dither",
    category: "Alive",
    blurb: "Redraws the picture with a handful of colors, pixel by pixel.",
    taps: 1,
    prep: "diffuse",
    play: { x: "uColors", y: "uPixel" },
    audio: { uniform: "uPixel", band: "bass" },
    controls: [
      select("uPalette", "Colors", PALETTE_NAMES, 0),
      { ...slider("uColors", "How many", 2, 16, 1, 6), when: { uniform: "uPalette", is: 0 } },
      slider("uPixel", "Pixel size", 1, 10, 1, 3),
      select("uMethod", "Pattern", ["Fine", "Crisp", "Smooth"], 1),
      slider("uSpread", "Spread", 0, 1, 0.01, 1),
    ],
    glsl: `
    uniform sampler2D uDots;
    vec3 effect(vec2 uv){ return texture(uDots, uv).rgb; }`,
  },
  {
    id: "glass",
    name: "Ribbed Glass",
    category: "Alive",
    blurb: "Looks through a fluted window.",
    taps: 3,
    play: { x: "uRibs", y: "uBend" },
    audio: { uniform: "uBend", band: "bass" },
    controls: [
      slider("uRibs", "Ribs", 4, 90, 1, 26),
      slider("uBend", "Bend", 0, 1, 0.01, 0.55),
      slider("uTurn", "Angle", 0, 180, 1, 0),
      slider("uFrost", "Frost", 0, 1, 0.01, 0.12),
      slider("uEdge", "Edges", 0, 1, 0.01, 0.4),
    ],
    glsl: `
    vec3 effect(vec2 uv){
      vec2 asp = vec2(uResolution.x / uResolution.y, 1.0);
      float a = radians(uTurn);
      vec2 dir = vec2(cos(a), sin(a));
      float t = dot((uv - 0.5) * asp, dir) * uRibs / max(asp.x, 1.0);
      float f = fract(t) - 0.5;
      float lens = -f * (0.35 + 1.3 * f * f) * uBend * 7.0 * max(asp.x, 1.0) / uRibs;
      vec2 jit = (vec2(hash21(floor(uv * uResolution) + 3.1), hash21(floor(uv * uResolution) + 9.7)) - 0.5) * uFrost * 0.03;
      vec2 o = dir * lens / asp + jit;
      vec2 s = dir * lens / asp * 0.09;
      vec3 c = vec3(texture(uTexture, clamp(uv + o + s, 0.0, 1.0)).r, texture(uTexture, clamp(uv + o, 0.0, 1.0)).g, texture(uTexture, clamp(uv + o - s, 0.0, 1.0)).b);
      float shade = 1.0 - uEdge * 0.75 * smoothstep(0.22, 0.5, abs(f));
      float shine = uEdge * 0.35 * smoothstep(0.1, 0.0, abs(f + 0.24));
      return c * shade + shine * (0.25 + luma(c));
    }`,
  },
];
