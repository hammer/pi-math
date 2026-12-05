import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generalizeProof, recordGeneralizationInWorkbench, recordRefactorInWorkbench, refactorProof, validateGeneralizationReport, validateRefactorReport } from "../src/abstract.ts";
import { newResearch } from "../src/proof.ts";
import { ConfigSchema, PlanSchema, SectionSchema } from "../src/schema.ts";
import { emptyProgress } from "../src/graph.ts";
import { Broker, type Worker } from "../src/inference.ts";
import { ObjectStore } from "../src/store.ts";
import { emptyWorkbench } from "../src/workbench.ts";
import { loadTheoryEntry } from "../src/theory.ts";

function acceptedProofFixture(widths: number[] = [4, 2, 1]) {
    const s = newResearch(
        "Every finite subgroup of the multiplicative group of a prime field F_p is cyclic",
        ["F_p is a field of prime order p", "G is a finite subgroup of F_p*", "p is odd"],
        { widths },
    );
    s.phase = "accepted";
    s.decisions.push({ kind: "accept", artifactHash: "a".repeat(64), reason: "Human verified proof", at: new Date().toISOString() });
    s.plan = PlanSchema.parse({
        title: "Cyclic finite subgroups of F_p*",
        abstract: "Use root counting over any field",
        conclusionId: "s2",
        sections: [
            { id: "s1", title: "Root bound", task: "x^d - 1 has at most d roots in a field", dependsOn: [], obligations: [] },
            { id: "s2", title: "Euler totient count", task: "Conclude G is cyclic from divisor counting", dependsOn: ["s1"], obligations: [] },
        ],
    });
    s.sections = {
        s1: {
            ...emptyProgress(), status: "accepted", attempts: 1,
            candidate: { id: "c1", value: SectionSchema.parse({ body: "In any integral domain, x^d - 1 has at most d roots.", claimedResult: "Root bound", status: "complete", assumptions: s.assumptions, usedDependencies: [], gaps: [] }), objections: [], reviews: [], parents: [] },
        },
        s2: {
            ...emptyProgress(), status: "accepted", attempts: 1,
            candidate: { id: "c2", value: SectionSchema.parse({ body: "Sum of phi(d) over d|n gives an element of order n; primality of p and oddness of p were never used.", claimedResult: "G is cyclic", status: "complete", assumptions: s.assumptions, usedDependencies: ["s1"], gaps: [] }), objections: [], reviews: [], parents: [] },
        },
    };
    return s;
}

test("generalizeProof recovers unused hypotheses, uses lean abstractionWidths, and never transfers acceptance to generalized candidates", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-gen-"));
    try {
        const store = new ObjectStore(dir), w = emptyWorkbench();
        const state = acceptedProofFixture([4, 2, 1]); // abstractionWidths defaults to [2, 1] -> 6 calls (not 14!)
        w.proof = state;
        const worker: Worker = { async complete(r) {
            const payload = {
                sourceTarget: state.problem,
                usedAssumptions: ["G is a finite subgroup of K*"],
                unusedAssumptions: ["F_p is a field of prime order p", "p is odd"],
                summary: "Only integral-domain root counting is used; primality and oddness are redundant.",
                candidates: [{
                    id: "cyclic-integral-domain",
                    title: "Finite multiplicative subgroups of integral domains are cyclic",
                    generalizedStatement: "Every finite subgroup of the multiplicative group of units of an integral domain is cyclic",
                    retainedHypotheses: ["D is an integral domain", "G is a finite subgroup of D*"],
                    droppedHypotheses: [{ hypothesis: "p is odd", whyUnused: "Never invoked in root bound or totient sum", boundaryProbe: "Check F_2* (trivial group, cyclic)" }],
                    abstractedObjects: [{ concrete: "Prime field F_p", abstractInterface: "Integral domain D", minimalAxioms: ["Commutative ring with 1 != 0", "No zero divisors"] }],
                    witnesses: [{ label: "F_4*", detail: "Non-prime field; F_4* is cyclic of order 3" }],
                    nonExamples: [{ label: "Z/8Z*", violatedAxiom: "No zero divisors", detail: "(Z/8Z)* = {1,3,5,7} is Klein 4-group, non-cyclic" }],
                    testableConsequence: "Every finite subgroup of C* consists of nth roots of unity and is cyclic",
                    caveats: ["Requires re-proving root bound over integral domains without assuming inverses"],
                }],
            };
            if (r.role.endsWith("/generate"))
                return { text: JSON.stringify(payload) };
            if (r.role.endsWith("/synthesize"))
                return { text: JSON.stringify({ value: payload, resolutions: [] }) };
            return { text: JSON.stringify({ verdict: "accept", summary: "Boundary probe Z/8Z* confirms zero-divisor hypothesis is tight", issues: [], resolved: [] }) };
        } };
        const broker = new Broker(worker, state.config);
        const bundle = await generalizeProof(state, broker);
        // Lean widths [2, 1] with 1 critic = 3 nodes * 2 calls = 6 calls (far cheaper than 14).
        assert.equal(broker.usage.calls, 6);
        const res = await recordGeneralizationInWorkbench(store, w, state, bundle);
        assert.equal(res.flaggedByCritics, false);
        assert.equal(res.createdIds.length, 1);
        assert.equal(w.abstractions.length, 1);
        // Strict non-transferability: source proof is 'accepted', generalized candidate MUST be 'proposed' & 'candidate'.
        const entry = await loadTheoryEntry(store, w, res.createdIds[0]!);
        assert.equal(entry.status, "candidate");
        assert.equal(entry.evidenceClass, "proposed");
        assert.equal(entry.kind, "abstraction");
        assert.ok(entry.caveats.some(c => c.includes("does NOT inherit acceptance")));
        assert.equal(state.phase, "accepted", "Original proof remains untouched");
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("adversarial boundary critic flags false over-generalization on candidate caveats and failedInstantiations", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-overgen-"));
    try {
        const store = new ObjectStore(dir), w = emptyWorkbench();
        const state = acceptedProofFixture([1]); // onboarding [1] -> abstractionWidths [1] = 2 calls
        w.proof = state;
        const worker: Worker = { async complete(r) {
            if (r.role.endsWith("/generate")) {
                return { text: JSON.stringify({
                    sourceTarget: state.problem,
                    usedAssumptions: [],
                    unusedAssumptions: ["No zero divisors"],
                    summary: "Claim it holds for all commutative rings",
                    candidates: [{
                        id: "overgen-ring",
                        title: "All finite unit subgroups of commutative rings are cyclic",
                        generalizedStatement: "Every finite subgroup of R* for any commutative ring R is cyclic",
                        retainedHypotheses: ["R is a commutative ring"],
                        droppedHypotheses: [{ hypothesis: "No zero divisors", whyUnused: "Claimed unnecessary", boundaryProbe: "Check Z/8Z" }],
                        abstractedObjects: [],
                        witnesses: [{ label: "Z*", detail: "{1,-1} is cyclic" }],
                        nonExamples: [{ label: "M_2(F_2)*", violatedAxiom: "Commutative", detail: "GL_2(F_2) = S_3 is non-abelian" }],
                        testableConsequence: "(Z/8Z)* would be cyclic",
                        caveats: [],
                    }],
                }) };
            }
            return { text: JSON.stringify({
                verdict: "reject",
                summary: "False over-generalization: zero divisors break root bound",
                issues: [{ claim: "Counterexample (Z/8Z)*", reason: "(Z/8Z)* is isomorphic to C_2 x C_2 and has 4 roots of x^2 - 1 = 0", severity: "fatal", scope: "artifact", sections: [] }],
                resolved: [],
            }) };
        } };
        const broker = new Broker(worker, state.config);
        const bundle = await generalizeProof(state, broker);
        assert.equal(broker.usage.calls, 2);
        const res = await recordGeneralizationInWorkbench(store, w, state, bundle);
        assert.equal(res.flaggedByCritics, true);
        const entry = await loadTheoryEntry(store, w, res.createdIds[0]!);
        assert.ok(entry.caveats.some(c => c.includes("Counterexample (Z/8Z)*")));
        assert.equal(entry.reuse.failedInstantiations.length, 1);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("anti-fluff validators reject verbatim non-generalizations and refactorings citing invented sections", () => {
    const state = acceptedProofFixture([1]);
    assert.throws(() => validateGeneralizationReport({
        sourceTarget: state.problem,
        usedAssumptions: [],
        unusedAssumptions: [],
        summary: "No change",
        candidates: [{
            id: "noop",
            title: "Same",
            generalizedStatement: state.problem,
            retainedHypotheses: [],
            droppedHypotheses: [],
            abstractedObjects: [],
            witnesses: [{ label: "w", detail: "d" }],
            nonExamples: [{ label: "n", violatedAxiom: "a", detail: "d" }],
            testableConsequence: "t",
            caveats: [],
        }],
    }, state), /verbatim without generalizing/);
    assert.throws(() => validateRefactorReport({
        sourceTarget: state.problem,
        groundUpDiagnosis: "Diag",
        refactoredOutlineSummary: "Outline",
        extracted: [{
            id: "lem-1",
            kind: "lemma",
            title: "Bogus",
            statement: "S",
            hypotheses: [],
            extractedFromSections: ["nonexistent-section"],
            witnesses: [{ label: "w", detail: "d" }],
            nonExamples: [{ label: "n", violatedAxiom: "a", detail: "d" }],
            compressionRationale: "Compresses",
            caveats: [],
        }],
    }, state), /unknown section nonexistent-section/);
});

test("refactorProof extracts modular library candidates and respects cancellation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-ref-"));
    try {
        const store = new ObjectStore(dir), w = emptyWorkbench();
        const state = acceptedProofFixture([1]);
        const worker: Worker = { async complete(r) {
            if (r.role.endsWith("/generate")) {
                return { text: JSON.stringify({
                    sourceTarget: state.problem,
                    groundUpDiagnosis: "Section s1 reproves the polynomial root bound from scratch.",
                    refactoredOutlineSummary: "Extract root-bound lemma and invoke it directly in s2.",
                    extracted: [{
                        id: "lem-root-bound",
                        kind: "lemma",
                        title: "Polynomial root bound in integral domains",
                        statement: "A nonzero degree-d polynomial over an integral domain has at most d roots",
                        hypotheses: ["D is an integral domain", "deg(f) = d >= 0"],
                        extractedFromSections: ["s1"],
                        witnesses: [{ label: "x^2-1 in Z", detail: "2 roots" }],
                        nonExamples: [{ label: "x^2-1 in Z/8Z", violatedAxiom: "Integral domain", detail: "4 roots" }],
                        compressionRationale: "Reusable across finite fields, cyclotomic extensions, and primitive root proofs",
                        caveats: [],
                    }],
                }) };
            }
            return { text: JSON.stringify({ verdict: "accept", summary: "Clean extraction", issues: [], resolved: [] }) };
        } };
        const bundle = await refactorProof(state, new Broker(worker, state.config));
        const res = await recordRefactorInWorkbench(store, w, state, bundle);
        assert.equal(res.createdIds.length, 1);
        const entry = await loadTheoryEntry(store, w, res.createdIds[0]!);
        assert.equal(entry.kind, "lemma");
        assert.equal(entry.status, "candidate");
        assert.equal(entry.evidenceClass, "proposed");
        // Cancellation propagates immediately without dispatching calls.
        const aborted = new Broker(worker, ConfigSchema.parse({ widths: [1] }), async () => { }, AbortSignal.abort());
        await assert.rejects(refactorProof(state, aborted), /cancelled/);
        assert.equal(aborted.usage.calls, 0);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
