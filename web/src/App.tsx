import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Renderer, readSourceTarget } from "@openuidev/react-lang";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import { ThemeProvider } from "@openuidev/react-ui";
import { flows, initialRows, initialSource, treasury, type Row } from "./lib/data";
import { regionFor, type Region } from "./lib/program";
import { judge, type Verdict } from "./lib/checks";
import { guardPatch, type GuardResult } from "./lib/guard";
import { chatEdit, type ChatReply } from "./lib/chat";
import { CHAT_MODELS } from "./lib/models";
import { health, repaintBrief, stream, SYSTEM, type Handler, type Health } from "./lib/oui";
import { briefWithOldCode } from "./lib/prompt";
import { download, hashSource, loadRecording, loadReplayIndex, play, type Recording, type ReplayIndexEntry } from "./lib/replay";

/** A candidate after tidyRegion and every check; source/region are the tidied program. */
interface Cand extends Verdict {
  seed: number;
}

interface Run {
  region: Region;
  change: string;
  tokens: string[];
  hole: [number, number];
  holeTokens: string[][];
  changed: boolean[][];
  step: number;
  phase: "denoising" | "done" | "error";
  cands: Cand[];
  chosen: number | null;
  secs?: number;
  error?: string;
  seed: number; // the server seed of this batch (from the recording when replaying)
  t0: number; // performance.now() when the request went out
  replay?: { gpu: string; date: string; index: number; of: number }; // playback of a recorded run
  recording?: Recording; // a live run, kept so it can be saved as a replay
}

const QUICK = ["Make this a bar chart", "Make this a donut chart", "Turn this into compact cards", "Make this a ranked list", "Add a short summary line"];
const N_CANDIDATES = 4;


interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function boxOf(el: Element, frame: Element): Box {
  const a = el.getBoundingClientRect();
  const b = frame.getBoundingClientRect();
  return { left: a.left - b.left + frame.scrollLeft, top: a.top - b.top + frame.scrollTop, width: a.width, height: a.height };
}

function useTools(rows: Row[]) {
  return useMemo(
    () => ({
      get_treasury: async () => treasury(rows),
      get_flows: async () => flows,
    }),
    [rows],
  );
}

// Queries run once per mount, so new app data remounts the renderer (no model call involved).
function Screen(props: { source: string; rows: Row[] }) {
  const tools = useTools(props.rows);
  const version = useMemo(() => JSON.stringify(props.rows), [props.rows]);
  return (
    <ThemeProvider>
      <Renderer key={version} response={props.source} library={openuiLibrary} toolProvider={tools} />
    </ThemeProvider>
  );
}

export default function App() {
  const [source, setSource] = useState(initialSource);
  const [history, setHistory] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>(initialRows);
  const [mode, setMode] = useState<"edit" | "use">("edit");
  const [hover, setHover] = useState<Box | null>(null);
  const [selected, setSelected] = useState<{ region: Region; box: Box; point: [number, number] } | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [custom, setCustom] = useState("");
  const [hw, setHw] = useState<Health | null>(null);
  const gpu = hw?.ok ? (hw.gpu ?? "GPU") : null;
  const [showSource, setShowSource] = useState(false);
  const [replays, setReplays] = useState<ReplayIndexEntry[]>([]);
  const frame = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  const replayTurn = useRef<Record<string, number>>({});

  useEffect(() => {
    loadReplayIndex().then(setReplays);
  }, []);

  /** Recorded runs of this edit that started from exactly the current program. */
  const replaysFor = (target: string, change: string) => {
    const h = hashSource(source);
    return replays.filter((r) => r.target === target && r.change === change && r.sourceHash === h);
  };

  // Poll the GPU box: every 2 s while it is up (live utilization in the header), else every 15 s.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const tick = () =>
      health().then((h) => {
        setHw(h);
        t = setTimeout(tick, h.ok ? 2000 : 15000);
      });
    tick();
    return () => clearTimeout(t);
  }, []);

  const pick = useCallback(
    (target: EventTarget | null, x: number, y: number) => {
      if (!frame.current) return null;
      const hit = readSourceTarget(target, frame.current);
      if (!hit) return null;
      const region = regionFor(source, hit.id);
      if (!region) return null;
      return { region, box: boxOf(hit.element, frame.current), point: [x, y] as [number, number] };
    },
    [source],
  );

  // Dev-only hook for tools/record_demo.mts: which component a click at (x, y) would select.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as any).__repaintTargetAt = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y);
      const hit = el && frame.current ? readSourceTarget(el, frame.current) : null;
      return hit ? (regionFor(source, hit.id)?.target ?? null) : null;
    };
  }, [source]);

  // Keep the selection box glued to the component after the screen re-renders.
  useLayoutEffect(() => {
    if (!selected || !frame.current) return;
    const id = requestAnimationFrame(() => {
      const [x, y] = selected.point;
      const el = document.elementFromPoint(x, y);
      const hit = el && frame.current ? readSourceTarget(el, frame.current) : null;
      if (hit && hit.id.split(".")[0] === selected.region.target) {
        const box = boxOf(hit.element, frame.current!);
        if (JSON.stringify(box) !== JSON.stringify(selected.box)) setSelected({ ...selected, box });
      }
    });
    return () => cancelAnimationFrame(id);
  });

  const onMove = (e: React.MouseEvent) => {
    if (mode !== "edit" || run?.phase === "denoising") return;
    const p = pick(e.target, e.clientX, e.clientY);
    setHover(p ? p.box : null);
  };

  const onClickCapture = (e: React.MouseEvent) => {
    if (mode !== "edit") return;
    e.preventDefault();
    e.stopPropagation();
    if (run?.phase === "denoising") return;
    const p = pick(e.target, e.clientX, e.clientY);
    setSelected(p);
    setRun(null);
  };

  const repaint = async (change: string) => {
    if (!selected || !change.trim()) return;
    const region = regionFor(source, selected.region.target);
    if (!region) return;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    const seed = Math.floor(Math.random() * 1_000_000);
    const base: Run = { region, change, tokens: [], hole: [0, 0], holeTokens: [], changed: [], step: 0, phase: "denoising", cands: [], chosen: null, seed, t0: performance.now() };
    const recs = gpu ? [] : replaysFor(region.target, change);
    if (!gpu && !recs.length) {
      setRun({ ...base, phase: "error", error: "OUI-1 is offline and there is no recording of this edit from this screen." });
      return;
    }
    setRun(base);
    const brief = repaintBrief(region.target, change, briefWithOldCode(change) ? region.region : undefined);
    const events: Recording["events"] = [];
    const t0 = performance.now();
    try {
      const onEvent: Handler = (ev, d) => {
          if (!recs.length) events.push({ t: Math.round(performance.now() - t0), event: ev, data: d });
          if (ev === "start") {
            const len = d.hole[1] - d.hole[0];
            setRun((r) => r && { ...r, tokens: d.tokens, hole: d.hole, holeTokens: Array.from({ length: d.n }, () => Array(len).fill("")), changed: Array.from({ length: d.n }, () => Array(len).fill(false)) });
          } else if (ev === "draft") {
            setRun((r) => {
              if (!r) return r;
              const off = d.from - r.hole[0];
              const holeTokens = r.holeTokens.map((row) => row.slice());
              const changed = r.changed.map((row) => row.map(() => false));
              d.seeds.forEach((toks: string[], s: number) =>
                toks.forEach((t, i) => {
                  if (holeTokens[s][off + i] !== t) changed[s][off + i] = true;
                  holeTokens[s][off + i] = t;
                }),
              );
              return { ...r, holeTokens, changed, step: d.step + 1 };
            });
          } else if (ev === "done") {
            const cands: Cand[] = d.candidates.map((c: any) => ({ seed: c.seed, ...judge(region, c, change) }));
            const chosen = cands.findIndex((c) => c.ok);
            if (chosen >= 0) {
              setHistory((h) => [...h, source]);
              setSource(cands[chosen].source);
            }
            const recording: Recording | undefined = recs.length
              ? undefined
              : { version: 1, engine: "oui-1", target: region.target, change, source, brief, seed, n: N_CANDIDATES, slack: 16, gpu: gpu ?? "unknown GPU", date: new Date().toISOString().slice(0, 10), events };
            setRun((r) => r && { ...r, phase: "done", cands, chosen: chosen >= 0 ? chosen : null, secs: d.secs, recording, changed: r.changed.map((row) => row.map(() => false)) });
          } else if (ev === "error") {
            setRun((r) => r && { ...r, phase: "error", error: d.message });
          }
      };
      if (recs.length) {
        // Cycle through the recordings of this edit, failures included.
        const key = `${region.target}|${change}`;
        const index = (replayTurn.current[key] ?? 0) % recs.length;
        replayTurn.current[key] = index + 1;
        const rec = await loadRecording(recs[index].file);
        setRun((r) => r && { ...r, seed: rec.seed, t0: performance.now(), replay: { gpu: rec.gpu, date: rec.date, index: index + 1, of: recs.length } });
        await play(rec, onEvent, ctl.signal);
      } else {
        await stream("/repaint", { system: SYSTEM, brief, prefix: region.prefix, region: region.region, suffix: region.suffix, n: N_CANDIDATES, slack: 16, seed }, onEvent, ctl.signal);
      }
    } catch (e) {
      if (!ctl.signal.aborted) setRun((r) => r && { ...r, phase: "error", error: String((e as Error).message) });
    }
  };

  const choose = (i: number) => {
    if (!run) return;
    const c = run.cands[i];
    if (!c.ok) return;
    if (run.chosen === null) setHistory((h) => [...h, source]);
    setSource(c.source);
    setRun({ ...run, chosen: i });
  };

  const undo = () => {
    const prev = history[history.length - 1];
    if (prev === undefined) return;
    setHistory((h) => h.slice(0, -1));
    setSource(prev);
    setRun(null);
  };

  const passed = run?.cands.filter((c) => c.ok).length ?? 0;
  const chosen = run && run.chosen !== null ? run.cands[run.chosen] : null;

  return (
    <div className="app">
      <header className="bar">
        <div className="brand">
          <span className="logo">◐</span>
          <b>Repaint</b>
          <span className="muted">generative fill for UI, on OUI-1</span>
        </div>
        <div className="bar-right">
          <div className="seg">
            <button className={mode === "edit" ? "on" : ""} onClick={() => setMode("edit")}>Select</button>
            <button className={mode === "use" ? "on" : ""} onClick={() => { setMode("use"); setHover(null); }}>Use</button>
          </div>
          <button className="ghost" onClick={undo} disabled={!history.length}>Undo</button>
          <button className="ghost" onClick={() => setShowSource((s) => !s)}>{showSource ? "Hide source" : "Source"}</button>
          <span className={"pill " + (gpu ? "live" : replays.length ? "replay" : "off")} title={gpu || !replays.length ? undefined : "No GPU is up: edits play back recorded OUI-1 runs"}>
            {gpu ? `OUI-1 · ${gpu.replace("NVIDIA ", "")}` : replays.length ? "OUI-1 offline · replays" : "OUI-1 offline"}
            {gpu && hw?.util !== undefined && <span className="meter"> · GPU {Math.round(hw.util)}% · {hw.mem_used_gb}/{hw.mem_total_gb} GB</span>}
          </span>
        </div>
      </header>

      <main className="main">
        <section className="stage">
          <div className="frame" ref={frame} onMouseMove={onMove} onMouseLeave={() => setHover(null)} onClickCapture={onClickCapture}>
            <Screen source={source} rows={rows} />
            {mode === "edit" && hover && !selected && <div className="hover" style={hover} />}
            {mode === "edit" && hover && selected && <div className="hover" style={hover} />}
            {selected && (
              <div className={"sel" + (run?.phase === "denoising" ? " busy" : "")} style={selected.box}>
                <span className="tag">{selected.region.target}</span>
              </div>
            )}
          </div>
          {selected && mode === "edit" && (
            <div className="tapbar">
              <div className="chips">
                {QUICK.map((q) => {
                  const recorded = replaysFor(selected.region.target, q).length;
                  const off = !gpu && !recorded;
                  return (
                    <button key={q} disabled={run?.phase === "denoising" || off} title={off ? "OUI-1 is offline and this edit has no recording" : !gpu ? `Replays a recorded run (${recorded} recorded)` : undefined} onClick={() => repaint(q)}>
                      {q}
                    </button>
                  );
                })}
              </div>
              <form onSubmit={(e) => { e.preventDefault(); repaint(custom); }}>
                <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={`Or describe a change to ${selected.region.target}`} />
                <button className="go" disabled={run?.phase === "denoising" || !custom.trim() || (!gpu && !replaysFor(selected.region.target, custom).length)}>Repaint</button>
              </form>
            </div>
          )}
          {!selected && mode === "edit" && (
            <p className="hint">
              Click any part of the screen to select it.
              {!gpu && replays.length > 0 && (
                <>
                  {" "}No GPU is up here, so edits with a recording replay real OUI-1 runs, failures included.{" "}
                  <a href="https://github.com/superskie/repaint" target="_blank" rel="noreferrer">Run it live</a>
                </>
              )}
            </p>
          )}
        </section>

        <aside className="side">
          <CanvasView run={run} />
          {run && run.phase !== "denoising" && <Proof run={run} chosen={chosen} passed={passed} gpu={gpu} />}
          {/* The Compare panel needs the dev server's /api/chat (it holds the API key), so it is dev only. */}
          {import.meta.env.DEV && run && run.phase === "done" && <Compare key={run.region.target + run.change} run={run} rows={rows} />}
          {run && run.cands.length > 0 && (
            <div className="panel">
              <h3>Candidates <span className="muted">tap to swap</span></h3>
              <div className="film">
                {run.cands.map((c, i) => (
                  <button key={i} className={"cand" + (i === run.chosen ? " on" : "") + (c.ok ? "" : " bad")} onClick={() => choose(i)}>
                    <div className="mini"><Screen source={c.source} rows={rows} /></div>
                    <span className="cbadge" title={c.ok ? c.dropped.join(", ") : c.reasons.join("; ")}>{c.ok ? (c.dropped.length ? "passes · tidied" : "passes") : shortReason(c)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <DataPanel rows={rows} setRows={setRows} />
          {showSource && (
            <div className="panel">
              <h3>Source</h3>
              <pre className="src">{source}</pre>
            </div>
          )}
        </aside>
      </main>
    </div>
  );
}

function CanvasView({ run }: { run: Run | null }) {
  const [, tick] = useState(0);
  const denoising = run?.phase === "denoising";
  useEffect(() => {
    if (!denoising) return;
    const t = setInterval(() => tick((x) => x + 1), 100);
    return () => clearInterval(t);
  }, [denoising]);
  if (!run) {
    return (
      <div className="panel">
        <h3>OUI-1 canvas</h3>
        <p className="muted">Select a component and pick a change. The rest of the program is locked token by token; only the hole is denoised.</p>
      </div>
    );
  }
  const [lo, hi] = run.hole;
  const cand = run.chosen ?? 0;
  const holeToks = run.holeTokens[cand] ?? [];
  const changed = run.changed[cand] ?? [];
  const elapsed = ((performance.now() - run.t0) / 1000).toFixed(1);
  const locked = run.tokens.length - (hi - lo);
  return (
    <div className="panel">
      <h3>
        OUI-1 canvas
        <span className="muted">
          {locked} locked · {hi - lo} in the hole · seed {run.seed} · {run.phase === "denoising" ? `step ${run.step} · ${elapsed}s` : run.phase === "done" ? `candidate ${cand + 1}` : "error"}
        </span>
      </h3>
      <div className="toks">
        {run.tokens.slice(0, lo).map((t, i) => <Tok key={"a" + i} t={t} cls="lk" />)}
        {holeToks.map((t, i) => <Tok key={"h" + i} t={t || "▒"} cls={"hl" + (changed[i] ? " chg" : "")} />)}
        {run.tokens.slice(hi).map((t, i) => <Tok key={"b" + i} t={t} cls="lk" />)}
      </div>
    </div>
  );
}

function Tok({ t, cls }: { t: string; cls: string }) {
  if (t.includes("\n")) return <><span className={"tok " + cls}>{t.replace(/\n/g, "↵")}</span><br /></>;
  return <span className={"tok " + cls}>{t}</span>;
}

function Proof({ run, chosen, passed, gpu }: { run: Run; chosen: Cand | null; passed: number; gpu: string | null }) {
  if (run.phase === "error") return <div className="panel"><h3>Error</h3><p className="bad-text">{run.error}</p></div>;
  const kept = run.region.prefix.length + run.region.suffix.length;
  return (
    <div className="panel">
      <h3>
        Checks
        <span className="muted">
          {run.cands.length} candidates · {run.secs}s{run.replay ? ` · ${run.replay.gpu.replace("NVIDIA ", "")}` : gpu ? ` · ${gpu.replace("NVIDIA ", "")}` : ""}
        </span>
      </h3>
      {run.replay && (
        <p className="muted replay-note">
          Replay of a recorded OUI-1 run ({run.replay.date}, recording {run.replay.index} of {run.replay.of}), played at its original speed.
        </p>
      )}
      {chosen ? (
        <ul className="checks">
          <li className="ok">Outside the selection: pinned while denoising, byte-identical ({kept.toLocaleString("en-US")} bytes)</li>
          <li className="ok">lang-core: valid program, no orphans; no names redefined, no JavaScript</li>
          {chosen.dropped.length > 0 && <li className="ok">Tidied: dropped {chosen.dropped.map(describeDrop).join(", ")}</li>}
          <li className="ok">
            Data: no numbers or labels invented
            {chosen.numbers.bound.length ? ` · reads live data (${chosen.numbers.bound.join(", ")})` : ""}
          </li>
          <li className="ok">{passed} of {run.cands.length} candidates passed; the rest were discarded</li>
        </ul>
      ) : (
        <ul className="checks">
          <li className="warn">Kept the original screen: 0 of {run.cands.length} candidates passed</li>
          {run.cands.map((c, i) => (
            <li key={i} className="muted">seed {c.seed}: {c.reasons.slice(0, 2).join("; ")}</li>
          ))}
        </ul>
      )}
      {run.recording && (
        <button className="linkish" onClick={() => download(`${run.region.target}-${Date.now()}.json`, run.recording)}>
          Save recording
        </button>
      )}
    </div>
  );
}

/** "rewrote flowsChart" -> "a rewritten copy of flowsChart", for the Checks panel. */
function describeDrop(d: string): string {
  const [kind, name] = d.split(" ");
  if (kind === "rewrote") return `a rewritten copy of locked ${name}`;
  if (kind === "restated") return `a copy of locked ${name}`;
  if (kind === "second") return `a second ${name}`;
  return `unused ${name}`;
}

/** Short reason for a rejected candidate's badge: the most telling failure, not the first listed. */
function shortReason(c: Cand): string {
  const has = (re: RegExp) => c.reasons.some((r) => re.test(r));
  if (has(/^changed bytes/)) return "touched locked code";
  if (has(/^no change/)) return "no change";
  if (has(/^JavaScript/)) return "not OpenUI Lang";
  if (has(/^hardcoded/)) return "hardcoded data";
  if (has(/^invented/)) return "invented a number";
  if (has(/^(redefines|defines)/)) return "clobbers a name";
  if (has(/undefined/)) return "reads a missing name";
  if (has(/type-mismatch|null-required/)) return "wrong arguments";
  return "invalid";
}

function DataPanel({ rows, setRows }: { rows: Row[]; setRows: (r: Row[]) => void }) {
  return (
    <div className="panel">
      <h3>App data <span className="muted">get_treasury · edit a value, no model call</span></h3>
      <table className="data">
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.asset}>
              <td>{r.asset}</td>
              <td>{r.chain}</td>
              <td>
                <input
                  type="number"
                  value={r.value}
                  onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, value: Number(e.target.value) } : x)))}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The same edit through OpenUI's own editMode on a chat model: the model writes a patch and
 * mergeStatements merges it by name. guardPatch then holds every statement outside the selection
 * locked, exactly as the OUI-1 path does, so the two engines are judged by the same rules.
 */
function Compare({ run, rows }: { run: Run; rows: Row[] }) {
  const [model, setModel] = useState(CHAT_MODELS[0]);
  const [res, setRes] = useState<(ChatReply & { guard: GuardResult | null }) | null>(null);
  const [busy, setBusy] = useState(false);
  const original = run.region.prefix + run.region.region + run.region.suffix;
  const go = async () => {
    setBusy(true);
    try {
      const r = await chatEdit(model, original, run.region.target, run.change);
      const guard = r.ok && r.text ? guardPatch(original, r.text, { owns: run.region.names, instruction: run.change }) : null;
      setRes({ ...r, guard });
    } catch (e) {
      setRes({ ok: false, model, text: "", secs: 0, cost: 0, error: String((e as Error).message), guard: null });
    } finally {
      setBusy(false);
    }
  };
  const picker = (
    <div className="row">
      <select value={model} onChange={(e) => setModel(e.target.value)} disabled={busy}>
        {CHAT_MODELS.map((m) => (
          <option key={m} value={m}>{m.split("/")[1]}</option>
        ))}
      </select>
      <button className="ghost" disabled={busy} onClick={go}>{busy ? "Waiting for the patch…" : res ? "Run again" : "Run this edit in editMode"}</button>
    </div>
  );
  if (!res) {
    return (
      <div className="panel compare-panel">
        <h3>Compare <span className="muted">the same edit, OpenUI editMode on a chat model</span></h3>
        {picker}
      </div>
    );
  }
  const g = res.guard;
  if (!res.ok || !g) return <div className="panel compare-panel"><h3>Compare</h3>{picker}<p className="bad-text">{res.error ?? "empty reply"}</p></div>;
  return (
    <div className="panel compare-panel">
      <h3>Compare <span className="muted">{res.model.split("/")[1]} · editMode patch · {res.secs.toFixed(1)}s</span></h3>
      {picker}
      <pre className="src patch">{g.kept || res.text.trim()}</pre>
      <ul className="checks">
        <li className={g.clobbers.length ? "warn" : "ok"}>
          {g.clobbers.length ? `Patch rewrote locked ${g.clobbers.join(", ")}; the guard dropped it` : "Patch stayed inside the selection"}
        </li>
        {g.rawOutsideChanged.length > 0 && <li className="warn">An unguarded merge would have changed {g.rawOutsideChanged.join(", ")}</li>}
        {g.unchanged.length > 0 && <li className="muted">Restated unchanged: {g.unchanged.join(", ")} (dropped)</li>}
        <li className={g.ok ? "ok" : "warn"}>{g.ok ? "Every check passes" : g.violations.slice(0, 2).join("; ")}</li>
      </ul>
      <div className="cand compare"><div className="mini"><Screen source={g.ok ? g.merged : original} rows={rows} /></div></div>
    </div>
  );
}
