import { describe, expect, test } from "bun:test";
import { decodeState, encodeState, linkSound, makeNode } from "../src/store";
import { CUSTOM_DEFAULT, EFFECTS } from "../src/effects/list";
import { MOD_SOURCES } from "../src/audio";
import type { MaskParams, PipelineNode, SliderControl } from "../src/effects/types";

// the share format every release has used: base64 of URI-encoded JSON
const legacyLink = (items: unknown) => btoa(encodeURIComponent(JSON.stringify(items)));

// a value inside the slider's range, on one of its steps, that differs from its default
function changedSliderValue(c: SliderControl): number {
  const steps = Math.round((c.max - c.min) / c.step);
  for (const frac of [0.37, 0.63, 0.21, 0.79, 0.5]) {
    const k = Math.min(steps, Math.max(0, Math.round(steps * frac)));
    const v = Number((c.min + k * c.step).toFixed(6));
    if (v !== c.default) return v;
  }
  return c.min;
}

describe("share links", () => {
  test("every effect's changed controls come back unchanged", () => {
    const nodes = EFFECTS.map((effect) => {
      const params: Record<string, number | string> = {};
      for (const c of effect.controls) {
        if (c.type === "slider") params[c.uniform] = changedSliderValue(c);
        else if (c.type === "toggle") params[c.uniform] = c.default ? 0 : 1;
        else if (c.type === "select") params[c.uniform] = (c.default + 1) % c.options.length;
        else params[c.uniform] = c.default.toLowerCase() === "#a1b2c3" ? "#d4e5f6" : "#a1b2c3";
      }
      return makeNode(effect.id, params);
    });
    const hash = encodeState(nodes);
    const decoded = decodeState(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.map((n) => n.effectId)).toEqual(nodes.map((n) => n.effectId));
    decoded!.forEach((node, i) => {
      expect(node.enabled).toBe(true);
      expect(node.params).toEqual(nodes[i].params);
    });
    expect(encodeState(decoded!)).toBe(hash);
  });

  test("a stack keeps its order, repeated effects and switched-off effects", () => {
    const first = makeNode("swirl", { uAmount: 2, uRadius: 0.3 });
    const off = makeNode("invert", { uAmount: 0.4 });
    off.enabled = false;
    const second = makeNode("swirl", { uAmount: -7.5, uRadius: 0.9 });
    const decoded = decodeState(encodeState([first, off, second]))!;
    expect(decoded.map((n) => n.effectId)).toEqual(["swirl", "invert", "swirl"]);
    expect(decoded.map((n) => n.enabled)).toEqual([true, false, true]);
    expect(decoded[0].params).toEqual({ uAmount: 2, uRadius: 0.3 });
    expect(decoded[1].params).toEqual({ uAmount: 0.4 });
    expect(decoded[2].params).toEqual({ uAmount: -7.5, uRadius: 0.9 });
  });

  test("sliders linked to sound or a wave keep their source and how far they go", () => {
    const swirl: PipelineNode = {
      ...makeNode("swirl", { uAmount: 4, uRadius: 0.7 }),
      mods: { uAmount: "bass", uRadius: "saw" },
      reach: { uAmount: 0, uRadius: 0.5 },
    };
    const adjust: PipelineNode = {
      ...makeNode("adjust", { uBrightness: 0.2, uContrast: 1.3, uGamma: 1.5, uSaturation: 0.8, uHue: 0.1 }),
      mods: { uBrightness: "level", uContrast: "mid", uGamma: "treble", uHue: "beat" },
      reach: { uBrightness: 0.1, uContrast: 0.2, uGamma: 0.3, uHue: 1 },
    };
    const halftone: PipelineNode = {
      ...makeNode("halftone", { uCell: 12 }),
      mods: { uCell: "sine" },
      reach: { uCell: 0.35 },
    };
    const nodes = [swirl, adjust, halftone];
    const sources = nodes.flatMap((n) => Object.values(n.mods ?? {}));
    expect(sources.toSorted()).toEqual(MOD_SOURCES.toSorted());
    const decoded = decodeState(encodeState(nodes))!;
    decoded.forEach((node, i) => {
      expect(node.mods).toEqual(nodes[i].mods);
      expect(node.reach).toEqual(nodes[i].reach);
    });

    // turning sound on links effects automatically; those links survive the share too
    const linked = linkSound([
      makeNode("swirl"),
      makeNode("invert", { uAmount: 0.6 }),
      makeNode("pixelate", { uSize: 20 }),
    ]);
    const shared = decodeState(encodeState(linked))!;
    expect(shared[0].mods).toEqual({ uAmount: "bass" });
    expect(shared[1].mods).toEqual({ uAmount: "beat" });
    expect(shared[2].mods).toEqual({ uSize: "bass" });
    shared.forEach((node, i) => {
      expect(node.mods).toEqual(linked[i].mods);
      expect(node.reach).toEqual(linked[i].reach);
    });
  });

  test("radial and linear masks come back with all their settings", () => {
    const radial: MaskParams = { type: 1, cx: 0.2, cy: 0.85, size: 0.6, feather: 0.05, angle: 0, invert: 1 };
    const side: MaskParams = { type: 2, cx: 0.75, cy: 0.15, size: 0.3, feather: 0.25, angle: 135, invert: 0 };
    const masked: PipelineNode = { ...makeNode("swirl", { uAmount: 5 }), mask: radial };
    const linear: PipelineNode = { ...makeNode("invert"), mask: side };
    const plain = makeNode("halftone", { uCell: 20 });
    const decoded = decodeState(encodeState([masked, linear, plain]))!;
    expect(decoded[0].mask).toEqual(radial);
    expect(decoded[1].mask).toEqual(side);
    expect(decoded[2].mask?.type ?? 0).toBe(0);

    // an older link that only says which mask kind was on gets sensible defaults for the rest
    const old = decodeState(legacyLink([{ e: "swirl", on: 1, p: {}, k: { type: 2 } }]))!;
    expect(old[0].mask).toEqual({ type: 2, cx: 0.5, cy: 0.5, size: 0.35, feather: 0.15, angle: 0, invert: 0 });
  });

  test("custom GLSL code comes back byte for byte with its sliders, mask and link", () => {
    const code = `// café 🎨 % + \r\nvec3 effect(vec2 uv){\n  float k = mod(uA * 100.0, 3.0);\n  vec3 c = texture(uTexture, uv).rgb;\n  return mix(c, c.bgr, uB) * (1.0 - uC * k);\n}`;
    const edited: PipelineNode = {
      ...makeNode("custom", { uA: 0.8, uB: 0.2, uC: 0.6 }),
      code,
      mods: { uA: "mid", uB: "sine" },
      reach: { uA: 0.45, uB: 1 },
      mask: { type: 2, cx: 0.3, cy: 0.4, size: 0.55, feather: 0.1, angle: 270, invert: 1 },
    };
    const starter = makeNode("custom", { uC: 0.1 });
    const decoded = decodeState(encodeState([edited, starter]))!;
    expect(decoded[0].code).toBe(code);
    expect(decoded[0].params).toEqual(edited.params);
    expect(decoded[0].mods).toEqual(edited.mods);
    expect(decoded[0].reach).toEqual(edited.reach);
    expect(decoded[0].mask).toEqual(edited.mask);
    expect(decoded[1].code).toBe(CUSTOM_DEFAULT);
    expect(decoded[1].params).toEqual({ uA: 0.5, uB: 0.5, uC: 0.1 });
  });

  test("links from older releases with fewer fields open with the values they had", () => {
    const hash = legacyLink([
      // early link: full params, no links, mask or code
      { e: "adjust", on: 1, p: { uBrightness: -0.2, uContrast: 1.4, uGamma: 0.9, uSaturation: 1.7, uHue: 0.25, uRetired: 7 } },
      // only the fields the visitor changed were stored
      { e: "halftone", on: 1, p: { uCell: 20 } },
      // v5: audio bands only, before reach existed
      { e: "wave", on: 1, p: { uAmp: 0.04, uFreq: 30 }, m: { uAmp: "bass", uFreq: "sine" } },
      { e: "swirl", on: 0, p: { uAmount: 6, uRadius: 0.25 } },
      // v6: custom code, a mask and a link on one node
      {
        e: "custom",
        on: 1,
        p: { uA: 0.25 },
        c: "vec3 effect(vec2 uv){ return texture(uTexture, uv).rgb; }",
        k: { type: 1, cx: 0.4, cy: 0.6, size: 0.5, feather: 0.2, angle: 0, invert: 1 },
        m: { uA: "treble" },
      },
    ]);
    const decoded = decodeState(hash)!;
    expect(decoded).toHaveLength(5);
    expect(decoded[0].params).toEqual({ uBrightness: -0.2, uContrast: 1.4, uGamma: 0.9, uSaturation: 1.7, uHue: 0.25 });
    expect(decoded[1].params).toEqual({ uCell: 20, uAngle: 15, uInvert: 0, uFg: "#0a0a0a", uBg: "#f4f1ea" });
    expect(decoded[2].params).toEqual({ uAmp: 0.04, uFreq: 30, uSpeed: 1 });
    expect(decoded[2].mods).toEqual({ uAmp: "bass", uFreq: "sine" });
    expect(decoded[2].reach).toBeUndefined();
    expect(decoded[3].enabled).toBe(false);
    expect(decoded[3].params).toEqual({ uAmount: 6, uRadius: 0.25 });
    expect(decoded[4].params).toEqual({ uA: 0.25, uB: 0.5, uC: 0.5 });
    expect(decoded[4].code).toBe("vec3 effect(vec2 uv){ return texture(uTexture, uv).rgb; }");
    expect(decoded[4].mask).toEqual({ type: 1, cx: 0.4, cy: 0.6, size: 0.5, feather: 0.2, angle: 0, invert: 1 });
    expect(decoded[4].mods).toEqual({ uA: "treble" });
  });

  test("unknown effects in a link are dropped and the rest of the stack stays in order", () => {
    const decoded = decodeState(
      legacyLink([
        { e: "swirl", on: 1, p: { uAmount: 1.5 } },
        { e: "sepia-9000", on: 1, p: { uAmount: 9 } },
        { e: "invert", on: 0, p: { uAmount: 0.3 } },
        null,
        { e: 42, on: 1, p: {} },
        { e: "pixelate", on: 1, p: { uSize: 24 } },
      ]),
    )!;
    expect(decoded.map((n) => n.effectId)).toEqual(["swirl", "invert", "pixelate"]);
    expect(decoded[0].params).toEqual({ uAmount: 1.5, uRadius: 0.5 });
    expect(decoded[1].enabled).toBe(false);
    expect(decoded[2].params).toEqual({ uSize: 24 });
    expect(decodeState(legacyLink([{ e: "sepia-9000", on: 1, p: {} }]))).toEqual([]);
  });

  test("values outside a control's range are brought back into it", () => {
    const decoded = decodeState(
      legacyLink([
        { e: "swirl", on: 1, p: { uAmount: 999, uRadius: -2 } },
        { e: "dither", on: 1, p: { uScale: 0, uLevels: 50, uMono: 3 } },
        { e: "halftone", on: 1, p: { uCell: "huge", uAngle: 9000, uInvert: -1, uFg: "red", uBg: "#12345" } },
        { e: "diffusion", on: 1, p: { uPalette: 99, uMethod: -3, uColors: 0, uPixel: 2.6, uSpread: null } },
        { e: "invert", on: 1, p: {}, k: { type: 9, cx: 4, cy: -1, size: 5, feather: 9, angle: 400, invert: 7 } },
        { e: "invert", on: 1, p: {}, k: { type: 0, cx: 0.2 } },
      ]),
    )!;
    expect(decoded[0].params).toEqual({ uAmount: 10, uRadius: 0.1 });
    expect(decoded[1].params).toEqual({ uScale: 1, uLevels: 8, uMono: 1 });
    expect(decoded[2].params).toEqual({ uCell: 8, uAngle: 90, uInvert: 0, uFg: "#0a0a0a", uBg: "#f4f1ea" });
    expect(decoded[3].params).toEqual({ uPalette: 6, uColors: 2, uPixel: 2.6, uMethod: 0, uSpread: 1 });
    expect(decoded[4].mask).toEqual({ type: 2, cx: 1, cy: 0, size: 1, feather: 0.5, angle: 360, invert: 1 });
    expect(decoded[5].mask?.type ?? 0).toBe(0);
  });

  test("broken links are rejected", () => {
    const broken = [
      "",
      "not-a-valid-link!!!",
      "%%%%",
      btoa("not json"),
      btoa(encodeURIComponent('{"e":"swirl","on":1,"p":{}}')),
      btoa(encodeURIComponent('"swirl"')),
      btoa(encodeURIComponent("null")),
      btoa(encodeURIComponent("42")),
      legacyLink(Array.from({ length: 101 }, () => ({ e: "invert", on: 1, p: {} }))),
    ];
    for (const hash of broken) expect(decodeState(hash)).toBeNull();
    // a full stack at the limit still opens
    const many = Array.from({ length: 100 }, () => ({ e: "invert", on: 1, p: {} }));
    expect(decodeState(legacyLink(many))).toHaveLength(100);
  });
});
