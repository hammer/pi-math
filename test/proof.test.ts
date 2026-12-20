import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { newResearch, ProofEngine, approve, amend, reexplore } from "../src/proof.ts";
import { Broker, type Worker } from "../src/inference.ts";
import { StageRunner } from "../src/tree.ts";
import { ObjectStore, CHECKPOINT_TYPE } from "../src/store.ts";
import { type ProofPlan } from "../src/schema.ts";
import { addHumanObjection, collectAllObjections, disposeObjection, editSection } from "../src/coauthor.ts";
import { emptyWorkbench } from "../src/workbench.ts";
import { formatShow, summary } from "../src/export.ts";
const plan: ProofPlan = { title: "Even sum", abstract: "Use two independent parity lemmas", conclusionId: "c", sections: [
        { id: "a", title: "First", task: "First lemma", dependsOn: [], obligations: [] },
        { id: "b", title: "Second", task: "Second lemma", dependsOn: [], obligations: [] },
        { id: "c", title: "Conclusion", task: "Conclude", dependsOn: ["a", "b"], obligations: [] },
    ] };
function fake(options: {
    badGate?: boolean;
    failFirst?: boolean;
    repair?: boolean;
} = {}): Worker {
    let failed = false, verified = 0;
    return { async complete(r) {
            const input = JSON.parse(r.prompt), t = input.task;
            if (r.role === "curator")
                return { text: '{"entries":[]}' };
            if (r.role.endsWith("/critic"))
                return { text: JSON.stringify({ verdict: "accept", summary: "Fixture review", issues: [], resolved: (input.inheritedObjections ?? []).map((o: {
                            id: string;
                        }) => ({ id: o.id, reason: "Scripted reviewer checks the repaired fixture" })) }) };
            const role = r.role.split("/")[0];
            let value: unknown;
            if (role === "explore")
                value = { target: t.problem, mechanism: "Algebra", hypotheses: t.assumptions, lemmas: ["First", "Second"], bottleneck: "Combine", gateway: { test: "Check parity", ifPass: "Prove", ifFail: "Refute" }, alternatives: [], obligations: [], evidence: [] };
            else if (role === "gate")
                value = { decision: "ready", stableArchitecture: !options.badGate, reason: "Fixture architecture", obligations: [] };
            else if (role === "decompose")
                value = plan;
            else if (role === "section") {
                if (options.failFirst && !failed && t.assigned.id === "a") {
                    failed = true;
                    value = { body: "Incomplete", claimedResult: "First lemma", status: "partial", assumptions: [], usedDependencies: [], gaps: ["Need a proof"] };
                }
                else
                    value = { body: `Proof body for ${t.assigned.id}`, claimedResult: t.assigned.task, status: "complete", assumptions: t.assumptions, usedDependencies: t.assigned.dependsOn, gaps: [] };
            }
            else if (role === "verify") {
                verified++;
                value = { verdict: options.repair && verified === 1 ? "revise" : "accept", summary: "Fixture global review", defects: options.repair && verified === 1 ? [{ claim: "Wrong first lemma", reason: "A boundary case is absent", severity: "major", scope: "section", sections: ["a"] }] : [] };
            }
            else if (role === "revise")
                value = { action: "sections", reason: "Repair first lemma", affected: ["a"], plan: null };
            else
                throw new Error(`Unexpected role ${r.role}`);
            return { text: JSON.stringify(value) };
        } };
}
function setup(options: Parameters<typeof fake>[0] = {}) {
    const state = newResearch("The sum of two even integers is even", [], { widths: [1], concurrency: 2 });
    const engine = new ProofEngine(state, new StageRunner(new Broker(fake(options), state.config)));
    return { state, engine };
}
test("full proof workflow pauses for human decisions and distinguishes acceptance", async () => {
    const { state, engine } = setup();
    await engine.run();
    assert.equal(state.phase, "awaiting-route");
    await engine.step();
    assert.equal(state.phase, "awaiting-route");
    approve(state, "The reduction is appropriate");
    await engine.run();
    assert.equal(state.phase, "awaiting-plan");
    approve(state, "The dependencies are correct");
    await engine.run();
    assert.equal(state.phase, "awaiting-acceptance");
    assert.equal(state.decisions.length, 2);
    approve(state, "I checked the argument");
    assert.equal(state.phase, "accepted");
    assert.equal(state.decisions.at(-1)!.kind, "accept");
    assert.throws(() => approve(state, "Again"));
});

test("Pochi's optimized settings run independent sections together and wait for both reviews", async () => {
    const load = async (name: string) => JSON.parse(await readFile(new URL(`../examples/pochi/${name}.json`, import.meta.url), "utf8")).inference;
    const baseline = await load("math");
    const optimized = await load("optimized");
    assert.equal(baseline.concurrency, 1);
    assert.equal(baseline.generation.default.structuredOutput, "json-schema");
    assert.deepEqual(optimized, { ...baseline, concurrency: 4 });
    const state = newResearch("Even sum", [], optimized);
    const delegate = fake();
    const reviewed = new Set<string>();
    const running = new Set<string>();
    let signalBoth!: () => void;
    const together = new Promise<void>(resolve => { signalBoth = resolve; });
    let peak = 0;
    const worker: Worker = { async complete(request) {
        if (!request.role.startsWith("section/")) return delegate.complete(request);
        const id = JSON.parse(request.prompt).task.assigned.id;
        if (request.role === "section/critic") {
            const result = await delegate.complete(request);
            reviewed.add(id);
            return result;
        }
        if (id === "c") assert.deepEqual(reviewed, new Set(["a", "b"]));
        else {
            running.add(id);
            peak = Math.max(peak, running.size);
            if (running.size === 2) signalBoth();
            await together;
            running.delete(id);
        }
        return delegate.complete(request);
    } };
    const broker = new Broker(worker, { ...state.config, timeoutMs: 2000 });
    const engine = new ProofEngine(state, new StageRunner(broker));
    await engine.run();
    approve(state, "Route");
    await engine.run();
    approve(state, "Plan");
    await engine.run();
    assert.equal(peak, 2);
    assert.deepEqual(reviewed, new Set(["a", "b", "c"]));
    assert.equal(state.phase, "awaiting-acceptance");
    assert.ok(broker.usage.reservedOutputTokens <= optimized.maxReservedOutputTokens);
});
test("a global accept cannot silently discharge a local objection after a human edit", async () => {
    const { state, engine } = setup();
    await engine.run();
    approve(state, "Route");
    await engine.run();
    approve(state, "Plan");
    await engine.run();
    const obj = addHumanObjection(state, { claim: "Check parity", reason: "Last step", severity: "major", scope: "section", sections: ["c"] });
    editSection(state, "c", { body: "Thus the sum is even." }, "Rewritten");
    await engine.run();
    assert.equal(state.phase, "awaiting-acceptance");
    assert.throws(() => approve(state, "Looks good"), /unresolved serious objections/);
    disposeObjection(state, obj.id, "Here is my explanation", "responded");
    assert.throws(() => approve(state, "Looks good"), /object override/);
    disposeObjection(state, obj.id, "2a + 2b = 2(a+b)", "override");
    approve(state, "Checked parity");
    assert.equal(state.phase, "accepted");
});

test("editing a reviewed proof carries objections into the next review without keeping a stale verdict", async () => {
    const { state, engine } = setup();
    await engine.run();
    approve(state, "Route");
    await engine.run();
    approve(state, "Plan");
    await engine.run();
    const obj = addHumanObjection(state, { claim: "Check the notation", reason: "Last line", severity: "major", scope: "artifact" });
    editSection(state, "c", { body: "Thus the sum is even." }, "Rewritten");
    assert.equal(state.verification, null);
    assert.equal(collectAllObjections(state)[0]!.objection.id, obj.id);
    await engine.run();
    assert.equal(collectAllObjections(state).length, 0);
    assert.equal(engine.state.verification!.reviews[0]!.review.resolved[0]!.id, obj.id);
});

test("gate objections reach the next route review until explicitly resolved, including after re-exploration", async () => {
    for (const restart of [false, true]) {
        const { state, engine } = setup();
        await engine.run();
        const obj = addHumanObjection(state, { claim: "Justify indexing", reason: "First term", severity: "major", scope: "strategy" });
        if (restart) reexplore(state, "Try again");
        const worker = fake();
        const review = new ProofEngine(state, new StageRunner(new Broker({ async complete(r) {
            if (r.role === "explore/critic") {
                assert.equal(JSON.parse(r.prompt).inheritedObjections[0].id, obj.id);
                return { text: JSON.stringify({ verdict: "accept", summary: "No argument", issues: [], resolved: [] }) };
            }
            return worker.complete(r);
        } }, state.config)));
        await review.step();
        assert.equal(state.strategy!.objections[0]!.id, obj.id);
        await review.step();
        assert.equal(state.phase, "explore");
        await engine.run();
        assert.equal(state.phase, "awaiting-route");
        assert.deepEqual(state.strategy!.objections, []);
    }
});

test("impossible trees spend neither exploration rounds nor section attempts on repeated steps", async () => {
    const { state, engine } = setup();
    state.config.maxCalls = 1;
    for (let i = 0; i < 2; i++) await assert.rejects(engine.step(), /requires at least 2 calls/);
    assert.equal(engine.runner.broker.usage.calls, 0);
    assert.equal(state.round, 0);
    state.config.maxCalls = 32;
    await engine.run();
    approve(state, "Route");
    await engine.run();
    approve(state, "Plan");
    const calls = engine.runner.broker.usage.calls;
    state.config.maxReservedOutputTokens = 4096;
    await assert.rejects(engine.step(), /8192 reserved output tokens/);
    assert.equal(state.sections.a!.attempts, 0);
    assert.equal(engine.runner.broker.usage.calls, calls);
});

test("an unstable readiness judgment cannot pass even when it says ready", async () => {
    const { state, engine } = setup({ badGate: true });
    await engine.step();
    await engine.step();
    assert.equal(state.phase, "explore");
    assert.equal(state.archives.length, 1);
});
test("a failed local proof retries only its own section and retains criticism", async () => {
    const { state, engine } = setup({ failFirst: true });
    await engine.run();
    approve(state, "Route");
    await engine.run();
    approve(state, "Plan");
    await engine.step();
    assert.equal(state.sections.a!.status, "failed");
    assert.equal(state.sections.b!.status, "accepted");
    await engine.step();
    assert.equal(state.sections.a!.attempts, 2);
    assert.equal(state.sections.b!.attempts, 1);
    assert.equal(state.sections.a!.previous.length, 1);
    await engine.run();
    assert.equal(state.phase, "awaiting-acceptance");
});
test("global revision invalidates the broken section and consumers, preserving independent work", async () => {
    const { state, engine } = setup({ repair: true });
    await engine.run();
    approve(state, "Route");
    await engine.run();
    approve(state, "Plan");
    while (state.phase !== "revise")
        await engine.step();
    assert.ok(state.archives.at(-1)!.draft.includes("Proof body"));
    await engine.step();
    assert.equal(state.sections.a!.status, "pending");
    assert.equal(state.sections.c!.status, "pending");
    assert.equal(state.sections.b!.status, "accepted");
    await engine.run();
    assert.equal(state.phase, "awaiting-acceptance");
});
test("branch restoration uses branch-local immutable checkpoints and target amendment invalidates the proof", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-branch-"));
    try {
        const store = new ObjectStore(dir);
        const { state, engine } = setup();
        await engine.run();
        const before = await store.checkpoint(state);
        approve(state, "Route");
        await engine.run();
        const after = await store.checkpoint(state);
        const entry = (data: unknown) => ({ type: "custom", customType: CHECKPOINT_TYPE, data });
        assert.equal((await store.restore([entry(before)]))!.phase, "awaiting-route");
        assert.equal((await store.restore([entry(before), entry(after)]))!.phase, "awaiting-plan");
        assert.equal(await store.restore([]), null);
        amend(state, "A different theorem", "Change question");
        assert.equal(state.phase, "explore");
        assert.equal(state.plan, null);
        assert.deepEqual(state.sections, {});
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
test("re-exploration cannot discard an unresolved whole-proof objection", async () => {
    const state = newResearch("Fixed target", [], { widths: [1] }), base = fake();
    const worker: Worker = { async complete(r) {
            if (r.role === "explore/critic")
                return { text: JSON.stringify({ verdict: "accept", summary: "Ignores inherited criticism", issues: [], resolved: [] }) };
            return base.complete(r);
        } };
    const engine = new ProofEngine(state, new StageRunner(new Broker(worker, state.config)));
    await engine.step();
    const defect = { claim: "The target has a counterexample", reason: "A boundary case contradicts it", severity: "fatal" as const, scope: "target" as const, sections: [] };
    state.verification = { id: "global-review", value: { verdict: "reexplore", summary: "Counterexample", defects: [defect] }, objections: [{ ...defect, id: "fatal-global", source: "global-review" }], reviews: [], parents: [] };
    reexplore(state, "Try to address the counterexample");
    assert.equal(state.verification, null);
    await engine.step();
    assert.ok(state.strategy!.objections.some(o => o.id === "fatal-global"));
    await engine.step();
    assert.equal(state.phase, "explore");
});
test("an invalid exploration retries locally, and a persistent failure does not consume a round", async () => {
    let broken = true;
    const state = newResearch("The sum of two even integers is even", [], { widths: [1], concurrency: 2, maxSectionAttempts: 2 });
    const worker: Worker = { async complete(r) {
            const input = JSON.parse(r.prompt), t = input.task;
            if (r.role === "curator")
                return { text: '{"entries":[]}' };
            if (r.role.endsWith("/critic"))
                return { text: JSON.stringify({ verdict: "accept", summary: "Fixture review", issues: [], resolved: [] }) };
            if (r.role === "explore/generate") {
                const target = broken ? "A paraphrased restatement of the target" : t.problem;
                return { text: JSON.stringify({ target, mechanism: "Algebra", hypotheses: t.assumptions, lemmas: ["First", "Second"], bottleneck: "Combine", gateway: { test: "Check parity", ifPass: "Prove", ifFail: "Refute" }, alternatives: [], obligations: [], evidence: [] }) };
            }
            throw new Error(`Unexpected role ${r.role}`);
        } };
    const engine = new ProofEngine(state, new StageRunner(new Broker(worker, state.config)));
    await assert.rejects(engine.step(), /Strategy changed the target: expected exactly "The sum of two even integers is even", got "A paraphrased restatement of the target"/);
    assert.equal(state.round, 0); // the failed exploration consumed no round budget
    assert.equal(state.phase, "explore");
    broken = false;
    await engine.step();
    assert.equal(state.round, 1);
    assert.equal(state.phase, "gate");
});

test("empty explicit assumptions are constrained and the gate sees only the current strategy", async () => {
    const { state, engine } = setup();
    await engine.step();
    state.strategy!.value.mechanism = "Obsolete route";
    reexplore(state, "Give the general argument");
    const worker = fake();
    const seen: string[] = [];
    const fresh = new ProofEngine(state, new StageRunner(new Broker({ async complete(r) {
        const t = JSON.parse(r.prompt).task;
        if (r.role === "explore/generate") {
            const fields = r.jsonSchema!.properties as { hypotheses: { maxItems: number } };
            assert.equal(fields.hypotheses.maxItems, 0);
            assert.equal(t.previousAttempt.strategy.value.mechanism, "Obsolete route");
        }
        if (r.role === "curator") {
            const id = JSON.parse(r.prompt).artifacts[0].id;
            return { text: JSON.stringify({ entries: [{ kind: "observation", statement: "Unverified witness", sources: [id], hypotheses: [], caveats: [] }] }) };
        }
        if (r.role.startsWith("gate/")) {
            seen.push(r.role);
            assert.equal(t.strategy.value.mechanism, "Algebra");
            assert.equal(t.strategy.objections[0].claim, "Missing case");
            assert.doesNotMatch(r.prompt, /Obsolete route|Unverified witness/);
        }
        return worker.complete(r);
    } }, state.config)));
    await fresh.step();
    assert.equal(state.knowledge.length, 1);
    addHumanObjection(state, { claim: "Missing case", reason: "Boundary", scope: "strategy", severity: "major" });
    state.strategy!.value.obligations.push({ id: "construction", statement: "All even sizes", path: "Induction", severity: "major" });
    await fresh.step();
    assert.deepEqual(seen, ["gate/generate", "gate/critic"]);
    assert.equal(state.gate?.value.decision, "ready");
    assert.equal(state.phase, "explore");
    const w = { ...emptyWorkbench(), proof: state };
    for (const view of [summary(w), formatShow(w, "route")]) {
        assert.match(view, /Route approval unavailable/);
        assert.match(view, /strategy major objection/);
        assert.match(view, /strategy major obligation construction/);
        assert.doesNotMatch(view, /\/math approve/);
    }
    state.config.maxRounds = state.round;
    await fresh.step();
    assert.equal(state.phase, "blocked");
    assert.match(summary(w), /inference.maxRounds/);
    assert.doesNotMatch(summary(w), /\/math retry/);
});

test("malformed curator batches cannot partially change the knowledge ledger", async () => {
    const { state } = setup();
    const worker = fake();
    const engine = new ProofEngine(state, new StageRunner(new Broker({ async complete(r) {
        if (r.role !== "curator") return worker.complete(r);
        const entry = { kind: "lemma", statement: "Claim", hypotheses: [], sources: [JSON.parse(r.prompt).artifacts[0].id], caveats: [] };
        return { text: JSON.stringify({ entries: [entry, { ...entry,
            caveats: ["Original caveat", "kind:", "lemma", "statement", "new claim", "hypotheses", "sources", "caveats"] }] }) };
    } }, state.config)));
    await assert.rejects(engine.step(), /embedded a knowledge record/);
    assert.equal(state.phase, "gate");
    assert.deepEqual(state.knowledge, []);
    await engine.step();
    assert.equal(state.phase, "awaiting-route");
});
