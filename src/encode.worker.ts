// Turns raw pixels into files off the main thread.
import { gifFrame, loadPixels } from "./wasm/pixels";

export type EncodeRequest =
  | { kind: "image"; id: number; pixels: ArrayBuffer; w: number; h: number; type: string }
  | { kind: "gif-start"; id: number; w: number; h: number; delay: number }
  // `hold`: for how many steps of `delay` the frame stays up
  | { kind: "gif-frame"; id: number; pixels: ArrayBuffer; hold: number }
  | { kind: "gif-end"; id: number }
  | { kind: "gif-drop"; id: number };
export type EncodeReply = { id: number; frame?: number; blob?: Blob; error?: string };

const gifs = new Map<number, { w: number; h: number; delay: number; parts: Uint8Array<ArrayBuffer>[]; palette: Float32Array | null; frames: number }>();
const reply = (r: EncodeReply) => postMessage(r);
const word = (n: number) => [n & 255, (n >> 8) & 255];

async function handle(m: EncodeRequest) {
  if (m.kind === "image") {
    const canvas = new OffscreenCanvas(m.w, m.h);
    canvas.getContext("2d", { alpha: false })!.putImageData(new ImageData(new Uint8ClampedArray(m.pixels), m.w, m.h), 0, 0);
    const blob = await canvas.convertToBlob({ type: m.type, quality: 0.93 });
    return reply({ id: m.id, blob });
  }
  if (m.kind === "gif-start") {
    const head = new Uint8Array([71, 73, 70, 56, 57, 97, ...word(m.w), ...word(m.h), 0x70, 0, 0]);
    const loop = new Uint8Array([0x21, 0xff, 11, ...[..."NETSCAPE2.0"].map((c) => c.charCodeAt(0)), 3, 1, 0, 0, 0]);
    gifs.set(m.id, { w: m.w, h: m.h, delay: m.delay, parts: [head, loop], palette: null, frames: 0 });
    return;
  }
  const g = gifs.get(m.id);
  if (!g) return;
  if (m.kind === "gif-drop") return void gifs.delete(m.id);
  if (m.kind === "gif-end") {
    gifs.delete(m.id);
    return reply({ id: m.id, blob: new Blob([...g.parts, new Uint8Array([0x3b])], { type: "image/gif" }) });
  }
  await loadPixels();
  const { data, palette } = gifFrame(new Uint8Array(m.pixels), g.w, g.h, g.palette);
  g.palette = palette;
  const table = new Uint8Array(768);
  for (let i = 0; i < 256; i++) for (let k = 0; k < 3; k++) table[i * 3 + k] = Math.min(255, Math.max(0, palette[k * 256 + i]));
  g.parts.push(
    new Uint8Array([0x21, 0xf9, 4, 4, ...word(g.delay * m.hold), 0, 0, 0x2c, 0, 0, 0, 0, ...word(g.w), ...word(g.h), 0x87]),
    table,
    data as Uint8Array<ArrayBuffer>,
  );
  g.frames += m.hold;
  reply({ id: m.id, frame: g.frames });
}

let queue = Promise.resolve();
onmessage = (e: MessageEvent<EncodeRequest>) => {
  queue = queue.then(() => handle(e.data)).catch((error) => reply({ id: e.data.id, error: String(error) }));
};
