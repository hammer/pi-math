import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { blindPacket, scoreSearch } from "../src/search-grading.ts";

const { values, positionals } = parseArgs({ allowPositionals: true,
    options: { out: { type: "string" }, grades: { type: "string" } } });
if (!positionals.length || !!values.out === !!values.grades)
    throw new Error("Supply --out NEW.json or --grades COMPLETED.json followed by one or more search reports.");
const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
const reports = positionals.map(read);
if (values.out) {
    writeFileSync(values.out, JSON.stringify(blindPacket(reports), null, 2) + "\n", { flag: "wx", mode: 0o600 });
} else {
    console.log(JSON.stringify(scoreSearch(reports, read(values.grades!)), null, 2));
}
