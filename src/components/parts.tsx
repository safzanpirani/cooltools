// The site's own controls: button, slider, switch, segments, popover, color.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Icon, type IconName } from "./icons";

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const f = () => setOn(m.matches);
    m.addEventListener("change", f);
    f();
    return () => m.removeEventListener("change", f);
  }, [query]);
  return on;
}
export const PHONE = "(max-width: 760px)";

/** Makes a change that can take the focused control off the page. The keyboard
 *  then goes on at the match number `at` of `next`, or the last one there is. */
export function keepFocus(change: () => void, next: string, at = 0) {
  // null after a click: a mouse keeps Space and the arrow keys for the picture
  const focused = document.querySelector(":focus-visible");
  flushSync(change);
  if (!focused || focused.isConnected) return;
  const all = document.querySelectorAll<HTMLElement>(next);
  all[Math.min(at, all.length - 1)]?.focus();
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: IconName;
  label: string;
  // show only the icon; the label stays for screen readers and as a tooltip
  bare?: boolean;
  kind?: "main" | "quiet";
  hint?: string;
}
export function Button({ icon, label, bare, kind, hint, className = "", ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={`btn ${bare ? "btn-icon" : ""} ${kind ? `btn-${kind}` : ""} ${className}`}
      aria-label={bare ? label : undefined}
      title={bare || hint ? (hint ? `${label} (${hint})` : label) : undefined}
      {...rest}
    >
      {icon && <Icon name={icon} />}
      {!bare && <span>{label}</span>}
    </button>
  );
}

export const show = (v: number, step: number) => (step >= 1 ? String(Math.round(v)) : v.toFixed(step < 0.01 ? 3 : 2));

interface SliderProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  origin?: number;
  onChange: (v: number) => void;
  onDone?: () => void;
  // returns the value sound or a wave is pushing it to right now
  live?: () => number;
}
export function Slider({ label, min, max, step, value, origin, onChange, onDone, live }: SliderProps) {
  const ref = useRef<HTMLDivElement>(null);
  const span = max - min || 1;
  const pct = (v: number) => ((Math.min(max, Math.max(min, v)) - min) / span) * 100;
  const snap = (v: number) => {
    const s = Math.min(max, Math.max(min, min + Math.round((v - min) / step) * step));
    return +s.toFixed(4);
  };
  const liveRef = useRef(live);
  liveRef.current = live;
  const linked = live !== undefined;
  useEffect(() => {
    if (!linked) return;
    let raf = 0;
    const f = () => {
      const el = ref.current;
      if (el && liveRef.current) el.style.setProperty("--live", `${pct(liveRef.current())}%`);
      raf = requestAnimationFrame(f);
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked, min, max]);

  return (
    <div
      ref={ref}
      className={`slider ${linked ? "linked" : ""}`}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={show(value, step)}
      style={{ "--at": `${pct(value)}%`, "--from": `${pct(min < 0 ? 0 : min)}%` } as React.CSSProperties}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const el = e.currentTarget;
        const box = el.getBoundingClientRect();
        const startX = e.clientX, startY = e.clientY, startV = value;
        let active = e.pointerType !== "touch";
        const at = (x: number) => snap(min + ((x - box.left) / box.width) * span);
        if (active) {
          el.setPointerCapture(e.pointerId);
          onChange(at(e.clientX));
        }
        let scrolling = false;
        const move = (ev: PointerEvent) => {
          // touch drags from where the value is, so scrolling never changes it
          if (!active) {
            const dx = Math.abs(ev.clientX - startX);
            const dy = Math.abs(ev.clientY - startY);
            if (dy >= 5 && dy > dx) scrolling = true;
            if (scrolling || dx < 5) return;
            active = true;
            el.setPointerCapture(ev.pointerId);
          }
          const fine = ev.shiftKey ? 0.2 : 1;
          if (e.pointerType === "touch" || ev.shiftKey) onChange(snap(startV + ((ev.clientX - startX) / box.width) * span * fine));
          else onChange(at(ev.clientX));
        };
        const up = (ev: PointerEvent) => {
          if (ev.type === "pointerup" && !active && !scrolling && Math.max(Math.abs(ev.clientX - startX), Math.abs(ev.clientY - startY)) < 5) onChange(at(ev.clientX));
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
          onDone?.();
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      }}
      onDoubleClick={() => origin !== undefined && onChange(origin)}
      onKeyDown={(e) => {
        const big = Math.max(step, span / 10);
        const to: Record<string, number> = {
          ArrowRight: value + Math.max(step, e.shiftKey ? big : span / 100),
          ArrowUp: value + Math.max(step, e.shiftKey ? big : span / 100),
          ArrowLeft: value - Math.max(step, e.shiftKey ? big : span / 100),
          ArrowDown: value - Math.max(step, e.shiftKey ? big : span / 100),
          PageUp: value + big,
          PageDown: value - big,
          Home: min,
          End: max,
        };
        if (!(e.key in to)) return;
        e.preventDefault();
        e.stopPropagation();
        onChange(snap(to[e.key]));
      }}
    >
      <span className="slider-fill" />
      <span className="slider-knob" />
      <span className="slider-label">{label}</span>
      <span className="slider-value">{show(value, step)}</span>
    </div>
  );
}

export function Switch({ label, on, onChange, hideLabel }: { label: string; on: boolean; onChange: (v: boolean) => void; hideLabel?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} title={hideLabel ? (on ? `Turn off ${label}` : `Turn on ${label}`) : undefined} className={`switch-row ${hideLabel ? "switch-only" : ""}`} onClick={() => onChange(!on)}>
      {!hideLabel && <span>{label}</span>}
      <span className="switch" aria-hidden="true">
        <span />
      </span>
    </button>
  );
}

export function Segments<T extends string | number>({ label, options, value, onChange, scroll }: { label: string; options: { value: T; label: string; icon?: IconName }[]; value: T; onChange: (v: T) => void; scroll?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const measure = useCallback(() => {
    const el = ref.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    setThumb(el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null);
  }, []);
  useLayoutEffect(() => {
    measure();
    const o = new ResizeObserver(measure);
    o.observe(ref.current!);
    return () => o.disconnect();
  }, [measure, value, options.length]);
  return (
    <div
      ref={ref}
      className={`segments ${scroll ? "segments-scroll" : ""}`}
      role="radiogroup"
      aria-label={label}
      onKeyDown={(e) => {
        const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        e.stopPropagation();
        const i = options.findIndex((o) => o.value === value);
        const next = options[(i + d + options.length) % options.length];
        onChange(next.value);
        requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
      }}
    >
      {thumb && <span className="seg-thumb" style={{ transform: `translate(${thumb.x}px, ${thumb.y}px)`, width: thumb.w, height: thumb.h }} />}
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} size={18} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

// A button with a panel. Escape, a click outside or `close` shut it and the
// focus goes back to the button. On phones the panel is a bottom sheet.
export function Popover({ trigger, title, children, align = "right" }: { trigger: (p: { onClick: () => void; "aria-expanded": boolean; "aria-haspopup": "dialog" }) => ReactNode; title: string; children: (close: () => void) => ReactNode; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    root.current?.querySelector<HTMLElement>("button")?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const down = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [open, close]);
  return (
    <div className="pop" ref={root}>
      {trigger({ onClick: () => setOpen((o) => !o), "aria-expanded": open, "aria-haspopup": "dialog" })}
      {open && (
        <div ref={panel} className={`pop-panel panel pop-${align}`} role="dialog" aria-label={title} tabIndex={-1}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

const toHsv = (hex: string): [number, number, number] => {
  let h = hex.slice(1);
  if (h.length === 3) h = h.replace(/./g, "$&$&");
  const n = parseInt(h, 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const hue = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue / 6, max === 0 ? 0 : d / max, max];
};
const toHex = ([h, s, v]: [number, number, number]) => {
  const f = (n: number) => {
    const k = (n + h * 6) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, "0");
  };
  return `#${f(5)}${f(3)}${f(1)}`;
};
const SWATCHES = ["#0a0a0a", "#ffffff", "#f4f1ea", "#14061f", "#07162c", "#ff3d6e", "#ff5a1f", "#ffd166", "#2f9e6b", "#19f0ff", "#4f7cff", "#e8478b"];

export function ColorField({ label, value, onChange, onDone }: { label: string; value: string; onChange: (hex: string) => void; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [hsv, setHsv] = useState(() => toHsv(value));
  const [text, setText] = useState(value);
  const id = useId();
  // follow outside changes (undo) but keep the hue while dragging through grey
  const own = useRef(value);
  if (own.current !== value) {
    own.current = value;
    if (toHex(hsv) !== value) setHsv(toHsv(value));
    setText(value);
  }
  const put = (next: [number, number, number]) => {
    setHsv(next);
    const hex = toHex(next);
    own.current = hex;
    setText(hex);
    onChange(hex);
  };
  const dragArea = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const box = el.getBoundingClientRect();
    const set = (ev: { clientX: number; clientY: number }) =>
      put([hsv[0], Math.min(1, Math.max(0, (ev.clientX - box.left) / box.width)), 1 - Math.min(1, Math.max(0, (ev.clientY - box.top) / box.height))]);
    set(e);
    el.onpointermove = set;
    el.onpointerup = el.onpointercancel = () => {
      el.onpointermove = null;
      onDone();
    };
  };
  return (
    <div className="color">
      <button type="button" className="row-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span>{label}</span>
        <span className="swatch" style={{ background: value }} />
      </button>
      {open && (
        <div id={id} className="color-body">
          <div
            className="color-area"
            role="slider"
            tabIndex={0}
            aria-label={`${label}: strength and brightness`}
            aria-valuenow={Math.round(hsv[1] * 100)}
            aria-valuetext={`strength ${Math.round(hsv[1] * 100)}, brightness ${Math.round(hsv[2] * 100)}`}
            style={{ backgroundColor: `hsl(${hsv[0] * 360} 100% 50%)` }}
            onPointerDown={dragArea}
            onKeyDown={(e) => {
              const d = { ArrowLeft: [-0.04, 0], ArrowRight: [0.04, 0], ArrowUp: [0, 0.04], ArrowDown: [0, -0.04] }[e.key];
              if (!d) return;
              e.preventDefault();
              e.stopPropagation();
              put([hsv[0], Math.min(1, Math.max(0, hsv[1] + d[0])), Math.min(1, Math.max(0, hsv[2] + d[1]))]);
            }}
          >
            <span className="color-dot" style={{ left: `${hsv[1] * 100}%`, top: `${(1 - hsv[2]) * 100}%`, background: value }} />
          </div>
          <div className="hue">
            <Slider label="Hue" min={0} max={360} step={1} value={Math.round(hsv[0] * 360)} onChange={(v) => put([Math.min(0.999, v / 360), hsv[1], hsv[2]])} onDone={onDone} />
          </div>
          <div className="swatches">
            {SWATCHES.map((c) => (
              <button key={c} type="button" aria-label={c} style={{ background: c }} onClick={() => put(toHsv(c))} />
            ))}
          </div>
          <input
            className="field"
            aria-label={`${label} as hex`}
            value={text}
            spellCheck={false}
            onChange={(e) => {
              setText(e.target.value);
              const hex = e.target.value.startsWith("#") ? e.target.value : `#${e.target.value}`;
              if (/^#[0-9a-f]{6}$/i.test(hex)) {
                own.current = hex.toLowerCase();
                setHsv(toHsv(hex));
                onChange(hex.toLowerCase());
              }
            }}
          />
        </div>
      )}
    </div>
  );
}

export function Thumb({ render }: { render: (canvas: HTMLCanvasElement) => () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const latest = useRef(render);
  latest.current = render;
  useEffect(() => {
    const el = ref.current!;
    let off: (() => void) | null = null;
    // only previews on screen cost anything
    const o = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) off ??= latest.current(el);
        else {
          off?.();
          off = null;
        }
      },
      { rootMargin: "0px 160px" },
    );
    o.observe(el);
    return () => {
      o.disconnect();
      off?.();
    };
  }, []);
  return <canvas ref={ref} aria-hidden="true" />;
}
