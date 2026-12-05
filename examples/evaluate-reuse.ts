import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { newResearch, ProofEngine, approve } from "../src/proof.ts";
import { Broker, type Worker } from "../src/inference.ts";
import { StageRunner } from "../src/tree.ts";
import { ObjectStore } from "../src/store.ts";
import { emptyWorkbench } from "../src/workbench.ts";
import { compactTheoryEntry, loadActiveTheory, pinTheoryEntry, promoteTheoryEntry, recordTheoryReuse } from "../src/theory.ts";
import { generalizeProof, recordGeneralizationInWorkbench } from "../src/abstract.ts";
import type { ProofPlan } from "../src/schema.ts";

/**
 * Matched-budget cross-problem reuse evaluation harness (aligned with #16 and
 * Berlot-Attwell et al., "Library Learning Doesn't", arXiv:2410.20274 / 2504.03048).
 *
 * Explicitly charges digestion/abstraction calls against the Theory-enabled condition's
 * shared call budget so library reuse is never evaluated with hidden extra compute.
 */

export interface PairedTask {
    id: string;
    sourceProblem: string;
    sourceAssumptions: string[];
    transferProblem: string;
    transferAssumptions: string[];
    /** Fixture-only model of whether a promoted abstraction shortens the downstream plan. */
    transferSectionsWithoutTheory: number;
    transferSectionsWithTheory: number;
}

export const REUSE_TASK_PAIRS: readonly PairedTask[] = [
    {
        id: "cyclic-subgroups-transfer",
        sourceProblem: "Every finite subgroup of F_p* is cyclic",
        sourceAssumptions: ["p is an odd prime"],
        transferProblem: "Every finite subgroup of the units of an integral domain D is cyclic",
        transferAssumptions: ["D is an integral domain"],
        transferSectionsWithoutTheory: 3,
        transferSectionsWithTheory: 1,
    },
    {
        id: "chain-additivity-transfer",
        sourceProblem: "Alternating sum of dimensions in a finite vector-space complex equals alternating homology dimension sum",
        sourceAssumptions: ["Finite-dimensional spaces"],
        transferProblem: "Simplicial Euler characteristic equals alternating sum of Betti numbers",
        transferAssumptions: ["Finite simplicial complex"],
        transferSectionsWithoutTheory: 3,
        transferSectionsWithTheory: 1,
    },
];

function makePlan(count: number, title: string): ProofPlan {
    const sections = Array.from({ length: count }, (_, i) => ({
        id: `s${i + 1}`,
        title: `Step ${i + 1}`,
        task: i === count - 1 ? `Conclude ${title}` : `Establish intermediate step ${i + 1}`,
        dependsOn: i === 0 ? [] : [`s${i}`],
        obligations: [],
    }));
    return { title, abstract: `Structured ${count}-section plan`, conclusionId: `s${count}`, sections };
}

function scriptedReuseWorker(pair: PairedTask): Worker {
    return {
        async complete(r) {
            const input = JSON.parse(r.prompt);
            const task = input.task;
            if (r.role === "curator")
                return { text: '{"entries":[]}' };
            if (r.role.endsWith("/critic"))
                return { text: JSON.stringify({ verdict: "accept", summary: "Fixture check", issues: [], resolved: [] }) };
            const stage = r.role.split("/")[0];
            if (stage === "explore")
                return { text: JSON.stringify({ target: task.problem, mechanism: task.activeTheory?.length ? `Instantiate ${task.activeTheory[0].id}` : "Direct from-scratch proof", hypotheses: task.assumptions, lemmas: ["Core lemma"], bottleneck: "None", gateway: { test: "Check base", ifPass: "Proceed", ifFail: "Stop" }, alternatives: [], obligations: [], evidence: [] }) };
            if (stage === "gate")
                return { text: JSON.stringify({ decision: "ready", stableArchitecture: true, reason: "Ready", obligations: [] }) };
            if (stage === "decompose") {
                const isTransfer = task.problem === pair.transferProblem;
                const usesTheory = Array.isArray(task.activeTheory) && task.activeTheory.length > 0;
                const count = isTransfer ? (usesTheory ? pair.transferSectionsWithTheory : pair.transferSectionsWithoutTheory) : 2;
                return { text: JSON.stringify(makePlan(count, task.problem)) };
            }
            if (stage === "section")
                return { text: JSON.stringify({ body: `Proof for ${task.assigned.id}`, claimedResult: task.assigned.task, status: "complete", assumptions: task.assumptions, usedDependencies: task.assigned.dependsOn, gaps: [] }) };
            if (stage === "verify")
                return { text: JSON.stringify({ verdict: "accept", summary: "Fixture verified", defects: [] }) };
            if (stage === "generalize") {
                return { text: JSON.stringify({
                    sourceTarget: task.problem,
                    usedAssumptions: [],
                    unusedAssumptions: task.assumptions,
                    summary: "Extract reusable abstract principle",
                    candidates: [{
                        id: `abs-${pair.id}`,
                        title: `Reusable abstraction from ${pair.id}`,
                        generalizedStatement: `Abstract structural principle unifying ${pair.id}`,
                        retainedHypotheses: ["Minimal structural axioms"],
                        droppedHypotheses: [{ hypothesis: task.assumptions[0] ?? "concrete", whyUnused: "Redundant", boundaryProbe: "Check general case" }],
                        abstractedObjects: [{ concrete: "Concrete object", abstractInterface: "Abstract interface", minimalAxioms: ["Axiom 1"] }],
                        witnesses: [{ label: "source-domain", detail: pair.sourceProblem }],
                        nonExamples: [{ label: "degenerate", violatedAxiom: "Axiom 1", detail: "Fails without axiom" }],
                        testableConsequence: pair.transferProblem,
                        caveats: [],
                    }],
                }) };
            }
            throw new Error(`Unexpected role ${r.role}`);
        },
    };
}

export async function runMatchedBudgetReuseEval(maxTotalCalls = 34) {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-reuse-eval-"));
    try {
        const results = [];
        for (const pair of REUSE_TASK_PAIRS) {
            const worker = scriptedReuseWorker(pair);
            // Condition A: No Theory Registry, shared call cap = maxTotalCalls across source + transfer.
            const cfgA = { widths: [1] as number[], sampleSize: 1, maxCalls: maxTotalCalls };
            const stateA1 = newResearch(pair.sourceProblem, pair.sourceAssumptions, cfgA);
            const brokerA = new Broker(worker, stateA1.config);
            const engA1 = new ProofEngine(stateA1, new StageRunner(brokerA, stateA1.config));
            await engA1.run(); approve(stateA1, "Route"); await engA1.run(); approve(stateA1, "Plan"); await engA1.run(); approve(stateA1, "Accept");
            const stateA2 = newResearch(pair.transferProblem, pair.transferAssumptions, cfgA);
            const engA2 = new ProofEngine(stateA2, new StageRunner(brokerA, stateA2.config));
            await engA2.run(); approve(stateA2, "Route"); await engA2.run(); approve(stateA2, "Plan"); await engA2.run(); approve(stateA2, "Accept");

            // Condition B: Theory Registry + Post-Proof Digestion, SAME shared call cap = maxTotalCalls (digestion charged!).
            const store = new ObjectStore(join(dir, pair.id));
            const w = emptyWorkbench();
            const cfgB = { widths: [1] as number[], abstractionWidths: [1] as number[], sampleSize: 1, maxCalls: maxTotalCalls };
            const stateB1 = newResearch(pair.sourceProblem, pair.sourceAssumptions, cfgB);
            const brokerB = new Broker(worker, stateB1.config);
            const engB1 = new ProofEngine(stateB1, new StageRunner(brokerB, stateB1.config));
            await engB1.run(); approve(stateB1, "Route"); await engB1.run(); approve(stateB1, "Plan"); await engB1.run(); approve(stateB1, "Accept");
            const callsBeforeDigest = brokerB.usage.calls;
            const genBundle = await generalizeProof(stateB1, brokerB);
            const digestionCalls = brokerB.usage.calls - callsBeforeDigest;
            const { createdIds } = await recordGeneralizationInWorkbench(store, w, stateB1, genBundle);
            await promoteTheoryEntry(store, w, createdIds[0]!, "Eval promotion");
            await pinTheoryEntry(store, w, createdIds[0]!, 12);
            const active = await loadActiveTheory(store, w);
            const stateB2 = newResearch(pair.transferProblem, pair.transferAssumptions, cfgB);
            await recordTheoryReuse(store, w, createdIds[0]!, { kind: "cited", runId: stateB2.id });
            const engB2 = new ProofEngine(stateB2, new StageRunner(brokerB, stateB2.config), async () => { }, active.map(compactTheoryEntry));
            await engB2.run(); approve(stateB2, "Route"); await engB2.run(); approve(stateB2, "Plan"); await engB2.run(); approve(stateB2, "Accept");
            const updatedEntry = await recordTheoryReuse(store, w, createdIds[0]!, { kind: "accepted", runId: stateB2.id });

            results.push({
                pairId: pair.id,
                matchedCallCap: maxTotalCalls,
                baseline: { totalCalls: brokerA.usage.calls, transferSections: stateA2.plan!.sections.length, transferAccepted: stateA2.phase === "accepted" },
                withTheory: {
                    totalCalls: brokerB.usage.calls,
                    digestionCalls,
                    transferSections: stateB2.plan!.sections.length,
                    transferAccepted: stateB2.phase === "accepted",
                    recordedCitedRuns: updatedEntry.reuse.citedByRuns.length,
                    recordedAcceptedRuns: updatedEntry.reuse.acceptedInRuns.length,
                },
                netCallDelta: brokerB.usage.calls - brokerA.usage.calls,
            });
        }
        return {
            version: 1,
            mode: "fixture-dry-run",
            caveat: "Deterministic offline orchestration check of matched-budget cross-problem reuse accounting (charging digestion calls against the shared budget). Scripted fixtures do NOT establish live LLM proof-quality gains; live human-adjudicated comparisons remain an explicit release gate under #16.",
            results,
        };
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const { values } = parseArgs({ options: { out: { type: "string", default: "test-output/reuse-eval" }, cap: { type: "string", default: "34" } } });
    const cap = Number(values.cap);
    if (!Number.isInteger(cap) || cap < 10 || cap > 500)
        throw new Error("--cap must be an integer between 10 and 500");
    const report = await runMatchedBudgetReuseEval(cap);
    const out = resolve(values.out);
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
    const md = [
        "# Matched-Budget Cross-Problem Reuse Evaluation (Fixture Dry Run)",
        "",
        report.caveat,
        "",
        "| Pair | Cap | Baseline Calls (Sections) | Theory Calls incl. Digestion (Sections) | Digestion Calls | Reuse Cited/Accepted | Net Call Delta |",
        "| --- | ---: | --- | --- | ---: | --- | ---: |",
        ...report.results.map(r => `| ${r.pairId} | ${r.matchedCallCap} | ${r.baseline.totalCalls} (${r.baseline.transferSections}) | ${r.withTheory.totalCalls} (${r.withTheory.transferSections}) | ${r.withTheory.digestionCalls} | ${r.withTheory.recordedCitedRuns}/${r.withTheory.recordedAcceptedRuns} | ${r.netCallDelta} |`),
        "",
    ].join("\n");
    await writeFile(join(out, "report.md"), md);
    console.log(md);
}
