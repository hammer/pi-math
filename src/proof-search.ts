import { z } from "zod";
import { Broker, BudgetError, InvalidResponseError, isRejectedOutput, sample, seededRandom, settleAll, throwIfAborted, type AuditRecord, type Worker, type WorkerProgress } from "./inference.ts";
import { ConfigSchema, generationFor, Id, ObjectionSchema, SectionSchema, sectionSchemaFor, serious, Strings, Text, type Bundle, type Config, type Objection, type Section } from "./schema.ts";
import { hash } from "./store.ts";
import { StageRunner, stageBudget } from "./tree.ts";
import { validateSection } from "./proof.ts";
import { PROMPTS } from "./prompts.ts";
import { EVALUATION_TASKS } from "./evaluation.ts";

export const SearchTaskSchema = z.object({
    problem: Text, assumptions: Strings.default([]),
    dependencies: z.array(z.object({ id: Id, claim: Text }).strict()).max(64).default([]),
    objections: z.array(ObjectionSchema).max(100).default([]),
}).strict().refine(t => [t.dependencies, t.objections].every(xs => new Set(xs.map(x => x.id)).size === xs.length), "Duplicate dependency or objection ID");
export type SearchTask = z.infer<typeof SearchTaskSchema>;
export const SearchVariant = z.enum(["single", "compact", "balanced", "independent", "repair"]);
export type Variant = z.infer<typeof SearchVariant>;
export function searchPlan(base: Config, variant: Variant) {
    const select = variant === "independent" || variant === "repair";
    const widths = variant === "independent" ? [6] : variant === "repair" ? [4, 2] : variant === "single" ? [1] : [4, 2, 1];
    const config = ConfigSchema.parse({ ...base, reviewers: 1, sampleSize: 3, maxSectionAttempts: 1,
        grouping: variant === "compact" ? "independent" : "balanced",
        widths: [1], maxCalls: Math.min(base.maxCalls, variant === "single" ? 1 : 14) });
    const tree = stageBudget("section", config, { ...config, widths });
    const ballots = select ? 2 : 0;
    const cap = (role: string) => generationFor(config, "section/" + role).maxOutputTokens ?? config.maxOutputTokens;
    const calls = variant === "single" ? 1 : tree.calls + ballots;
    const tokens = variant === "single" ? cap("generate") : tree.tokens + ballots * cap("select");
    if (calls > config.maxCalls || tokens > config.maxReservedOutputTokens)
        throw new BudgetError(`This experiment needs headroom for ${calls} calls and ${tokens} reserved output tokens`);
    config.maxReservedOutputTokens = tokens;
    return { variant, config, widths, ballots, calls, tokens };
}

type Draft = Bundle<Section>;
function assess(draft: Draft, shared: Objection[]) {
    const retained = new Map(draft.objections.map(o => [o.id, o]));
    for (const objection of shared) {
        const resolved = draft.reviews.length && draft.reviews.every(r => r.review.resolved.some(x => x.id === objection.id));
        if (!resolved || objection.humanDisposition?.kind === "override") retained.set(objection.id, objection);
    }
    const objections = [...retained.values()];
    const excluded = [
        ...(draft.value.status !== "complete" ? ["incomplete"] : []),
        ...(draft.value.gaps.length ? ["gaps"] : []),
        ...(serious(objections) ? ["blockers"] : []),
    ];
    return { ...draft, objections, excluded, digest: hash(draft.value) };
}
type Candidate = ReturnType<typeof assess>;
type Ballot = { order: string[]; choice: string | null };
const Choice = z.object({ choice: z.enum(["A", "B", "abstain"]) }).strict();

async function vote(broker: Broker, target: Omit<SearchTask, "objections">, pair: Candidate[]): Promise<Ballot> {
    const order = pair.map(d => d.id);
    const proofs = { A: pair[0]!.value.body, B: pair[1]!.value.body };
    try {
        const { choice } = await broker.ask("section/select",
            "Compare both proofs against every part of the target. Honor its limits on allowed citations and check that each required lemma is proved. Choose A or B for the more complete correct proof, or abstain if neither is sound or you cannot decide.",
            { target, proofs }, Choice);
        return { order, choice: choice === "abstain" ? null : order[choice === "A" ? 0 : 1]! };
    } catch (error) {
        if (!isRejectedOutput(error)) throw error;
        return { order, choice: null };
    }
}

export interface SearchReport {
    revision: "proof-search-v1";
    label: string;
    plan: ReturnType<typeof searchPlan>;
    task: SearchTask;
    taskHash: string;
    timeLimitMs: number;
    retryTokens: number | null;
    startedAt: string;
    elapsedMs: number;
    status: "running" | "returned" | "abstained" | "error";
    reason: string;
    drafts: Candidate[];
    ranked: string[];
    shortlist: string[];
    ballots: Ballot[];
    selected: string | null;
    records: AuditRecord[];
    usage: Broker["usage"];
}
export interface SearchOptions {
    label: string;
    timeLimitMs: number;
    retryTokens?: number;
    signal?: AbortSignal;
    onProgress?: (event: WorkerProgress) => void;
    checkpoint?: (report: SearchReport) => Promise<void>;
}

/** Only counts and timings. Keep the actual drafts, endpoints and model errors in the private report. */
export function searchSummary(r: SearchReport) {
    const originals = r.drafts.filter(d => !d.parents.length);
    const seen = new Set(r.drafts.flatMap(d => d.parents));
    const stops = r.records.filter(a => a.response?.stopReason === "length");
    const first = r.records.find(a => a.role === "section/generate" && !a.error);
    const known = r.records.length > 0 && r.records.every(a => (a.response?.usage?.output ?? 0) > 0);
    return {
        variant: r.plan.variant, status: r.status, elapsedMs: r.elapsedMs,
        firstValidDraftMs: first ? Date.parse(first.finishedAt) - Date.parse(r.startedAt) : null,
        calls: r.usage.calls, input: r.usage.input, output: r.usage.output, reservedOutputTokens: r.usage.reservedOutputTokens,
        outputPerSecond: known && r.elapsedMs > 0 ? r.usage.output * 1000 / r.elapsedMs : null,
        failedCalls: r.records.filter(a => a.error).length, lengthStops: stops.length,
        repetitionAlerts: r.records.filter(a => a.response?.settings?.repetitionDetected === true).length,
        reportedLengthStopTokens: stops.reduce((sum, a) => sum + (a.response?.usage?.output ?? 0), 0),
        drafts: r.drafts.length, originals: originals.length, eligible: r.ranked.length,
        originalDraftsUsed: r.plan.widths.length > 1 ? originals.filter(d => seen.has(d.id)).length : null,
        ballots: r.ballots.length,
    };
}

/** An isolated one-section evaluation. Nothing here writes a workbench or makes an approval decision. */
export async function evaluateSearch(worker: Worker, base: Config, variant: Variant, input: z.input<typeof SearchTaskSchema>, options: SearchOptions): Promise<SearchReport> {
    const task = SearchTaskSchema.parse(input);
    const plan = searchPlan(base, variant);
    const { config, widths } = plan;
    const timeLimitMs = z.number().int().min(1).max(86_400_000).parse(options.timeLimitMs);
    const deadline = AbortSignal.timeout(timeLimitMs);
    const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
    const start = performance.now();
    const records: AuditRecord[] = [];
    const retryTokens = variant === "single" ? undefined : options.retryTokens;
    const broker = new Broker(worker, config, async record => {
        records.push(record);
        await save();
    }, signal, options.onProgress, retryTokens);
    const report: SearchReport = {
        revision: "proof-search-v1", label: options.label, plan, task, taskHash: hash(task), timeLimitMs,
        retryTokens: retryTokens ?? null, startedAt: new Date().toISOString(), elapsedMs: 0,
        status: "running", reason: "", drafts: [], ranked: [], shortlist: [], ballots: [], selected: null, records, usage: broker.usage,
    };
    async function save() {
        report.elapsedMs = performance.now() - start;
        await options.checkpoint?.(report);
    }
    const { objections, ...target } = task;
    const ids = task.dependencies.map(d => d.id);
    const validate = (value: Section) => {
        try { validateSection(value, task.assumptions, ids); }
        catch (e) { throw new InvalidResponseError((e as Error).message); }
    };
    const runner = new StageRunner(broker, config, async artifact => {
        report.drafts.push(assess(artifact as Draft, objections));
        await save();
    });
    await save();
    try {
        throwIfAborted(signal);
        if (variant === "single") {
            // Preserve the direct #24 prompt on standalone theorems.
            const payload = { target: task.problem, dependencies: task.dependencies,
                ...(task.assumptions.length ? { assumptions: task.assumptions } : {}) };
            const value = await broker.ask("section/generate", EVALUATION_TASKS[0].instruction, payload, SectionSchema, validate);
            report.drafts = [assess({ id: "single", value, reviews: [], parents: [], objections }, objections)];
        } else {
            const { layers, shared } = await runner.runLayers("section",
                PROMPTS.section + " Prove the entire statement. Copy task.assumptions exactly, including [] when empty. Include no undeclared dependencies.",
                { ...target, assigned: { task: target.problem, dependsOn: ids }, captureMotivation: false },
                sectionSchemaFor(task.assumptions, ids), { validate, inheritedObjections: objections }, widths, !!plan.ballots);
            report.drafts = layers.flat().map(d => assess(d, [...objections, ...shared]));
        }
        const random = seededRandom(config.seed);
        const eligible = report.drafts.filter(d => !d.excluded.length);
        const ranked = eligible.length ? sample(eligible, eligible.length, random).sort((a, b) => a.objections.length - b.objections.length) : [];
        report.ranked = ranked.map(d => d.id);
        if (!plan.ballots) {
            const root = report.drafts.at(-1)!;
            report.shortlist = [root.id];
            if (!root.excluded.length) report.selected = root.id;
            report.reason = report.selected ? "root" : "ineligible root";
        } else {
            const pair = ranked.slice(0, 2);
            report.shortlist = pair.map(d => d.id);
            if (pair.length < 2) {
                report.selected = pair[0]?.id ?? null;
                report.reason = report.selected ? "sole eligible draft" : "no eligible draft";
            } else if (broker.usage.calls + 2 > config.maxCalls || broker.usage.reservedOutputTokens + 2 *
                (generationFor(config, "section/select").maxOutputTokens ?? config.maxOutputTokens) > config.maxReservedOutputTokens) {
                report.reason = "insufficient budget for both ballots";
            } else {
                report.ballots = await settleAll([vote(broker, target, pair), vote(broker, target, [...pair].reverse())]);
                const [a, b] = report.ballots;
                report.selected = a!.choice === b!.choice ? a!.choice : null;
                report.reason = report.selected ? "agreement" : "split, abstention or invalid ballot";
            }
        }
        throwIfAborted(signal);
        report.status = report.selected ? "returned" : "abstained";
    } catch (error) {
        report.selected = null;
        report.status = "error";
        report.reason = deadline.aborted ? "Evaluation deadline exceeded" : error instanceof Error ? error.message : String(error);
    }
    await save();
    return report;
}
