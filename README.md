# cooltools

Stir, melt, print and light a photo, a video or your camera, live in the browser. Files never leave the device.

Effects stack: each one works on the result of the one above it. Drag them into order, switch them off and on, or drag on the picture itself to play the open effect.

## Using it

- **Open** a photo or a video with the button, drop a photo, a video or a song anywhere, or paste a picture. **Camera** and three moving sample pictures are in the menu next to it.
- **Looks** are ready stacks. On a phone, swipe the row like camera filters.
- **Effects** has every single effect as a preview of the current picture. Click one to add it, or drag it to its place in the stack.
- **Remix** (R) builds a new stack that fits together. Its code sits next to the word Stack; type one to get that remix again.
- **Sound** makes sliders move with a built-in beat, a song or the microphone. The wave button beside each slider picks what it follows; the slider that then appears sets how far it goes.
- **Save** exports the full-size picture (PNG or JPEG), a video, or a three-second GIF. **Copy link** puts the stack into a link; the picture is not part of it.

Keys: Space play or pause, R remix, C compare, H only the picture, L copy link, ← → other look, ⌘Z and ⇧⌘Z undo and redo, ⌘S save, Delete remove the open effect.

### Your own shader

Basics → Custom GLSL. Define `vec3 effect(vec2 uv)`; it compiles while you type, and an error leaves the picture as it was. Available: `uTexture` (the picture so far), `uResolution`, `uTime`, the sliders `uA`, `uB`, `uC` (0 to 1), and `luma(c)`, `lumAt(uv)`, `hash11(f)`, `hash21(v2)`, `rot(a)`.

## Development

```bash
npm install
npm run dev          # vite dev server
npm run build        # type check (tsrs) and production build
npm run lint         # oxlint
npm run preview      # serve the production build
npm run build:wasm   # wasm/pixels.rs -> src/wasm/pixels.wasm; needs rustc with wasm32-unknown-unknown
```

React 19, TypeScript, Vite, Zustand, raw WebGL2 and a small Rust/WASM kernel. No GL or UI libraries.

## How it works

```
src/
  stage.ts            the frame loop: when to draw, at which size, previews, export
  store.ts            stack, undo history, sources, share links
  gl/renderer.ts      plans a stack into GPU passes and runs them
  gl/glsl.ts          shader sources and the code generator that merges effects
  gl/preps.ts         work ahead of a shader: fluid, echoes, glow, relief, sorting, dithering
  gl/gpu.ts           non-blocking shader compiles, pool of render targets
  gl/scenes.ts        the sample pictures (eye, sea, chrome)
  effects/            effect definitions: list.ts (GLSL + controls), showpieces.ts (the Best group)
  wasm/               loader for the pixel kernel (source: /wasm/pixels.rs)
  audio.ts            sound sources, bands, beat, slider modulation
  remix.ts            the recipes behind Remix
  save.ts             pictures, GIF, video, links; encode.worker.ts encodes pictures and GIFs
  components/         interface
```

**Merging.** Neighbouring effects become one shader while that takes few reads of the picture: the generator renames each effect's functions and uniforms and lets it read the previous effect directly instead of a texture. Halftone on top of a swirl on top of a color change is one pass, and the swirl never blurs the picture. While a merged shader compiles, the effects run one by one.

**Same look at every size.** Effects think in pixels of a picture at most 1600 long (`uResolution`), whatever is really drawn. A phone, a large screen and a 12-megapixel export show the same dots.

**One frame budget.** The loop starts at half resolution and steps up while frames arrive on time; it steps down within a quarter of a second when they do not. Simulations shrink with it. At rest the picture is drawn once at full size, and then nothing runs.

**WASM** does palette search, and error diffusion and GIF compression, where each pixel depends on the one before.

### Share links

`location.hash` holds `[{e, on, p, m?, r?, c?, k?}]` (effect, enabled, changed params, what each slider follows, how far, custom code, mask) as base64. Unknown effects are dropped and missing params take their defaults, so old links keep working.
