import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { alignNode, buildCollaborationCard, extractReviewCone, formatReviewCone, renderBlueprint, renderCollaborationCardMarkdown, type DeclarationGraphProvider } from "../src/audit.ts";
import { newResearch } from "../src/proof.ts";
import { PlanSchema, SectionSchema } from "../src/schema.ts";
import { emptyProgress } from "../src/graph.ts";
import { emptyWorkbench } from "../src/workbench.ts";
import { ObjectStore, hash } from "../src/store.ts";
import { emptyReuse, loadAllTheory, putTheoryEntry, TheoryEntrySchema } from "../src/theory.ts";
import { addHumanObjection, currentProofHash, disposeObjection, editSection } from "../src/coauthor.ts";
import { exportWorkbench } from "../src/export.ts";

function twelveSectionWorkbench() {
    const w = emptyWorkbench();
    const sections = Array.from({ length: 12 }, (_, i) => ({
        id: `s${i + 1}`,
        title: i === 11 ? "Main conclusion" : `Step ${i + 1}`,
        task: i === 11 ? "Assemble main theorem" : `Verify intermediate inequality ${i + 1}`,
        dependsOn: i === 0 ? [] : [`s${i}`],
        obligations: [],
    }));
    const p = newResearch("Every finite-rank faithful object satisfies the bound", ["Object has finite rank"]);
    p.phase = "awaiting-acceptance";
    p.plan = PlanSchema.parse({ title: "12-step argument", abstract: "Chain of 12 lemmas", conclusionId: "s12", sections });
    p.sections = Object.fromEntries(sections.map(s => [s.id, {
        ...emptyProgress(),
        status: "accepted" as const,
        attempts: 1,
        author: "model" as const,
        candidate: {
            id: `c-${s.id}`,
            value: SectionSchema.parse({
                body: `Long routine proof script for ${s.id}: ` + "algebra ".repeat(40),
                claimedResult: s.task,
                status: "complete",
                assumptions: p.assumptions,
                usedDependencies: s.dependsOn,
                gaps: [],
            }),
            objections: [],
            reviews: [],
            parents: [],
        },
    }]));
    w.proof = p;
    return w;
}

test("adversarial semantic-hallucination fixture surfaces faulty intermediate definition while suppressing >75% proof bulk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-cone-"));
    try {
        const store = new ObjectStore(dir);
        const w = twelveSectionWorkbench();
        const now = new Date().toISOString();
        // Inject a subtly vacuous intermediate definition (missing non-example & witness!) referenced by the proof.
        const faultyDef = TheoryEntrySchema.parse({
            version: 1,
            id: "def-vacuous-faithful",
            kind: "definition",
            title: "faithful object",
            statement: "An object X is faithful iff every morphism out of X is simultaneously zero and invertible",
            hypotheses: [],
            witnesses: [],
            nonExamples: [],
            instantiations: [],
            evidenceClass: "proposed",
            status: "candidate",
            derivedFrom: [],
            dependsOn: [],
            sources: ["model-draft"],
            caveats: [],
            reuse: emptyReuse(),
            createdAt: now,
            updatedAt: now,
        });
        await putTheoryEntry(store, w, faultyDef);
        const entries = await loadAllTheory(store, w);
        const cone = extractReviewCone(w, entries);
        assert.ok(cone.reductionRatio >= 0.75, `Expected >=75% node reduction, got ${(cone.reductionRatio * 100).toFixed(1)}%`);
        const defNode = cone.coneNodes.find(n => n.id === "theory.def-vacuous-faithful");
        assert.ok(defNode, "Faulty intermediate definition must appear in minimal review cone");
        assert.ok(defNode.riskFlags.includes("missing-witness"));
        assert.ok(defNode.riskFlags.includes("missing-non-example"));
        assert.ok(cone.suppressedNodes.some(n => n.id === "body.s5"));
        assert.match(formatReviewCone(cone), /theory\.def-vacuous-faithful/);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("hash-bound semantic alignment immediately invalidates when an underlying definition changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-align-"));
    try {
        const store = new ObjectStore(dir);
        const w = twelveSectionWorkbench();
        const now = new Date().toISOString();
        const defV1 = TheoryEntrySchema.parse({
            version: 1,
            id: "def-rank",
            kind: "definition",
            title: "finite rank",
            statement: "rank(M) = dim_Q(M tensor Q)",
            hypotheses: ["M is finitely generated"],
            witnesses: [{ label: "Z^2", detail: "rank 2" }],
            nonExamples: [{ label: "Q", violatedAxiom: "M is finitely generated", detail: "Not finitely generated over Z" }],
            instantiations: [],
            evidenceClass: "human-reviewed",
            status: "active",
            derivedFrom: [],
            dependsOn: [],
            sources: ["human"],
            caveats: [],
            reuse: emptyReuse(),
            createdAt: now,
            updatedAt: now,
        });
        await putTheoryEntry(store, w, defV1);
        w.activeTheory.push(defV1.id);
        let entries = await loadAllTheory(store, w);
        alignNode(w, entries, "theory.def-rank", "Matches standard torsion-free rank");
        let cone = extractReviewCone(w, entries);
        assert.equal(cone.coneNodes.find(n => n.id === "theory.def-rank")!.effectiveAlignment, "human-aligned");
        assert.equal(cone.staleCount, 0);
        // Mutate the definition statement; alignment must automatically become stale.
        const defV2 = TheoryEntrySchema.parse({ ...defV1, statement: "rank(M) = number of elements of M" });
        await putTheoryEntry(store, w, defV2);
        entries = await loadAllTheory(store, w);
        cone = extractReviewCone(w, entries);
        assert.equal(cone.coneNodes.find(n => n.id === "theory.def-rank")!.effectiveAlignment, "stale");
        assert.equal(cone.staleCount, 1);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("pluggable DeclarationGraphProvider seam supports external Lean declaration graphs", () => {
    const w = emptyWorkbench();
    const leanMockProvider: DeclarationGraphProvider = {
        extract() {
            return [
                { id: "lean.MainThm", kind: "target", title: "MainThm", statement: "theorem MainThm : P", contentHash: hash("MainThm"), dependsOn: ["lean.MyDef", "lean.AuxProof"], semanticCritical: true, riskFlags: [] },
                { id: "lean.MyDef", kind: "definition", title: "MyDef", statement: "def MyDef := ...", contentHash: hash("MyDef"), dependsOn: [], semanticCritical: true, riskFlags: [] },
                { id: "lean.AuxProof", kind: "proof-body", title: "AuxProof", statement: "by simp; omega", contentHash: hash("AuxProof"), dependsOn: [], semanticCritical: false, riskFlags: [] },
            ];
        },
    };
    const cone = extractReviewCone(w, [], { targetId: "lean.MainThm", provider: leanMockProvider });
    assert.deepEqual(cone.coneNodes.map(n => n.id), ["lean.MainThm", "lean.MyDef"]);
    assert.deepEqual(cone.suppressedNodes.map(n => n.id), ["lean.AuxProof"]);
    alignNode(w, [], "lean.MyDef", "Verified against informal definition", "human-aligned", { provider: leanMockProvider });
    const after = extractReviewCone(w, [], { targetId: "lean.MainThm", provider: leanMockProvider });
    assert.equal(after.alignedCount, 1);
});

test("living blueprint and Human-AI Collaboration Card export accurate authorship, evidence separation, and hash locks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-card-"));
    try {
        const store = new ObjectStore(dir);
        const w = twelveSectionWorkbench();
        // Co-author one section and record a non-destructive override on a human objection.
        editSection(w.proof!, "s12", { body: "Human closing argument combining s11", pin: true }, "Tightened conclusion");
        w.proof!.strategy = {
            id: "st-1",
            value: { target: w.proof!.problem, mechanism: "Chain", hypotheses: w.proof!.assumptions, lemmas: [], bottleneck: "None", gateway: { test: "t", ifPass: "p", ifFail: "f" }, alternatives: [], obligations: [], evidence: [] },
            objections: [],
            reviews: [],
            parents: [],
        };
        const obj = addHumanObjection(w.proof!, { claim: "Constant factor 2", reason: "Acceptable slack", severity: "major", scope: "target" });
        disposeObjection(w.proof!, obj.id, "Slack is harmless for qualitative bound", "override");
        const cone = extractReviewCone(w, []);
        const card = buildCollaborationCard(w, [], cone);
        assert.equal(card.autonomyTier, "human-ai-coauthored");
        assert.equal(card.evidenceLedger.humanOverriddenObjections, 1);
        assert.equal(card.evidenceLedger.humanAcceptanceRecorded, false);
        assert.equal(card.sectionAuthorship.find(s => s.id === "s12")!.author, "co-authored");
        assert.equal(card.sectionAuthorship.find(s => s.id === "s12")!.pinned, true);
        const bp = renderBlueprint(w, [], cone);
        assert.match(bp, /```mermaid/);
        assert.ok(bp.includes(`<!-- pi-math-base-hash: ${currentProofHash(w.proof!)} -->`));
        const cardMd = renderCollaborationCardMarkdown(card);
        assert.match(cardMd, /Human-AI Collaboration Card/);
        assert.match(cardMd, /human-ai-coauthored/);
        assert.match(cardMd, /distinct evidence classes/);
        const exportDir = await exportWorkbench(store, w);
        assert.match(await readFile(join(exportDir, "blueprint.md"), "utf8"), /flowchart TD/);
        assert.match(await readFile(join(exportDir, "review-cone.md"), "utf8"), /Semantic Review Cone/);
        const exportedCard = JSON.parse(await readFile(join(exportDir, "collaboration-card.json"), "utf8"));
        assert.equal(exportedCard.autonomyTier, "human-ai-coauthored");
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
