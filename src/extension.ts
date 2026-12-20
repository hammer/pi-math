import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { withFileMutationQueue, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { lstat, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { resolve, relative, isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isLoopback, PiWorker, selectedParentModel } from "./adapter.ts";
import { Broker } from "./inference.ts";
import { StageRunner } from "./tree.ts";
import { applyCorrection, challengeSection, pendingCorrection, proposeCorrection, recordChallenge, showCorrection } from "./correction.ts";
import { ObjectStore, hash } from "./store.ts";
import { newResearch, ProofEngine, approve, amend, reexplore, addKnowledge, canRetrySections, humanDecision } from "./proof.ts";
import { ConfigSchema, formatZodError, KnowledgeSchema, maxActiveTheoryFor, resolveIdPrefix } from "./schema.ts";
import { DiscoveryEngine, newDiscovery, parseDataset, assess, checkedFeedback, promoteDiscoveryDefinition } from "./discovery.ts";
import { parseExpr, formatExpr, canonical, expandDefinitions } from "./expressions.ts";
import { AlgebraProver } from "./certificate.ts";
import { LeanProver } from "./lean.ts";
import { ModelPolicy, HeuristicPolicy } from "./policies.ts";
import { emptyWorkbench, parseWorkbench, restoreWorkbench, SettingsSchema, WORKBENCH_TYPE_V2, isWorkbenchEntry, type Workbench } from "./workbench.ts";
import { compactTheoryEntry, deprecateTheoryEntry, emptyReuse, formatTheoryEntry, formatTheoryList, loadActiveTheory, loadAllTheory, loadTheoryEntry, pinTheoryEntry, promoteTheoryEntry, addTheoryCandidate, recordTheoryReuse, resolveTheoryId, syncDiscoveryDefinitions, TheoryEntrySchema, unpinTheoryEntry } from "./theory.ts";
import { addHumanObjection, collectAllObjections, disposeObjection, editPlan, editSection, parseEditArgs, parseLockedEditFile, readProjectText, steerSection, togglePinSection } from "./coauthor.ts";
import { alignNode, extractReviewCone, formatReviewCone } from "./audit.ts";
import { formatGeneralizationSummary, formatRefactorSummary, formatUnificationSummary, generalizeProof, recordGeneralizationInWorkbench, recordRefactorInWorkbench, recordUnificationInWorkbench, refactorProof, resolveUnificationTargets, unifyArtifacts } from "./abstract.ts";
import { summary, formatShow, exportWorkbench } from "./export.ts";
import { presetMenu } from "./presets.ts";
import { setupPreset, setupMessage, doctor, doctorMessage, probe, PROBE_NOTICE } from "./onboarding.ts";
const HELP = `Pi Math commands:

Setup & diagnostics:
  /math example — run a separate offline Euler search and export its certificates
  /math setup [preset|current-model] [--apply] — choose hosted, local, or active Pi model; preview before applying
  /math doctor [--probe] [--json] — check settings; optional two-request synthetic test

Proof loop:
  /math start <question> — start a proof project (archives current proof to past runs)
  /math status — inspect current work, gates, objections, and review-cone alignment
  /math show [route|plan [--json]|section <id>|draft] — inspect full route, plan, section, or draft inline
  /math step | run — advance once, or until a human gate or budget
  /math approve [reason] — approve the displayed route or plan
  /math accept <reason> — record human acceptance after global review
  /math reexplore <reason> | amend <new target> | retry <reason>

Co-authoring, objections & audit:
  /math challenge <id> [--file @example.json] — seek a counterexample or replay one locally
  /math correct <id> <guidance> — preview a revised lemma and an independent review
  /math correct <id> --show | --apply | --discard — inspect or decide on the preview
  /math edit <plan|section <id>|steer <id>> [--file @path] [--pin|--unpin] [--force-rebase <reason>] [<text>] — co-author or steer
  /math object <list|add|respond|override> ... — non-destructive objection ledger (supports unique ID prefixes)
  /math audit [cone [id]|align <id> <reason>|dispute <id> <reason>] — semantic review cone & alignment

Theory registry & abstraction:
  /math theory [list|show|add|promote [--pin]|pin|unpin|deprecate] — manage persistent theory & active working set
  /math abstract <generalize|refactor|unify <ref1> <ref2> ...> — vertical digestion & cross-problem anti-unification
  /math runs — list archived proof/discovery runs and short hashes for /math abstract unify

Conjecture discovery:
  /math dataset <JSON path> — load a discovery environment
  /math discover [run|policy <symbolic|model>|promote-def <name> <reason>] — run discovery, toggle policy, or promote a definition
  /math use-conjecture — start a proof project from the last conjecture
  /math premise <reason> — promote the last machine-checked conjecture to a premise

Sessions, config & export:
  /math sessions | restore <hash> — list or recover checkpoints from .pi/math/
  /math config [JSON path [--replace]] — inspect or load settings (preserves inference if omitted; --replace resets all)
  /math profile single | compact | paper — select aggregation size (2, 14, or 60 calls/stage)
  /math export [--blueprint] [--card] — export dossier, living blueprint, and Collaboration Card
  /math cancel — cancel current research work`;
export async function readProjectJson(cwd: string, path: string): Promise<unknown> {
    const cleaned = path.trim().replace(/^@/, "").replace(/^"(.*)"$/, "$1");
    if (!cleaned)
        throw new Error("Supply a JSON file path");
    const base = await realpath(cwd), file = await realpath(resolve(cwd, cleaned)), rel = relative(base, file);
    if (rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel))
        throw new Error("Input JSON must be inside the current project");
    if ((await stat(file)).size > 2000000)
        throw new Error("Input JSON exceeds 2 MB");
    return JSON.parse(await readFile(file, "utf8"));
}
function usageMessage(label: string, broker: Broker): string {
    const { calls, input, output, reportedCost } = broker.usage;
    const hardware = broker.config.localOnly ? " Separate hardware charges may apply." : "";
    return `${label} used ${calls} model calls. Provider reported ${input} input and ${output} generated tokens, $${reportedCost.toFixed(4)}.${hardware}`;
}
export default function mathExtension(pi: ExtensionAPI): void {
    let w: Workbench = emptyWorkbench(), store: ObjectStore | null = null, loaded = false, epoch = 0, loading: Promise<void> | null = null;
    let controller: AbortController | null = null, running: Promise<unknown> | null = null;
    let saveTail: Promise<void> = Promise.resolve(), lastCheckpoint: string | null = null, restoreFailure: string | null = null;
    let lastStatusText: string | null = null, activeProgress: string | null = null, warnedUnflushed = false;
    const show = (text: string) => pi.sendMessage({ customType: "pi-math", content: text, display: true });
    function status(ctx: ExtensionContext) {
        const next = `Math: ${w.proof?.phase ?? w.discovery?.status ?? "idle"}${activeProgress ? ` · ${activeProgress}` : running ? " · working" : ""}`;
        if (next === lastStatusText)
            return;
        lastStatusText = next;
        ctx.ui.setStatus("pi-math", next);
    }
    async function summaryWithTheory(): Promise<string> {
        const entries = store && Object.keys(w.theory).length ? await loadAllTheory(store, w).catch(() => []) : [];
        return summary(w, entries);
    }
    async function load(ctx: ExtensionContext) {
        if (loading)
            await loading;
        if (loaded && store?.cwd === ctx.cwd) {
            if (restoreFailure)
                throw new Error(restoreFailure);
            return;
        }
        const destination = new ObjectStore(ctx.cwd), branch = ctx.sessionManager.getBranch();
        store = destination;
        restoreFailure = null;
        const job = (async () => {
            try {
                const entry = [...branch].reverse().find(isWorkbenchEntry);
                w = await restoreWorkbench(destination, branch);
                if (!entry) {
                    const savedDefaults = await destination.loadDefaultSettings().catch(() => null);
                    if (savedDefaults) {
                        const parsed = SettingsSchema.safeParse(savedDefaults);
                        if (parsed.success)
                            w.settings = parsed.data;
                    }
                }
                lastCheckpoint = entry ? join(destination.root, "objects", `${(entry as {
                    data: {
                        hash: string;
                    };
                }).data.hash}.json`) : null;
            }
            catch (error) {
                restoreFailure = `Cannot restore research checkpoint: ${String(error)}`;
                throw new Error(restoreFailure);
            }
            finally {
                loaded = true;
            }
            status(ctx);
        })();
        loading = job;
        try {
            await job;
        }
        finally {
            if (loading === job)
                loading = null;
        }
    }
    async function save(ctx: ExtensionContext, staged?: Workbench): Promise<void> {
        const snapshot = structuredClone(staged ?? w), destination = store, expectedEpoch = epoch;
        const pending = saveTail.then(async () => {
            if (expectedEpoch !== epoch || !destination)
                throw new Error("Research session changed; refusing a stale write");
            parseWorkbench(snapshot);
            const key = await destination.put(snapshot);
            if (expectedEpoch !== epoch)
                throw new Error("Research session changed during checkpoint");
            pi.appendEntry(WORKBENCH_TYPE_V2, { version: 2, hash: key });
            // Publish a staged command only once its validated checkpoint is on this branch.
            if (staged) w = snapshot;
            lastCheckpoint = join(destination.root, "objects", `${key}.json`);
            const sm = ctx.sessionManager as { getSessionId?: () => string; getSessionFile?: () => string | undefined };
            const sessionId = sm.getSessionId?.() ?? "session";
            await destination.recordSessionHead({
                sessionId,
                hash: key,
                target: snapshot.proof?.problem ?? snapshot.discovery?.dataset.description ?? null,
                phase: snapshot.proof?.phase ?? snapshot.discovery?.status ?? "idle",
                updatedAt: new Date().toISOString(),
            }).catch(() => { });
            const sessionFile = sm.getSessionFile?.();
            if (sessionFile && !warnedUnflushed) {
                const exists = await lstat(sessionFile).then(() => true, () => false);
                if (!exists) {
                    warnedUnflushed = true;
                    ctx.ui.notify("Note: Pi has not flushed this session file to disk yet (Pi writes session files after the first assistant chat reply). Your checkpoints are backed up in .pi/math/sessions.json; use /math sessions and /math restore <hash> if needed.", "warning");
                }
            }
            status(ctx);
        });
        saveTail = pending.catch(() => { });
        await pending;
    }
    async function exclusive<T>(ctx: ExtensionContext, work: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
        if (running)
            throw new Error("Research is already running; use /math cancel first");
        if (!ctx.isProjectTrusted())
            throw new Error("Trust this project in Pi before starting research work");
        controller = new AbortController();
        const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
        // Install the busy marker before any worker or disk await.
        const job = Promise.resolve().then(async () => { await load(ctx); if (combined.aborted)
            throw new Error("Research cancelled"); return work(combined); });
        running = job;
        status(ctx);
        try {
            return await job;
        }
        finally {
            running = null;
            activeProgress = null;
            controller = null;
            await saveTail;
            status(ctx);
        }
    }
    async function stop() { controller?.abort(); if (running)
        await running.catch(() => { }); if (loading)
        await loading.catch(() => { }); await saveTail; }
    function result(text = summary(w)) { return { content: [{ type: "text" as const, text: text.length > 12000 ? text.slice(0, 12000) + `\n[Truncated. Full state: ${lastCheckpoint ?? "use /math export"}]` : text }], details: { checkpoint: lastCheckpoint } }; }
    function broker(ctx: ExtensionContext, signal: AbortSignal) {
        const cfg = w.proof?.config ?? w.settings.inference;
        return new Broker(new PiWorker(ctx, cfg), cfg, async (record) => { w.audit.push(await store!.put(record)); await save(ctx); }, signal, (info) => {
            const phase = info.phase === "answer" ? "answer started"
                : info.phase === "repetition" ? "possible reasoning repetition"
                : info.phase === "answer-repetition" ? "possible answer repetition" : "generating";
            const timing = info.elapsedMs === undefined ? "" : ` · ${phase} at ${Math.round(info.elapsedMs)} ms`;
            activeProgress = info.done ? null : `${info.role} (${info.call}/${info.maxCalls})${timing}`;
            status(ctx);
        });
    }
    async function replaceProof(ctx: ExtensionContext, problem: string, assumptions: string[] = []) {
        if (w.proof)
            w.pastRuns.push(await store!.put(w.proof));
        // Clear proof-scoped alignment records so stale entries from the previous theorem never carry over; keep theory.* alignments.
        for (const key of Object.keys(w.alignments))
            if (!key.startsWith("theory."))
                delete w.alignments[key];
        w.proof = newResearch(problem, assumptions, w.settings.inference);
        await save(ctx);
    }
    async function proofWork(ctx: ExtensionContext, signal: AbortSignal, all: boolean) {
        if (!w.proof)
            throw new Error("Start a proof project first");
        const activeEntries = await loadActiveTheory(store!, w);
        for (const entry of activeEntries)
            await recordTheoryReuse(store!, w, entry.id, { kind: "cited", runId: w.proof.id });
        const calls = broker(ctx, signal), runner = new StageRunner(calls, calls.config, async (artifact) => { w.artifacts.push(await store!.put(artifact)); await save(ctx); });
        const engine = new ProofEngine(w.proof, runner, () => save(ctx), activeEntries.map(compactTheoryEntry));
        try {
            if (all)
                await engine.run();
            else
                await engine.step();
        }
        finally {
            ctx.ui.notify(usageMessage("Research", calls), "info");
        }
    }
    const writeExport = (path: string, text: string) => withFileMutationQueue(path, () => writeFile(path, text, { flag: "wx", mode: 0o600 }));
    async function example(signal: AbortSignal) {
        const demo = emptyWorkbench();
        demo.settings.discoveryPolicy = "symbolic";
        const data = JSON.parse(await readFile(new URL("../examples/euler-data.json", import.meta.url), "utf8"));
        const d = newDiscovery(data, demo.settings.discoveryRounds);
        demo.discovery = d;
        const engine = new DiscoveryEngine(d, new HeuristicPolicy(), new AlgebraProver(), signal);
        while (d.status === "active") await engine.step();
        const dir = await exportWorkbench(store!, demo, writeExport);
        show([
            "Offline Euler search. Your current proof, discovery and settings are unchanged.",
            "Given " + d.dataset.premises.map(formatExpr).join(" and ") + ".",
            ...d.rounds.map(r => {
                const counterexamples = r.evidence.counterexamples;
                let note: string = r.proof.outcome;
                if (counterexamples.length)
                    note = "Counterexamples include " + counterexamples.slice(0, 3).join(", ");
                else if (r.evidence.reasons.includes("irrelevant-antecedent"))
                    note += ", but the conclusion already follows without the condition. Search continues.";
                else if (!r.evidence.nondegenerate)
                    note += " and filtered out (" + r.evidence.reasons.join(", ") + ")";
                return `Round ${r.index + 1} • ${formatExpr(r.conjecture)} — ${note}`;
            }),
            "A certificate checks the algebra under the supplied premises. An implication also assumes its left side.",
            `Read the steps in ${join(dir, "research.md")}`,
            ...d.rounds.filter(r => r.proof.certificate).map(r => `Round ${r.index + 1} certificate • ${join(dir, "certificate-round-" + (r.index + 1) + ".json")}`),
        ].join("\n"));
    }
    function prover() { return w.settings.lean ? new LeanProver(resolve(store!.cwd, w.settings.lean.project), w.settings.lean.timeoutMs) : new AlgebraProver(); }
    async function discover(ctx: ExtensionContext, signal: AbortSignal, all: boolean) {
        if (!w.discovery)
            throw new Error("Load a discovery dataset first");
        const calls = broker(ctx, signal), policy = w.settings.discoveryPolicy === "symbolic" ? new HeuristicPolicy() : new ModelPolicy(calls);
        const engine = new DiscoveryEngine(w.discovery, policy, prover(), signal);
        do {
            await engine.step();
            if (w.discovery.definitions.length)
                await syncDiscoveryDefinitions(store!, w, w.discovery.definitions, w.discovery.id, hash(w.discovery.rounds.at(-1) ?? w.discovery.id));
            await save(ctx);
        } while (all && w.discovery.status === "active");
    }
    async function importDataset(ctx: ExtensionContext, path: string) {
        if (w.discovery)
            w.pastRuns.push(await store!.put(w.discovery));
        w.discovery = newDiscovery(parseDataset(await readProjectJson(ctx.cwd, path)), w.settings.discoveryRounds);
        await save(ctx);
    }
    async function check(ctx: ExtensionContext, signal: AbortSignal, expression: string) {
        if (!w.discovery)
            throw new Error("Load a dataset to define the features and premises");
        const d = w.discovery.dataset, defs = w.discovery.activeDefinitions ?? {}, expr = parseExpr(JSON.parse(expression), d.features, defs), empirical = assess(expr, d, defs), proof = await prover().prove(expr, d.premises, signal, defs);
        checkedFeedback(expr, d.premises, proof, defs);
        if (proof.rho === 1 && empirical.counterexamples.length)
            throw new Error("Certificate contradicts exact examples; stop and inspect the environment");
        const evidence = { expression: expr, premises: d.premises, definitions: defs, empirical, proof };
        const key = await store!.put(evidence);
        w.evidence.push(key);
        await save(ctx);
        return result(JSON.stringify({ ...evidence, evidenceFile: join(store!.root, "objects", key + ".json") }, null, 2));
    }
    pi.registerTool({ name: "math_research", label: "Math research", description: "Maintain a bounded mathematical proof workflow. Returns status and checkpoint path; output above 12,000 characters is truncated. Approval is human-only via /math.", promptSnippet: "Explore, plan, construct and review a mathematical argument",
        parameters: Type.Object({ action: StringEnum(["start", "status", "step", "run"]), problem: Type.Optional(Type.String({ maxLength: 60000 })), assumptions: Type.Optional(Type.Array(Type.String({ maxLength: 8000 }), { maxItems: 100 })) }),
        async execute(_id, args, signal, _update, ctx) {
            if (args.action === "status") {
                await load(ctx);
                return result();
            }
            return exclusive(ctx, async (combined) => {
                if (args.action === "start") {
                    if (w.proof)
                        throw new Error("A proof project already exists; use /math start to retain it and start another");
                    if (!args.problem)
                        throw new Error("A problem is required");
                    await replaceProof(ctx, args.problem, args.assumptions ?? []);
                }
                else
                    await proofWork(ctx, combined, args.action === "run");
                return result();
            }, signal);
        } });
    pi.registerTool({ name: "math_discover", label: "Math discovery", description: "Discover conjectures through weighted data, feature spotters, scaffolding, skepticism and independent proof feedback. JSON datasets must be inside the project. Output limit: 12,000 characters.", promptSnippet: "Explore conjectures and concepts from an explicit mathematical dataset",
        parameters: Type.Object({ action: StringEnum(["import", "status", "step", "run"]), path: Type.Optional(Type.String()) }),
        async execute(_id, args, signal, _update, ctx) {
            if (args.action === "status") {
                await load(ctx);
                return result();
            }
            return exclusive(ctx, async (combined) => { if (args.action === "import") {
                if (w.discovery)
                    throw new Error("Use /math dataset to replace an existing environment");
                await importDataset(ctx, args.path ?? "");
            }
            else
                await discover(ctx, combined, args.action === "run"); return result(); }, signal);
        } });
    pi.registerTool({ name: "math_check", label: "Math check", description: "Exactly evaluate an integer AST and run the configured certificate prover against the current dataset's premises. expression is a JSON AST, never executable code. Unknown is not false. Output limit: 12,000 characters.", promptSnippet: "Execute a mathematical check with evidence bound to the exact statement",
        parameters: Type.Object({ expression: Type.String({ maxLength: 60000 }) }),
        async execute(_id, args, signal, _update, ctx) { return exclusive(ctx, combined => check(ctx, combined, args.expression), signal); } });
    pi.registerTool({ name: "math_note", label: "Math knowledge", description: "Preserve a sourced lemma, failed approach, reference or observation with hypotheses and caveats. Entries are recorded as unverified; this tool cannot certify a claim.", promptSnippet: "Record reusable research knowledge with provenance",
        parameters: Type.Object({ kind: StringEnum(["lemma", "failure", "reference", "observation"]), statement: Type.String({ maxLength: 60000 }), hypotheses: Type.Array(Type.String()), sources: Type.Array(Type.String(), { minItems: 1 }), caveats: Type.Array(Type.String()) }),
        async execute(_id, args, signal, _update, ctx) { return exclusive(ctx, async () => { if (!w.proof)
            throw new Error("Start a proof project first"); addKnowledge(w.proof, KnowledgeSchema.parse({ ...args, id: `k-${randomUUID()}`, status: "unverified" })); await save(ctx); return result(); }, signal); } });
    pi.registerCommand("math", { description: "Human-guided mathematical research; /math help for commands", handler: async (args, ctx) => {
            const [command = "help", ...pieces] = args.trim().split(/\s+/), rest = pieces.join(" ");
            try {
                if (command === "help" || !command) {
                    show(HELP);
                    return;
                }
                if (command === "cancel") {
                    await stop();
                    show("Research cancelled; completed checkpoints are retained.");
                    return;
                }
                if (command === "status") {
                    await load(ctx);
                    let text = await summaryWithTheory();
                    if (!w.proof && !w.discovery && store) {
                        const heads = await store.listSessionHeads().catch(() => []);
                        if (heads.length)
                            text += `\nTip: ${heads.length} recoverable checkpoint(s) exist in .pi/math/ (latest: ${heads[0]!.hash.slice(0, 10)} [${heads[0]!.phase}]). Run /math sessions or /math restore ${heads[0]!.hash.slice(0, 10)}.`;
                    }
                    show(text);
                    return;
                }
                if (command === "show") {
                    await load(ctx);
                    show(formatShow(w, pieces[0], pieces[1]));
                    return;
                }
                if (command === "config" && !rest) {
                    await load(ctx);
                    show(JSON.stringify(w.settings, null, 2));
                    return;
                }
                if (command === "doctor" && !pieces.includes("--probe")) {
                    if (pieces.some(f => f !== "--json"))
                        throw new Error("Use /math doctor [--probe] [--json]");
                    await load(ctx);
                    const cfg = w.proof?.config ?? w.settings.inference;
                    const report = doctor(ctx, cfg);
                    show(pieces.includes("--json") ? JSON.stringify(report, null, 2) : doctorMessage(report));
                    return;
                }
                if (command === "setup" && (!rest || !pieces.includes("--apply"))) {
                    await load(ctx);
                    const parentModel = selectedParentModel(ctx);
                    const parentLabel = parentModel ? `${parentModel.provider}/${parentModel.id}` : null;
                    if (!rest) {
                        show(presetMenu(parentLabel));
                        return;
                    }
                    const [id, ...flags] = pieces;
                    if (flags.some(f => f !== "--apply"))
                        throw new Error("Use /math setup <preset|current-model> [--apply]");
                    if (id === "current-model") {
                        if (!parentModel || !ctx.modelRegistry.find(parentModel.provider, parentModel.id))
                            throw new Error("No valid Pi model is currently selected. Select one with /model first, or choose a preset from /math setup.");
                        const local = Boolean(parentModel.baseUrl && isLoopback(parentModel.baseUrl));
                        const concurrency = local ? 1 : Math.min(w.settings.inference.concurrency, 2);
                        show(`Preview: Current Pi model (${parentModel.provider}/${parentModel.id})\nTree: [1] with 1 reviewer (2 calls/stage); localOnly=${local}; concurrency=${concurrency}.\nNo changes made. Apply with: /math setup current-model --apply`);
                        return;
                    }
                    const preview = await setupPreset(id!, false);
                    show(setupMessage(preview));
                    return;
                }
                if (command === "object" && (!pieces.length || pieces[0] === "list")) {
                    await load(ctx);
                    if (!w.proof)
                        throw new Error("Start a proof project first");
                    const all = collectAllObjections(w.proof);
                    show(all.length ? all.map(({ location, objection: o }) => `- (${location}) [${o.severity}/${o.scope}] ${o.id}: ${o.claim} — ${o.reason}${o.humanDisposition ? ` [HUMAN ${o.humanDisposition.kind.toUpperCase()}]` : ""}`).join("\n") : "No open objections recorded.");
                    return;
                }
                if (command === "audit" && (!pieces.length || pieces[0] === "cone")) {
                    await load(ctx);
                    const entries = await loadAllTheory(store!, w);
                    const cone = extractReviewCone(w, entries, { targetId: pieces[1] });
                    show(formatReviewCone(cone));
                    return;
                }
                if (command === "theory" && (!pieces.length || pieces[0] === "list" || pieces[0] === "show")) {
                    await load(ctx);
                    const sub = pieces[0] ?? "list";
                    if (sub === "list") {
                        show(formatTheoryList(await loadAllTheory(store!, w), w.activeTheory));
                        return;
                    }
                    if (!pieces[1])
                        throw new Error("Use /math theory show <id>");
                    const entry = await loadTheoryEntry(store!, w, pieces[1]);
                    show(formatTheoryEntry(entry, w.activeTheory.includes(entry.id)));
                    return;
                }
                if (command === "runs") {
                    await load(ctx);
                    if (!w.pastRuns.length) {
                        show("No archived past runs in this session. Starting a new theorem with /math start archives the previous run here.");
                        return;
                    }
                    const clip = (s: string, max = 110) => {
                        const clean = s.replace(/\s+/g, " ").trim();
                        if (clean.length <= max) return clean;
                        const cut = clean.slice(0, max - 1);
                        const sp = cut.lastIndexOf(" ");
                        return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`;
                    };
                    const rows = await Promise.all(w.pastRuns.map(async (h, i) => {
                        try {
                            const raw = await store!.get(h) as Record<string, unknown>;
                            if (typeof raw?.problem === "string") {
                                const phase = typeof raw.phase === "string" ? raw.phase : "unknown";
                                return `${i + 1}. ${h.slice(0, 10)} [proof; ${phase}]: ${clip(raw.problem, 110)}`;
                            }
                            const desc = (raw?.dataset as { description?: string } | undefined)?.description ?? "Discovery run";
                            const st = typeof raw?.status === "string" ? raw.status : "unknown";
                            return `${i + 1}. ${h.slice(0, 10)} [discovery; ${st}]: ${clip(desc, 110)}`;
                        }
                        catch {
                            return `${i + 1}. ${h.slice(0, 10)} [unreadable object]`;
                        }
                    }));
                    show(`Archived past runs (${w.pastRuns.length}):\n${rows.join("\n")}\nUse /math abstract unify current <hash> to unify the current theorem with a past run.`);
                    return;
                }
                if (command === "sessions") {
                    await load(ctx);
                    const heads = await store!.listSessionHeads();
                    if (!heads.length) {
                        show("No saved pi-math sessions found in .pi/math/sessions.json.");
                        return;
                    }
                    const clip = (s: string, max = 100) => {
                        const clean = s.replace(/\s+/g, " ").trim();
                        if (clean.length <= max) return clean;
                        const cut = clean.slice(0, max - 1);
                        const sp = cut.lastIndexOf(" ");
                        return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`;
                    };
                    const lines = heads.map((h, i) => `${i + 1}. ${h.hash.slice(0, 10)} [${h.phase}] ${h.updatedAt} (session ${h.sessionId}): ${h.target ? clip(h.target, 100) : "(no active target)"}`);
                    show(`Recoverable project checkpoints (${heads.length}):\n${lines.join("\n")}\nRestore one into this session branch with /math restore <hash>.`);
                    return;
                }
                await exclusive(ctx, async (signal) => {
                    switch (command) {
                        case "example":
                            if (rest) throw new Error("Use /math example with no arguments");
                            await example(signal);
                            return;
                        case "setup": {
                            const parentModel = selectedParentModel(ctx);
                            const parentLabel = parentModel ? `${parentModel.provider}/${parentModel.id}` : null;
                            if (!rest) { show(presetMenu(parentLabel)); return; }
                            const [id, ...flags] = pieces;
                            if (flags.some(f => f !== "--apply")) throw new Error("Use /math setup <preset|current-model> [--apply]");
                            if (id === "current-model") {
                                if (!parentModel || !ctx.modelRegistry.find(parentModel.provider, parentModel.id))
                                    throw new Error("No valid Pi model is currently selected. Select one with /model first, or choose a preset from /math setup.");
                                const local = Boolean(parentModel.baseUrl && isLoopback(parentModel.baseUrl));
                                const nextInference = ConfigSchema.parse({
                                    ...w.settings.inference,
                                    widths: [1],
                                    sampleSize: 1,
                                    reviewers: 1,
                                    concurrency: local ? 1 : Math.min(w.settings.inference.concurrency, 2),
                                    localOnly: local,
                                    models: { default: { provider: parentModel.provider, id: parentModel.id } },
                                    generation: {},
                                });
                                const apply = flags.includes("--apply");
                                if (apply) {
                                    w.settings.inference = nextInference;
                                    if (w.proof) w.proof.config = structuredClone(nextInference);
                                    w.humanEvents.push({ action: "configure-inference", reason: `Configured current Pi model ${parentModel.provider}/${parentModel.id}`, at: new Date().toISOString(), artifactHash: hash(nextInference) });
                                    await store!.saveDefaultSettings(w.settings);
                                    await save(ctx);
                                }
                                show(`${apply ? "Applied" : "Preview"}: Current Pi model (${parentModel.provider}/${parentModel.id})\nTree: [1] with 1 reviewer (2 calls/stage); localOnly=${local}; concurrency=${nextInference.concurrency}.\n`
                                    + (apply ? "Saved in this Pi session and as project defaults (.pi/math/settings.json). Run /math doctor to verify."
                                        : "No changes made. Apply with: /math setup current-model --apply"));
                                return;
                            }
                            const setup = await setupPreset(id!, flags.includes("--apply"), undefined, signal);
                            if (setup.applied) {
                                await ctx.modelRegistry.refresh({ allowNetwork: false, signal });
                                if (ctx.modelRegistry.getError()) throw new Error("The provider file was saved, but Pi could not reload it. Inspect models.json and rerun setup after fixing it.");
                                w.settings.inference = setup.preset.settings.inference;
                                if (w.proof) w.proof.config = structuredClone(w.settings.inference);
                                w.humanEvents.push({ action: "configure-inference", reason: `Applied preset ${setup.preset.id}`, at: new Date().toISOString(), artifactHash: hash(w.settings.inference) });
                                await store!.saveDefaultSettings(w.settings);
                                await save(ctx);
                            }
                            show(setupMessage(setup));
                            return;
                        }
                        case "restore": {
                            const query = pieces[0]?.trim();
                            if (!query)
                                throw new Error("Use /math restore <hash-prefix> (list hashes with /math sessions)");
                            const heads = await store!.listSessionHeads();
                            const objectFiles = await readdir(join(store!.root, "objects")).catch(() => []);
                            const allHashes = [...new Set([
                                ...heads.map(h => h.hash),
                                ...objectFiles.filter(f => /^[a-f0-9]{64}\.json$/.test(f)).map(f => f.slice(0, 64)),
                            ])];
                            const resolvedHash = resolveIdPrefix(allHashes, query, "checkpoint hash");
                            const restored = parseWorkbench(await store!.get(resolvedHash));
                            w = restored;
                            w.humanEvents.push({ action: "restore-checkpoint", reason: `Restored checkpoint ${resolvedHash.slice(0, 12)}`, at: new Date().toISOString(), artifactHash: resolvedHash });
                            await save(ctx);
                            show(`Restored workbench checkpoint ${resolvedHash.slice(0, 12)}.\n${await summaryWithTheory()}`);
                            return;
                        }
                        case "doctor": {
                            if (pieces.some(f => !["--probe", "--json"].includes(f))) throw new Error("Use /math doctor [--probe] [--json]");
                            const cfg = w.proof?.config ?? w.settings.inference;
                            const report = doctor(ctx, cfg);
                            if (pieces.includes("--probe")) {
                                show(PROBE_NOTICE);
                                const tested = await probe(ctx, cfg, signal);
                                show(pieces.includes("--json") ? JSON.stringify({ offline: report, probe: tested }, null, 2)
                                    : `${tested.meaning}\nUsed ${tested.usage.calls} calls and ${tested.usage.reservedOutputTokens} reserved output tokens.\nUse /math start to begin your own question.`);
                            } else show(pieces.includes("--json") ? JSON.stringify(report, null, 2) : doctorMessage(report));
                            return;
                        }
                        case "start":
                            if (!rest)
                                throw new Error("Use /math start <question>");
                            await replaceProof(ctx, rest);
                            break;
                        case "step":
                        case "run":
                            await proofWork(ctx, signal, command === "run");
                            break;
                        case "challenge":
                        case "correct": {
                            if (!w.proof?.plan) throw new Error("Start a proof and approve a plan first");
                            if (!pieces[0]) throw new Error("Supply the section ID from /math show plan");
                            const raw = args.trim().replace(/^\S+\s+\S+\s*/, "");
                            const ids = w.proof.plan.sections.map(s => s.id);
                            if (command === "correct" && w.proof.correction && ["--discard", "--show"].includes(raw))
                                ids.push(w.proof.correction.section);
                            const id = resolveIdPrefix([...new Set(ids)], pieces[0], "section");
                            if (command === "challenge") {
                                const file = /^--file\s+(@?"[^"]+"|[^\s"]+)$/.exec(raw);
                                if (raw && !file) throw new Error("Use /math challenge <id> [--file @example.json]");
                                const calls = file ? null : broker(ctx, signal);
                                const challenge = await challengeSection(w.proof, id, calls ? { broker: calls } :
                                    { file: JSON.parse(await readProjectText(ctx.cwd, file![1]!)) });
                                const staged = structuredClone(w);
                                const result = recordChallenge(staged.proof!, challenge);
                                staged.evidence.push(await store!.put(result));
                                await save(ctx, staged);
                                const note = "objection" in result
                                    ? "Major objection " + result.objection.id + ". Review how the example applies with /math object list. " +
                                        (staged.proof!.sections[id]!.pinned ? "The draft is pinned." : "Reopened " + result.affected.join(", ") + ".")
                                    : "No proof status changed. A search without a counterexample cannot certify the claim.";
                                show([result.outcome + " — " + result.detail,
                                    ...(result.example ? ["Quoted step — " + result.example.quote, "Proposed connection — " + result.example.explanation] : []),
                                    result.summary, note,
                                    ...(calls ? [usageMessage("Challenge", calls)] : [])].join("\n"));
                                return;
                            }
                            if (raw === "--show") { show(showCorrection(w.proof, id)); return; }
                            if (raw === "--discard" || raw === "--apply") {
                                const staged = structuredClone(w);
                                pendingCorrection(staged.proof!, id);
                                if (raw === "--discard") delete staged.proof!.correction;
                                else applyCorrection(staged.proof!, id);
                                await save(ctx, staged);
                                show((raw === "--discard" ? "Discarded preview for " : "Applied correction to ") + id + ".\n" + await summaryWithTheory());
                                return;
                            }
                            if (!raw || raw.startsWith("--")) throw new Error("Use /math correct <id> <guidance> or --show, --apply, --discard");
                            const calls = broker(ctx, signal);
                            const proposal = await proposeCorrection(w.proof, id, raw, calls);
                            // Copy after inference so both audited calls survive on this branch.
                            const staged = structuredClone(w);
                            staged.artifacts.push(await store!.put(proposal.candidate));
                            staged.proof!.correction = proposal;
                            await save(ctx, staged);
                            show(showCorrection(w.proof!, id) + "\n" + usageMessage("Correction", calls));
                            return;
                        }
                        case "approve":
                            if (!w.proof || !["awaiting-route", "awaiting-plan"].includes(w.proof.phase))
                                throw new Error("No route or plan awaits approval; final acceptance uses /math accept");
                            approve(w.proof, rest || "Approved by human command");
                            await save(ctx);
                            break;
                        case "accept": {
                            if (w.proof?.phase !== "awaiting-acceptance")
                                throw new Error("A complete global review is required before acceptance");
                            const theoryEntries = await loadAllTheory(store!, w);
                            const cone = extractReviewCone(w, theoryEntries);
                            const disputed = cone.coneNodes.filter(n => n.effectiveAlignment === "disputed");
                            if (disputed.length)
                                throw new Error(`Cannot accept while ${disputed.length} review-cone node(s) are explicitly disputed (${disputed.map(n => n.id).join(", ")}). Resolve the dispute and sign off with /math audit align <id> <reason> first.`);
                            approve(w.proof, rest);
                            for (const entryId of w.activeTheory)
                                await recordTheoryReuse(store!, w, entryId, { kind: "accepted", runId: w.proof.id });
                            await save(ctx);
                            break;
                        }
                        case "amend":
                            if (!w.proof)
                                throw new Error("No proof project");
                            amend(w.proof, rest, "Human changed the target");
                            await save(ctx);
                            break;
                        case "reexplore":
                            if (!w.proof)
                                throw new Error("No proof project");
                            reexplore(w.proof, rest);
                            await save(ctx);
                            break;
                        case "retry": {
                            const p = w.proof;
                            if (!p || !canRetrySections(p))
                                throw new Error("Retry applies to blocked local proof work; adjust round limits or re-explore otherwise");
                            humanDecision(p, "retry", rest);
                            for (const s of Object.values(p.sections))
                                if (s.status !== "accepted")
                                    s.attempts = 0;
                            p.phase = "solve";
                            p.failure = null;
                            await save(ctx);
                            break;
                        }
                        case "edit": {
                            if (!w.proof)
                                throw new Error("Start a proof project first");
                            const [sub, ...argsRest] = pieces;
                            if (sub === "steer") {
                                const [sectionId, ...guidanceParts] = argsRest, guidance = guidanceParts.join(" ").trim();
                                if (!sectionId || !guidance)
                                    throw new Error("Use /math edit steer <sectionId> <guidance>");
                                const res = steerSection(w.proof, sectionId, guidance);
                                await save(ctx);
                                const notes = [
                                    res.invalidated.length ? `Invalidated: ${res.invalidated.join(", ")}.` : "",
                                    res.unblocked ? `Reset retries and unblocked section ${sectionId}; phase is now solve.` : "",
                                ].filter(Boolean).join(" ");
                                show(`Recorded steering for section ${sectionId}.${notes ? ` ${notes}` : ""}\n${await summaryWithTheory()}`);
                                return;
                            }
                            if (sub === "plan") {
                                const { filePath, text, forceRebase } = parseEditArgs(args.trim().replace(/^edit\s+plan\b/, ""), "plan");
                                if (!filePath)
                                    throw new Error("Use /math edit plan --file @plan.json [--force-rebase <reason>] (export with /math show plan --json)");
                                const reason = forceRebase ? "Forced rebase. " + text : text || "Human edited proof plan";
                                const parsed = parseLockedEditFile(await readProjectText(ctx.cwd, filePath));
                                if (!parsed.plan)
                                    throw new Error("Plan edit file must contain a top-level 'plan' object (use /math show plan --json for a template)");
                                const res = editPlan(w.proof, parsed.plan, reason, { expectedBaseHash: parsed.baseArtifactHash, forceRebase, problem: parsed.problem, assumptions: parsed.assumptions });
                                await save(ctx);
                                show(`Updated proof plan. Invalidated: ${res.invalidated.join(", ") || "none"}; preserved: ${res.preserved.join(", ") || "none"}; pending: ${res.pending.join(", ") || "none"}.\n${await summaryWithTheory()}`);
                                return;
                            }
                            if (sub === "section") {
                                const [sectionId] = argsRest;
                                if (!sectionId)
                                    throw new Error("Use /math edit section <id> [--file @path] [--pin|--unpin] [--force-rebase <reason>] [<text>]");
                                const raw = args.trim().replace(/^edit\s+section\s+\S+/, "");
                                const { filePath, text, wantPin, wantUnpin, forceRebase } = parseEditArgs(raw, "section");
                                if (!filePath && !text && (wantPin || wantUnpin)) {
                                    togglePinSection(w.proof, sectionId, wantPin, `Human ${wantPin ? "pinned" : "unpinned"} section ${sectionId}`);
                                    await save(ctx);
                                    break;
                                }
                                const file = filePath ? parseLockedEditFile(await readProjectText(ctx.cwd, filePath)) : undefined;
                                if (file && !file.section?.body)
                                    throw new Error("Section edit file contains no section body");
                                const body = file?.section?.body ?? text;
                                if (!body)
                                    throw new Error("Provide inline section text or --file <path>");
                                const reason = filePath ? [`Edited from ${filePath}`, forceRebase ? "Forced rebase." : "", text].filter(Boolean).join(" ") : "Inline human section edit";
                                const res = editSection(w.proof, sectionId, { body, claimedResult: file?.section?.claimedResult, pin: !wantUnpin }, reason, {
                                    expectedBaseHash: file?.baseArtifactHash, forceRebase,
                                    problem: file?.problem, assumptions: file?.assumptions, targetHash: file?.targetHash,
                                });
                                await save(ctx);
                                show(`Updated section ${sectionId}. Invalidated dependents: ${res.invalidated.join(", ") || "none"}; preserved: ${res.preserved.join(", ") || "none"}.\n${await summaryWithTheory()}`);
                                return;
                            }
                            throw new Error("Use /math edit <plan|section <id>|steer <id>> ...");
                        }
                        case "object": {
                            if (!w.proof)
                                throw new Error("Start a proof project first");
                            const [sub = "list", ...argsRest] = pieces;
                            if (sub === "list") {
                                const all = collectAllObjections(w.proof);
                                show(all.length ? all.map(({ location, objection: o }) => `- (${location}) [${o.severity}/${o.scope}] ${o.id}: ${o.claim} — ${o.reason}${o.humanDisposition ? ` [HUMAN ${o.humanDisposition.kind.toUpperCase()}]` : ""}`).join("\n") : "No open objections recorded.");
                                return;
                            }
                            if (sub === "add") {
                                let severity: string | undefined, scope: string | undefined;
                                let sections: string[] = [], bodyTokens: string[] = [];
                                if (argsRest.some(t => t === "--severity" || t === "--scope" || t === "--section")) {
                                    severity = "major";
                                    scope = "artifact";
                                    for (let i = 0; i < argsRest.length; i++) {
                                        const tok = argsRest[i]!;
                                        if (tok === "--severity" && argsRest[i + 1]) { severity = argsRest[++i]; continue; }
                                        if (tok === "--scope" && argsRest[i + 1]) { scope = argsRest[++i]; continue; }
                                        if (tok === "--section" && argsRest[i + 1]) { scope = "section"; sections = [argsRest[++i]!]; continue; }
                                        bodyTokens.push(tok);
                                    }
                                    if (!["minor", "major", "fatal"].includes(severity!) || !["artifact", "target", "strategy", "section"].includes(scope!))
                                        throw new Error("Use /math object add [--severity minor|major|fatal] [--scope artifact|target|strategy|section] [--section <id>] <claim> [:: <reason>]");
                                    if (scope === "section" && !sections.length)
                                        throw new Error("Section-scoped objection requires --section <id>");
                                }
                                else {
                                    const [sev, scp, ...tail] = argsRest;
                                    if (!sev || !["minor", "major", "fatal"].includes(sev) || !scp || !["artifact", "target", "strategy", "section"].includes(scp))
                                        throw new Error("Use /math object add <minor|major|fatal> <artifact|target|strategy|section> [sectionId] <claim> [:: <reason>] (or --section <id> [--severity major] <claim>)");
                                    severity = sev;
                                    scope = scp;
                                    bodyTokens = tail;
                                    if (scope === "section") {
                                        const [secId, ...restTail] = tail;
                                        if (!secId)
                                            throw new Error("Section-scoped objection requires a section ID");
                                        sections = [secId];
                                        bodyTokens = restTail;
                                    }
                                }
                                const rawText = bodyTokens.join(" ").trim();
                                const [claimPart, reasonPart] = rawText.split("::");
                                const claim = (claimPart ?? "").trim(), reason = (reasonPart ?? claimPart ?? "").trim();
                                if (!claim)
                                    throw new Error("Supply an objection claim (and optional :: reason)");
                                const created = addHumanObjection(w.proof, { claim, reason, severity: severity as "minor" | "major" | "fatal", scope: scope as "artifact" | "target" | "strategy" | "section", sections });
                                await save(ctx);
                                show(`Recorded human objection ${created.id}.\n${await summaryWithTheory()}`);
                                return;
                            }
                            if (sub === "respond" || sub === "override") {
                                const [objId, ...argParts] = argsRest, argument = argParts.join(" ").trim();
                                if (!objId || !argument)
                                    throw new Error(`Use /math object ${sub} <objectionId> <argument>`);
                                const updated = disposeObjection(w.proof, objId, argument, sub === "override" ? "override" : "responded");
                                await save(ctx);
                                show(`Recorded non-destructive human ${updated.humanDisposition!.kind} on ${updated.id}.\n${await summaryWithTheory()}`);
                                return;
                            }
                            throw new Error("Use /math object <list|add|respond|override> ...");
                        }
                        case "audit": {
                            const [sub = "cone", targetId, ...tail] = pieces, reason = tail.join(" ").trim();
                            const entries = await loadAllTheory(store!, w);
                            if (sub === "cone") {
                                const cone = extractReviewCone(w, entries, { targetId });
                                show(formatReviewCone(cone));
                                return;
                            }
                            if (sub === "align" || sub === "dispute") {
                                if (!targetId || !reason)
                                    throw new Error(`Use /math audit ${sub} <nodeId> <reason>`);
                                const rec = alignNode(w, entries, targetId, reason, sub === "align" ? "human-aligned" : "disputed");
                                await save(ctx);
                                show(`Recorded ${rec.status} on ${rec.targetId} (hash ${rec.contentHash.slice(0, 12)}).\n${formatReviewCone(extractReviewCone(w, entries))}`);
                                return;
                            }
                            throw new Error("Use /math audit [cone [id]|align <id> <reason>|dispute <id> <reason>]");
                        }
                        case "dataset":
                            await importDataset(ctx, rest);
                            break;
                        case "discover": {
                            const [sub, arg1, ...reasonParts] = pieces;
                            if (sub === "policy") {
                                if (arg1 !== "symbolic" && arg1 !== "model")
                                    throw new Error("Use /math discover policy <symbolic|model>");
                                w.settings.discoveryPolicy = arg1;
                                await store!.saveDefaultSettings(w.settings);
                                await save(ctx);
                                show(`Set discovery policy to ${arg1} (preserved inference settings: widths=[${w.settings.inference.widths.join(", ")}], localOnly=${w.settings.inference.localOnly}); saved as project defaults.\n${await summaryWithTheory()}`);
                                return;
                            }
                            if (sub === "promote-def") {
                                if (!w.discovery) throw new Error("Load a discovery dataset first");
                                const reason = reasonParts.join(" ").trim();
                                if (!arg1 || !reason) throw new Error("Use /math discover promote-def <name> <reason>");
                                const found = [...w.discovery.definitions].reverse().find(d => d.name === arg1);
                                if (!found) throw new Error(`No proposed discovery definition named ${arg1}`);
                                promoteDiscoveryDefinition(w.discovery, found.name, found.expression);
                                w.humanEvents.push({ action: "promote-discovery-def", reason: `${arg1}: ${reason}`, at: new Date().toISOString(), artifactHash: hash(found) });
                                await save(ctx);
                                break;
                            }
                            await discover(ctx, signal, rest === "run");
                            break;
                        }
                        case "use-conjecture": {
                            const d = w.discovery, last = d?.rounds.at(-1);
                            if (!d || !last)
                                throw new Error("No discovery conjecture");
                            const defList = Object.entries(d.activeDefinitions ?? {}).map(([name, expr]) => `${name} := ${formatExpr(expr)}`);
                            const defPrefix = defList.length ? ` with definitions ${defList.join("; ")}` : "";
                            const roundPremises = last.premises.map(formatExpr);
                            await replaceProof(ctx, `For integer features ${d.dataset.features.join(", ")}${defPrefix}, establish ${formatExpr(last.conjecture)}`, roundPremises);
                            if (last.mechanism && w.proof) {
                                addKnowledge(w.proof, KnowledgeSchema.parse({
                                    id: `k-mech-${randomUUID().slice(0, 8)}`,
                                    kind: "observation",
                                    statement: `Proposed ${last.mechanism.kind} mechanism: ${last.mechanism.explanation} (falsification regime: ${last.mechanism.falsificationRegime})`,
                                    hypotheses: roundPremises,
                                    status: "unverified",
                                    sources: [`discovery:${d.id}:round-${last.index + 1}`],
                                    caveats: ["Carried over from discovery mechanism hypothesis; requires independent proof."],
                                }));
                                await save(ctx);
                            }
                            break;
                        }
                        case "premise": {
                            const d = w.discovery, last = d?.rounds.at(-1);
                            if (!d || !last || last.proof.rho !== 1)
                                throw new Error("Only a machine-checked last conjecture can be promoted");
                            if (!rest)
                                throw new Error("Explain why this should become background knowledge");
                            const defs = d.activeDefinitions ?? {};
                            checkedFeedback(last.conjecture, last.premises, last.proof, defs);
                            if (d.dataset.premises.some(p => canonical(p, defs) === canonical(last.conjecture, defs)))
                                throw new Error("Already a premise");
                            const premise = expandDefinitions(last.conjecture, defs);
                            const dataset = parseDataset({ ...d.dataset, premises: [...d.dataset.premises, premise] });
                            const event = { action: "promote-premise", reason: rest, at: new Date().toISOString(), artifactHash: hash(last) };
                            await save(ctx, { ...w, discovery: { ...d, dataset, status: "active" }, humanEvents: [...w.humanEvents, event] });
                            break;
                        }
                        case "theory": {
                            const [sub = "list", targetId, ...tail] = pieces, detail = tail.join(" ").trim();
                            if (sub === "list") {
                                show(formatTheoryList(await loadAllTheory(store!, w), w.activeTheory));
                                return;
                            }
                            if (sub === "show") {
                                if (!targetId) throw new Error("Use /math theory show <id>");
                                const entry = await loadTheoryEntry(store!, w, targetId);
                                show(formatTheoryEntry(entry, w.activeTheory.includes(entry.id)));
                                return;
                            }
                            if (sub === "add") {
                                if (!targetId) throw new Error('Use /math theory add <JSON path> (required keys: id, kind, title, statement, hypotheses, sources; definitions/abstractions/interfaces also need witnesses and nonExamples)');
                                const raw = await readProjectJson(ctx.cwd, [targetId, ...tail].join(" ")) as Record<string, unknown>;
                                const now = new Date().toISOString();
                                const entry = TheoryEntrySchema.parse({
                                    version: 1,
                                    witnesses: [],
                                    nonExamples: [],
                                    instantiations: [],
                                    evidenceClass: "proposed",
                                    status: "candidate",
                                    derivedFrom: [],
                                    dependsOn: [],
                                    caveats: [],
                                    ...raw,
                                    reuse: emptyReuse(),
                                    createdAt: now,
                                    updatedAt: now,
                                });
                                const staged = { ...w, theory: { ...w.theory }, humanEvents: [...w.humanEvents] };
                                const key = await addTheoryCandidate(store!, staged, entry);
                                staged.humanEvents.push({ action: "add-theory", reason: `Added candidate ${entry.id}`, at: now, artifactHash: key });
                                await save(ctx, staged);
                                show(formatTheoryEntry(entry, false));
                                return;
                            }
                            if (sub === "promote") {
                                const wantPin = tail.includes("--pin");
                                const reason = tail.filter(t => t !== "--pin").join(" ").trim();
                                if (!targetId || !reason) throw new Error("Use /math theory promote <id> [--pin] <reason>");
                                const { entry } = await promoteTheoryEntry(store!, w, targetId, reason);
                                if (wantPin) {
                                    const cfg = w.proof?.config ?? w.settings.inference;
                                    await pinTheoryEntry(store!, w, entry.id, maxActiveTheoryFor(cfg));
                                }
                                await save(ctx);
                                show(formatTheoryEntry(entry, w.activeTheory.includes(entry.id)));
                                return;
                            }
                            if (sub === "pin") {
                                if (!targetId) throw new Error("Use /math theory pin <id>");
                                const cfg = w.proof?.config ?? w.settings.inference;
                                const entry = await pinTheoryEntry(store!, w, targetId, maxActiveTheoryFor(cfg));
                                await save(ctx);
                                show(formatTheoryEntry(entry, true));
                                return;
                            }
                            if (sub === "unpin") {
                                if (!targetId) throw new Error("Use /math theory unpin <id>");
                                const resolvedId = w.activeTheory.includes(targetId)
                                    ? targetId
                                    : (() => { try { return resolveTheoryId(w, targetId); } catch { return targetId; } })();
                                if (!unpinTheoryEntry(w, resolvedId))
                                    throw new Error(`Theory entry ${resolvedId} is not currently pinned`);
                                await save(ctx);
                                show(`Unpinned ${resolvedId} from active working set.`);
                                return;
                            }
                            if (sub === "deprecate") {
                                if (!targetId || !detail) throw new Error("Use /math theory deprecate <id> <reason>");
                                const { entry } = await deprecateTheoryEntry(store!, w, targetId, detail);
                                await save(ctx);
                                show(formatTheoryEntry(entry, false));
                                return;
                            }
                            throw new Error("Use /math theory [list|show|add|promote|pin|unpin|deprecate]");
                        }
                        case "abstract": {
                            const [sub, ...restRefs] = pieces;
                            if (sub !== "unify" && !w.proof)
                                throw new Error("Start and develop a proof project first");
                            const calls = broker(ctx, signal);
                            const onArtifact = async (artifact: unknown) => { w.artifacts.push(await store!.put(artifact)); await save(ctx); };
                            try {
                                if (sub === "generalize") {
                                    const bundle = await generalizeProof(w.proof!, calls, { onArtifact });
                                    const res = await recordGeneralizationInWorkbench(store!, w, w.proof!, bundle);
                                    await save(ctx);
                                    show(formatGeneralizationSummary(bundle, res.createdIds));
                                    return;
                                }
                                if (sub === "refactor") {
                                    const bundle = await refactorProof(w.proof!, calls, { onArtifact });
                                    const res = await recordRefactorInWorkbench(store!, w, w.proof!, bundle);
                                    await save(ctx);
                                    show(formatRefactorSummary(bundle, res.createdIds));
                                    return;
                                }
                                if (sub === "unify") {
                                    const skeletons = await resolveUnificationTargets(store!, w, restRefs);
                                    const theoryEntries = await loadAllTheory(store!, w);
                                    const { bundle } = await unifyArtifacts(skeletons, calls, { theoryEntries, onArtifact });
                                    const res = await recordUnificationInWorkbench(store!, w, skeletons, bundle);
                                    await save(ctx);
                                    show(formatUnificationSummary(bundle, res.createdIds));
                                    return;
                                }
                            }
                            finally {
                                ctx.ui.notify(usageMessage("Abstraction work", calls), "info");
                            }
                            throw new Error("Use /math abstract <generalize|refactor|unify <ref1> <ref2> ...>");
                        }
                        case "config": {
                            if (!rest) {
                                show(JSON.stringify(w.settings, null, 2));
                                return;
                            }
                            const wantReplace = pieces.includes("--replace");
                            const pathArg = pieces.filter(t => t !== "--replace").join(" ").trim();
                            if (!pathArg)
                                throw new Error("Use /math config [JSON path [--replace]]");
                            const raw = await readProjectJson(ctx.cwd, pathArg);
                            const prevLocalOnly = w.settings.inference.localOnly;
                            const isObj = raw !== null && typeof raw === "object" && !Array.isArray(raw);
                            const preservedInference = !wantReplace && isObj && !Object.hasOwn(raw, "inference");
                            const candidate = preservedInference
                                ? { ...(raw as Record<string, unknown>), inference: structuredClone(w.settings.inference) }
                                : raw;
                            w.settings = SettingsSchema.parse(candidate);
                            if (w.proof)
                                w.proof.config = structuredClone(w.settings.inference);
                            await store!.saveDefaultSettings(w.settings);
                            await save(ctx);
                            if (prevLocalOnly && !w.settings.inference.localOnly)
                                ctx.ui.notify("Warning: loaded config disabled localOnly (was true, now false).", "warning");
                            const preserveNote = preservedInference ? "; preserved existing inference settings (pass --replace to reset)" : "";
                            show(`Loaded settings from ${pathArg} (discoveryPolicy=${w.settings.discoveryPolicy}, widths=[${w.settings.inference.widths.join(", ")}], localOnly=${w.settings.inference.localOnly}${preserveNote}); saved as project defaults.\n${await summaryWithTheory()}`);
                            return;
                        }
                        case "profile":
                            if (!["single", "compact", "paper"].includes(rest))
                                throw new Error("Profiles: single, compact, or paper");
                            w.settings.inference = ConfigSchema.parse({
                                ...w.settings.inference,
                                widths: rest === "paper" ? [16, 8, 5, 1] : rest === "compact" ? [4, 2, 1] : [1],
                                sampleSize: rest === "paper" ? 5 : rest === "compact" ? 3 : 1,
                                ...(rest === "single" ? { reviewers: 1 } : {}),
                            });
                            if (w.proof)
                                w.proof.config = structuredClone(w.settings.inference);
                            await store!.saveDefaultSettings(w.settings);
                            await save(ctx);
                            show(`Switched inference profile to ${rest} (widths=[${w.settings.inference.widths.join(", ")}], reviewers=${w.settings.inference.reviewers}); saved as project defaults.\n${await summaryWithTheory()}`);
                            return;
                        case "export": {
                            if (pieces.some(f => !["--blueprint", "--card"].includes(f)))
                                throw new Error("Use /math export [--blueprint] [--card]");
                            const wantBlueprint = pieces.includes("--blueprint"), wantCard = pieces.includes("--card");
                            const dir = await exportWorkbench(store!, w, writeExport, { blueprint: wantBlueprint, card: wantCard });
                            const highlights = [
                                ...(wantBlueprint ? [join(dir, "blueprint.md")] : []),
                                ...(wantCard ? [join(dir, "collaboration-card.md")] : []),
                            ];
                            show(highlights.length ? `Exported ${highlights.join(" and ")} (full research dossier in ${dir})` : `Research dossier exported to ${dir}`);
                            return;
                        }
                        default: throw new Error(`Unknown command ${command}. Use /math help.`);
                    }
                    show(await summaryWithTheory());
                });
            }
            catch (error) {
                const message = error instanceof z.ZodError ? formatZodError(error) : error instanceof Error ? error.message : String(error);
                ctx.ui.notify(message, "error");
            }
        } });
    pi.on("session_start", async (_event, ctx) => { loaded = false; lastStatusText = null; warnedUnflushed = false; await load(ctx); });
    pi.on("session_before_switch", async () => { await stop(); epoch++; });
    pi.on("session_before_fork", async () => { await stop(); epoch++; });
    pi.on("session_before_tree", async () => { await stop(); epoch++; });
    pi.on("session_tree", async (_event, ctx) => { loaded = false; lastStatusText = null; warnedUnflushed = false; await load(ctx); });
    pi.on("session_shutdown", async () => { await stop(); epoch++; });
    pi.on("before_agent_start", async (_event, ctx) => {
        await load(ctx);
        if (!w.proof && !w.discovery)
            return;
        return { message: { customType: "pi-math-context", display: false, content: `Current branch research state:\n${summary(w).slice(0, 9000)}\nUse math tools for research transitions. Route/plan approvals, target changes, premise promotion and final human acceptance require explicit /math commands. Distinguish model review, empirical checks, exact certificates and human judgments. Full checkpoint: ${lastCheckpoint ?? "available through /math export"}` } };
    });
}
