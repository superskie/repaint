// The system prompt OUI-1 sees: the react-ui library signatures plus the app's Query tools.
import { openuiLibrary, openuiPromptOptions } from "@openuidev/react-ui/genui-lib";
import { toolSpecs } from "./data";

export const SYSTEM: string = openuiLibrary.prompt({
  ...openuiPromptOptions,
  tools: toolSpecs,
  additionalRules: [
    ...(openuiPromptOptions.additionalRules ?? []),
    "Data shown on screen MUST come from the Query results (for example data.rows.value, flow.net). Never write data values such as prices, amounts or totals as literals.",
  ],
});

/** The same library prompt with OpenUI's own edit mode on: the model writes only changed statements. */
export const SYSTEM_EDIT: string = openuiLibrary.prompt({
  ...openuiPromptOptions,
  tools: toolSpecs,
  editMode: true,
  additionalRules: [
    ...(openuiPromptOptions.additionalRules ?? []),
    "Data shown on screen MUST come from the Query results (for example data.rows.value, flow.net). Never write data values such as prices, amounts or totals as literals.",
  ],
});

/**
 * The same edit as a chat turn in edit mode: the screen was the previous answer, and the user asks
 * for the change with the same brief OUI-1 gets. The reply is a patch for mergeStatements.
 */
export function editModeMessages(source: string, target: string, change: string) {
  const [intent, ...rest] = repaintBrief(target, change).split("\n");
  return [
    { role: "system", content: SYSTEM_EDIT },
    { role: "user", content: intent },
    { role: "assistant", content: source },
    { role: "user", content: rest.join("\n") },
  ];
}

/**
 * Whether to show the hole's current code in the brief. Measured on OUI-1 (eval_matrix, n=4,
 * 5 seeds per cell): the old code lifts "turn this into a chart" edits (table to bar chart 18/20
 * vs 6/20) but makes the model copy the original on edits that add or regroup (ranked list 3/20
 * vs 7/20; summary line 1/4 vs 3/4). So: old code for chart edits only.
 */
export function briefWithOldCode(change: string): boolean {
  return /\b(chart|graph|plot)\b/i.test(change);
}

/**
 * The edit request OUI-1 sees: the screen's intent plus the change for this one component.
 * With `oldRegion`, the current code of the hole is shown as a reference: the hole itself is
 * masked on the canvas, so otherwise the model never sees how these components were called
 * (argument order, which Query fields they read).
 */
export function repaintBrief(target: string, change: string, oldRegion?: string): string {
  return [
    "Treasury dashboard for a crypto fund, reading live data from the get_treasury and get_flows tools.",
    `Change only the component \`${target}\`: ${change}`,
    "Keep the same variable name for it. Bind every value to the Query results; write no data values as literals.",
    "Write only the statements for this component. Do not restate Query statements or other components.",
    ...(oldRegion ? ["Current code of this component, for reference (same argument order, same Query fields):", oldRegion.trim()] : []),
  ].join("\n");
}
