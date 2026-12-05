import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { defRef, evaluate, expandDefinitions, n, op, parseExpr, tautology, v, validateDefinitionEnv, type DefinitionEnv } from "../src/expressions.ts";
import { AlgebraProver, certificateComplexity, certify, verifyCertificate } from "../src/certificate.ts";
import { leanSource } from "../src/lean.ts";
import { conceptFlags, detectConcepts } from "../src/concepts.ts";
import { assess, checkedFeedback, DiscoveryEngine, newDiscovery, parseDataset, promoteDiscoveryDefinition, type Policy } from "../src/discovery.ts";
import { HeuristicPolicy, spotSymbolically } from "../src/policies.ts";
import { eulerIdentity } from "../examples/formulas.ts";
import { runMatchedBudgetReuseEval } from "../examples/evaluate-reuse.ts";
import { emptyWorkbench, parseWorkbench } from "../src/workbench.ts";

const eulerDataset = () => readFile(new URL("../examples/euler-data.json", import.meta.url), "utf8").then(s => parseDataset(JSON.parse(s)));

test("def AST nodes maintain exact parity across evaluation, certificates, Lean translation, and tautology checks", async () => {
    const d = await eulerDataset();
    const defs: DefinitionEnv = {
        chi: op("add", op("sub", v("V"), v("E")), v("F")),
        b0: op("sub", v("V"), v("r1")),
        b1: op("sub", v("n1"), v("r2")),
    };
    validateDefinitionEnv(defs, d.features);
    // Compact composed Euler-Poincare statement: chi = (b0 - b1) + n2, identical to eulerIdentity!
    const compact = op("eq", defRef("chi"), op("add", op("sub", defRef("b0"), defRef("b1")), v("n2")));
    for (const row of d.rows)
        assert.equal(evaluate(compact, row.values, defs), evaluate(eulerIdentity, row.values));
    const certCompact = certify(compact, d.premises, defs);
    assert.ok(certCompact);
    assert.equal(verifyCertificate(compact, d.premises, certCompact, defs), true);
    assert.ok(certificateComplexity(certCompact) >= 2);
    // Lean translation emits deterministic let bindings with safe identifiers and zero raw user injection.
    const lean = leanSource(compact, d.premises, defs);
    assert.match(lean, /let d0 : Int :=/);
    assert.match(lean, /let d1 : Int :=/);
    assert.match(lean, /let d2 : Int :=/);
    assert.doesNotMatch(lean, /sorry|admit|\bchi\b|\bb0\b|\bb1\b/);
    // Tautology check catches disguised tautology wrapped in def.
    const disguisedTaut = op("implies", op("eq", defRef("chi"), n(2)), op("eq", op("add", op("sub", v("V"), v("E")), v("F")), n(2)));
    assert.equal(tautology(disguisedTaut, defs), true);
});

test("wrapping a known premise inside a def cannot bypass nondegeneracy checks", async () => {
    const d = await eulerDataset();
    // Premise 0 is r1 + n1 = E. Wrap r1 + n1 into def "edgeSum".
    const defs: DefinitionEnv = { edgeSum: op("add", v("r1"), v("n1")) };
    const disguisedPremise = op("eq", defRef("edgeSum"), v("E"));
    const ev = assess(disguisedPremise, d, defs);
    assert.equal(ev.nondegenerate, false);
    assert.ok(ev.reasons.includes("known-premise") || ev.reasons.includes("known-premise-consequence"));
});

test("cyclic definitions, excessive depth, unknown defs, and algebraically proportional duplicates are rejected", async () => {
    const d = await eulerDataset();
    const state = newDiscovery(d);
    // Cyclic definitions fail validation.
    assert.throws(() => expandDefinitions(defRef("a"), { a: op("add", defRef("b"), n(1)), b: defRef("a") }), /Cyclic/);
    // Depth > 4 fails validation.
    const deepDefs: DefinitionEnv = {
        d1: op("add", v("V"), n(1)),
        d2: op("add", defRef("d1"), n(1)),
        d3: op("add", defRef("d2"), n(1)),
        d4: op("add", defRef("d3"), n(1)),
        d5: op("add", defRef("d4"), n(1)),
    };
    assert.throws(() => expandDefinitions(defRef("d5"), deepDefs, 4), /max depth/);
    // Unknown definition fails parsing.
    assert.throws(() => parseExpr(op("eq", defRef("missing"), n(0)), d.features, {}), /Unknown definition/);
    // Single-feature alias rejected by promoteDiscoveryDefinition.
    assert.throws(() => promoteDiscoveryDefinition(state, "twoV", op("mul", n(2), v("V"))), /single raw feature/);
    // Valid promotion succeeds, then proportional duplicate 2*(V - E + F) is rejected!
    promoteDiscoveryDefinition(state, "chi", op("add", op("sub", v("V"), v("E")), v("F")));
    assert.throws(() => promoteDiscoveryDefinition(state, "doubleChi", op("mul", n(2), op("add", op("sub", v("V"), v("E")), v("F")))), /algebraically proportional/);
});

test("closed-loop promoted definitions enable compact symbolic discovery, compression diagnostics, declarative concepts, and MECA mechanisms", async () => {
    const d = await eulerDataset();
    const state = newDiscovery(d, 4);
    promoteDiscoveryDefinition(state, "chi", op("add", op("sub", v("V"), v("E")), v("F")));
    promoteDiscoveryDefinition(state, "b0", op("sub", v("V"), v("r1")));
    promoteDiscoveryDefinition(state, "b1", op("sub", v("n1"), v("r2")));
    // Verify spotSymbolically discovers the exact certified Euler-Poincare relation directly over promoted definitions!
    const spotted = spotSymbolically({
        description: d.description,
        features: d.features,
        activeDefinitions: state.activeDefinitions!,
        patch: "all",
        rows: d.rows.map(r => ({ ...r, weight: 1 })),
        controls: { featureCount: 8, priors: { sub: 0.5, add: 0.5 }, reason: "Test hierarchical discovery" },
        feedback: null,
        history: [],
    });
    const foundRelation = spotted.find(a => {
        const ev = assess(a.expression, d, state.activeDefinitions);
        return ev.nondegenerate && Boolean(certify(a.expression, d.premises, state.activeDefinitions));
    });
    assert.ok(foundRelation, `Expected symbolic search over promoted chi, b0, b1 to find a certified nondegenerate Euler-Poincare identity, got: ${spotted.map(x => x.description).join(", ")}`);
    // Run DiscoveryEngine with a MECA mechanism attached and check diagnostics + checkpoint round-trip.
    const base = new HeuristicPolicy();
    const mecaPolicy: Policy = {
        control: i => base.control(i),
        features: async () => ({ atoms: [{ expression: foundRelation.expression, description: "Euler-Poincare identity via promoted definitions" }], definitions: [] }),
        scaffold: async i => ({
            expression: { kind: "atom", id: i.atoms[0]!.id },
            reason: "Relate Euler characteristic and Betti numbers via rank-nullity",
            mechanism: { kind: "invariant", explanation: "Alternating rank-nullity across simplicial boundary maps cancels r1 and r2", falsificationRegime: "Non-finite complexes where chain ranks diverge" },
        }),
        skeptic: i => base.skeptic(i),
    };
    const engine = new DiscoveryEngine(state, mecaPolicy, new AlgebraProver());
    await engine.step();
    assert.equal(state.status, "candidate-found");
    const round = state.rounds[0]!;
    checkedFeedback(round.conjecture, round.premises, round.proof, state.activeDefinitions);
    assert.equal(round.mechanism!.kind, "invariant");
    assert.ok(round.diagnostics!.compressionRatio > 0);
    assert.ok(round.diagnostics!.expandedSize > round.diagnostics!.statementSize);
    assert.ok(round.diagnostics!.usesDefinitions.length >= 2);
    // Declarative concept detection works through promoted def nodes!
    assert.deepEqual(conceptFlags(round.conjecture, state.activeDefinitions), { chi: true, b1: true });
    const customDetected = detectConcepts(round.conjecture, [{ id: "b0", linearForm: { V: 1, r1: -1 } }], state.activeDefinitions);
    assert.equal(customDetected.b0, true);
    // Survives Workbench v2 strict parse validation.
    const w = emptyWorkbench();
    w.discovery = state;
    assert.equal(parseWorkbench(w).discovery!.rounds[0]!.diagnostics!.statementSize, round.diagnostics!.statementSize);
});

test("matched-budget cross-problem reuse evaluation charges digestion against shared call budget", async () => {
    const report = await runMatchedBudgetReuseEval(34);
    assert.equal(report.mode, "fixture-dry-run");
    assert.equal(report.results.length, 2);
    for (const r of report.results) {
        assert.ok(r.withTheory.digestionCalls > 0, "Digestion calls must be explicitly accounted for");
        assert.ok(r.withTheory.totalCalls <= r.matchedCallCap);
        assert.ok(r.baseline.totalCalls <= r.matchedCallCap);
        assert.equal(r.withTheory.recordedAcceptedRuns, 1);
    }
    assert.match(report.caveat, /do NOT establish live LLM proof-quality gains/);
});
