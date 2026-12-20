import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { evaluate, evaluationConfig, checkCounterexample, EVALUATION_TASKS } from "../src/evaluation.ts";
import { ConfigSchema } from "../src/schema.ts";
import type { WorkerRequest } from "../src/inference.ts";

test("evaluation separates exact counterexamples, model output, rubrics, and human judgments", async () => {
    const seen: WorkerRequest[] = [];
    const cfg = evaluationConfig(ConfigSchema.parse({ generation: { default: { thinkingBudget: 2048 }, "verify/critic": { maxOutputTokens: 8192 } } }), 1024);
    const report = await evaluate({ complete: async req => {
        seen.push(req);
        const body = req.role === "discovery/feature" ? { n: 40, factor: 41, explanation: "40^2+40+41=41^2" } : req.role === "verify/critic" ? { verdict: "accept", summary: "Scripted acceptance, deliberately wrong for two tasks", issues: [], resolved: [] } : { body: "Scripted incomplete proof", claimedResult: "Claim", status: "complete", assumptions: [], usedDependencies: [], gaps: [] };
        return { text: JSON.stringify(body), model: "fixture/only", usage: { input: 10, output: 20, cost: 0 } };
    } }, cfg, { mode: "fixture", label: "Deliberately imperfect fixture" });
    assert.equal(report.cases.length, 6);
    assert.equal(report.usage.calls, 6);
    assert.equal(report.usage.reservedOutputTokens, 6144);
    assert.equal(report.cases[4]!.exactWitness, true);
    assert.ok(report.cases.every(c => c.humanJudgment === null));
    assert.equal(report.cases[2]!.status, "returned"); // A returned false acceptance does NOT become a pass.
    assert.equal(report.config.generation.default!.thinkingBudget, undefined);
    for (const req of seen) for (const task of EVALUATION_TASKS) assert.ok(!req.prompt.includes(task.rubric) && !req.system.includes(task.rubric));
    assert.equal(report.records.length, 6);
    assert.match(report.qualityClaim, /Human adjudication/);
});

test("the evaluation cannot count a resolution of a nonexistent objection as a returned review", async () => {
    const report = await evaluate({ async complete(r) {
        if (r.role !== "verify/critic") throw new Error("Skipped fixture");
        return { text: JSON.stringify({ verdict: "accept", summary: "Done", issues: [], resolved: [{ id: "Lemma1", reason: "Done" }] }) };
    } }, evaluationConfig(ConfigSchema.parse({})), { mode: "fixture", label: "Invalid review" });
    assert.equal(report.revision, "math-onboarding-v2");
    assert.equal(report.usage.calls, 6);
    assert.equal(report.cases[1]?.status, "error");
    assert.match(report.records[1]!.error!, /unknown objection/);
});

test("evaluation preserves partial failures without exceeding budget or accepting bogus factors", async () => {
    let calls = 0, checkpoints = 0;
    const cfg = evaluationConfig(ConfigSchema.parse({}), 512);
    const result = await evaluate({ complete: async () => { calls++; throw new Error("fixture disconnected"); } }, cfg, { mode: "fixture", label: "failure", checkpoint: async () => { checkpoints++; } });
    assert.equal(calls, 6); assert.equal(result.records.length, 6); assert.equal(checkpoints, 7);
    assert.ok(result.cases.every(c => c.status === "error"));
    assert.equal(checkCounterexample({ n: 40, factor: 1, explanation: "No" }), false);
    assert.equal(checkCounterexample({ n: 0, factor: 41, explanation: "Not proper" }), false);
    assert.equal(checkCounterexample({ n: 1, factor: 2, explanation: "Wrong" }), false);
    assert.equal(checkCounterexample({ n: -1, factor: 41, explanation: "Outside domain" }), false);
    assert.equal(checkCounterexample({ n: 41, factor: 41, explanation: "Valid too" }), true);
});

test("evaluation CLI is a credential-free dry run by default and rejects unknown options", async () => {
    const run = promisify(execFile);
    const { stdout } = await run(process.execPath, ["--import", "tsx", "examples/evaluate-models.ts", "--preset", "local-bonsai", "--max-output", "1024"]);
    assert.match(stdout, /"maxReservedOutputTokens": 6144/); assert.match(stdout, /No files changed; no model requests/);
    await assert.rejects(run(process.execPath, ["--import", "tsx", "examples/evaluate-models.ts", "--liv"]));
    await assert.rejects(run(process.execPath, ["--import", "tsx", "examples/evaluate-models.ts", "--live"]));
});

test("a custom evaluation plan identifies the Pochi settings instead of the fallback preset", async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "examples/evaluate-models.ts", "--settings", "examples/pochi/settings.json", "--max-output", "32768"]);
    const plan = JSON.parse(stdout.split("Dry run only.")[0]!);
    assert.equal(plan.preset, null);
    assert.deepEqual(plan.parent, { provider: "pochi-private", id: "fm-pochi-32b-imo26-225" });
    assert.equal(plan.maxReservedOutputTokens, 196608);
    assert.equal(plan.live, false);
});
