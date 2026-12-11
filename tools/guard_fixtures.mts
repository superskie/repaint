// Fixture tests for guardPatch (web/src/lib/guard.ts). Most patches are real model outputs
// from out-cli/ (OUI-1 inpaint candidates) written as edit-mode patches.
// Usage (from web/): npx tsx ../tools/guard_fixtures.mts
import assert from "node:assert/strict";
import { initialSource } from "../web/src/lib/data.ts";
import { regionFor } from "../web/src/lib/program.ts";
import { guardPatch } from "../web/src/lib/guard.ts";

interface Case {
  name: string;
  target: string;
  change: string;
  patch: string;
  ok: boolean;
  clobbers?: string[];
  unchanged?: string[];
  rawOutsideChanged?: string[];
  violation?: RegExp; // one violation must match
  mode?: "strip" | "reject";
}

const cases: Case[] = [
  {
    name: "valid local edit; chart height is layout, not data",
    target: "flowsChart",
    change: "Make this a bar chart",
    patch: 'flowsChart = BarChart(flow.week, [Series("Net Flows", flow.net)], "grouped", "Week", "Net Flows (USD)", 300)',
    ok: true,
  },
  {
    name: "rewrites the Query with a broken default (real OUI-1 output); strip keeps the real one",
    target: "holdingsTable",
    change: "Make this a bar chart",
    patch: 'holdingsTable = BarChart(labels, [series], "grouped", "Chain", "USD Value")\ndata = Query("get_treasury", {}, {rows":[],totalLabel":"","assetCount":""})\nlabels = data.rows.asset\nseries = Series("USD Value", data.rows.value)',
    ok: true,
    clobbers: ["data"],
    rawOutsideChanged: ["data"],
  },
  {
    name: "same patch in reject mode",
    target: "holdingsTable",
    change: "Make this a bar chart",
    patch: 'holdingsTable = BarChart(labels, [series], "grouped", "Chain", "USD Value")\ndata = Query("get_treasury", {}, {rows":[],totalLabel":"","assetCount":""})\nlabels = data.rows.asset\nseries = Series("USD Value", data.rows.value)',
    ok: false,
    mode: "reject",
    violation: /rewrites locked data/,
  },
  {
    name: "rewrites a sibling card to read an undefined name (real OUI-1 output)",
    target: "holdingsTable",
    change: "Make this a donut chart",
    patch: 'holdingsTable = PieChart(data.rows.asset, data.rows.value, "donut")\nflowsCard = Card([flowsHeader, flowsChart])\nflowsHeader = CardHeader("Weekly Net Flows", "Last 6 weeks")\nflowsChart = LineChart(flows.week, flows.net)',
    ok: true,
    clobbers: ["flowsHeader", "flowsChart"],
    unchanged: ["flowsCard"],
    // Unguarded, mergeStatements also garbage-collects the `flow` Query nothing reads any more.
    rawOutsideChanged: ["flowsHeader", "flowsChart", "flow (removed)"],
  },
  {
    name: "restates root word for word: harmless, dropped",
    target: "flowsChart",
    change: "Make this a bar chart",
    patch: 'root = Stack([header, kpis, holdingsCard, flowsCard])\nflowsChart = BarChart(flow.week, [Series("Net flow", flow.net)])',
    ok: true,
    unchanged: ["root"],
  },
  {
    name: "JavaScript instead of OpenUI Lang (real OUI-1 output)",
    target: "holdingsTable",
    change: "Make this a donut chart",
    patch: 'holdingsTable = PieChart(holdingsLabels, holdingsValues, "donut", "circular")\nholdingsLabels = data.rows.map(r => r.asset)\nholdingsValues = data.rows.map(r => r.value)',
    ok: false,
    violation: /JavaScript/,
  },
  {
    name: "hardcoded ticker list (real OUI-1 output)",
    target: "holdingsTable",
    change: "Make this a bar chart",
    patch: 'holdingsTable = BarChart(holdingsLabels, [holdingsSeries], "grouped", "Asset", "Value (USD)")\nholdingsLabels = ["BTC", "ETH", "SOL", "USDC", "USDT"]\nholdingsSeries = Series("Value (USD)", data.rows.value)',
    ok: false,
    violation: /hardcoded/,
  },
  {
    name: "owned statement reads an undefined name",
    target: "flowsChart",
    change: "Make this a bar chart",
    patch: 'flowsChart = BarChart(flows.week, [Series("Net", flows.net)])',
    ok: false,
    violation: /undefined/,
  },
  {
    name: "invented number in text",
    target: "holdingsTable",
    change: "Add a total line",
    patch: 'holdingsTable = Stack([TextContent("Total $84,000"), Table([Col("Asset", data.rows.asset), Col("Value", data.rows.valueLabel)])])',
    ok: false,
    violation: /invented 84000/,
  },
  {
    name: "@Each loop variable is not an undefined read",
    target: "holdingsTable",
    change: "Make this a ranked list",
    patch: 'holdingsTable = ListBlock(@Each(@Sort(data.rows, "value", "desc"), "r", ListItem(r.asset, r.chain + " · " + r.valueLabel)), "number")',
    ok: true,
  },
  {
    name: "defines one owned name twice (real OUI-1 output, shortened)",
    target: "kpis",
    change: "Turn this into compact cards",
    patch: 'kpis = SnippetCardBlock([kpiAssets, kpiValue])\nkpiAssets = SnippetCardItem("assets", kpiIcon, BoldText("number", data.assetCount))\nkpiIcon = IconText(Icon("database", "finance"), "neutral", "m", "Assets", "Active holdings", false, "horizontal")\nkpiValue = SnippetCardItem("value", kpiIcon, BoldText("number", data.totalLabel))\nkpiIcon = IconText(Icon("dollar-sign", "finance"), "neutral", "m", "Value", "USD value", false, "horizontal")',
    ok: false,
    violation: /twice/,
  },
  {
    name: "patch that only restates locked code changes nothing",
    target: "flowsChart",
    change: "Make this a bar chart",
    patch: 'data = Query("get_treasury", {}, {rows: []})',
    ok: false,
    clobbers: ["data"],
    violation: /changes nothing/,
  },
];

let failed = 0;
for (const c of cases) {
  const r = regionFor(initialSource, c.target)!;
  const g = guardPatch(initialSource, c.patch, { owns: r.names, instruction: c.change, mode: c.mode });
  try {
    assert.equal(g.ok, c.ok, `ok: ${g.violations.join("; ")}`);
    if (c.clobbers) assert.deepEqual(g.clobbers, c.clobbers, "clobbers");
    if (c.unchanged) assert.deepEqual(g.unchanged, c.unchanged, "unchanged");
    if (c.rawOutsideChanged) assert.deepEqual(g.rawOutsideChanged, c.rawOutsideChanged, "rawOutsideChanged");
    if (c.violation) assert.ok(g.violations.some((v) => c.violation!.test(v)), `violation ${c.violation} not in: ${g.violations.join("; ")}`);
    if (g.ok) assert.deepEqual(g.validity.errors, [], "merged program must parse clean");
    console.log(`ok   ${c.name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${c.name}\n     ${(e as Error).message.split("\n")[0]}`);
  }
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);
