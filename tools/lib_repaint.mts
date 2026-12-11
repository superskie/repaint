// One repaint against the OUI-1 server, with every SSE event recorded with its arrival time, so
// the run can be judged now and replayed in the web app later (web/src/lib/replay.ts).
import { SYSTEM, repaintBrief } from "../web/src/lib/prompt.ts";
import { initialSource } from "../web/src/lib/data.ts";
import { regionFor } from "../web/src/lib/program.ts";
import { judge } from "../web/src/lib/checks.ts";
import type { Recording } from "../web/src/lib/replay.ts";

export interface RepaintOpts {
  url?: string;
  target: string;
  change: string;
  n?: number;
  slack?: number;
  seed?: number;
  ref?: boolean; // show the hole's current code in the brief
}

export async function runRepaint(o: RepaintOpts) {
  const url = o.url ?? process.env.OUI_URL ?? "http://127.0.0.1:8000";
  const source = initialSource;
  const r = regionFor(source, o.target);
  if (!r) throw new Error(`no region for ${o.target}`);
  const brief = repaintBrief(r.target, o.change, o.ref ? r.region : undefined);
  const health: any = await fetch(url + "/health").then((x) => x.json()).catch(() => ({}));
  const body = { system: SYSTEM, brief, prefix: r.prefix, region: r.region, suffix: r.suffix, n: o.n ?? 4, slack: o.slack ?? 16, seed: o.seed ?? 0 };
  const t0 = Date.now();
  const res = await fetch(url + "/repaint", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok || !res.body) throw new Error(`/repaint: HTTP ${res.status}`);
  const events: Recording["events"] = [];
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
      const event = chunk.match(/^event: (.*)$/m)?.[1];
      const data = chunk.match(/^data: (.*)$/m)?.[1];
      if (event && data) events.push({ t: Date.now() - t0, event, data: JSON.parse(data) });
    }
  }
  const wall = (Date.now() - t0) / 1000;
  const err = events.find((e) => e.event === "error");
  if (err) throw new Error(`server error: ${err.data.message}`);
  const done = events.find((e) => e.event === "done")?.data;
  if (!done) throw new Error("no done event");
  const results = done.candidates.map((c: any) => {
    const v = judge(r, c, o.change);
    return { ...c, ok: v.ok, reasons: v.reasons, dropped: v.dropped, tidied: v.region, bound: v.numbers.bound };
  });
  const recording: Recording = {
    version: 1,
    engine: "oui-1",
    target: o.target,
    change: o.change,
    source,
    brief,
    seed: body.seed,
    n: body.n,
    slack: body.slack,
    gpu: health.gpu ?? "unknown GPU",
    date: new Date().toISOString().slice(0, 10),
    events,
  };
  return { region: r, done, results, wall, drafts: events.filter((e) => e.event === "draft").length, recording };
}
