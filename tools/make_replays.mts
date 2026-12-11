// Copies recorded OUI-1 runs from ../out-cli into ../web/public/replays (plus index.json) so the
// app can play them back when no GPU is up. Only runs that carry a `recording` (saved by
// lib_repaint.mts) qualify; nothing is synthesized. Pass rates in the index are re-judged now.
// Usage (from web/): npx tsx ../tools/make_replays.mts [auto|plain|ref|all] [max per edit=3]
// auto (default) keeps, per edit, the brief variant the app itself uses (briefWithOldCode).
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { regionFor } from "../web/src/lib/program.ts";
import { judge } from "../web/src/lib/checks.ts";
import { hashSource, type Recording, type ReplayIndexEntry } from "../web/src/lib/replay.ts";
import { briefWithOldCode } from "../web/src/lib/prompt.ts";

const variant = process.argv[2] ?? "auto";
const maxPerEdit = Number(process.argv[3] ?? 3);
const dir = "../web/public/replays";
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const index: ReplayIndexEntry[] = [];
const perEdit = new Map<string, number>();
for (const f of readdirSync("../out-cli").filter((x) => x.endsWith(".json")).sort().reverse()) {
  const d = JSON.parse(readFileSync(`../out-cli/${f}`, "utf8"));
  const rec: Recording | undefined = d.recording;
  if (!rec) continue;
  const wantRef = variant === "auto" ? briefWithOldCode(rec.change) : variant === "ref";
  if (variant !== "all" && wantRef !== !!d.ref) continue;
  const key = `${rec.target}|${rec.change}`;
  if ((perEdit.get(key) ?? 0) >= maxPerEdit) continue;
  perEdit.set(key, (perEdit.get(key) ?? 0) + 1);
  const r = regionFor(rec.source, rec.target)!;
  const done = rec.events.find((e) => e.event === "done")?.data;
  const passed = done ? done.candidates.filter((c: any) => judge(r, c, rec.change).ok).length : 0;
  const file = `${rec.target}-${slug(rec.change)}-s${rec.seed}${d.ref ? "-ref" : ""}.json`;
  writeFileSync(`${dir}/${file}`, JSON.stringify(rec));
  index.push({ file, target: rec.target, change: rec.change, sourceHash: hashSource(rec.source), gpu: rec.gpu, date: rec.date, passed, n: rec.n });
  console.log(`${file}: ${passed}/${rec.n} pass, ${rec.events.length} events`);
}
writeFileSync(`${dir}/index.json`, JSON.stringify(index, null, 1));
console.log(`${index.length} recordings -> ${dir}`);
