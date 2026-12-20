import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { Broker, BudgetError, seededRandom, type Worker, type WorkerRequest } from "../src/inference.ts";
import { ConfigSchema, SectionSchema, sectionSchemaFor, type Section } from "../src/schema.ts";
import { parentGroups, reviewInstruction, StageRunner } from "../src/tree.ts";
import { evaluateSearch, searchPlan, searchSummary, type Variant } from "../src/proof-search.ts";
import { blindPacket, scoreSearch } from "../src/search-grading.ts";

const base = ConfigSchema.parse({ concurrency: 4, seed: 2 });
const task = { problem: "Show that 1 = 1." };
const options = { label: "scripted", timeLimitMs: 10000 };
const issue = { severity: "major", claim: "False", reason: "Missing", scope: "artifact", sections: [] } as const;
const answer = (body: string): Section => ({ body, claimedResult: "Claim", status: "complete", assumptions: [], usedDependencies: [], gaps: [] });
const json = (value: unknown) => ({ text: JSON.stringify(value) });
function fixture(override?: (r: WorkerRequest) => ReturnType<typeof json> | undefined): Worker {
    let repairs = 0;
    return { async complete(r) {
        const replacement = override?.(r);
        if (replacement) return replacement;
        const p = JSON.parse(r.prompt);
        switch (r.role) {
            case "section/generate": return json(answer("Original " + (p.candidate ?? 0)));
            case "section/synthesize": return json({ value: answer("Repair " + repairs++), resolutions: [] });
            case "section/critic": return json({ verdict: "accept", summary: "OK", issues: [], resolved: [] });
            case "section/select": return json({ choice: p.proofs.A < p.proofs.B ? "A" : "B" });
            default: throw new Error(r.role);
        }
    } };
}

test("balanced groups cover before repeating, replay by seed and leave legacy sampling unchanged", () => {
    const pool = [0, 1, 2, 3];
    assert.deepEqual(parentGroups(pool, 2, 3, seededRandom(2), undefined), [[1, 3, 0], [0, 1, 3]]);
    for (let seed = 0; seed < 50; seed++) {
        for (const [width, size] of [[1, 1], [2, 3], [3, 1], [5, 9], [9, 3]] as const) {
            const g = parentGroups(pool, width, size, seededRandom(seed), "balanced");
            assert.deepEqual(g, parentGroups(pool, width, size, seededRandom(seed), "balanced"));
            assert.ok(g.every(group => new Set(group).size === Math.min(size, pool.length)));
            assert.equal(new Set(g.flat().slice(0, 4)).size, Math.min(4, size * width));
            const counts = pool.map(x => g.flat().filter(y => y === x).length);
            assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
        }
    }
});

test("five predeclared variants charge every review and both orderings against the same ceiling", async () => {
    for (const [kind, count] of [["single", 1], ["compact", 7], ["balanced", 7], ["independent", 6], ["repair", 6]] as const) {
        const report = await evaluateSearch(fixture(), base, kind, task, options);
        assert.equal(report.status, "returned", report.reason);
        assert.equal(report.usage.calls, kind === "single" ? 1 : 14);
        assert.equal(report.usage.reservedOutputTokens, report.plan.tokens);
        assert.equal(report.drafts.length, count);
        const metrics = searchSummary(report);
        assert.equal(metrics.originalDraftsUsed, kind === "compact" ? 3 : ["balanced", "repair"].includes(kind) ? 4 : null);
        assert.equal(metrics.outputPerSecond, null);
        assert.doesNotMatch(JSON.stringify(metrics), /Original 0|prove|scripted|1 = 1/i);
        assert.equal(report.drafts.filter(d => d.reviews.length).length, kind === "single" ? 0 : count);
        if (kind === "single") continue;
        const parents = report.drafts.filter(d => d.parents.length === 3);
        if (kind !== "independent") assert.equal(new Set(parents.flatMap(d => d.parents)).size, kind === "compact" ? 3 : 4);
        if (report.plan.ballots) {
            assert.deepEqual(report.ballots[0]!.order, [...report.ballots[1]!.order].reverse());
            assert.equal(report.selected, report.ballots[1]!.choice);
            const votes = report.records.filter(r => r.role === "section/select").map(r => JSON.parse(r.prompt));
            assert.deepEqual(Object.keys(votes[0].target).sort(), ["assumptions", "dependencies", "problem"]);
            assert.deepEqual(votes[0].proofs, { A: votes[1].proofs.B, B: votes[1].proofs.A });
            assert.ok(!JSON.stringify(votes).includes("leaf-"));
        } else assert.equal(report.selected, report.drafts.at(-1)!.id);
    }
    assert.throws(() => searchPlan({ ...base, maxCalls: 13 }, "repair"), BudgetError);
    const caps = { ...base, generation: { select: { maxOutputTokens: 2048 } } };
    assert.equal(searchPlan(caps, "independent").tokens, 13 * 4096);
    assert.throws(() => searchPlan({ ...caps, maxReservedOutputTokens: 13 * 4096 - 1 }, "independent"), BudgetError);
});

test("earlier original survives flawed repairs, late target concerns block even unrelated leaves", async () => {
    for (const target of [false, true]) {
        const report = await evaluateSearch(fixture(r => {
            const p = JSON.parse(r.prompt);
            if (r.role === "section/critic" && p.artifact.body !== "Original 0") {
                const scope = target && p.artifact.body === "Repair 1" ? "target" : "artifact";
                return json({ verdict: "reject", summary: "bad", issues: [{ ...issue, scope }], resolved: [] });
            }
        }), base, "repair", task, options);
        assert.equal(report.selected, target ? null : report.drafts[0]!.id);
        assert.equal(report.usage.calls, 12);
        assert.equal(report.drafts[0]!.objections.length, target ? 1 : 0);
        const repair = report.records.find(r => r.role === "section/synthesize")!;
        assert.ok(JSON.parse(repair.prompt).inheritedObjections.length);
    }
});

test("a balanced tree with too few slots still carries target objections from unsampled drafts", async () => {
    const worker = fixture(req => {
        if (req.role.endsWith("critic") && JSON.parse(req.prompt).artifact.body === "Original 2")
            return json({ verdict: "reject", summary: "bad", issues: [{ ...issue, scope: "target" }], resolved: [] });
    });
    const config = ConfigSchema.parse({ seed: 2, widths: [4, 1], sampleSize: 3, grouping: "balanced" });
    const runner = new StageRunner(new Broker(worker, config));
    const result = await runner.run("section", "test", task, SectionSchema);
    assert.ok(result.parents.every(id => !id.endsWith("leaf-2")));
    assert.ok(result.objections.some(o => o.scope === "target" && o.source.includes("leaf-2")));
    const single = new StageRunner(new Broker(worker, { ...config, widths: [1] }));
    assert.equal((await single.run("section", "test", task, SectionSchema)).value.body, "Original 0");
    assert.equal(single.broker.usage.calls, 2);
});

test("a human override remains visible to the user even with unanimous votes", async () => {
    const humanDisposition = { kind: "override" as const, argument: "I checked the lemma", at: "today", artifactHash: "fixed" };
    const objections = [{ ...issue, sections: [], id: "note", source: "human", humanDisposition }];
    const report = await evaluateSearch(fixture(), base, "repair", { ...task, objections }, options);
    assert.equal(report.status, "returned");
    assert.deepEqual(report.drafts.find(d => d.id === report.selected)?.objections, objections);
    assert.ok(report.records.filter(r => r.role === "section/select").every(r => !r.prompt.includes("I checked the lemma")));
});

test("proof search checks the permitted background while route assessment defers the full proof", async () => {
    const r = await evaluateSearch(fixture(), base, "repair", task, options);
    for (const a of r.records) {
        if (a.role === "section/critic") assert.match(a.system, /missing required proof is a major issue/);
        if (a.role === "section/generate" || a.role === "section/synthesize")
            assert.match(a.system, /auxiliary results outside the allowed background/);
    }
    assert.match(reviewInstruction("gate"), /Full section proofs come later/);
    assert.doesNotMatch(reviewInstruction("explore"), /missing required proof/);
});

test("split votes, explicit abstention, fake IDs and malformed ballots cannot produce a winner", async () => {
    for (const bad of [json({ choice: "A" }), json({ choice: "abstain" }), json({ choice: "stale-id" }), { text: "{" }]) {
        const r = await evaluateSearch(fixture(req => req.role.endsWith("select") ? bad : undefined), base, "independent", task, options);
        assert.equal(r.status, "abstained");
        assert.equal(r.selected, null);
        assert.equal(r.usage.calls, 14);
    }
});

test("invalid dependencies, changed assumptions, human objections, gaps and incomplete answers stay out", async () => {
    const worker = fixture(req => {
        if (!req.role.endsWith("generate")) return;
        const i = JSON.parse(req.prompt).candidate;
        return json({ ...answer(String(i)), ...[{ assumptions: ["invented"] }, { usedDependencies: ["unknown"] },
            { status: "blocked" }, { gaps: ["gap"] }, { status: "partial" }, {}][i] });
    });
    for (const human of [false, true]) {
        const objections = human ? [{ ...issue, sections: [], id: "note", source: "human" }] : [];
        const r = await evaluateSearch(worker, base, "independent", { ...task, objections }, options);
        assert.equal(r.drafts.length, 4);
        assert.equal(r.records.filter(a => a.error).length, 2);
        assert.equal(r.selected, human ? null : r.drafts.at(-1)!.id);
        assert.equal(r.ranked.length, human ? 0 : 1);
    }
});

test("section requests constrain empty fields natively and still check nonempty hypotheses locally", async () => {
    const schema = sectionSchemaFor([], []);
    const props = z.toJSONSchema(schema).properties as Record<string, { maxItems: number }>;
    assert.equal(props.assumptions!.maxItems, 0);
    assert.equal(props.usedDependencies!.maxItems, 0);
    assert.equal(schema.safeParse({ ...answer("Proof"), assumptions: ["d ≥ 1"] }).success, false);
    const withLemma = sectionSchemaFor(["A"], ["proof1"]);
    assert.equal(withLemma.safeParse({ ...answer("Proof"), assumptions: ["A"], usedDependencies: ["proof2"] }).success, false);
    const worker = fixture(req => req.role.endsWith("generate") ? json({ ...answer("Proof"), assumptions: ["B"] }) : undefined);
    const r = await evaluateSearch(worker, base, "independent", { ...task, assumptions: ["A"] }, options);
    assert.equal(r.drafts.length, 0);
    assert.ok(r.records.every(row => row.error?.includes("changed the hypotheses")));
    assert.equal(r.status, "abstained");
});

test("one fresh length retry is charged, avoids partial text and cannot displace one of two ballots", async () => {
    const scripted = fixture();
    let n = 0;
    const r = await evaluateSearch({ async complete(req) {
        if (n++ === 0) return { text: "TRUNCATED", stopReason: "length", usage: { input: 10, output: 4096, cost: 1 } };
        return scripted.complete(req);
    } }, base, "repair", task, { ...options, retryTokens: 1024 });
    assert.equal(r.status, "abstained");
    assert.equal(r.reason, "insufficient budget for both ballots");
    assert.equal(r.usage.calls, 13);
    assert.equal(r.usage.output, 4096);
    const metrics = searchSummary(r);
    assert.equal(metrics.failedCalls, 1);
    assert.equal(metrics.lengthStops, 1);
    assert.equal(metrics.reportedLengthStopTokens, 4096);
    assert.equal(r.usage.reservedOutputTokens, 12 * 4096 + 1024);
    assert.equal(r.records.filter(a => a.response?.stopReason === "length").length, 1);
    const retry = r.records.find(a => a.system.includes("Fresh attempt"))!;
    assert.ok(!retry.prompt.includes("TRUNCATED"));
    const limited = new Broker({ async complete() { return { text: "", stopReason: "length" }; } }, base, undefined, undefined, undefined, 512);
    for (let i = 0; i < 2; i++) await assert.rejects(limited.ask("test", "test", {}, ConfigSchema), /length/);
    assert.equal(limited.usage.calls, 3);
});

test("cancelled work and transport failures never become votes", async () => {
    const abort = new AbortController();
    abort.abort();
    const r = await evaluateSearch(fixture(), base, "repair", task, { ...options, signal: abort.signal });
    assert.equal(r.status, "error");
    assert.equal(r.usage.calls, 0);
    const failed = await evaluateSearch(fixture(req => {
        if (req.role.endsWith("select")) throw new Error("offline");
        return undefined;
    }), base, "repair", task, options);
    assert.equal(failed.status, "error");
    assert.equal(failed.selected, null);
    assert.match(failed.reason, /offline/);
});

test("blind packet excludes ranks and requests, requires every grade and detects stale work", async () => {
    const reports = await Promise.all((["repair", "independent"] as Variant[]).map(v => evaluateSearch(fixture(), base, v, task, options)));
    const packet = blindPacket(reports);
    assert.equal(packet.length, 8);
    assert.deepEqual(Object.keys(packet[0]!).sort(), ["body", "correct", "key", "reason", "target"]);
    const grades = packet.map(row => ({ ...row, correct: true, reason: "fixture" }));
    assert.throws(() => scoreSearch(reports, grades.slice(1)), /Missing/);
    assert.ok(scoreSearch(reports, grades).every(s => s.returnedCorrect && s.shortlistedCorrect && s.hadCorrect));
    grades[0]!.body = "Edited proof";
    assert.throws(() => scoreSearch(reports, grades), /proof changed/);
    reports[0]!.task.dependencies.push({ id: "new", claim: "changed" });
    assert.throws(() => blindPacket(reports), /target/);
    reports[1]!.drafts[0]!.value.body = "changed";
    assert.throws(() => blindPacket(reports.slice(1)), /Draft changed/);
});
