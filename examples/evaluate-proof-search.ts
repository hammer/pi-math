import { parseArgs } from "node:util";
import { read, runLive } from "./search-runtime.ts";
import { z } from "zod";
import { SettingsSchema } from "../src/workbench.ts";
import { evaluateSearch, searchPlan, searchSummary, SearchTaskSchema, SearchVariant } from "../src/proof-search.ts";
import { hash } from "../src/store.ts";

const { values } = parseArgs({ options: {
    settings: { type: "string" }, task: { type: "string", default: "examples/proof-search/geometry.json" },
    variant: { type: "string", default: "repair" }, seconds: { type: "string", default: "900" },
    "retry-tokens": { type: "string" }, live: { type: "boolean" }, out: { type: "string" },
    label: { type: "string" }, help: { type: "boolean" },
} });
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
        const roles = ["generate", ...(variant === "single" ? [] : ["critic"]), ...(plan.widths.length > 1 ? ["synthesize"] : []), ...(plan.ballots ? ["select"] : [])];
        await runLive(plan.config, roles.map(r => "section/" + r), values, async ({ worker, ...options }) => {
            const report = await evaluateSearch(worker, base, variant, task, {
                ...options, timeLimitMs, ...(retryTokens ? { retryTokens } : {}),
            });
            console.log(JSON.stringify(searchSummary(report)));
            if (report.status === "error") process.exitCode = 1;
        });
    }
}
