import { randomUUID } from "node:crypto";
import { checkExample, exampleInstruction, witnessObjection } from "./counterexample.ts";
import { z } from "zod";
import { StateSchema, ConfigSchema, StrategySchema, GateSchema, PlanSchema, sectionSchemaFor, VerificationSchema, RevisionSchema, KnowledgeSchema, captureMotivationFor, formatZodError, serious, type Section, type ResearchState, type Objection, type Config, type Knowledge, type ProofPlan, } from "./schema.ts";
import { validatePlan, emptyProgress, frontier, reviseGraph } from "./graph.ts";
import { StageRunner } from "./tree.ts";
import { throwIfAborted } from "./inference.ts";
import { hash } from "./store.ts";
import { PROMPTS } from "./prompts.ts";
import type { CompactTheoryEntry } from "./theory.ts";
export function newResearch(problem: string, assumptions: string[] = [], config: Partial<Config> = {}): ResearchState {
    return StateSchema.parse({ version: 1, id: randomUUID(), revision: 0, createdAt: new Date().toISOString(), problem, assumptions,
        phase: "explore", round: 0, config: ConfigSchema.parse(config), strategy: null, gate: null, plan: null, sections: {}, verification: null,
        knowledge: [], archives: [], decisions: [], failure: null });
}
function sameAssumptions(actual: string[], expected: string[]): boolean {
    return JSON.stringify([...actual].sort()) === JSON.stringify([...expected].sort());
}
export function validateSection(value: Section, assumptions: string[], dependencies: string[]) {
    if (value.usedDependencies.some(d => !dependencies.includes(d)))
        throw new Error("Section used an undeclared dependency");
    if (!sameAssumptions(value.assumptions, assumptions))
        throw new Error("Section changed the hypotheses");
}
/** Collect every objection currently attached across strategy, gate, sections (including pending human objections), and global verification. */
export function collectAllObjections(state: ResearchState): { location: string; objection: Objection }[] {
    const out: { location: string; objection: Objection }[] = [];
    const seen = new Set<string>();
    const push = (location: string, objection: Objection) => {
        const key = `${location}:${objection.id}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ location, objection });
    };
    for (const o of state.strategy?.objections ?? [])
        push("strategy", o);
    for (const o of state.gate?.objections ?? [])
        push("gate", o);
    for (const [id, p] of Object.entries(state.sections)) {
        for (const o of p.pendingObjections ?? [])
            push(`section:${id}`, o);
        for (const o of p.candidate?.objections ?? [])
            push(`section:${id}`, o);
    }
    for (const o of state.pendingReviewObjections ?? [])
        push("verify", o);
    for (const o of state.verification?.objections ?? [])
        push("verify", o);
    return out;
}

export function routeObligations(state: ResearchState) {
    return (["strategy", "gate"] as const).flatMap(source =>
        (state[source]?.value.obligations ?? []).map(obligation => ({ ...obligation, source })));
}
/** Use a single readiness check for both the phase transition and its explanation. */
export function routeBlockers(state: ResearchState): string[] {
    const blockers: string[] = [];
    if (!state.strategy) blockers.push("missing strategy");
    if (!state.gate) blockers.push("gate assessment pending");
    else {
        const g = state.gate.value;
        if (g.decision !== "ready" && g.decision !== "with-obligations") blockers.push(`gate decision "${g.decision}"`);
        if (!g.stableArchitecture) blockers.push("unstable proof architecture");
    }
    for (const source of ["strategy", "gate"] as const) {
        for (const o of state[source]?.objections ?? [])
            if (serious([o])) blockers.push(`${source} ${o.severity} objection ${o.id}`);
    }
    for (const o of routeObligations(state))
        if (o.severity !== "minor") blockers.push(`${o.source} ${o.severity} obligation ${o.id}`);
    return blockers;
}
export function obligationIds(state: ResearchState): string[] {
    return [...new Set(routeObligations(state).map(o => o.id))];
}
const ROUND_LIMIT = "Exploration round limit reached";
export function canRetrySections(state: ResearchState): boolean {
    return state.phase === "blocked" && state.plan !== null && state.failure !== ROUND_LIMIT;
}
export function nextPlanPhase(state: ResearchState): "verify" | "solve" {
    if (!state.plan?.sections.length) throw new Error("No proof plan");
    return state.plan.sections.every(s => state.sections[s.id]?.status === "accepted") ? "verify" : "solve";
}
export function draft(state: ResearchState): string {
    if (!state.plan)
        return "";
    return `# ${state.plan.title}\n\n${state.plan.abstract}\n\n` + state.plan.sections.map((s, i) => `## ${i + 1}. ${s.title} [${s.id}]\n\n${state.sections[s.id]?.candidate?.value.body ?? `[Unfinished: ${s.task}]`}\n`).join("\n");
}
export function archive(state: ResearchState): void {
    if (state.strategy || state.plan)
        state.archives.push({ round: state.round, problem: state.problem, draft: draft(state), strategy: structuredClone(state.strategy), gate: structuredClone(state.gate), verification: structuredClone(state.verification) });
}
export function humanDecision(state: ResearchState, kind: ResearchState["decisions"][number]["kind"], reason: string): void {
    if (!reason.trim())
        throw new Error("A human decision needs a reason");
    state.decisions.push({ kind, reason, at: new Date().toISOString(), artifactHash: hash({ problem: state.problem, assumptions: state.assumptions, strategy: state.strategy, gate: state.gate, plan: state.plan, sections: state.sections, verification: state.verification, pendingReviewObjections: state.pendingReviewObjections }) });
}
/** This function is only exposed by human slash commands, never model tools. */
export function approve(state: ResearchState, reason: string): void {
    if (state.phase === "awaiting-route") {
        humanDecision(state, "route", reason);
        state.phase = "decompose";
    }
    else if (state.phase === "awaiting-plan") {
        const next = nextPlanPhase(state);
        humanDecision(state, "plan", reason);
        state.phase = next;
    }
    else if (state.phase === "awaiting-acceptance") {
        const open = collectAllObjections(state).filter(({ objection }) => serious([objection]));
        if (open.length)
            throw new Error(`Cannot accept with unresolved serious objections (${open.map(o => o.objection.id).join(", ")}). Review /math object list and resolve them or record /math object override <id> <reason>.`);
        humanDecision(state, "accept", reason);
        state.phase = "accepted";
    }
    else
        throw new Error("There is no current artifact awaiting human approval");
    state.revision++;
}
export function reexplore(state: ResearchState, reason: string): void {
    archive(state);
    humanDecision(state, "reexplore", reason);
    state.phase = "explore";
    state.strategy = null;
    state.plan = null;
    delete state.correction;
    state.sections = {};
    state.verification = null;
    state.gate = null;
    state.failure = null;
    state.revision++;
}
export function amend(state: ResearchState, problem: string, reason: string): void {
    const trimmed = problem.trim();
    if (!trimmed)
        throw new Error("Empty target");
    if (state.strategy || state.plan || state.verification || state.round > 0)
        archive(state);
    const oldProblem = state.problem;
    const note = reason.trim() ? `${reason.trim()} (was: ${oldProblem.slice(0, 120)})` : `Changed target (was: ${oldProblem.slice(0, 120)})`;
    humanDecision(state, "amend", note);
    state.problem = trimmed;
    state.phase = "explore";
    state.strategy = null;
    state.gate = null;
    state.plan = null;
    delete state.correction;
    state.sections = {};
    state.verification = null;
    state.failure = null;
    delete state.pendingReviewObjections;
    state.round = 0;
    state.revision++;
}
export function addKnowledge(state: ResearchState, knowledge: Knowledge): void {
    KnowledgeSchema.parse(knowledge);
    if (state.knowledge.some(k => k.id === knowledge.id))
        throw new Error("Knowledge IDs are immutable; add a new entry with provenance");
    state.knowledge.push(knowledge);
    state.revision++;
}
export class ProofEngine {
    constructor(readonly state: ResearchState, readonly runner: StageRunner, readonly checkpoint: (state: ResearchState) => Promise<void> = async () => { }, readonly activeTheory: readonly CompactTheoryEntry[] = []) { }
    private context() {
        const s = this.state;
        const guidance = s.decisions
            .filter(d => d.kind === "reexplore" || d.kind === "amend")
            .slice(-5)
            .map(d => ({ kind: d.kind, reason: d.reason, at: d.at }));
        return { problem: s.problem, assumptions: s.assumptions, knowledge: s.knowledge, ...(this.activeTheory.length ? { activeTheory: this.activeTheory } : {}), ...(guidance.length ? { humanGuidance: guidance } : {}), ...(captureMotivationFor(s.config) ? { captureMotivation: true } : {}), strategy: s.strategy, gate: s.gate, plan: s.plan,
            previousAttempt: s.archives.at(-1) ?? null, globalReview: s.verification, round: s.round };
    }
    private async curate(start: number): Promise<void> {
        const artifacts = this.runner.artifacts.slice(start);
        const schema = z.object({ entries: z.array(KnowledgeSchema.omit({ id: true, status: true })).max(12) }).strict();
        const ids = new Set(artifacts.map(a => a.id));
        // Check the whole batch before adding any notes. A failed batch is still auditable.
        const result = await this.runner.broker.ask("curator", PROMPTS.curate, { problem: this.state.problem, artifacts }, schema, batch => {
            for (const entry of batch.entries) {
                if (entry.sources.some(s => !ids.has(s)))
                    throw new Error("Curator cited an unknown artifact");
                const fields = new Set(entry.caveats.map(line => line.replace(/:$/, "").trim()));
                if (["kind", "statement", "hypotheses", "sources", "caveats"].every(k => fields.has(k)))
                    throw new Error("Curator embedded a knowledge record in caveats. Each record belongs in entries.");
            }
        });
        const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
        for (const entry of result.entries) {
            const existing = this.state.knowledge.find(k => k.status === "unverified" && k.kind === entry.kind && norm(k.statement) === norm(entry.statement));
            if (existing) {
                existing.sources = [...new Set([...existing.sources, ...entry.sources])].slice(0, 100);
                existing.hypotheses = [...new Set([...existing.hypotheses, ...entry.hypotheses])].slice(0, 100);
                existing.caveats = [...new Set([...existing.caveats, ...entry.caveats])].slice(0, 100);
            }
            else
                this.state.knowledge.push({ ...entry, id: `k-${randomUUID()}`, status: "unverified" });
        }
    }
    async step(): Promise<ResearchState> {
        const s = this.state;
        throwIfAborted(this.runner.broker.signal);
        if (["awaiting-route", "awaiting-plan", "awaiting-acceptance", "accepted", "blocked"].includes(s.phase))
            return s;
        s.failure = null;
        const start = this.runner.artifacts.length;
        try {
            switch (s.phase) {
                case "explore": {
                    if (s.round >= s.config.maxRounds) {
                        s.phase = "blocked";
                        s.failure = ROUND_LIMIT;
                        break;
                    }
                    const previous = s.archives.at(-1);
                    // A fresh re-exploration cleared the current route. Never revive objections
                    // from an older route once a newer one has explicitly resolved them.
                    const route = !s.strategy && previous?.problem === s.problem ? previous : s;
                    const inheritedExplore = [...new Map([
                        ...(route.strategy?.objections ?? []), ...(route.gate?.objections ?? []),
                        ...(route.verification?.objections ?? []), ...(s.pendingReviewObjections ?? []),
                    ].map(o => [o.id, o])).values()];
                    // A slash-command target can contain conditions while the explicit list is empty.
                    const schema = s.assumptions.length ? StrategySchema : StrategySchema.extend({
                        hypotheses: StrategySchema.shape.hypotheses.max(0, "Strategy changed the hypotheses. Copy task.assumptions as []."),
                    });
                    s.strategy = await this.runner.run("explore", PROMPTS.explore, this.context(), schema, { inheritedObjections: inheritedExplore, validate: value => {
                            if (value.target !== s.problem)
                                throw new Error(`Strategy changed the target: expected exactly ${JSON.stringify(s.problem)}, got ${JSON.stringify(value.target)}`);
                            if (!sameAssumptions(value.hypotheses, s.assumptions))
                                throw new Error(`Strategy changed the hypotheses: expected ${JSON.stringify(s.assumptions)}, got ${JSON.stringify(value.hypotheses)}`);
                            if (new Set(value.obligations.map(o => o.id)).size !== value.obligations.length)
                                throw new Error("Duplicate obligations");
                        } });
                    // Only completed explorations consume a round: a failed or invalid exploration must not eat the round budget.
                    delete s.pendingReviewObjections;
                    s.round++;
                    s.gate = null;
                    s.plan = null;
                    delete s.correction;
                    s.sections = {};
                    s.verification = null;
                    s.phase = "gate";
                    await this.curate(start);
                    break;
                }
                case "gate": {
                    if (!s.strategy)
                        throw new Error("No strategy to assess");
                    // Review the current submission. Archived drafts, reviewer prose and
                    // unverified curator notes can make a rejected claim look current.
                    const { id, value, objections } = s.strategy;
                    s.gate = await this.runner.run("gate", PROMPTS.gate, {
                        problem: s.problem, assumptions: s.assumptions, round: s.round,
                        strategy: { id, value, objections },
                        ...(this.activeTheory.length ? { activeTheory: this.activeTheory } : {}),
                    }, GateSchema);
                    if (!routeBlockers(s).length)
                        s.phase = "awaiting-route";
                    else {
                        archive(s);
                        s.phase = "explore";
                    }
                    break;
                }
                case "decompose": {
                    const plan = await this.runner.run("decompose", PROMPTS.decompose, this.context(), PlanSchema, { validate: p => validatePlan(p, obligationIds(s)) });
                    if (serious(plan.objections))
                        throw new Error("Proof plan has unresolved material objections");
                    s.plan = plan.value;
                    s.sections = Object.fromEntries(s.plan.sections.map(t => [t.id, emptyProgress()]));
                    s.phase = "awaiting-plan";
                    break;
                }
                case "solve": {
                    if (!s.plan)
                        throw new Error("No proof plan");
                    const eligible = frontier(s.plan, s.sections);
                    if (!eligible.length)
                        throw new Error("No eligible proof section");
                    const exhausted = eligible.filter(id => s.sections[id]!.attempts >= s.config.maxSectionAttempts);
                    if (exhausted.length) {
                        s.phase = "blocked";
                        s.failure = `Local retry limit: ${exhausted.join(", ")}`;
                        break;
                    }
                    this.runner.checkBudget("section"); // Check before spending a local attempt.
                    const result = await Promise.allSettled(eligible.map(async (id) => {
                        const task = s.plan!.sections.find(t => t.id === id)!;
                        const progress = s.sections[id]!;
                        progress.attempts++;
                        if (progress.candidate)
                            progress.previous.push(progress.candidate);
                        const inheritedMap = new Map<string, Objection>();
                        for (const o of [
                            ...(progress.candidate?.objections ?? progress.previous.at(-1)?.objections ?? []),
                            ...(progress.pendingObjections ?? []),
                            ...(s.pendingReviewObjections?.filter(o => o.sections.includes(id)) ?? []),
                            ...(s.verification?.objections.filter(o => o.sections.includes(id)) ?? []),
                        ])
                            inheritedMap.set(o.id, o);
                        const candidate = await this.runner.run("section", PROMPTS.section, { ...this.context(), assigned: task,
                            dependencies: task.dependsOn.map(d => ({ task: s.plan!.sections.find(t => t.id === d), solution: s.sections[d]!.candidate })),
                            ...(progress.steering?.length ? { steering: progress.steering } : {}),
                            ...(inheritedMap.size ? { objections: [...inheritedMap.values()] } : {}),
                            priorSection: progress.candidate ?? progress.previous.at(-1) ?? null }, sectionSchemaFor(s.assumptions, task.dependsOn), { inheritedObjections: [...inheritedMap.values()],
                            validate: value => validateSection(value, s.assumptions, task.dependsOn) });
                        throwIfAborted(this.runner.broker.signal);
                        progress.candidate = candidate;
                        delete progress.pendingObjections;
                        progress.author = progress.steering?.length ? "co-authored" : "model";
                        progress.pinned = false;
                        progress.status = candidate.value.status === "complete" && !candidate.value.gaps.length && !serious(candidate.objections) ? "accepted" : "failed";
                        progress.failure = progress.status === "failed" ? "Incomplete section or unresolved local objection" : null;
                    }));
                    for (const [i, r] of result.entries())
                        if (r.status === "rejected") {
                            const p = s.sections[eligible[i]!]!;
                            p.status = "failed";
                            p.failure = r.reason instanceof z.ZodError ? formatZodError(r.reason) : r.reason instanceof Error ? r.reason.message : String(r.reason);
                        }
                    if (Object.values(s.sections).every(p => p.status === "accepted"))
                        s.phase = "verify";
                    if (result.some(r => r.status === "rejected"))
                        throw new Error("One or more section workers failed; completed independent sections were preserved");
                    break;
                }
                case "verify": {
                    if (!s.plan || !Object.values(s.sections).every(p => p.status === "accepted"))
                        throw new Error("Cannot verify an incomplete proof");
                    const ids = new Set(s.plan.sections.map(t => t.id));
                    const document = draft(s);
                    const subject = hash([s.id, s.problem, s.assumptions, s.plan, document]);
                    const inherited = s.verification?.objections ?? s.pendingReviewObjections ?? [];
                    const instruction = PROMPTS.verify + " " + exampleInstruction +
                        " Include the affected section ID in each counterexample. Only submit refutations there. Record other issues in defects.";
                    s.verification = await this.runner.run("verify", instruction, { ...this.context(), document, localAudits: s.sections }, VerificationSchema, {
                        validate: value => {
                            for (const defect of value.defects) {
                                if (defect.sections.some(id => !ids.has(id)))
                                    throw new Error("Verifier localized a defect to an unknown section");
                                if (defect.scope === "section" && !defect.sections.length)
                                    throw new Error("Unlocalized section defect");
                            }
                            const checked = (value.counterexamples ?? []).map(({ section, ...example }) => {
                                if (!ids.has(section)) throw new Error("Unknown counterexample section");
                                const body = s.sections[section]!.candidate!.value.body;
                                return witnessObjection(section, subject, checkExample(body, example));
                            });
                            // A later global review may discharge old evidence only
                            // after the text changes or a human records an override.
                            return [...checked, ...inherited.filter(o => o.source === "counterexample" &&
                                o.sections.some(id => s.sections[id]?.candidate?.value.body.includes(o.claim)))];
                        },
                        intrinsicIssues: value => value.defects,
                        preserveAllObjections: true,
                        inheritedObjections: inherited,
                    });
                    delete s.pendingReviewObjections;
                    const v = s.verification.value;
                    const central = v.defects.some(d => ["target", "strategy"].includes(d.scope) && d.severity !== "minor") || s.verification.objections.some(o => ["target", "strategy"].includes(o.scope) && o.severity !== "minor" && o.humanDisposition?.kind !== "override");
                    const clean = v.verdict === "accept" && !v.defects.some(d => d.severity !== "minor") && !serious(s.verification.objections);
                    if (clean)
                        s.phase = "awaiting-acceptance";
                    else {
                        archive(s);
                        s.phase = central || v.verdict === "reexplore" ? "explore" : "revise";
                    }
                    await this.curate(start);
                    break;
                }
                case "revise": {
                    if (!s.plan || !s.verification)
                        throw new Error("Missing revision context");
                    const revision = await this.runner.run("revise", PROMPTS.revise, { ...this.context(), document: draft(s) }, RevisionSchema);
                    if (serious(revision.objections))
                        throw new Error("Revision plan has unresolved material objections");
                    const r = revision.value;
                    if (r.action === "reexplore") {
                        s.phase = "explore";
                        break;
                    }
                    const known = new Set(s.plan.sections.map(t => t.id));
                    if (r.affected.some(id => !known.has(id)))
                        throw new Error("Revision references an unknown section");
                    const localized = [...s.verification.value.defects, ...s.verification.objections].flatMap(d => d.sections);
                    const affected = [...new Set([...r.affected, ...localized])];
                    if (!affected.length)
                        affected.push(...known); // Whole-document concern: conservatively invalidate all.
                    const next: ProofPlan = r.action === "outline" ? (r.plan ?? (() => { throw new Error("Missing revised outline"); })()) : s.plan;
                    validatePlan(next, obligationIds(s));
                    s.sections = reviseGraph(s.plan, next, s.sections, affected);
                    s.plan = next;
                    s.phase = r.action === "outline" ? "awaiting-plan" : "solve";
                    break;
                }
            }
        }
        catch (error) {
            s.failure = error instanceof z.ZodError ? formatZodError(error) : error instanceof Error ? error.message : String(error);
            throw error;
        }
        finally {
            s.revision++;
            StateSchema.parse(s);
            await this.checkpoint(s);
        }
        return s;
    }
    async run(): Promise<ResearchState> {
        while (!["awaiting-route", "awaiting-plan", "awaiting-acceptance", "accepted", "blocked"].includes(this.state.phase))
            await this.step();
        return this.state;
    }
}
