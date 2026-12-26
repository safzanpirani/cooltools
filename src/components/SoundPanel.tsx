import { useEffect, useRef } from "react";
import { BANDS, getBands, MOD_NAMES, type SoundKind } from "../audio";
import { EFFECT_BY_ID } from "../effects/list";
import { micMessage } from "../media";
import { useStore } from "../store";
import { useUi } from "../ui";
import { Icon } from "./icons";
import { FileButton } from "./TopBar";
import { Button, keepFocus } from "./parts";

function Meters() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const f = () => {
      const bands = getBands();
      root.current?.querySelectorAll<HTMLElement>("i").forEach((el, i) => (el.style.transform = `scaleY(${Math.max(0.03, bands[BANDS[i]])})`));
      raf = requestAnimationFrame(f);
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="meters" ref={root} aria-hidden="true">
      {BANDS.map((b) => (
        <span key={b}>
          <span className="meter"><i /></span>
          {b === "mid" ? "Voice" : MOD_NAMES[b]}
        </span>
      ))}
    </div>
  );
}

export function SoundPanel() {
  const sound = useStore((s) => s.sound);
  const pipeline = useStore((s) => s.pipeline);
  const { startSound, stopSound, select } = useStore.getState();
  const { say, setTab } = useUi.getState();
  const go = async (kind: SoundKind, file?: File) => {
    try {
      await startSound(kind, file);
    } catch (e) {
      say(kind === "mic" ? micMessage(e) : kind === "beat" ? "The beat didn’t start. Try again." : "This browser can’t play that song. Try an MP3.", true);
    }
  };
  const links = pipeline.flatMap((n) =>
    Object.entries(n.mods ?? {}).map(([u, m]) => ({ uid: n.uid, m, key: n.uid + u, text: `${EFFECT_BY_ID[n.effectId].name}: ${EFFECT_BY_ID[n.effectId].controls.find((c) => c.uniform === u)?.label}` })),
  );
  return (
    <div className="sound">
      <div className="sound-pick">
        <button type="button" className="btn" aria-pressed={sound === "beat"} onClick={() => (sound === "beat" ? stopSound() : go("beat"))}>
          <Icon name="drum" />
          <span>Built-in beat</span>
        </button>
        <FileButton accept="audio/*" className="btn" pressed={sound === "song"} onFile={(f) => go("song", f)}>
          <Icon name="note" />
          <span>Your song</span>
        </FileButton>
        <button type="button" className="btn" aria-pressed={sound === "mic"} onClick={() => (sound === "mic" ? stopSound() : go("mic"))}>
          <Icon name="mic" />
          <span>Microphone</span>
        </button>
      </div>
      {sound && (
        <>
          <Meters />
          {links.length > 0 ? (
            <ul className="links">
              {links.map((l) => (
                <li key={l.key}>
                  <button type="button" className="row-btn" onClick={() => { select(l.uid); setTab("stack"); }}>
                    <span>{l.text}</span>
                    <b>{MOD_NAMES[l.m]}</b>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>Add an effect and it will move with the sound.</p>
          )}
          <Button label="Stop sound" onClick={() => keepFocus(stopSound, ".sound-pick button")} />
        </>
      )}
    </div>
  );
}
