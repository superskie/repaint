// Client for the OUI-1 server (server/app.py), reached through the Vite proxy at /oui.
export { SYSTEM, repaintBrief } from "./prompt";

export const BASE = (import.meta.env.VITE_OUI_URL as string | undefined) ?? "/oui";

export type Handler = (event: string, data: any) => void;

export async function stream(path: string, body: unknown, on: Handler, signal?: AbortSignal): Promise<void> {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`${path}: HTTP ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = chunk.match(/^event: (.*)$/m)?.[1] ?? "message";
      const data = chunk.match(/^data: (.*)$/m)?.[1];
      if (data) on(ev, JSON.parse(data));
    }
  }
}

export interface Health {
  ok: boolean;
  gpu?: string;
  util?: number; // percent, from nvidia-smi on the GPU box
  mem_used_gb?: number;
  mem_total_gb?: number;
}

export async function health(): Promise<Health> {
  try {
    const r = await fetch(BASE + "/health");
    return r.ok ? await r.json() : { ok: false };
  } catch {
    return { ok: false };
  }
}
