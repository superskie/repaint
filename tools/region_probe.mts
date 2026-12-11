import { regionFor } from "../web/src/lib/program.ts";
import { initialSource } from "../web/src/lib/data.ts";
for (const id of ["holdingsTable", "holdingsCard", "flowsChart", "kpis", "root", "data", "kpiTotal.1"]) {
  const r = regionFor(initialSource, id);
  if (!r) { console.log(id, "-> null"); continue; }
  console.log(id, "->", r.names.join(","), r.lines, "data:", r.dataRefs.join(","), "ok:", r.prefix + r.region + r.suffix === initialSource);
}
