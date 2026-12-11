// Measures OpenUI editMode patches from chat models (through Orbio) against guardPatch:
// how often a patch rewrites locked statements, and how often the guarded result passes.
// Usage (from web/): npx tsx ../tools/editmode_eval.mts [n=4] [model,model,...] [edit index,...]
// Needs ORBIO_API_KEY in ../.env. Raw replies land in ../out-editmode/, one JSON per call.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { initialSource } from "../web/src/lib/data.ts";
import { regionFor } from "../web/src/lib/program.ts";
import { editModeMessages } from "../web/src/lib/prompt.ts";
import { guardPatch } from "../web/src/lib/guard.ts";
import { EDITS } from "./edits.mts";


const MODELS = ["openai/gpt-6.2-sol", "z-ai/glm-5.4", "google/gemini-4-neon"];

const key = readFileSync("../.env", "utf8").match(/^ORBIO_API_KEY=(.+)$/m)?.[1]?.trim();
if (!key) throw new Error("ORBIO_API_KEY missing in ../.env");
const n = Number(process.argv[2] ?? 4);
const models = process.argv[3] ? process.argv[3].split(",") : MODELS;
const editIdx = process.argv[4] ? process.argv[4].split(",").map(Number) : EDITS.map((_, i) => i);
// BRIEF=plain drops the "do not restate" line, matching the brief OUI-1 had in the out-cli runs.
const plain = process.env.BRIEF === "plain";
function messages(target: string, change: string) {
  const m = editModeMessages(initialSource, target, change);
  if (plain) m[3].content = m[3].content.split("\n").filter((l) => !l.startsWith("Write only the statements")).join("\n");
  return m;
}

async function call(model: string, target: string, change: string) {
  const t = Date.now();
  const r = await fetch("https://api.orbio.so/api/v1/chat/completions", {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
    body: JSON.stringify({ model, max_tokens: 8000, reasoning: { effort: "low" }, messages: messages(target, change) }),
  });
  const j: any = await r.json().catch(() => ({}));
  return {
    ok: r.ok,
    text: String(j?.choices?.[0]?.message?.content ?? ""),
    finish: j?.choices?.[0]?.finish_reason,
    cost: Number(j?.usage?.cost ?? 0),
    secs: (Date.now() - t) / 1000,
    error: r.ok ? undefined : JSON.stringify(j).slice(0, 300),
  };
}

const jobs: { model: string; target: string; change: string; i: number }[] = [];
for (const model of models) for (const e of editIdx) for (let i = 0; i < n; i++) jobs.push({ model, target: EDITS[e][0], change: EDITS[e][1], i });

mkdirSync("../out-editmode", { recursive: true });
const rows: any[] = [];
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++];
    const res = await call(job.model, job.target, job.change);
    const r = regionFor(initialSource, job.target)!;
    const g = res.ok && res.text ? guardPatch(initialSource, res.text, { owns: r.names, instruction: job.change }) : null;
    const row = {
      ...job,
      brief: plain ? "plain" : "default",
      ...res,
      guardOk: g?.ok ?? false,
      clobbers: g?.clobbers ?? [],
      unchanged: g?.unchanged ?? [],
      rawOutsideChanged: g?.rawOutsideChanged ?? [],
      violations: g?.violations ?? [res.error ?? `empty reply (${res.finish})`],
    };
    rows.push(row);
    writeFileSync(`../out-editmode/${job.model.split("/")[1]}-${job.target}-${Date.now()}-${job.i}.json`, JSON.stringify(row, null, 1));
    console.log(`${job.model.split("/")[1]} ${job.target} "${job.change}" #${job.i}: ${row.guardOk ? "PASS" : "FAIL"} ${res.secs.toFixed(1)}s $${res.cost.toFixed(4)} clobbers=[${row.clobbers}] rawOutside=[${row.rawOutsideChanged}] ${row.guardOk ? "" : row.violations.slice(0, 2).join("; ")}`);
  }
}
await Promise.all(Array.from({ length: 6 }, worker));

console.log("\nmodel | edit | guarded pass | patches that rewrote locked code | raw merge changed locked code | median s");
for (const model of models) {
  for (const e of editIdx) {
    const rs = rows.filter((x) => x.model === model && x.target === EDITS[e][0] && x.change === EDITS[e][1]);
    const secs = rs.map((x) => x.secs).sort((a, b) => a - b);
    console.log(`${model.split("/")[1]} | ${EDITS[e][0]}: ${EDITS[e][1]} | ${rs.filter((x) => x.guardOk).length}/${rs.length} | ${rs.filter((x) => x.clobbers.length).length}/${rs.length} | ${rs.filter((x) => x.rawOutsideChanged.length).length}/${rs.length} | ${secs[Math.floor(secs.length / 2)]?.toFixed(1)}`);
  }
}
console.log(`total cost $${rows.reduce((s, x) => s + x.cost, 0).toFixed(4)}`);
