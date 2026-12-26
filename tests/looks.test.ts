import { expect, test } from "bun:test";
import { EFFECTS } from "../src/effects/list";
import { mergedShader } from "../src/gl/glsl";
import { PRESETS } from "../src/presets";
import { remixNodes } from "../src/remix";
import { decodeState, encodeState, makeNode } from "./store";

// Opening a link drops unknown controls and pulls values into their range, so
// a look or remix that comes back unchanged only uses what the effects have.
test("every look and 500 remixes use existing effects and controls with values in range", () => {
  const remixes = Array.from({ length: 500 }, (_, i) => ({ name: `remix ${i}`, nodes: remixNodes(`${i}`) }));
  for (const { name, nodes } of [...PRESETS, ...remixes]) {
    const stack = nodes.map((n) => makeNode(n.effectId, n.params));
    const opened = decodeState(encodeState(stack))!;
    expect({ name, params: opened.map((n) => n.params) }).toEqual({ name, params: stack.map((n) => n.params) });
  }
});

test("effects only name uniforms and sliders that exist", () => {
  const problems = new Set<string>();
  for (const effect of EFFECTS) {
    const controls = effect.controls.map((c) => c.uniform);
    for (const body of effect.passes ?? [effect.glsl ?? ""]) {
      const shader = mergedShader([{ effect, body, masked: false }]);
      for (const c of effect.controls) {
        const type = c.type === "color" ? "vec3" : "float";
        if (!shader.includes(`uniform ${type} ${c.uniform}_0;`)) problems.add(`${effect.id}: missing ${type} ${c.uniform}`);
      }
      const declared = Array.from(body.matchAll(/\buniform\s+\w+\s+(\w+)\s*;/g), (match) => match[1]);
      const known = new Set(["uTexture", "uResolution", "uTime", ...controls, ...declared]);
      for (const [name] of body.matchAll(/\bu[A-Z]\w*\b/g)) {
        if (!known.has(name)) problems.add(`${effect.id}: undeclared uniform ${name}`);
      }
    }
    // what a drag on the picture and sound move
    const sliders = effect.controls.filter((c) => c.type === "slider").map((c) => c.uniform);
    for (const name of [effect.play?.x, effect.play?.y, effect.audio?.uniform]) {
      if (name && !sliders.includes(name)) problems.add(`${effect.id}: ${name} is not a slider`);
    }
  }
  expect([...problems]).toEqual([]);
});
