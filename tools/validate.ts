// Validates OpenUI Lang outputs with the bench's pinned lang-core parser.
// Usage: node tools/validate.ts <bench-dir> <file.txt> [more files...]
// Prints one JSON line per file: renderable, statement count, errors.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";

const [benchDir, ...files] = process.argv.slice(2);
const bench = resolve(benchDir);
const require = createRequire(join(bench, "package.json"));
const core = require("@openuidev/lang-core");
const { LIBRARY } = await import(pathToFileURL(join(bench, "protocols/openui/catalog.ts")).href);
const parser = core.createParser(LIBRARY.toJSONSchema());

for (const f of files) {
  const text = readFileSync(f, "utf8");
  const out: any = { file: f, renderable: false, statements: 0, errs: [] as string[] };
  try {
    const r = parser.parse(text);
    out.renderable = Boolean(r.root);
    out.statements = text.split("\n").filter((l) => /^\s*\w+\s*=/.test(l)).length;
    for (const u of r.meta?.unresolved ?? []) out.errs.push(`dangling:${u}`);
    for (const o of r.meta?.orphaned ?? []) out.errs.push(`orphan:${o}`);
    for (const e of r.meta?.errors ?? []) out.errs.push(`schema:${String(e?.message ?? JSON.stringify(e)).slice(0, 90)}`);
  } catch (e: any) {
    out.errs.push(`malformed:${String(e?.message).slice(0, 90)}`);
  }
  console.log(JSON.stringify(out));
}
