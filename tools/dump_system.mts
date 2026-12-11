import { writeFileSync } from "node:fs";
import { SYSTEM } from "../web/src/lib/prompt.ts";
writeFileSync("../system-prompt-tools.txt", SYSTEM, "utf8");
console.log("chars", SYSTEM.length);
