// Writes the failure catalog: one JSON line per model output, with the current verdict.
//   ../catalog/oui1-inpaint.jsonl   OUI-1 candidates from ../out-cli (judge + tidyRegion)
//   ../catalog/chat-editmode.jsonl  chat editMode patches from ../out-editmode (guardPatch)
// Usage (from web/): npx tsx ../tools/catalog.mts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { initialSource } from "../web/src/lib/data.ts";
import { regionFor } from "../web/src/lib/program.ts";
import { judge } from "../web/src/lib/checks.ts";
import { guardPatch } from "../web/src/lib/guard.ts";

/** A short label per failure kind, for grouping. */
function kinds(reasons: string[]): string[] {
  const k = new Set<string>();
  for (const r of reasons) {
    if (/^no change/.test(r)) k.add("copied the original");
    else if (/^stray line/.test(r)) k.add("stray non-statement line");
    else if (/does not return/.test(r)) k.add("reads a field the tool does not return");
    else if (/^(redefines|rewrites locked|changed locked)/.test(r)) k.add("rewrites locked code");
    else if (/twice/.test(r)) k.add("defines a name twice");
    else if (/undefined/.test(r)) k.add("reads an undefined name");
    else if (/JavaScript/.test(r)) k.add("JavaScript instead of OpenUI Lang");
    else if (/hardcoded/.test(r)) k.add("hardcoded data labels");
    else if (/^invented/.test(r)) k.add("invented number");
    else if (/type-mismatch|null-required|missing-required|excess-args|prop/.test(r)) k.add("wrong component arguments");
    else if (/comment/.test(r)) k.add("comment left in output");
    else if (/orphan/.test(r)) k.add("orphan statement");
    else k.add("other");
  }
  return [...k];
}

mkdirSync("../catalog", { recursive: true });
const oui: string[] = [];
for (const f of readdirSync("../out-cli").filter((x) => x.endsWith(".json")).sort()) {
  const d = JSON.parse(readFileSync(`../out-cli/${f}`, "utf8"));
  const r = regionFor(initialSource, d.target)!;
  for (const c of d.results) {
    const v = judge(r, c, d.change);
    oui.push(
      JSON.stringify({
        engine: "oui-1 inpaint",
        file: f,
        target: d.target,
        change: d.change,
        brief: d.ref ? "with old code" : "plain",
        seed: d.seed ?? 0,
        candidate: c.seed,
        output: c.region,
        pass: v.ok,
        tidied: v.dropped,
        reasons: v.reasons,
        kinds: v.ok ? [] : kinds(v.reasons),
      }),
    );
  }
}
const chat: string[] = [];
for (const f of readdirSync("../out-editmode").filter((x) => x.endsWith(".json")).sort()) {
  const d = JSON.parse(readFileSync(`../out-editmode/${f}`, "utf8"));
  const r = regionFor(initialSource, d.target)!;
  const g = d.ok && d.text ? guardPatch(initialSource, d.text, { owns: r.names, instruction: d.change }) : null;
  chat.push(
    JSON.stringify({
      engine: "chat editMode",
      model: d.model,
      file: f,
      target: d.target,
      change: d.change,
      brief: d.brief ?? "default",
      output: d.text,
      secs: d.secs,
      pass: g?.ok ?? false,
      rewroteLocked: g?.clobbers ?? [],
      reasons: g?.violations ?? [d.error ?? "empty reply"],
      kinds: g?.ok ? (g.clobbers.length ? ["rewrites locked code (dropped by the guard)"] : []) : kinds(g?.violations ?? ["other"]),
    }),
  );
}
writeFileSync("../catalog/oui1-inpaint.jsonl", oui.join("\n") + "\n");
writeFileSync("../catalog/chat-editmode.jsonl", chat.join("\n") + "\n");

for (const [name, lines] of [["oui1-inpaint", oui], ["chat-editmode", chat]] as const) {
  const rows = lines.map((l) => JSON.parse(l));
  const tally = new Map<string, number>();
  for (const x of rows) for (const k of x.kinds) tally.set(k, (tally.get(k) ?? 0) + 1);
  console.log(`${name}: ${rows.filter((x) => x.pass).length}/${rows.length} pass; ${[...tally].map(([k, n]) => `${k} ${n}`).join(", ") || "no failures"}`);
}
