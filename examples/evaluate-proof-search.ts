import { parseArgs } from "node:util";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { SettingsSchema } from "../src/workbench.ts";
import { PiWorker, workerSettings } from "../src/adapter.ts";
import { evaluateSearch, searchPlan, searchSummary, SearchTaskSchema, SearchVariant } from "../src/proof-search.ts";
import { hash } from "../src/store.ts";

const { values } = parseArgs({ options: {
    settings: { type: "string" }, task: { type: "string", default: "examples/proof-search/geometry.json" },
    variant: { type: "string", default: "repair" }, seconds: { type: "string", default: "900" },
    "retry-tokens": { type: "string" }, live: { type: "boolean" }, out: { type: "string" },
    label: { type: "string" }, help: { type: "boolean" },
} });
function read(path: string) {
    if (statSync(path).size > 2_000_000) throw new Error("Input exceeds 2 MB");
    return JSON.parse(readFileSync(path, "utf8"));
}
if (values.help) {
    console.log("npm run evaluate:search -- --variant single|compact|balanced|independent|repair [--task task.json] [--settings math.json] [--seconds 900] [--retry-tokens 16384]\nDry run by default. For model calls add --live --out NEW.json --label 'checkpoint and hardware' and supply settings. Keep reports private.");
} else {
    const task = SearchTaskSchema.parse(read(values.task));
    const variant = SearchVariant.parse(values.variant);
    const base = SettingsSchema.parse(values.settings ? read(values.settings) : {}).inference;
    const plan = searchPlan(base, variant);
    const timeLimitMs = z.number().int().positive().max(86_400_000).parse(Number(values.seconds) * 1000);
    const retryTokens = values["retry-tokens"] === undefined ? undefined : z.number().int().min(128).max(524288).parse(Number(values["retry-tokens"]));
    if (variant === "single" && retryTokens) throw new Error("Single is a one-call reference. Omit --retry-tokens.");
    console.log(JSON.stringify({ live: !!values.live, variant, taskHash: hash(task), seed: base.seed, widths: plan.widths, ballots: plan.ballots,
        calls: plan.calls, reservedOutputTokens: plan.tokens, concurrency: base.concurrency, timeLimitMs, retryTokens, localOnly: base.localOnly }));
    if (values.live) {
        const label = values.label?.trim();
        if (!values.out || !label || !values.settings || !base.models.default)
            throw new Error("Live runs require --out, --label and --settings with a default worker model");
        const runtime = await ModelRuntime.create({ allowModelNetwork: false });
        const registry = new ModelRegistry(runtime);
        const ctx = { model: registry.find(base.models.default.provider, base.models.default.id), modelRegistry: registry, scopedModels: [] };
        if (registry.getError()) throw new Error("Invalid model registry");
        const roles = ["generate", ...(variant === "single" ? [] : ["critic"]), ...(plan.widths.length > 1 ? ["synthesize"] : []), ...(plan.ballots ? ["select"] : [])];
        for (const role of roles) workerSettings(ctx, plan.config, "section/" + role);
        const file = resolve(values.out);
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        closeSync(openSync(file, "wx", 0o600));
        const controller = new AbortController();
        const cancel = () => controller.abort();
        process.once("SIGINT", cancel);
        process.once("SIGTERM", cancel);
        try {
            const report = await evaluateSearch(new PiWorker(ctx, plan.config), base, variant, task, {
                label, timeLimitMs, signal: controller.signal, ...(retryTokens ? { retryTokens } : {}),
                onProgress: e => {
                    if (!e.done) console.log(new Date().toISOString(), e.role, e.call, e.phase ?? "start");
                },
                checkpoint: async snapshot => {
                    // Serialize each small audit update before another concurrent worker can finish.
                    const tmp = file + "." + randomUUID();
                    writeFileSync(tmp, JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600, flag: "wx" });
                    renameSync(tmp, file);
                },
            });
            console.log(JSON.stringify(searchSummary(report)));
            if (report.status === "error") process.exitCode = 1;
        } finally {
            process.removeListener("SIGINT", cancel);
            process.removeListener("SIGTERM", cancel);
        }
    }
}
