import { useRef, useState } from "react";
import { EFFECT_BY_ID } from "../effects/list";
import { useStore } from "../store";
import { useUi } from "../ui";
import { Controls, NAMES } from "./Controls";
import { Icon } from "./icons";
import { Button, keepFocus, Switch } from "./parts";

export function Stack() {
  const pipeline = useStore((s) => s.pipeline);
  const selected = useStore((s) => s.selected);
  const seed = useStore((s) => s.seed);
  const look = useStore((s) => s.look);
  const { select, toggleNode, removeNode, moveNode, clear } = useStore.getState();
  const drop = useUi((s) => s.drop);
  const setTab = useUi((s) => s.setTab);
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<{ uid: string; from: number; to: number; dy: number; h: number } | null>(null);
  const [heard, setHeard] = useState("");

  function grab(e: React.PointerEvent<HTMLButtonElement>, uid: string, from: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const rows = [...list.current!.querySelectorAll<HTMLElement>(".node")].map((r) => r.getBoundingClientRect());
    const y0 = e.clientY;
    let state = { uid, from, to: from, dy: 0, h: rows[from].height + 6 };
    setDrag(state);
    const move = (ev: PointerEvent) => {
      const dy = ev.clientY - y0;
      const mid = rows[from].top + rows[from].height / 2 + dy;
      let to = from;
      rows.forEach((r, i) => {
        const c = r.top + r.height / 2;
        if (i < from && mid < c) to = Math.min(to, i);
        if (i > from && mid > c) to = Math.max(to, i);
      });
      state = { ...state, dy, to };
      setDrag(state);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setDrag(null);
      moveNode(uid, state.to);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  const shift = (i: number) => {
    if (!drag) return undefined;
    if (i === drag.from) return { transform: `translateY(${drag.dy}px)`, transition: "none", zIndex: 2 };
    const up = drag.from < drag.to && i > drag.from && i <= drag.to;
    const down = drag.from > drag.to && i < drag.from && i >= drag.to;
    return up ? { transform: `translateY(${-drag.h}px)` } : down ? { transform: `translateY(${drag.h}px)` } : undefined;
  };

  return (
    <section className="stack" aria-label="Stack">
      <header>
        <h2>Stack</h2>
        {look === "Remix" && seed && <SeedField seed={seed} />}
        <span className="grow" />
        {pipeline.length > 0 && <Button label="Start over" kind="quiet" onClick={() => keepFocus(clear, NAMES)} />}
      </header>
      {pipeline.length === 0 && (
        <div className={`stack-empty ${drop !== null ? "over" : ""}`}>
          <p>No effects yet.</p>
          <Button icon="wand" label="Choose an effect" onClick={() => setTab("effects")} />
        </div>
      )}
      <ol ref={list} className={drag ? "dragging" : ""}>
        {pipeline.map((node, i) => {
          const effect = EFFECT_BY_ID[node.effectId];
          const open = selected === node.uid;
          return (
            <li key={node.uid} className={`node ${node.enabled ? "" : "off"} ${open ? "open" : ""} ${drop === i ? "before" : ""} ${drop === pipeline.length && i === drop - 1 ? "after" : ""}`} style={shift(i)}>
              <div className="node-head">
                <button
                  type="button"
                  className="grip"
                  aria-label={`Move ${effect.name}. Use the arrow keys.`}
                  onPointerDown={(e) => grab(e, node.uid, i)}
                  onKeyDown={(e) => {
                    const d = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                    if (!d) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const el = e.currentTarget;
                    moveNode(node.uid, i + d);
                    setHeard(`${effect.name}, position ${Math.min(pipeline.length, Math.max(1, i + d + 1))} of ${pipeline.length}`);
                    requestAnimationFrame(() => el.focus());
                  }}
                >
                  <Icon name="grip" size={18} />
                </button>
                <button type="button" className="node-name" aria-expanded={open} onClick={() => select(open ? null : node.uid)}>
                  <span>{effect.name}</span>
                  <Icon name="chevron" size={18} />
                </button>
                <Switch label={effect.name} hideLabel on={node.enabled} onChange={() => toggleNode(node.uid)} />
                <button type="button" className="node-x" aria-label={`Remove ${effect.name}`} title="Remove" onClick={() => keepFocus(() => removeNode(node.uid), NAMES, i)}>
                  <Icon name="close" size={16} />
                </button>
              </div>
              {open && <Controls node={node} at={i} />}
            </li>
          );
        })}
      </ol>
      <span className="hidden" role="status">{heard}</span>
    </section>
  );
}

// the code of the current remix; typing another one brings that remix back
function SeedField({ seed }: { seed: string }) {
  const [text, setText] = useState(seed);
  const own = useRef(seed);
  if (own.current !== seed) {
    own.current = seed;
    setText(seed);
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        useStore.getState().remix(text);
      }}
    >
      <input className="field seed" aria-label="Remix code" title="Remix code" value={text} spellCheck={false} autoCapitalize="none" autoCorrect="off" onChange={(e) => setText(e.target.value)} onBlur={() => text.trim() && text !== seed && useStore.getState().remix(text)} />
    </form>
  );
}
