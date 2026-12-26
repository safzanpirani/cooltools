import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { EFFECT_BY_ID } from "../effects/list";
import type { PipelineNode } from "../effects/types";
import { PRESETS } from "../presets";
import { stage } from "../stage";
import { useStore } from "../store";
import { useUi } from "../ui";
import { show } from "./parts";

// Which node a drag on the picture plays: the selected one, else the fluid,
// else a light, else the first with something to play.
function playedNode(pipeline: PipelineNode[], selected: string | null): PipelineNode | null {
  const on = pipeline.filter((n) => n.enabled);
  const playable = (n: PipelineNode) => n.effectId === "liquid" || EFFECT_BY_ID[n.effectId].play !== undefined;
  return (
    on.find((n) => n.uid === selected && playable(n)) ??
    on.find((n) => n.effectId === "liquid") ??
    on.find((n) => EFFECT_BY_ID[n.effectId].play?.absolute) ??
    on.find(playable) ??
    null
  );
}

export function stepLook(d: 1 | -1) {
  const { look, applyLook } = useStore.getState();
  const names = ["Original", ...PRESETS.map((p) => p.name)];
  const i = Math.max(0, names.indexOf(look ?? ""));
  const next = (i + d + names.length) % names.length;
  applyLook(next === 0 ? null : PRESETS[next - 1]);
}

const FLICK_MS = 450;

export function Picture() {
  const area = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const source = useStore((s) => s.source);
  const compare = useStore((s) => s.compare);
  const selected = useStore((s) => s.selected);
  const maskNode = useStore((s) => s.pipeline.find((n) => n.uid === s.selected && n.mask && n.mask.type > 0));
  const bare = useUi((s) => s.bare);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [hud, setHud] = useState<{ x: number; y: number; rows: { label: string; value: string }[] } | null>(null);
  useSyncExternalStore(stage.subscribe, stage.getVersion);
  const full = source?.kind === "scene";

  useEffect(() => stage.attach(canvas.current!), []);

  useLayoutEffect(() => {
    const el = area.current!;
    const fit = () => {
      const w = el.clientWidth, h = el.clientHeight;
      const s = useStore.getState().source;
      const a = !s || s.kind === "scene" ? w / h : s.w / s.h;
      const next = w / h > a ? { w: Math.round(h * a), h } : { w, h: Math.round(w / a) };
      setBox((b) => (b.w === next.w && b.h === next.h ? b : next));
      stage.setBox(next.w, next.h, devicePixelRatio);
    };
    fit();
    const o = new ResizeObserver(fit);
    o.observe(el);
    // a window moved to a sharper screen keeps its size but needs more pixels
    let density: MediaQueryList;
    const denser = () => {
      fit();
      watch();
    };
    const watch = () => {
      density = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      density.addEventListener("change", denser, { once: true });
    };
    watch();
    return () => {
      o.disconnect();
      density.removeEventListener("change", denser);
    };
  }, [source, full]);

  // the eye follows the pointer everywhere, and a mouse stirs without a click
  useEffect(() => {
    const last = { x: -1, y: -1, t: 0 };
    const move = (e: PointerEvent) => {
      stage.lookAt((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2);
      const c = canvas.current;
      if (!c || (e.pointerType !== "mouse" && e.buttons === 0)) return;
      const r = c.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = 1 - (e.clientY - r.top) / r.height;
      const over = e.target === c || c.parentElement?.hasPointerCapture(e.pointerId);
      const fresh = last.x < 0 || e.timeStamp - last.t > 120;
      const s = useStore.getState();
      // with reduced motion a paused picture moves only for a drag
      const calm = !s.playing && e.buttons === 0 && matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (over && !fresh && !calm && s.compare === null && playedNode(s.pipeline, s.selected)?.effectId === "liquid") {
        stage.stir(x, y, x - last.x, y - last.y);
      }
      last.x = over ? x : -1;
      last.y = y;
      last.t = e.timeStamp;
    };
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, []);

  function down(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    const el = e.currentTarget;
    const r = canvas.current!.getBoundingClientRect();
    el.setPointerCapture(e.pointerId);
    const s = useStore.getState();
    if (s.compare !== null) {
      const wipe = (ev: { clientX: number }) => s.setCompare(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)));
      wipe(e);
      return follow(el, wipe, () => {});
    }
    const node = playedNode(s.pipeline, s.selected);
    const effect = node ? EFFECT_BY_ID[node.effectId] : null;
    const x0 = e.clientX, y0 = e.clientY, t0 = e.timeStamp;
    let moved = false;
    // a quick sideways flick goes to the next look; anything slower plays
    const flick = e.pointerType === "touch" && s.selected === null && !effect?.play?.absolute && node?.effectId !== "liquid";
    const play = effect?.play;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / r.width, dy = (y0 - ev.clientY) / r.height;
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      moved = true;
      if (!node || !play) return;
      if (flick && ev.timeStamp - t0 < FLICK_MS && Math.abs(ev.clientX - x0) > Math.abs(ev.clientY - y0)) return;
      const values: Record<string, number> = {};
      const rows: { label: string; value: string }[] = [];
      for (const [axis, d, at] of [["x", dx, (ev.clientX - r.left) / r.width], ["y", dy, 1 - (ev.clientY - r.top) / r.height]] as const) {
        const uniform = play[axis];
        const c = uniform ? effect!.controls.find((k) => k.uniform === uniform) : undefined;
        if (c?.type !== "slider" || values[c.uniform] !== undefined) continue;
        // one param on both axes answers to the longer direction
        if (play.x === play.y && (Math.abs(dx) > Math.abs(dy)) !== (axis === "x")) continue;
        const raw = play.absolute ? c.min + at * (c.max - c.min) : Number(node.params[c.uniform]) + d * (c.max - c.min) * 1.2;
        const v = +Math.min(c.max, Math.max(c.min, c.min + Math.round((raw - c.min) / c.step) * c.step)).toFixed(4);
        values[c.uniform] = v;
        rows.push({ label: c.label, value: show(v, c.step) });
      }
      if (rows.length) {
        useStore.getState().setParams(node.uid, values);
        setHud({ x: ev.clientX, y: ev.clientY, rows });
      }
    };
    follow(el, move, (ev) => {
      setHud(null);
      useStore.getState().endEdit();
      const dx = ev.clientX - x0;
      if (!moved) stage.blink();
      else if (flick && ev.timeStamp - t0 < FLICK_MS && Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(ev.clientY - y0) * 1.4) stepLook(dx < 0 ? 1 : -1);
    });
  }

  const message = stage.lost ? "The graphics card dropped the picture. Bringing it back…" : stage.error?.includes("WebGL2") ? "This browser has no WebGL2, which every effect needs. Update it or turn on hardware acceleration." : null;

  return (
    <div ref={area} className={`stage ${full ? "stage-full" : ""} ${bare ? "stage-bare" : ""}`}>
      <div className={`frame ${compare !== null ? "wiping" : ""}`} style={{ width: box.w, height: box.h }} onPointerDown={down}>
        <canvas id="glcanvas" ref={canvas} role="img" aria-label={source ? `${source.name} with effects` : "Picture"} />
        {compare !== null && (
          <div className="wipe" style={{ left: `${compare * 100}%` }}>
            <span>Before</span>
            <i />
            <span>After</span>
          </div>
        )}
        {maskNode && selected === maskNode.uid && <MaskHandles node={maskNode} box={box} />}
      </div>
      {hud && (
        <div className="hud" style={{ left: Math.min(hud.x + 18, innerWidth - 190), top: Math.max(12, hud.y - 64) }}>
          {hud.rows.map((row) => (
            <div key={row.label}>
              <span>{row.label}</span>
              <b>{row.value}</b>
            </div>
          ))}
        </div>
      )}
      {message && <div className="stage-note panel" role="alert">{message}</div>}
    </div>
  );
}

function follow(el: HTMLElement, move: (e: PointerEvent) => void, end: (e: PointerEvent) => void) {
  const up = (e: PointerEvent) => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
    end(e);
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}

function MaskHandles({ node, box }: { node: PipelineNode; box: { w: number; h: number } }) {
  const setMask = useStore((s) => s.setMask);
  const m = node.mask!;
  const drag = (apply: (x: number, y: number, dy: number) => void) => (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const el = e.currentTarget;
    const r = el.closest(".frame")!.getBoundingClientRect();
    el.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    follow(el, (ev) => apply((ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height, (ev.clientY - startY) / r.height), () => useStore.getState().endEdit());
  };
  const clamp = (v: number) => +Math.min(1, Math.max(0, v)).toFixed(3);
  // On top of the ring, or below it for a high circle: beside it the handle was
  // off a tall screen or under the stack. It stays where a hand can reach it.
  const sizeAt = m.cy < 0.35 ? Math.min(0.88, m.cy + m.size) : Math.max(0.12, m.cy - m.size);
  const resize = (size: number) => setMask(node.uid, { size: +Math.min(1, Math.max(0.02, size)).toFixed(3) });
  const nudge = (e: React.KeyboardEvent) => {
    const d = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.01], ArrowDown: [0, 0.01] }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    setMask(node.uid, { cx: clamp(m.cx + d[0]), cy: clamp(m.cy + d[1]) });
  };
  const grow = (e: React.KeyboardEvent) => {
    const d = { ArrowLeft: -0.01, ArrowRight: 0.01, ArrowUp: 0.01, ArrowDown: -0.01 }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    resize(m.size + d);
  };
  return (
    <>
      {m.type === 1 && (
        <>
          <div className="mask-ring" style={{ left: m.cx * box.w, top: m.cy * box.h, width: m.size * box.h * 2, height: m.size * box.h * 2 }} />
          <button type="button" className="mask-dot mask-size" role="slider" aria-label="Mask size" aria-valuemin={2} aria-valuemax={100} aria-valuenow={Math.round(m.size * 100)}
            style={{ left: m.cx * box.w, top: sizeAt * box.h }} onKeyDown={grow}
            onPointerDown={drag((x, y, dy) => resize(Math.abs(sizeAt - m.cy) + 1e-6 < m.size
              ? m.size + (sizeAt < m.cy ? -dy : dy)
              : Math.hypot((x - m.cx) * box.w, (y - m.cy) * box.h) / box.h))} />
        </>
      )}
      <button type="button" className="mask-dot" aria-label="Mask center" style={{ left: m.cx * box.w, top: m.cy * box.h }} onKeyDown={nudge}
        onPointerDown={drag((x, y) => setMask(node.uid, { cx: clamp(x), cy: clamp(y) }))} />
    </>
  );
}
