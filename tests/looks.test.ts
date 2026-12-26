import { expect, test } from "bun:test";
import { EFFECTS } from "../src/effects/list";
import type { Effect, ParamValue } from "../src/effects/types";
import { PRESETS } from "../src/presets";
import { remixNodes } from "../src/remix";
import { mergedShader } from "../src/gl/glsl";

const byId = new Map(EFFECTS.map((effect) => [effect.id, effect]));
const HEX = /^#[0-9a-f]{6}$/i;
const SEEDS = Array.from({ length: 500 }, (_, i) => `remix-seed-${i}`);

function valueProblem(effect: Effect, uniform: string, value: ParamValue): string | null {
  const control = effect.controls.find((c) => c.uniform === uniform);
  if (!control) return `${effect.id}: unknown control ${uniform}`;
  switch (control.type) {
    case "slider":
      if (typeof value !== "number" || !Number.isFinite(value) || value < control.min || value > control.max) {
        return `${effect.id}.${uniform}: ${String(value)} is outside ${control.min}..${control.max}`;
      }
      break;
    case "toggle":
      if (value !== 0 && value !== 1) {
        return `${effect.id}.${uniform}: toggle is ${String(value)}, not 0 or 1`;
      }
      break;
    case "select":
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= control.options.length) {
        return `${effect.id}.${uniform}: ${String(value)} is not one of ${control.options.length} options`;
      }
      break;
    case "color":
      if (typeof value !== "string" || !HEX.test(value)) {
        return `${effect.id}.${uniform}: ${String(value)} is not a hex color`;
      }
      break;
  }
  return null;
}

function nodeProblems(
  nodes: { effectId: string; params?: Record<string, ParamValue> }[],
  label: string,
): string[] {
  const problems: string[] = [];
  for (const node of nodes) {
    const effect = byId.get(node.effectId);
    if (!effect) {
      problems.push(`${label}: unknown effect ${node.effectId}`);
      continue;
    }
    for (const [uniform, value] of Object.entries(node.params ?? {})) {
      const problem = valueProblem(effect, uniform, value);
      if (problem) problems.push(`${label}: ${problem}`);
    }
  }
  return problems;
}

test("every look uses existing effects and controls with values in range", () => {
  expect(PRESETS.length).toBeGreaterThan(0);
  const problems = PRESETS.flatMap((preset) => nodeProblems(preset.nodes, `look ${preset.name}`));
  expect(problems).toEqual([]);
});

test("500 seeded remixes use existing effects and controls with values in range", () => {
  const problems = SEEDS.flatMap((seed) => nodeProblems(remixNodes(seed), `remix ${seed}`));
  expect(problems).toEqual([]);
});

test("a seed reproduces its remix and different seeds give different stacks", () => {
  for (const seed of SEEDS) {
    expect(remixNodes(seed)).toEqual(remixNodes(seed));
  }
  const distinct = new Set(SEEDS.map((seed) => JSON.stringify(remixNodes(seed))));
  expect(distinct.size).toBeGreaterThan(1);
});

test("every control uniform is declared with its type in the effect's shader", () => {
  const problems: string[] = [];
  for (const effect of EFFECTS) {
    for (const body of effect.passes ?? [effect.glsl ?? ""]) {
      const shader = mergedShader([{ effect, body, masked: false }]);
      for (const control of effect.controls) {
        const type = control.type === "color" ? "vec3" : "float";
        const declared = shader.match(
          new RegExp(`\\buniform\\s+(float|vec3)\\s+${control.uniform}(?:_\\d+)?\\s*;`),
        );
        if (!declared || declared[1] !== type) {
          problems.push(`${effect.id}: ${control.uniform} is not declared as ${type}`);
        }
      }
    }
  }
  expect(problems).toEqual([]);
});

test("every uniform referenced in effect GLSL is declared or a control", () => {
  const standard = new Set(["uTexture", "uResolution", "uTime"]);
  const problems = new Set<string>();
  for (const effect of EFFECTS) {
    const controls = new Set(effect.controls.map((c) => c.uniform));
    for (const body of effect.passes ?? [effect.glsl ?? ""]) {
      const declared = new Set(
        Array.from(body.matchAll(/\buniform\s+\w+\s+(\w+)\s*;/g), (match) => match[1]),
      );
      for (const match of body.matchAll(/\b(u[A-Z]\w*)\b/g)) {
        const name = match[1];
        if (!standard.has(name) && !controls.has(name) && !declared.has(name)) {
          problems.add(`${effect.id}: undeclared uniform ${name}`);
        }
      }
    }
  }
  expect([...problems]).toEqual([]);
});

test("play and audio name real sliders", () => {
  const problems: string[] = [];
  for (const effect of EFFECTS) {
    const sliders = new Set(
      effect.controls.filter((c) => c.type === "slider").map((c) => c.uniform),
    );
    for (const [axis, name] of Object.entries(effect.play ?? {})) {
      if (typeof name === "string" && !sliders.has(name)) {
        problems.push(`${effect.id}: play.${axis} names ${name}, not a slider`);
      }
    }
    if (effect.audio && !sliders.has(effect.audio.uniform)) {
      problems.push(`${effect.id}: audio names ${effect.audio.uniform}, not a slider`);
    }
  }
  expect(problems).toEqual([]);
});
