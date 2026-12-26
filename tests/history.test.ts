import { beforeEach, expect, mock, test } from "bun:test";
import type { MaskParams, ModSource, ParamValue, PipelineNode, SliderControl } from "../src/effects/types";
import { defaultMask } from "../src/effects/types";
import { EFFECT_BY_ID } from "../src/effects/list";
import { PRESETS } from "../src/presets";

// The store imports zustand, which a bare checkout does not have installed.
// A static import of the store would resolve zustand before this stub exists.
type StoreSet<T> = (partial: Partial<T> | ((state: T) => Partial<T>)) => void;

mock.module("zustand", () => ({
  create: <T,>(factory: (set: StoreSet<T>, get: () => T) => T) => {
    let state: T;
    const set: StoreSet<T> = (partial) => {
      const next = typeof partial === "function" ? partial(state) : partial;
      state = { ...state, ...next };
    };
    const get = () => state;
    state = factory(set, get);
    return Object.assign(() => get(), {
      getState: get,
      setState: set,
      subscribe: () => () => {},
    });
  },
}));

const { makeNode, useStore } = await import("../src/store");

const fresh = () => ({
  source: null,
  pipeline: [] as PipelineNode[],
  selected: null as string | null,
  look: null as string | null,
  seed: null as string | null,
  sound: null,
  compare: null,
  playing: true,
  past: [] as PipelineNode[][],
  future: [] as PipelineNode[][],
});

function reset() {
  useStore.getState().endEdit();
  useStore.setState(fresh());
}

beforeEach(reset);

function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t = t + Math.imul(t ^ (t >>> 7), t | 61) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(list: T[], r: () => number): T {
  return list[Math.floor(r() * list.length)];
}

const sliderControls = (effectId: string): SliderControl[] => {
  const out: SliderControl[] = [];
  for (const c of EFFECT_BY_ID[effectId].controls) if (c.type === "slider") out.push(c);
  return out;
};

const declaredParams = (effectId: string): Record<string, ParamValue> =>
  Object.fromEntries(EFFECT_BY_ID[effectId].controls.map((c) => [c.uniform, c.default]));

const differentSliderValue = (c: SliderControl, current: number, r: () => number): number => {
  for (let i = 0; i < 12; i++) {
    const v = Math.min(c.max, Math.max(c.min, +(c.min + r() * (c.max - c.min)).toFixed(3)));
    if (v !== current) return v;
  }
  return current === c.max ? c.min : c.max;
};

const clone = (pipeline: PipelineNode[]) => structuredClone(pipeline);
const shape = (pipeline = useStore.getState().pipeline) =>
  pipeline.map(({ effectId, enabled, params, mods, reach, mask, code }) => ({
    effectId,
    enabled,
    params,
    mods,
    reach,
    mask,
    code,
  }));

test("any completed sequence of edits can be undone and redone to the same stacks", () => {
  const r = seeded(0x5eedc0de);
  const effectIds = Object.keys(EFFECT_BY_ID);
  const sliderEffects = effectIds.filter((id) => sliderControls(id).length > 0);
  const modSources: (ModSource | null)[] = [null, "level", "bass", "mid", "treble", "beat", "sine", "saw"];

  reset();
  const states: PipelineNode[][] = [clone(useStore.getState().pipeline)];
  const steps = 30;

  for (let step = 0; step < steps; step++) {
    const s = useStore.getState();
    s.endEdit();
    const before = s.past.length;
    const op = Math.floor(r() * 14);

    if (op === 0) {
      s.addEffect(pick(effectIds, r));
    } else if (op === 1 && s.pipeline.length) {
      s.removeNode(pick(s.pipeline, r).uid);
    } else if (op === 2 && s.pipeline.length > 1) {
      const from = Math.floor(r() * s.pipeline.length);
      let to = Math.floor(r() * (s.pipeline.length - 1));
      if (to >= from) to++;
      s.moveNode(s.pipeline[from].uid, to);
    } else if (op === 3 && s.pipeline.length) {
      s.duplicateNode(pick(s.pipeline, r).uid);
    } else if (op === 4 && s.pipeline.length) {
      s.toggleNode(pick(s.pipeline, r).uid);
    } else if (op === 5 && s.pipeline.length) {
      const nodes = s.pipeline.filter((n) => sliderControls(n.effectId).length > 0);
      if (nodes.length) {
        const n = pick(nodes, r);
        const c = pick(sliderControls(n.effectId), r);
        s.setParam(n.uid, c.uniform, differentSliderValue(c, Number(n.params[c.uniform]), r));
      } else {
        s.addEffect(pick(sliderEffects, r));
      }
    } else if (op === 6 && s.pipeline.length) {
      const nodes = s.pipeline.filter((n) => sliderControls(n.effectId).length > 0);
      if (nodes.length) {
        const n = pick(nodes, r);
        const controls = sliderControls(n.effectId);
        const a = pick(controls, r);
        const values: Record<string, ParamValue> = {
          [a.uniform]: differentSliderValue(a, Number(n.params[a.uniform]), r),
        };
        const b = controls.find((c) => c.uniform !== a.uniform);
        if (b) values[b.uniform] = differentSliderValue(b, Number(n.params[b.uniform]), r);
        s.setParams(n.uid, values);
      } else {
        s.addEffect(pick(sliderEffects, r));
      }
    } else if (op === 7 && s.pipeline.length) {
      const nodes = s.pipeline.filter((n) => sliderControls(n.effectId).length > 0);
      if (nodes.length) {
        const n = pick(nodes, r);
        const c = pick(sliderControls(n.effectId), r);
        const current = n.mods?.[c.uniform] ?? null;
        s.setMod(n.uid, c.uniform, pick(modSources.filter((m) => m !== current), r));
      } else {
        s.addEffect(pick(sliderEffects, r));
      }
    } else if (op === 8 && s.pipeline.length) {
      const nodes = s.pipeline.filter((n) => sliderControls(n.effectId).length > 0);
      if (nodes.length) {
        const n = pick(nodes, r);
        const c = pick(sliderControls(n.effectId), r);
        const current = n.reach?.[c.uniform] ?? 1;
        let value = +(r()).toFixed(3);
        if (value === current) value = current === 1 ? 0 : 1;
        s.setReach(n.uid, c.uniform, value);
      } else {
        s.addEffect(pick(sliderEffects, r));
      }
    } else if (op === 9 && s.pipeline.length) {
      const n = pick(s.pipeline, r);
      const current = n.mask ?? defaultMask();
      const edits: { key: keyof MaskParams; values: number[] }[] = [
        { key: "type", values: [1, 2] },
        { key: "invert", values: [0, 1] },
        { key: "size", values: [0.2, 0.5, 0.8] },
        { key: "cx", values: [0.25, 0.75] },
        { key: "cy", values: [0.25, 0.75] },
        { key: "feather", values: [0.05, 0.3] },
        { key: "angle", values: [45, 180] },
      ];
      const edit = pick(edits, r);
      const options = edit.values.filter((v) => v !== current[edit.key]);
      const value = options.length ? pick(options, r) : edit.values[0];
      const mask: Partial<MaskParams> = {};
      mask[edit.key] = value;
      s.setMask(n.uid, mask);
    } else if (op === 10 && s.pipeline.length) {
      s.clear();
    } else if (op === 11) {
      s.applyLook(s.pipeline.length ? pick([null, ...PRESETS], r) : pick(PRESETS, r));
    } else if (op === 12) {
      s.remix(`seed-${step}`);
    } else {
      const a = pick(effectIds, r);
      const b = pick(effectIds, r);
      s.load([makeNode(a), makeNode(b)]);
    }

    const after = useStore.getState();
    expect(after.past.length).toBe(before + 1);
    states.push(clone(after.pipeline));
  }

  const total = steps;
  expect(useStore.getState().past.length).toBe(total);
  expect(useStore.getState().future.length).toBe(0);
  expect(clone(useStore.getState().pipeline)).toEqual(states[total]);

  for (let i = total; i > 0; i--) {
    useStore.getState().undo();
    expect(clone(useStore.getState().pipeline)).toEqual(states[i - 1]);
    expect(useStore.getState().past.length).toBe(i - 1);
    expect(useStore.getState().future.length).toBe(total - i + 1);
  }
  expect(useStore.getState().past.length).toBe(0);

  for (let i = 1; i <= total; i++) {
    useStore.getState().redo();
    expect(clone(useStore.getState().pipeline)).toEqual(states[i]);
    expect(useStore.getState().past.length).toBe(i);
    expect(useStore.getState().future.length).toBe(total - i);
  }
  expect(useStore.getState().future.length).toBe(0);

  // undo partway, redo some, then undo again: the stacks must still line up
  for (let i = 0; i < 7; i++) useStore.getState().undo();
  for (let i = 0; i < 3; i++) useStore.getState().redo();
  expect(clone(useStore.getState().pipeline)).toEqual(states[total - 4]);
  for (let i = 0; i < 3; i++) useStore.getState().undo();
  expect(clone(useStore.getState().pipeline)).toEqual(states[total - 7]);
});

test("a new edit after undo discards the redo stack", () => {
  const s = () => useStore.getState();
  s().addEffect("adjust");
  s().addEffect("glow");
  s().addEffect("film");
  s().undo();
  expect(s().future.length).toBe(1);
  const beforeNew = clone(s().pipeline);

  const uid = s().pipeline[0].uid;
  s().setParam(uid, "uBrightness", 0.2);
  expect(s().future.length).toBe(0);
  const afterNew = clone(s().pipeline);

  s().redo();
  expect(clone(s().pipeline)).toEqual(afterNew);
  s().undo();
  expect(clone(s().pipeline)).toEqual(beforeNew);
});

test("quick changes to one slider join into one undo step; a release, another slider or a pause split them", () => {
  const realNow = performance.now;
  let now = 10_000;
  Object.defineProperty(performance, "now", { value: () => now, configurable: true, writable: true });
  try {
    const s = () => useStore.getState();
    s().addEffect("adjust");
    const uid = s().pipeline[0].uid;
    const brightness = sliderControls("adjust").find((c) => c.uniform === "uBrightness")!;
    const contrast = sliderControls("adjust").find((c) => c.uniform === "uContrast")!;
    const start = s().past.length;

    s().setParam(uid, "uBrightness", 0.1);
    now += 100;
    s().setParam(uid, "uBrightness", 0.2);
    now += 100;
    s().setParam(uid, "uBrightness", 0.3);
    expect(s().past.length).toBe(start + 1);

    s().undo();
    expect(s().pipeline[0].params.uBrightness).toBe(brightness.default);
    s().redo();
    expect(s().pipeline[0].params.uBrightness).toBe(0.3);

    // releasing the slider (endEdit) starts a fresh entry for the same control
    s().setParam(uid, "uBrightness", 0.4);
    now += 100;
    s().endEdit();
    s().setParam(uid, "uBrightness", 0.5);
    expect(s().past.length).toBe(start + 3);

    // a different control is always its own entry
    s().setParam(uid, "uContrast", 1.2);
    expect(s().past.length).toBe(start + 4);

    // a pause longer than a drag's step gap starts a new entry too
    now += 2_000;
    s().setParam(uid, "uContrast", 1.4);
    expect(s().past.length).toBe(start + 5);
    s().undo();
    expect(s().pipeline[0].params.uContrast).toBe(1.2);
    s().undo();
    expect(s().pipeline[0].params.uContrast).toBe(contrast.default);

    // dragging on the picture sets several controls at once; one drag joins
    reset();
    now += 1_000;
    s().addEffect("adjust");
    const dragUid = s().pipeline[0].uid;
    const dragStart = s().past.length;
    s().setParams(dragUid, { uBrightness: 0.2, uContrast: 1.3 });
    now += 80;
    s().setParams(dragUid, { uBrightness: 0.3, uContrast: 1.4 });
    expect(s().past.length).toBe(dragStart + 1);
    s().undo();
    expect(s().pipeline[0].params.uBrightness).toBe(brightness.default);
    expect(s().pipeline[0].params.uContrast).toBe(contrast.default);
    s().redo();
    expect(s().pipeline[0].params.uBrightness).toBe(0.3);
    expect(s().pipeline[0].params.uContrast).toBe(1.4);
    now += 80;
    s().setParams(dragUid, { uBrightness: 0.9 });
    expect(s().past.length).toBe(dragStart + 2);
  } finally {
    Object.defineProperty(performance, "now", { value: realNow, configurable: true, writable: true });
  }
});

test("add, remove, move and duplicate put nodes where expected and undo returns the order", () => {
  const s = () => useStore.getState();
  const ids = () => s().pipeline.map((n) => n.effectId);
  s().addEffect("adjust");
  s().addEffect("glow");
  s().addEffect("film");
  expect(ids()).toEqual(["adjust", "glow", "film"]);

  s().addEffect("cmyk", 1);
  expect(ids()).toEqual(["adjust", "cmyk", "glow", "film"]);
  const inserted = s().pipeline[1];
  expect(s().selected).toBe(inserted.uid);
  expect(inserted.enabled).toBe(true);
  expect(inserted.params).toEqual(declaredParams("cmyk"));

  const adjust = s().pipeline[0];
  s().duplicateNode(adjust.uid);
  expect(ids()).toEqual(["adjust", "adjust", "cmyk", "glow", "film"]);
  const copy = s().pipeline[1];
  expect(copy.uid).not.toBe(adjust.uid);
  expect(copy.enabled).toBe(adjust.enabled);
  expect(copy.params).toEqual(adjust.params);
  expect(s().selected).toBe(copy.uid);

  // editing the copy leaves the source alone
  const c = sliderControls("adjust")[0];
  const original = adjust.params[c.uniform];
  const changed = original === c.max ? c.min : c.max;
  s().setParam(copy.uid, c.uniform, changed);
  expect(s().pipeline[0].params[c.uniform]).toBe(original);
  expect(s().pipeline[1].params[c.uniform]).toBe(changed);

  const glow = s().pipeline.find((n) => n.effectId === "glow")!;
  s().moveNode(glow.uid, 0);
  expect(ids()).toEqual(["glow", "adjust", "adjust", "cmyk", "film"]);

  // invalid or unchanged moves are not undo steps
  const beforeNoop = s().past.length;
  s().moveNode(glow.uid, 0);
  s().moveNode(glow.uid, 5);
  s().moveNode(glow.uid, -1);
  expect(ids()).toEqual(["glow", "adjust", "adjust", "cmyk", "film"]);
  expect(s().past.length).toBe(beforeNoop);

  const cmyk = s().pipeline.find((n) => n.effectId === "cmyk")!;
  s().removeNode(cmyk.uid);
  expect(ids()).toEqual(["glow", "adjust", "adjust", "film"]);
  expect(s().past.length).toBe(8);

  s().undo();
  expect(ids()).toEqual(["glow", "adjust", "adjust", "cmyk", "film"]);
  s().undo();
  expect(ids()).toEqual(["adjust", "adjust", "cmyk", "glow", "film"]);
  s().undo();
  expect(s().pipeline[1].params[c.uniform]).toBe(original);
  s().undo();
  expect(ids()).toEqual(["adjust", "cmyk", "glow", "film"]);
  s().undo();
  expect(ids()).toEqual(["adjust", "glow", "film"]);
  s().undo();
  expect(ids()).toEqual(["adjust", "glow"]);
  s().undo();
  expect(ids()).toEqual(["adjust"]);
  s().undo();
  expect(ids()).toEqual([]);
});

test("clear empties the stack once and undo brings the whole stack back", () => {
  const s = () => useStore.getState();
  s().applyLook(PRESETS[0]);
  const saved = clone(s().pipeline);
  const before = s().past.length;

  s().clear();
  expect(s().pipeline).toEqual([]);
  expect(s().selected).toBeNull();
  expect(s().look).toBe("Original");
  expect(s().past.length).toBe(before + 1);

  s().clear();
  expect(s().past.length).toBe(before + 1);

  s().undo();
  expect(clone(s().pipeline)).toEqual(saved);
  s().redo();
  expect(s().pipeline).toEqual([]);
});

test("a look applies its effects with the preset's params and Original is empty", () => {
  const s = () => useStore.getState();
  const [first, second] = PRESETS;
  s().applyLook(first);
  expect(s().look).toBe(first.name);
  expect(s().selected).toBeNull();
  expect(s().pipeline).toHaveLength(first.nodes.length);
  first.nodes.forEach((spec, i) => {
    const node = s().pipeline[i];
    expect(node.effectId).toBe(spec.effectId);
    expect(node.enabled).toBe(true);
    expect(node.params).toEqual({ ...declaredParams(spec.effectId), ...spec.params });
  });
  const fromFirst = clone(s().pipeline);

  s().applyLook(second);
  expect(s().look).toBe(second.name);
  expect(s().pipeline.map((n) => n.effectId)).toEqual(second.nodes.map((n) => n.effectId));
  const fromSecond = clone(s().pipeline);

  s().applyLook(null);
  expect(s().pipeline).toEqual([]);
  expect(s().look).toBe("Original");

  s().undo();
  expect(clone(s().pipeline)).toEqual(fromSecond);
  s().undo();
  expect(clone(s().pipeline)).toEqual(fromFirst);
});

test("remix with the same code rebuilds the same stack and undo/redo keep it", () => {
  const s = () => useStore.getState();
  s().remix("k7");
  expect(s().look).toBe("Remix");
  expect(s().seed).toBe("k7");
  expect(s().selected).toBeNull();
  expect(s().pipeline.length).toBeGreaterThan(0);
  for (const node of s().pipeline) {
    expect(EFFECT_BY_ID[node.effectId]).toBeDefined();
    expect(node.enabled).toBe(true);
    expect(Object.keys(node.params).sort()).toEqual(
      EFFECT_BY_ID[node.effectId].controls.map((c) => c.uniform).sort(),
    );
  }
  const first = shape();
  const saved = clone(s().pipeline);

  s().undo();
  expect(s().pipeline).toEqual([]);
  s().redo();
  expect(clone(s().pipeline)).toEqual(saved);

  s().remix("  k7  ");
  expect(s().seed).toBe("k7");
  expect(shape()).toEqual(first);

  s().endEdit();
  s().remix("other");
  expect(s().seed).toBe("other");
  expect(shape()).not.toEqual(first);
});

test("load replaces the stack, clears the open controls and stays one undo away", () => {
  const s = () => useStore.getState();
  s().applyLook(PRESETS[2]);
  const beforeLoad = clone(s().pipeline);

  const incoming = [makeNode("adjust", { uBrightness: 0.25 }), makeNode("cmyk")];
  s().load(incoming);
  expect(s().pipeline.map((n) => n.uid)).toEqual(incoming.map((n) => n.uid));
  expect(s().pipeline.map((n) => n.effectId)).toEqual(["adjust", "cmyk"]);
  expect(s().pipeline[0].params.uBrightness).toBe(0.25);
  expect(s().selected).toBeNull();
  expect(s().look).toBeNull();
  const loaded = clone(s().pipeline);

  s().undo();
  expect(clone(s().pipeline)).toEqual(beforeLoad);
  s().redo();
  expect(clone(s().pipeline)).toEqual(loaded);
});

test("undo and redo bring back the look the stack came from", () => {
  const s = () => useStore.getState();
  const [first, second] = PRESETS;
  s().applyLook(first);
  s().applyLook(second);
  s().undo();
  expect(s().pipeline.map((n) => n.effectId)).toEqual(first.nodes.map((n) => n.effectId));
  const afterUndo = s().look;
  s().redo();
  expect(s().pipeline.map((n) => n.effectId)).toEqual(second.nodes.map((n) => n.effectId));
  const afterRedo = s().look;
  expect({ undo: afterUndo, redo: afterRedo }).toEqual({ undo: first.name, redo: second.name });
});

test("undo and redo show the code of the remix that is on the picture", () => {
  const s = () => useStore.getState();
  s().remix("first");
  s().remix("second");
  s().undo();
  const afterUndo = { look: s().look, seed: s().seed };
  s().redo();
  const afterRedo = { look: s().look, seed: s().seed };
  expect({ afterUndo, afterRedo }).toEqual({
    afterUndo: { look: "Remix", seed: "first" },
    afterRedo: { look: "Remix", seed: "second" },
  });
});
