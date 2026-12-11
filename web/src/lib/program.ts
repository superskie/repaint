// Line-level view of an OpenUI Lang program: statements, references, and the repaint region.

export interface Stmt {
  name: string;
  line: number;
  rhs: string;
  isData: boolean; // Query / Mutation / $state: never repainted
  refs: string[];
}

const STMT = /^\s*(\$?[A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
const KEYWORDS = new Set(["true", "false", "null"]);

/** Removes string literals so identifiers inside text are not read as references. */
function stripStrings(s: string): string {
  return s.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'(?:[^'\\]|\\.)*'/g, "''");
}

export function refsOf(rhs: string): string[] {
  const s = stripStrings(rhs);
  const out = new Set<string>();
  const re = /[A-Za-z_$@][A-Za-z0-9_]*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const w = m[0];
    const before = s[m.index - 1];
    const after = s.slice(m.index + w.length).match(/^\s*(.)/)?.[1];
    if (before === "." || w[0] === "@" || /^[A-Z]/.test(w) || KEYWORDS.has(w)) continue;
    if (after === ":") continue; // object key
    out.add(w);
  }
  return [...out];
}

export function statements(src: string): Stmt[] {
  const out: Stmt[] = [];
  src.split("\n").forEach((text, line) => {
    const m = text.match(STMT);
    if (!m) return;
    const rhs = m[2];
    out.push({
      name: m[1],
      line,
      rhs,
      isData: /^(Query|Mutation)\s*\(/.test(rhs.trim()) || m[1].startsWith("$"),
      refs: refsOf(rhs),
    });
  });
  return out;
}

export interface Region {
  target: string;
  names: string[]; // statements inside the hole
  lines: [number, number]; // inclusive
  prefix: string;
  region: string;
  suffix: string;
  dataRefs: string[]; // Query statements the region reads
}

/**
 * The hole for repainting `id`: the target statement plus the statements only it uses, as one
 * contiguous run of lines starting at the target. Data statements always stay locked.
 */
export function regionFor(src: string, id: string): Region | null {
  const target = id.split(".")[0];
  const stmts = statements(src);
  const byName = new Map(stmts.map((s) => [s.name, s]));
  const t = byName.get(target);
  if (!t || t.name === "root" || t.isData) return null;

  const referrers = new Map<string, Set<string>>();
  for (const s of stmts) for (const r of s.refs) (referrers.get(r) ?? referrers.set(r, new Set()).get(r)!).add(s.name);

  const subtree = new Set([t.name]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of [...subtree]) {
      for (const r of byName.get(name)?.refs ?? []) {
        const c = byName.get(r);
        if (!c || c.isData || subtree.has(r) || r === "root") continue;
        if ([...(referrers.get(r) ?? [])].every((p) => subtree.has(p))) {
          subtree.add(r);
          grew = true;
        }
      }
    }
  }

  const lines = src.split("\n");
  const lineOf = new Map(stmts.map((s) => [s.line, s.name]));
  let end = t.line;
  while (end + 1 < lines.length) {
    const n = lineOf.get(end + 1);
    if (n && subtree.has(n)) end++;
    else break;
  }
  const names = stmts.filter((s) => s.line >= t.line && s.line <= end).map((s) => s.name);
  const dataRefs = new Set<string>();
  for (const n of names) for (const r of byName.get(n)!.refs) if (byName.get(r)?.isData) dataRefs.add(r);

  const prefix = lines.slice(0, t.line).map((l) => l + "\n").join("");
  const region = lines.slice(t.line, end + 1).join("\n") + (end + 1 < lines.length ? "\n" : "");
  const suffix = lines.slice(end + 1).join("\n");
  return { target: t.name, names, lines: [t.line, end], prefix, region, suffix, dataRefs: [...dataRefs] };
}
