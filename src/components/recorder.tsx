import { useEffect, useState } from "react";
import { create } from "zustand";
import { deliver, recordVideo, type Recording } from "../save";
import { useUi } from "../ui";
import { Button } from "./parts";

interface RecorderState {
  rec: Recording | null;
  seconds: number;
  since: number;
  start: (seconds: number) => void;
}

export const useRecorder = create<RecorderState>((set, get) => ({
  rec: null,
  seconds: 0,
  since: 0,
  start: (seconds) => {
    if (get().rec) return;
    const { say } = useUi.getState();
    try {
      const rec = recordVideo();
      set({ rec, seconds, since: performance.now() });
      const timer = seconds ? setTimeout(rec.stop, seconds * 1000 + 60) : 0;
      rec.done
        .then(async (blob) => {
          const how = blob && (await deliver(blob));
          if (how) say(how === "shared" ? "Done" : "Video saved");
        })
        .catch((e: Error) => say(e.message, true))
        .finally(() => {
          clearTimeout(timer);
          set({ rec: null });
        });
    } catch (e) {
      say(e instanceof Error ? e.message : "Recording didn’t start.", true);
    }
  },
}));

export function RecordingBar() {
  const { rec, seconds, since } = useRecorder();
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!rec) return;
    setNow(performance.now());
    const t = setInterval(() => setNow(performance.now()), 200);
    return () => clearInterval(t);
  }, [rec]);
  if (!rec) return null;
  const t = Math.max(0, (now - since) / 1000);
  return (
    <div className="recording panel" role="status">
      <i />
      <b role="timer" aria-live="off">{seconds ? `${Math.min(seconds, t).toFixed(0)} of ${seconds} s` : `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`}</b>
      <Button kind="main" label={seconds ? "Stop now" : "Stop and save"} onClick={rec.stop} />
      <Button label="Discard" onClick={rec.drop} />
    </div>
  );
}
