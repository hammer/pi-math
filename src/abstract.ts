import { z } from "zod";
import { Broker } from "./inference.ts";
import { StageRunner } from "./tree.ts";
import { PROMPTS } from "./prompts.ts";
import { abstractionWidthsFor, Id, serious, Strings, Text, type Bundle, type ResearchState } from "./schema.ts";
import { ObjectStore, hash } from "./store.ts";
import { emptyReuse, NonExampleSchema, putTheoryEntry, slugifyTheoryId, TheoryEntrySchema, WitnessSchema, type TheoryEntry, type TheoryHost } from "./theory.ts";
import { currentProofHash } from "./coauthor.ts";

export const GeneralizationCandidateSchema = z.object({
    id: Id,
    title: Text,
    generalizedStatement: Text,
    retainedHypotheses: Strings,
    droppedHypotheses: z.array(z.object({
        hypothesis: Text,
        whyUnused: Text,
        boundaryProbe: Text,
    }).strict()).max(16),
    abstractedObjects: z.array(z.object({
        concrete: Text,
        abstractInterface: Text,
        minimalAxioms: Strings,
    }).strict()).max(16),
    witnesses: z.array(WitnessSchema).min(1).max(16),
    nonExamples: z.array(NonExampleSchema).min(1).max(16),
    testableConsequence: Text,
    caveats: Strings,
}).strict();
export type GeneralizationCandidate = z.infer<typeof GeneralizationCandidateSchema>;

export const GeneralizationReportSchema = z.object({
    sourceTarget: Text,
    usedAssumptions: Strings,
    unusedAssumptions: Strings,
    candidates: z.array(GeneralizationCandidateSchema).min(1).max(6),
    summary: Text,
}).strict();
export type GeneralizationReport = z.infer<typeof GeneralizationReportSchema>;

export const RefactorCandidateSchema = z.object({
    id: Id,
    kind: z.enum(["definition", "abstraction", "interface", "lemma"]),
    title: Text,
    statement: Text,
    hypotheses: Strings,
    extractedFromSections: z.array(Id).min(1).max(32),
    witnesses: z.array(WitnessSchema).min(1).max(16),
    nonExamples: z.array(NonExampleSchema).min(1).max(16),
    compressionRationale: Text,
    caveats: Strings,
}).strict();
export type RefactorCandidate = z.infer<typeof RefactorCandidateSchema>;

export const RefactorReportSchema = z.object({
    sourceTarget: Text,
    groundUpDiagnosis: Text,
    extracted: z.array(RefactorCandidateSchema).min(1).max(8),
    refactoredOutlineSummary: Text,
}).strict();
export type RefactorReport = z.infer<typeof RefactorReportSchema>;

export interface AbstractionWorkbenchHost extends TheoryHost {
    abstractions: string[];
}

function assertDigestibleProof(state: ResearchState): void {
    if (!state.plan)
        throw new Error("A proof plan with at least one accepted section is required for post-proof digestion");
    const accepted = Object.values(state.sections).filter(s => s.status === "accepted" && s.candidate);
    if (!accepted.length)
        throw new Error("At least one accepted section is required before running generalization or refactoring");
}

function buildDigestionContext(state: ResearchState, externalDiagnostics: readonly string[] = []) {
    return {
        problem: state.problem,
        assumptions: state.assumptions,
        mechanism: state.strategy?.value.mechanism ?? null,
        strategyMotivation: state.strategy?.value.motivation ?? null,
        plan: state.plan,
        sections: state.plan!.sections.map(task => {
            const p = state.sections[task.id];
            return {
                id: task.id,
                title: task.title,
                task: task.task,
                dependsOn: task.dependsOn,
                status: p?.status ?? "pending",
                claimedResult: p?.candidate?.value.claimedResult ?? null,
                usedDependencies: p?.candidate?.value.usedDependencies ?? [],
                assumptions: p?.candidate?.value.assumptions ?? [],
                motivation: p?.candidate?.value.motivation ?? null,
                body: p?.candidate?.value.body ?? null,
            };
        }),
        ...(externalDiagnostics.length ? { externalDiagnostics } : {}),
    };
}

/** Deterministic anti-fluff validator for vertical generalization candidates. */
export function validateGeneralizationReport(report: GeneralizationReport, state: ResearchState): void {
    if (report.sourceTarget !== state.problem)
        throw new Error(`Generalization report changed sourceTarget: expected ${JSON.stringify(state.problem)}, got ${JSON.stringify(report.sourceTarget)}`);
    const ids = new Set<string>();
    for (const c of report.candidates) {
        if (ids.has(c.id))
            throw new Error(`Duplicate generalization candidate ID ${c.id}`);
        ids.add(c.id);
        if (c.generalizedStatement.trim() === state.problem.trim())
            throw new Error(`Candidate ${c.id} repeats the original statement verbatim without generalizing`);
        if (!c.droppedHypotheses.length && !c.abstractedObjects.length)
            throw new Error(`Candidate ${c.id} must drop at least one unused hypothesis or abstract at least one concrete object`);
        if (!c.witnesses.length || !c.nonExamples.length)
            throw new Error(`Candidate ${c.id} requires at least one witness and one non-example`);
    }
}

/** Deterministic anti-fluff validator for modular refactoring candidates. */
export function validateRefactorReport(report: RefactorReport, state: ResearchState): void {
    if (report.sourceTarget !== state.problem)
        throw new Error(`Refactor report changed sourceTarget: expected ${JSON.stringify(state.problem)}, got ${JSON.stringify(report.sourceTarget)}`);
    const knownSections = new Set(state.plan?.sections.map(s => s.id) ?? []);
    const ids = new Set<string>();
    for (const c of report.extracted) {
        if (ids.has(c.id))
            throw new Error(`Duplicate extracted artifact ID ${c.id}`);
        ids.add(c.id);
        for (const sec of c.extractedFromSections)
            if (!knownSections.has(sec))
                throw new Error(`Extracted artifact ${c.id} references unknown section ${sec}`);
        if (["definition", "abstraction", "interface"].includes(c.kind) && (!c.witnesses.length || !c.nonExamples.length))
            throw new Error(`Extracted ${c.kind} ${c.id} requires at least one witness and one non-example`);
    }
}

function leanRunner(broker: Broker, onArtifact?: (artifact: Bundle<unknown>) => Promise<void>): StageRunner {
    const leanConfig = { ...broker.config, widths: abstractionWidthsFor(broker.config) };
    return new StageRunner(broker, leanConfig, onArtifact);
}

/** Run post-proof hypothesis/constant generalization with adversarial boundary stress-testing. */
export async function generalizeProof(state: ResearchState, broker: Broker, options: { externalDiagnostics?: readonly string[]; onArtifact?: (artifact: Bundle<unknown>) => Promise<void> } = {}): Promise<Bundle<GeneralizationReport>> {
    assertDigestibleProof(state);
    const runner = leanRunner(broker, options.onArtifact);
    return runner.run(
        "generalize",
        PROMPTS.generalize,
        buildDigestionContext(state, options.externalDiagnostics),
        GeneralizationReportSchema,
        {
            validate: report => validateGeneralizationReport(report, state),
            preserveAllObjections: true,
        },
    );
}

/** Run post-proof modular refactoring to factor "ground-up" arguments into reusable components. */
export async function refactorProof(state: ResearchState, broker: Broker, options: { externalDiagnostics?: readonly string[]; onArtifact?: (artifact: Bundle<unknown>) => Promise<void> } = {}): Promise<Bundle<RefactorReport>> {
    assertDigestibleProof(state);
    const runner = leanRunner(broker, options.onArtifact);
    return runner.run(
        "refactor",
        PROMPTS.refactor,
        buildDigestionContext(state, options.externalDiagnostics),
        RefactorReportSchema,
        {
            validate: report => validateRefactorReport(report, state),
            preserveAllObjections: true,
        },
    );
}

/**
 * Persist a generalization report and emit unverified candidate TheoryEntry items.
 * Strictly non-transferable: concrete proof acceptance or formal certificates are NEVER copied.
 */
export async function recordGeneralizationInWorkbench(store: ObjectStore, host: AbstractionWorkbenchHost, state: ResearchState, bundle: Bundle<GeneralizationReport>): Promise<{ reportHash: string; createdIds: string[]; flaggedByCritics: boolean }> {
    const sourceHash = currentProofHash(state);
    const reportRecord = { version: 1, kind: "generalize" as const, sourceRunId: state.id, sourceHash, bundle, createdAt: new Date().toISOString() };
    const reportHash = await store.put(reportRecord);
    host.abstractions.push(reportHash);
    const createdIds: string[] = [];
    const flagged = serious(bundle.objections);
    const now = new Date().toISOString();
    for (const c of bundle.value.candidates) {
        const id = slugifyTheoryId("gen", c.id, hash({ sourceHash, statement: c.generalizedStatement }));
        const criticCaveats = bundle.objections.map(o => `Critic [${o.severity}]: ${o.claim} — ${o.reason}`);
        const failedBoundary = bundle.objections
            .filter(o => o.severity !== "minor")
            .map(o => ({ domain: state.problem.slice(0, 120), reason: `${o.claim}: ${o.reason}`, at: now }));
        const entry: TheoryEntry = TheoryEntrySchema.parse({
            version: 1,
            id,
            kind: c.abstractedObjects.length ? "abstraction" : "lemma",
            title: c.title,
            statement: c.generalizedStatement,
            hypotheses: c.retainedHypotheses,
            witnesses: c.witnesses,
            nonExamples: c.nonExamples,
            instantiations: [],
            evidenceClass: "proposed",
            status: "candidate",
            derivedFrom: [sourceHash, reportHash],
            dependsOn: [],
            sources: [bundle.id],
            caveats: [
                "Derived by post-proof generalization; does NOT inherit acceptance or formal certificates from the concrete theorem.",
                `Testable consequence: ${c.testableConsequence}`,
                ...c.caveats,
                ...criticCaveats,
            ],
            reuse: { ...emptyReuse(), failedInstantiations: failedBoundary },
            createdAt: now,
            updatedAt: now,
        });
        await putTheoryEntry(store, host, entry);
        createdIds.push(id);
    }
    return { reportHash, createdIds, flaggedByCritics: flagged };
}

/**
 * Persist a refactor report and emit unverified candidate helper lemmas/definitions/interfaces.
 * Strictly non-transferable: concrete proof acceptance or formal certificates are NEVER copied.
 */
export async function recordRefactorInWorkbench(store: ObjectStore, host: AbstractionWorkbenchHost, state: ResearchState, bundle: Bundle<RefactorReport>): Promise<{ reportHash: string; createdIds: string[]; flaggedByCritics: boolean }> {
    const sourceHash = currentProofHash(state);
    const reportRecord = { version: 1, kind: "refactor" as const, sourceRunId: state.id, sourceHash, bundle, createdAt: new Date().toISOString() };
    const reportHash = await store.put(reportRecord);
    host.abstractions.push(reportHash);
    const createdIds: string[] = [];
    const flagged = serious(bundle.objections);
    const now = new Date().toISOString();
    for (const c of bundle.value.extracted) {
        const id = slugifyTheoryId("ref", c.id, hash({ sourceHash, statement: c.statement }));
        const criticCaveats = bundle.objections.map(o => `Critic [${o.severity}]: ${o.claim} — ${o.reason}`);
        const entry: TheoryEntry = TheoryEntrySchema.parse({
            version: 1,
            id,
            kind: c.kind,
            title: c.title,
            statement: c.statement,
            hypotheses: c.hypotheses,
            witnesses: c.witnesses,
            nonExamples: c.nonExamples,
            instantiations: [],
            evidenceClass: "proposed",
            status: "candidate",
            derivedFrom: [sourceHash, reportHash],
            dependsOn: [],
            sources: [bundle.id, ...c.extractedFromSections],
            caveats: [
                "Extracted by post-proof refactoring; requires independent verification and human promotion.",
                `Compression rationale: ${c.compressionRationale}`,
                ...c.caveats,
                ...criticCaveats,
            ],
            reuse: emptyReuse(),
            createdAt: now,
            updatedAt: now,
        });
        await putTheoryEntry(store, host, entry);
        createdIds.push(id);
    }
    return { reportHash, createdIds, flaggedByCritics: flagged };
}

export function formatGeneralizationSummary(bundle: Bundle<GeneralizationReport>, createdIds: readonly string[]): string {
    const r = bundle.value;
    const lines = [
        `Post-proof Generalization Report (${createdIds.length} unverified candidate(s) recorded in Theory Registry)`,
        `Used assumptions: ${r.usedAssumptions.join("; ") || "none"} | Unused assumptions: ${r.unusedAssumptions.join("; ") || "none"}`,
        `Summary: ${r.summary}`,
        ...r.candidates.map((c, i) => `- ${createdIds[i] ?? c.id}: ${c.title} — ${c.generalizedStatement} (dropped ${c.droppedHypotheses.length} hyp, abstracted ${c.abstractedObjects.length} obj)`),
    ];
    if (bundle.objections.length)
        lines.push("Adversarial boundary objections (preserved on candidates):", ...bundle.objections.map(o => `- [${o.severity}] ${o.claim}: ${o.reason}`));
    lines.push("Note: Generalized candidates start unverified; inspect with /math theory show <id> and promote explicitly if sound.");
    return lines.join("\n");
}

export function formatRefactorSummary(bundle: Bundle<RefactorReport>, createdIds: readonly string[]): string {
    const r = bundle.value;
    const lines = [
        `Post-proof Refactoring Report (${createdIds.length} unverified candidate(s) recorded in Theory Registry)`,
        `Ground-up diagnosis: ${r.groundUpDiagnosis}`,
        `Refactored outline: ${r.refactoredOutlineSummary}`,
        ...r.extracted.map((c, i) => `- ${createdIds[i] ?? c.id} [${c.kind}]: ${c.title} (from ${c.extractedFromSections.join(", ")})`),
    ];
    if (bundle.objections.length)
        lines.push("Critic objections (preserved on candidates):", ...bundle.objections.map(o => `- [${o.severity}] ${o.claim}: ${o.reason}`));
    lines.push("Note: Extracted artifacts start unverified; inspect with /math theory show <id> before promoting.");
    return lines.join("\n");
}
