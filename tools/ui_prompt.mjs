// Prints the react-ui openuiLibrary system prompt (for OUI-1) to a file.
// Usage (from web/): node ../tools/ui_prompt.mjs <out-file>
import { writeFileSync } from "node:fs";
const lib = await import("@openuidev/react-ui/genui-lib");
const { openuiLibrary, openuiPromptOptions } = lib;
const p = openuiLibrary.prompt(openuiPromptOptions);
writeFileSync(process.argv[2], p, "utf8");
console.log("chars", p.length);
