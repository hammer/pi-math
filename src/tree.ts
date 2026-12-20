import { z } from "zod";
import { randomUUID } from "node:crypto";
import { Broker, BudgetError, seededRandom, sample, settleAll } from "./inference.ts";
import { generationFor, reviewSchemaFor, resolutionsFor, type Bundle, type Objection, type Config, type IssueSchema } from "./schema.ts";
const PERSPECTIVES = ["constructive proof", "extremal and boundary cases", "alternative representation", "reduction to known results", "algebraic or invariant approach", "counterexample and minimal hypotheses"];
const ATTACK = "Independently attack the current artifact. Check target mismatch, hidden hypotheses, circular reasoning, undeclared dependencies, citations, boundary cases and unexecuted computational claims. Test each example against each hypothesis. Do not repair the artifact. Every serious objection needs a concrete claim and reason. Review all inherited objections against the current text. Resolve one only with a specific mathematical argument or an explicit explanation that the revised artifact no longer uses the attacked claim. Copy the entire inheritedObjections[].id verbatim into resolved. With no inherited objections return resolved=[]. Put new concerns in issues. Never resolve by vote or agreement. Return section IDs for cross-section defects. An empty objection list is not certification.";

export interface TreeOptions<T> {
    validate?: (value: T) => void;
    intrinsicIssues?: (value: T) => z.infer<typeof IssueSchema>[];
    preserveAllObjections?: boolean;
    inheritedObjections?: Objection[];
}
class RejectedDraft extends Error {
    constructor(readonly draft: unknown, cause: unknown) {
        super(cause instanceof Error ? cause.message : String(cause), { cause });
    }
}
/** Minimum for a single tree, excluding retries, curation and other trees in the invocation. */
export function stageBudget(stage: string, config: Config, tree = config) {
    const leaves = tree.widths[0]!;
    const nodes = tree.widths.reduce((a, b) => a + b, 0);
    const cap = (role: string) => generationFor(config, `${stage}/${role}`).maxOutputTokens ?? config.maxOutputTokens;
    const calls = nodes * (1 + tree.reviewers);
    const tokens = leaves * cap("generate") + (nodes - leaves) * cap("synthesize") + nodes * tree.reviewers * cap("critic");
    const error = calls > config.maxCalls || tokens > config.maxReservedOutputTokens
        ? `requires at least ${calls} calls and ${tokens} reserved output tokens. Limits are ${config.maxCalls} calls and ${config.maxReservedOutputTokens} tokens. Try /math profile single or review the configured limits.`
        : null;
    return { calls, tokens, error };
}
export class StageRunner {
    private serial = 0;
    private runId = randomUUID();
    private random: () => number;
    readonly artifacts: Bundle<unknown>[] = [];
    constructor(readonly broker: Broker, readonly config: Config = broker.config, readonly onArtifact: (artifact: Bundle<unknown>) => Promise<void> = async () => { }) { this.random = seededRandom(config.seed); }
    checkBudget(stage: string) {
        const { error } = stageBudget(stage, this.broker.config, this.config);
        if (error) throw new BudgetError(`Stage ${stage} ${error}`);
    }
    async run<T>(stage: string, instruction: string, input: unknown, schema: z.ZodType<T>, options: TreeOptions<T> = {}): Promise<Bundle<T>> {
        this.checkBudget(stage);
        const stageId = `s-${this.runId}-${++this.serial}`;
        const targetObjections = new Map<string, Objection>();
        const merge = (groups: readonly (readonly Objection[])[]) => [...new Map(groups.flat().map(o => [o.id, o])).values()];
        const review = async (id: string, value: T, inherited: Objection[], proposedResolutions: {
            id: string;
            reason: string;
        }[], parents: string[]): Promise<Bundle<T>> => {
            const intrinsic = (options.intrinsicIssues?.(value) ?? []).map((issue, i) => ({ ...issue, id: `${id}-finding-${i}`, source: id }));
            const all = merge([inherited, intrinsic]);
            const reviewSchema = reviewSchemaFor(all);
            const instruction = ["explore", "gate"].includes(stage)
                ? `${ATTACK} This is a route assessment. Test whether each step would work. Full section proofs come later. Distinguish an unsupported central claim from a routine proof task.`
                : ATTACK;
            const reviews = await settleAll(Array.from({ length: this.config.reviewers }, async (_, i) => {
                const reviewId = `${id}-review-${i}`;
                const judgment = await askValidated(`${stage}/critic`, instruction, { task: input, artifact: value, inheritedObjections: all, proposedResolutions, perspective: PERSPECTIVES[i % PERSPECTIVES.length] }, reviewSchema);
                return { id: reviewId, review: judgment };
            }));
            // A discharge needs explicit agreement by every independent reviewer.
            // Human-overridden objections remain visibly preserved in the ledger (non-destructive).
            const resolved = new Set(reviews[0]!.review.resolved.map(r => r.id).filter(id => reviews.every(r => r.review.resolved.some(x => x.id === id))));
            const objections = all.filter(o => o.humanDisposition?.kind === "override" || !resolved.has(o.id));
            const normText = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
            const objKey = (o: Pick<Objection, "scope" | "sections" | "severity" | "claim" | "reason">) =>
                `${o.scope}|${[...o.sections].sort().join(",")}|${o.severity}|${normText(o.claim)}|${normText(o.reason)}`;
            const existingKeys = new Set(objections.map(objKey));
            for (const r of reviews) {
                for (const [i, issue] of r.review.issues.entries()) {
                    const key = objKey(issue);
                    if (existingKeys.has(key))
                        continue;
                    existingKeys.add(key);
                    objections.push({ ...issue, id: `${r.id}-issue-${i}`, source: r.id });
                }
                if (r.review.verdict !== "accept" && !r.review.issues.some(o => o.severity !== "minor")) {
                    const verdictObj = { id: `${r.id}-verdict`, source: r.id, claim: "Reviewer did not accept this artifact", reason: r.review.summary, severity: "major" as const, scope: "artifact" as const, sections: [] as string[] };
                    const key = objKey(verdictObj);
                    if (!existingKeys.has(key)) {
                        existingKeys.add(key);
                        objections.push(verdictObj);
                    }
                }
            }
            for (const o of objections)
                if (o.scope === "target" || o.source === "human" || o.humanDisposition?.kind === "override" || options.preserveAllObjections)
                    targetObjections.set(o.id, o);
            const result: Bundle<T> = { id, value, objections, reviews, parents };
            this.artifacts.push(result);
            await this.onArtifact(result);
            return result;
        };
        // Retry only our own schema and draft rejections. Transport, cancellation,
        // budget and audit persistence failures must stop the stage.
        const askValidated = async <V>(role: string, prompt: string, payload: Record<string, unknown>, responseSchema: z.ZodType<V>, extract?: (response: V) => T): Promise<V> => {
            const validate = (response: V) => {
                if (!extract || !options.validate) return;
                const draft = extract(response);
                try { options.validate(draft); }
                catch (error) { throw new RejectedDraft(draft, error); }
            };
            let feedback: string | null = null, rejectedDraft: unknown;
            for (let attempt = 0; attempt < this.config.maxSectionAttempts; attempt++) {
                const last = attempt === this.config.maxSectionAttempts - 1;
                const instructions = feedback === null ? prompt : `${prompt}\nA local validator rejected the previous draft: ${feedback}\nReturn a corrected draft that satisfies this requirement exactly.`;
                try {
                    return await this.broker.ask(role, instructions, feedback === null ? payload : { ...payload, rejectedDraft }, responseSchema, validate);
                }
                catch (error) {
                    if (error instanceof RejectedDraft) {
                        if (last) throw error.cause;
                        feedback = error.message;
                        rejectedDraft = error.draft;
                    }
                    else if (!last && error instanceof z.ZodError && "auditId" in error) {
                        feedback = JSON.stringify(error.issues);
                        rejectedDraft = undefined;
                    }
                    else throw error;
                }
            }
            throw new Error("Unreachable: maxSectionAttempts is at least one");
        };
        let population = await settleAll(Array.from({ length: this.config.widths[0]! }, async (_, i) => {
            const id = `${stageId}-leaf-${i}`;
            const value = await askValidated(`${stage}/generate`, instruction, { task: input, perspective: PERSPECTIVES[i % PERSPECTIVES.length], candidate: i }, schema, v => v);
            return review(id, value, options.inheritedObjections ?? [], [], []);
        }));
        for (let level = 1; level < this.config.widths.length; level++) {
            const groups = Array.from({ length: this.config.widths[level]! }, () => sample(population, this.config.sampleSize, this.random));
            const isRoot = level === this.config.widths.length - 1;
            population = await settleAll(groups.map(async (group, i) => {
                const id = `${stageId}-level-${level}-${i}`;
                const inherited = merge([...group.map(c => c.objections), ...(isRoot ? [[...targetObjections.values()]] : [])]);
                const responseSchema = z.object({ value: schema, resolutions: resolutionsFor(inherited, "aggregator") }).strict();
                const result = await askValidated(`${stage}/synthesize`, `${instruction}\nConstruct one new artifact from the sampled candidates AND critiques. Combine compatible mathematics, preserve useful minority routes, and retain uncertainty. Supply a disposition for any inherited objection you believe is repaired, refuted or irrelevant. Copy its full ID exactly. Return resolutions=[] if none. A separate reviewer decides whether it is discharged.`, { task: input, candidates: group, inheritedObjections: inherited }, responseSchema, r => r.value);
                return review(id, result.value, inherited, result.resolutions, group.map(g => g.id));
            }));
        }
        return population[0]!;
    }
}
