// Interface state that is not part of the picture.
import { create } from "zustand";

export type Tab = "looks" | "effects" | "stack" | "sound";
interface UiState {
  tab: Tab;
  category: string;
  bare: boolean;
  toast: { id: number; text: string; bad: boolean } | null;
  // where a dragged effect would land in the stack
  drop: number | null;
  setTab: (t: Tab) => void;
  setCategory: (c: string) => void;
  setBare: (v: boolean) => void;
  say: (text: string, bad?: boolean) => void;
  hush: () => void;
  setDrop: (i: number | null) => void;
}

let timer = 0;
let n = 0;
export const useUi = create<UiState>((set) => ({
  tab: "looks",
  category: "Alive",
  bare: false,
  toast: null,
  drop: null,
  setTab: (tab) => set({ tab }),
  setCategory: (category) => set({ category }),
  setBare: (bare) => set({ bare }),
  say: (text, bad = false) => {
    clearTimeout(timer);
    set({ toast: { id: ++n, text, bad } });
    timer = window.setTimeout(() => set({ toast: null }), bad ? 7000 : 3200);
  },
  hush: () => set({ toast: null }),
  setDrop: (drop) => set({ drop }),
}));
