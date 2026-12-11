// guardPatch: a scope guard for OpenUI edit-mode patches, whatever model wrote them.
//
// OpenUI's editMode has a model write only the statements that changed, and mergeStatements
// merges them by name: same name = replace. The merge trusts the patch, so a patch that also
// writes `data = Query(...)` or a sibling component replaces the real one. guardPatch takes the
// set of names the edit owns (the component the user pointed at and the statements only it uses)
// and holds everything else locked:
// - a locked statement restated unchanged is dropped (harmless noise);
// - a locked statement restated with changes is a clobber: dropped and reported (mode "strip",
//   the default) or the whole patch is rejected (mode "reject");
// - the owned part is then checked like a Repaint candidate (lang-core validity after the merge,
//   undefined reads, JavaScript, hardcoded data labels, invented numbers).
import { mergeStatements } from "@openuidev/lang-core";
import { checkNumbers, checkShape, validate, type NumberCheck, type ShapeCheck, type Validity } from "./checks";
import { statements } from "./program";

export interface GuardOptions {
  owns: string[]; // names the edit may (re)define; any name not in `prev` is new and also allowed
  instruction?: string; // the user's request: numbers and labels it mentions are allowed
  mode?: "strip" | "reject";
}

export interface GuardResult {
  ok: boolean;
  merged: string; // prev with the guarded patch merged in (what to render)
  rawMerged: string; // prev with the unguarded patch merged in (what editMode would render)
  kept: string; // the patch after dropping locked statements
  unchanged: string[]; // locked statements restated word for word (dropped)
  clobbers: string[]; // locked statements the patch rewrote (dropped, or the reason for rejection)
  rawOutsideChanged: string[]; // locked statements the unguarded merge changed or removed
  validity: Validity;
  shape: ShapeCheck;
  numbers: NumberCheck;
  violations: string[];
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Locked statements whose text differs between two programs, or that the merge removed. */
export function lockedChanges(prev: string, next: string, owns: Set<string>): string[] {
  const after = new Map(statements(next).map((s) => [s.name, s.rhs]));
  const out: string[] = [];
  for (const s of statements(prev)) {
    if (owns.has(s.name)) continue;
    const a = after.get(s.name);
    if (a === undefined) out.push(`${s.name} (removed)`);
    else if (norm(a) !== norm(s.rhs)) out.push(s.name);
  }
  return out;
}

function stripFences(s: string): string {
  return s.replace(/^```[a-z-]*\s*\n?|```\s*$/gm, "").trim();
}

export function guardPatch(prev: string, patchText: string, opts: GuardOptions): GuardResult {
  const owns = new Set(opts.owns);
  const instruction = opts.instruction ?? "";
  const patch = stripFences(patchText);
  const prevStmts = statements(prev);
  const prevByName = new Map(prevStmts.map((s) => [s.name, s]));

  const unchanged: string[] = [];
  const clobbers: string[] = [];
  const drop = new Set<number>();
  for (const s of statements(patch)) {
    const old = prevByName.get(s.name);
    if (!old || owns.has(s.name)) continue;
    drop.add(s.line);
    if (norm(old.rhs) === norm(s.rhs)) unchanged.push(s.name);
    else clobbers.push(s.name);
  }
  const kept = patch
    .split("\n")
    .filter((_, i) => !drop.has(i))
    .join("\n");

  const rawMerged = mergeStatements(prev, patch);
  const merged = drop.size === statements(patch).length ? prev : mergeStatements(prev, kept);

  const lines = prev.split("\n");
  const ownedText = prevStmts.filter((s) => owns.has(s.name)).map((s) => lines[s.line]).join("\n");
  const lockedText = prevStmts.filter((s) => !owns.has(s.name)).map((s) => lines[s.line]).join("\n");
  // Owned statements the patch leaves alone stay in the merged program, so they count as defined.
  const patched = new Set(statements(kept).map((s) => s.name));
  const ownedKept = prevStmts.filter((s) => owns.has(s.name) && !patched.has(s.name)).map((s) => lines[s.line]).join("\n");
  const shape = checkShape({ prefix: lockedText + "\n" + ownedKept, region: ownedText, suffix: "" }, kept, instruction);
  const validity = validate(merged);
  const numbers = checkNumbers(ownedText, kept, instruction, merged);
  const guardedOutside = lockedChanges(prev, merged, owns);

  const changesOwned = statements(kept).some((s) => {
    const old = prevByName.get(s.name);
    return !old || norm(old.rhs) !== norm(s.rhs);
  });
  const violations = [
    ...(changesOwned ? [] : ["patch changes nothing it owns"]),
    ...(opts.mode === "reject" ? clobbers.map((n) => `rewrites locked ${n}`) : []),
    ...guardedOutside.map((n) => `changed locked ${n}`),
    ...shape.problems,
    ...validity.errors,
    ...numbers.invented.map((n) => `invented ${n}`),
  ];
  return {
    ok: violations.length === 0,
    merged,
    rawMerged,
    kept,
    unchanged,
    clobbers,
    rawOutsideChanged: lockedChanges(prev, rawMerged, owns),
    validity,
    shape,
    numbers,
    violations: [...new Set(violations)],
  };
}
