import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { discoverAndLoadExtensions, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { ObjectStore, type BranchEntry } from "../src/store.ts";
import { emptyWorkbench, parseWorkbench, restoreWorkbench, WORKBENCH_TYPE, WORKBENCH_TYPE_V2, SettingsSchema } from "../src/workbench.ts";
import { newResearch, ProofEngine } from "../src/proof.ts";
import { ConfigSchema, abstractionWidthsFor, captureMotivationFor, maxActiveTheoryFor } from "../src/schema.ts";
import { Broker, type Worker } from "../src/inference.ts";
import { StageRunner } from "../src/tree.ts";
import { compactTheoryEntry, deprecateTheoryEntry, emptyReuse, loadActiveTheory, loadAllTheory, loadTheoryEntry, LocalTheoryGraphRetriever, pinTheoryEntry, promoteTheoryEntry, putTheoryEntry, recordTheoryReuse, syncDiscoveryDefinitions, TheoryEntrySchema, unpinTheoryEntry, type TheoryEntry } from "../src/theory.ts";
import { op, v } from "../src/expressions.ts";
import { exportWorkbench } from "../src/export.ts";

function sampleEntry(overrides: Partial<TheoryEntry> = {}): TheoryEntry {
    const now = new Date().toISOString();
    return TheoryEntrySchema.parse({
        version: 1,
        id: "def-euler-char",
        kind: "definition",
        title: "Euler characteristic",
        statement: "chi(K) = V - E + F for a finite 2-dimensional cell complex K",
        hypotheses: ["K is a finite cell complex"],
        witnesses: [{ label: "tetrahedron", detail: "V=4, E=6, F=4 gives chi=2" }],
        nonExamples: [{ label: "infinite-grid", violatedAxiom: "K is a finite cell complex", detail: "V, E, F are infinite so V-E+F is undefined" }],
        instantiations: [],
        evidenceClass: "proposed",
        status: "candidate",
        derivedFrom: [],
        dependsOn: [],
        sources: ["fixture-1"],
        caveats: [],
        reuse: emptyReuse(),
        createdAt: now,
        updatedAt: now,
        ...overrides,
    });
}

test("v1 workbench checkpoints migrate losslessly to v2 while unknown or mismatched versions fail closed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-v1v2-"));
    try {
        const store = new ObjectStore(dir);
        const v1 = {
            version: 1,
            proof: newResearch("Prove Euler formula"),
            discovery: null,
            settings: SettingsSchema.parse({}),
            audit: [],
            artifacts: [],
            evidence: [],
            pastRuns: [],
            humanEvents: [],
        };
        const key = await store.put(v1);
        const rawBefore = await readFile(join(store.root, "objects", `${key}.json`), "utf8");
        const restored = await restoreWorkbench(store, [{ type: "custom", customType: WORKBENCH_TYPE, data: { version: 1, hash: key } }]);
        assert.equal(restored.version, 2);
        assert.equal(restored.proof!.problem, "Prove Euler formula");
        assert.deepEqual(restored.theory, {});
        assert.deepEqual(restored.activeTheory, []);
        assert.deepEqual(restored.abstractions, []);
        assert.deepEqual(restored.alignments, {});
        // Immutable historical v1 blob on disk is untouched.
        assert.equal(await readFile(join(store.root, "objects", `${key}.json`), "utf8"), rawBefore);
        // Unknown version fails closed.
        assert.throws(() => parseWorkbench({ ...v1, version: 99 }), /Unsupported workbench schema version/);
        // A v2 custom entry pointing at a v1 blob must fail closed.
        await assert.rejects(restoreWorkbench(store, [{ type: "custom", customType: WORKBENCH_TYPE_V2, data: { version: 2, hash: key } }]), /non-v2/);
        // Active theory referencing an unknown entry fails closed.
        assert.throws(() => parseWorkbench({ ...emptyWorkbench(), activeTheory: ["missing-id"] }), /unknown entry/);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("runtime config helpers preserve preset defaults while honoring explicit overrides", () => {
    const onboarding = ConfigSchema.parse({ widths: [1], sampleSize: 1 });
    assert.deepEqual(abstractionWidthsFor(onboarding), [1]);
    const compact = ConfigSchema.parse({ widths: [4, 2, 1] });
    assert.deepEqual(abstractionWidthsFor(compact), [2, 1]);
    assert.equal(captureMotivationFor(compact), true);
    assert.equal(maxActiveTheoryFor(compact), 12);
    const custom = ConfigSchema.parse({ abstractionWidths: [3, 1], captureMotivation: false, maxActiveTheory: 4 });
    assert.deepEqual(abstractionWidthsFor(custom), [3, 1]);
    assert.equal(captureMotivationFor(custom), false);
    assert.equal(maxActiveTheoryFor(custom), 4);
    assert.throws(() => ConfigSchema.parse({ abstractionWidths: [2, 2] }), /one root/);
});

test("theory promotion enforces witnesses and non-examples, separates archive from active working set, and keeps Workbench hash-sized", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-theory-"));
    try {
        const store = new ObjectStore(dir), w = emptyWorkbench();
        // Vacuous definition lacking non-example cannot be promoted.
        const vacuous = sampleEntry({ id: "def-vacuous", nonExamples: [] });
        await putTheoryEntry(store, w, vacuous);
        await assert.rejects(promoteTheoryEntry(store, w, vacuous.id, "Looks nice"), /non-example/);
        // Definition lacking witness cannot be promoted.
        const unwitnessed = sampleEntry({ id: "def-unwitnessed", witnesses: [] });
        await putTheoryEntry(store, w, unwitnessed);
        await assert.rejects(promoteTheoryEntry(store, w, unwitnessed.id, "Looks nice"), /positive witness/);
        // Candidate cannot be pinned before promotion.
        const good = sampleEntry();
        await putTheoryEntry(store, w, good);
        await assert.rejects(pinTheoryEntry(store, w, good.id, 12), /promote it to active/);
        // Promote and pin.
        const promoted = await promoteTheoryEntry(store, w, good.id, "Checked tetrahedron witness and infinite-grid boundary");
        assert.equal(promoted.entry.status, "active");
        await pinTheoryEntry(store, w, good.id, 1);
        assert.deepEqual(w.activeTheory, [good.id]);
        // Working set cap enforced.
        const second = sampleEntry({ id: "def-betti-1", title: "First Betti number", statement: "b1 = n1 - r2" });
        await putTheoryEntry(store, w, second);
        await promoteTheoryEntry(store, w, second.id, "Checked sphere and torus");
        await assert.rejects(pinTheoryEntry(store, w, second.id, 1), /at its limit/);
        // Deprecation automatically unpins and blocks re-promotion.
        await deprecateTheoryEntry(store, w, good.id, "Superseded by general simplicial complex version");
        assert.deepEqual(w.activeTheory, []);
        await assert.rejects(promoteTheoryEntry(store, w, good.id, "Bring back"), /deprecated/);
        assert.equal(unpinTheoryEntry(w, good.id), false);
        // Hash-addressed storage: storing 60 bulky entries keeps Workbench JSON compact (hashes only).
        for (let i = 0; i < 60; i++) {
            const bulk = sampleEntry({ id: `lem-bulk-${i}`, kind: "lemma", statement: `Statement ${i} ` + "x".repeat(2000) });
            await putTheoryEntry(store, w, bulk);
        }
        const serializedWorkbench = JSON.stringify(w);
        assert.ok(serializedWorkbench.length < 15000, `Workbench should stay pointer-sized, got ${serializedWorkbench.length}`);
        assert.equal((await loadAllTheory(store, w)).length, 64);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("discovery definitions sync idempotently into Theory Registry and render in exports", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-disc-def-"));
    try {
        const store = new ObjectStore(dir), w = emptyWorkbench();
        const defs = [{ name: "chi", expression: op("add", op("sub", v("V"), v("E")), v("F")), meaning: "Alternating face count", round: 0 }];
        const sourceHash = "a".repeat(64);
        const first = await syncDiscoveryDefinitions(store, w, defs, "disc-1", sourceHash);
        const second = await syncDiscoveryDefinitions(store, w, defs, "disc-1", sourceHash);
        assert.equal(first.length, 1);
        assert.equal(second.length, 0);
        const entry = await loadTheoryEntry(store, w, first[0]!);
        assert.equal(entry.kind, "definition");
        assert.equal(entry.status, "candidate");
        assert.equal(entry.formal?.expr?.kind, "add");
        const exportDir = await exportWorkbench(store, w);
        const md = await readFile(join(exportDir, "research.md"), "utf8");
        const json = JSON.parse(await readFile(join(exportDir, "research.json"), "utf8"));
        assert.match(md, /## Theory registry/);
        assert.match(md, /Alternating face count/);
        assert.equal(json.version, 2);
        assert.equal(json.theory.length, 1);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("multi-hop graph retrieval finds non-lexically-overlapping stepping stones", async () => {
    const a = sampleEntry({ id: "entry-a", kind: "lemma", title: "Rank-nullity", statement: "dim ker + dim im = dim domain", status: "active", dependsOn: ["entry-b"] });
    const b = sampleEntry({ id: "entry-b", kind: "abstraction", title: "Exact sequence bridge", statement: "Alternating sums vanish along exact sequences", status: "active", dependsOn: ["entry-c"] });
    const c = sampleEntry({ id: "entry-c", kind: "lemma", title: "Topological homology invariance", statement: "Homology groups determine alternating Betti sums", status: "active", dependsOn: [] });
    const unrelated = sampleEntry({ id: "entry-z", kind: "lemma", title: "Prime divisibility", statement: "Euclid lemma on primes", status: "active", dependsOn: [] });
    const retriever = new LocalTheoryGraphRetriever();
    const hits = await retriever.retrieve([a, b, c, unrelated], { seedIds: ["entry-a"], maxHops: 2, limit: 5 });
    const ids = hits.map(h => h.entry.id);
    assert.ok(ids.includes("entry-c"), "2-hop stepping stone should be retrieved despite zero lexical overlap");
    assert.ok(!ids.includes("entry-z"), "Unconnected entry should not appear in seed-based hop traversal");
    const hitC = hits.find(h => h.entry.id === "entry-c")!;
    assert.equal(hitC.hops, 2);
    assert.deepEqual(hitC.via, ["entry-a", "entry-b", "entry-c"]);
});

test("active theory persists across /math start projects, injects compact context, records reuse, and stays human-only", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-math-theory-ext-"));
    try {
        const loaded = await discoverAndLoadExtensions([resolve("src/extension.ts")], cwd, join(cwd, "empty-agent-dir"));
        assert.deepEqual(loaded.errors, []);
        let branch: BranchEntry[] = [];
        const messages: string[] = [], notifications: string[] = [];
        loaded.runtime.appendEntry = (customType, data) => { branch.push({ type: "custom", customType, data }); };
        loaded.runtime.sendMessage = message => { messages.push(String(message.content)); };
        const ctx = { cwd, mode: "print", hasUI: false, model: undefined, scopedModels: [], signal: undefined,
            ui: { setStatus() { }, notify(message: string) { notifications.push(message); } }, sessionManager: { getBranch: () => branch }, isProjectTrusted: () => true,
        } as unknown as ExtensionCommandContext;
        const ext = loaded.extensions[0]!;
        // Human-only guarantee: no theory promotion/pinning tool exposed to models.
        assert.deepEqual([...ext.tools.keys()].sort(), ["math_check", "math_discover", "math_note", "math_research"]);

        const defFile = join(cwd, "euler-def.json");
        await writeFile(defFile, JSON.stringify({
            id: "def-euler",
            kind: "definition",
            title: "Euler characteristic",
            statement: "chi = V - E + F",
            hypotheses: ["Finite 2-complex"],
            witnesses: [{ label: "cube", detail: "8 - 12 + 6 = 2" }],
            nonExamples: [{ label: "infinite-plane", violatedAxiom: "Finite 2-complex", detail: "Infinite faces" }],
            sources: ["human-note"],
        }));
        const cmd = (args: string) => ext.commands.get("math")!.handler(args, ctx);
        await cmd("theory add euler-def.json");
        assert.deepEqual(notifications, []);
        await cmd("theory promote def-euler Verified witness and boundary");
        await cmd("theory pin def-euler");
        const pinned = structuredClone(branch);
        const impostor = { id: "def-euler", kind: "lemma", title: "False", statement: "chi = V + E + F",
            hypotheses: [], sources: ["unverified"], evidenceClass: "certified" };
        await writeFile(defFile, JSON.stringify(impostor));
        await cmd("theory add euler-def.json");
        assert.match(notifications.at(-1)!, /already exists/);
        await writeFile(defFile, JSON.stringify({ ...impostor, id: "fresh" }));
        await cmd("theory add euler-def.json");
        assert.match(notifications.at(-1)!, /proposed evidence/);
        assert.deepEqual(branch, pinned);
        await cmd("start Problem one");
        await cmd("start Problem two");
        const store = new ObjectStore(cwd);
        const restored = await restoreWorkbench(store, branch);
        assert.equal(restored.version, 2);
        assert.equal(restored.proof!.problem, "Problem two");
        assert.deepEqual(restored.activeTheory, ["def-euler"]);
        const active = await loadActiveTheory(store, restored);
        // Verify ProofEngine receives compact activeTheory in worker context.
        let sawActiveTheory = false;
        const worker: Worker = { async complete(r) {
            const input = JSON.parse(r.prompt);
            if (r.role === "explore/generate") {
                assert.ok(Array.isArray(input.task.activeTheory));
                assert.equal(input.task.activeTheory[0].id, "def-euler");
                assert.equal(input.task.activeTheory[0].statement, "chi = V - E + F");
                assert.equal(input.task.activeTheory[0].evidenceClass, "human-reviewed");
                sawActiveTheory = true;
                return { text: JSON.stringify({ target: input.task.problem, mechanism: "Use chi", hypotheses: [], lemmas: [], bottleneck: "None", gateway: { test: "t", ifPass: "p", ifFail: "f" }, alternatives: [], obligations: [], evidence: [] }) };
            }
            if (r.role === "curator") return { text: '{"entries":[]}' };
            return { text: JSON.stringify({ verdict: "accept", summary: "ok", issues: [], resolved: [] }) };
        } };
        const state = newResearch("Problem two", [], { widths: [1] });
        const engine = new ProofEngine(state, new StageRunner(new Broker(worker, state.config)), async () => { }, active.map(compactTheoryEntry));
        await engine.step();
        assert.equal(sawActiveTheory, true);
        // Reuse telemetry increments deterministically.
        const updated = await recordTheoryReuse(store, restored, "def-euler", { kind: "accepted", runId: state.id });
        assert.deepEqual(updated.reuse.citedByRuns, [state.id]);
        assert.deepEqual(updated.reuse.acceptedInRuns, [state.id]);
        // Legacy checkpoint with a pin pointing to a non-active entry must be repairable.
        for (const status of ["candidate", "deprecated"] as const) {
            await putTheoryEntry(store, restored, { ...updated, status });
            const ref = await store.put(restored);
            const legacy = await restoreWorkbench(store, [{ type: "custom", customType: "pi-math/workbench-v2", data: { version: 2, hash: ref } }]);
            await assert.rejects(loadActiveTheory(store, legacy), /theory unpin def-euler/);
            unpinTheoryEntry(legacy, "def-euler");
            assert.deepEqual(await loadActiveTheory(store, legacy), []);
        }
    }
    finally {
        await rm(cwd, { recursive: true, force: true });
    }
});
