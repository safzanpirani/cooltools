// Files, pasted pictures and drops into the stage.
import { beginPhotoRequest, useStore } from "./store";

export class MediaError extends Error {}

const isHeic = (f: File) => /\.hei[cf]$/i.test(f.name) || /hei[cf]/.test(f.type);

async function decode(file: Blob): Promise<ImageBitmap> {
  const max = 8192;
  // older Safari rejects the option but turns phone photos upright by itself
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => createImageBitmap(file));
  if (Math.max(bitmap.width, bitmap.height) <= max && bitmap.width * bitmap.height <= 40e6) return bitmap;
  const k = Math.min(max / Math.max(bitmap.width, bitmap.height), Math.sqrt(40e6 / (bitmap.width * bitmap.height)));
  const small = await createImageBitmap(bitmap, { resizeWidth: Math.round(bitmap.width * k), resizeHeight: Math.round(bitmap.height * k), resizeQuality: "high" });
  bitmap.close();
  return small;
}

export async function openFile(file: File): Promise<void> {
  const store = useStore.getState();
  if (file.type.startsWith("audio/")) return store.startSound("song", file);
  if (file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(file.name)) {
    try {
      return await store.loadVideo(file);
    } catch {
      throw new MediaError("This browser can’t play that video. Export it as MP4 (H.264) and try again.");
    }
  }
  if (!file.type.startsWith("image/") && !isHeic(file)) throw new MediaError(`${file.name} isn’t a photo, a video or a song.`);
  const current = beginPhotoRequest();
  let bitmap: ImageBitmap;
  try {
    bitmap = await decode(file);
  } catch {
    if (!current()) return;
    if (isHeic(file)) throw new MediaError("This browser can’t open iPhone HEIC photos. In Preview, choose File, Export and save it as JPEG.");
    // SVG has no size of its own to decode; draw it through an image element
    const svg = file.type === "image/svg+xml" ? await drawSvg(file).catch(() => null) : null;
    if (!current()) return;
    if (!svg) throw new MediaError("That picture couldn’t be opened. It may be damaged; try saving it again as JPEG or PNG.");
    return store.setPhoto(svg, svg.width, svg.height, file.name);
  }
  if (!current()) {
    bitmap.close();
    return;
  }
  store.setPhoto(bitmap, bitmap.width, bitmap.height, file.name);
}

async function drawSvg(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) {
      // Firefox reports no size for an SVG with only a viewBox, so write the viewBox's size into the file
      const doc = new DOMParser().parseFromString(await file.text(), "image/svg+xml");
      const box = doc.documentElement.getAttribute("viewBox")?.trim().split(/[\s,]+/);
      if (box) {
        doc.documentElement.setAttribute("width", box[2]);
        doc.documentElement.setAttribute("height", box[3]);
        img.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(doc))}`;
        await img.decode();
      }
    }
    const k = 1600 / Math.max(img.naturalWidth || 1600, img.naturalHeight || 1600);
    const c = document.createElement("canvas");
    c.width = Math.round((img.naturalWidth || 1600) * k);
    c.height = Math.round((img.naturalHeight || 1600) * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function cameraMessage(error: unknown): string {
  if (!window.isSecureContext) return "The camera only works over https. Open the https address of this page.";
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") return "Camera access is blocked. Allow it in the address bar, then try again.";
  if (name === "NotFoundError") return "No camera found.";
  if (name === "NotReadableError") return "Another app is using the camera. Close it and try again.";
  return "The camera didn’t start. Try again.";
}

export function micMessage(error: unknown): string {
  if (!window.isSecureContext) return "The microphone only works over https. Open the https address of this page.";
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") return "Microphone access is blocked. Allow it in the address bar, then try again.";
  if (name === "NotFoundError") return "No microphone found.";
  return "The microphone didn’t start. Try again.";
}
