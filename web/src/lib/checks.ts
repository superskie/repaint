// Gates a candidate must pass before it may replace the screen.
import { createParser } from "@openuidev/lang-core";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import { flows, initialRows, toolSpecs } from "./data";
import { statements, type Region } from "./program";

const schema = openuiLibrary.toJSONSchema() as any;
const parser = createParser(schema, "Stack");

/** Positional parameter names per component, in call order (schema property order). */
const PARAMS: Record<string, string[]> = Object.fromEntries(
  Object.entries(schema.$defs ?? {}).map(([k, v]: [string, any]) => [k, Object.keys(v?.properties ?? {})]),
);
/** Scalar number props that size or space things; a literal there is layout, not data. */
const LAYOUT_PROPS = new Set(["height", "width", "gap", "rows", "imageSize", "step"]);

/** Every string value the app's Query tools return: a literal with one of these was copied from data. */
const DATA_LABELS = new Set<string>([...initialRows.flatMap((r) => [r.asset, r.chain]), ...flows.week]);
/** Short all-caps literals that are units or common words, not tickers. */
const LABEL_OK = new Set(["USD", "APY", "APR", "TVL", "PNL", "KPI", "ID", "OK"]);

export interface Validity {
  ok: boolean;
  errors: string[];
}

export function validate(src: string): Validity {
  const errors: string[] = [];
  try {
    const r = parser.parse(src);
    if (!r.root) errors.push("no root");
    for (const u of r.meta.unresolved) errors.push(`undefined: ${u}`);
    for (const o of r.meta.orphaned) errors.push(`orphan: ${o}`);
    for (const e of r.meta.errors) errors.push(`${(e as any).code ?? "prop"}: ${String((e as any).message ?? "").slice(0, 80)}`);
  } catch (e) {
    errors.push(`syntax: ${String((e as Error).message).slice(0, 80)}`);
  }
  if (/\/\/|(^|\n)\s*#/.test(stripStrings(src))) errors.push("comment left in output");
  return { ok: errors.length === 0, errors };
}

/** Blanks the inside of string literals, keeping length so indexes still line up with the input. */
function stripStrings(s: string): string {
  return s
    .replace(/"(?:[^"\\]|\\.)*"/g, (m) => '"' + " ".repeat(m.length - 2) + '"')
    .replace(/'(?:[^'\\]|\\.)*'/g, (m) => "'" + " ".repeat(m.length - 2) + "'");
}

function stringLiterals(s: string): string[] {
  return [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
}

/**
 * Blanks numeric literals that sit in a layout slot of a component call (for example the 6th
 * argument of BarChart, `height`), so they are not read as data values.
 */
export function maskLayoutArgs(text: string): string {
  const s = stripStrings(text);
  const out = text.split("");
  const stack: { comp: string | null; arg: number; start: number }[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(" || c === "[" || c === "{") {
      const comp = c === "(" ? (s.slice(0, i).match(/([A-Z][A-Za-z0-9]*)\s*$/)?.[1] ?? null) : null;
      stack.push({ comp, arg: 0, start: i + 1 });
    } else if (c === "," || c === ")" || c === "]" || c === "}") {
      const top = stack[stack.length - 1];
      if (top?.comp) {
        const name = PARAMS[top.comp]?.[top.arg];
        if (name && LAYOUT_PROPS.has(name) && /^\s*\d+(\.\d+)?\s*$/.test(s.slice(top.start, i))) {
          for (let j = top.start; j < i; j++) out[j] = " ";
        }
      }
      if (c !== ",") stack.pop();
      else if (top) {
        top.arg++;
        top.start = i + 1;
      }
    }
  }
  return out.join("");
}

/** Data-like numbers written as literals: has $, %, a separator or a decimal, or is 13 or more. */
export function dataNumbers(text: string): number[] {
  const out: number[] = [];
  const re = /(?<![A-Za-z0-9_.])([-+]?)(\$?)(\d[\d,]*(?:\.\d+)?)(%?)/g;
  const masked = maskLayoutArgs(text);
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    const raw = m[3];
    const n = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    const looksLikeData = m[2] === "$" || m[4] === "%" || raw.includes(",") || raw.includes(".") || n >= 13;
    if (looksLikeData) out.push(n);
  }
  return out;
}

export interface NumberCheck {
  ok: boolean;
  invented: number[];
  bound: string[]; // Query names the new region reads
}

/** A candidate may not show a data-like number that was not already on screen or in the request. */
export function checkNumbers(oldRegion: string, newRegion: string, instruction: string, fullSource: string): NumberCheck {
  const allowed = new Set([...dataNumbers(oldRegion), ...dataNumbers(instruction)]);
  const invented = [...new Set(dataNumbers(newRegion).filter((n) => !allowed.has(n)))];
  const dataNames = new Set(statements(fullSource).filter((s) => s.isData).map((s) => s.name));
  const bound = [...new Set(statements(newRegion).flatMap((s) => s.refs).filter((r) => dataNames.has(r)))];
  return { ok: invented.length === 0, invented, bound };
}

/** The first segment of `path` the tool's output schema lacks (arrays of objects pluck fields), or null. */
function missingField(tool: string, path: string[]): string | null {
  let node: any = toolSpecs.find((t) => t.name === tool)?.outputSchema;
  if (!node) return null;
  const walked: string[] = [];
  for (const key of path) {
    while (node?.type === "array") node = node.items;
    const next = node?.properties?.[key];
    walked.push(key);
    if (!next) return walked.join(".");
    node = next;
  }
  return null;
}

export interface ShapeCheck {
  ok: boolean;
  problems: string[];
}

/**
 * Structural rules for the repainted region that lang-core does not enforce:
 * - it may not define a name that is defined outside the region (the locked program owns it),
 *   nor define one name twice;
 * - every name it reads must exist (lang-core lets `flows.week` through when `flows` is undefined);
 * - no JavaScript (`=>`, `.map(`, `Math.round`): OpenUI Lang has no method calls or lambdas;
 * - no data labels as literals: asset/chain/week names belong to the Query result, and a list of
 *   string literals or a bare ticker the old region did not show is invented data.
 */
export function checkShape(region: Pick<Region, "prefix" | "region" | "suffix">, newRegion: string, instruction: string): ShapeCheck {
  const problems: string[] = [];
  const outsideNames = new Set(statements(region.prefix + "\n" + region.suffix).map((s) => s.name));
  const inside = statements(newRegion);
  const seen = new Set<string>();
  for (const s of inside) {
    if (outsideNames.has(s.name)) problems.push(`redefines ${s.name}`);
    else if (seen.has(s.name)) problems.push(`defines ${s.name} twice`);
    seen.add(s.name);
  }

  // @Each loop variables are declared as string literals ("item"), so in a region that uses
  // @Each any identifier-like literal may name a loop variable.
  const loopVars = /@Each\s*\(/.test(newRegion) ? stringLiterals(newRegion).filter((l) => /^[A-Za-z_]\w*$/.test(l)) : [];
  const known = new Set([...outsideNames, ...seen, ...loopVars]);
  for (const r of new Set(inside.flatMap((s) => s.refs))) if (!known.has(r)) problems.push(`reads undefined ${r}`);

  const code = stripStrings(newRegion);
  if (/=>|\.[A-Za-z_]\w*\s*\(|\bMath\.|\bnew\s+[A-Z]|`/.test(code)) problems.push("JavaScript expression");

  // Every non-blank line must be a statement: lang-core skips stray text (`type: null, "number")`)
  // and property assignments (`data.assetCount = ...`) without an error.
  const stray = newRegion.split("\n").filter((l) => l.trim() && !/^\s*\$?[A-Za-z_]\w*\s*=/.test(l));
  if (stray.length) problems.push(`stray line ${JSON.stringify(stray[0].trim().slice(0, 40))}`);

  // Fields read from a Query must exist in that tool's output schema (`data.assetName` renders empty).
  const queries = new Map<string, string>();
  for (const s of statements(region.prefix + "\n" + region.suffix + "\n" + newRegion)) {
    const m = s.rhs.match(/^\s*Query\(\s*"([^"]+)"/);
    if (m) queries.set(s.name, m[1]);
  }
  for (const m of code.matchAll(/(?<![\w.@])([a-z_]\w*)((?:\.[A-Za-z_]\w*)+)/g)) {
    const tool = queries.get(m[1]);
    if (!tool) continue;
    const bad = missingField(tool, m[2].slice(1).split("."));
    if (bad) problems.push(`reads ${m[1]}.${bad}, which ${tool} does not return`);
  }

  const oldLits = new Set(stringLiterals(region.region));
  const asked = instruction.toLowerCase();
  const labels = new Set<string>();
  for (const lit of stringLiterals(newRegion)) {
    const t = lit.trim();
    if (!t || oldLits.has(lit) || asked.includes(t.toLowerCase())) continue;
    if (DATA_LABELS.has(t) || (/^[A-Z][A-Z0-9]{1,5}$/.test(t) && !LABEL_OK.has(t))) labels.add(t);
  }
  if (labels.size) problems.push(`hardcoded labels ${[...labels].slice(0, 4).join(", ")}`);
  if (/\[\s*"\s*"\s*(,\s*"\s*"\s*)+\]/.test(code.replace(/"[^"]*"/g, '""'))) problems.push("hardcoded list of strings");

  return { ok: problems.length === 0, problems: [...new Set(problems)] };
}

export function outsideIdentical(prefix: string, suffix: string, candidate: string): boolean {
  return candidate.startsWith(prefix) && candidate.endsWith(suffix) && candidate.length >= prefix.length + suffix.length;
}

type RegionLike = Pick<Region, "prefix" | "region" | "suffix">;

/**
 * Deterministic cleanup of a repainted region before it is judged. OUI-1 often spends the slack
 * tokens after the hole restating statements the locked program already owns (`data = Query(...)`,
 * `flowsCard = ...`). Those lines can only shadow the locked version, so they are dropped, and so
 * is any statement in the region that nothing reaches any more. Text outside the region is never
 * touched. Returns the new region and a note per dropped line.
 */
export function tidyRegion(region: RegionLike, newRegion: string): { region: string; dropped: string[] } {
  const target = statements(region.region)[0]?.name;
  const outside = statements(region.prefix + "\n" + region.suffix);
  const outsideNames = new Set(outside.map((s) => s.name));
  const lines = newRegion.split("\n");
  const inside = statements(newRegion);
  const dropped: string[] = [];
  const drop = new Set<number>();
  const seen = new Set<string>();
  for (const s of inside) {
    if (s.name === target && seen.has(s.name)) {
      drop.add(s.line);
      dropped.push(`second ${s.name}`);
    } else if (s.name !== target && outsideNames.has(s.name)) {
      drop.add(s.line);
      const same = outside.find((o) => o.name === s.name)?.rhs.replace(/\s+/g, " ").trim() === s.rhs.replace(/\s+/g, " ").trim();
      dropped.push(`${same ? "restated" : "rewrote"} ${s.name}`);
    }
    seen.add(s.name);
  }
  // Keep what the target reaches, plus anything the locked program still reads.
  const kept = inside.filter((s) => !drop.has(s.line));
  const byName = new Map(kept.map((s) => [s.name, s]));
  const reach = new Set<string>(outside.flatMap((s) => s.refs).filter((r) => byName.has(r)));
  if (target) reach.add(target);
  const queue = [...reach];
  while (queue.length) for (const r of byName.get(queue.pop()!)?.refs ?? []) if (byName.has(r) && !reach.has(r)) (reach.add(r), queue.push(r));
  for (const s of kept) {
    if (!reach.has(s.name)) {
      drop.add(s.line);
      dropped.push(`unused ${s.name}`);
    }
  }
  if (!drop.size) return { region: newRegion, dropped };
  return { region: lines.filter((_, i) => !drop.has(i)).join("\n"), dropped };
}

export interface Verdict {
  ok: boolean;
  source: string; // the program to show: the candidate after tidyRegion
  region: string;
  dropped: string[]; // lines tidyRegion removed
  validity: Validity;
  numbers: NumberCheck;
  shape: ShapeCheck;
  identical: boolean;
  reasons: string[]; // why it failed, most important first
}

function judgeRaw(region: RegionLike, cand: { source: string; region: string }, instruction: string, dropped: string[]): Verdict {
  const validity = validate(cand.source);
  const numbers = checkNumbers(region.region, cand.region, instruction, cand.source);
  const shape = checkShape(region, cand.region, instruction);
  const identical = outsideIdentical(region.prefix, region.suffix, cand.source);
  const same = cand.region.replace(/\s+/g, " ").trim() === region.region.replace(/\s+/g, " ").trim();
  const reasons = [
    ...(cand.region.trim() ? [] : ["empty region"]),
    ...(same ? ["no change: same as the original"] : []),
    ...(identical ? [] : ["changed bytes outside the selection"]),
    ...shape.problems,
    ...validity.errors,
    ...numbers.invented.map((n) => `invented ${n}`),
  ];
  return { ok: reasons.length === 0, source: cand.source, region: cand.region, dropped, validity, numbers, shape, identical, reasons };
}

/** Every gate in one place; the web app and the CLI both use this. Tidies first, then judges. */
export function judge(region: RegionLike, cand: { source: string; region: string }, instruction: string): Verdict {
  if (!outsideIdentical(region.prefix, region.suffix, cand.source)) return judgeRaw(region, cand, instruction, []);
  const t = tidyRegion(region, cand.region);
  if (!t.dropped.length) return judgeRaw(region, cand, instruction, []);
  return judgeRaw(region, { source: region.prefix + t.region + region.suffix, region: t.region }, instruction, t.dropped);
}
