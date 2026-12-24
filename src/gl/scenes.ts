// Moving pictures drawn in code, so the first visit has something to play with.
import { HEAD } from "./glsl";

export type SceneId = "eye" | "sea" | "chrome";
export const SCENE_NAMES: Record<SceneId, string> = { eye: "Eye", sea: "Sea", chrome: "Chrome" };

const COMMON = `${HEAD}
out vec4 outColor;
uniform vec2 uResolution, uLook;
uniform float uTime, uBlink, uLevel;
float h1(float n){ return fract(sin(n * 78.233) * 43758.5453); }
float h2(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float ns(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += a * ns(p); p = p * 2.03 + 11.7; a *= 0.5; } return s; }
`;

const EYE = `${COMMON}
const float W = 0.70;
float lidUp(float x){ float t = clamp(x / W, -1.0, 1.0); t += 0.10 * (1.0 - t * t); return 0.315 * pow(max(1.0 - t * t, 0.0), 0.72) + 0.03 * x; }
float lidLo(float x){ float t = clamp(x / W, -1.0, 1.0); t -= 0.08 * (1.0 - t * t); return -0.215 * pow(max(1.0 - t * t, 0.0), 0.85) + 0.03 * x; }

float lashes(vec2 p, float edge, float side, float len, float count, float seed){
  float h = (p.y - edge) * side;
  if (h < 0.0 || h > len * 1.25) return 0.0;
  float x = p.x - (p.x * 1.15 + 0.05) * h * 1.3 - p.x * h * h * 2.2;
  float s = x * count, id = floor(s);
  float r = h1(id + seed);
  float l = len * (0.62 + 0.5 * r) * smoothstep(W * 1.02, W * 0.55, abs(x)) + 0.02;
  float off = (h1(id + seed + 3.7) - 0.5) * 0.5 * h / len;
  float d = abs(fract(s) - 0.5 + off);
  float w = 0.30 * (1.0 - h / l);
  return smoothstep(w, w - 0.16, d) * step(h, l) * step(abs(x), W * 0.98);
}

vec3 eye(vec2 p, vec3 skin, vec3 shade, vec3 flick, vec3 iris1, vec3 iris2, vec3 iris3, float blink){
  float px = 1.6 / uResolution.y * max(1.0, 1.42 * uResolution.y / uResolution.x);
  float up0 = lidUp(p.x), lo = lidLo(p.x);
  float up = mix(lo + 0.004, up0, 1.0 - blink);
  float ax = abs(p.x) / W;

  // skin and make-up
  float above = p.y - up0;
  // make-up follows a softer curve than the lid, so it has no corners
  float bell = exp(-1.9 * ax * ax);
  float over = p.y - 0.305 * bell - 0.03 * p.x, under = p.y + 0.205 * bell - 0.03 * p.x;
  float grain = ns(p * 150.0) - 0.5;
  vec3 col = skin * (1.0 + 0.09 * (ns(p * 7.0) - 0.5));
  col = mix(col, skin * 1.18 + 0.05, smoothstep(0.42, 0.0, length(p - vec2(0.35, 0.52))));
  col = mix(col, skin * vec3(0.55, 0.40, 0.55), smoothstep(-0.06, -0.42, under) * 0.55);
  float wing = over - 0.16 * smoothstep(0.1, 0.9, p.x);
  float powder = smoothstep(0.30, 0.02, wing) * smoothstep(-0.34, 0.06, over) * smoothstep(1.9, 0.5, ax);
  col = mix(col, shade, powder * 0.95);
  col = mix(col, flick, smoothstep(0.40, 0.10, over) * smoothstep(0.02, 0.16, over) * smoothstep(1.35, 0.35, abs(p.x - 0.10) / W) * 0.75);
  float fold = above - 0.075 * smoothstep(1.05, 0.2, ax);
  col *= 1.0 - 0.62 * smoothstep(0.022, 0.0, abs(fold)) * smoothstep(1.02, 0.7, ax);
  col *= 1.0 - 0.28 * smoothstep(0.07, 0.0, fold) * step(0.0, fold) * smoothstep(1.02, 0.7, ax);
  float gleam = smoothstep(0.028, 0.0, abs(above - 0.036)) * smoothstep(0.42, 0.0, abs(p.x + 0.04));
  col += gleam * 0.35 * (1.0 - blink);
  float spark = step(0.985, h2(floor(p * 260.0))) * powder;
  col += spark * 0.55 * (0.5 + 0.5 * sin(uTime * 3.0 + h2(floor(p * 260.0) + 4.0) * 40.0));
  // the lowered lid
  if (p.y < up0 && p.y > up) {
    float k = (up0 - p.y) / max(up0 - lo, 0.01);
    col = mix(shade * 0.8, mix(shade, flick, 0.55) * 1.12, smoothstep(0.0, 0.55, k)) + 0.18 * smoothstep(0.12, 0.0, abs(k - 0.55)) * smoothstep(0.5, 0.0, abs(p.x));
  }
  col += grain * 0.05;
  col *= 1.0 - 0.35 * smoothstep(0.05, 0.0, lo - p.y) * step(p.y, lo) * smoothstep(1.05, 0.8, ax);

  // eyeball
  float open = smoothstep(-px, px, up - p.y) * smoothstep(-px, px, p.y - lo) * step(ax, 1.0);
  if (open > 0.0) {
    vec2 c = uLook * vec2(0.24, 0.085) + vec2(0.0, 0.035);
    vec2 d = p - c;
    d.x *= 1.0 + 0.16 * abs(uLook.x);
    float R = 0.262, r = length(d), q = r / R;
    vec3 ball = vec3(0.97, 0.945, 0.94) - vec3(0.10, 0.20, 0.17) * smoothstep(0.45, 1.0, ax);
    float vein = ax < 0.35 ? 0.0 : smoothstep(0.035, 0.0, abs(fbm(p * vec2(6.0, 15.0) + 3.0) - 0.5)) * smoothstep(0.35, 0.95, ax);
    ball = mix(ball, vec3(0.86, 0.30, 0.30), vein * 0.35);
    ball *= 1.0 - 0.30 * smoothstep(0.30, 0.72, length(p * vec2(0.9, 1.5)));
    ball *= 1.0 - 0.32 * smoothstep(R * 1.22, R * 0.98, r);

    if (q < 1.02) {
    vec2 u = d / max(r, 1e-4);
    float fine = fbm(u * 17.0 + q * 1.1);
    float broad = fbm(u * 5.0 + q * 1.8 + 9.0);
    float ray = pow(fine, 1.4) * 1.7;
    vec3 iris = mix(iris1, iris2, smoothstep(0.42, 0.66, q + 0.42 * (broad - 0.5)));
    iris = mix(iris, iris3, smoothstep(0.70, 1.0, q + 0.15 * (fine - 0.5)));
    iris *= 0.42 + 1.15 * ray;
    iris += iris1 * 0.55 * smoothstep(0.07, 0.0, abs(q - 0.50 - 0.10 * (broad - 0.5))) * ray;
    iris *= 1.0 + 0.5 * max(dot(u, normalize(vec2(0.35, -0.9))), 0.0) * smoothstep(0.3, 0.85, q);
    iris *= 1.0 - 0.88 * smoothstep(0.84, 1.0, q);
    float pupil = 0.335 + 0.17 * uLevel + 0.012 * sin(uTime * 1.7);
    iris *= smoothstep(pupil - 0.015, pupil + 0.055, q);
    ball = mix(ball, iris, smoothstep(R + px, R - px * 2.0, r));
    }

    ball *= 1.0 - 0.62 * smoothstep(0.17, 0.0, up - p.y);
    ball *= 1.0 - 0.20 * smoothstep(0.05, 0.0, p.y - lo);
    // reflections sit on the wet surface and lag behind the turn
    vec2 w = p - uLook * vec2(0.13, 0.05) - vec2(-0.088, 0.128);
    w = mat2(0.985, 0.17, -0.17, 0.985) * (w + vec2(0.0, w.x * w.x * 2.2));
    vec2 b = abs(w) - vec2(0.052, 0.040);
    float box = smoothstep(0.012, -0.004, length(max(b, 0.0)) + min(max(b.x, b.y), 0.0) - 0.008);
    box *= 1.0 - 0.8 * smoothstep(0.006, 0.0, min(abs(w.x), abs(w.y)));
    ball = mix(ball, vec3(1.0), box * 0.93);
    float dotl = smoothstep(0.030, 0.016, length(p - uLook * vec2(0.13, 0.05) - vec2(0.105, -0.085)));
    ball = mix(ball, vec3(1.0), dotl * 0.6);
    float rim = smoothstep(0.020, 0.004, abs(p.y - lo - 0.016)) * smoothstep(1.0, 0.7, ax);
    ball = mix(ball, vec3(0.98, 0.70, 0.66), smoothstep(0.022, 0.0, p.y - lo) * 0.75);
    ball += rim * 0.30 * smoothstep(0.42, 0.62, ns(p * vec2(60.0, 6.0)));
    float duct = smoothstep(0.075, 0.03, length((p - vec2(-W * 0.955, lo + 0.012)) * vec2(0.8, 1.5)));
    ball = mix(ball, vec3(0.90, 0.42, 0.42), duct * 0.8);
    col = mix(col, ball, open);
  }

  // liner and lashes
  float edgeU = p.y - up;
  float thick = 0.014 + 0.026 * smoothstep(-0.55, 0.6, p.x);
  float liner = smoothstep(-0.008, 0.0, edgeU) * smoothstep(thick + 0.006, thick, edgeU) * smoothstep(1.01, 0.97, ax);
  // the wing leaves along the lower lid's line
  vec2 k = p - vec2(W * 0.80, mix(lo, lidUp(W * 0.80), 1.0 - blink));
  float bow = k.y - k.x * 0.30 - k.x * k.x * 1.15;
  float wide = 0.030 * smoothstep(0.32, 0.10, k.x);
  if (ax > 0.80 && p.x > 0.0) liner = max(liner, smoothstep(0.0, 0.03, k.x) * smoothstep(wide + 0.004, wide - 0.004, abs(bow - 0.012)) * step(k.x, 0.32));
  vec3 ink = vec3(0.035, 0.02, 0.05);
  col = mix(col, ink, liner);
  float bl = mix(1.0, -0.75, smoothstep(0.35, 0.9, blink));
  col = mix(col, ink, lashes(p, up, bl > 0.0 ? 1.0 : -1.0, 0.155 * abs(bl) + 0.01, 44.0, 1.0) * 0.96);
  col = mix(col, ink, lashes(p, lo, -1.0, 0.062, 30.0, 40.0) * 0.8);
  return col;
}

void main(){
  float asp = uResolution.x / uResolution.y;
  vec2 p = (vTexCoord - 0.5) * vec2(asp, 1.0) * max(1.0, 1.42 / asp);
  // tall screens get a column of eyes
  float rows = asp < 0.8 ? 0.94 : 1e3;
  float row = floor(p.y / rows + 0.5);
  p.y -= row * rows;
  float late = clamp(uBlink * 1.0, 0.0, 1.0);
  vec3 c;
  // skin, shade, flick, iris inside out; the eye itself is compiled once
  vec3 a[6] = vec3[6](vec3(1.0, 0.36, 0.25), vec3(0.10, 0.16, 0.86), vec3(0.98, 0.20, 0.56), vec3(1.0, 0.72, 0.18), vec3(0.05, 0.74, 0.72), vec3(0.01, 0.22, 0.42));
  if (row != 0.0) a = vec3[6](vec3(0.99, 0.76, 0.16), vec3(0.93, 0.13, 0.36), vec3(1.0, 0.46, 0.12), vec3(0.75, 0.95, 0.35), vec3(0.12, 0.62, 0.32), vec3(0.02, 0.20, 0.16));
  c = eye(p, a[0], a[1], a[2], a[3], a[4], a[5], late);
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

const SEA = `${COMMON}
float ridge(float x, float s){ return fbm(vec2(x * 1.7 + s * 7.0, s)) * 0.75 + 0.12 * ns(vec2(x * 14.0, s)); }
vec3 sky(vec2 p, float t){
  vec3 c = mix(vec3(1.0, 0.58, 0.22), vec3(0.95, 0.20, 0.38), smoothstep(0.0, 0.25, p.y));
  c = mix(c, vec3(0.22, 0.09, 0.42), smoothstep(0.18, 0.52, p.y));
  c = mix(c, vec3(0.03, 0.03, 0.13), smoothstep(0.45, 0.95, p.y));
  float star = step(0.9965, h2(floor(p * 210.0))) * smoothstep(0.3, 0.6, p.y);
  c += star * (0.6 + 0.4 * sin(t * 3.0 + h2(floor(p * 210.0)) * 60.0));
  vec2 s = p - vec2(uLook.x * 0.16, 0.20 + 0.03 * uLook.y);
  float d = length(s), R = 0.185 + 0.035 * uLevel;
  c += vec3(1.0, 0.45, 0.2) * 0.42 * exp(-max(d - R, 0.0) * 6.0);
  c = mix(c, mix(vec3(1.0, 0.36, 0.28), vec3(1.0, 0.92, 0.46), smoothstep(-R, R, s.y)), smoothstep(R + 0.002, R - 0.002, d));
  float cl = fbm(vec2(p.x * 1.6 + t * 0.03, p.y * 8.0));
  c = mix(c, vec3(1.0, 0.50, 0.42), smoothstep(0.55, 0.78, cl) * smoothstep(0.0, 0.18, p.y) * smoothstep(0.62, 0.25, p.y) * 0.6);
  for (int i = 0; i < 3; i++) {
    float f = float(i);
    float h = 0.145 - f * 0.045 + (ridge(p.x * (1.0 + f * 0.35) - uLook.x * (0.05 + f * 0.07) + 3.0, f + 1.0) - 0.45) * (0.24 - f * 0.05);
    h *= smoothstep(0.05, 0.55 + f * 0.1, abs(p.x));
    c = mix(c, mix(vec3(0.62, 0.17, 0.38), vec3(0.08, 0.03, 0.17), f * 0.5), smoothstep(0.003, -0.003, p.y - h));
  }
  return c;
}
void main(){
  float asp = uResolution.x / uResolution.y;
  vec2 p = (vTexCoord - vec2(0.5, 0.40)) * vec2(asp, 1.0) * max(1.0, 0.95 / asp);
  vec3 c;
  if (p.y > 0.0) c = sky(p, uTime);
  else {
    float z = 0.05 / (0.02 - p.y);
    vec2 w = vec2(p.x * z, z);
    float a = fbm(vec2(w.x * 7.0, w.y * 26.0 + uTime * 0.9)) - 0.47;
    float b = ns(vec2(w.x * 22.0 - uTime * 0.4, w.y * 80.0 + uTime * 1.6)) - 0.5;
    float tilt = (a * 0.9 + b * 0.35) * smoothstep(0.0, -0.10, p.y);
    vec2 m = vec2(p.x + tilt * 0.10, abs(-p.y * 0.85 + tilt * 0.30));
    c = sky(m, uTime) * vec3(0.72, 0.66, 0.86);
    c = mix(c, vec3(0.03, 0.03, 0.13), smoothstep(0.0, -0.5, p.y) * 0.72);
    c += vec3(1.0, 0.75, 0.45) * smoothstep(0.20, 0.42, tilt) * exp(-abs(p.x - uLook.x * 0.16) * 6.0) * 0.8;
  }
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

const CHROME = `${COMMON}
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * h * k / 6.0; }
float map(vec3 p){
  float t = uTime * 0.55;
  float d = length(p) - 0.52;
  for (int i = 0; i < 5; i++) {
    float f = float(i);
    vec3 c = vec3(sin(t * (0.7 + f * 0.13) + f * 2.1), cos(t * (0.9 - f * 0.07) + f * 1.3), sin(t * 0.6 + f * 2.9)) * (0.62 + 0.10 * sin(f * 3.0));
    d = smin(d, length(p - c) - (0.23 + 0.05 * sin(f * 5.0)) * (1.0 + 0.25 * uLevel), 0.62);
  }
  d = smin(d, length(p - vec3(uLook * vec2(0.95, 0.75), 0.55)) - 0.20, 0.55);
  return d + 0.012 * sin(p.x * 9.0 + t) * sin(p.y * 8.0 - t) * sin(p.z * 7.0);
}
vec3 studio(vec3 d){
  float y = d.y * 0.5 + 0.5;
  vec3 c = mix(vec3(0.10, 0.03, 0.16), vec3(0.98, 0.34, 0.20), smoothstep(0.15, 0.55, y));
  c = mix(c, vec3(1.0, 0.80, 0.42), smoothstep(0.52, 0.72, y));
  c = mix(c, vec3(0.16, 0.42, 0.90), smoothstep(0.74, 0.98, y));
  c += vec3(1.3) * smoothstep(0.12, 0.03, abs(d.x + 0.45 + d.y * 0.2)) * smoothstep(-0.1, 0.3, d.y);
  c += vec3(0.2, 0.9, 0.95) * smoothstep(0.10, 0.02, abs(d.x - 0.70)) * smoothstep(0.6, 0.0, abs(d.y));
  c *= 1.0 - 0.75 * smoothstep(0.06, 0.0, abs(d.y + 0.04));
  return c;
}
void main(){
  float asp = uResolution.x / uResolution.y;
  vec2 p = (vTexCoord - 0.5) * vec2(asp, 1.0) * 2.0 * max(1.0, 1.05 / asp);
  vec3 bg = mix(vec3(0.98, 0.83, 0.72), vec3(0.95, 0.45, 0.36), smoothstep(-1.1, 1.2, p.y + 0.25 * p.x));
  bg = mix(bg, vec3(0.36, 0.13, 0.40), smoothstep(0.6, 2.1, length(p - vec2(-0.3, 0.2))));
  float sh = length((p - vec2(0.05, -0.93)) * vec2(0.75, 3.2));
  bg *= 1.0 - 0.45 * smoothstep(0.9, 0.1, sh);
  vec3 ro = vec3(0.0, 0.0, 3.4), rd = normalize(vec3(p, -2.45));
  float t = 1.6, d = 1.0; bool hit = false;
  for (int i = 0; i < 56; i++) {
    d = map(ro + rd * t);
    if (d < 0.0015) { hit = true; break; }
    t += d * 0.92;
    if (t > 5.4) break;
  }
  vec3 c = bg;
  if (hit) {
    vec3 q = ro + rd * t;
    vec2 e = vec2(0.0025, -0.0025);
    vec3 n = normalize(e.xyy * map(q + e.xyy) + e.yyx * map(q + e.yyx) + e.yxy * map(q + e.yxy) + e.xxx * map(q + e.xxx));
    vec3 r = reflect(rd, n);
    float fr = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
    vec3 film = 0.5 + 0.5 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + dot(n, -rd) * 1.1 + 0.15));
    c = studio(r) * mix(vec3(0.95), film * 1.3, 0.28) + fr * vec3(0.9, 0.7, 0.8) * 0.5;
    float ao = clamp(map(q + n * 0.18) / 0.18, 0.0, 1.0);
    c *= 0.45 + 0.55 * ao;
  }
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

export const SCENES: Record<SceneId, string> = { eye: EYE, sea: SEA, chrome: CHROME };
