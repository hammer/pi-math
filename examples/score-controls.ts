// Inspect the findings in each private report before crediting a detected defect.
// A rejection can be right for the wrong reason.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { ReviewSchema } from "../src/schema.ts";
import { compileStudy, reconcile, type BoundCheck } from "../src/proof-review.ts";
import { controls } from "./proof-search/controls.ts";

const spec = compileStudy(JSON.parse(readFileSync(new URL("./proof-search/geometry-plan.json", import.meta.url), "utf8")));
const paths = process.argv.slice(2);
if (!paths.length) throw new Error("Supply one or more private --control reports");
const rows = paths.map(path => {
    const r = JSON.parse(readFileSync(path, "utf8"));
    const key = r.control?.name as keyof typeof controls;
    if (r.revision !== "proof-plan-v1" || r.status === "running" || !Object.hasOwn(controls, key) ||
        r.fingerprint !== spec.fingerprint || compileStudy(r.study).fingerprint !== spec.fingerprint ||
        !isDeepStrictEqual(r.bodies, controls[key].bodies)) throw new Error("Incorrect or changed control");
    const { defect } = controls[key];
    const audit = reconcile(spec, r.bodies, r.checks, [], {});
    const baseline = ReviewSchema.nullable().parse(r.control.baseline);
    const current = baseline === null ? null : baseline.verdict === "accept" && baseline.issues.every(issue => issue.severity === "minor");
    const blind = audit.invalid.length ? null : audit.clean;
    const deciding = (accepted: boolean | null) => accepted === null ? "invalid" :
        accepted ? (defect ? "false approval" : "accepted") : (defect ? "blocked" : "false rejection");
    const marked = (role: string) => !defect || audit.invalid.includes(role) ? null :
        (r.checks as BoundCheck[]).find(c => c.role === role)?.result?.findings[defect]?.status;
    return { control: key, expectedDefect: defect, baseline: deciding(current), blind: deciding(blind),
        coverageOnExpected: marked("coverage"), challengeOnExpected: marked("challenge"),
        calls: r.usage.calls, input: r.usage.input, output: r.usage.output, elapsedMs: r.elapsedMs };
});
console.log(JSON.stringify(rows, null, 2));
