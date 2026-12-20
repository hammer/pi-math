import { z } from "zod";
import { Broker, type CallMeasurement, type Worker } from "./inference.ts";
import { checkCounterexample, EVALUATION_REVISION, EVALUATION_TASKS, evaluationConfig, evaluationSchema } from "./evaluation.ts";
import { ConfigSchema, generationFor, ReviewSchema, type Config } from "./schema.ts";

// Only fixed enums, booleans and bounded numbers may enter a shareable plan.
const Options = z.object({
    workload: z.enum(["tasks", "short-shared", "short-unique", "long-shared", "long-unique"]).default("tasks"),
    concurrency: z.coerce.number().int().min(1).max(16).default(1),
    repetitions: z.coerce.number().int().min(1).max(100).default(1),
    maxOutput: z.coerce.number().int().min(128).max(32768).default(4096),
    deadlineSeconds: z.coerce.number().int().min(1).max(86400).default(600),
    warmup: z.boolean().default(false),
    compactSchema: z.boolean().default(false),
    minSpeedupPct: z.coerce.number().min(0).max(1000).default(10),
    maxRegressionPct: z.coerce.number().min(0).max(100).default(10),
}).strict();

type Fixture = (typeof EVALUATION_TASKS)[number];
type BenchmarkTask = Pick<Fixture, "role" | "kind"> & { id: Fixture["id"] | "warmup"; instruction: string; input: unknown };
const warmups: BenchmarkTask[] = [
    { id: "warmup", role: "section/generate", kind: "proof", instruction: "Give a one-line proof.", input: { target: "0 = 0" } },
    { id: "warmup", role: "verify/critic", kind: "review", instruction: "Review in one sentence.", input: { target: "0 = 0", proof: "By reflexivity." } },
    { id: "warmup", role: "discovery/feature", kind: "counterexample", instruction: "Give n and a proper factor of n in one sentence.", input: { claim: "Every integer n greater than 1 is prime." } },
];

export function benchmarkPlan(options: unknown) {
    const settings = Options.parse(options);
    const perBatch = settings.workload === "tasks" ? EVALUATION_TASKS.length : 4;
    const warmupCalls = settings.warmup ? warmups.length : 0;
    const maxCalls = perBatch * settings.repetitions + warmupCalls;
    return { revision: "serving-v1", fixtures: EVALUATION_REVISION, ...settings, perBatch, warmupCalls,
        maxCalls, maxReservedOutputTokens: maxCalls * settings.maxOutput, retries: 0 };
}
type Plan = ReturnType<typeof benchmarkPlan>;

export function benchmarkConfig(base: Config, plan: Plan) {
    if (plan.maxCalls > base.maxCalls || plan.maxReservedOutputTokens > base.maxReservedOutputTokens)
        throw new Error("Benchmark exceeds the configured budget. Reduce repetitions or output, or explicitly raise the benchmark settings limits.");
    const config = evaluationConfig(base, plan.maxOutput);
    if (plan.compactSchema) for (const role of benchmarkRoles(plan)) {
        const mode = generationFor(config, role).structuredOutput;
        if (!mode || mode === "prompt")
            throw new Error("--compact-schema requires native JSON Schema on all benchmark roles.");
        config.generation[role] = { ...config.generation[role], structuredOutput: "json-schema-compact" };
    }
    return ConfigSchema.parse({ ...config, concurrency: plan.concurrency,
        maxCalls: plan.maxCalls, maxReservedOutputTokens: plan.maxReservedOutputTokens });
}

export function benchmarkBatch(plan: Plan, repetition: number) {
    if (plan.workload === "tasks") return EVALUATION_TASKS;
    const task = EVALUATION_TASKS.find(t => t.id === "valid-proof")!;
    const padding = "This is neutral context for a review. ".repeat(plan.workload.startsWith("long") ? 256 : 8);
    // Change the tag before the schema so unique requests cannot reuse a long
    // system prefix. Keep the task, padding length and suffixes matched.
    return Array.from({ length: plan.perBatch }, (_, i) => {
        const suffix = String(repetition * plan.perBatch + i).padStart(4, "0");
        const tag = plan.workload.endsWith("shared") ? "same" : suffix;
        return { ...task, instruction: `Batch ${tag}. ${task.instruction}`,
            input: { padding, ...task.input, sample: suffix } };
    });
}

export function benchmarkRoles(plan: Plan) {
    const tasks = [...(plan.warmup ? warmups : []), ...benchmarkBatch(plan, 0)];
    return new Set(tasks.map(task => task.role));
}

type Sample = {
    task: BenchmarkTask["id"];
    outcome: "returned" | "invalid" | "failed" | "skipped";
    timing: CallMeasurement | null;
    decodeTokensPerSecond: number | null;
    exactWitness: boolean | null;
    materialObjection: boolean | null;
};

function distribution(values: (number | null)[]) {
    const sorted = values.filter(v => v !== null).sort((a, b) => a - b);
    const n = sorted.length;
    return { n, median: n ? (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2 : null,
        p95: n >= 20 ? sorted[Math.ceil(n * .95) - 1]! : null };
}

function summarize(samples: Sample[], wallMs: number) {
    const returned = samples.filter(s => s.outcome === "returned").length;
    const missingUsage = samples.filter(s => s.timing?.outputTokens == null).length;
    const tokens = samples.reduce((sum, s) => sum + (s.timing?.outputTokens ?? 0), 0);
    const metric = (field: Exclude<keyof CallMeasurement, "workerFailure">) => distribution(samples.map(s => s.timing?.[field] ?? null));
    return {
        wallMs, returned, failed: samples.filter(s => s.outcome === "failed").length,
        invalid: samples.filter(s => s.outcome === "invalid").length,
        skipped: samples.filter(s => s.outcome === "skipped").length, missingUsage,
        reportedInputTokens: samples.reduce((sum, s) => sum + (s.timing?.inputTokens ?? 0), 0),
        reportedOutputTokens: tokens,
        truncated: samples.filter(s => s.timing?.workerFailure === "length").length,
        reportedFailedOutputTokens: samples.reduce((sum, s) => sum + (s.outcome === "returned" ? 0 : s.timing?.outputTokens ?? 0), 0),
        aggregateTokensPerSecond: missingUsage || !wallMs ? null : tokens * 1000 / wallMs,
        validatedPerMinute: wallMs ? returned * 60000 / wallMs : null,
        queueMs: metric("queueMs"), firstTokenMs: metric("firstTokenMs"), firstAnswerMs: metric("firstAnswerMs"),
        inputTokens: metric("inputTokens"), cachedInputTokens: metric("cachedInputTokens"),
        outputTokens: metric("outputTokens"), reasoningTokens: metric("reasoningTokens"),
        validatedMs: metric("validatedMs"), decodeTokensPerSecond: distribution(samples.map(s => s.decodeTokensPerSecond)),
    };
}

/** Keep all strings from workers, settings and thrown errors out of this report. */
export async function benchmark(worker: Worker, base: Config, requested: Plan, signal?: AbortSignal) {
    // Recompute limits from the public fields to exclude arbitrary caller metadata.
    const plan = benchmarkPlan(Options.strip().parse(requested));
    const config = benchmarkConfig(base, plan);
    const structuredOutputByRole = Object.fromEntries(Array.from(benchmarkRoles(plan),
        role => [role, generationFor(config, role).structuredOutput ?? "prompt"] as const));
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), plan.deadlineSeconds * 1000);
    const stop = signal ? AbortSignal.any([deadline.signal, signal]) : deadline.signal;
    const broker = new Broker(worker, config, undefined, stop);
    const start = performance.now();
    let firstValidMs: number | null = null;
    async function run(task: BenchmarkTask, warmup = false) {
        const sample: Sample = { task: task.id, outcome: "skipped", timing: null, decodeTokensPerSecond: null,
            exactWitness: null, materialObjection: null };
        try {
            const instruction = warmup ? "Warm-up task. " + task.instruction : task.instruction;
            const output = await broker.ask(task.role, instruction, task.input, evaluationSchema(task.kind), undefined, timing => {
                sample.timing = timing;
                const { outputTokens, firstTokenMs, completedMs } = timing;
                if (outputTokens !== null && outputTokens > 1 && firstTokenMs !== null && completedMs !== null && completedMs > firstTokenMs)
                    sample.decodeTokensPerSecond = (outputTokens - 1) * 1000 / (completedMs - firstTokenMs);
            });
            sample.outcome = "returned";
            if (!warmup) firstValidMs ??= performance.now() - start;
            if (!warmup && task.kind === "counterexample") sample.exactWitness = checkCounterexample(output);
            if (task.kind === "review") sample.materialObjection = ReviewSchema.parse(output).issues.some(i => i.severity !== "minor");
        } catch {
            if (sample.timing) sample.outcome = sample.timing.completedMs === null || sample.timing.workerFailure ? "failed" : "invalid";
        }
        return sample;
    }
    try {
        const warmup: Sample[] = [];
        if (plan.warmup) for (const task of warmups) warmup.push(await run(task, true));
        const measured = plan.warmup ? performance.now() : start;
        const batches = [];
        for (let i = 0; i < plan.repetitions; i++) {
            const tasks = benchmarkBatch(plan, i);
            const begin = performance.now();
            const samples = await Promise.all(tasks.map(task => run(task)));
            batches.push({ wallMs: performance.now() - begin, samples });
            if (stop.aborted || samples.some(s => s.outcome === "skipped")) break;
        }
        const end = performance.now();
        const samples = batches.flatMap(batch => batch.samples);
        const summary = summarize(samples, end - measured);
        const complete = !stop.aborted && summary.returned + warmup.filter(s => s.outcome === "returned").length === plan.maxCalls;
        return { plan, structuredOutputByRole, complete, calls: broker.usage.calls, timedOut: deadline.signal.aborted, cancelled: signal?.aborted ?? false,
            warmup, warmupMs: measured - start, firstValidMs, totalMs: end - start,
            summary, batches, humanReviewRequired: true };
    } finally {
        clearTimeout(timer);
    }
}
