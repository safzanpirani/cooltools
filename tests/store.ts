import { mock } from "bun:test";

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

export const { decodeState, encodeState, makeNode, useStore } = await import("../src/store");
