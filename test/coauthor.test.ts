import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { newResearch, ProofEngine, approve } from "../src/proof.ts";
import { Broker, type Worker } from "../src/inference.ts";
import { StageRunner } from "../src/tree.ts";
import { PlanSchema, SectionSchema, serious, type ProofPlan, type ResearchState } from "../src/schema.ts";
import { addHumanObjection, currentProofHash, disposeObjection, editPlan, editSection, parseLockedEditFile, readProjectText, steerSection, togglePinSection } from "../src/coauthor.ts";
import { emptyProgress } from "../src/graph.ts";
import { summary, markdown } from "../src/export.ts";
import { emptyWorkbench } from "../src/workbench.ts";

const diamond: ProofPlan = PlanSchema.parse({
    title: "Diamond proof",
    abstract: "Two independent branches A->B and A->C merge at D",
    conclusionId: "d",
    sections: [
        { id: "a", title: "Base", task: "Establish base lemma", dependsOn: [], obligations: [] },
        { id: "b", title: "Left", task: "Establish left branch", dependsOn: ["a"], obligations: [] },
        { id: "c", title: "Right", task: "Establish right branch", dependsOn: ["a"], obligations: [] },
        { id: "d", title: "Merge", task: "Combine left and right", dependsOn: ["b", "c"], obligations: [] },
    ],
});

function acceptedSection(id: string, deps: string[], body = `Model proof for ${id}`) {
    return {
        ...emptyProgress(),
        status: "accepted" as const,
        attempts: 1,
        author: "model" as const,
        candidate: {
            id: `cand-${id}`,
            value: SectionSchema.parse({ body, claimedResult: `Result ${id}`, status: "complete", assumptions: [], usedDependencies: deps, gaps: [] }),
            objections: [],
            reviews: [],
            parents: [],
        },
    };
}

function diamondState(): ResearchState {
    const s = newResearch("Prove diamond claim", [], { widths: [1] });
    s.phase = "awaiting-acceptance";
    s.plan = structuredClone(diamond);
    s.sections = {
        a: acceptedSection("a", []),
        b: acceptedSection("b", ["a"]),
        c: acceptedSection("c", ["a"]),
        d: acceptedSection("d", ["b", "c"]),
    };
    return s;
}

test("human section edit invalidates only transitive descendants and preserves unrelated accepted branches", () => {
    const state = diamondState();
    const res = editSection(state, "b", { body: "Human quotient proof for B", pin: true }, "Sharper argument");
    assert.deepEqual(res.invalidated, ["d"]);
    assert.deepEqual(res.preserved.sort(), ["a", "c"]);
    assert.equal(state.sections.a!.status, "accepted");
    assert.equal(state.sections.c!.status, "accepted");
    assert.equal(state.sections.b!.status, "accepted");
    assert.equal(state.sections.b!.pinned, true);
    assert.equal(state.sections.b!.author, "co-authored");
    assert.equal(state.sections.d!.status, "pending");
    assert.equal(state.phase, "solve");
    // Unpin and re-pin validation.
    togglePinSection(state, "b", false, "Allow AI revision");
    assert.equal(state.sections.b!.pinned, false);
    assert.throws(() => togglePinSection(state, "d", true, "Pin pending"), /accepted candidate/);
});

test("baseArtifactHash lock rejects cross-branch stale edits and rejects target/assumption drift", () => {
    const branchA = diamondState();
    const hashA = currentProofHash(branchA);
    const branchB = diamondState();
    branchB.sections.a = acceptedSection("a", [], "Different proof on branch B");
    // Stale template exported from Branch A is rejected on Branch B.
    assert.throws(() => editSection(branchB, "b", { body: "Edited B" }, "Apply template", { expectedBaseHash: hashA }), /Base artifact hash mismatch/);
    // Explicit --force-rebase succeeds with recorded reason.
    const forced = editSection(branchB, "b", { body: "Edited B" }, "Rebased manually after checking A", { expectedBaseHash: hashA, forceRebase: true });
    assert.deepEqual(forced.invalidated, ["d"]);
    // Target or assumption drift in an edit file is always rejected.
    assert.throws(() => editSection(branchA, "b", { body: "Sneaky" }, "Attempt drift", { problem: "Weaker target" }), /\/math amend/);
    assert.throws(() => editSection(branchA, "b", { body: "Sneaky" }, "Attempt drift", { assumptions: ["Extra assumption"] }), /explicit assumptions/);
    // Markdown comment header parser extracts base hash & claimed result cleanly.
    const md = `<!-- pi-math-base-hash: ${hashA} -->\n<!-- pi-math-claimed-result: Stronger B -->\n\nLet $G$ be finite. Then $B$ holds.`;
    const parsed = parseLockedEditFile(md);
    assert.equal(parsed.baseArtifactHash, hashA);
    assert.equal(parsed.section!.claimedResult, "Stronger B");
    assert.throws(() => parseLockedEditFile("<!-- pi-math-base-hash: truncated -->\nProof."), /Invalid or repeated/);
    assert.throws(() => parseLockedEditFile(md + md), /Invalid or repeated/);
    assert.equal(parsed.section!.body, "Let $G$ be finite. Then $B$ holds.");
});

test("readProjectText rejects symlinks and path traversal outside cwd", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-editfile-"));
    const outside = await mkdtemp(join(tmpdir(), "pi-math-outside-"));
    try {
        await writeFile(join(dir, "ok.md"), "Valid proof text");
        assert.equal(await readProjectText(dir, "@ok.md"), "Valid proof text");
        await writeFile(join(outside, "secret.md"), "Outside text");
        await symlink(join(outside, "secret.md"), join(dir, "link.md"));
        await assert.rejects(readProjectText(dir, "link.md"), /symlink/);
        await assert.rejects(readProjectText(dir, "../outside/secret.md"), /inside the current project|ENOENT/);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
        await rm(outside, { recursive: true, force: true });
    }
});

test("human plan edit preserves untouched accepted sections and rejects invalid DAGs", () => {
    const state = diamondState();
    const next = structuredClone(diamond);
    next.sections[1]!.task = "Sharpened left branch";
    const res = editPlan(state, next, "Tighten left lemma statement");
    assert.deepEqual(res.preserved.sort(), ["a", "c"]);
    assert.deepEqual(res.invalidated.sort(), ["b", "d"]);
    const cyclic = structuredClone(diamond);
    cyclic.sections[0]!.dependsOn = ["d"];
    assert.throws(() => editPlan(state, cyclic, "Bad cycle"), /cycle/i);
});

test("section steering feeds guidance to workers, marks co-authored, and captures optional motivation only when enabled", async () => {
    const state = newResearch("Even sum", [], { widths: [1], captureMotivation: true });
    state.phase = "solve";
    state.plan = PlanSchema.parse({
        title: "One section",
        abstract: "Simple",
        conclusionId: "s1",
        sections: [{ id: "s1", title: "Main", task: "Prove even sum", dependsOn: [], obligations: [] }],
    });
    state.sections = { s1: emptyProgress() };
    steerSection(state, "s1", "Factor out 2 explicitly via distributivity");
    let sawSteering = false, sawMotivationFlag = false;
    const worker: Worker = { async complete(r) {
        const input = JSON.parse(r.prompt);
        if (r.role === "section/generate") {
            sawSteering = Array.isArray(input.task.steering) && input.task.steering[0].text.includes("Factor out 2");
            sawMotivationFlag = input.task.captureMotivation === true;
            return { text: JSON.stringify({
                body: "2a + 2b = 2(a+b)",
                claimedResult: "Sum of even integers is even",
                status: "complete",
                assumptions: [],
                usedDependencies: [],
                gaps: [],
                motivation: { keyIdea: "Distributivity preserves the factor 2", whyThisMove: "Avoids case splits on sign" },
            }) };
        }
        return { text: JSON.stringify({ verdict: "accept", summary: "ok", issues: [], resolved: [] }) };
    } };
    const engine = new ProofEngine(state, new StageRunner(new Broker(worker, state.config)));
    await engine.step();
    assert.equal(sawSteering, true);
    assert.equal(sawMotivationFlag, true);
    assert.equal(state.sections.s1!.author, "co-authored");
    assert.equal(state.sections.s1!.candidate!.value.motivation!.keyIdea, "Distributivity preserves the factor 2");
    const w = emptyWorkbench();
    w.proof = state;
    assert.match(markdown(w), /Motivation — Key idea: Distributivity preserves the factor 2/);
    // When captureMotivation is false (compact local preset), captureMotivation flag is omitted.
    const compactState = newResearch("Even sum", [], { widths: [1], captureMotivation: false });
    let sawOnCompact = false;
    const compactWorker: Worker = { async complete(r) {
        const input = JSON.parse(r.prompt);
        if (r.role === "explore/generate") {
            sawOnCompact = "captureMotivation" in input.task;
            return { text: JSON.stringify({ target: "Even sum", mechanism: "Factor 2", hypotheses: [], lemmas: [], bottleneck: "None", gateway: { test: "t", ifPass: "p", ifFail: "f" }, alternatives: [], obligations: [], evidence: [] }) };
        }
        if (r.role === "curator") return { text: '{"entries":[]}' };
        return { text: JSON.stringify({ verdict: "accept", summary: "ok", issues: [], resolved: [] }) };
    } };
    await new ProofEngine(compactState, new StageRunner(new Broker(compactWorker, compactState.config))).step();
    assert.equal(sawOnCompact, false);
});

test("non-destructive human objections and overrides survive hostile synthesis and remain permanently visible", async () => {
    const state = diamondState();
    state.strategy = {
        id: "strat-1",
        value: { target: state.problem, mechanism: "Direct", hypotheses: [], lemmas: [], bottleneck: "None", gateway: { test: "t", ifPass: "p", ifFail: "f" }, alternatives: [], obligations: [], evidence: [] },
        objections: [],
        reviews: [],
        parents: [],
    };
    const obj = addHumanObjection(state, { claim: "Boundary case n=0 unchecked", reason: "Section b assumes n >= 1 implicitly", severity: "major", scope: "section", sections: ["b"] });
    assert.equal(state.phase, "solve");
    assert.equal(state.sections.b!.status, "pending");
    assert.equal(state.sections.d!.status, "pending");
    assert.equal(state.sections.c!.status, "accepted");
    // Attach a target-level objection and override it non-destructively.
    const targetObj = addHumanObjection(state, { claim: "Notation ambiguity", reason: "Positive vs nonnegative", severity: "major", scope: "target" });
    assert.equal(serious(state.strategy.objections), true);
    disposeObjection(state, targetObj.id, "Standard convention fixed in preamble", "override");
    assert.equal(serious(state.strategy.objections), false, "Human override unblocks gate");
    assert.ok(state.strategy.objections.some(o => o.id === targetObj.id), "Overridden objection is never deleted");
    const w = emptyWorkbench();
    w.proof = state;
    assert.match(summary(w), /HUMAN OVERRIDE/);
    // Even if a critic tries to resolve an overridden objection, StageRunner keeps it preserved visibly.
    const worker: Worker = { async complete(r) {
        const input = JSON.parse(r.prompt);
        if (r.role.endsWith("/generate"))
            return { text: JSON.stringify({ ok: true }) };
        return { text: JSON.stringify({ verdict: "accept", summary: "ok", issues: [], resolved: input.inheritedObjections.map((o: { id: string }) => ({ id: o.id, reason: "Trying to erase" })) }) };
    } };
    const runner = new StageRunner(new Broker(worker, state.config));
    const root = await runner.run("test", "Test", {}, z.object({ ok: z.boolean() }).strict(), {
        inheritedObjections: [targetObj, obj],
    });
    assert.ok(root.objections.some(o => o.id === targetObj.id && o.humanDisposition?.kind === "override"));
    // Approve guard check: ensure approve() still works normally on clean gates.
    const cleanState = newResearch("Clean", [], { widths: [1] });
    cleanState.phase = "awaiting-route";
    approve(cleanState, "Looks solid");
    assert.equal(cleanState.phase, "decompose");
});
