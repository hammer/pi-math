import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { extractSkeletonFromProof, formatUnificationSummary, recordUnificationInWorkbench, resolveUnificationTargets, unifyArtifacts, validateUnificationReport, type UnificationReport } from "../src/abstract.ts";
import { newResearch } from "../src/proof.ts";
import { ConfigSchema, PlanSchema, SectionSchema } from "../src/schema.ts";
import { emptyProgress } from "../src/graph.ts";
import { Broker, type Worker } from "../src/inference.ts";
import { ObjectStore } from "../src/store.ts";
import { emptyWorkbench } from "../src/workbench.ts";
import { emptyReuse, loadAllTheory, loadTheoryEntry, putTheoryEntry, TheoryEntrySchema } from "../src/theory.ts";

function makeProof(title: string, problem: string, mechanism: string, bodyRepeat = 1) {
    const s = newResearch(problem, [`Standard axioms for ${title}`], { widths: [1] });
    s.phase = "accepted";
    s.strategy = {
        id: `strat-${title.slice(0, 6)}`,
        value: { target: problem, mechanism, hypotheses: s.assumptions, lemmas: [], bottleneck: "Boundary exactness", gateway: { test: "t", ifPass: "p", ifFail: "f" }, alternatives: [], obligations: [], evidence: [] },
        objections: [],
        reviews: [],
        parents: [],
    };
    s.plan = PlanSchema.parse({
        title,
        abstract: mechanism,
        conclusionId: "s2",
        sections: [
            { id: "s1", title: "Additive invariant", task: `Define alternating count for ${title}`, dependsOn: [], obligations: [] },
            { id: "s2", title: "Invariance theorem", task: `Prove alternating sum equals homology rank sum for ${title}`, dependsOn: ["s1"], obligations: [] },
        ],
    });
    s.sections = {
        s1: {
            ...emptyProgress(), status: "accepted", attempts: 1,
            candidate: { id: "c1", value: SectionSchema.parse({ body: "Detail ".repeat(bodyRepeat), claimedResult: `Additive count for ${title}`, status: "complete", assumptions: s.assumptions, usedDependencies: [], gaps: [], motivation: { keyIdea: "Alternating sum cancels intermediate image ranks", whyThisMove: "Avoids basis-dependent choices" } }), objections: [], reviews: [], parents: [] },
        },
        s2: {
            ...emptyProgress(), status: "accepted", attempts: 1,
            candidate: { id: "c2", value: SectionSchema.parse({ body: "Proof ".repeat(bodyRepeat), claimedResult: problem, status: "complete", assumptions: s.assumptions, usedDependencies: ["s1"], gaps: [] }), objections: [], reviews: [], parents: [] },
        },
    };
    return s;
}

test("cross-problem anti-unification extracts common interface, instantiation dictionaries, transferred conjectures, obstructions, and multi-hop stepping stones", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-unify-"));
    try {
        const store = new ObjectStore(dir), w = emptyWorkbench();
        const algebraic = makeProof("Rank-nullity chain", "Alternating sum of vector space dimensions in a finite chain complex equals alternating sum of homology dimensions", "Telescoping rank-nullity across differentials");
        const topological = makeProof("Polyhedral Euler formula", "V - E + F equals b0 - b1 + b2 for finite closed orientable surfaces", "Apply alternating rank-nullity to simplicial boundary maps");
        const algAddr = await store.put(algebraic);
        w.pastRuns.push(algAddr);
        w.proof = topological;
        // Add an active stepping stone in Theory Registry to test multi-hop retrieval.
        const now = new Date().toISOString();
        const stone = TheoryEntrySchema.parse({
            version: 1,
            id: "lem-exact-additivity",
            kind: "lemma",
            title: "Additivity in short exact sequences",
            statement: "For 0 -> A -> B -> C -> 0, f(B) = f(A) + f(C) for any additive function on finite-length objects",
            hypotheses: ["Abelian category with finite-length objects"],
            witnesses: [{ label: "FinVect", detail: "dim(B) = dim(A) + dim(C)" }],
            nonExamples: [{ label: "InfVect", violatedAxiom: "finite-length", detail: "Infinite dimension fails subtraction" }],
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
        await putTheoryEntry(store, w, stone);
        const skeletons = await resolveUnificationTargets(store, w, ["current", algAddr.slice(0, 12)]);
        assert.equal(skeletons.length, 2);
        const refA = skeletons[0]!.refId, refB = skeletons[1]!.refId;
        let sawSteppingStone = false;
        const worker: Worker = { async complete(r) {
            const input = JSON.parse(r.prompt);
            if (r.role.endsWith("/generate")) {
                if (Array.isArray(input.task.multiHopSteppingStones) && input.task.multiHopSteppingStones.some((e: { id: string }) => e.id === "lem-exact-additivity"))
                    sawSteppingStone = true;
                const report: UnificationReport = {
                    inputRefs: [refA, refB],
                    commonInterface: {
                        id: "euler-poincare-grothendieck",
                        title: "Additive Euler-Poincare invariant on finite chain complexes",
                        statement: "For any finite chain complex C_* in an abelian category equipped with an additive Grothendieck-group homomorphism f: K_0 -> A, sum (-1)^i f(C_i) = sum (-1)^i f(H_i(C_*)).",
                        minimalAxioms: ["Abelian category with finite-length objects", "Chain complex with d^2 = 0 of bounded support", "Additive invariant f on short exact sequences"],
                        witnesses: [{ label: "Finite CW complexes", detail: "f = rank over Z recovers chi = sum (-1)^i b_i" }],
                        nonExamples: [{ label: "Infinite-dimensional Banach complex", violatedAxiom: "finite-length objects", detail: "Alternating sum of infinite dimensions is undefined without Fredholm restriction" }],
                    },
                    instantiationMaps: [
                        { domain: "Polyhedral topology", targetRef: refA, mapping: [{ abstractTerm: "C_i", concreteTerm: "Free abelian group on i-cells (V, E, F)", justification: "Simplicial chain group" }, { abstractTerm: "f", concreteTerm: "Rank", justification: "Additive on finite-rank free abelian groups" }] },
                        { domain: "Linear algebra", targetRef: refB, mapping: [{ abstractTerm: "C_i", concreteTerm: "Finite-dimensional vector space V_i", justification: "Bounded chain complex" }, { abstractTerm: "f", concreteTerm: "dim_k", justification: "Rank-nullity theorem" }] },
                    ],
                    transferredConjectures: [{
                        id: "conj-group-action-lefschetz",
                        sourceDomain: "Linear algebra (trace of endomorphism)",
                        targetDomain: "Polyhedral topology",
                        statement: "Replacing dim with trace of a chain map yields the Lefschetz fixed-point alternating trace identity",
                        hypotheses: ["Chain endomorphism on a finite CW complex"],
                        falsificationTest: "Check antipodal map on S^2: alternating trace is 1 - 0 + (-1) = 0, matching zero fixed points",
                    }],
                    obstructions: [{
                        id: "obs-non-finite-support",
                        failedTransport: "Direct Euler sum fails on non-compact manifolds or infinite complexes",
                        missingProperty: "Finiteness of total chain rank",
                        candidateInvariant: "L^2-Betti numbers / von Neumann dimension on Hilbert modules",
                    }],
                    summary: "Both proofs instantiate Grothendieck-group additivity on bounded chain complexes.",
                };
                return { text: JSON.stringify(report) };
            }
            return { text: JSON.stringify({ verdict: "accept", summary: "Dictionaries and counterexample are tight", issues: [], resolved: [] }) };
        } };
        const { bundle, promptChars } = await unifyArtifacts(skeletons, new Broker(worker, ConfigSchema.parse({ widths: [1] })), { theoryEntries: await loadAllTheory(store, w) });
        assert.equal(sawSteppingStone, true);
        assert.ok(promptChars < 12000);
        const res = await recordUnificationInWorkbench(store, w, skeletons, bundle);
        assert.equal(res.createdIds.length, 3); // interface + analogy + obstruction
        for (const id of res.createdIds) {
            const entry = await loadTheoryEntry(store, w, id);
            assert.equal(entry.status, "candidate");
            assert.equal(entry.evidenceClass, "proposed");
        }
        assert.match(formatUnificationSummary(bundle, res.createdIds), /Lefschetz/);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("anti-fluff validator rejects unification missing an instantiation map, missing non-example, or producing zero testable content", () => {
    const s1 = extractSkeletonFromProof(makeProof("Domain A", "Claim A", "Mech A"), "dom-a");
    const s2 = extractSkeletonFromProof(makeProof("Domain B", "Claim B", "Mech B"), "dom-b");
    const base: UnificationReport = {
        inputRefs: ["dom-a", "dom-b"],
        commonInterface: {
            id: "common-1",
            title: "Common",
            statement: "Abstract",
            minimalAxioms: ["Axiom 1"],
            witnesses: [{ label: "w", detail: "d" }],
            nonExamples: [{ label: "n", violatedAxiom: "Axiom 1", detail: "d" }],
        },
        instantiationMaps: [
            { domain: "A", targetRef: "dom-a", mapping: [{ abstractTerm: "X", concreteTerm: "A", justification: "j" }] },
            { domain: "B", targetRef: "dom-b", mapping: [{ abstractTerm: "X", concreteTerm: "B", justification: "j" }] },
        ],
        transferredConjectures: [{ id: "tc-1", sourceDomain: "A", targetDomain: "B", statement: "Conjecture", hypotheses: [], falsificationTest: "Test" }],
        obstructions: [],
        summary: "Unifies A and B",
    };
    validateUnificationReport(base, [s1, s2]);
    // Missing dictionary for dom-b fails.
    assert.throws(() => validateUnificationReport({ ...base, instantiationMaps: [base.instantiationMaps[0]!, { ...base.instantiationMaps[0]!, domain: "A2" }] }, [s1, s2]), /missing instantiation dictionary for dom-b/);
    // Zero transferred conjectures AND zero obstructions (pure verbal renaming) fails.
    assert.throws(() => validateUnificationReport({ ...base, transferredConjectures: [], obstructions: [] }, [s1, s2]), /transferred conjecture or one concrete structural obstruction/);
});

test("structural skeleton compression keeps 4 bulky archived proofs compact for 32K local contexts", () => {
    // Each proof has ~28 KB of raw prose bodies (4 * 28 KB = ~112 KB raw).
    const bulky = Array.from({ length: 4 }, (_, i) => makeProof(`Bulky proof ${i}`, `Theorem ${i}`, `Mechanism ${i}`, 2500));
    const rawSize = JSON.stringify(bulky).length;
    assert.ok(rawSize > 100000);
    const skeletons = bulky.map((p, i) => extractSkeletonFromProof(p, `run-${i}`));
    const skeletonSize = JSON.stringify(skeletons).length;
    assert.ok(skeletonSize < 8000, `Expected compact skeletons <8 KB for 32K contexts, got ${skeletonSize} chars`);
});
