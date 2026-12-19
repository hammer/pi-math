import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { discoverAndLoadExtensions, ModelRegistry, ModelRuntime, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { PiWorker, selectedParentModel } from "../src/adapter.ts";
import { alignNode, buildCollaborationCard, extractReviewCone, formatReviewCone, renderBlueprint, renderCollaborationCardMarkdown } from "../src/audit.ts";
import { addHumanObjection, collectAllObjections, disposeObjection, editPlan, editSection, sectionBaseHash, steerSection } from "../src/coauthor.ts";
import { exportWorkbench, formatShow, latex, markdown, summary } from "../src/export.ts";
import { defRef, formatExpr, n, op, v } from "../src/expressions.ts";
import { AlgebraProver } from "../src/certificate.ts";
import { DiscoveryEngine, newDiscovery, promoteDiscoveryDefinition } from "../src/discovery.ts";
import { emptyProgress } from "../src/graph.ts";
import { Broker, type Worker } from "../src/inference.ts";
import { doctor, doctorMessage } from "../src/onboarding.ts";
import { getPreset, presetMenu } from "../src/presets.ts";
import { amend, approve, humanDecision, newResearch, ProofEngine, reexplore } from "../src/proof.ts";
import { ConfigSchema, formatZodError, PlanSchema, resolveIdPrefix, SectionSchema, type Bundle, type ResearchState, type Section } from "../src/schema.ts";
import { ObjectStore, type BranchEntry } from "../src/store.ts";
import { emptyReuse, loadTheoryEntry, pinTheoryEntry, promoteTheoryEntry, putTheoryEntry, slugifyTheoryId, TheoryEntrySchema, unpinTheoryEntry } from "../src/theory.ts";
import { StageRunner } from "../src/tree.ts";
import { emptyWorkbench, restoreWorkbench } from "../src/workbench.ts";

const diamond = PlanSchema.parse({
    title: "Diamond",
    abstract: "Plan",
    conclusionId: "d",
    sections: [
        { id: "a", title: "A", task: "A", dependsOn: [], obligations: [] },
        { id: "b", title: "B", task: "B", dependsOn: ["a"], obligations: [] },
        { id: "c", title: "C", task: "C", dependsOn: ["a"], obligations: [] },
        { id: "d", title: "D", task: "D", dependsOn: ["b", "c"], obligations: [] },
    ],
});

function acceptedSection(id: string, deps: string[], body: string): ResearchState["sections"][string] {
    const bundle: Bundle<Section> = {
        id: `b-${id}`,
        value: SectionSchema.parse({ body, claimedResult: `Result ${id}`, status: "complete", assumptions: [], usedDependencies: deps, gaps: [] }),
        objections: [],
        reviews: [],
        parents: [],
    };
    return { status: "accepted", attempts: 1, candidate: bundle, previous: [], failure: null };
}

function diamondState(): ResearchState {
    const s = newResearch("Prove D from A via B and C", [], { widths: [1] });
    s.plan = structuredClone(diamond);
    s.phase = "awaiting-acceptance";
    s.sections = {
        a: acceptedSection("a", [], "Proof of A."),
        b: acceptedSection("b", ["a"], "Proof of B from A."),
        c: acceptedSection("c", ["a"], "Proof of C from A."),
        d: acceptedSection("d", ["b", "c"], "Proof of D from B and C."),
    };
    s.verification = { id: "v-1", value: { verdict: "accept", summary: "Clean", defects: [] }, objections: [], reviews: [], parents: [] };
    return s;
}

async function extHarness() {
    const cwd = await mkdtemp(join(tmpdir(), "pi-math-ux-"));
    const loaded = await discoverAndLoadExtensions([resolve("src/extension.ts")], cwd, join(cwd, "empty-agent-dir"));
    assert.deepEqual(loaded.errors, []);
    let branch: BranchEntry[] = [];
    const messages: string[] = [], notifications: { message: string; type?: string }[] = [], statuses: string[] = [];
    let rejectAppend = false;
    loaded.runtime.appendEntry = (customType, data) => {
        if (rejectAppend) throw new Error("Simulated checkpoint failure");
        branch.push({ type: "custom", customType, data });
    };
    loaded.runtime.sendMessage = message => { messages.push(String(message.content)); };
    const ctx = {
        cwd, mode: "print", hasUI: false, model: undefined, scopedModels: [], signal: undefined,
        ui: {
            setStatus(_key: string, text: string) { statuses.push(text); },
            notify(message: string, type?: string) { notifications.push(type !== undefined ? { message, type } : { message }); },
        },
        sessionManager: {
            getBranch: () => branch,
            getSessionId: () => "sess-ux-1",
            getSessionFile: () => join(cwd, "nonexistent-session.jsonl"),
        },
        isProjectTrusted: () => true,
    } as unknown as ExtensionCommandContext;
    const extension = loaded.extensions[0]!;
    async function emit(event: string) {
        for (const h of extension.handlers.get(event) ?? [])
            await h({ type: event }, ctx);
    }
    return {
        cwd, ctx, messages, notifications, statuses, emit,
        getBranch: () => structuredClone(branch),
        rejectAppend: (reject: boolean) => { rejectAppend = reject; },
        setBranch: (b: BranchEntry[]) => { branch = b; },
        command: (args: string) => extension.commands.get("math")!.handler(args, ctx),
        cleanup: () => rm(cwd, { recursive: true, force: true }),
    };
}

test("serious human section objections survive reviseGraph, appear in status/audit/cards, resolve by prefix, and are inherited on re-solve", async () => {
    const state = diamondState();
    const created = addHumanObjection(state, {
        claim: "Tangency case M=F omitted",
        reason: "Handle limiting tangent-chord angle when circles are tangent at F",
        severity: "major",
        scope: "section",
        sections: ["b"],
    });
    assert.equal(state.phase, "solve");
    assert.equal(state.sections.b!.status, "pending");
    assert.equal(state.sections.b!.candidate, null);
    assert.equal(state.sections.d!.status, "pending");
    assert.equal(state.sections.c!.status, "accepted");

    // Objection must remain visible immediately after invalidation.
    const all = collectAllObjections(state);
    assert.equal(all.length, 1);
    assert.equal(all[0]!.location, "section:b");
    assert.equal(all[0]!.objection.id, created.id);

    const w = emptyWorkbench();
    w.proof = state;
    assert.match(summary(w), new RegExp(created.id));
    assert.match(summary(w), /\(section:b\)/);

    const cone = extractReviewCone(w, []);
    const bNode = cone.coneNodes.find(n => n.id === "iface.b");
    assert.ok(bNode && bNode.riskFlags.includes("unresolved-serious-objection"));
    const card = buildCollaborationCard(w, [], cone);
    assert.equal(card.sectionAuthorship.find(s => s.id === "b")!.openObjections, 1);

    // Prefix matching resolves the pending objection cleanly.
    const prefix = created.id.slice(0, 12);
    const responded = disposeObjection(state, prefix, "Will address tangency explicitly on next solve", "responded");
    assert.equal(responded.id, created.id);
    assert.equal(responded.humanDisposition?.kind, "responded");

    // Re-solving section b inherits the pending human objection and clears pendingObjections once carried onto candidate.
    let sawInherited = false;
    const worker: Worker = {
        async complete(req) {
            const input = JSON.parse(req.prompt);
            if (req.role === "section/generate") {
                return { text: JSON.stringify({ body: "Handled tangency via tangent-chord theorem.", claimedResult: "Result b", status: "complete", assumptions: [], usedDependencies: ["a"], gaps: [] }) };
            }
            if (req.role === "section/critic") {
                if (Array.isArray(input.inheritedObjections) && input.inheritedObjections.some((o: { id: string }) => o.id === created.id))
                    sawInherited = true;
                return { text: JSON.stringify({ verdict: "accept", summary: "Tangency handled", issues: [], resolved: [{ id: created.id, reason: "Addressed in revised draft" }] }) };
            }
            throw new Error(`Unexpected role ${req.role}`);
        },
    };
    const runner = new StageRunner(new Broker(worker, state.config), state.config);
    const engine = new ProofEngine(state, runner);
    await engine.step();
    assert.equal(sawInherited, true);
    assert.equal(state.sections.b!.status, "accepted");
    assert.equal(state.sections.b!.pendingObjections, undefined);
});

test("scoped sectionBaseHash survives unrelated sibling edits but rejects ancestor changes", () => {
    const state = diamondState();
    const bHash = sectionBaseHash(state, "b");
    const bp = renderBlueprint({ ...emptyWorkbench(), proof: state }, [], extractReviewCone({ ...emptyWorkbench(), proof: state }, []));
    assert.ok(bp.includes(`<!-- pi-math-base-hash: ${bHash} -->`));

    // Mutate sibling c (not an ancestor of b): b's scoped lock still succeeds.
    state.sections.c = acceptedSection("c", ["a"], "Revised sibling C proof.");
    const res = editSection(state, "b", { body: "Human proof of B." }, "Rewrite B", { expectedBaseHash: bHash });
    assert.deepEqual(res.invalidated, ["d"]);

    // Mutate ancestor a: stale lock for b must be rejected.
    const state2 = diamondState();
    const bHash2 = sectionBaseHash(state2, "b");
    state2.sections.a = acceptedSection("a", [], "Changed ancestor A.");
    assert.throws(() => editSection(state2, "b", { body: "Human proof of B." }, "Rewrite B", { expectedBaseHash: bHash2 }), /Base artifact hash mismatch/);
});

test("PiWorker surfaces redacted HTTP provider errors instead of swallowing errorMessage", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-err-"));
    const server = createServer((_req, res) => {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "403 direct LLM gateway access deprecated; Bearer secret-abc-999 rejected" } }));
    });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
        await writeFile(join(dir, "models.json"), JSON.stringify({
            providers: {
                gw: {
                    baseUrl: `http://127.0.0.1:${port}/v1`,
                    api: "openai-completions",
                    apiKey: "placeholder",
                    models: [{ id: "m1", reasoning: false, contextWindow: 8192, maxTokens: 8192 }],
                },
            },
        }));
        const runtime = await ModelRuntime.create({ modelsPath: join(dir, "models.json"), authPath: join(dir, "auth.json"), modelsStorePath: join(dir, "store.json"), allowModelNetwork: false });
        const registry = new ModelRegistry(runtime);
        const ctx = { model: registry.find("gw", "m1"), modelRegistry: registry, scopedModels: [] };
        const cfg = ConfigSchema.parse({ localOnly: true });
        await assert.rejects(
            new Broker(new PiWorker(ctx, cfg), cfg).ask("section/generate", "Compute 2+2", {}, z.object({ a: z.number() })),
            (err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                assert.match(msg, /gw\/m1/);
                assert.match(msg, /direct LLM gateway access deprecated/);
                assert.match(msg, /Bearer \[REDACTED\]/);
                assert.doesNotMatch(msg, /secret-abc-999/);
                return true;
            },
        );
    }
    finally {
        server.closeAllConnections();
        await new Promise<void>(r => server.close(() => r()));
        await rm(dir, { recursive: true, force: true });
    }
});

test("knowledge curation deduplicates identical normalized entries and merges provenance", async () => {
    const state = newResearch("Prove Simson", [], { widths: [1] });
    let curateCalls = 0;
    const worker: Worker = {
        async complete(req) {
            const input = JSON.parse(req.prompt);
            if (req.role === "explore/generate") {
                return { text: JSON.stringify({
                    target: state.problem, mechanism: "Directed angles", hypotheses: [], lemmas: [], bottleneck: "Degeneracy",
                    gateway: { test: "t", ifPass: "p", ifFail: "f" }, alternatives: [], obligations: [], evidence: [],
                }) };
            }
            if (req.role.endsWith("/critic"))
                return { text: JSON.stringify({ verdict: "accept", summary: "ok", issues: [], resolved: [] }) };
            if (req.role === "curator") {
                curateCalls++;
                const src = input.artifacts[0].id;
                return { text: JSON.stringify({
                    entries: [
                        { kind: "reference", statement: "Directed angle concyclicity criterion.", hypotheses: ["Distinct points"], sources: [src], caveats: [`c${curateCalls}`] },
                        { kind: "reference", statement: "  directed  angle concyclicity criterion. ", hypotheses: ["Euclidean plane"], sources: [src], caveats: ["extra"] },
                    ],
                }) };
            }
            throw new Error(`Unexpected ${req.role}`);
        },
    };
    const runner = new StageRunner(new Broker(worker, state.config), state.config);
    await new ProofEngine(state, runner).step();
    assert.equal(state.knowledge.length, 1);
    assert.deepEqual(state.knowledge[0]!.hypotheses.sort(), ["Distinct points", "Euclidean plane"]);
    assert.ok(state.knowledge[0]!.caveats.includes("extra"));
});

test("prefix matching, slugifyTheoryId double-prefix fix, lemma review-cone kind, and clean truncation", async () => {
    assert.equal(slugifyTheoryId("obs", "obs-non-conformal-metric", "abcdef123456"), "obs-non-conformal-metric-abcdef12");
    assert.equal(resolveIdPrefix(["alpha-1", "beta-2"], "alp", "item"), "alpha-1");
    assert.throws(() => resolveIdPrefix(["alpha-1", "alpha-2"], "alp", "item"), /Ambiguous/);

    const dir = await mkdtemp(join(tmpdir(), "pi-math-prefix-"));
    try {
        const store = new ObjectStore(dir);
        const w = emptyWorkbench();
        w.proof = diamondState();
        const entry = TheoryEntrySchema.parse({
            version: 1,
            id: "ref-directed-angle-concyclicity-bridge-0699daf0",
            kind: "lemma",
            title: "Directed-Angle Concyclicity Bridge",
            statement: "If four distinct points P, X, Y, Z satisfy equal directed angles then they are concyclic and every chord transfers directed angles modulo pi across the circle cleanly without orientation splits.",
            hypotheses: ["Four distinct points"],
            witnesses: [{ label: "w", detail: "d" }],
            nonExamples: [{ label: "n", violatedAxiom: "v", detail: "d" }],
            instantiations: [],
            evidenceClass: "proposed",
            status: "candidate",
            derivedFrom: [],
            dependsOn: [],
            sources: ["s1"],
            caveats: [],
            reuse: emptyReuse(),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        });
        await putTheoryEntry(store, w, entry);
        assert.equal((await loadTheoryEntry(store, w, "ref-directed")).id, entry.id);
        await promoteTheoryEntry(store, w, "ref-directed", "Verified");
        await pinTheoryEntry(store, w, "ref-directed", 12);
        assert.deepEqual(w.activeTheory, [entry.id]);

        const cone = extractReviewCone(w, [entry]);
        const lemmaNode = cone.coneNodes.find(n => n.id === `theory.${entry.id}`);
        assert.equal(lemmaNode?.kind, "lemma");
        const formatted = formatReviewCone(cone);
        assert.match(formatted, /\(lemma;/);
        assert.ok(formatted.includes("…"));

        // Prefix align works on long theory node IDs.
        const rec = alignNode(w, [entry], "theory.ref-dir", "Checked lemma statement");
        assert.equal(rec.targetId, `theory.${entry.id}`);
        assert.equal(unpinTheoryEntry(w, "ref-dir"), true);
        assert.deepEqual(w.activeTheory, []);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("precedence-aware formatExpr, concise Zod formatting, formatShow, and clean exports", () => {
    const euler = op("implies",
        op("eq", op("add", op("sub", v("V"), v("E")), v("n1")), v("n2")),
        op("eq", op("add", op("sub", v("V"), v("F")), v("r2")), v("r1")),
    );
    assert.equal(formatExpr(euler), "V − E + n1 = n2 ⇒ V − F + r2 = r1");
    assert.equal(formatExpr(op("sub", v("a"), op("add", v("b"), v("c")))), "a − (b + c)");
    assert.equal(formatExpr(op("mul", op("add", v("a"), v("b")), v("c"))), "(a + b) × c");
    assert.equal(formatExpr(op("implies", op("implies", op("eq", v("a"), n(1)), op("eq", v("b"), n(2))), op("eq", v("c"), n(3)))), "(a = 1 ⇒ b = 2) ⇒ c = 3");
    assert.equal(formatExpr({ kind: "not", arg: op("eq", v("a"), n(0)) }), "¬(a = 0)");

    let zodErr: z.ZodError | null = null;
    try { z.object({ value: z.number() }).parse({ value: "bad" }); } catch (e) { zodErr = e as z.ZodError; }
    assert.match(formatZodError(zodErr!, "explore/synthesize"), /^Invalid structured output from explore\/synthesize: "value":/);

    const w = emptyWorkbench();
    const p = diamondState();
    p.phase = "awaiting-route";
    p.strategy = {
        id: "st-1",
        value: {
            target: p.problem, mechanism: "Chase directed angles", hypotheses: [], lemmas: ["Thales"],
            bottleneck: "Antipodal feet", gateway: { test: "Check angles", ifPass: "Decompose", ifFail: "Complex coords" },
            alternatives: ["Complex numbers"], obligations: [{ id: "ob-1", statement: "Check antipodal", severity: "minor", path: "s1" }],
            evidence: [], motivation: { keyIdea: "Directed angles mod pi.", whyThisMove: "Avoids case splits." },
        },
        objections: [], reviews: [], parents: [],
    };
    p.gate = { id: "g", objections: [], reviews: [], parents: [], value: {
        decision: "with-obligations", stableArchitecture: true, reason: "Check the index",
        obligations: [{ id: "index", statement: "Justify the j-th term", path: "expand the sum", severity: "minor" }],
    } };
    w.proof = p;
    const statusText = summary(w);
    for (const view of [statusText, formatShow(w, "route"), markdown(w)]) {
        assert.match(view, /ob-1: Check antipodal .*source: strategy/);
        assert.match(view, /index: Justify the j-th term .*source: gate, path: expand the sum/);
    }
    assert.match(statusText, /Bottleneck: Antipodal feet/);
    assert.match(statusText, /Gateway test: Check angles/);
    assert.match(statusText, /ob-1: Check antipodal/);
    assert.match(formatShow(w, "route"), /# Route Strategy/);
    assert.match(formatShow(w, "plan"), /# Proof Plan/);
    assert.match(formatShow(w, "section", "b"), /# Section b/);
    assert.match(formatShow(w, "draft"), /Proof of B from A/);

    const md = markdown(w);
    assert.doesNotMatch(md, /\.\./);
    assert.doesNotMatch(md, /## Previous attempts/);

    const tex = latex(w);
    assert.match(tex, /\\ifPDFTeX/);
    assert.match(tex, /\\paragraph\{Target theorem\}/);
});

test("real Pi extension persists defaults, warns on unflushed sessions, recovers via /math sessions+restore, lists /math runs, and resets proof alignments", async () => {
    const h = await extHarness();
    try {
        // 1. /math profile single persists to .pi/math/settings.json and emits one-time unflushed-session warning.
        await h.command("profile single");
        assert.match(h.messages.at(-1)!, /Switched inference profile to single/);
        assert.ok(h.notifications.some(n => n.message.includes("sessions.json")));

        // 2. Start Theorem 1, align target, then start Theorem 2 -> proof alignment is reset (never stale 1/1!) and /math runs lists Theorem 1.
        await h.command("start Prove Simson's Line Theorem");
        await h.command("audit align target Checked Simson target");
        assert.match(h.messages.at(-1)!, /Aligned: 1\/1/);

        await h.command("start Prove Miquel's Theorem");
        assert.doesNotMatch(h.messages.at(-1)!, /Alignment: 1\/1/);
        assert.match(h.messages.at(-1)!, /Past runs: 1/);

        await h.command("runs");
        assert.match(h.messages.at(-1)!, /Archived past runs \(1\)/);
        assert.match(h.messages.at(-1)!, /Prove Simson's Line Theorem/);

        // 3. /math sessions lists saved checkpoint head.
        await h.command("sessions");
        const sessMsg = h.messages.at(-1)!;
        assert.match(sessMsg, /Recoverable project checkpoints/);
        const hashMatch = /1\.\s+([a-f0-9]{10})\s+\[/.exec(sessMsg);
        assert.ok(hashMatch, "Expected short hash in /math sessions output");
        const savedShortHash = hashMatch[1]!;

        // 4. Simulate a brand-new Pi session (empty branch): project default settings (profile single => widths [1]) auto-load!
        h.setBranch([]);
        await h.emit("session_start");
        await h.command("config");
        const loadedCfg = JSON.parse(h.messages.at(-1)!);
        assert.deepEqual(loadedCfg.inference.widths, [1]);

        // 5. /math restore <shortHash> recovers Miquel's Theorem + Simson's pastRun into the new session branch!
        await h.command(`restore ${savedShortHash}`);
        assert.match(h.messages.at(-1)!, /Restored workbench checkpoint/);
        assert.match(h.messages.at(-1)!, /Prove Miquel's Theorem/);
        assert.match(h.messages.at(-1)!, /Past runs: 1/);

        // 6. Status deduplication prevented identical consecutive status bar pushes.
        for (let i = 1; i < h.statuses.length; i++)
            assert.notEqual(h.statuses[i], h.statuses[i - 1], `Duplicate consecutive status: ${h.statuses[i]}`);

        // 7. /math help is grouped and lists new commands including promote-def, runs, show, sessions, restore.
        await h.command("help");
        const help = h.messages.at(-1)!;
        assert.match(help, /\/math show/);
        assert.match(help, /\/math runs/);
        assert.match(help, /\/math sessions \| restore/);
        assert.match(help, /promote-def/);
        assert.match(help, /profile single/);
        assert.match(help, /discover \[run\|policy/);
    }
    finally {
        await h.cleanup();
    }
});

test("reexplore passes human guidance to next explore worker, clears rejected strategy, and amend logs a single decision", async () => {
    const state = newResearch("Prove Euler Line", [], { widths: [1] });
    state.strategy = {
        id: "st-1",
        value: {
            target: state.problem, mechanism: "Coordinate bash", hypotheses: [], lemmas: [],
            bottleneck: "Messy", gateway: { test: "t", ifPass: "p", ifFail: "f" },
            alternatives: [], obligations: [], evidence: [],
        },
        objections: [{ id: "strat-obj-1", source: "c1", claim: "Keep equilateral check", reason: "Must handle O=G=H", severity: "minor", scope: "artifact", sections: [] }],
        reviews: [],
        parents: [],
    };
    reexplore(state, "Use homothety h(G, -1/2) instead of coordinates");
    assert.equal(state.strategy, null);
    assert.equal(state.phase, "explore");

    let sawGuidance = false, sawPrevObj = false;
    const worker: Worker = {
        async complete(req) {
            const input = JSON.parse(req.prompt);
            if (req.role === "explore/generate") {
                sawGuidance = Array.isArray(input.task.humanGuidance) && input.task.humanGuidance.some((g: { reason: string }) => g.reason.includes("homothety h(G, -1/2)"));
                return { text: JSON.stringify({ target: state.problem, mechanism: "Homothety h(G, -1/2)", hypotheses: [], lemmas: [], bottleneck: "None", gateway: { test: "t", ifPass: "p", ifFail: "f" }, alternatives: [], obligations: [], evidence: [] }) };
            }
            if (req.role === "explore/critic") {
                sawPrevObj = Array.isArray(input.inheritedObjections) && input.inheritedObjections.some((o: { id: string }) => o.id === "strat-obj-1");
                return { text: JSON.stringify({ verdict: "accept", summary: "ok", issues: [], resolved: [] }) };
            }
            if (req.role === "curator") return { text: '{"entries":[]}' };
            throw new Error(`Unexpected ${req.role}`);
        },
    };
    await new ProofEngine(state, new StageRunner(new Broker(worker, state.config), state.config)).step();
    assert.equal(sawGuidance, true);
    assert.equal(sawPrevObj, true);

    // Amend on fresh state does not create duplicate reexplore+amend entries or an empty round-0 archive.
    const fresh = newResearch("Typo theorem", [], { widths: [1] });
    amend(fresh, "Exact theorem", "Fix typo");
    assert.equal(fresh.archives.length, 0);
    assert.equal(fresh.decisions.length, 1);
    assert.equal(fresh.decisions[0]!.kind, "amend");
    assert.match(fresh.decisions[0]!.reason, /Fix typo/);
});

test("StageRunner deduplicates identical critic objections across retry attempts", async () => {
    const cfg = ConfigSchema.parse({ widths: [1] });
    const worker: Worker = {
        async complete(req) {
            if (req.role === "section/generate")
                return { text: JSON.stringify({ body: "Draft", claimedResult: "Claim", status: "complete", assumptions: [], usedDependencies: [], gaps: [] }) };
            return {
                text: JSON.stringify({
                    verdict: "revise",
                    summary: "Missing parallelism step",
                    issues: [{ claim: "Missing parallelism justification", reason: "Explain why homothety preserves parallelism.", severity: "major", scope: "section", sections: ["e2"] }],
                    resolved: [],
                }),
            };
        },
    };
    const runner = new StageRunner(new Broker(worker, cfg), cfg);
    const attempt1 = await runner.run("section", "Prove", {}, SectionSchema);
    assert.equal(attempt1.objections.length, 1);
    const attempt2 = await runner.run("section", "Prove", {}, SectionSchema, { inheritedObjections: attempt1.objections });
    assert.equal(attempt2.objections.length, 1);
    assert.equal(attempt2.objections[0]!.id, attempt1.objections[0]!.id);
});

test("unknown/unknown placeholder model is rejected and doctor groups identical role errors", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-unknown-"));
    try {
        const runtime = await ModelRuntime.create({ modelsPath: join(dir, "models.json"), authPath: join(dir, "auth.json"), modelsStorePath: join(dir, "store.json"), allowModelNetwork: false });
        const registry = new ModelRegistry(runtime);
        const placeholderCtx = { model: { provider: "unknown", id: "unknown", baseUrl: "" } as any, modelRegistry: registry, scopedModels: [] };
        assert.equal(selectedParentModel(placeholderCtx), null);
        const report = doctor(placeholderCtx, ConfigSchema.parse({}));
        assert.equal(report.ok, false);
        assert.equal(report.parent, null);
        const errChecks = report.checks.filter(c => c.level === "error");
        assert.equal(errChecks.length, 1, `Expected 1 grouped error check, got ${errChecks.length}`);
        assert.match(errChecks[0]!.message, /All \d+ worker roles:/);
        const msg = doctorMessage(report);
        assert.match(msg, /Parent Pi model: none selected/);
        assert.match(msg, /\(none configured\)/);
        const menu = presetMenu(null);
        assert.match(menu, /current-model — Active Pi model \(none selected/);
        assert.ok(menu.indexOf("current-model") < menu.indexOf("Preview: /math setup"));
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("disputed review-cone nodes surface counts, block /math accept, and promote upgrades proposed -> human-reviewed", async () => {
    const h = await extHarness();
    try {
        const store = new ObjectStore(h.cwd);
        const w = emptyWorkbench();
        w.proof = diamondState();
        const entry = TheoryEntrySchema.parse({
            version: 1, id: "thales-diameter-lemma", kind: "lemma", title: "Thales Criterion",
            statement: "D lies on circle XY iff DX perp DY.", hypotheses: ["X != Y"],
            witnesses: [{ label: "w", detail: "d" }], nonExamples: [{ label: "n", violatedAxiom: "v", detail: "d" }],
            instantiations: [], evidenceClass: "proposed", status: "candidate", derivedFrom: [], dependsOn: [],
            sources: ["human:test"], caveats: [], reuse: emptyReuse(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        });
        await putTheoryEntry(store, w, entry);
        const promoted = await promoteTheoryEntry(store, w, "thales", "Human verified Thales");
        assert.equal(promoted.entry.evidenceClass, "human-reviewed");
        await pinTheoryEntry(store, w, "thales", 12);
        const coneBefore = extractReviewCone(w, [promoted.entry]);
        const suppressedLemma = coneBefore.suppressedNodes.find(n => n.id === `theory.${entry.id}`);
        assert.ok(suppressedLemma, "Human-reviewed active lemma with no risk flags should be suppressed from coneNodes");
        assert.deepEqual(suppressedLemma.riskFlags, []);

        // Save workbench into branch and test disputed acceptance guard + unpin canonical ID output.
        const key = await store.put(w);
        h.setBranch([{ type: "custom", customType: "pi-math/workbench-v2", data: { version: 2, hash: key } }]);
        await h.emit("session_start");

        await h.command("audit dispute target Suspicious degenerate case");
        assert.match(h.messages.at(-1)!, /Disputed: 1/);
        await h.command("status");
        assert.match(h.messages.at(-1)!, /1 disputed/);

        const card = renderCollaborationCardMarkdown(buildCollaborationCard(w, [promoted.entry], extractReviewCone(w, [promoted.entry])));
        assert.match(card, /disputed/);

        // /math accept must refuse while target is disputed.
        const beforeNotif = h.notifications.length;
        await h.command("accept Trying to accept over dispute");
        assert.ok(h.notifications.slice(beforeNotif).some(n => n.message.includes("explicitly disputed")));

        // Re-aligning resolves the dispute and allows acceptance.
        await h.command("audit align target Resolved degenerate case");
        await h.command("audit dispute body.a Check indexing");
        await h.command("audit cone");
        assert.match(h.messages.at(-1)!, /Disputed: 1/);
        const disputed = await restoreWorkbench(store, h.getBranch());
        const cone = extractReviewCone(disputed, [promoted.entry]);
        assert.equal(buildCollaborationCard(disputed, [promoted.entry], cone).evidenceLedger.reviewConeDisputed, 1);
        await h.command("accept Still disputed");
        assert.match(h.notifications.at(-1)!.message, /explicitly disputed.*body\.a/);
        disputed.proof!.sections.a!.candidate!.value.body = "Changed proof";
        assert.equal(extractReviewCone(disputed, [promoted.entry]).disputedCount, 0);
        await h.command("audit align body.a The index starts at one");
        await h.command("accept Verified after resolving dispute");
        assert.match(h.messages.at(-1)!, /Phase: accepted/);

        // /math theory unpin echoes canonical resolved ID, not raw prefix.
        await h.command("theory unpin thales");
        assert.match(h.messages.at(-1)!, /Unpinned thales-diameter-lemma from active working set\./);
    }
    finally {
        await h.cleanup();
    }
});

test("edit commands preserve mathematical text, file locks and the plan gate through a handwritten proof", async () => {
    const h = await extHarness();
    try {
        const store = new ObjectStore(h.cwd), w = emptyWorkbench();
        const s = w.proof = diamondState();
        s.phase = "awaiting-plan";
        s.verification = null;
        s.sections = Object.fromEntries(diamond.sections.map(sec => [sec.id, emptyProgress()]));
        h.setBranch([{ type: "custom", customType: "pi-math/workbench-v2", data: { version: 2, hash: await store.put(w) } }]);
        await h.emit("session_start");
        const saved = async () => (await restoreWorkbench(store, h.getBranch())).proof!;
        const stale = "f".repeat(64);
        await writeFile(join(h.cwd, "my plan.json"), JSON.stringify({ plan: diamond, baseArtifactHash: stale }));
        await writeFile(join(h.cwd, "my notes.md"), "<!-- pi-math-base-hash: " + stale + " -->\nProof from file.");
        for (const command of ['edit plan --file @"my plan.json"', 'edit section a --file @"my notes.md"']) {
            await h.command(command);
            assert.match(h.notifications.at(-1)!.message, /Base artifact hash mismatch/);
            await h.command(command + " --force-rebase");
            assert.match(h.notifications.at(-1)!.message, /explicit reason/);
            await h.command(command + " --force-rebase Checked the updated dependencies");
            assert.match((await saved()).decisions.at(-1)!.reason, /Forced rebase.*Checked the updated dependencies/);
            assert.equal((await saved()).phase, "awaiting-plan");
        }
        assert.equal((await saved()).sections.a!.candidate!.value.body, "Proof from file.");
        await h.command("edit steer a Check signs");
        assert.equal((await saved()).phase, "awaiting-plan");
        for (const [id, body] of Object.entries({ a: "For n=1, the sum is 1=1^2.", b: "Immediate.", c: "-x  + x = 0", d: "Thus \\(k+1\\) suffices." })) {
            await h.command("edit section " + id + " " + body);
            assert.equal((await saved()).sections[id]!.candidate!.value.body, body);
            assert.equal((await saved()).phase, "awaiting-plan");
        }
        await h.command("approve Checked all dependencies");
        assert.equal((await saved()).phase, "verify");
    } finally { await h.cleanup(); }
});

test("a forced rebase can update a stale section but cannot cross the target or assumptions in a blueprint", async () => {
    const h = await extHarness();
    try {
        const store = new ObjectStore(h.cwd), source = diamondState();
        const w = { ...emptyWorkbench(), proof: source };
        const blueprint = renderBlueprint(w, [], extractReviewCone(w, []));
        const block = blueprint.split("```markdown\n")[1]!.split("\n```")[0]!;
        assert.match(block, /pi-math-target-hash/);
        await writeFile(join(h.cwd, "section.md"), block);
        for (const change of [{ problem: "Different theorem" }, { assumptions: ["New hypothesis"] }, {}]) {
            const proof = { ...structuredClone(source), ...change };
            proof.sections.a!.candidate!.value.body = "Branch edit";
            const key = await store.put({ ...w, proof });
            h.setBranch([{ type: "custom", customType: "pi-math/workbench-v2", data: { version: 2, hash: key } }]);
            await h.emit("session_start");
            await h.command("edit section a --file @section.md --force-rebase Checked current dependencies");
            if (Object.keys(change).length) {
                assert.match(h.notifications.at(-1)!.message, /different target or assumptions/);
                assert.equal(h.getBranch().length, 1);
            } else {
                assert.equal((await restoreWorkbench(store, h.getBranch())).proof!.sections.a!.candidate!.value.body, "Proof of A.");
            }
        }
    } finally { await h.cleanup(); }
});

test("a decision hash changes when only a section body changes", () => {
    const first = diamondState(), second = structuredClone(first);
    second.sections.a!.candidate!.value.body = "Another proof";
    for (const state of [first, second]) humanDecision(state, "edit", "Read this");
    assert.notEqual(first.decisions[0]!.artifactHash, second.decisions[0]!.artifactHash);
});

test("steerSection auto-unblocks failed/blocked section, editPlan separates pending vs invalidated, and show plan --json works", () => {
    const s = diamondState();
    s.phase = "awaiting-plan";
    s.sections = Object.fromEntries(diamond.sections.map(sec => [sec.id, emptyProgress()]));
    const nextPlan = structuredClone(diamond);
    nextPlan.sections[3]!.task = "Sharpened conclusion D";
    const planJson = JSON.parse(formatShow({ ...emptyWorkbench(), proof: s }, "plan", "--json"));
    assert.equal(planJson.plan.conclusionId, "d");
    assert.match(planJson.baseArtifactHash, /^[a-f0-9]{64}$/);
    const bp = renderBlueprint({ ...emptyWorkbench(), proof: s }, [], extractReviewCone({ ...emptyWorkbench(), proof: s }, []));
    assert.match(bp, /## Plan Co-Editing JSON Template/);

    const edited = editPlan(s, nextPlan, "Tighten D");
    assert.equal(s.phase, "awaiting-plan");
    approve(s, "I reviewed the revised plan");
    assert.deepEqual(edited.invalidated, []);
    assert.deepEqual(edited.pending.sort(), ["a", "b", "c", "d"]);
    assert.equal(s.phase, "solve");

    // Simulate local retry exhaustion -> blocked.
    s.sections.b!.status = "failed";
    s.sections.b!.attempts = 3;
    s.sections.b!.failure = "Failed 3 times";
    s.phase = "blocked";
    s.failure = "Local retry limit: b";
    assert.match(summary({ ...emptyWorkbench(), proof: s }), /\/math edit steer <id>/);

    const steered = steerSection(s, "b", "Use parallelism under homothety explicitly");
    assert.equal(steered.unblocked, true);
    assert.equal(s.phase, "solve");
    assert.equal(s.failure, null);
    assert.equal(s.sections.b!.attempts, 0);
    assert.equal(s.sections.b!.status, "pending");
});

async function gapWorkbench() {
    const w = emptyWorkbench();
    const d = w.discovery = newDiscovery({
        description: "Two sums", features: ["a", "b", "c"],
        rows: [1, 2, 3, 4].map(b => ({ id: "row" + b, values: { a: 10 - b, b, c: 7 - b } })),
        premises: [op("eq", op("add", v("a"), v("b")), n(10)), op("eq", op("add", v("b"), v("c")), n(7))],
        patches: [{ id: "all", weights: [1, 1, 1, 1] }],
    });
    promoteDiscoveryDefinition(d, "gap", op("sub", v("a"), v("c")));
    await new DiscoveryEngine(d, {
        control: async i => i.previous,
        features: async () => ({ atoms: [{ expression: op("eq", defRef("gap"), n(3)), description: "Subtract the equations" }], definitions: [] }),
        scaffold: async i => ({ expression: { kind: "atom", id: i.atoms[0]!.id }, reason: "Cancel b" }),
        skeptic: async () => ({ updates: [], reason: "All rows visible" }),
    }, new AlgebraProver()).step();
    assert.equal(d.rounds[0]!.proof.outcome, "certified");
    return w;
}

const verifyFile = (path: string) => promisify(execFile)(process.execPath, ["--import", "tsx", "examples/verify-certificate.ts", path]);

test("/math example runs the bundled search without replacing settings, saved work or the live proof", async () => {
    const h = await extHarness();
    try {
        const w = await gapWorkbench(), store = new ObjectStore(h.cwd);
        w.proof = diamondState();
        w.settings = structuredClone(getPreset("local-ollama").settings);
        w.settings.lean = { project: "missing", timeoutMs: 500 };
        await store.saveDefaultSettings(w.settings);
        h.setBranch([{ type: "custom", customType: "pi-math/workbench-v2", data: { version: 2, hash: await store.put(w) } }]);
        const before = h.getBranch();
        await h.command("example");
        const output = h.messages.at(-1)!;
        assert.match(output, /Round 1 .*Counterexamples.*torus/);
        assert.match(output, /Round 2 .*certified.*without the condition/);
        assert.match(output, /Round 3 .*certified/);
        const path = output.split("• ").at(-1)!;
        assert.match(path, /certificate-round-3.json$/);
        assert.match((await verifyFile(path)).stdout, /Certificate verified/);
        assert.deepEqual(h.getBranch(), before);
        assert.deepEqual(await store.loadDefaultSettings(), w.settings);
        await h.command("status");
        assert.match(h.messages.at(-1)!, /Phase: awaiting-acceptance/);
        assert.match(h.messages.at(-1)!, /gap = 3/);
    } finally { await h.cleanup(); }
});

test("exported certificates preserve round premises and definitions and reject tampering in the standalone verifier", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-math-round-"));
    try {
        const w = await gapWorkbench(), d = w.discovery!;
        d.dataset.premises.push(op("eq", op("sub", v("a"), v("c")), n(3)));
        promoteDiscoveryDefinition(d, "unrelated", op("add", v("a"), v("b")));
        const dir = await exportWorkbench(new ObjectStore(cwd), w);
        const path = join(dir, "certificate-round-1.json");
        const record = JSON.parse(await readFile(path, "utf8"));
        assert.equal(record.premises.length, 2);
        assert.deepEqual(Object.keys(record.definitions), ["gap"]);
        assert.match((await verifyFile(path)).stdout, /Certificate verified/);
        assert.match(await readFile(join(dir, "research.md"), "utf8"), /Round premises: a \+ b = 10; b \+ c = 7/);
        for (const patch of [{ definitions: { gap: op("add", v("a"), v("c")) } }, { expression: op("eq", defRef("gap"), n(4)) }, { premises: [] }]) {
            await writeFile(path, JSON.stringify({ ...record, ...patch }));
            await assert.rejects(verifyFile(path), /Certificate rejected/);
        }
    } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("premise promotion expands named definitions atomically and keeps the checked round intact", async () => {
    const h = await extHarness();
    try {
        const w = await gapWorkbench(), store = new ObjectStore(h.cwd);
        const load = async () => {
            h.setBranch([{ type: "custom", customType: "pi-math/workbench-v2", data: { version: 2, hash: await store.put(w) } }]);
            await h.emit("session_start");
        };
        await load();
        h.rejectAppend(true);
        await h.command("premise Failed write");
        assert.match(h.notifications.at(-1)!.message, /Simulated checkpoint failure/);
        h.rejectAppend(false);
        await h.command("premise Use the checked gap");
        await h.emit("session_start");
        const restored = await restoreWorkbench(store, h.getBranch());
        assert.deepEqual(restored.discovery!.dataset.premises[2], op("eq", op("sub", v("a"), v("c")), n(3)));
        assert.deepEqual(restored.discovery!.rounds, w.discovery!.rounds);
        assert.deepEqual(restored.humanEvents.map(e => e.reason), ["Use the checked gap"]);
        await h.command("premise Again");
        assert.match(h.notifications.at(-1)!.message, /Already a premise/);
        await h.command("use-conjecture");
        const proof = (await restoreWorkbench(store, h.getBranch())).proof!;
        assert.equal(proof.assumptions.length, 2);
        assert.match(proof.problem, /gap := a − c.*gap = 3/);

        const premises = w.discovery!.dataset.premises;
        while (premises.length < 32) premises.push(premises[0]!);
        await load();
        const before = h.getBranch();
        await h.command("premise Would exceed the limit");
        assert.deepEqual(h.getBranch(), before);
        await h.command("profile single");
        assert.match(h.messages.at(-1)!, /Switched inference profile/);
        const after = await restoreWorkbench(store, h.getBranch());
        assert.deepEqual(after.discovery, w.discovery);
        assert.deepEqual(after.humanEvents, w.humanEvents);
    } finally { await h.cleanup(); }
});

test("/math premise + /math use-conjecture is never circular, /math config preserves localOnly, and read-only commands avoid exclusive/working", async () => {
    const h = await extHarness();
    try {
        const local = getPreset("local-ollama").settings;
        await writeFile(join(h.cwd, "local-cfg.json"), JSON.stringify(local));
        await writeFile(join(h.cwd, "symbolic-config.json"), await readFile(new URL("../examples/symbolic-config.json", import.meta.url)));
        const eulerJson = await readFile(new URL("../examples/euler-data.json", import.meta.url), "utf8");
        await writeFile(join(h.cwd, "euler-data.json"), eulerJson);

        await h.command("config local-cfg.json");
        // Partial config without "inference" preserves localOnly=true and widths=[1]!
        await h.command("config symbolic-config.json");
        const saved = await new ObjectStore(h.cwd).loadDefaultSettings() as typeof local;
        assert.deepEqual(saved.inference, local.inference);
        assert.match(h.messages.at(-1)!, /localOnly=true/);
        assert.match(h.messages.at(-1)!, /preserved existing inference settings/);

        // /math discover policy toggles cleanly without altering inference.
        await h.command("discover policy model");
        await h.command("discover policy symbolic");
        assert.match(h.messages.at(-1)!, /Set discovery policy to symbolic/);
        assert.match(h.messages.at(-1)!, /localOnly=true/);

        // Run discovery -> /math premise -> /math use-conjecture: target conjecture must NOT appear in its own Assumptions!
        await h.command("dataset euler-data.json");
        await h.command("discover run");
        assert.match(h.messages.at(-1)!, /0 direct math_check calls/);
        assert.match(h.messages.at(-1)!, /3 prover checks/);
        assert.match(h.messages.at(-1)!, /Round premises:/);
        await h.command("export");
        const dir = h.messages.at(-1)!.replace("Research dossier exported to ", "");
        assert.match((await verifyFile(join(dir, "certificate-round-3.json"))).stdout, /Certificate verified/);
        await h.command("premise Promote certified implication");
        await h.command("use-conjecture");
        const statusAfterUse = h.messages.at(-1)!;
        assert.match(statusAfterUse, /Target: For integer features .* establish V − E \+ n1 = n2 ⇒ V − F \+ r2 = r1/);
        const assumptionsLine = statusAfterUse.split("\n").find(l => l.startsWith("Assumptions:")) ?? "";
        assert.doesNotMatch(assumptionsLine, /⇒/, `Circular assumption leaked into use-conjecture: ${assumptionsLine}`);

        // Read-only commands do not push "· working" to the status bar.
        const beforeStatuses = h.statuses.length;
        await h.command("config");
        await h.command("theory list");
        await h.command("object list");
        await h.command("audit cone");
        const addedStatuses = h.statuses.slice(beforeStatuses);
        assert.ok(addedStatuses.every(s => !s.includes("working")), `Read-only command flashed working: ${addedStatuses.join(", ")}`);
        await h.command("config symbolic-config.json --replace");
        assert.deepEqual((await restoreWorkbench(new ObjectStore(h.cwd), h.getBranch())).settings.inference, ConfigSchema.parse({}));

        // Fresh empty session shows recovery tip in /math status when sessions.json has saved heads.
        h.setBranch([]);
        await h.emit("session_start");
        await h.command("status");
        assert.match(h.messages.at(-1)!, /recoverable checkpoint\(s\) exist in \.pi\/math\//);
    }
    finally {
        await h.cleanup();
    }
});
