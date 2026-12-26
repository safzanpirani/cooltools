import { afterAll, expect, test } from "bun:test";
import { useStore } from "./store";

class FakeVideo extends EventTarget {
  videoWidth = 720;
  videoHeight = 1280;
  srcObject: unknown = null;
  play = async () => {};
  pause() {}
  load() {}
  removeAttribute() {}
  turn(w: number, h: number) {
    this.videoWidth = w;
    this.videoHeight = h;
    this.dispatchEvent(new Event("resize"));
  }
}

const video = new FakeVideo();
let stopped = false;
const track = { stop() { stopped = true; }, getSettings: () => ({ facingMode: "user" }) };
const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => video } });
Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => stream } });
afterAll(() => {
  Reflect.deleteProperty(globalThis, "document");
  Reflect.deleteProperty(navigator, "mediaDevices");
});

test("turning the phone gives the camera's picture its new shape", async () => {
  await useStore.getState().startCamera("user");
  video.turn(1280, 720);
  expect(useStore.getState().source).toMatchObject({ kind: "camera", w: 1280, h: 720, mirror: true });

  // a camera the visitor has left no longer changes anything
  useStore.getState().setScene("eye");
  const scene = useStore.getState().source;
  video.turn(720, 1280);
  expect(useStore.getState().source).toBe(scene);
});

test("a failed switch releases the first camera and leaves a usable picture", async () => {
  await useStore.getState().startCamera();
  stopped = false;
  const open = navigator.mediaDevices.getUserMedia;
  navigator.mediaDevices.getUserMedia = async () => {
    expect(stopped).toBe(true);
    throw new Error("camera unavailable");
  };
  try {
    await expect(useStore.getState().startCamera("environment")).rejects.toThrow("camera unavailable");
    expect(useStore.getState().source?.kind).toBe("scene");
    expect(video.srcObject).toBeNull();
  } finally {
    navigator.mediaDevices.getUserMedia = open;
  }
});
