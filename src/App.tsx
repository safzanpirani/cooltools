import { useEffect, useState } from "react";
import { NAMES } from "./components/Controls";
import { Dock, setBare } from "./components/Dock";
import { Picture, stepLook } from "./components/Picture";
import { Button, keepFocus, PHONE, useMedia } from "./components/parts";
import { RecordingBar } from "./components/recorder";
import { Stack } from "./components/Stack";
import { open, savePicture, share, TopBar } from "./components/TopBar";
import { nodesFromPreset, decodeState, useStore } from "./store";
import { PRESETS } from "./presets";
import { stage } from "./stage";
import { useUi } from "./ui";

// a link brings its own stack; everybody else starts with the first look
function begin() {
  const hash = location.hash.slice(1);
  const shared = hash ? decodeState(hash) : null;
  useStore.setState(shared ? { pipeline: shared, look: null, selected: null } : { pipeline: nodesFromPreset(PRESETS[0]), look: PRESETS[0].name });
  if (!useStore.getState().source) useStore.getState().setScene("eye");
}
begin();

// one stroke through the picture right after it appears
function opening() {
  if (location.hash || matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  const t0 = performance.now() + 500;
  let raf = 0, last: [number, number] | null = null, over = false;
  const stop = () => {
    over = true;
  };
  window.addEventListener("pointerdown", stop, { once: true });
  const at = (k: number): [number, number] => [0.16 + 0.70 * k, 0.40 + 0.26 * Math.sin(k * 6.6) * (1 - k * 0.35)];
  const f = (now: number) => {
    const k = (now - t0) / 1500;
    if (over || k > 1) return;
    if (k > 0) {
      const p = at(k * k * (3 - 2 * k));
      if (last) stage.stir(p[0], p[1], p[0] - last[0], p[1] - last[1]);
      last = p;
    }
    raf = requestAnimationFrame(f);
  };
  raf = requestAnimationFrame(f);
  return () => {
    cancelAnimationFrame(raf);
    window.removeEventListener("pointerdown", stop);
  };
}

export default function App() {
  const phone = useMedia(PHONE);
  const bare = useUi((s) => s.bare);
  const toast = useUi((s) => s.toast);
  const [over, setOver] = useState(false);

  useEffect(opening, []);
  useEffect(() => {
    // a link opened over their own stack leaves it one undo away
    const hash = () => {
      const shared = decodeState(location.hash.slice(1));
      if (shared) useStore.getState().load(shared);
    };
    window.addEventListener("hashchange", hash);
    return () => window.removeEventListener("hashchange", hash);
  }, []);

  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files ?? [])][0];
      if (f) void open(f);
    };
    let depth = 0;
    const files = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => {
      if (files(e) && ++depth === 1) setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (files(e) && --depth <= 0) {
        depth = 0;
        setOver(false);
      }
    };
    const hover = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setOver(false);
      void open(e.dataTransfer?.files[0]);
    };
    const key = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea");
      const s = useStore.getState();
      const ui = useUi.getState();
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (typing && !(mod && k === "s")) return;
      if (mod && k === "z") {
        e.preventDefault();
        return e.shiftKey ? s.redo() : s.undo();
      }
      if (mod && k === "s") {
        e.preventDefault();
        return void savePicture("image/png");
      }
      if (mod || e.altKey) return;
      const at = s.pipeline.findIndex((n) => n.uid === s.selected);
      const onButton = e.target instanceof HTMLElement && e.target.closest("button, [role=slider], [role=dialog]");
      if (k === " " && !onButton) {
        e.preventDefault();
        s.setPlaying(!s.playing);
      } else if (k === "r") s.remix();
      else if (k === "c") s.setCompare(s.compare === null ? 0.5 : null);
      else if (k === "h") setBare(!ui.bare);
      else if (k === "l") void share();
      else if (k === "arrowright" && !onButton) stepLook(1);
      else if (k === "arrowleft" && !onButton) stepLook(-1);
      else if ((k === "delete" || k === "backspace") && s.selected) keepFocus(() => s.removeNode(s.selected!), NAMES, at);
      else if (k === "escape") {
        if (ui.bare) setBare(false);
        else if (s.compare !== null) s.setCompare(null);
        else keepFocus(() => s.select(null), NAMES, at);
      }
    };
    window.addEventListener("paste", paste);
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", hover);
    window.addEventListener("drop", drop);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("paste", paste);
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", hover);
      window.removeEventListener("drop", drop);
      window.removeEventListener("keydown", key);
    };
  }, []);

  return (
    <div className={`app ${bare ? "bare" : ""}`}>
      <Picture />
      {!bare && (
        <>
          <TopBar />
          {!phone && (
            <aside className="side panel">
              <Stack />
            </aside>
          )}
          <Dock />
        </>
      )}
      {bare && (
        <div className="unbare">
          <Button icon="hide" label="Show controls" hint="H" onClick={() => setBare(false)} />
        </div>
      )}
      <RecordingBar />
      {toast && (
        <div key={toast.id} className={`toast panel ${toast.bad ? "bad" : ""}`} role={toast.bad ? "alert" : "status"}>
          <span>{toast.text}</span>
          <Button icon="close" label="Close" bare onClick={() => useUi.getState().hush()} />
        </div>
      )}
      {over && <div className="drop-note">Drop it here</div>}
    </div>
  );
}
