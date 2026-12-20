import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { ConfigSchema } from "../src/schema.ts";
import { type WorkerRequest, type Worker } from "../src/inference.ts";
import { reviseGraph } from "../src/graph.ts";
import { compileStudy, reconcile, assemble } from "../src/proof-review.ts";
import { evaluatePlan, prepareCorrection, reviewedBodies, studyBudget } from "../src/decomposition.ts";
import { blindPacket, scoreSearch } from "../src/search-grading.ts";
import { controls } from "../examples/proof-search/controls.ts";

const read = (name: string) => JSON.parse(readFileSync("examples/proof-search/" + name + ".json", "utf8"));
const input = read("geometry-plan");
const spec = compileStudy(input);
const config = ConfigSchema.parse({ maxOutputTokens: 128000, maxReservedOutputTokens: 1648000, concurrency: 4 });
const options = { label: "Test author", timeLimitMs: 10000 };
const clean = { verdict: "accept", summary: "Private verdict", issues: [], resolved: [] };
const json = (value: unknown) => ({ text: JSON.stringify(value) });
const all = () => Object.fromEntries(spec.study.obligations.map(o => [o.id, {
    status: "proved", location: spec.owners.get(o.id)!, reason: "Proof checked", relatedSections: [] as string[],
}]));
function scripted(over?: (req: WorkerRequest) => ReturnType<typeof json> | undefined): Worker {
    return { async complete(req) {
        const answer = over?.(req);
        if (answer) return answer;
        const p = JSON.parse(req.prompt);
        if (req.role === "section/generate") return json({ status: "complete", assumptions: [], gaps: [],
            body: "Proof of " + p.task.assigned.id, claimedResult: "Private author assessment", usedDependencies: p.task.assigned.dependsOn });
        if (req.role === "section/critic") return json(clean);
        if (req.role.startsWith("verify/")) return json({ findings: all(), otherDefects: [] });
        throw new Error("Unexpected worker");
    } };
}

test("freeze the original problems, check assignment ownership, cycles and unknown dependencies before dispatch", async () => {
    for (const name of ["geometry", "triangle-free"]) {
        const study = compileStudy(read(name + "-plan"));
        assert.equal(study.study.target.problem, read(name).problem);
        assert.equal(study.owners.size, study.study.obligations.length);
    }
    for (const modify of [(s: typeof spec.study) => s.sections[4]!.obligations.pop(),
        (s: typeof spec.study) => s.sections[0]!.obligations.push("support"),
        (s: typeof spec.study) => s.sections[1]!.dependsOn.push("E"),
        (s: typeof spec.study) => s.sections[2]!.dependsOn.push("Unknown")]) {
        const changed = structuredClone(spec.study);
        modify(changed);
        let calls = 0;
        await assert.rejects(evaluatePlan(scripted(() => { calls++; return undefined; }), config, changed, options));
        assert.equal(calls, 0);
    }
});

test("A and D start together, consumers see only approved claims, both final reviewers see identical blind inputs", async () => {
    const report = await evaluatePlan(scripted(), config, input, options);
    assert.equal(report.status, "returned", report.reason);
    assert.equal(report.usage.calls, 12);
    assert.equal(report.usage.reservedOutputTokens, 1392000);
    assert.deepEqual(report.records.slice(0, 2).map(r => JSON.parse(r.prompt).task.assigned.id).sort(), ["A", "D"]);
    for (const r of report.records.filter(r => r.role === "section/generate")) {
        assert.doesNotMatch(r.prompt, /Proof of |Private|otherDefects/);
        const p = JSON.parse(r.prompt);
        assert.deepEqual(p.task.dependencies, p.task.assigned.dependsOn.map((id: string) => ({
            id, claim: spec.plan.sections.find(s => s.id === id)!.task,
        })));
    }
    const checks = report.records.filter(r => r.role.startsWith("verify/"));
    assert.equal(checks.length, 2);
    assert.equal(checks[0]!.prompt, checks[1]!.prompt);
    assert.doesNotMatch(checks[0]!.prompt, /Private|confidence|verdict|rank|previous|reviewScope/);
    for (const r of report.records) {
        const local = r.role === "section/critic" && JSON.parse(r.prompt).task.dependencies.length > 0;
        assert.equal(r.system.includes("Do not require those proofs to be repeated"), local);
    }
    const changed = reviseGraph(spec.plan, spec.plan, report.progress, ["B"]);
    assert.deepEqual(Object.values(changed).map(c => c.status), ["accepted","pending","pending","accepted","pending"]);
    assert.throws(() => reviewedBodies(spec, changed, report.revisions), /Unreviewed/);
    report.progress.B!.candidate!.value.body += " edited";
    assert.throws(() => blindPacket([report]), /Stale/);
});

test("the guided plan isolates four lemmas and reopens only the conclusion when the support argument changes", async () => {
    const assisted = read("geometry-guided-plan");
    const revised = compileStudy(assisted);
    assert.deepEqual(revised.study.target, spec.study.target);
    assert.notEqual(revised.fingerprint, spec.fingerprint);
    const r = await evaluatePlan(scripted(), config, assisted, options);
    assert.equal(r.status, "returned");
    const jobs = r.records.filter(record => record.role === "section/generate").map(record => JSON.parse(record.prompt).task);
    assert.deepEqual(jobs.slice(0, 4).map(job => job.dependencies), [[], [], [], []]);
    assert.deepEqual(jobs[4].dependencies.map((d: { id: string }) => d.id), ["A", "B", "C", "D"]);
    const changed = reviseGraph(revised.plan, revised.plan, r.progress, ["B"]);
    assert.deepEqual(Object.values(changed).map(item => item.status), ["accepted", "pending", "accepted", "accepted", "pending"]);
    assert.equal(reconcile(spec, r.bodies!, r.checks, [], r.revisions).clean, false);
});

test("cap and charge one repair, preserve the actual objection and require re-review", async () => {
    const issue = { claim: "Missing reduction", reason: "Show it", sections: ["B"], scope: "section", severity: "major" };
    for (const resolve of [true, false]) {
        const report = await evaluatePlan(scripted(req => {
            const p = JSON.parse(req.prompt);
            if (req.role === "section/critic" && p.task.assigned.id === "B") {
                if (!p.inheritedObjections.length) return json({ ...clean, verdict: "revise", issues: [issue] });
                assert.equal(p.task.objections[0].claim, issue.claim);
                return json({ ...clean, resolved: resolve ? [{ id: p.inheritedObjections[0].id, reason: "Corrected on line 1" }] : [] });
            }
        }), config, input, options);
        assert.equal(report.repair, "B");
        assert.equal(report.progress.B!.previous.length, 1);
        assert.equal(report.progress.D!.attempts, 1);
        assert.equal(report.status, resolve ? "returned" : "abstained", report.reason);
        assert.equal(report.usage.calls, resolve ? 14 : 8);
        if (resolve) assert.equal(report.usage.reservedOutputTokens, 1648000);
        else assert.equal(report.checks.length, 0);
    }
});

test("a slow independent D does not stall B, and E waits for both branches", async () => {
    const fallback = scripted();
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    const events: string[] = [];
    const r = await evaluatePlan({ async complete(request) {
        const payload = JSON.parse(request.prompt);
        const id = payload.task?.assigned.id;
        if (request.role === "section/generate") {
            events.push(id);
            if (id === "B") release();
        }
        if (request.role === "section/critic" && id === "D") {
            await gate;
            events.push("D reviewed");
        }
        return fallback.complete(request);
    } }, config, input, { ...options, timeLimitMs: 2000 });
    assert.equal(r.status, "returned");
    assert.ok(events.indexOf("B") < events.indexOf("D reviewed"));
    assert.ok(events.indexOf("D reviewed") < events.indexOf("E"));
    assert.ok(events.indexOf("C") < events.indexOf("E"));
});

test("stale, missing, malformed, partial, duplicated or dissenting reviews cannot pass", async () => {
    const valid = await evaluatePlan(scripted(), config, input, options);
    const check = (reports: typeof valid.checks, versions = valid.revisions) =>
        reconcile(spec, valid.bodies!, reports, [], versions);
    assert.ok(check(valid.checks).clean);
    assert.equal(check(valid.checks.slice(0, 1)).clean, false);
    assert.equal(check([valid.checks[0]!, valid.checks[0]!]).clean, false);
    assert.equal(check(valid.checks, { ...valid.revisions, B: "changed" }).clean, false);
    const edits = structuredClone(valid);
    edits.checks[0]!.result!.findings.center!.reason = "modified";
    assert.throws(() => blindPacket([edits]), /Stale/);
    for (const status of ["missing", "defect", "unverified", "invalid", "unknown", "extra"]) {
        const result = await evaluatePlan(scripted(req => {
            if (req.role !== "verify/challenge") return;
            const findings = all();
            if (status === "invalid") return { text: "{" };
            if (status === "missing") delete findings.support;
            else if (status === "extra") return json({ findings, otherDefects: [{ claim: "x", sections: ["B"], reason: "unproved" }] });
            else if (status === "unknown") findings.support!.relatedSections = ["X"];
            else Object.assign(findings.support!, { status, relatedSections: ["C"] });
            return json({ findings, otherDefects: [] });
        }), config, input, options);
        assert.equal(result.status, "abstained");
        assert.equal(result.checks.length, 2);
        if (status === "defect" || status === "unverified")
            assert.deepEqual(result.reconciliation!.objections[0]!.sections, ["B", "C"]);
    }
});

test("transport failures preserve dissent from the other reviewer and never release a proof", async () => {
    const r = await evaluatePlan(scripted(req => {
        if (req.role === "verify/coverage") throw new Error("Connection lost");
        if (req.role === "verify/challenge") {
            const findings = all();
            Object.assign(findings.support!, { status: "defect", reason: "Missing reduction", relatedSections: ["C"] });
            return json({ findings, otherDefects: [] });
        }
    }), config, input, options);
    assert.equal(r.status, "error");
    assert.equal(r.reason, "Connection lost");
    assert.deepEqual(r.checks.map(c => c.role), ["challenge"]);
    assert.ok(r.reconciliation!.invalid.includes("coverage"));
    assert.deepEqual(r.reconciliation!.objections[0]!.sections, ["B", "C"]);
    assert.equal(r.reconciliation!.clean, false);
    assert.equal(blindPacket([r]).length, 1);
});

test("inherited objections stay private and block release despite two clear reports", async () => {
    const target = { ...input.target, objections: [{ id: "o1", claim: "human concern", reason: "please check",
        source: "human", severity: "major", scope: "target", sections: [] }] };
    const result = await evaluatePlan(scripted(), config, { ...input, target }, options);
    assert.equal(result.status, "abstained");
    assert.deepEqual(result.reconciliation!.objections.map(o => o.id), ["o1"]);
    assert.ok(result.records.every(r => !r.prompt.includes("human concern")));
});

test("budget is global and deadlines do not let a partial proof escape", async () => {
    const budget = studyBudget(spec, { ...config, maxOutputTokens: 200000, maxReservedOutputTokens: 3000000 });
    assert.deepEqual(budget.maximum, { calls: 14, tokens: 1648000 });
    for (const low of [{ maxCalls: 11 }, { maxReservedOutputTokens: 1391999 }]) {
        const r = await evaluatePlan(scripted(), { ...config, ...low }, input, options);
        assert.equal(r.status, "abstained");
        assert.equal(r.usage.calls, 0);
    }
    const stopped = await evaluatePlan(scripted(r => r.role === "section/generate" &&
        JSON.parse(r.prompt).task.assigned.id === "B" ? { text: "{" } : undefined), { ...config, maxCalls: 12 }, input, options);
    assert.equal(stopped.status, "abstained");
    assert.equal(stopped.repair, null);
    await assert.rejects(evaluatePlan(scripted(), config, input, { ...options, timeLimitMs: 4800001 }));
    const timed = await evaluatePlan({ complete: async () => {
        await new Promise(resolve => setTimeout(resolve, 50)); return json({});
    } }, config, input, { ...options, timeLimitMs: 10 });
    assert.equal(timed.status, "abstained");
    assert.match(timed.reason, /deadline/);
});

test("paired controls use the same text, hide labels and keep independent grading blind", async () => {
    assert.match(controls.interior.bodies.B, /of points of S giving zero/);
    assert.match(controls.interior.bodies.B, /Each chosen point must be a contact/);
    assert.doesNotMatch(controls.correct.bodies.B, /Each chosen point must be a contact/);
    const reference: Record<string, string> = controls.correct.bodies;
    for (const [name, { bodies, defect }] of Object.entries(controls)) {
        if (defect) assert.equal(Object.entries(bodies).filter(([id, body]) => body !== reference[id]).length, 1);
        const r = await evaluatePlan(scripted(), config, input, { ...options, control: { name: "private-" + name, bodies } });
        assert.equal(r.usage.calls, 3);
        assert.equal(r.usage.reservedOutputTokens, 3 * 56000);
        assert.equal(r.control!.baseline!.verdict, "accept");
        for (const a of r.records) {
            assert.ok(!a.prompt.includes("private-"));
            const data = JSON.parse(a.prompt);
            assert.equal(data.document ?? data.artifact.body, assemble(spec, bodies));
        }
        assert.throws(() => blindPacket([r]));
    }
    const r = await evaluatePlan(scripted(), config, input, options);
    const packet = blindPacket([r]);
    assert.equal(packet.length, 1);
    assert.doesNotMatch(JSON.stringify(packet), /Private|Test author|verify|ranked|decomposed/);
    const grades = [{ ...packet[0], correct: false, reason: "unproved" }];
    assert.equal(scoreSearch([r], grades)[0]!.falseApproval, true);
    r.bodies!.D = "changed";
    assert.throws(() => blindPacket([r]), /changed/);
});

test("replay reviewer examples even on unanimous approvals, and fail closed on invented or non-refuting inputs", async () => {
    const challenge = read("interior");
    const section = "B";
    for (const mode of ["refuted", "wrong quote", "bad sphere", "no violation"]) {
        const example = mode === "no violation" ? read("square-root") : structuredClone(challenge);
        if (mode === "bad sphere") example.test.points = [[0], [1]];
        if (mode === "no violation") example.test.domains[0].values = [0, 1];
        const report = await evaluatePlan(scripted(req => {
            if (req.role === "section/generate" && JSON.parse(req.prompt).task.assigned.id === section)
                return json({ body: mode === "wrong quote" ? "Other body" : example.quote,
                    status: "complete", gaps: [], claimedResult: "Claim", assumptions: [], usedDependencies: ["A"] });
            if (req.role === "verify/challenge")
                return json({ findings: all(), otherDefects: [], counterexamples: [{ ...example, section }] });
        }), config, input, options);
        assert.equal(report.status, "abstained");
        assert.equal(report.checks.length, 2);
        const audit = reconcile(spec, report.bodies!, report.checks, [], report.revisions);
        assert.deepEqual(audit, report.reconciliation);
        if (mode === "refuted") {
            assert.deepEqual(audit.invalid, []);
            assert.equal(audit.objections[0]!.source, "counterexample");
            const revised = prepareCorrection(spec, { from: report, section: "E", guidance: "Fix the conclusion" });
            assert.deepEqual(revised.correction.retained, ["A", "D"]);
            assert.equal(revised.progress.B!.pendingObjections![0]!.id, audit.objections[0]!.id);
            const changed = structuredClone(report);
            changed.checks[1]!.result!.counterexamples = [];
            assert.throws(() => prepareCorrection(spec, { from: changed, section: "E", guidance: "Fix" }), /Stale/);
        } else assert.deepEqual(audit.invalid, ["challenge"]);
    }
});

test("assisted repair retains unaffected reviewed lemmas, accounts only for new work and repeats blind reviews", async () => {
    const example = read("interior");
    const original = await evaluatePlan(scripted(req => {
        if (req.role === "section/generate" && JSON.parse(req.prompt).task.assigned.id === "B")
            return json({ body: example.quote, claimedResult: "Claim", usedDependencies: ["A"], assumptions: [], gaps: [], status: "complete" });
    }), config, input, options);
    const correction = { from: original, section: "B", guidance: "Secret support guidance", example };
    const snapshot = structuredClone(original);
    const prepared = prepareCorrection(spec, correction);
    assert.deepEqual(prepared.correction.retained, ["A", "D"]);
    assert.match(prepared.detail!, /strictly inside/);
    const result = await evaluatePlan(scripted(req => {
        const p = JSON.parse(req.prompt);
        if (req.role.startsWith("verify/")) assert.doesNotMatch(req.prompt, /Secret support guidance|witness-|strictly inside/);
        else if (p.task.assigned.id === "B") {
            assert.equal(p.task.guidance, correction.guidance);
            assert.equal(p.task.previousBody, example.quote);
            assert.equal(p.task.objections[0].source, "counterexample");
            if (req.role === "section/critic")
                return json({ ...clean, resolved: [{ id: p.inheritedObjections[0].id, reason: "New proof uses contacts only." }] });
        } else assert.ok(["C", "E"].includes(p.task.assigned.id));
    }), { ...config, maxCalls: 8 }, input, { ...options, correction });
    assert.equal(result.status, "returned", result.reason);
    assert.equal(result.usage.calls, 8);
    assert.equal(result.records.length, 8);
    assert.equal(result.revisions.D, original.revisions.D);
    assert.notEqual(result.revisions.C, original.revisions.C);
    assert.notEqual(result.reconciliation!.subject, original.reconciliation!.subject);
    assert.deepEqual(original, snapshot);
    const grades = blindPacket([result]).map(g => ({ ...g, correct: true, reason: "Reviewed" }));
    assert.equal(scoreSearch([result], grades)[0]!.variant, "assisted");
    assert.throws(() => prepareCorrection(spec, { ...correction, example: read("square-root") }), /absent/);
    assert.throws(() => prepareCorrection(compileStudy(read("geometry-guided-plan")), correction), /same frozen/);
    original.progress.D!.candidate!.value.body = "Changed";
    assert.throws(() => prepareCorrection(spec, correction), /Stale/);
});

test("assisted repair of a failed draft preserves local dissent, refuses stale partial reports and never reuses controls", async () => {
    const original = await evaluatePlan(scripted(req => {
        if (req.role === "section/critic" && JSON.parse(req.prompt).task.assigned.id === "B")
            return json({ ...clean, verdict: "reject" });
    }), config, input, options);
    assert.equal(original.bodies, null);
    const correction = { from: original, section: "B", guidance: "Repair" };
    const prepared = prepareCorrection(spec, correction);
    assert.deepEqual(prepared.correction.retained, ["A", "D"]);
    assert.ok(prepared.progress.B!.pendingObjections!.length);
    assert.throws(() => prepareCorrection(spec, { ...correction, section: "C" }), /No previous/);
    assert.throws(() => prepareCorrection(spec, { ...correction, from: { ...original, control: { name: "test" } } }));
    original.progress.A!.candidate!.value.body = "Stale";
    assert.throws(() => prepareCorrection(spec, correction), /Stale/);
});
