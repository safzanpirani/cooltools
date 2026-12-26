// Pictures, GIFs, videos and links out of the stage.
import { soundTrack } from "./audio";
import type { EncodeReply, EncodeRequest } from "./encode.worker";
import Encoder from "./encode.worker.ts?worker&inline";
import { stage } from "./stage";
import { encodeState, useStore, type Source } from "./store";

let worker: Worker | null = null;
let nextId = 1;
const jobs = new Map<number, (r: EncodeReply) => void>();
function send(m: EncodeRequest, transfer: Transferable[] = []) {
  if (!worker) {
    // A first save must work even if the connection drops after the page loads.
    worker = new Encoder();
    worker.onmessage = (e: MessageEvent<EncodeReply>) => jobs.get(e.data.id)?.(e.data);
  }
  worker.postMessage(m, transfer);
}

export async function pictureBlob(type: "image/png" | "image/jpeg"): Promise<Blob> {
  const [w, h] = stage.saveSize();
  const p = await stage.capture(w, h);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    jobs.set(id, (r) => {
      jobs.delete(id);
      if (r.blob) resolve(r.blob);
      else reject(new Error(r.error ?? "encoding failed"));
    });
    send({ kind: "image", id, pixels: p.pixels.buffer, w, h, type }, [p.pixels.buffer]);
  });
}

const GIF = { long: 480, fps: 15, seconds: 3 };
export async function gifBlob(onProgress: (done: number) => void, signal: AbortSignal): Promise<Blob> {
  const [sw, sh] = stage.saveSize();
  const k = GIF.long / Math.max(sw, sh);
  const w = Math.round(sw * k), h = Math.round(sh * k);
  const total = GIF.fps * GIF.seconds;
  const step = Math.round(100 / GIF.fps);
  const id = nextId++;
  send({ kind: "gif-start", id, w, h, delay: step });
  let failed: Error | null = null;
  let wake: (() => void) | null = null;
  let blob: Blob | null = null;
  jobs.set(id, (r) => {
    if (r.error) failed = new Error(r.error);
    if (r.frame) onProgress(r.frame / total);
    if (r.blob) blob = r.blob;
    wake?.();
  });
  try {
    let due = performance.now();
    for (let i = 0; i < total; ) {
      const early = due - performance.now();
      if (early > 0) await new Promise((f) => setTimeout(f, early));
      if (signal.aborted) throw new DOMException("cancelled", "AbortError");
      if (failed) throw failed;
      const p = await stage.capture(w, h);
      // A slow phone needs longer than one step for a frame: show that frame
      // for as long as it took, or the GIF runs too fast. A long gap is a
      // hidden page, where the picture stands still too.
      const now = performance.now();
      const hold = Math.min(total - i, 5, Math.max(1, Math.ceil((now - due) / (step * 10))));
      send({ kind: "gif-frame", id, pixels: p.pixels.buffer, hold }, [p.pixels.buffer]);
      i += hold;
      due = Math.max(now, due + hold * step * 10);
    }
    send({ kind: "gif-end", id });
    while (!blob) {
      await new Promise<void>((f) => (wake = f));
      if (signal.aborted) throw new DOMException("cancelled", "AbortError");
      if (failed) throw failed;
    }
    return blob;
  } catch (e) {
    send({ kind: "gif-drop", id });
    throw e;
  } finally {
    jobs.delete(id);
  }
}

// ---- video ----

const VIDEO_TYPES = ["video/mp4;codecs=avc1.640033,mp4a.40.2", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8", "video/webm"];
export const canRecord = (): boolean =>
  typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function" && VIDEO_TYPES.some((t) => MediaRecorder.isTypeSupported(t));

export interface Recording {
  // resolves with the finished file, or null when dropped
  done: Promise<Blob | null>;
  stop: () => void;
  drop: () => void;
}

export function recordVideo(): Recording {
  const canvas = stage.canvas;
  if (!canvas || !canRecord()) throw new Error("This browser cannot record video. Save a GIF instead.");
  const stream = canvas.captureStream(60);
  const type = VIDEO_TYPES.find((t) => MediaRecorder.isTypeSupported(t))!;
  const chunks: Blob[] = [];
  let dropped = false;
  let rec: MediaRecorder;
  try {
    const track = soundTrack();
    if (track) stream.addTrack(track.clone());
    rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 14_000_000 });
    rec.start(500);
  } catch (error) {
    stream.getTracks().forEach((t) => t.stop());
    throw error;
  }
  stage.lockSize(true);
  // the compare wipe is a live aid, not part of the saved film
  const compare = useStore.getState().compare;
  if (compare !== null) useStore.getState().setCompare(null);
  const end = () => {
    if (rec.state !== "inactive") rec.stop();
  };
  // A video keeps one shape. A picture of another shape would be squeezed into
  // it, so the video ends there and what it has is saved.
  const shape = (s: Source | null) => (s && s.kind !== "scene" ? s.w / s.h : 0);
  const unwatch = useStore.subscribe((s, p) => {
    if (s.compare !== null) s.setCompare(null);
    if (s.source !== p.source && Math.abs(shape(s.source) - shape(p.source)) > 0.01) end();
  });
  const done = new Promise<Blob | null>((resolve, reject) => {
    const clean = () => {
      unwatch();
      stream.getTracks().forEach((t) => t.stop());
      stage.lockSize(false);
      if (compare !== null) useStore.getState().setCompare(compare);
    };
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    rec.onstop = () => {
      clean();
      resolve(dropped || !chunks.length ? null : new Blob(chunks, { type: type.split(";")[0] }));
    };
    rec.onerror = () => {
      rec.onstop = null;
      clean();
      reject(new Error("The recording stopped early. Try a shorter one."));
    };
  });
  return {
    done,
    stop: end,
    drop: () => {
      dropped = true;
      end();
    },
  };
}

// ---- files and links ----

const EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm" };

// Only on an iPhone or iPad does the way to the photo library lead through the
// share sheet; everywhere else a download is what "save" means.
const viaSheet = () => navigator.maxTouchPoints > 1 && navigator.vendor.startsWith("Apple") && navigator.canShare !== undefined;
// "shared" once the share sheet took the file, which may have sent it to
// somebody instead of saving it; false when the sheet was cancelled
export async function deliver(blob: Blob): Promise<"saved" | "shared" | false> {
  const { source, look } = useStore.getState();
  const base = [source?.name.replace(/\.[^.]+$/, ""), look && look !== "Original" ? look : null]
    .filter(Boolean)
    .join("-")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-");
  const name = `${base || "cool"}.${EXTENSION[blob.type] ?? "bin"}`;
  if (viaSheet()) {
    const files = [new File([blob], name, { type: blob.type })];
    if (navigator.canShare({ files })) {
      try {
        await navigator.share({ files });
        return "shared";
      } catch (e) {
        // closing the sheet is a choice; anything else falls back to a file
        if (e instanceof DOMException && e.name === "AbortError") return false;
      }
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 20_000);
  return "saved";
}

export const shareUrl = () => `${location.origin}${location.pathname}#${encodeState(useStore.getState().pipeline)}`;

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // no clipboard on plain http: select a hidden field instead
    const t = document.createElement("textarea");
    t.value = text;
    t.style.cssText = "position:fixed;opacity:0";
    document.body.append(t);
    t.select();
    const ok = document.execCommand("copy");
    t.remove();
    return ok;
  }
}
