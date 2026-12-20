import { z } from "zod";
import { checkExample, witnessObjection } from "./counterexample.ts";
import { emptyProgress, frontier, reviseGraph } from "./graph.ts";
import { Broker, BudgetError, InvalidResponseError, isRejectedOutput, settleAll, throwIfAborted,
    type AuditRecord, type Worker, type WorkerProgress } from "./inference.ts";
import { validateSection } from "./proof.ts";
import { repetitionSummary } from "./repetition.ts";
import { ExampleSchema, ConfigSchema, Id, ProgressSchema, ShortText, Text, generationFor, sectionSchemaFor, serious,
    type Config, type Objection, type Progress, type Review } from "./schema.ts";
import { assemble, blindCheck, checks, compileStudy, currentReview, reconcile, type Bodies, type BoundCheck, type Study } from "./proof-review.ts";
import { hash } from "./store.ts";
import { StageRunner } from "./tree.ts";

const roles = ["section/generate", "section/critic", "verify/coverage", "verify/challenge"] as const;
const maximumMs = 80 * 60_000;
export function studyBudget(spec: Study, base: Config, control = false) {
    const config = ConfigSchema.parse({ ...base, widths: [1], reviewers: 1, maxSectionAttempts: 1,
        maxCalls: Math.min(14, base.maxCalls), maxReservedOutputTokens: Math.min(1_648_000, base.maxReservedOutputTokens) });
    const caps = roles.map(role => {
        const maxOutputTokens = Math.min(control || role.startsWith("verify/") ? 56_000 : 128_000,
            generationFor(config, role).maxOutputTokens ?? config.maxOutputTokens);
        config.generation[role] = { ...config.generation[role], maxOutputTokens };
        return maxOutputTokens;
    });
    const local = caps[0]! + caps[1]!;
    const final = caps[2]! + caps[3]!;
    const required = (pairs: number) => control
        ? { calls: 3, tokens: caps[1]! + final }
        : { calls: 2 * pairs + 2, tokens: pairs * local + final };
    const count = spec.plan.sections.length;
    return { config, roles: control ? roles.slice(1) : roles, minimum: required(count), maximum: required(count + 1), required };
}

const StudyCorrectionSchema = z.object({
    sourceHash: Text, section: Id, guidance: ShortText, retained: z.array(Id), example: ExampleSchema.optional(),
}).strict();
interface CorrectionInput { from: unknown; section: string; guidance: string; example?: unknown }
export interface StudyReport {
    correction?: z.infer<typeof StudyCorrectionSchema>;
    revision: "proof-plan-v1";
    study: Study["study"];
    fingerprint: string;
    label: string;
    planningMinutes: number | null;
    config: Config;
    timeLimitMs: number;
    startedAt: string;
    elapsedMs: number;
    status: "running" | "returned" | "abstained" | "error";
    reason: string;
    progress: Record<string, Progress>;
    revisions: Record<string, string>;
    repair: string | null;
    control: { name: string; baseline: Review | null } | null;
    bodies: Bodies | null;
    checks: BoundCheck[];
    reconciliation: ReturnType<typeof reconcile> | null;
    records: AuditRecord[];
    usage: Broker["usage"];
}

interface StudyOptions {
    correction?: CorrectionInput;
    label: string;
    timeLimitMs: number;
    planningMinutes?: number;
    signal?: AbortSignal;
    control?: { name: string; bodies: Bodies };
    onProgress?: (event: WorkerProgress) => void;
    checkpoint?: (report: StudyReport) => Promise<void>;
}

// Bind the entire local review and the precise upstream revisions. Recompute
// recursively during assembly and offline grading, even for same-text repairs.
export function reviewedBodies(spec: Study, progress: Record<string, Progress>, revisions: Record<string, string>) {
    return Object.fromEntries(spec.plan.sections.map(s => [s.id, reviewedBody(spec, s, progress, revisions)]));
}
function reviewedBody(spec: Study, section: Study["plan"]["sections"][number], progress: Record<string, Progress>, revisions: Record<string, string>) {
    const item = ProgressSchema.parse(progress[section.id]);
    const c = item.candidate;
    if (item.status !== "accepted" || !c || !complete(item) || item.pendingObjections?.length)
        throw new Error("Unreviewed section " + section.id);
    validateSection(c.value, spec.study.target.assumptions, section.dependsOn);
    if (revisions[section.id] !== revision(spec, section.id, progress, revisions) ||
        section.dependsOn.some(d => progress[d]?.status !== "accepted" || !revisions[d]))
        throw new Error("Stale review for section " + section.id);
    return c.value.body;
}
function complete(item: Progress) {
    const c = item.candidate;
    return c && c.value.status === "complete" && !c.value.gaps.length && c.reviews.length === 1 &&
        c.reviews[0]!.review.verdict === "accept" && !serious(c.objections);
}
function revision(spec: Study, id: string, progress: Record<string, Progress>, revisions: Record<string, string>) {
    const deps = spec.plan.sections.find(s => s.id === id)!.dependsOn;
    const candidate = ProgressSchema.parse(progress[id]).candidate;
    return hash([spec.fingerprint, id, candidate, deps.map(d => [d, revisions[d]])]);
}

// Only the mathematical state is eligible for reuse. In particular, never
// import worker settings or a history of private prompts from the old report.
const SavedPlan = z.object({
    revision: z.literal("proof-plan-v1"), study: z.unknown(), fingerprint: Text,
    status: z.enum(["returned", "abstained", "error"]), correction: StudyCorrectionSchema.optional(), control: z.null(), planningMinutes: z.number().nonnegative().nullable(),
    progress: z.record(Id, ProgressSchema), revisions: z.record(Id, Text),
    bodies: z.record(Id, Text).nullable(),
    checks: z.array(z.object({
        role: z.enum(["coverage", "challenge"]), subject: Text, result: z.unknown(), digest: Text,
    })),
    reconciliation: z.object({ subject: Text, clean: z.boolean() }).nullable(),
});
export function parsePlanReport(data: unknown) {
    const r = SavedPlan.parse(data);
    const spec = compileStudy(r.study);
    if (spec.fingerprint !== r.fingerprint) throw new Error("Study target or plan changed");
    const ids = spec.plan.sections.map(s => s.id);
    if (ids.some(id => !Object.hasOwn(r.progress, id)) || Object.keys(r.progress).length !== ids.length ||
        Object.keys(r.revisions).some(id => !ids.includes(id) || r.progress[id]!.status !== "accepted"))
        throw new Error("Saved progress does not match the plan");
    const body = r.bodies && assemble(spec, r.bodies);
    const selected = r.status === "returned" ? "whole" : null;
    let dissent: Objection[] = [];
    if (r.bodies) {
        if (body !== assemble(spec, reviewedBodies(spec, r.progress, r.revisions)))
            throw new Error("Assembled proof changed after review");
        const inherited = Object.values(r.progress).flatMap(s => s.candidate?.objections ?? []);
        const audit = reconcile(spec, r.bodies, r.checks as BoundCheck[], inherited, r.revisions);
        dissent = audit.objections.slice(spec.study.target.objections.length + inherited.length);
        if (r.checks.some(({ role, subject, result, digest }) =>
            subject !== audit.subject || digest !== hash({ role, subject, result })) ||
            (r.reconciliation && (r.reconciliation.subject !== audit.subject || r.reconciliation.clean !== audit.clean)))
            throw new Error("Stale global review");
        if (!!selected !== !!(r.reconciliation && audit.clean)) throw new Error("Invalid global review decision");
    } else if (selected || r.reconciliation || r.checks.length) throw new Error("Missing assembled proof");
    return { r, spec, body, selected, dissent };
}

/** A separate, assisted experiment. Never modify or charge earlier work again. */
export function prepareCorrection(spec: Study, input: CorrectionInput) {
    const { r, dissent } = parsePlanReport(input.from);
    if (spec.fingerprint !== r.fingerprint) throw new Error("Correction requires the same frozen target and plan");
    const { plan } = spec;
    const section = Id.parse(input.section), guidance = ShortText.parse(input.guidance);
    if (!plan.sections.some(s => s.id === section)) throw new Error("Unknown correction section");
    for (const task of plan.sections) {
        const p = r.progress[task.id];
        if (!p) throw new Error("Missing section " + task.id);
        if (p.status === "accepted") reviewedBody(spec, task, r.progress, r.revisions);
    }
    const target = r.progress[section]!;
    const draft = target.candidate ?? target.previous.at(-1);
    if (!draft) throw new Error("No previous draft to correct");
    const sourceHash = hash(input.from);
    const checked = input.example === undefined ? null : checkExample(draft.value.body, input.example);
    if (checked) dissent.push(witnessObjection(section, sourceHash, checked));
    const changed = new Set([section]);
    for (const task of plan.sections)
        if (r.progress[task.id]!.status !== "accepted") changed.add(task.id);
    for (const objection of dissent) {
        for (const id of objection.sections) {
            changed.add(id);
            const p = r.progress[id]!;
            p.pendingObjections = [...(p.pendingObjections ?? []), objection];
        }
    }
    const progress = reviseGraph(plan, plan, r.progress, [...changed]);
    const retained = plan.sections.map(s => s.id).filter(id => progress[id]!.status === "accepted");
    const revisions = Object.fromEntries(retained.map(id => [id, r.revisions[id]!]));
    const correction = StudyCorrectionSchema.parse({ sourceHash, section, guidance, retained,
        ...(checked ? { example: checked.example } : {}) });
    return { correction, progress, revisions, detail: checked?.detail };
}

const localInstruction = [
    "Prove ONLY the assigned claims as one rigorous self-contained section of a larger argument. Do not prove other sections.",
    "Take exactly the listed dependency statements as established. Use their IDs in usedDependencies when invoked.",
    "Return assumptions exactly as supplied, including [] when empty. Do not move intermediate claims into assumptions.",
    "Every step outside the allowed background must be justified here. A citation or a claimed result outside body does not count.",
    "Use concise mathematical prose, define your notation, check the signs and give a complete proof in body.",
    "If repairing, address the objections explicitly in the mathematics. Return partial or blocked and report gaps if necessary.",
].join(" ");

class Abstain extends Error {}

/** A frozen evaluation only. The workbench never consumes these provisional local statuses as approvals. */
export async function evaluatePlan(worker: Worker, base: Config, input: unknown, options: StudyOptions): Promise<StudyReport> {
    const spec = compileStudy(input);
    const { study, plan } = spec;
    const control = options.control ? structuredClone(options.control) : null;
    if (control && options.correction) throw new Error("Cannot correct a reviewer control");
    const resumed = options.correction && prepareCorrection(spec, options.correction);
    if (control) assemble(spec, control.bodies);
    const budget = studyBudget(spec, base, !!control);
    const { config } = budget;
    const timeLimitMs = z.number().int().positive().max(maximumMs).parse(options.timeLimitMs);
    const deadline = AbortSignal.timeout(timeLimitMs);
    const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
    const start = performance.now();
    const records: AuditRecord[] = [];
    const broker = new Broker(worker, config, async record => { records.push(record); await save(); }, signal, options.onProgress);
    const report: StudyReport = {
        revision: "proof-plan-v1", label: options.label, study, fingerprint: spec.fingerprint, config,
        planningMinutes: z.number().nonnegative().nullable().parse(options.planningMinutes ?? null),
        timeLimitMs, startedAt: new Date().toISOString(), elapsedMs: 0, status: "running", reason: "",
        ...(resumed ? { correction: resumed.correction } : {}),
        progress: resumed?.progress ?? Object.fromEntries(plan.sections.map(s => [s.id, emptyProgress()])),
        revisions: resumed?.revisions ?? {}, repair: null,
        control: control ? { name: control.name, baseline: null } : null, bodies: null, checks: [],
        reconciliation: null, records, usage: broker.usage,
    };
    async function save() {
        report.elapsedMs = performance.now() - start;
        await options.checkpoint?.(report);
    }
    function reserve(pairs: number) {
        const { calls, tokens } = budget.required(pairs);
        if (broker.usage.calls + calls > config.maxCalls || broker.usage.reservedOutputTokens + tokens > config.maxReservedOutputTokens)
            throw new Abstain("Insufficient budget for remaining sections and all required reviews");
    }
    const runner = new StageRunner(broker, config);
    const tasks = new Map(plan.sections.map(s => [s.id, s]));
    async function attempt(id: string) {
        const current = report.progress[id]!;
        const assigned = tasks.get(id)!;
        const prior = current.previous.at(-1);
        const inherited = current.pendingObjections ?? [];
        const payload = {
            setting: study.setting, background: study.background, assumptions: study.target.assumptions,
            assigned, dependencies: assigned.dependsOn.map(d => ({ id: d, claim: tasks.get(d)!.task })),
            ...(report.correction?.section === id ? { guidance: report.correction.guidance } : {}),
            reviewScope: "Only the assigned claims are required here. Treat the listed dependencies as established. Check that the body proves every assigned claim without strengthening assumptions.",
            ...(prior ? { previousBody: prior.value.body, gaps: prior.value.gaps } : {}),
            ...(inherited.length ? { objections: inherited } : {}),
        };
        current.attempts++;
        try {
            current.candidate = await runner.run("section", localInstruction, payload,
                sectionSchemaFor(study.target.assumptions, assigned.dependsOn), {
                    inheritedObjections: inherited,
                    reviewedDependencies: assigned.dependsOn.length > 0,
                    validate: value => {
                        try { validateSection(value, study.target.assumptions, assigned.dependsOn); }
                        catch (e) { throw new InvalidResponseError((e as Error).message); }
                    },
                });
            delete current.pendingObjections;
            if (complete(current)) {
                current.status = "accepted";
                report.revisions[id] = revision(spec, id, report.progress, report.revisions);
            } else {
                current.status = "failed";
                current.failure = "Incomplete proof or unresolved local review";
            }
        } catch (e) {
            if (!isRejectedOutput(e)) throw e;
            current.status = "failed";
            current.failure = "Invalid or truncated section or review";
        }
        await save();
    }
    async function solve() {
        for (;;) {
            const remaining = Object.values(report.progress).filter(s => s.status !== "accepted").length;
            if (!remaining) break;
            reserve(remaining);
            // Do not wait for a slow independent branch. B can start as soon as
            // A clears, even if D is still under review. Drain all outstanding
            // work before reviseGraph copies the progress records.
            const jobs = new Map<string, Promise<void>>();
            function schedule(id: string): Promise<void> {
                const existing = jobs.get(id);
                if (existing) return existing;
                const pending = Promise.all(tasks.get(id)!.dependsOn.map(schedule)).then(async () => {
                    if (frontier(plan, report.progress).includes(id)) await attempt(id);
                });
                jobs.set(id, pending);
                return pending;
            }
            await settleAll(plan.sections.map(s => schedule(s.id)));
            const failed = plan.sections.map(s => s.id).filter(id => report.progress[id]!.status === "failed");
            if (!failed.length) continue;
            if (failed.length > 1 || report.repair) throw new Abstain("Local proof obligations remain after the available repair budget");
            const id = failed[0]!;
            reserve(Object.values(report.progress).filter(s => s.status !== "accepted").length);
            report.progress = reviseGraph(plan, plan, report.progress, [id]);
            report.repair = id;
            for (const [key, state] of Object.entries(report.progress))
                if (state.status !== "accepted") delete report.revisions[key];
        }
        return reviewedBodies(spec, report.progress, report.revisions);
    }
    await save();
    try {
        throwIfAborted(signal);
        if (control) reserve(0);
        report.bodies = control ? control.bodies : await solve();
        const bodies = report.bodies;
        reserve(0);
        await save();
        // Keep a completed dissent even if the other request loses its connection.
        const objections: Objection[] = Object.values(report.progress).flatMap(p => p.candidate?.objections ?? []);
        try {
            await settleAll([
                ...checks.map(async role => {
                    report.checks.push(await blindCheck(broker, role, spec, bodies, report.revisions));
                    await save();
                }),
                ...(control ? [currentReview(broker, spec, bodies).then(v => { report.control!.baseline = v; })] : []),
            ]);
        } finally {
            report.checks.sort((a, b) => checks.indexOf(a.role) - checks.indexOf(b.role));
            if (report.checks.length < checks.length)
                report.reconciliation = reconcile(spec, bodies, report.checks, objections, report.revisions);
        }
        throwIfAborted(signal);
        const audit = reconcile(spec, bodies, report.checks, objections, report.revisions);
        report.reconciliation = audit;
        report.status = audit.clean ? "returned" : "abstained";
        report.reason = audit.clean ? "Both reviews clear for independent grading" :
            audit.invalid.length ? "Missing, invalid or stale review" : "Unverified claims or unresolved objections";
    } catch (e) {
        report.status = e instanceof Abstain || e instanceof BudgetError || deadline.aborted ? "abstained" : "error";
        report.reason = deadline.aborted ? "Evaluation deadline exceeded" : e instanceof Error ? e.message : String(e);
    }
    await save();
    return report;
}

export function planSummary(r: StudyReport) {
    return {
        status: r.status, elapsedMs: r.elapsedMs, calls: r.usage.calls, input: r.usage.input, output: r.usage.output,
        reservedOutputTokens: r.usage.reservedOutputTokens, failedCalls: r.records.filter(a => a.error).length,
        lengthStops: r.records.filter(a => a.response?.stopReason === "length").length,
        ...repetitionSummary(r.records),
        acceptedSections: Object.values(r.progress).filter(p => p.status === "accepted").length, repaired: !!r.repair,
        assembled: !!r.bodies, invalidChecks: r.reconciliation?.invalid.length ?? null,
        seriousFindings: r.reconciliation?.objections.filter(o => serious([o])).length ?? null,
        ...(r.control ? { baseline: r.control.baseline?.verdict ?? "invalid" } : {}),
    };
}
