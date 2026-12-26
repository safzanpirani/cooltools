import { beforeEach, expect, test } from "bun:test";
import { PRESETS } from "../src/presets";
import { makeNode, useStore } from "./store";

const s = () => useStore.getState();
const ids = () => s().pipeline.map((n) => n.effectId);

beforeEach(() => {
  s().endEdit();
  useStore.setState({ pipeline: [], selected: null, look: null, seed: null, past: [], future: [] });
});

test("every kind of edit can be undone and redone, one step each", () => {
  const first = () => s().pipeline[0].uid;
  const edits = [
    () => s().addEffect("adjust"),
    () => s().addEffect("cmyk", 0),
    () => s().duplicateNode(first()),
    () => s().moveNode(first(), 2),
    () => s().toggleNode(first()),
    () => s().setParams(first(), { uCell: 12 }),
    () => s().setMod(first(), "uCell", "bass"),
    () => s().setReach(first(), "uCell", 0.8),
    () => s().setMask(first(), { type: 1 }),
    () => s().resetNode(first()),
    () => s().removeNode(first()),
    () => s().applyLook(PRESETS[0]),
    () => s().remix("k7"),
    () => s().load([makeNode("custom")]),
    () => s().setCode(first(), "vec3 effect(vec2 uv){ return vec3(uv, 0.0); }"),
    () => s().clear(),
  ];
  const stacks = [structuredClone(s().pipeline)];
  for (const edit of edits) {
    edit();
    expect(s().pipeline).not.toEqual(stacks.at(-1)!);
    stacks.push(structuredClone(s().pipeline));
  }
  for (const stack of stacks.slice(0, -1).toReversed()) {
    s().undo();
    expect(s().pipeline).toEqual(stack);
  }
  for (const stack of stacks.slice(1)) {
    s().redo();
    expect(s().pipeline).toEqual(stack);
  }
});

test("effects land where they are put, and changing a copy leaves the original alone", () => {
  s().addEffect("adjust");
  s().addEffect("glow");
  s().addEffect("cmyk", 1);
  s().duplicateNode(s().pipeline[0].uid);
  expect(ids()).toEqual(["adjust", "adjust", "cmyk", "glow"]);
  s().setParam(s().pipeline[1].uid, "uBrightness", 0.2);
  expect(s().pipeline.slice(0, 2).map((n) => n.params.uBrightness)).toEqual([0, 0.2]);
  s().moveNode(s().pipeline[3].uid, 0);
  expect(ids()).toEqual(["glow", "adjust", "adjust", "cmyk"]);
});

test("a new edit after undo leaves nothing to redo", () => {
  s().addEffect("adjust");
  s().addEffect("glow");
  s().undo();
  s().addEffect("film");
  s().redo();
  expect(ids()).toEqual(["adjust", "film"]);
  s().undo();
  expect(ids()).toEqual(["adjust"]);
});

test("one drag is one undo step; a release, another slider or a pause starts the next", () => {
  const realNow = performance.now;
  let now = 10_000;
  Object.defineProperty(performance, "now", { value: () => now, configurable: true, writable: true });
  try {
    s().addEffect("adjust");
    const { uid } = s().pipeline[0];
    const steps = () => s().past.length - 1;
    for (const v of [0.1, 0.2, 0.3]) {
      now += 100;
      s().setParam(uid, "uBrightness", v);
    }
    expect(steps()).toBe(1);
    s().endEdit();
    s().setParam(uid, "uBrightness", 0.4);
    expect(steps()).toBe(2);
    s().setParam(uid, "uContrast", 1.2);
    expect(steps()).toBe(3);
    now += 2_000;
    s().setParam(uid, "uContrast", 1.4);
    expect(steps()).toBe(4);
    // a drag on the picture changes two sliders at once
    s().setParams(uid, { uBrightness: 0.1, uContrast: 0.5 });
    now += 100;
    s().setParams(uid, { uBrightness: 0.2, uContrast: 0.6 });
    expect(steps()).toBe(5);
    s().undo();
    expect(s().pipeline[0].params).toMatchObject({ uBrightness: 0.4, uContrast: 1.4 });
  } finally {
    Object.defineProperty(performance, "now", { value: realNow, configurable: true, writable: true });
  }
});

test("undo and redo show the look or the remix code that is on the picture", () => {
  s().applyLook(PRESETS[0]);
  s().remix("first");
  s().remix("second");
  s().undo();
  expect(s()).toMatchObject({ look: "Remix", seed: "first" });
  s().undo();
  expect(s().look).toBe(PRESETS[0].name);
  s().redo();
  s().redo();
  expect(s()).toMatchObject({ look: "Remix", seed: "second" });
});

test("a remix code gives the same picture again, also with spaces around it", () => {
  const picture = () => s().pipeline.map(({ effectId, params }) => ({ effectId, params }));
  s().remix("k7");
  const first = picture();
  s().remix("other");
  expect(picture()).not.toEqual(first);
  s().remix("  k7 ");
  expect(picture()).toEqual(first);
});
