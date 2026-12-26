import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { applyMods, MOD_NAMES, MOD_SOURCES } from "../audio";
import { EFFECT_BY_ID } from "../effects/list";
import { defaultMask, type ModSource, type PipelineNode, type SliderControl } from "../effects/types";
import { getShaderError, onShaderErrors } from "../gl/renderer";
import { stage } from "../stage";
import { useStore } from "../store";
import { Icon } from "./icons";
import { Button, ColorField, keepFocus, Segments, Slider, Switch } from "./parts";

function CodeEditor({ node }: { node: PipelineNode }) {
  const setCode = useStore((s) => s.setCode);
  const [draft, setDraft] = useState(node.code ?? "");
  const err = useSyncExternalStore(onShaderErrors, () => (node.code ? getShaderError(node.code) : null));
  const own = useRef(node.code);
  if (own.current !== node.code) {
    own.current = node.code;
    if (node.code !== undefined && node.code !== draft) setDraft(node.code);
  }
  const commit = useCallback(() => {
    if (draft === node.code) return;
    own.current = draft;
    setCode(node.uid, draft);
  }, [draft, node.code, node.uid, setCode]);
  // compile while typing; a broken shader leaves the picture as it was
  useEffect(() => {
    const t = setTimeout(commit, 350);
    return () => clearTimeout(t);
  }, [commit]);
  return (
    <div className="code">
      <textarea
        aria-label="Shader code"
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        rows={12}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        // saving, or leaving the field, takes the last keystrokes along
        onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && commit()}
        onBlur={commit}
      />
      {err && <pre role="alert">{err}</pre>}
    </div>
  );
}

function ModButton({ node, control }: { node: PipelineNode; control: SliderControl }) {
  const setMod = useStore((s) => s.setMod);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const mod = node.mods?.[control.uniform];
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const down = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, [open]);
  const pick = (m: ModSource | null) => {
    setMod(node.uid, control.uniform, m);
    setOpen(false);
    root.current?.querySelector<HTMLElement>("button")?.focus();
  };
  return (
    <div
      className="mod"
      ref={root}
      // Safari gives a clicked button no focus: only a real next control closes the menu
      onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
    >
      <button
        type="button"
        className={`mod-btn ${mod ? "on" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={mod ? `${control.label} follows ${MOD_NAMES[mod]}` : `Make ${control.label} follow sound or a wave`}
        title={mod ? `Follows ${MOD_NAMES[mod]}` : "Follow sound or a wave"}
        onClick={() => setOpen(!open)}
      >
        <Icon name="sound" size={18} />
      </button>
      {open && (
        <div
          className="mod-menu"
          role="menu"
          aria-label={`${control.label} follows`}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setOpen(false);
              root.current?.querySelector<HTMLElement>("button")?.focus();
            }
            const d = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (!d) return;
            e.preventDefault();
            e.stopPropagation();
            const items = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
            items[(items.indexOf(document.activeElement as HTMLElement) + d + items.length) % items.length].focus();
          }}
        >
          {[null, ...MOD_SOURCES].map((m) => (
            <button key={m ?? "none"} type="button" role="menuitemradio" aria-checked={(mod ?? null) === m} onClick={() => pick(m)}>
              {m ? MOD_NAMES[m] : "Nothing"}
              {(mod ?? null) === m && <Icon name="check" size={16} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MaskControls({ node }: { node: PipelineNode }) {
  const setMask = useStore((s) => s.setMask);
  const endEdit = useStore((s) => s.endEdit);
  const m = node.mask ?? defaultMask();
  const num = (label: string, key: "cx" | "cy" | "size" | "feather" | "angle", min: number, max: number, step: number) => (
    <Slider key={key} label={label} min={min} max={max} step={step} value={m[key]} origin={defaultMask()[key]} onChange={(v) => setMask(node.uid, { [key]: v })} onDone={endEdit} />
  );
  return (
    <div className="mask">
      <div className="mask-kind">
        <span>Where</span>
        <Segments
          label="Where the effect applies"
          value={m.type}
          onChange={(t) => setMask(node.uid, t === 0 ? null : { type: t })}
          options={[{ value: 0, label: "All" }, { value: 1, label: "Circle" }, { value: 2, label: "Side" }]}
        />
      </div>
      {m.type > 0 && (
        <>
          {m.type === 2 && num("Angle", "angle", 0, 360, 1)}
          {num("Soft edge", "feather", 0.001, 0.5, 0.001)}
          <Switch label={m.type === 2 ? "Swap sides" : "Swap inside and outside"} on={m.invert > 0.5} onChange={(v) => setMask(node.uid, { invert: v ? 1 : 0 })} />
        </>
      )}
    </div>
  );
}

/** Where the keyboard goes on in the stack: the effects' names, or the button of an empty stack. */
export const NAMES = ".node-name, .stack-empty .btn";

export function Controls({ node, at }: { node: PipelineNode; at: number }) {
  const effect = EFFECT_BY_ID[node.effectId];
  const { setParam, setReach, endEdit, resetNode, duplicateNode, removeNode } = useStore.getState();
  const [editorKey, setEditorKey] = useState(0);
  const reset = () => {
    // Discard even a draft still waiting for its first compile.
    if (effect.id === "custom") setEditorKey((key) => key + 1);
    resetNode(node.uid);
  };
  return (
    <div className="controls">
      {effect.id === "custom" && <CodeEditor key={editorKey} node={node} />}
      {effect.controls.map((c) => {
        if (c.when && node.params[c.when.uniform] !== c.when.is) return null;
        const val = node.params[c.uniform];
        const set = (v: number | string) => setParam(node.uid, c.uniform, v);
        if (c.type === "slider") {
          const mod = node.mods?.[c.uniform];
          return (
            <div key={c.uniform} className="ctl">
              <Slider
                label={c.label}
                min={c.min}
                max={c.max}
                step={c.step}
                value={Number(val)}
                origin={c.default}
                onChange={set}
                onDone={endEdit}
                live={mod ? () => Number(applyMods([node], stage.now)[0].params[c.uniform]) : undefined}
              />
              <ModButton node={node} control={c} />
              {mod && (
                <div className="reach">
                  <Slider label={`Pushed by ${MOD_NAMES[mod].toLowerCase()}`} min={0} max={1} step={0.01} value={node.reach?.[c.uniform] ?? 1} onChange={(v) => setReach(node.uid, c.uniform, v)} onDone={endEdit} />
                </div>
              )}
            </div>
          );
        }
        if (c.type === "toggle") return <Switch key={c.uniform} label={c.label} on={Number(val) > 0.5} onChange={(v) => set(v ? 1 : 0)} />;
        if (c.type === "color") return <ColorField key={c.uniform} label={c.label} value={String(val)} onChange={set} onDone={endEdit} />;
        return (
          <div key={c.uniform} className="choice">
            <span>{c.label}</span>
            <Segments label={c.label} value={Number(val)} onChange={set} options={c.options.map((label, value) => ({ label, value }))} />
          </div>
        );
      })}
      <MaskControls node={node} />
      <div className="node-tools">
        <Button icon="reset" label="Reset" onClick={reset} />
        <Button icon="copy" label="Double" onClick={() => keepFocus(() => duplicateNode(node.uid), NAMES, at + 1)} />
        <Button icon="trash" label="Remove" onClick={() => keepFocus(() => removeNode(node.uid), NAMES, at)} />
      </div>
    </div>
  );
}
