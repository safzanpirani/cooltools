import { expect, test } from "bun:test";
import { EFFECT_BY_ID } from "../src/effects/list";
import { customShader } from "../src/gl/glsl";

// the number a compiler reports for a line: #line N names the line after it
function reportedLine(source: string, text: string): number {
  let at = 0;
  for (const line of source.split("\n")) {
    at++;
    if (line.includes(text)) return at;
    const set = /^#line (\d+)$/.exec(line);
    if (set) at = Number(set[1]) - 1;
  }
  return -1;
}

test("a mistake in custom code is reported on the line it has in the editor", () => {
  const body = "vec3 effect(vec2 uv){\n  vec3 c = vec3(uv, 0.0);\n  return c * mistake;\n}";
  for (const masked of [false, true]) {
    expect(reportedLine(customShader({ effect: EFFECT_BY_ID.custom, body, masked }), "mistake")).toBe(3);
  }
});
