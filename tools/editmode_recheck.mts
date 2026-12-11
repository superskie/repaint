// Re-judges every saved editMode reply in ../out-editmode (top level, not dry/) with the current
// guardPatch, no API calls. Usage (from web/): npx tsx ../tools/editmode_recheck.mts [-v]
import { readdirSync, readFileSync } from "node:fs";
import { initialSource } from "../web/src/lib/data.ts";
import { regionFor } from "../web/src/lib/program.ts";
import { guardPatch } from "../web/src/lib/guard.ts";

const verbose = process.argv.includes("-v");
const agg = new Map<string, { pass: number; total: number; clob: number; raw: number; secs: number[]; atLeastOne: boolean }>();
for (const f of readdirSync("../out-editmode").filter((x) => x.endsWith(".json")).sort()) {
  const d = JSON.parse(readFileSync(`../out-editmode/${f}`, "utf8"));
  const r = regionFor(initialSource, d.target)!;
  const g = d.ok && d.text ? guardPatch(initialSource, d.text, { owns: r.names, instruction: d.change }) : null;
  const key = `${d.model.split("/")[1]}${d.brief === "plain" ? " [plain brief]" : ""} | ${d.target}: ${d.change}`;
  const a = agg.get(key) ?? { pass: 0, total: 0, clob: 0, raw: 0, secs: [], atLeastOne: false };
  a.total++;
  if (g?.ok) a.pass++;
  if (g?.clobbers.length) a.clob++;
  if (g?.rawOutsideChanged.length) a.raw++;
  a.secs.push(d.secs);
  a.atLeastOne ||= !!g?.ok;
  agg.set(key, a);
  if (verbose || !g?.ok) {
    console.log(`${f}: ${g?.ok ? "PASS" : "FAIL"} ${g ? g.violations.slice(0, 3).join("; ") : d.error ?? "empty"}${g?.clobbers.length ? ` clobbers=[${g.clobbers}]` : ""}`);
    console.log("  " + String(d.text).trim().replace(/\n/g, "\n  "));
  }
}
console.log("\nmodel | edit | guarded pass | rewrote locked | raw merge changed locked | median s");
for (const [k, a] of agg) {
  const s = a.secs.sort((x, y) => x - y)[Math.floor(a.secs.length / 2)];
  console.log(`${k} | ${a.pass}/${a.total} | ${a.clob}/${a.total} | ${a.raw}/${a.total} | ${s.toFixed(1)}`);
}
