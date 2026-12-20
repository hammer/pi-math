import { parseArgs } from "node:util";
import { z } from "zod";
import { SettingsSchema } from "../src/workbench.ts";
import { compileStudy, type Bodies } from "../src/proof-review.ts";
import { evaluatePlan, planSummary, prepareCorrection, studyBudget } from "../src/decomposition.ts";
import { read, runLive } from "./search-runtime.ts";

const { values } = parseArgs({ options: {
    settings: { type: "string" }, plan: { type: "string" }, control: { type: "string" },
    from: { type: "string" }, correct: { type: "string" }, guidance: { type: "string" }, example: { type: "string" },
    seconds: { type: "string", default: "4800" }, "planning-minutes": { type: "string" },
    "expect-hash": { type: "string" }, live: { type: "boolean" }, out: { type: "string" },
    label: { type: "string" }, help: { type: "boolean" },
} });
if (values.help) {
    console.log("npm run evaluate:plan -- [--plan FILE | --control correct|alternative|missing|positivity|converse|extras|interior] [--settings math.json] [--seconds 4800] [--planning-minutes N] [--expect-hash HASH]\nFor an assisted revision add --from REPORT --correct ID --guidance TEXT [--example FILE].\nPreview by default. For model calls add --live --settings FILE --label LABEL --out NEW.json. Keep reports private.");
} else {
    if (values.control && values.plan) throw new Error("Controls use the bundled geometry plan.");
    const assisted = [values.from, values.correct, values.guidance, values.example].some(v => v !== undefined);
    if (assisted && (!values.from || !values.correct || !values.guidance || values.control !== undefined))
        throw new Error("Use --from REPORT --correct ID --guidance TEXT [--example FILE] without --control");
    const correction = assisted ? { from: read(values.from!, 64), section: values.correct!, guidance: values.guidance!,
        ...(values.example === undefined ? {} : { example: read(values.example) }) } : undefined;
    const spec = compileStudy(correction && !values.plan ? correction.from.study : read(values.plan ?? "examples/proof-search/geometry-plan.json"));
    const revised = correction && prepareCorrection(spec, correction);
    if (values["expect-hash"] !== undefined && values["expect-hash"] !== spec.fingerprint)
        throw new Error("Frozen plan or target changed");
    const base = SettingsSchema.parse(values.settings ? read(values.settings) : {}).inference;
    const timeLimitMs = z.number().int().positive().max(4_800_000).parse(Number(values.seconds) * 1000);
    const minutes = values["planning-minutes"];
    const planning = minutes === undefined ? {} : { planningMinutes: z.number().nonnegative().parse(Number(minutes)) };
    let control: { name: string; bodies: Bodies } | undefined;
    if (values.control !== undefined) {
        const { controls } = await import("./proof-search/controls.ts");
        if (!Object.hasOwn(controls, values.control)) throw new Error("Unknown control");
        control = { name: values.control, bodies: controls[values.control as keyof typeof controls].bodies };
    }
    const { config, roles, required } = studyBudget(spec, base, !!control);
    const count = spec.plan.sections.length - (revised?.correction.retained.length ?? 0);
    console.log(JSON.stringify({ live: !!values.live, fingerprint: spec.fingerprint, control: values.control,
        ...(revised ? { assisted: true, retained: revised.correction.retained, counterexample: revised.detail } : {}),
        minimum: required(count), maximum: required(count + 1), timeLimitMs, concurrency: config.concurrency, localOnly: config.localOnly }));
    if (values.live) {
        await runLive(config, roles, values, async ({ worker, ...options }) => {
            const report = await evaluatePlan(worker, base, spec.study, {
                ...options, timeLimitMs, ...planning, ...(control ? { control } : {}), ...(correction ? { correction } : {}),
            });
            console.log(JSON.stringify(planSummary(report)));
            if (report.status === "error") process.exitCode = 1;
        });
    }
}
