// The GPU-session eval: every edit x R runs x brief variant, each run with its own seed, so pass
// rates share one denominator. Saves each run to ../out-cli (recheck.mts and make_replays.mts read
// them) and prints per-candidate pass rate, per-edit success (>= 1 passing candidate in a batch),
// distinct passing choices per batch, and batch time.
// Usage (from web/): npx tsx ../tools/eval_matrix.mts [runs=5] [variants=plain,ref] [edit index,...]
import { mkdirSync, writeFileSync } from "node:fs";
import { runRepaint } from "./lib_repaint.mts";
import { EDITS } from "./edits.mts";

const runs = Number(process.argv[2] ?? 5);
const variants = (process.argv[3] ?? "plain,ref").split(",");
const editIdx = process.argv[4] ? process.argv[4].split(",").map(Number) : EDITS.map((_, i) => i);
mkdirSync("../out-cli", { recursive: true });

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const rows: { edit: string; variant: string; pass: number; n: number; distinct: number; secs: number }[] = [];
for (const e of editIdx) {
  const [target, change] = EDITS[e];
  for (const variant of variants) {
    for (let k = 0; k < runs; k++) {
      const seed = 1000 * (e + 1) + k; // distinct, reproducible seeds per edit and run
      const ref = variant === "ref";
      try {
        const out = await runRepaint({ target, change, seed, ref });
        const passing = out.results.filter((c: any) => c.ok);
        const distinct = new Set(passing.map((c: any) => norm(c.tidied))).size;
        rows.push({ edit: `${target}: ${change}`, variant, pass: passing.length, n: out.results.length, distinct, secs: out.done.secs });
        writeFileSync(
          `../out-cli/${target}${ref ? "-ref" : ""}-${Date.now()}.json`,
          JSON.stringify({ target, change, ref, seed, secs: out.done.secs, wall: out.wall, results: out.results, recording: out.recording }),
        );
        console.log(`${target} "${change}" ${variant} seed ${seed}: ${passing.length}/${out.results.length} pass, ${distinct} distinct, ${out.done.secs}s`);
      } catch (err) {
        console.log(`${target} "${change}" ${variant} seed ${seed}: ERROR ${(err as Error).message}`);
      }
    }
  }
}

console.log("\nedit | brief | candidates passing | batches with >= 1 pass | median distinct passing | median batch s");
const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
for (const e of editIdx) {
  for (const variant of variants) {
    const rs = rows.filter((r) => r.edit === `${EDITS[e][0]}: ${EDITS[e][1]}` && r.variant === variant);
    if (!rs.length) continue;
    const pass = rs.reduce((s, r) => s + r.pass, 0);
    const n = rs.reduce((s, r) => s + r.n, 0);
    console.log(`${rs[0].edit} | ${variant} | ${pass}/${n} | ${rs.filter((r) => r.pass > 0).length}/${rs.length} | ${med(rs.map((r) => r.distinct))} | ${med(rs.map((r) => r.secs)).toFixed(1)}`);
  }
}
