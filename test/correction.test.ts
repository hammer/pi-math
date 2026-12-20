import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyCorrection, challengeSection, proposeCorrection, recordChallenge, showCorrection } from "../src/correction.ts";
import { checkExample } from "../src/counterexample.ts";
import { Broker, type WorkerRequest } from "../src/inference.ts";
import { approve, collectAllObjections, newResearch, ProofEngine } from "../src/proof.ts";
import { compileStudy } from "../src/proof-review.ts";
import { StateSchema, type ResearchState } from "../src/schema.ts";
import { StageRunner } from "../src/tree.ts";
import { emptyProgress } from "../src/graph.ts";
import { disposeObjection, togglePinSection } from "../src/coauthor.ts";

const read = (name: string) => JSON.parse(readFileSync("examples/proof-search/" + name + ".json", "utf8"));
const interior = read("interior"), square = read("square-root"), tie = read("tied-weights");
const fixed = "Choose a representation from the contact set with the fewest positive coefficients.";
const clean = { verdict: "accept", summary: "Reviewed", issues: [], resolved: [] };
function project() {
    const { plan, study } = compileStudy(read("geometry-plan"));
    const s = newResearch(study.target.problem, [], { widths: [1] });
    s.plan = plan;
    s.phase = "awaiting-acceptance";
    for (const t of plan.sections) s.sections[t.id] = {
        ...emptyProgress(), status: "accepted", candidate: {
            id: "draft-" + t.id, reviews: [], parents: [], objections: [],
            value: { status: "complete", body: t.id === "B" ? interior.quote : "Proof of " + t.id,
                claimedResult: t.task, assumptions: [], gaps: [], usedDependencies: t.dependsOn },
        },
    };
    s.verification = { id: "global", value: { verdict: "accept", defects: [], summary: "Private verdict" },
        parents: [], reviews: [], objections: [] };
    return s;
}
function mock(s: ResearchState, response: (req: WorkerRequest) => unknown) {
    return new Broker({ async complete(req) { return { text: JSON.stringify(response(req)) }; } }, s.config);
}
function writer(s: ResearchState, body = fixed, resolve = true) {
    return mock(s, req => {
        const p = JSON.parse(req.prompt);
        if (req.role === "section/generate") {
            assert.deepEqual(p.task.dependencies.map((d: { id?: string; task: { id: string } }) => d.id ?? d.task.id), ["A"]);
            assert.equal(p.task.objections[0].source, "counterexample");
            assert.match(p.task.objections[0].reason, /squared radius 1/);
            return { body, claimedResult: p.task.assigned.task, assumptions: [], status: "complete", gaps: [], usedDependencies: ["A"] };
        }
        assert.equal(req.role, "section/critic");
        return { ...clean, resolved: resolve ? p.inheritedObjections.map(({ id }: { id: string }) => ({ id, reason: "Corrected support" })) : [] };
    });
}
async function challenged() {
    const s = project();
    recordChallenge(s, await challengeSection(s, "B", { file: interior }));
    return s;
}
test("finite search respects premises, exact arithmetic, type and resource bounds", () => {
    const run = (test: unknown) => checkExample(square.quote, { ...square, test });
    assert.match(run(square.test).detail, /"x":-1/);
    const domain = (values: number[]) => ({ ...square.test, domains: [{ name: "x", values }] });
    assert.equal(run(domain([0, 1])).outcome, "inconclusive");
    assert.equal(run(domain([0])).outcome, "inapplicable");
    const big = domain([Number.MAX_SAFE_INTEGER]);
    const x = { kind: "var", name: "x" };
    const prod = { kind: "mul", left: x, right: x };
    assert.equal(run({ ...big, premises: [], conclusion: { kind: "eq", left: prod,
        right: { kind: "add", left: prod, right: { kind: "int", value: 1 } } } }).outcome, "counterexample");
    assert.throws(() => run({ ...big, conclusion: x }), /Boolean/);
    assert.throws(() => run(domain([Number.MAX_SAFE_INTEGER + 1])));
    assert.throws(() => run({ ...big, domains: ["x", "x"].map(name => ({ name, values: [1] })) }), /Duplicate/);
    assert.throws(() => run({ ...big, domains: ["x", "y", "z"].map(name => ({ name, values: Array(17).fill(1) })) }), /4096/);
    assert.throws(() => run({ ...big, conclusion: { kind: "eval", source: "1" } }));
    assert.throws(() => checkExample("another draft", square), /absent/);
});
test("geometry checks validate the contact set, separation and the exact ratio tie", () => {
    const run = (test: unknown) => checkExample(interior.quote, { ...interior, test });
    assert.match(run(interior.test).detail, /strictly inside/);
    assert.equal(run({ kind: "interior", points: [[1], [0]] }).outcome, "inapplicable");
    assert.throws(() => run({ kind: "interior", points: [[1], [1]] }), /distinct/);
    assert.throws(() => run({ kind: "interior", points: [[1], [-1, 0]] }), /dimension/);
    const positive = { kind: "positive", points: [[-1, 0], [1, 0], [0, 1]], normal: [0, 1] };
    assert.equal(run(positive).outcome, "counterexample");
    assert.equal(run({ ...positive, normal: [1, 0] }).outcome, "inapplicable");
    assert.equal(run({ ...positive, points: [[-2, 0], [2, 0], [0, 1]] }).outcome, "inapplicable");
    assert.match(run(tie.test).detail, /indices 0, 2/);
    assert.equal(run({ ...tie.test, weights: [1, 1, 1, 2] }).outcome, "inapplicable");
    assert.equal(run({ ...tie.test, relation: [0, 0, 0, 0] }).outcome, "inapplicable");
    assert.throws(() => run({ ...tie.test, relation: [1, -1] }));
});
test("a fresh challenge is blind, can abstain, and cannot act on a stale or absent quotation", async () => {
    const s = project(), before = structuredClone(s);
    const broker = mock(s, req => {
        assert.equal(req.role, "verify/challenge");
        assert.doesNotMatch(req.prompt, /Private verdict|reviews|objections|accepted|draft-A|Proof of A/);
        assert.equal(JSON.parse(req.prompt).body, interior.quote);
        return { summary: "No suitable example", example: null };
    });
    const answer = await challengeSection(s, "B", { broker });
    assert.equal(recordChallenge(s, answer).outcome, "inconclusive");
    assert.deepEqual(s, before);
    await assert.rejects(challengeSection(s, "B", { broker: mock(s, () => ({ summary: "spurious", example: square })) }), /absent/);
    const evidence = await challengeSection(s, "B", { file: interior });
    s.sections.A!.candidate!.value.body += " changed";
    assert.throws(() => recordChallenge(s, evidence), /Stale/);
    s.phase = "awaiting-plan";
    await assert.rejects(challengeSection(s, "B", { file: interior }), /approved plan/);
    await assert.rejects(proposeCorrection(s, "B", "fix", broker), /approved plan/);
    assert.equal(broker.usage.calls, 1);
});
test("counterexample reopens just its branch, preview survives restore, human application retains review and history", async () => {
    const s = project(), before = structuredClone(s);
    const broker = mock(s, () => ({ summary: "Test a point inside", example: interior }));
    const result = recordChallenge(s, await challengeSection(s, "B", { broker }));
    assert.equal(result.outcome, "counterexample");
    assert.equal(s.phase, "solve");
    assert.equal(s.verification, null);
    assert.deepEqual(Object.values(s.sections).map(p => p.status), ["accepted", "pending", "pending", "accepted", "pending"]);
    const objection = collectAllObjections(s)[0]!.objection;
    assert.equal(objection.source, "counterexample");
    const calls = writer(s);
    const proposal = await proposeCorrection(s, "B", "Restrict to contacts.", calls);
    assert.equal(calls.usage.calls, 2);
    assert.equal(s.sections.B!.candidate, null);
    s.correction = proposal;
    const restored = StateSchema.parse(JSON.parse(JSON.stringify(s)));
    assert.match(showCorrection(restored, "B"), /correct B --apply/);
    applyCorrection(restored, "B");
    assert.equal(restored.correction, undefined);
    assert.equal(restored.phase, "solve");
    assert.equal(restored.sections.B!.candidate!.value.body, fixed);
    assert.equal(restored.sections.B!.candidate!.reviews[0]!.review.resolved[0]!.id, objection.id);
    assert.deepEqual(restored.sections.B!.previous, [before.sections.B!.candidate]);
    assert.deepEqual(restored.sections.D, before.sections.D);
    assert.equal(restored.sections.C!.status, "pending");
    assert.equal(restored.decisions.at(-1)!.kind, "edit");
    assert.throws(() => approve(restored, "premature"), /no current artifact/);
});
test("unchanged text or unresolved witnesses block application and automatic retries, follow-up guidance can repair", async () => {
    for (const [body, clear] of [[interior.quote, true], [fixed, false]] as const) {
        const s = await challenged();
        s.correction = await proposeCorrection(s, "B", "Fix", writer(s, body, clear));
        assert.match(showCorrection(s, "B"), /Blocked/);
        assert.throws(() => applyCorrection(s, "B"), /unresolved/);
        const prior = s.correction.candidate.id;
        s.correction = await proposeCorrection(s, "B", "Use contacts", writer(s));
        assert.ok(s.correction.candidate.parents.includes(prior));
        applyCorrection(s, "B");
    }
    const s = await challenged();
    await new ProofEngine(s, new StageRunner(writer(s, interior.quote))).step();
    assert.equal(s.sections.B!.status, "failed");
    assert.equal(s.sections.B!.candidate!.objections[0]!.source, "counterexample");
});
test("reject stale, modified, off-target, unbudgeted and pinned corrections before changing the proof", async () => {
    const s = await challenged();
    await assert.rejects(proposeCorrection(s, "C", "Fix", writer(s)), /prerequisite/);
    const wrong = mock(s, () => ({ body: fixed, gaps: [], assumptions: ["new"], usedDependencies: [], status: "complete", claimedResult: "new" }));
    await assert.rejects(proposeCorrection(s, "B", "Fix", wrong));
    assert.equal(wrong.usage.calls, 1);
    const low = writer({ ...s, config: { ...s.config, maxCalls: 1 } });
    await assert.rejects(proposeCorrection(s, "B", "Fix", low), /requires at least 2/);
    assert.equal(low.usage.calls, 0);
    s.correction = await proposeCorrection(s, "B", "Fix", writer(s));
    const changed = structuredClone(s);
    changed.correction!.candidate.value.body = "Unreviewed";
    assert.throws(() => applyCorrection(changed, "B"), /modified/);
    s.sections.A!.candidate!.value.body = "New ancestor";
    assert.throws(() => applyCorrection(s, "B"), /Stale/);
    const p = project();
    togglePinSection(p, "B", true, "My text");
    recordChallenge(p, await challengeSection(p, "B", { file: interior }));
    assert.equal(p.sections.B!.candidate!.value.body, interior.quote);
    assert.equal(p.sections.B!.pinned, true);
    await assert.rejects(proposeCorrection(p, "B", "Fix", writer(p)), /Unpin/);
    await assert.rejects(proposeCorrection(p, "C", "Fix downstream", writer(p)), /prerequisite/);
    const id = collectAllObjections(p)[0]!.objection.id;
    disposeObjection(p, id, "Test does not encode this claim", "override");
    assert.equal(p.sections.B!.candidate!.objections[0]!.humanDisposition!.kind, "override");
});

test("a checked counterexample survives global synthesis and unanimous attempts to dismiss it", async () => {
    const s = project();
    s.config.widths = [2, 1];
    s.config.sampleSize = 1;
    s.phase = "verify";
    const verdict = { verdict: "accept", summary: "Clean", defects: [] };
    const broker = mock(s, req => {
        const p = JSON.parse(req.prompt);
        if (req.role === "verify/generate")
            return p.candidate ? verdict : { ...verdict, counterexamples: [{ ...interior, section: "B" }] };
        if (req.role === "verify/critic") return { ...clean, resolved: p.inheritedObjections.map(({ id }: { id: string }) =>
            ({ id, reason: "Incorrect dismissal" })) };
        if (req.role === "verify/synthesize") {
            assert.equal(p.inheritedObjections[0].source, "counterexample");
            return { value: verdict, resolutions: [] };
        }
        assert.equal(req.role, "curator");
        return { entries: [] };
    });
    await new ProofEngine(s, new StageRunner(broker)).step();
    assert.equal(s.phase, "revise");
    assert.equal(s.verification!.objections[0]!.source, "counterexample");
    assert.deepEqual(s.verification!.objections[0]!.sections, ["B"]);
    assert.equal(broker.usage.calls, 7);
    s.correction = await proposeCorrection(s, "B", "Restrict support", writer(s));
    applyCorrection(s, "B");
    assert.equal(s.verification, null);
    assert.equal(s.pendingReviewObjections![0]!.source, "counterexample");
    assert.equal(s.phase, "solve");
});
