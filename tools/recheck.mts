// Re-judges every saved CLI candidate in ../out-cli with the current checks (no GPU needed).
// Usage (from web/): npx tsx ../tools/recheck.mts [-v]
import { readdirSync, readFileSync } from "node:fs";
import { initialSource } from "../web/src/lib/data.ts";
import { regionFor } from "../web/src/lib/program.ts";
import { judge } from "../web/src/lib/checks.ts";

const verbose = process.argv.includes("-v");
// --seeded: only runs from eval_matrix / the seeded CLI (each with its own seed), not the early seed-0 runs.
const seeded = process.argv.includes("--seeded");
const byEdit = new Map<string, { pass: number; total: number; was: number; batches: number; batchesOk: number }>();
for (const f of readdirSync("../out-cli").filter((x) => x.endsWith(".json")).sort()) {
  const d = JSON.parse(readFileSync(`../out-cli/${f}`, "utf8"));
  if (seeded && !d.seed) continue;
  const r = regionFor(initialSource, d.target)!;
  const key = `${d.target}: ${d.change}${d.ref ? " [ref]" : ""}`;
  const agg = byEdit.get(key) ?? { pass: 0, total: 0, was: 0, batches: 0, batchesOk: 0 };
  agg.batches++;
  let any = false;
  for (const c of d.results) {
    const v = judge(r, c, d.change);
    agg.total++;
    if (v.ok) (agg.pass++, (any = true));
    if (c.ok) agg.was++;
    if (verbose || v.ok !== c.ok) {
      console.log(`${f} seed ${c.seed}: ${c.ok ? "PASS" : "FAIL"} -> ${v.ok ? "PASS" : "FAIL"} ${v.dropped.length ? "[dropped " + v.dropped.join(", ") + "] " : ""}${v.reasons.slice(0, 3).join("; ")}`);
      console.log("  " + v.region.trim().replace(/\n/g, "\n  "));
    }
  }
  if (any) agg.batchesOk++;
  byEdit.set(key, agg);
}
console.log("\nedit | at save time | now | batches with >= 1 pass");
for (const [k, a] of byEdit) console.log(`${k} | ${a.was}/${a.total} | ${a.pass}/${a.total} | ${a.batchesOk}/${a.batches}`);
