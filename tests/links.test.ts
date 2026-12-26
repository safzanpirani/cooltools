import { expect, test } from "bun:test";
import { EFFECTS } from "../src/effects/list";
import type { PipelineNode } from "../src/effects/types";
import { decodeState, encodeState, makeNode } from "./store";

// the share format every release has used: base64 of URI-encoded JSON
const link = (items: unknown) => btoa(encodeURIComponent(JSON.stringify(items)));
const withoutUid = (nodes: PipelineNode[]) => nodes.map((n) => ({ ...n, uid: "" }));

test("every changed control of every effect survives a share link", () => {
  const nodes = EFFECTS.map((effect) => {
    const params: Record<string, number | string> = {};
    for (const c of effect.controls) {
      if (c.type === "slider") params[c.uniform] = c.default === c.max ? c.min : c.max;
      else if (c.type === "toggle") params[c.uniform] = c.default ? 0 : 1;
      else if (c.type === "select") params[c.uniform] = (c.default + 1) % c.options.length;
      else params[c.uniform] = "#a1b2c3";
    }
    return makeNode(effect.id, params);
  });
  expect(withoutUid(decodeState(encodeState(nodes))!)).toEqual(withoutUid(nodes));
});

test("a share link keeps the order, switched-off effects, sound links, masks and custom code", () => {
  const nodes: PipelineNode[] = [
    {
      ...makeNode("swirl", { uAmount: 4 }),
      mods: { uAmount: "bass", uRadius: "saw" },
      reach: { uAmount: 0, uRadius: 0.5 },
      mask: { type: 1, cx: 0.2, cy: 0.85, size: 0.6, feather: 0.05, angle: 0, invert: 1 },
    },
    { ...makeNode("invert"), enabled: false },
    {
      ...makeNode("custom", { uA: 0.8 }),
      code: "// café 🎨 % + \r\nvec3 effect(vec2 uv){\n  return texture(uTexture, uv).bgr * uA;\n}",
      mask: { type: 2, cx: 0.75, cy: 0.15, size: 0.3, feather: 0.25, angle: 135, invert: 0 },
    },
    makeNode("swirl", { uAmount: -7.5 }),
  ];
  expect(withoutUid(decodeState(encodeState(nodes))!)).toEqual(withoutUid(nodes));
});

test("an older link opens with its values, defaults for the rest, and without effects that are gone", () => {
  const opened = decodeState(
    link([
      { e: "halftone", on: 1, p: { uCell: 20, uRetired: 7 } },
      { e: "sepia-9000", on: 1, p: { uAmount: 9 } },
      null,
      // from before a sound link had a reach
      { e: "wave", on: 0, p: { uAmp: 0.04 }, m: { uAmp: "bass" } },
      { e: "swirl", on: 1, p: {}, k: { type: 2 } },
    ]),
  )!;
  expect(opened.map((n) => n.effectId)).toEqual(["halftone", "wave", "swirl"]);
  expect(opened[0].params).toEqual({ uCell: 20, uAngle: 15, uInvert: 0, uFg: "#0a0a0a", uBg: "#f4f1ea" });
  expect(opened[1]).toMatchObject({ enabled: false, params: { uAmp: 0.04, uFreq: 18, uSpeed: 1 }, mods: { uAmp: "bass" } });
  expect(opened[2].mask).toEqual({ type: 2, cx: 0.5, cy: 0.5, size: 0.35, feather: 0.15, angle: 0, invert: 0 });
});

test("values in a link that a control cannot have are brought back into its range", () => {
  const opened = decodeState(
    link([
      { e: "halftone", on: 1, p: { uCell: "huge", uAngle: 9000, uInvert: 3, uFg: "red", uBg: "#12345" } },
      { e: "diffusion", on: 1, p: { uPalette: 99, uMethod: -3, uColors: 0, uSpread: null } },
      { e: "invert", on: 1, p: {}, k: { type: 9, cx: 4, cy: -1, size: 5, feather: 9, angle: 400, invert: 7 } },
    ]),
  )!;
  expect(opened[0].params).toEqual({ uCell: 8, uAngle: 90, uInvert: 1, uFg: "#0a0a0a", uBg: "#f4f1ea" });
  expect(opened[1].params).toEqual({ uPalette: 6, uColors: 2, uPixel: 3, uMethod: 0, uSpread: 1 });
  expect(opened[2].mask).toEqual({ type: 2, cx: 1, cy: 0, size: 1, feather: 0.5, angle: 360, invert: 1 });
});

test("a broken or endless link is rejected", () => {
  const endless = Array.from({ length: 101 }, () => ({ e: "invert", on: 1, p: {} }));
  for (const hash of ["", "not-a-valid-link!!!", btoa("%%%%"), btoa("not json"), link(null), link({ e: "swirl" }), link(endless)]) {
    expect(decodeState(hash)).toBeNull();
  }
});
