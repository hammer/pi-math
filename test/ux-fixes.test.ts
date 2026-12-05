import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { discoverAndLoadExtensions, ModelRegistry, ModelRuntime, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { PiWorker } from "../src/adapter.ts";
import { alignNode, buildCollaborationCard, extractReviewCone, formatReviewCone, renderBlueprint } from "../src/audit.ts";
import { addHumanObjection, collectAllObjections, disposeObjection, editSection, sectionBaseHash } from "../src/coauthor.ts";
import { formatShow, latex, markdown, summary } from "../src/export.ts";
import { formatExpr, n, op, v } from "../src/expressions.ts";
import { emptyProgress } from "../src/graph.ts";
import { Broker, type Worker } from "../src/inference.ts";
import { newResearch, ProofEngine } from "../src/proof.ts";
import { ConfigSchema, formatZodError, PlanSchema, resolveIdPrefix, SectionSchema, type Bundle, type ResearchState, type Section } from "../src/schema.ts";
import { ObjectStore, type BranchEntry } from "../src/store.ts";
import { emptyReuse, loadTheoryEntry, pinTheoryEntry, promoteTheoryEntry, putTheoryEntry, slugifyTheoryId, TheoryEntrySchema, unpinTheoryEntry } from "../src/theory.ts";
import { StageRunner } from "../src/tree.ts";
import { emptyWorkbench } from "../src/workbench.ts";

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
    loaded.runtime.appendEntry = (customType, data) => { branch.push({ type: "custom", customType, data }); };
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
    w.proof = p;
    const statusText = summary(w);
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
    }
    finally {
        await h.cleanup();
    }
});
