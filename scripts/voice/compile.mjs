import { stripTypeScriptTypes } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";

const source = readFileSync(new URL("./directCommand.ts", import.meta.url), "utf8");
writeFileSync(process.argv[2], stripTypeScriptTypes(source));
