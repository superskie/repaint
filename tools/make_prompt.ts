// Writes the generative-ui-bench OpenUI system prompt to a file.
// Usage: node tools/make_prompt.ts <bench-dir> <out-file>
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";

const [benchDir, outFile] = process.argv.slice(2);
const mod = await import(pathToFileURL(resolve(join(benchDir, "protocols/openui/prompt.ts"))).href);
const prompt: string = mod.systemPrompt();
writeFileSync(outFile, prompt, "utf8");
console.log(`wrote ${prompt.length} chars to ${outFile}`);
