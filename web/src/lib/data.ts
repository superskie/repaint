// App-owned data. The screen reads it through Query() tools, so the model never writes these values.
import type { ToolSpec } from "@openuidev/lang-core";

export interface Row {
  asset: string;
  chain: string;
  amount: number;
  value: number;
}

export const initialRows: Row[] = [
  { asset: "ETH", chain: "Ethereum", amount: 42.5, value: 156400 },
  { asset: "HYPE", chain: "Hyperliquid", amount: 3150, value: 88200 },
  { asset: "USDC", chain: "Base", amount: 61000, value: 61000 },
  { asset: "SOL", chain: "Solana", amount: 210, value: 38850 },
];

export const flows = {
  week: ["W1", "W2", "W3", "W4", "W5", "W6"],
  net: [12400, -3800, 21500, 9800, -6200, 15300],
};

const usd = (n: number) => "$" + Math.round(n).toLocaleString("en-US");

export function treasury(rows: Row[]) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  return {
    rows: rows.map((r) => ({ ...r, valueLabel: usd(r.value), share: Math.round((r.value / total) * 1000) / 10 })),
    totalLabel: usd(total),
    assetCount: String(rows.length),
  };
}

const rowSchema = {
  type: "object",
  properties: {
    asset: { type: "string" },
    chain: { type: "string" },
    amount: { type: "number" },
    value: { type: "number", description: "USD value" },
    valueLabel: { type: "string", description: "USD value formatted for display" },
    share: { type: "number", description: "percent of total value" },
  },
};

export const toolSpecs: ToolSpec[] = [
  {
    name: "get_treasury",
    description: "Current treasury holdings, one row per asset, plus formatted totals.",
    inputSchema: { type: "object", properties: {} },
    outputSchema: {
      type: "object",
      properties: {
        rows: { type: "array", items: rowSchema },
        totalLabel: { type: "string" },
        assetCount: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_flows",
    description: "Weekly net flows into the treasury in USD, last six weeks.",
    inputSchema: { type: "object", properties: {} },
    outputSchema: {
      type: "object",
      properties: { week: { type: "array", items: { type: "string" } }, net: { type: "array", items: { type: "number" } } },
    },
    annotations: { readOnlyHint: true },
  },
];

// The starting screen: every value is bound to a Query result.
export const initialSource = `root = Stack([header, kpis, holdingsCard, flowsCard])
header = InlineHeader("Treasury", "Live positions across four chains")
kpis = SnippetCardBlock([kpiTotal, kpiAssets])
kpiTotal = SnippetCardItem("total", IconText(Icon("wallet", "finance"), "neutral", "m", "Total value", "All chains", false, "horizontal"), BoldText("number", data.totalLabel))
kpiAssets = SnippetCardItem("assets", IconText(Icon("layers", "finance"), "neutral", "m", "Assets", "Tracked", false, "horizontal"), BoldText("number", data.assetCount))
holdingsCard = Card([holdingsHeader, holdingsTable])
holdingsHeader = CardHeader("Holdings", "Spot and staked, by USD value")
holdingsTable = Table([Col("Asset", data.rows.asset), Col("Chain", data.rows.chain), Col("Amount", data.rows.amount, "number"), Col("Value", data.rows.valueLabel)])
flowsCard = Card([flowsHeader, flowsChart])
flowsHeader = CardHeader("Net flows", "Last six weeks, USD")
flowsChart = LineChart(flow.week, [Series("Net flow", flow.net)], "natural")
data = Query("get_treasury", {}, {rows: [], totalLabel: "$0", assetCount: "0"})
flow = Query("get_flows", {}, {week: [], net: []})
`;
