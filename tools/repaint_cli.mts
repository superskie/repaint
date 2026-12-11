// Runs one repaint against the OUI-1 server and applies the same checks as the web app.
// Usage (from web/): npx tsx ../tools/repaint_cli.mts <target> "<change>" [n] [slack] [seed]
// Env: OUI_URL (default http://127.0.0.1:8000), REF=1 to show the hole's current code in the brief.
// Writes ../out-cli/<target>[-ref]-<ts>.json with the raw candidates, verdicts and the recording.
import { mkdirSync, writeFileSync } from "node:fs";
import { runRepaint } from "./lib_repaint.mts";

const [target, change, n = "4", slack = "16", seed = "0"] = process.argv.slice(2);
const ref = process.env.REF === "1";
const out = await runRepaint({ target, change, n: Number(n), slack: Number(slack), seed: Number(seed), ref });
console.log(`target=${target} seed=${seed} ref=${ref} region=${JSON.stringify(out.region.region.trim())}`);
console.log(`server ${out.done.secs}s, wall ${out.wall.toFixed(1)}s, drafts ${out.drafts}`);
for (const c of out.results) {
  const tidy = c.dropped.length ? ` [dropped ${c.dropped.join(", ")}]` : "";
  console.log(`--- seed ${c.seed}: ${c.ok ? "PASS" : "FAIL"} kept=${c.kept}/${c.pinned} bound=${c.bound.join(",")}${tidy} ${c.reasons.slice(0, 3).join("; ")}`);
  console.log(c.region.trim());
}
mkdirSync("../out-cli", { recursive: true });
writeFileSync(
  `../out-cli/${target}${ref ? "-ref" : ""}-${Date.now()}.json`,
  JSON.stringify({ target, change, ref, seed: Number(seed), secs: out.done.secs, wall: out.wall, results: out.results, recording: out.recording }),
);
console.log(`PASSED ${out.results.filter((x: any) => x.ok).length}/${out.results.length}`);
