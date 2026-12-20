import { parseArgs } from "node:util";
import { open, readFile, stat } from "node:fs/promises";
import { benchmark, benchmarkConfig, benchmarkPlan, benchmarkRoles } from "../src/benchmark.ts";
import { PiWorker, workerSettings } from "../src/adapter.ts";
import { SettingsSchema } from "../src/workbench.ts";

const { values } = parseArgs({ options: {
    workload: { type: "string" }, repetitions: { type: "string" }, concurrency: { type: "string" },
    "max-output": { type: "string" }, "deadline-seconds": { type: "string" }, warmup: { type: "boolean" },
    "compact-schema": { type: "boolean" },
    "min-speedup-pct": { type: "string" }, "max-regression-pct": { type: "string" },
    settings: { type: "string" }, live: { type: "boolean" }, out: { type: "string" }, help: { type: "boolean" },
} });
if (values.help) {
    console.log(`npm run benchmark:serving -- [--workload tasks|short-shared|short-unique|long-shared|long-unique]
    [--repetitions N] [--concurrency N] [--max-output N] [--deadline-seconds N] [--warmup] [--compact-schema]
    [--min-speedup-pct N] [--max-regression-pct N]
Dry run by default. To send requests, add --live --settings <math.json> --out <new.json>.
Uses the selected Pi provider. Live calls may cost money. No cloud resources are managed.`);
} else {
    const plan = benchmarkPlan({ workload: values.workload, repetitions: values.repetitions,
        concurrency: values.concurrency, maxOutput: values["max-output"], deadlineSeconds: values["deadline-seconds"],
        warmup: values.warmup, compactSchema: values["compact-schema"],
        minSpeedupPct: values["min-speedup-pct"], maxRegressionPct: values["max-regression-pct"] });
    console.log(JSON.stringify(plan, null, 2));
    if (!values.live) console.log("Dry run only. No files changed or model requests sent.");
    else {
        if (!values.settings || !values.out) throw new Error("Live runs require --settings <math.json> and --out <new.json>.");
        if ((await stat(values.settings)).size > 2000000) throw new Error("Settings file exceeds 2 MB");
        const base = SettingsSchema.parse(JSON.parse(await readFile(values.settings, "utf8"))).inference;
        const cfg = benchmarkConfig(base, plan);
        const { ModelRegistry, ModelRuntime } = await import("@earendil-works/pi-coding-agent");
        const registry = new ModelRegistry(await ModelRuntime.create({ allowModelNetwork: false }));
        const ctx = { model: undefined, modelRegistry: registry, scopedModels: [] };
        for (const role of benchmarkRoles(plan)) {
            const { model } = workerSettings(ctx, cfg, role);
            if (!registry.hasConfiguredAuth(model)) throw new Error("Check the worker provider in /math doctor.");
        }
        const file = await open(values.out, "wx", 0o600);
        const controller = new AbortController();
        const cancel = () => controller.abort();
        process.once("SIGINT", cancel);
        process.once("SIGTERM", cancel);
        try {
            const result = await benchmark(new PiWorker(ctx, cfg), base, plan, controller.signal);
            await file.writeFile(JSON.stringify(result, null, 2) + "\n");
            console.log(JSON.stringify(result.summary, null, 2));
            if (!result.complete || result.batches.some(b => b.samples.some(s => s.exactWitness === false))) process.exitCode = 1;
        } finally {
            process.removeListener("SIGINT", cancel);
            process.removeListener("SIGTERM", cancel);
            await file.close();
        }
    }
}
