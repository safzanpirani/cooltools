import { useEffect, useMemo, useRef } from "react";
import { hasLfoMods } from "../audio";
import { EFFECT_BY_ID, EFFECTS } from "../effects/list";
import type { Effect } from "../effects/types";
import { PRESETS, type Preset } from "../presets";
import { stage } from "../stage";
import { makeNode, nodesFromPreset, useStore } from "../store";
import { useUi, type Tab } from "../ui";
import { Icon, type IconName } from "./icons";
import { Button, keepFocus, PHONE, Popover, Segments, Thumb, useMedia } from "./parts";
import { SoundPanel } from "./SoundPanel";
import { Stack } from "./Stack";

export const GROUPS: { id: string; label: string; from: string[] }[] = [
  { id: "Best", label: "Best", from: ["Best"] },
  { id: "Print", label: "Print", from: ["Halftone", "Pixel"] },
  { id: "Paint", label: "Paint", from: ["Stylize"] },
  { id: "Color", label: "Color", from: ["Color"] },
  { id: "Bend", label: "Bend", from: ["Distort", "Geometric"] },
  { id: "Glitch", label: "Glitch", from: ["Glitch"] },
  { id: "Basics", label: "Basics", from: ["Tone", "Custom"] },
];

const LOOKS: (Preset | null)[] = [null, ...PRESETS];

// Phones pick a look like a camera filter: whatever stops in the middle is on.
function Looks({ phone }: { phone: boolean }) {
  const look = useStore((s) => s.look);
  const applyLook = useStore((s) => s.applyLook);
  const strip = useRef<HTMLDivElement>(null);
  const byHand = useRef(false);
  const pipelines = useMemo(() => new Map(LOOKS.map((p) => [p?.name ?? "Original", p ? nodesFromPreset(p) : []])), []);

  useEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    const box = strip.current;
    if (!el || !box || byHand.current) return;
    box.scrollTo({ left: el.offsetLeft - (box.clientWidth - el.offsetWidth) / 2, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [look]);

  useEffect(() => {
    const box = strip.current;
    if (!box || !phone) return;
    let t = 0;
    const settle = () => {
      const mid = box.scrollLeft + box.clientWidth / 2;
      let best: HTMLElement | null = null, d = 1e9;
      for (const el of box.querySelectorAll<HTMLElement>("[data-look]")) {
        const gap = Math.abs(el.offsetLeft + el.offsetWidth / 2 - mid);
        if (gap < d) [best, d] = [el, gap];
      }
      const name = best?.dataset.look;
      if (name && name !== useStore.getState().look) applyLook(PRESETS.find((p) => p.name === name) ?? null);
    };
    const hand = () => {
      byHand.current = true;
    };
    const scroll = () => {
      if (!byHand.current) return;
      clearTimeout(t);
      t = window.setTimeout(() => {
        if (!byHand.current) return;
        settle();
        byHand.current = false;
      }, 110);
    };
    box.addEventListener("touchmove", hand, { passive: true });
    box.addEventListener("scroll", scroll, { passive: true });
    return () => {
      clearTimeout(t);
      box.removeEventListener("touchmove", hand);
      box.removeEventListener("scroll", scroll);
    };
  }, [phone, applyLook]);

  return (
    <div className="strip strip-looks" ref={strip} onWheel={sideways}>
      {LOOKS.map((p, i) => {
        const name = p?.name ?? "Original";
        return (
          <button
            key={name}
            type="button"
            data-look={name}
            className="tile"
            aria-label={name}
            aria-pressed={look === name}
            onClick={() => {
              byHand.current = false;
              applyLook(p);
            }}
          >
            <Thumb render={(c) => stage.addThumb(c, pipelines.get(name)!, `look.${name}`, i)} />
            <span>{name}</span>
          </button>
        );
      })}
    </div>
  );
}

function sideways(e: React.WheelEvent<HTMLDivElement>) {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
}

function EffectTile({ effect }: { effect: Effect }) {
  const addEffect = useStore((s) => s.addEffect);
  const node = useMemo(() => makeNode(effect.id), [effect.id]);
  const dragged = useRef(false);
  return (
    <button
      type="button"
      className="tile"
      aria-label={effect.name}
      title={effect.blurb}
      onClick={() => {
        if (!dragged.current) addEffect(effect.id);
        dragged.current = false;
      }}
      onPointerDown={(e) => {
        dragged.current = false;
        if (e.pointerType !== "mouse" || e.button !== 0) return;
        const el = e.currentTarget;
        const x0 = e.clientX, y0 = e.clientY;
        let ghost: HTMLElement | null = null;
        const { setDrop } = useUi.getState();
        const move = (ev: PointerEvent) => {
          if (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8) return;
          if (!ghost) {
            dragged.current = true;
            ghost = document.createElement("div");
            ghost.className = "ghost";
            const c = document.createElement("canvas");
            const from = el.querySelector("canvas")!;
            c.width = from.width;
            c.height = from.height;
            c.getContext("2d")!.drawImage(from, 0, 0);
            ghost.append(c, effect.name);
            document.body.append(ghost);
          }
          ghost.style.transform = `translate(${ev.clientX - 52}px, ${ev.clientY - 40}px)`;
          setDrop(dropIndex(ev.clientX, ev.clientY));
        };
        const up = (ev: PointerEvent) => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          if (!ghost) return;
          ghost.remove();
          setDrop(null);
          const at = dropIndex(ev.clientX, ev.clientY);
          const target = document.elementFromPoint(ev.clientX, ev.clientY);
          if (at !== null) addEffect(effect.id, at);
          else if (target?.closest(".stage")) addEffect(effect.id);
          // the click that follows a drag must not add it twice
          setTimeout(() => (dragged.current = false), 0);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      }}
    >
      <Thumb render={(c) => stage.addThumb(c, [node], `fx.${effect.id}`)} />
      <span>{effect.name}</span>
    </button>
  );
}

function dropIndex(x: number, y: number): number | null {
  const panel = document.querySelector(".side");
  const box = panel?.getBoundingClientRect();
  if (!panel || !box || x < box.left - 20 || x > box.right || y < box.top - 20 || y > box.bottom + 20) return null;
  const rows = [...panel.querySelectorAll(".node")];
  const i = rows.findIndex((r) => {
    const b = r.getBoundingClientRect();
    return y < b.top + b.height / 2;
  });
  return i < 0 ? rows.length : i;
}

function Effects() {
  const category = useUi((s) => s.category);
  const group = GROUPS.find((g) => g.id === category) ?? GROUPS[0];
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.scrollTo({ left: 0 });
  }, [category]);
  return (
    <div className="strip" ref={strip} onWheel={sideways}>
      {EFFECTS.filter((e) => group.from.includes(e.category)).map((e) => (
        <EffectTile key={e.id} effect={e} />
      ))}
    </div>
  );
}

const Categories = () => {
  const category = useUi((s) => s.category);
  const setCategory = useUi((s) => s.setCategory);
  return <Segments scroll label="Kind of effect" value={category} onChange={setCategory} options={GROUPS.map((g) => ({ value: g.id, label: g.label }))} />;
};

function PlayTools() {
  const playing = useStore((s) => s.playing);
  const setPlaying = useStore((s) => s.setPlaying);
  const compare = useStore((s) => s.compare);
  const setCompare = useStore((s) => s.setCompare);
  const still = useStore((s) => s.source?.kind === "photo" && !hasLfoMods(s.pipeline) && !s.pipeline.some((n) => n.enabled && (EFFECT_BY_ID[n.effectId].animated || n.effectId === "liquid" || n.code?.includes("uTime"))));
  return (
    <>
      <Button icon="compare" label="Compare with the original" hint="C" bare aria-pressed={compare !== null} onClick={() => setCompare(compare === null ? 0.5 : null)} />
      <Button icon={playing ? "pause" : "play"} label={playing ? "Pause" : "Play"} hint="Space" bare disabled={still} onClick={() => setPlaying(!playing)} />
    </>
  );
}

function Remix({ phone }: { phone?: boolean }) {
  const remix = useStore((s) => s.remix);
  return phone ? (
    <button type="button" className="tab" onClick={() => remix()}>
      <Icon name="dice" />
      <span>Remix</span>
    </button>
  ) : (
    <Button icon="dice" label="Remix" hint="R" onClick={() => remix()} />
  );
}

/** Hides the controls or shows them; the keyboard goes on at the button for the way back. */
export function setBare(bare: boolean) {
  // phones have no hide button, so there it is the first tab
  keepFocus(() => useUi.getState().setBare(bare), ".unbare button, .hide, .tabs button");
}

export function Dock() {
  const phone = useMedia(PHONE);
  const tab = useUi((s) => s.tab);
  const setTab = useUi((s) => s.setTab);
  const count = useStore((s) => s.pipeline.length);
  const sound = useStore((s) => s.sound);
  const dock = useRef<HTMLDivElement>(null);

  // the photo keeps clear of the dock, whatever its height
  useEffect(() => {
    const o = new ResizeObserver(() => document.documentElement.style.setProperty("--dock", `${dock.current!.offsetHeight}px`));
    o.observe(dock.current!);
    return () => o.disconnect();
  }, []);

  if (phone) {
    const tabs: { id: Tab; label: string; icon: IconName }[] = [
      { id: "looks", label: "Looks", icon: "looks" },
      { id: "effects", label: "Effects", icon: "wand" },
      { id: "stack", label: count ? `Stack ${count}` : "Stack", icon: "layers" },
      { id: "sound", label: "Sound", icon: "sound" },
    ];
    return (
      <div className="dock dock-phone" ref={dock}>
        <div className="float-tools">
          <PlayTools />
        </div>
        <div className="sheet panel">
          {tab === "looks" && <Looks phone />}
          {tab === "effects" && (
            <>
              <Categories />
              <Effects />
            </>
          )}
          {tab === "stack" && <Stack />}
          {tab === "sound" && <SoundPanel />}
          <nav className="tabs" aria-label="Tools">
            {tabs.map((t) => (
              <button key={t.id} type="button" className={`tab ${t.id === "sound" && sound ? "live" : ""}`} aria-current={tab === t.id ? "page" : undefined} onClick={() => setTab(t.id)}>
                <Icon name={t.icon} />
                <span>{t.label}</span>
              </button>
            ))}
            <Remix phone />
          </nav>
        </div>
      </div>
    );
  }
  const effects = tab === "effects";
  return (
    <div className="dock panel" ref={dock}>
      <div className="dock-row">
        <Segments label="Strip" value={effects ? "effects" : "looks"} onChange={(v) => setTab(v as Tab)} options={[{ value: "looks", label: "Looks" }, { value: "effects", label: "Effects" }]} />
        {effects && <Categories />}
        <span className="grow" />
        <Remix />
        <Popover title="Sound" trigger={(p) => <Button icon="sound" label="Sound" className={sound ? "live" : ""} {...p} />}>{() => <SoundPanel />}</Popover>
        <PlayTools />
        <Button icon="hide" label="Only the picture" hint="H" bare className="hide" onClick={() => setBare(true)} />
      </div>
      {effects ? <Effects /> : <Looks phone={false} />}
    </div>
  );
}
