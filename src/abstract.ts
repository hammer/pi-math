import { z } from "zod";
import { Broker } from "./inference.ts";
import { StageRunner } from "./tree.ts";
import { PROMPTS } from "./prompts.ts";
import { abstractionWidthsFor, Id, serious, StateSchema, Strings, Text, type Bundle, type ResearchState } from "./schema.ts";
import { ObjectStore, hash } from "./store.ts";
import { compactTheoryEntry, emptyReuse, InstantiationMapSchema, loadTheoryEntry, LocalTheoryGraphRetriever, NonExampleSchema, addTheoryCandidate, slugifyTheoryId, TheoryEntrySchema, WitnessSchema, type GraphRetriever, type TheoryEntry, type TheoryHost } from "./theory.ts";
import { currentProofHash } from "./coauthor.ts";
import type { Workbench } from "./workbench.ts";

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
        if (Object.hasOwn(host.theory, id)) continue; // Repeating the same proposal preserves its review history.
        await addTheoryCandidate(store, host, entry);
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
        if (Object.hasOwn(host.theory, id)) continue; // Repeating the same proposal preserves its review history.
        await addTheoryCandidate(store, host, entry);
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

export interface StructuralSkeleton {
    refId: string;
    sourceHash: string;
    sourceKind: "proof-run" | "theory-entry";
    title: string;
    statement: string;
    hypotheses: string[];
    mechanism: string | null;
    bottleneck: string | null;
    sectionClaims: { id: string; dependsOn: string[]; claim: string; keyIdea?: string }[];
    failedDirections: string[];
}

export const TransferredConjectureSchema = z.object({
    id: Id,
    sourceDomain: Text,
    targetDomain: Text,
    statement: Text,
    hypotheses: Strings,
    falsificationTest: Text,
}).strict();
export const ObstructionSchema = z.object({
    id: Id,
    failedTransport: Text,
    missingProperty: Text,
    candidateInvariant: Text,
}).strict();
export const UnificationReportSchema = z.object({
    inputRefs: z.array(Id).min(2).max(8),
    commonInterface: z.object({
        id: Id,
        title: Text,
        statement: Text,
        minimalAxioms: z.array(Text).min(1).max(16),
        witnesses: z.array(WitnessSchema).min(1).max(16),
        nonExamples: z.array(NonExampleSchema).min(1).max(16),
    }).strict(),
    instantiationMaps: z.array(InstantiationMapSchema).min(2).max(8),
    transferredConjectures: z.array(TransferredConjectureSchema).max(8),
    obstructions: z.array(ObstructionSchema).max(8),
    summary: Text,
}).strict();
export type UnificationReport = z.infer<typeof UnificationReportSchema>;

/** Compress a full proof run into a bounded ~1-2 KB structural skeleton safe for 32K local contexts. */
export function extractSkeletonFromProof(state: ResearchState, refId: string, sourceHash = currentProofHash(state)): StructuralSkeleton {
    const truncate = (s: string, max = 360) => s.length > max ? s.slice(0, max - 1) + "…" : s;
    const sectionClaims = (state.plan?.sections ?? []).slice(0, 16).map(sec => {
        const prog = state.sections[sec.id];
        const keyIdea = prog?.candidate?.value.motivation?.keyIdea;
        return {
            id: sec.id,
            dependsOn: sec.dependsOn,
            claim: truncate(prog?.candidate?.value.claimedResult ?? sec.task, 240),
            ...(keyIdea ? { keyIdea: truncate(keyIdea, 200) } : {}),
        };
    });
    const failedDirections = [
        ...state.knowledge.filter(k => k.kind === "failure").map(k => truncate(k.statement, 180)),
        ...state.archives.filter(a => a.strategy?.value.mechanism).map(a => truncate(`Archived route: ${a.strategy!.value.mechanism}`, 180)),
    ].slice(0, 6);
    return {
        refId,
        sourceHash,
        sourceKind: "proof-run",
        title: truncate(state.plan?.title ?? state.problem, 160),
        statement: truncate(state.problem, 480),
        hypotheses: state.assumptions.slice(0, 12).map(h => truncate(h, 200)),
        mechanism: state.strategy ? truncate(state.strategy.value.mechanism, 320) : null,
        bottleneck: state.strategy ? truncate(state.strategy.value.bottleneck, 240) : null,
        sectionClaims,
        failedDirections,
    };
}

/** Compress a TheoryEntry into a structural skeleton for cross-domain anti-unification. */
export function extractSkeletonFromTheory(entry: TheoryEntry, sourceHash: string): StructuralSkeleton {
    const truncate = (s: string, max = 360) => s.length > max ? s.slice(0, max - 1) + "…" : s;
    return {
        refId: entry.id,
        sourceHash,
        sourceKind: "theory-entry",
        title: truncate(entry.title, 160),
        statement: truncate(entry.statement, 480),
        hypotheses: entry.hypotheses.slice(0, 12).map(h => truncate(h, 200)),
        mechanism: null,
        bottleneck: null,
        sectionClaims: [],
        failedDirections: entry.reuse.failedInstantiations.slice(0, 6).map(f => truncate(`${f.domain}: ${f.reason}`, 180)),
    };
}

/** Resolve user references ("current", theory entry IDs, or pastRuns hash prefixes / proof IDs) into compact skeletons. */
export async function resolveUnificationTargets(store: ObjectStore, w: Workbench, refs: readonly string[]): Promise<StructuralSkeleton[]> {
    if (refs.length < 2)
        throw new Error("Unification requires at least two distinct references (e.g., current, theory entry IDs, or past-run hashes)");
    if (refs.length > 8)
        throw new Error("Unification accepts at most 8 references at once to keep context bounded");
    const skeletons: StructuralSkeleton[] = [];
    const seen = new Set<string>();
    const pastCache = new Map<string, ResearchState>();
    const loadPastProofs = async () => {
        if (pastCache.size || !w.pastRuns.length)
            return;
        for (const addr of w.pastRuns) {
            const raw = await store.get(addr);
            const parsed = StateSchema.safeParse(raw);
            if (parsed.success)
                pastCache.set(addr, parsed.data);
        }
    };
    for (const rawRef of refs) {
        const ref = rawRef.trim();
        if (!ref)
            continue;
        if (ref === "current") {
            if (!w.proof)
                throw new Error("Reference 'current' requested, but no active proof project exists");
            const sk = extractSkeletonFromProof(w.proof, "current");
            if (seen.has(sk.refId))
                throw new Error("Duplicate unification reference 'current'");
            seen.add(sk.refId);
            skeletons.push(sk);
            continue;
        }
        if (w.theory[ref]) {
            const entry = await loadTheoryEntry(store, w, ref);
            const sk = extractSkeletonFromTheory(entry, w.theory[ref]!);
            if (seen.has(sk.refId))
                throw new Error(`Duplicate unification reference ${ref}`);
            seen.add(sk.refId);
            skeletons.push(sk);
            continue;
        }
        await loadPastProofs();
        const matches = [...pastCache.entries()].filter(([addr, proof]) => addr.startsWith(ref) || proof.id === ref || `run:${proof.id}` === ref);
        if (matches.length > 1)
            throw new Error(`Ambiguous past-run reference ${ref}; supply a longer hash prefix`);
        if (matches.length === 1) {
            const [addr, proof] = matches[0]!;
            const refId = `run-${addr.slice(0, 12)}`;
            if (seen.has(refId))
                throw new Error(`Duplicate unification reference ${ref}`);
            seen.add(refId);
            skeletons.push(extractSkeletonFromProof(proof, refId, addr));
            continue;
        }
        throw new Error(`Unknown unification reference ${ref}. Supply 'current', a theory entry ID, or a past-run hash prefix.`);
    }
    if (skeletons.length < 2)
        throw new Error("Unification requires at least two distinct valid references");
    return skeletons;
}

/** Deterministic Anti-Fluff Validator for cross-problem unification reports. */
export function validateUnificationReport(report: UnificationReport, skeletons: readonly StructuralSkeleton[]): void {
    const expected = new Set(skeletons.map(s => s.refId));
    for (const refId of expected)
        if (!report.inputRefs.includes(refId))
            throw new Error(`Unification report omitted input reference ${refId}`);
    if (report.inputRefs.some(r => !expected.has(r)))
        throw new Error("Unification report cited an unknown input reference");
    const mappedRefs = new Set(report.instantiationMaps.map(m => m.targetRef));
    for (const refId of expected)
        if (!mappedRefs.has(refId))
            throw new Error(`Unification report missing instantiation dictionary for ${refId}`);
    if (!report.commonInterface.witnesses.length || !report.commonInterface.nonExamples.length)
        throw new Error("Unifying interface requires at least one concrete witness and one concrete non-example");
    if (report.transferredConjectures.length + report.obstructions.length < 1)
        throw new Error("Unification must produce at least one falsifiable transferred conjecture or one concrete structural obstruction");
    const seenIds = new Set<string>([report.commonInterface.id]);
    for (const item of [...report.transferredConjectures, ...report.obstructions]) {
        if (seenIds.has(item.id))
            throw new Error(`Duplicate unification artifact ID ${item.id}`);
        seenIds.add(item.id);
    }
}

/** Run cross-problem anti-unification with multi-hop graph stepping-stone retrieval and adversarial critics. */
export async function unifyArtifacts(skeletons: readonly StructuralSkeleton[], broker: Broker, options: { theoryEntries?: readonly TheoryEntry[]; retriever?: GraphRetriever; onArtifact?: (artifact: Bundle<unknown>) => Promise<void> } = {}): Promise<{ bundle: Bundle<UnificationReport>; steppingStones: TheoryEntry[]; promptChars: number }> {
    if (skeletons.length < 2)
        throw new Error("At least two skeletons are required for unification");
    const retriever = options.retriever ?? new LocalTheoryGraphRetriever();
    const entries = options.theoryEntries ?? [];
    const seedIds = skeletons.filter(s => s.sourceKind === "theory-entry").map(s => s.refId);
    const stopwords = new Set(["that", "with", "from", "this", "have", "into", "over", "each", "both", "more", "than", "when", "then", "also", "such", "does", "only", "every", "some", "none", "true", "false"]);
    const rawTerms = skeletons.flatMap(s => `${s.title} ${s.statement} ${s.mechanism ?? ""} ${s.bottleneck ?? ""} ${s.sectionClaims.map(c => c.claim).join(" ")}`.toLowerCase().split(/[^a-z0-9]+/));
    const terms = [...new Set(rawTerms.filter(t => t.length >= 4 && !stopwords.has(t)))].slice(0, 32);
    const hits = entries.length ? await retriever.retrieve(entries, { seedIds, terms, maxHops: 2, limit: 6, includeCandidates: false }) : [];
    const steppingStones = hits.map(h => h.entry).filter(e => !seedIds.includes(e.id));
    const input = {
        skeletons,
        ...(steppingStones.length ? { multiHopSteppingStones: steppingStones.map(compactTheoryEntry) } : {}),
    };
    const promptChars = JSON.stringify(input).length;
    const runner = leanRunner(broker, options.onArtifact);
    const bundle = await runner.run(
        "unify",
        PROMPTS.unify,
        input,
        UnificationReportSchema,
        {
            validate: report => validateUnificationReport(report, skeletons),
            preserveAllObjections: true,
        },
    );
    return { bundle, steppingStones, promptChars };
}

/** Persist a unification report and emit candidate interface, analogy, and obstruction entries (strictly unverified). */
export async function recordUnificationInWorkbench(store: ObjectStore, host: AbstractionWorkbenchHost, skeletons: readonly StructuralSkeleton[], bundle: Bundle<UnificationReport>): Promise<{ reportHash: string; createdIds: string[]; flaggedByCritics: boolean }> {
    const sourceHashes = skeletons.map(s => s.sourceHash);
    const now = new Date().toISOString();
    const reportRecord = { version: 1, kind: "unify" as const, inputRefs: skeletons.map(s => s.refId), sourceHashes, bundle, createdAt: now };
    const reportHash = await store.put(reportRecord);
    host.abstractions.push(reportHash);
    const createdIds: string[] = [];
    const flagged = serious(bundle.objections);
    const criticCaveats = bundle.objections.map(o => `Critic [${o.severity}]: ${o.claim} — ${o.reason}`);
    const r = bundle.value;
    const ifaceId = slugifyTheoryId("iface", r.commonInterface.id, hash({ reportHash, statement: r.commonInterface.statement }));
    await addTheoryCandidate(store, host, TheoryEntrySchema.parse({
        version: 1,
        id: ifaceId,
        kind: "interface",
        title: r.commonInterface.title,
        statement: r.commonInterface.statement,
        hypotheses: r.commonInterface.minimalAxioms,
        witnesses: r.commonInterface.witnesses,
        nonExamples: r.commonInterface.nonExamples,
        instantiations: r.instantiationMaps,
        evidenceClass: "proposed",
        status: "candidate",
        derivedFrom: [...sourceHashes, reportHash],
        dependsOn: skeletons.filter(s => s.sourceKind === "theory-entry").map(s => s.refId),
        sources: [bundle.id],
        caveats: [
            "Proposed unifying interface; verify instantiation dictionaries and test transferred conjectures before promotion.",
            ...r.transferredConjectures.map(c => `Transferred conjecture [${c.sourceDomain} -> ${c.targetDomain}]: ${c.statement} (test: ${c.falsificationTest})`),
            ...criticCaveats,
        ],
        reuse: emptyReuse(),
        createdAt: now,
        updatedAt: now,
    }));
    createdIds.push(ifaceId);

    const analogyId = slugifyTheoryId("analogy", r.commonInterface.id, hash({ reportHash, maps: r.instantiationMaps }));
    await addTheoryCandidate(store, host, TheoryEntrySchema.parse({
        version: 1,
        id: analogyId,
        kind: "analogy",
        title: `Structural analogy: ${r.commonInterface.title}`,
        statement: r.summary,
        hypotheses: r.commonInterface.minimalAxioms,
        witnesses: r.commonInterface.witnesses,
        nonExamples: r.commonInterface.nonExamples,
        instantiations: r.instantiationMaps,
        evidenceClass: "proposed",
        status: "candidate",
        derivedFrom: [...sourceHashes, reportHash],
        dependsOn: [ifaceId],
        sources: [bundle.id],
        caveats: ["Candidate structural analogy; dictionaries require human verification.", ...criticCaveats],
        reuse: emptyReuse(),
        createdAt: now,
        updatedAt: now,
    }));
    createdIds.push(analogyId);

    for (const obs of r.obstructions) {
        const obsId = slugifyTheoryId("obs", obs.id, hash({ reportHash, obs }));
        await addTheoryCandidate(store, host, TheoryEntrySchema.parse({
            version: 1,
            id: obsId,
            kind: "obstruction",
            title: `Obstruction: ${obs.missingProperty}`,
            statement: `Transport failure: ${obs.failedTransport}. Missing property: ${obs.missingProperty}. Candidate invariant: ${obs.candidateInvariant}`,
            hypotheses: r.commonInterface.minimalAxioms,
            witnesses: [],
            nonExamples: [],
            instantiations: [],
            evidenceClass: "proposed",
            status: "candidate",
            derivedFrom: [...sourceHashes, reportHash],
            dependsOn: [ifaceId],
            sources: [bundle.id],
            caveats: ["Candidate structural obstruction identified during cross-domain transport.", ...criticCaveats],
            reuse: emptyReuse(),
            createdAt: now,
            updatedAt: now,
        }));
        createdIds.push(obsId);
    }
    return { reportHash, createdIds, flaggedByCritics: flagged };
}

export function formatUnificationSummary(bundle: Bundle<UnificationReport>, createdIds: readonly string[]): string {
    const r = bundle.value;
    const lines = [
        `Cross-Problem Unification Report (${createdIds.length} unverified candidate(s) recorded in Theory Registry)`,
        `Common interface: ${r.commonInterface.title} — ${r.commonInterface.statement}`,
        `Minimal axioms: ${r.commonInterface.minimalAxioms.join("; ")}`,
        `Instantiation dictionaries: ${r.instantiationMaps.map(m => `${m.domain} [${m.targetRef}] (${m.mapping.length} bindings)`).join(" | ")}`,
        `Transferred conjectures (${r.transferredConjectures.length}): ${r.transferredConjectures.map(c => `[${c.sourceDomain} -> ${c.targetDomain}] ${c.statement}`).join(" | ") || "None"}`,
        `Structural obstructions (${r.obstructions.length}): ${r.obstructions.map(o => `${o.missingProperty} -> ${o.candidateInvariant}`).join(" | ") || "None"}`,
        `Created theory candidates: ${createdIds.join(", ")}`,
    ];
    if (bundle.objections.length)
        lines.push("Critic objections (preserved on candidates):", ...bundle.objections.map(o => `- [${o.severity}] ${o.claim}: ${o.reason}`));
    lines.push("Note: Unification outputs are unverified candidates; inspect with /math theory show <id> before promoting.");
    return lines.join("\n");
}
