# cooltools: agent instructions

In-browser live picture effects. React 19 + TypeScript + Vite + Zustand, raw WebGL2, one small Rust/WASM kernel. Everything is client-side. README.md has the feature list and the architecture; this file has the rules.

## Commands

```bash
npm run build        # tsrs -b && vite build (the type check)
npm run lint         # oxlint
npm test             # bun test
npm run build:wasm   # only after changing wasm/pixels.rs; commit the .wasm
macshot run scripts/make-stills.js   # after changing a look, the eye or an effect a look uses
```

The tests draw nothing. Shader errors only show at run time, so open every effect you touched in a browser. `window.__stage` and `window.__store` expose the loop and the state for measuring: `__stage.frames`, `gpuMs`, `quality`, `renderer.passes`, `renderer.gpu.stats`.

## Adding an effect

Append to `effects/list.ts` (or `effects/showpieces.ts` when it needs a prep):

- `vec3 effect(vec2 uv)` in `glsl`; one `float` uniform per control, `vec3` for colors.
- Read the picture only as `texture(uTexture, uv)` or `lumAt(uv)`. The merger rewrites exactly these.
- Set `taps` to the number of picture reads per pixel. Too low a number merges it where it is expensive; 99 never joins the effect before it.
- `play` names the params a drag on the picture changes, `audio` the slider that follows sound best. In list.ts these and `taps` come from `TRAITS`.
- `animated: true` if it uses `uTime`.
- An effect with several passes lists them in `passes` instead of `glsl`. Work ahead of the shader, such as a simulation, is a class in `gl/preps.ts`: take targets with `gpu.take` and give them back; keep state per node and free it in `dispose`.

## Rules that keep it fast

- One animation loop. `wake()` and `invalidate()` may be called at any time; never call `requestAnimationFrame` for drawing anywhere else. A second loop makes the page unusable on a MacBook Air.
- While the big picture moves, read from the GPU only once a fence says the pixels are ready; only the first read at a new size may block. `gpu.wait` is for exports and for a canvas that a resize has just cleared.
- Previews are still pictures, never refreshed live: ready-made for the looks on the eye, drawn once per source for the rest.
- Nothing may draw when nothing moves or the tab is hidden. A paused picture draws only after a change, or while sound or a recording runs.
- Measured choices (M1 Max, 2026-12-24), so nobody repeats them: WebGPU compute sorts 1600 lines in 1.2 ms but the trip between the two APIs costs 2.1 ms, against 1.75 ms for the WebGL2 passes. A render worker would save the 0.1 ms per frame the main thread spends. WASM error diffusion is 2 to 4 times faster than the same loop in JavaScript.

## Gotchas

- `uResolution` is the reference size (long side at most 1600), not the canvas size. Pixel-sized details must be based on it.
- The canvas keeps no drawing buffer. Pictures and GIFs go through `stage.capture`, which draws into its own target; video records the canvas itself.
- Keep effect ids and control uniforms: links and presets use them. Links hold only params that differ from the default, so a changed default changes links made since v8.
- Custom GLSL is never merged, and its compile errors must never leave the renderer (`getShaderError`).
- Media (camera, object URLs, bitmaps) is released by `releaseMedia()` in store.ts when the source changes.
- Recent Chrome returns a Promise from `scrollTo`. Do not return it from a React effect.
- macOS quits a headless Chrome that was never visible about 30 seconds after launch on some Macs. Keep each test browser shorter than that.

## Conventions

- Commit style: `vN: short feature summary` for releases, plain sentences otherwise.
- Own controls only (`components/parts.tsx`), no native selects or color inputs. Colors come from the variables in `index.css`, with a light and a dark set.
- Interface text is short and plain; no captions that repeat a label.
- The repo uses `package-lock.json`.
