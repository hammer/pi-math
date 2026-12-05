import { z } from "zod";
import { StateSchema, ConfigSchema, Id, Text, type ResearchState } from "./schema.ts";
import { ObjectStore, type BranchEntry } from "./store.ts";
import { DatasetSchema, ControlsSchema, DiscoveryDiagnosticsSchema, MechanismSchema, parseDataset, checkedFeedback, type DiscoveryState } from "./discovery.ts";
import { ExprSchema, FeatureName, parseExpr, validateDefinitionEnv } from "./expressions.ts";
import type { CertificateTree } from "./certificate.ts";
const Address = z.string().regex(/^[a-f0-9]{64}$/);
const CertificateTreeSchema: z.ZodType<CertificateTree> = z.lazy(() => z.union([
    z.object({ kind: z.literal("linear"), weights: z.array(z.string().max(10000)).max(160) }).strict(),
    z.object({ kind: z.literal("and"), left: CertificateTreeSchema, right: CertificateTreeSchema }).strict(),
    z.object({ kind: z.literal("implies"), consequent: CertificateTreeSchema }).strict(),
]));
const FeedbackSchema = z.object({
    outcome: z.enum(["certified", "lean-checked", "unknown", "error"]), rho: z.union([z.literal(0), z.literal(1)]), statementHash: Address, premisesHash: Address, explanation: z.string(),
    certificate: z.object({ version: z.literal(1), statementHash: Address, premisesHash: Address, tree: CertificateTreeSchema }).strict().optional(),
    execution: z.object({ sourceHash: Address, stdout: z.string(), stderr: z.string(), exitCode: z.number().nullable(), durationMs: z.number().nonnegative() }).strict().optional(),
}).strict();
const DiscoverySchema = z.object({
    version: z.literal(1), id: z.string().uuid(), dataset: DatasetSchema,
    rounds: z.array(z.object({
        index: z.number().int().nonnegative(), premises: z.array(ExprSchema), weightsBefore: DatasetSchema.shape.patches, weightsAfter: DatasetSchema.shape.patches,
        controls: ControlsSchema, atoms: z.array(z.object({ id: z.string(), expression: ExprSchema, description: z.string(), patch: z.string(), accuracy: z.number().min(0).max(1) }).strict()),
        conjecture: ExprSchema, rationale: z.string(),
        mechanism: MechanismSchema.optional(),
        diagnostics: DiscoveryDiagnosticsSchema.optional(),
        evidence: z.object({ tested: z.number().int().nonnegative(), counterexamples: z.array(z.string()), allDataTrue: z.boolean(), accuracy: z.number().min(0).max(1), nondegenerate: z.boolean(), reasons: z.array(z.string()) }).strict(),
        proof: FeedbackSchema, reward: z.object({ conjecturer: z.number().finite(), skeptic: z.number().finite() }).strict(), skepticReason: z.string(),
    }).strict()).max(50),
    definitions: z.array(z.object({ name: z.string(), expression: ExprSchema, meaning: z.string(), round: z.number().int().nonnegative() }).strict()),
    activeDefinitions: z.record(FeatureName, ExprSchema).optional(),
    controls: ControlsSchema, status: z.enum(["active", "candidate-found", "exhausted"]), maxRounds: z.number().int().min(1).max(50),
    ablations: z.object({ dynamicData: z.boolean(), proofFeedback: z.boolean(), controller: z.boolean() }).strict(),
}).strict();
export const SettingsSchema = z.object({
    inference: ConfigSchema.default(() => ConfigSchema.parse({})),
    discoveryPolicy: z.enum(["model", "symbolic"]).default("model"),
    discoveryRounds: z.number().int().min(1).max(50).default(10),
    lean: z.object({ project: z.string().min(1), timeoutMs: z.number().int().min(100).max(300000).default(30000) }).strict().nullable().default(null),
}).strict();
export type Settings = z.infer<typeof SettingsSchema>;
export const AlignmentRecordSchema = z.object({
    targetId: Id,
    contentHash: Address,
    status: z.enum(["human-aligned", "disputed"]),
    reason: Text,
    at: Text,
}).strict();
export type AlignmentRecord = z.infer<typeof AlignmentRecordSchema>;
const HumanEventSchema = z.object({ action: z.string(), reason: z.string(), at: z.string(), artifactHash: Address }).strict();
const WorkbenchBaseShape = {
    proof: StateSchema.nullable(),
    discovery: DiscoverySchema.nullable(),
    settings: SettingsSchema,
    audit: z.array(Address),
    artifacts: z.array(Address),
    evidence: z.array(Address),
    pastRuns: z.array(Address),
    humanEvents: z.array(HumanEventSchema),
};
export const WorkbenchV1Schema = z.object({
    version: z.literal(1),
    ...WorkbenchBaseShape,
}).strict();
export const WorkbenchV2Schema = z.object({
    version: z.literal(2),
    ...WorkbenchBaseShape,
    theory: z.record(Id, Address),
    activeTheory: z.array(Id).max(24),
    abstractions: z.array(Address),
    alignments: z.record(Id, AlignmentRecordSchema),
}).strict();
export type WorkbenchV1 = z.infer<typeof WorkbenchV1Schema>;
export interface Workbench {
    version: 2;
    proof: ResearchState | null;
    discovery: DiscoveryState | null;
    settings: Settings;
    audit: string[];
    artifacts: string[];
    evidence: string[];
    pastRuns: string[];
    humanEvents: {
        action: string;
        reason: string;
        at: string;
        artifactHash: string;
    }[];
    theory: Record<string, string>;
    activeTheory: string[];
    abstractions: string[];
    alignments: Record<string, AlignmentRecord>;
}
export function emptyWorkbench(): Workbench {
    return {
        version: 2, proof: null, discovery: null, settings: SettingsSchema.parse({}),
        audit: [], artifacts: [], evidence: [], pastRuns: [], humanEvents: [],
        theory: {}, activeTheory: [], abstractions: [], alignments: {},
    };
}
/** Pure, lossless in-memory upgrader from immutable v1 checkpoints to v2 workbench state. */
export function migrateWorkbenchV1toV2(v1: WorkbenchV1): Workbench {
    return {
        ...v1,
        version: 2,
        discovery: v1.discovery as DiscoveryState | null,
        theory: {},
        activeTheory: [],
        abstractions: [],
        alignments: {},
    };
}
function validateDiscoveryInvariants(d: DiscoveryState): void {
    parseDataset(d.dataset);
    const defs = d.activeDefinitions ?? {};
    if (Object.keys(defs).length)
        validateDefinitionEnv(defs, d.dataset.features);
    for (const round of d.rounds) {
        parseExpr(round.conjecture, d.dataset.features, defs);
        round.premises.forEach(p => parseExpr(p, d.dataset.features, defs));
        checkedFeedback(round.conjecture, round.premises, round.proof, defs);
    }
    if (d.status === "candidate-found" && !(d.rounds.at(-1)?.proof.rho === 1 && d.rounds.at(-1)?.evidence.nondegenerate))
        throw new Error("Invalid discovery termination claim");
}
export function parseWorkbench(raw: unknown): Workbench {
    if (!raw || typeof raw !== "object" || !("version" in raw))
        throw new Error("Malformed workbench: missing schema version");
    const version = (raw as { version: unknown }).version;
    let w: Workbench;
    if (version === 1)
        w = migrateWorkbenchV1toV2(WorkbenchV1Schema.parse(raw));
    else if (version === 2)
        w = WorkbenchV2Schema.parse(raw) as Workbench;
    else
        throw new Error(`Unsupported workbench schema version: ${String(version)}`);
    if (w.discovery)
        validateDiscoveryInvariants(w.discovery);
    if (new Set(w.activeTheory).size !== w.activeTheory.length)
        throw new Error("Duplicate active theory entries");
    for (const id of w.activeTheory)
        if (!Object.hasOwn(w.theory, id))
            throw new Error(`Active theory references unknown entry ${id}`);
    return w;
}
export const WORKBENCH_TYPE = "pi-math/workbench-v1";
export const WORKBENCH_TYPE_V2 = "pi-math/workbench-v2";
export function isWorkbenchEntry(entry: BranchEntry): boolean {
    return entry.type === "custom" && (entry.customType === WORKBENCH_TYPE || entry.customType === WORKBENCH_TYPE_V2);
}
export async function restoreWorkbench(store: ObjectStore, branch: readonly BranchEntry[]): Promise<Workbench> {
    const entry = [...branch].reverse().find(isWorkbenchEntry);
    if (!entry)
        return emptyWorkbench();
    if (entry.customType === WORKBENCH_TYPE_V2) {
        const ref = z.object({ version: z.literal(2), hash: Address }).strict().parse(entry.data);
        const raw = await store.get(ref.hash);
        if (!raw || typeof raw !== "object" || (raw as { version?: unknown }).version !== 2)
            throw new Error("Workbench v2 checkpoint points to a non-v2 object");
        return parseWorkbench(raw);
    }
    const ref = z.object({ version: z.literal(1), hash: Address }).strict().parse(entry.data);
    return parseWorkbench(await store.get(ref.hash));
}
