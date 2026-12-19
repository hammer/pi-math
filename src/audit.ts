import { collectAllObjections, currentProofHash, editTargetHash, sectionBaseHash } from "./coauthor.ts";
import { overriddenObjections, resolveIdPrefix, sectionAuthor } from "./schema.ts";
import { hash } from "./store.ts";
import type { TheoryEntry } from "./theory.ts";
import type { AlignmentRecord, Workbench } from "./workbench.ts";

export type ReviewNodeKind = "target" | "assumption" | "definition" | "abstraction" | "interface" | "lemma" | "citation" | "section-interface" | "proof-body";

export interface ReviewNode {
    id: string;
    kind: ReviewNodeKind;
    title: string;
    statement: string;
    contentHash: string;
    dependsOn: string[];
    /** True when semantic correctness of this node directly affects target meaning. */
    semanticCritical: boolean;
    riskFlags: string[];
}

export interface AuditedReviewNode extends ReviewNode {
    effectiveAlignment: "human-aligned" | "disputed" | "stale" | "unreviewed";
    alignmentRecord: AlignmentRecord | null;
}

export interface ReviewCone {
    targetId: string;
    totalNodes: number;
    coneNodes: AuditedReviewNode[];
    suppressedNodes: ReviewNode[];
    reductionRatio: number;
    alignedCount: number;
    disputedCount: number;
    staleCount: number;
    flaggedCount: number;
}

/** Extension seam for declaration-graph extraction (#14 Lean declaration graphs plug in here). */
export interface DeclarationGraphProvider {
    extract(workbench: Workbench, theoryEntries: readonly TheoryEntry[], targetId?: string): ReviewNode[];
}

function safeId(prefix: string, raw: string): string {
    const clean = raw.replace(/[^a-zA-Z0-9_.-]/g, "-").replace(/^[^a-zA-Z0-9]+/, "");
    return `${prefix}.${clean || "node"}`.slice(0, 96);
}

/** Default deterministic provider over ProofPlan DAG + active/referenced TheoryEntry definitions. */
export class ProofDagDeclarationProvider implements DeclarationGraphProvider {
    extract(w: Workbench, theoryEntries: readonly TheoryEntry[]): ReviewNode[] {
        const nodes: ReviewNode[] = [];
        const theoryById = new Map(theoryEntries.map(e => [e.id, e]));
        // Collect transitive closure of active theory entries plus any semantic definitions in registry referenced by proof text.
        const includedTheory = new Set<string>(w.activeTheory);
        const proofText = w.proof ? `${w.proof.problem} ${w.proof.assumptions.join(" ")} ${w.proof.plan?.sections.map(s => `${s.task} ${w.proof!.sections[s.id]?.candidate?.value.body ?? ""}`).join(" ") ?? ""}` : "";
        for (const e of theoryEntries)
            if (["definition", "abstraction", "interface"].includes(e.kind) && (includedTheory.has(e.id) || (proofText && (proofText.includes(e.id) || proofText.includes(e.title)))))
                includedTheory.add(e.id);
        const queue = [...includedTheory];
        while (queue.length) {
            const id = queue.shift()!;
            const entry = theoryById.get(id);
            if (!entry) continue;
            for (const dep of entry.dependsOn)
                if (theoryById.has(dep) && !includedTheory.has(dep)) {
                    includedTheory.add(dep);
                    queue.push(dep);
                }
        }
        const theoryNodeIds: string[] = [];
        for (const id of [...includedTheory].sort()) {
            const e = theoryById.get(id);
            if (!e) continue;
            const nodeId = safeId("theory", e.id);
            theoryNodeIds.push(nodeId);
            const semanticKind: ReviewNodeKind = e.kind === "definition" || e.kind === "abstraction" || e.kind === "interface" || e.kind === "lemma" ? e.kind : e.kind === "reference" ? "citation" : "section-interface";
            const riskFlags: string[] = [];
            if (["definition", "abstraction", "interface"].includes(e.kind)) {
                if (!e.witnesses.length) riskFlags.push("missing-witness");
                if (!e.nonExamples.length) riskFlags.push("missing-non-example");
            }
            if (e.evidenceClass === "proposed") riskFlags.push("unverified-evidence");
            if (e.status === "candidate") riskFlags.push("unpromoted-candidate");
            nodes.push({
                id: nodeId,
                kind: semanticKind,
                title: e.title,
                statement: e.statement,
                contentHash: hash({ id: e.id, kind: e.kind, statement: e.statement, hypotheses: e.hypotheses, formal: e.formal ?? null }),
                dependsOn: e.dependsOn.filter(d => includedTheory.has(d)).map(d => safeId("theory", d)),
                semanticCritical: ["definition", "abstraction", "interface", "citation"].includes(semanticKind) || riskFlags.length > 0,
                riskFlags,
            });
        }
        const p = w.proof;
        if (!p)
            return nodes;
        const assumptionIds: string[] = [];
        for (const [i, hyp] of p.assumptions.entries()) {
            const id = `assumption.${i}`;
            assumptionIds.push(id);
            nodes.push({
                id,
                kind: "assumption",
                title: `Explicit assumption ${i + 1}`,
                statement: hyp,
                contentHash: hash({ assumption: hyp }),
                dependsOn: [],
                semanticCritical: true,
                riskFlags: [],
            });
        }
        const knowledgeIds: string[] = [];
        for (const k of p.knowledge) {
            if (!["definition", "abstraction", "interface", "reference"].includes(k.kind))
                continue;
            const id = safeId("knowledge", k.id);
            knowledgeIds.push(id);
            const riskFlags: string[] = [];
            if (k.status === "unverified") riskFlags.push("unverified-knowledge");
            if (k.kind === "reference" && !k.hypotheses.length) riskFlags.push("citation-missing-hypotheses");
            nodes.push({
                id,
                kind: k.kind === "reference" ? "citation" : (k.kind as "definition" | "abstraction" | "interface"),
                title: `${k.kind}: ${k.id}`,
                statement: k.statement,
                contentHash: hash({ id: k.id, kind: k.kind, statement: k.statement, hypotheses: k.hypotheses }),
                dependsOn: [],
                semanticCritical: true,
                riskFlags,
            });
        }
        const plan = p.plan;
        if (plan) {
            for (const sec of plan.sections) {
                const prog = p.sections[sec.id];
                const cand = prog?.candidate;
                const ifaceId = safeId("iface", sec.id);
                const bodyId = safeId("body", sec.id);
                const depIfaces = sec.dependsOn.map(d => safeId("iface", d));
                const riskFlags: string[] = [];
                const secObjs = [...(prog?.pendingObjections ?? []), ...(cand?.objections ?? [])];
                if (!cand || prog?.status !== "accepted") riskFlags.push("section-not-accepted");
                if (cand?.value.gaps.length) riskFlags.push("open-gaps");
                if (overriddenObjections(secObjs).length) riskFlags.push("human-overridden-objection");
                if (secObjs.some(o => o.severity !== "minor" && o.humanDisposition?.kind !== "override")) riskFlags.push("unresolved-serious-objection");
                const isConclusion = sec.id === plan.conclusionId;
                const mentionsDef = /\b(define|definition|let\s+[A-Z]|denote\s+by)\b/i.test(sec.task);
                nodes.push({
                    id: bodyId,
                    kind: "proof-body",
                    title: `Proof body: ${sec.title}`,
                    statement: cand?.value.body ?? `[Unfinished: ${sec.task}]`,
                    contentHash: hash({ sectionId: sec.id, body: cand?.value.body ?? null }),
                    dependsOn: depIfaces,
                    semanticCritical: false,
                    riskFlags: [],
                });
                nodes.push({
                    id: ifaceId,
                    kind: "section-interface",
                    title: `Claim interface: ${sec.title}`,
                    statement: cand?.value.claimedResult ?? sec.task,
                    contentHash: hash({ sectionId: sec.id, task: sec.task, claimedResult: cand?.value.claimedResult ?? null, assumptions: cand?.value.assumptions ?? p.assumptions }),
                    dependsOn: [...depIfaces, bodyId, ...assumptionIds, ...theoryNodeIds, ...knowledgeIds],
                    semanticCritical: isConclusion || mentionsDef || riskFlags.length > 0,
                    riskFlags,
                });
            }
        }
        const targetDeps = plan ? [safeId("iface", plan.conclusionId), ...assumptionIds, ...theoryNodeIds, ...knowledgeIds] : [...assumptionIds, ...theoryNodeIds, ...knowledgeIds];
        const targetFlags: string[] = [];
        const allObjs = collectAllObjections(p).map(x => x.objection);
        if (overriddenObjections(allObjs).length)
            targetFlags.push("contains-human-overridden-objection");
        if (p.phase !== "accepted")
            targetFlags.push("not-human-accepted");
        nodes.push({
            id: "target",
            kind: "target",
            title: "Target theorem",
            statement: p.problem,
            contentHash: hash({ problem: p.problem, assumptions: p.assumptions }),
            dependsOn: [...new Set(targetDeps)],
            semanticCritical: true,
            riskFlags: targetFlags,
        });
        return nodes;
    }
}

function resolveAlignment(record: AlignmentRecord | undefined, contentHash: string): AuditedReviewNode["effectiveAlignment"] {
    if (!record)
        return "unreviewed";
    if (record.contentHash !== contentHash)
        return "stale";
    return record.status;
}

/** Compute the minimal deterministic review cone reachable from targetId. */
export function extractReviewCone(w: Workbench, theoryEntries: readonly TheoryEntry[], options: { targetId?: string | undefined; provider?: DeclarationGraphProvider | undefined } = {}): ReviewCone {
    const provider = options.provider ?? new ProofDagDeclarationProvider();
    const nodes = provider.extract(w, theoryEntries, options.targetId);
    const byId = new Map(nodes.map(n => [n.id, n]));
    const defaultTarget = byId.has("target") ? "target" : nodes[0]?.id ?? "target";
    let rootId = options.targetId ?? defaultTarget;
    if (nodes.length && options.targetId && !byId.has(rootId)) {
        try {
            rootId = resolveIdPrefix(nodes.map(n => n.id), options.targetId, "audit target");
        }
        catch (err) {
            throw new Error(`${err instanceof Error ? err.message : String(err)}. Available targets: ${nodes.slice(0, 12).map(n => n.id).join(", ")}`);
        }
    }
    const reachable = new Set<string>();
    const stack = byId.has(rootId) ? [rootId] : [];
    while (stack.length) {
        const cur = stack.pop()!;
        if (reachable.has(cur)) continue;
        reachable.add(cur);
        for (const dep of byId.get(cur)?.dependsOn ?? [])
            if (byId.has(dep) && !reachable.has(dep))
                stack.push(dep);
    }
    const subgraph = nodes.filter(n => reachable.has(n.id));
    const coneNodes: AuditedReviewNode[] = [];
    const suppressedNodes: ReviewNode[] = [];
    for (const node of subgraph) {
        const record = w.alignments[node.id];
        const effectiveAlignment = resolveAlignment(record, node.contentHash);
        if (node.semanticCritical || node.id === rootId || effectiveAlignment === "disputed") {
            coneNodes.push({ ...node, effectiveAlignment, alignmentRecord: record ?? null });
        }
        else
            suppressedNodes.push(node);
    }
    const totalNodes = subgraph.length;
    return {
        targetId: rootId,
        totalNodes,
        coneNodes,
        suppressedNodes,
        reductionRatio: totalNodes ? suppressedNodes.length / totalNodes : 0,
        alignedCount: coneNodes.filter(n => n.effectiveAlignment === "human-aligned").length,
        disputedCount: coneNodes.filter(n => n.effectiveAlignment === "disputed").length,
        staleCount: coneNodes.filter(n => n.effectiveAlignment === "stale").length,
        flaggedCount: coneNodes.filter(n => n.riskFlags.length > 0).length,
    };
}

/** Human-only semantic alignment sign-off bound to the node's exact content hash. */
export function alignNode(w: Workbench, theoryEntries: readonly TheoryEntry[], nodeId: string, reason: string, status: "human-aligned" | "disputed" = "human-aligned", options: { provider?: DeclarationGraphProvider | undefined } = {}): AlignmentRecord {
    if (!reason.trim())
        throw new Error("Semantic alignment requires an explicit human reason");
    const provider = options.provider ?? new ProofDagDeclarationProvider();
    const nodes = provider.extract(w, theoryEntries);
    let resolvedId: string;
    try {
        resolvedId = resolveIdPrefix(nodes.map(n => n.id), nodeId, "review node");
    }
    catch (err) {
        throw new Error(`${err instanceof Error ? err.message : String(err)}. Inspect /math audit cone for valid node IDs.`);
    }
    const node = nodes.find(n => n.id === resolvedId)!;
    const now = new Date().toISOString();
    const record: AlignmentRecord = {
        targetId: node.id,
        contentHash: node.contentHash,
        status,
        reason: reason.trim(),
        at: now,
    };
    w.alignments[node.id] = record;
    w.humanEvents.push({
        action: status === "human-aligned" ? "audit-align" : "audit-dispute",
        reason: `${node.id}: ${reason.trim()}`,
        at: now,
        artifactHash: node.contentHash,
    });
    return record;
}

function truncateWord(text: string, max = 180): string {
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean.length <= max)
        return clean;
    const cut = clean.slice(0, max - 1);
    const space = cut.lastIndexOf(" ");
    return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function formatReviewCone(cone: ReviewCone): string {
    const pct = (cone.reductionRatio * 100).toFixed(1);
    const lines = [
        `Semantic Review Cone for [${cone.targetId}]`,
        `Nodes requiring human semantic audit: ${cone.coneNodes.length}/${cone.totalNodes} (${cone.suppressedNodes.length} proof-body/routine nodes suppressed; ${pct}% reduction)`,
        `Aligned: ${cone.alignedCount}/${cone.coneNodes.length}${cone.disputedCount ? ` | Disputed: ${cone.disputedCount}` : ""} | Stale: ${cone.staleCount} | Flagged: ${cone.flaggedCount}`,
    ];
    for (const n of cone.coneNodes) {
        const flags = n.riskFlags.length ? ` ⚠ [${n.riskFlags.join(", ")}]` : "";
        lines.push(`- ${n.id} (${n.kind}; ${n.effectiveAlignment}; hash=${n.contentHash.slice(0, 10)})${flags}: ${n.title} — ${truncateWord(n.statement, 180)}`);
    }
    return lines.join("\n");
}

function mermaidEscape(text: string): string {
    return text.replace(/"/g, "'").replace(/\s+/g, " ").trim().slice(0, 72);
}

/** Living dependency-graph blueprint export with hash-locked section edit templates. */
export function renderBlueprint(w: Workbench, theoryEntries: readonly TheoryEntry[], cone: ReviewCone): string {
    const p = w.proof;
    const baseHash = p ? currentProofHash(p) : hash(w);
    const lines: string[] = [
        `# Pi Math Living Blueprint`,
        ``,
        `<!-- pi-math-base-hash: ${baseHash} -->`,
        ...(p ? [`<!-- pi-math-problem: ${p.problem} -->`] : []),
        ``,
        `Base artifact hash: \`${baseHash}\``,
        ``,
    ];
    if (p) {
        lines.push(`## Target`, ``, p.problem, ``);
        if (p.assumptions.length)
            lines.push(`## Explicit Assumptions`, ``, ...p.assumptions.map((a, i) => `${i + 1}. ${a}`), ``);
        if (p.plan) {
            lines.push(`## Dependency Graph`, ``, "```mermaid", "flowchart TD");
            for (const s of p.plan.sections) {
                const prog = p.sections[s.id];
                const author = sectionAuthor(prog);
                const status = prog?.status ?? "pending";
                const pinTag = prog?.pinned ? ", pinned" : "";
                lines.push(`  ${s.id}["${mermaidEscape(s.id)}: ${mermaidEscape(s.title)} (${status}, ${author}${pinTag})"]`);
                for (const d of s.dependsOn)
                    lines.push(`  ${d} --> ${s.id}`);
            }
            lines.push("```", ``);
            lines.push(`## Sections & Co-Editing Headers`, ``, "Keep both hashes when editing a section. The target hash binds the theorem and assumptions even if you rebase.", "");
            const targetHash = editTargetHash(p);
            for (const s of p.plan.sections) {
                const prog = p.sections[s.id];
                const author = sectionAuthor(prog);
                const openCount = new Set([...(prog?.pendingObjections ?? []), ...(prog?.candidate?.objections ?? [])].map(o => o.id)).size;
                const secHash = sectionBaseHash(p, s.id);
                lines.push(
                    `### ${s.id} — ${s.title}`,
                    `- Status: \`${prog?.status ?? "pending"}\` | Author: \`${author}\` | Pinned: \`${Boolean(prog?.pinned)}\` | Open objections: \`${openCount}\``,
                    `- Depends on: ${s.dependsOn.join(", ") || "none"} | Obligations: ${s.obligations.join(", ") || "none"}`,
                    `- Task: ${s.task}`,
                    `- To co-author this section from a file, copy the header below into a project-local \`.md\` file and run \`/math edit section ${s.id} --file @path.md\`:`,
                    "```markdown",
                    `<!-- pi-math-base-hash: ${secHash} -->`,
                    `<!-- pi-math-target-hash: ${targetHash} -->`,
                    `<!-- pi-math-claimed-result: ${prog?.candidate?.value.claimedResult ?? s.task} -->`,
                    prog?.candidate?.value.body ?? `[Write proof for ${s.id} here]`,
                    "```",
                    ``,
                );
            }
            lines.push(
                `## Plan Co-Editing JSON Template`,
                ``,
                `Save the JSON block below (or run \`/math show plan --json\`) into a project-local \`.json\` file, edit the plan DAG, and apply with \`/math edit plan --file @plan.json <reason>\`:`,
                "```json",
                JSON.stringify({ baseArtifactHash: baseHash, problem: p.problem, assumptions: p.assumptions, plan: p.plan }, null, 2),
                "```",
                ``,
            );
        }
    }
    else
        lines.push(`No active proof plan on this branch.`, ``);
    const active = theoryEntries.filter(e => w.activeTheory.includes(e.id));
    if (active.length) {
        lines.push(`## Active Theory & Formal Hooks`, ``);
        for (const e of active)
            lines.push(`- **${e.title}** [\`${e.id}\`] (${e.kind}, ${e.evidenceClass})${e.formal?.leanDecl ? ` · Lean: \`${e.formal.leanDecl}\`` : ""}: ${e.statement}`);
        lines.push(``);
    }
    lines.push(`## Semantic Review Cone Summary`, ``, formatReviewCone(cone), ``);
    return lines.join("\n");
}

export interface CollaborationCard {
    version: 1;
    generatedAt: string;
    autonomyTier: "none" | "human-led" | "human-ai-coauthored" | "ai-drafted-human-gated";
    target: string | null;
    proofPhase: string | null;
    proofHash: string | null;
    sectionAuthorship: {
        id: string;
        title: string;
        status: string;
        author: "model" | "human" | "co-authored";
        pinned: boolean;
        steeringNotes: number;
        attempts: number;
        openObjections: number;
        humanOverriddenObjections: number;
    }[];
    evidenceLedger: {
        modelGlobalVerdict: string | null;
        exactCertificates: number;
        leanCheckedGoals: number;
        discoveryRounds: number;
        discoveryCertifiedNondegenerate: number;
        reviewConeAligned: number;
        reviewConeTotal: number;
        reviewConeDisputed: number;
        reviewConeStale: number;
        reviewConeFlagged: number;
        humanAcceptanceRecorded: boolean;
        humanOverriddenObjections: number;
    };
    activeTheory: {
        id: string;
        kind: string;
        title: string;
        evidenceClass: string;
        hash: string;
        citedRuns: number;
        acceptedRuns: number;
    }[];
    counts: {
        modelCalls: number;
        inferenceArtifacts: number;
        executedChecks: number;
        humanDecisions: number;
        workbenchHumanEvents: number;
        pastRuns: number;
    };
    caveat: string;
}

/** Derive an Aletheia/Stemma-style Human-AI Collaboration Card strictly from immutable workbench state. */
export function buildCollaborationCard(w: Workbench, theoryEntries: readonly TheoryEntry[], cone: ReviewCone): CollaborationCard {
    const p = w.proof;
    const sections = p?.plan?.sections.map(s => {
        const prog = p.sections[s.id];
        const objMap = new Map([...(prog?.pendingObjections ?? []), ...(prog?.candidate?.objections ?? [])].map(o => [o.id, o]));
        const objs = [...objMap.values()];
        return {
            id: s.id,
            title: s.title,
            status: prog?.status ?? "pending",
            author: sectionAuthor(prog),
            pinned: Boolean(prog?.pinned),
            steeringNotes: prog?.steering?.length ?? 0,
            attempts: prog?.attempts ?? 0,
            openObjections: objs.length,
            humanOverriddenObjections: overriddenObjections(objs).length,
        };
    }) ?? [];
    const humanCount = sections.filter(s => s.author === "human").length;
    const coCount = sections.filter(s => s.author === "co-authored" || s.steeringNotes > 0).length;
    let autonomyTier: CollaborationCard["autonomyTier"] = "none";
    if (sections.length) {
        if (humanCount === sections.length || (humanCount > sections.length / 2 && sections.every(s => s.author !== "model")))
            autonomyTier = "human-led";
        else if (humanCount > 0 || coCount > 0)
            autonomyTier = "human-ai-coauthored";
        else
            autonomyTier = "ai-drafted-human-gated";
    }
    const allProofObjs = p ? collectAllObjections(p).map(x => x.objection) : [];
    const d = w.discovery;
    const exactCerts = d ? d.rounds.filter(r => r.proof.outcome === "certified").length : 0;
    const leanChecked = d ? d.rounds.filter(r => r.proof.outcome === "lean-checked").length : 0;
    const discCertNondegen = d ? d.rounds.filter(r => r.proof.rho === 1 && r.evidence.nondegenerate).length : 0;
    const theoryById = new Map(theoryEntries.map(e => [e.id, e]));
    return {
        version: 1,
        generatedAt: new Date().toISOString(),
        autonomyTier,
        target: p?.problem ?? null,
        proofPhase: p?.phase ?? null,
        proofHash: p ? currentProofHash(p) : null,
        sectionAuthorship: sections,
        evidenceLedger: {
            modelGlobalVerdict: p?.verification?.value.verdict ?? null,
            exactCertificates: exactCerts,
            leanCheckedGoals: leanChecked,
            discoveryRounds: d?.rounds.length ?? 0,
            discoveryCertifiedNondegenerate: discCertNondegen,
            reviewConeAligned: cone.alignedCount,
            reviewConeTotal: cone.coneNodes.length,
            reviewConeDisputed: cone.disputedCount,
            reviewConeStale: cone.staleCount,
            reviewConeFlagged: cone.flaggedCount,
            humanAcceptanceRecorded: p?.phase === "accepted",
            humanOverriddenObjections: overriddenObjections(allProofObjs).length,
        },
        activeTheory: w.activeTheory.map(id => {
            const e = theoryById.get(id);
            return {
                id,
                kind: e?.kind ?? "unknown",
                title: e?.title ?? id,
                evidenceClass: e?.evidenceClass ?? "unknown",
                hash: w.theory[id] ?? "",
                citedRuns: e?.reuse.citedByRuns.length ?? 0,
                acceptedRuns: e?.reuse.acceptedInRuns.length ?? 0,
            };
        }),
        counts: {
            modelCalls: w.audit.length,
            inferenceArtifacts: w.artifacts.length,
            executedChecks: w.evidence.length,
            humanDecisions: p?.decisions.length ?? 0,
            workbenchHumanEvents: w.humanEvents.length,
            pastRuns: w.pastRuns.length,
        },
        caveat: "Model review, semantic alignment, exact linear certificates, Lean checks, and human acceptance are distinct evidence classes. Model agreement never implies formal proof correctness.",
    };
}

export function renderCollaborationCardMarkdown(card: CollaborationCard): string {
    const lines = [
        `# Human-AI Collaboration Card`,
        ``,
        `- **Autonomy tier:** \`${card.autonomyTier}\``,
        `- **Target:** ${card.target ?? "None"}`,
        `- **Proof phase:** \`${card.proofPhase ?? "none"}\` | **Proof snapshot hash:** \`${card.proofHash ?? "none"}\``,
        `- **Generated at:** ${card.generatedAt}`,
        ``,
        `## Evidence Separation Ledger`,
        ``,
        `| Evidence Class | Status / Count |`,
        `| --- | --- |`,
        `| Global model review verdict | ${card.evidenceLedger.modelGlobalVerdict ?? "not run"} |`,
        `| Prover checks (current discovery) | ${card.evidenceLedger.discoveryRounds} |`,
        `| Exact algebraic certificates (discovery) | ${card.evidenceLedger.exactCertificates} |`,
        `| Lean-checked goals (discovery) | ${card.evidenceLedger.leanCheckedGoals} |`,
        `| Review-cone semantic alignment | ${card.evidenceLedger.reviewConeAligned}/${card.evidenceLedger.reviewConeTotal} aligned (${card.evidenceLedger.reviewConeStale} stale, ${card.evidenceLedger.reviewConeDisputed} disputed, ${card.evidenceLedger.reviewConeFlagged} flagged) |`,
        `| Human final acceptance recorded | ${card.evidenceLedger.humanAcceptanceRecorded ? "yes" : "no"} |`,
        `| Human-overridden objections (preserved visibly) | ${card.evidenceLedger.humanOverriddenObjections} |`,
        ``,
    ];
    if (card.sectionAuthorship.length) {
        lines.push(
            `## Section Authorship`,
            ``,
            `| Section | Author | Pinned | Steering Notes | Status | Open / Overridden Objections |`,
            `| --- | --- | --- | ---: | --- | --- |`,
            ...card.sectionAuthorship.map(s => `| ${s.id}: ${s.title} | ${s.author} | ${s.pinned ? "yes" : "no"} | ${s.steeringNotes} | ${s.status} | ${s.openObjections} / ${s.humanOverriddenObjections} |`),
            ``,
        );
    }
    if (card.activeTheory.length) {
        lines.push(
            `## Active Theory Provenance`,
            ``,
            ...card.activeTheory.map(t => `- \`${t.id}\` (${t.kind}, ${t.evidenceClass}, hash \`${t.hash.slice(0, 12)}\`, reuse ${t.citedRuns}/${t.acceptedRuns}): ${t.title}`),
            ``,
        );
    }
    lines.push(
        `## Audit Totals`,
        ``,
        `- Current proof — Human decisions: ${card.counts.humanDecisions}`,
        `- Session totals (cumulative) — Model calls: ${card.counts.modelCalls} | Inference artifacts: ${card.counts.inferenceArtifacts} | Direct math_check calls: ${card.counts.executedChecks} | Workbench human events: ${card.counts.workbenchHumanEvents} | Past runs: ${card.counts.pastRuns}`,
        ``,
        `> ${card.caveat}`,
        ``,
    );
    return lines.join("\n");
}
