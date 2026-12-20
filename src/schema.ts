import { z } from "zod";
export const Text = z.string().trim().min(1).max(60000);
export const ShortText = z.string().trim().min(1).max(1200);
export const Id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/);
export const Strings = z.array(Text).max(100);
export const Severity = z.enum(["minor", "major", "fatal"]);
export const MotivationSchema = z.object({
    keyIdea: ShortText,
    whyThisMove: ShortText,
    rejectedNaive: ShortText.optional(),
    generalizationHint: ShortText.optional(),
}).strict();
export type Motivation = z.infer<typeof MotivationSchema>;
export const HumanDispositionSchema = z.object({
    kind: z.enum(["responded", "override"]),
    argument: Text,
    at: Text,
    artifactHash: Text,
}).strict();
export type HumanDisposition = z.infer<typeof HumanDispositionSchema>;
export const IssueSchema = z.object({
    claim: Text, reason: Text, severity: Severity,
    scope: z.enum(["artifact", "target", "strategy", "section"]),
    sections: z.array(Id).max(100),
}).strict();
export const ObjectionSchema = IssueSchema.extend({ id: Id, source: Id, humanDisposition: HumanDispositionSchema.optional() });
export type Objection = z.infer<typeof ObjectionSchema>;
export const ResolutionSchema = z.object({ id: Id, reason: Text }).strict();
export const ReviewSchema = z.object({
    verdict: z.enum(["accept", "revise", "reject"]),
    summary: Text, issues: z.array(IssueSchema).max(100),
    resolved: z.array(ResolutionSchema).max(100),
}).strict();
export type Review = z.infer<typeof ReviewSchema>;
/** Constrain native decoding and validate the same exact IDs for prompt-only workers. */
export function resolutionsFor(inherited: readonly Objection[], role: "reviewer" | "aggregator") {
    const message = role === "reviewer" ? "Reviewer attempted to resolve an unknown objection" : "Aggregator referenced an unknown objection";
    if (!inherited.length)
        return z.array(ResolutionSchema).max(0, `${message}. No objections were inherited. Return an empty array.`);
    const id = z.enum(inherited.map(o => o.id), { error: `${message}. Copy a full ID from inheritedObjections.` });
    return z.array(ResolutionSchema.extend({ id })).max(100);
}
export function reviewSchemaFor(inherited: readonly Objection[]) {
    return ReviewSchema.extend({ resolved: resolutionsFor(inherited, "reviewer") });
}
export function bundleSchema<T extends z.ZodType>(value: T) {
    return z.object({
        id: Id, value, objections: z.array(ObjectionSchema),
        reviews: z.array(z.object({ id: Id, review: ReviewSchema }).strict()),
        parents: z.array(Id),
    }).strict();
}
export interface Bundle<T> {
    id: string;
    value: T;
    objections: Objection[];
    reviews: {
        id: string;
        review: Review;
    }[];
    parents: string[];
}
export const ObligationSchema = z.object({
    id: Id, statement: Text, severity: Severity, path: Text,
}).strict();
export const StrategySchema = z.object({
    target: Text, mechanism: Text, hypotheses: Strings,
    lemmas: Strings, bottleneck: Text,
    gateway: z.object({ test: Text, ifPass: Text, ifFail: Text }).strict(),
    alternatives: z.array(Text).max(2),
    obligations: z.array(ObligationSchema).max(100),
    evidence: Strings,
    motivation: MotivationSchema.optional(),
}).strict();
export type Strategy = z.infer<typeof StrategySchema>;
export const GateSchema = z.object({
    decision: z.enum(["ready", "with-obligations", "explore", "reject"]),
    stableArchitecture: z.boolean(), reason: Text,
    obligations: z.array(ObligationSchema).max(100),
}).strict();
export type Gate = z.infer<typeof GateSchema>;
export const TaskSchema = z.object({
    id: Id, title: Text, task: Text, dependsOn: z.array(Id).max(100),
    obligations: z.array(Id).max(100),
}).strict();
export type ProofTask = z.infer<typeof TaskSchema>;
export const PlanSchema = z.object({
    title: Text, abstract: Text, conclusionId: Id,
    sections: z.array(TaskSchema).min(1).max(64),
}).strict();
export type ProofPlan = z.infer<typeof PlanSchema>;
export const SectionSchema = z.object({
    body: Text, claimedResult: Text,
    status: z.enum(["complete", "partial", "blocked"]),
    assumptions: Strings, usedDependencies: z.array(Id).max(64),
    gaps: Strings,
    motivation: MotivationSchema.optional(),
}).strict();
export type Section = z.infer<typeof SectionSchema>;
/** Constrain generation only. Stored sections still use the general schema. */
export function sectionSchemaFor(assumptions: readonly string[], dependencies: readonly string[]) {
    return SectionSchema.extend({
        assumptions: SectionSchema.shape.assumptions.length(assumptions.length,
            "Section changed the hypotheses. Copy task.assumptions exactly, including [] when empty."),
        usedDependencies: dependencies.length
            ? z.array(z.enum(dependencies, { error: "Section used an undeclared dependency" })).max(64)
            : SectionSchema.shape.usedDependencies.max(0, "Section used an undeclared dependency. Return usedDependencies=[]."),
    });
}
export const FeatureName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
// The model proposes data, never a program. Integer expressions are parsed with
// the same bounded, typed interpreter as math_check before any evaluation.
const Integer = z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const Vector = z.array(Integer).min(1).max(16);
const Points = z.array(Vector).min(2).max(32);
export const ExampleSchema = z.object({
    quote: ShortText,
    explanation: ShortText,
    test: z.discriminatedUnion("kind", [
        z.object({
            kind: z.literal("integer"),
            domains: z.array(z.object({ name: FeatureName, values: z.array(Integer).min(1).max(64) }).strict()).min(1).max(8),
            premises: z.array(z.unknown()).max(8), conclusion: z.unknown(),
        }).strict(),
        z.object({ kind: z.literal("interior"), points: Points }).strict(),
        z.object({ kind: z.literal("positive"), points: Points, normal: Vector }).strict(),
        z.object({ kind: z.literal("tie"), points: Points, weights: z.array(Integer).min(2).max(32),
            relation: z.array(Integer).min(2).max(32) }).strict(),
    ]),
}).strict();
export type Example = z.infer<typeof ExampleSchema>;
export const VerificationSchema = z.object({
    verdict: z.enum(["accept", "revise", "reexplore"]),
    summary: Text,
    defects: z.array(IssueSchema).max(100),
    counterexamples: z.array(ExampleSchema.extend({ section: Id })).max(4).optional(),
}).strict();
export type Verification = z.infer<typeof VerificationSchema>;
export const RevisionSchema = z.object({
    action: z.enum(["sections", "outline", "reexplore"]),
    reason: Text, affected: z.array(Id).max(64),
    plan: PlanSchema.nullable(),
}).strict();
export type Revision = z.infer<typeof RevisionSchema>;
export const KnowledgeSchema = z.object({
    id: Id, kind: z.enum(["lemma", "failure", "reference", "observation", "definition", "abstraction", "interface", "analogy", "obstruction"]),
    statement: Text, hypotheses: Strings,
    status: z.enum(["unverified", "model-reviewed", "computed", "human-reviewed"]),
    sources: Strings.min(1), caveats: Strings,
}).strict();
export type Knowledge = z.infer<typeof KnowledgeSchema>;
/** Defaults are resolved at dispatch so old checkpoints retain their meaning. */
export const GenerationSchema = z.object({
    reasoning: z.union([z.enum(["auto", "default", "off", "minimal", "low", "medium", "high", "xhigh", "max"]), z.number().int().min(1).max(100)]).optional(),
    maxOutputTokens: z.number().int().min(128).max(524288).optional(),
    contextWindow: z.number().int().min(1024).max(2000000).optional(),
    thinkingBudget: z.number().int().min(128).max(523264).optional(),
    finalAnswerReserve: z.number().int().min(128).max(32768).optional(),
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().min(0).max(1).optional(),
    topK: z.number().int().min(0).max(1000).optional(),
    minP: z.number().min(0).max(1).optional(),
    structuredOutput: z.enum(["prompt", "json-schema", "json-schema-compact"]).optional(),
}).strict();
export type Generation = z.infer<typeof GenerationSchema>;
/** More specific fields override less specific fields; model selection remains separate. */
export function generationFor(config: Config, role: string): Generation {
    const [stage, suffix] = role.split("/");
    return Object.assign({}, config.generation.default, config.generation[stage!], suffix ? config.generation[suffix] : undefined, config.generation[role]);
}
export const ConfigSchema = z.object({
    widths: z.array(z.number().int().min(1).max(128)).min(1).max(8).default([4, 2, 1]),
    abstractionWidths: z.array(z.number().int().min(1).max(128)).min(1).max(8).optional(),
    sampleSize: z.number().int().min(1).max(128).default(3),
    // Missing in existing checkpoints, whose groups are sampled independently.
    grouping: z.enum(["independent", "balanced"]).optional(),
    observeRepetition: z.boolean().optional(),
    reviewers: z.number().int().min(1).max(4).default(1),
    concurrency: z.number().int().min(1).max(16).default(3),
    maxCalls: z.number().int().min(1).max(10000).default(160),
    maxOutputTokens: z.number().int().min(128).max(524288).default(4096),
    maxReservedOutputTokens: z.number().int().min(128).max(100000000).default(655360),
    maxInputChars: z.number().int().min(1000).max(2000000).default(240000),
    // Long reasoning runs can take an hour on one GPU. Keep the short default.
    timeoutMs: z.number().int().min(10).max(86_400_000).default(120000),
    maxSectionAttempts: z.number().int().min(1).max(20).default(3),
    maxRounds: z.number().int().min(1).max(100).default(5),
    seed: z.number().int().min(0).max(0xffffffff).default(1729),
    models: z.record(z.string(), z.object({ provider: Text, id: Text }).strict()).default({}),
    generation: z.record(z.string(), GenerationSchema).default({}),
    localOnly: z.boolean().default(false),
    captureMotivation: z.boolean().optional(),
    maxActiveTheory: z.number().int().min(1).max(24).optional(),
}).strict()
    .refine(c => c.widths.at(-1) === 1, "The aggregation tree must end in one root")
    .refine(c => !c.abstractionWidths || c.abstractionWidths.at(-1) === 1, "The abstraction aggregation tree must end in one root");
export type Config = z.infer<typeof ConfigSchema>;
export const DEFAULT_CONFIG = ConfigSchema.parse({});
/** Runtime defaults resolved at dispatch so presets and v1 checkpoints remain unchanged. */
export function abstractionWidthsFor(config: Config): number[] {
    if (config.abstractionWidths)
        return [...config.abstractionWidths];
    return config.widths.length === 1 && config.widths[0] === 1 ? [1] : [2, 1];
}
export function captureMotivationFor(config: Config): boolean {
    return config.captureMotivation ?? true;
}
export function maxActiveTheoryFor(config: Config): number {
    return config.maxActiveTheory ?? 12;
}
export const SteeringNoteSchema = z.object({
    text: Text,
    at: Text,
    artifactHash: Text,
}).strict();
export const ProgressSchema = z.object({
    status: z.enum(["pending", "accepted", "failed"]),
    attempts: z.number().int().nonnegative(),
    candidate: bundleSchema(SectionSchema).nullable(),
    previous: z.array(bundleSchema(SectionSchema)),
    failure: z.string().nullable(),
    author: z.enum(["model", "human", "co-authored"]).optional(),
    pinned: z.boolean().optional(),
    steering: z.array(SteeringNoteSchema).max(32).optional(),
    pendingObjections: z.array(ObjectionSchema).max(100).optional(),
}).strict();
export type Progress = z.infer<typeof ProgressSchema>;
export function sectionAuthor(progress: Pick<Progress, "author"> | undefined): "model" | "human" | "co-authored" {
    return progress?.author ?? "model";
}
export const CorrectionSchema = z.object({
    section: Id, base: Text, guidance: Text, candidate: bundleSchema(SectionSchema), digest: Text,
}).strict();
export type Correction = z.infer<typeof CorrectionSchema>;
export const StateSchema = z.object({
    version: z.literal(1), id: Id, revision: z.number().int().nonnegative(),
    createdAt: Text, problem: Text, assumptions: Strings,
    phase: z.enum(["explore", "gate", "awaiting-route", "decompose", "awaiting-plan", "solve", "verify", "revise", "awaiting-acceptance", "accepted", "blocked"]),
    round: z.number().int().nonnegative(),
    config: ConfigSchema,
    strategy: bundleSchema(StrategySchema).nullable(),
    gate: bundleSchema(GateSchema).nullable(),
    plan: PlanSchema.nullable(),
    sections: z.record(Id, ProgressSchema),
    correction: CorrectionSchema.optional(),
    verification: bundleSchema(VerificationSchema).nullable(),
    pendingReviewObjections: z.array(ObjectionSchema).optional(),
    knowledge: z.array(KnowledgeSchema),
    archives: z.array(z.object({
        round: z.number().int(), problem: Text, draft: z.string(),
        strategy: bundleSchema(StrategySchema).nullable(),
        gate: bundleSchema(GateSchema).nullable().optional(),
        verification: bundleSchema(VerificationSchema).nullable(),
    }).strict()),
    decisions: z.array(z.object({
        kind: z.enum(["route", "plan", "accept", "amend", "retry", "reexplore", "premise", "edit", "steer", "objection", "align", "theory"]),
        artifactHash: Text, reason: Text, at: Text,
    }).strict()),
    failure: z.string().nullable(),
}).strict();
export type ResearchState = z.infer<typeof StateSchema>;
export function parseJson<T>(raw: string, schema: z.ZodType<T>): T {
    const trimmed = raw.trim();
    const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(trimmed);
    return schema.parse(JSON.parse(fenced ? fenced[1]! : trimmed));
}
export function serious(objections: readonly Objection[]): boolean {
    return objections.some(o => o.severity !== "minor" && o.humanDisposition?.kind !== "override");
}
export function overriddenObjections(objections: readonly Objection[]): Objection[] {
    return objections.filter(o => o.humanDisposition?.kind === "override");
}
export function formatZodError(error: z.ZodError, context?: string): string {
    const tagged = error as z.ZodError & { workerRole?: string; auditId?: string };
    const ctx = context ?? tagged.workerRole;
    const items = error.issues.slice(0, 5).map(issue => {
        const path = issue.path.length ? `"${issue.path.join(".")}"` : "(root)";
        return `${path}: ${issue.message}`;
    });
    const extra = error.issues.length > 5 ? ` (+${error.issues.length - 5} more)` : "";
    const prefix = ctx ? `Invalid structured output from ${ctx}` : "Validation failed";
    const auditNote = tagged.auditId ? ` (audit ${tagged.auditId})` : "";
    return `${prefix}: ${items.join("; ")}${extra}${auditNote}`;
}
export function resolveIdPrefix(ids: readonly string[], query: string, label: string): string {
    const q = query.trim();
    if (!q)
        throw new Error(`Unknown ${label} ${query}`);
    if (ids.includes(q))
        return q;
    const exactCase = ids.filter(id => id.startsWith(q));
    const matches = exactCase.length ? exactCase : ids.filter(id => id.toLowerCase().startsWith(q.toLowerCase()));
    if (matches.length === 1)
        return matches[0]!;
    if (matches.length > 1)
        throw new Error(`Ambiguous ${label} prefix "${q}" matches ${matches.length} entries (${matches.slice(0, 5).join(", ")}). Supply more characters.`);
    throw new Error(`Unknown ${label} ${q}`);
}
