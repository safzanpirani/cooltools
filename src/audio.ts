// Sound input (microphone, a song file, or a built-in beat), band analysis,
// and the per-frame modulation that turns bands and waves into slider moves:
// value = base + amount * reach * (max - base), so the slider sets the floor.
import { EFFECT_BY_ID } from "./effects/list";
import type { AudioBand, ModSource, PipelineNode } from "./effects/types";

export const BANDS: AudioBand[] = ["level", "bass", "mid", "treble", "beat"];
export const MOD_SOURCES: ModSource[] = [...BANDS, "sine", "saw"];
export const MOD_NAMES: Record<ModSource, string> = {
  level: "Loudness",
  bass: "Bass",
  mid: "Voice and melody",
  treble: "Treble",
  beat: "Beat",
  sine: "Slow wave",
  saw: "Ramp",
};
export type SoundKind = "mic" | "song" | "beat";

const isLfo = (m: ModSource) => m === "sine" || m === "saw";
export const hasLfoMods = (pipeline: PipelineNode[]): boolean =>
  pipeline.some((n) => n.enabled && n.mods && Object.values(n.mods).some(isLfo));

let ctx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let bins: Uint8Array<ArrayBuffer> | null = null;
let teardown: (() => void) | null = null;
let output: MediaStreamAudioDestinationNode | null = null;
let generation = 0;

const bands: Record<AudioBand, number> = { level: 0, bass: 0, mid: 0, treble: 0, beat: 0 };
let slowBass = 0;
let lastBeat = 0;

export async function startSound(kind: SoundKind, file?: File): Promise<boolean> {
  const gen = ++generation;
  // ask for the microphone before stopping what already plays
  const stream =
    kind === "mic"
      ? await navigator.mediaDevices
          .getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true }, video: false })
          .catch((error) => {
            if (gen !== generation) return null;
            throw error;
          })
      : null;
  if (gen !== generation) {
    stream?.getTracks().forEach((t) => t.stop());
    return false;
  }
  clearSound();
  // Stop must release the microphone even while resume() is still pending.
  if (stream) teardown = () => stream.getTracks().forEach((t) => t.stop());
  let c: AudioContext | null = null;
  try {
    ctx = c = new AudioContext();
    await c.resume();
    if (gen !== generation) {
      if (ctx === c) clearSound();
      return false;
    }
    analyser = c.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.45;
    bins = new Uint8Array(analyser.frequencyBinCount);
    if (stream) {
      c.createMediaStreamSource(stream).connect(analyser);
      return true;
    }
  } catch (error) {
    if (ctx === c) clearSound();
    if (gen !== generation) return false;
    throw error;
  }
  analyser.connect(c.destination);
  output = c.createMediaStreamDestination();
  analyser.connect(output);
  if (kind === "song" && file) {
    const url = URL.createObjectURL(file);
    const el = new Audio(url);
    el.loop = true;
    teardown = () => {
      el.pause();
      el.removeAttribute("src");
      el.load();
      URL.revokeObjectURL(url);
    };
    try {
      await el.play();
    } catch (error) {
      if (gen !== generation) {
        if (ctx === c) clearSound();
        return false;
      }
      stopSound();
      throw error;
    }
    if (gen !== generation) {
      if (ctx === c) clearSound();
      return false;
    }
    c.createMediaElementSource(el).connect(analyser);
    return true;
  }
  teardown = playBeat(c, analyser);
  return true;
}

// A small groove made on the spot: kick, clap, hats and a walking bass.
function playBeat(c: AudioContext, out: AudioNode): () => void {
  const master = c.createGain();
  master.gain.value = 0.5;
  master.connect(out);
  const noise = c.createBuffer(1, c.sampleRate * 0.4, c.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const hit = (t: number, freq: number, q: number, len: number, vol: number) => {
    const s = c.createBufferSource();
    s.buffer = noise;
    const f = c.createBiquadFilter();
    f.type = freq > 5000 ? "highpass" : "bandpass";
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + len);
    s.connect(f).connect(g).connect(master);
    s.start(t);
    s.stop(t + len + 0.02);
  };
  const tone = (t: number, from: number, to: number, len: number, vol: number, type: OscillatorType) => {
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + Math.min(len, 0.12));
    const f = c.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = type === "sine" ? 4000 : 520;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, t + len);
    o.connect(f).connect(g).connect(master);
    o.start(t);
    o.stop(t + len + 0.02);
  };
  const line = [55, 0, 55, 65.4, 0, 82.4, 73.4, 0, 49, 0, 49, 65.4, 0, 73.4, 98, 82.4];
  const step = 60 / 112 / 4;
  let n = 0;
  let next = c.currentTime + 0.06;
  const schedule = () => {
    while (next < c.currentTime + 0.25) {
      const k = n % 16;
      if (k % 4 === 0 || k === 14) tone(next, 150, 46, 0.32, 0.95, "sine");
      if (k === 4 || k === 12) hit(next, 1700, 0.8, 0.16, 0.55);
      hit(next, 8200, 0.7, k % 4 === 2 ? 0.12 : 0.035, k % 2 === 0 ? 0.2 : 0.1);
      const f = line[k];
      if (f) tone(next, f * 1.01, f, step * 1.7, 0.34, "sawtooth");
      n++;
      next += step;
    }
  };
  schedule();
  const timer = setInterval(schedule, 60);
  return () => clearInterval(timer);
}

function clearSound(): void {
  teardown?.();
  teardown = null;
  void ctx?.close();
  ctx = null;
  analyser = null;
  output = null;
  bins = null;
  slowBass = 0;
  for (const b of BANDS) bands[b] = 0;
}

export function stopSound(): void {
  generation++;
  clearSound();
}

// the song or beat, for recordings (never the microphone)
export const soundTrack = (): MediaStreamTrack | null => output?.stream.getAudioTracks()[0] ?? null;

function avg(data: Uint8Array, from: number, to: number): number {
  const lo = Math.max(0, Math.min(from, data.length));
  const hi = Math.max(lo, Math.min(to, data.length));
  let sum = 0;
  for (let i = lo; i < hi; i++) sum += data[i];
  return hi > lo ? sum / ((hi - lo) * 255) : 0;
}

// Reads the analyser once per frame; getBands returns the latest values.
export function updateBands(now: number): Record<AudioBand, number> {
  if (analyser && bins) {
    analyser.getByteFrequencyData(bins);
    const hz = analyser.context.sampleRate / analyser.fftSize;
    const last = analyser.frequencyBinCount - 1;
    const at = (f: number) => Math.min(last, Math.max(1, Math.round(f / hz)));
    const bass = avg(bins, at(35), at(150) + 1);
    const raw = { bass, mid: avg(bins, at(300), at(2600)), treble: avg(bins, at(4000), at(12000)), level: avg(bins, at(40), at(9000)) };
    // a beat is bass clearly above its own recent average
    if (bass > slowBass * 1.18 + 0.05 && now - lastBeat > 190) {
      lastBeat = now;
      bands.beat = 1;
    } else bands.beat *= 0.89;
    slowBass += (bass - slowBass) * 0.06;
    for (const b of ["bass", "mid", "treble", "level"] as const) {
      const v = Math.min(1, raw[b] * (b === "treble" ? 1.9 : 1.35));
      bands[b] = v > bands[b] ? v : bands[b] * 0.86 + v * 0.14;
    }
  }
  return bands;
}
export const getBands = () => bands;

const wave = (src: ModSource, time: number) =>
  src === "sine" ? 0.5 + 0.5 * Math.sin(time * 1.5) : src === "saw" ? (time * 0.35) % 1 : bands[src];

export function applyMods(pipeline: PipelineNode[], time: number): PipelineNode[] {
  return pipeline.map((node) => {
    if (!node.mods) return node;
    const effect = EFFECT_BY_ID[node.effectId];
    if (!effect) return node;
    let params = node.params;
    for (const uniform in node.mods) {
      const c = effect.controls.find((ct) => ct.uniform === uniform);
      if (c?.type !== "slider") continue;
      const base = Number(params[uniform] ?? c.default);
      // whole-step sliders (cells, levels) still move smoothly in between
      const value = base + wave(node.mods[uniform], time) * (c.max - base) * (node.reach?.[uniform] ?? 1);
      if (params === node.params) params = { ...params };
      params[uniform] = Math.min(c.max, value);
    }
    return params === node.params ? node : { ...node, params };
  });
}
