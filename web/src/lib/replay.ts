// Recorded OUI-1 runs, played back with their original timing when no GPU is up.
// Recordings are real server event streams saved by tools/lib_repaint.mts (or the app's "Save
// recording" link); the app always labels playback as a replay.
import type { Handler } from "./oui";

export interface Recording {
  version: 1;
  engine: "oui-1";
  target: string;
  change: string;
  source: string; // the program the run started from; a replay only applies to this exact program
  brief: string;
  seed: number;
  n: number;
  slack: number;
  gpu: string;
  date: string; // YYYY-MM-DD
  events: { t: number; event: string; data: any }[]; // t = ms since the request
}

export interface ReplayIndexEntry {
  file: string;
  target: string;
  change: string;
  sourceHash: string; // hashSource(recording.source)
  gpu: string;
  date: string;
  passed: number; // candidates that passed the current checks, out of n
  n: number;
}

/** FNV-1a of the program text: matches a recording to the screen it started from. */
export function hashSource(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export async function loadReplayIndex(): Promise<ReplayIndexEntry[]> {
  try {
    const r = await fetch("/replays/index.json");
    return r.ok ? await r.json() : [];
  } catch {
    return [];
  }
}

export async function loadRecording(file: string): Promise<Recording> {
  const r = await fetch(`/replays/${file}`);
  if (!r.ok) throw new Error(`replay ${file}: HTTP ${r.status}`);
  return r.json();
}

/** Dispatches the recorded events to `on` at their recorded times. */
export function play(rec: Recording, on: Handler, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const start = performance.now();
    let i = 0;
    const tick = () => {
      if (signal?.aborted) return resolve();
      const now = performance.now() - start;
      while (i < rec.events.length && rec.events[i].t <= now) {
        const e = rec.events[i++];
        on(e.event, e.data);
      }
      if (i >= rec.events.length) return resolve();
      setTimeout(tick, Math.max(0, Math.min(50, rec.events[i].t - now)));
    };
    tick();
  });
}

export function download(name: string, data: unknown) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
