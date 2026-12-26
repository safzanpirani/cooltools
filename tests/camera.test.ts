import { afterAll, expect, mock, test } from "bun:test";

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

const { useStore } = await import("../src/store");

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
const track = { stop() {}, getSettings: () => ({ facingMode: "user" }) };
const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
const real = {
  document: Object.getOwnPropertyDescriptor(globalThis, "document"),
  mediaDevices: Object.getOwnPropertyDescriptor(navigator, "mediaDevices"),
};
Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => video } });
Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => stream } });
afterAll(() => {
  Reflect.deleteProperty(globalThis, "document");
  Reflect.deleteProperty(navigator, "mediaDevices");
  if (real.document) Object.defineProperty(globalThis, "document", real.document);
  if (real.mediaDevices) Object.defineProperty(navigator, "mediaDevices", real.mediaDevices);
});

test("turning the phone gives the camera's picture its new shape", async () => {
  await useStore.getState().startCamera("user");
  expect(useStore.getState().source).toMatchObject({ kind: "camera", w: 720, h: 1280 });

  video.turn(1280, 720);
  const turned = useStore.getState().source;
  expect(turned).toMatchObject({ kind: "camera", w: 1280, h: 720, mirror: true });

  // the same size again does not restart the picture
  video.turn(1280, 720);
  expect(useStore.getState().source).toBe(turned);

  // a camera the visitor has left no longer changes anything
  useStore.getState().setScene("eye");
  const scene = useStore.getState().source;
  video.turn(720, 1280);
  expect(useStore.getState().source).toBe(scene);
});
