import { randomUUID } from "node:crypto";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import { ancestors, descendants, reviseGraph, validatePlan } from "./graph.ts";
import { collectAllObjections, humanDecision, nextPlanPhase, obligationIds } from "./proof.ts";
import { IssueSchema, PlanSchema, SectionSchema, StateSchema, resolveIdPrefix, sectionAuthor, type Bundle, type Objection, type ProofPlan, type ResearchState, type Section } from "./schema.ts";
import { hash } from "./store.ts";
export { collectAllObjections };

/** Only the file path uses quoting. Leave TeX, quotes and whitespace in the proof intact. */
export function parseEditArgs(raw: string, kind: "section" | "plan") {
    let filePath: string | undefined;
    const flags = new Set<string>();
    const text = raw.replace(/(^|\s)--file(?=\s|$)(?:\s+(@?"[^"]*"|[^\s"]+)(?=\s|$))?/g, (_, _space, path?: string) => {
        if (filePath) throw new Error("Duplicate --file");
        if (!path || path.startsWith("--") || path === "@") throw new Error("Supply a file path after --file");
        filePath = path;
        return "";
    }).replace(/(^|\s)--(pin|unpin|force-rebase)(?=\s|$)/g, (_, _space, flag: string) => {
        if (flags.has(flag)) throw new Error(`Duplicate --${flag}`);
        flags.add(flag);
        return "";
    }).trim();
    const wantPin = flags.has("pin"), wantUnpin = flags.has("unpin"), forceRebase = flags.has("force-rebase");
    if (kind === "plan" && (wantPin || wantUnpin)) throw new Error("Only sections can be pinned");
    if (wantPin && wantUnpin) throw new Error("Cannot combine --pin and --unpin");
    if (forceRebase && (!filePath || !text || /^--|^["'\s]+$/.test(text)))
        throw new Error("--force-rebase requires --file and an explicit reason");
    return { filePath, text, wantPin, wantUnpin, forceRebase };
}

/** Safe project-contained text file read: rejects symlinks, traversal outside cwd, and files > 2 MB. */
export async function readProjectText(cwd: string, path: string): Promise<string> {
    const cleaned = path.trim().replace(/^@/, "").replace(/^"(.*)"$/, "$1");
    if (!cleaned)
        throw new Error("Supply a file path inside the current project");
    const target = resolve(cwd, cleaned);
    if ((await lstat(target)).isSymbolicLink())
        throw new Error("Input file cannot be a symlink");
    const base = await realpath(cwd), file = await realpath(target), rel = relative(base, file);
    if (rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel))
        throw new Error("Input file must be inside the current project");
    const info = await stat(file);
    if (!info.isFile())
        throw new Error("Input path must be a regular file");
    if (info.size > 2000000)
        throw new Error("Input file exceeds 2 MB");
    return readFile(file, "utf8");
}

/** Deterministic base hash used to lock exported edit templates to the exact branch revision. */
export function currentProofHash(state: ResearchState): string {
    return hash({
        problem: state.problem,
        assumptions: state.assumptions,
        strategy: state.strategy,
        plan: state.plan,
        sections: state.sections,
    });
}

/** Scoped per-section base hash: covers target, plan, target section, and ancestors so unrelated sibling edits do not invalidate this section's lock. */
export function sectionBaseHash(state: ResearchState, sectionId: string): string {
    const anc = state.plan ? [...ancestors(state.plan, sectionId)].sort() : [];
    return hash({
        problem: state.problem,
        assumptions: state.assumptions,
        strategy: state.strategy,
        plan: state.plan,
        sectionId,
        section: state.sections[sectionId] ?? null,
        ancestors: anc.map(id => [id, state.sections[id] ?? null]),
    });
}

/** A revision can be rebased, but a section still belongs to the same theorem. */
export function editTargetHash(state: ResearchState): string {
    return hash({ problem: state.problem, assumptions: [...state.assumptions].sort() });
}

export interface ParsedEditFile {
    baseArtifactHash?: string | undefined;
    targetHash?: string | undefined;
    problem?: string | undefined;
    assumptions?: string[] | undefined;
    plan?: ProofPlan | undefined;
    section?: {
        body: string;
        claimedResult?: string | undefined;
    } | undefined;
}

type EditOptions = Pick<ParsedEditFile, "problem" | "assumptions" | "targetHash"> & {
    expectedBaseHash?: string | undefined;
    forceRebase?: boolean | undefined;
};

const LockedJsonEditSchema = z.object({
    baseArtifactHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    problem: z.string().optional(),
    assumptions: z.array(z.string()).optional(),
    plan: PlanSchema.optional(),
    section: z.object({
        body: z.string().trim().min(1).max(60000),
        claimedResult: z.string().trim().min(1).max(60000).optional(),
    }).strict().optional(),
}).strict();

/** Parse either a structured JSON edit file or a Markdown/LaTeX file with optional HTML-comment headers. */
export function parseLockedEditFile(raw: string): ParsedEditFile {
    const trimmed = raw.trim();
    if (!trimmed)
        throw new Error("Edit file is empty");
    if (trimmed.startsWith("{")) {
        const parsed = LockedJsonEditSchema.parse(JSON.parse(trimmed));
        return parsed;
    }
    const locks: Record<string, string> = {};
    for (const [, kind, value] of trimmed.matchAll(/<!--\s*pi-math-(base|target)-hash:\s*([\s\S]*?)-->/g)) {
        if (locks[kind!] || !/^[a-f0-9]{64}$/.test(value!.trim()))
            throw new Error(`Invalid or repeated pi-math-${kind}-hash header. Copy a fresh template from /math export --blueprint.`);
        locks[kind!] = value!.trim();
    }
    const problemMatch = /<!--\s*pi-math-problem:\s*([^\n]+?)\s*-->/.exec(trimmed);
    const claimedMatch = /<!--\s*pi-math-claimed-result:\s*([^\n]+?)\s*-->/.exec(trimmed);
    const body = trimmed
        .replace(/<!--\s*pi-math-[a-z-]+:[\s\S]*?-->\s*/g, "")
        .trim();
    if (!body)
        throw new Error("Edit file contains no mathematical body after metadata comments");
    return {
        ...(locks.base ? { baseArtifactHash: locks.base } : {}),
        ...(locks.target ? { targetHash: locks.target } : {}),
        ...(problemMatch ? { problem: problemMatch[1]!.trim() } : {}),
        section: {
            body,
            ...(claimedMatch ? { claimedResult: claimedMatch[1]!.trim() } : {}),
        },
    };
}

function assertBaseLock(state: ResearchState, expectedBaseHash: string | undefined, forceRebase: boolean | undefined, reason: string, scopedHash?: string): void {
    if (!expectedBaseHash)
        return;
    const actual = currentProofHash(state);
    if (expectedBaseHash === actual || (scopedHash && expectedBaseHash === scopedHash))
        return;
    if (!forceRebase)
        throw new Error(`Base artifact hash mismatch (file targets ${expectedBaseHash.slice(0, 12)}, current branch is ${(scopedHash ?? actual).slice(0, 12)}). Re-export from this branch or pass --force-rebase with an explicit reason.`);
    if (!reason.trim())
        throw new Error("--force-rebase requires an explicit reason");
}

function assertNoTargetDrift(state: ResearchState, file: EditOptions): void {
    if (file.targetHash && file.targetHash !== editTargetHash(state))
        throw new Error("This template belongs to a different target or assumptions. Export a fresh blueprint for this proof.");
    if (file.problem !== undefined && file.problem !== state.problem)
        throw new Error("Edit file changed the target statement; use /math amend to change the target");
    if (file.assumptions !== undefined) {
        const a = JSON.stringify([...file.assumptions].sort());
        const b = JSON.stringify([...state.assumptions].sort());
        if (a !== b)
            throw new Error("Edit file changed explicit assumptions; start a new proof project to change assumptions");
    }
}

/** Editing invalidates a global verdict. Its objections still need a disposition. */
export function invalidateReview(state: ResearchState) {
    if (state.verification?.objections.length)
        state.pendingReviewObjections = [...new Map([...(state.pendingReviewObjections ?? []),
            ...state.verification.objections].map(o => [o.id, o])).values()];
    state.verification = null;
}

/** Human-only plan co-editing: validates DAG & obligations and applies minimal transitive invalidation. */
export function editPlan(state: ResearchState, nextPlan: ProofPlan, reason: string, options: EditOptions = {}): { invalidated: string[]; preserved: string[]; pending: string[] } {
    if (!state.plan)
        throw new Error("No proof plan exists yet; approve a route and decompose first");
    if (!reason.trim())
        throw new Error("Editing a proof plan requires an explicit reason");
    assertBaseLock(state, options.expectedBaseHash, options.forceRebase, reason);
    assertNoTargetDrift(state, options);
    const validated = PlanSchema.parse(nextPlan);
    validatePlan(validated, obligationIds(state));
    const oldPlan = state.plan;
    const revised = reviseGraph(oldPlan, validated, state.sections, []);
    const preserved: string[] = [], invalidated: string[] = [], pending: string[] = [];
    for (const s of validated.sections) {
        const before = state.sections[s.id];
        if (before?.status === "accepted" && revised[s.id]?.status === "accepted")
            preserved.push(s.id);
        else if (!before || before.status === "pending")
            pending.push(s.id);
        else
            invalidated.push(s.id);
    }
    state.plan = validated;
    state.sections = revised;
    invalidateReview(state);
    state.failure = null;
    if (state.phase !== "awaiting-plan")
        state.phase = nextPlanPhase(state);
    humanDecision(state, "edit", `Edited plan (${invalidated.length} invalidated, ${preserved.length} preserved, ${pending.length} pending): ${reason.trim()}`);
    state.revision++;
    StateSchema.parse(state);
    return { invalidated, preserved, pending };
}

/** Human-only section co-authoring: updates a section, optionally pins it, and invalidates only downstream dependents. */
export function editSection(state: ResearchState, sectionId: string, update: { body: string; claimedResult?: string | undefined; pin?: boolean | undefined }, reason: string, options: EditOptions = {}): { invalidated: string[]; preserved: string[] } {
    if (!state.plan)
        throw new Error("No proof plan exists yet");
    if (!reason.trim())
        throw new Error("Editing a section requires an explicit reason");
    const task = state.plan.sections.find(s => s.id === sectionId);
    if (!task)
        throw new Error(`Unknown section ${sectionId}`);
    assertBaseLock(state, options.expectedBaseHash, options.forceRebase, reason, sectionBaseHash(state, sectionId));
    assertNoTargetDrift(state, options);
    const body = update.body.trim();
    if (!body)
        throw new Error("Section body cannot be empty");
    const prior = state.sections[sectionId];
    const claimedResult = (update.claimedResult ?? prior?.candidate?.value.claimedResult ?? task.task).trim();
    const sectionValue: Section = SectionSchema.parse({
        body,
        claimedResult,
        status: "complete",
        assumptions: state.assumptions,
        usedDependencies: task.dependsOn,
        gaps: [],
    });
    const prevBundle = prior?.candidate ?? null;
    const priorObjs = [...(prior?.pendingObjections ?? []), ...(prevBundle?.objections ?? [])];
    const seenObj = new Set<string>();
    const preservedObjections = priorObjs.filter(o => {
        if (seenObj.has(o.id)) return false;
        seenObj.add(o.id);
        return o.severity !== "minor" || o.humanDisposition?.kind === "override" || o.source === "human";
    });
    const bundle: Bundle<Section> = {
        id: `human-edit-${sectionId}-${randomUUID().slice(0, 8)}`,
        value: sectionValue,
        objections: preservedObjections,
        reviews: [],
        parents: prevBundle ? [prevBundle.id] : [],
    };
    const downstream = [...descendants(state.plan, [sectionId])].filter(id => id !== sectionId);
    const revised = downstream.length ? reviseGraph(state.plan, state.plan, state.sections, downstream) : structuredClone(state.sections);
    const prevAuthor = sectionAuthor(prior);
    const nextAuthor: "human" | "co-authored" = prevBundle && prevAuthor === "model" ? "co-authored" : "human";
    revised[sectionId] = {
        status: "accepted",
        attempts: prior?.attempts ?? 0,
        candidate: bundle,
        previous: prior ? [...prior.previous, ...(prior.candidate ? [prior.candidate] : [])] : [],
        failure: null,
        author: nextAuthor,
        pinned: update.pin ?? true,
        ...(prior?.steering?.length ? { steering: structuredClone(prior.steering) } : {}),
    };
    const preserved = state.plan.sections.map(s => s.id).filter(id => id !== sectionId && !downstream.includes(id) && revised[id]?.status === "accepted");
    state.sections = revised;
    invalidateReview(state);
    state.failure = null;
    if (state.phase !== "awaiting-plan")
        state.phase = nextPlanPhase(state);
    humanDecision(state, "edit", `Edited section ${sectionId} (${nextAuthor}, pinned=${update.pin ?? true}; invalidated ${downstream.join(", ") || "none"}): ${reason.trim()}`);
    state.revision++;
    StateSchema.parse(state);
    return { invalidated: downstream, preserved };
}

/** Human-only section pinning/unpinning without rewriting prose. */
export function togglePinSection(state: ResearchState, sectionId: string, pinned: boolean, reason: string): void {
    if (!state.plan || !state.sections[sectionId])
        throw new Error(`Unknown section ${sectionId}`);
    if (!reason.trim())
        throw new Error("Pinning or unpinning a section requires a reason");
    const progress = state.sections[sectionId]!;
    if (pinned && (!progress.candidate || progress.status !== "accepted"))
        throw new Error(`Cannot pin section ${sectionId} without an accepted candidate`);
    progress.pinned = pinned;
    humanDecision(state, "edit", `${pinned ? "Pinned" : "Unpinned"} section ${sectionId}: ${reason.trim()}`);
    state.revision++;
    StateSchema.parse(state);
}

/** Human-only directional steering attached to a section; invalidates section + descendants if already accepted, or resets attempts & unblocks if failed/blocked. */
export function steerSection(state: ResearchState, sectionId: string, guidance: string): { invalidated: string[]; unblocked: boolean } {
    if (!state.plan || !state.sections[sectionId])
        throw new Error(`Unknown section ${sectionId}`);
    const text = guidance.trim();
    if (!text)
        throw new Error("Steering guidance cannot be empty");
    const progress = state.sections[sectionId]!;
    const note = { text, at: new Date().toISOString(), artifactHash: currentProofHash(state) };
    progress.steering = [...(progress.steering ?? []), note].slice(-32);
    let invalidated: string[] = [];
    let unblocked = false;
    if (progress.status === "accepted") {
        const affected = [...descendants(state.plan, [sectionId])];
        state.sections = reviseGraph(state.plan, state.plan, state.sections, [sectionId]);
        invalidateReview(state);
        if (state.phase !== "awaiting-plan") state.phase = "solve";
        invalidated = affected;
    }
    else if (progress.status === "failed" || state.phase === "blocked") {
        progress.attempts = 0;
        progress.status = "pending";
        progress.failure = null;
        if (state.phase === "blocked") {
            state.phase = "solve";
            state.failure = null;
            unblocked = true;
        }
    }
    humanDecision(state, "steer", `Steered section ${sectionId}${unblocked ? " (reset attempts & unblocked)" : ""}: ${text}`);
    state.revision++;
    StateSchema.parse(state);
    return { invalidated, unblocked };
}

/** Human-only objection injection into the immutable ledger. */
export function addHumanObjection(state: ResearchState, input: { claim: string; reason: string; severity: "minor" | "major" | "fatal"; scope: "artifact" | "target" | "strategy" | "section"; sections?: string[] }): Objection {
    const sections = input.sections ?? [];
    if (sections.length && state.plan) {
        const known = new Set(state.plan.sections.map(s => s.id));
        for (const id of sections)
            if (!known.has(id))
                throw new Error(`Unknown section ${id}`);
    }
    const issue = IssueSchema.parse({ claim: input.claim, reason: input.reason, severity: input.severity, scope: input.scope, sections });
    const objection: Objection = { ...issue, id: `human-obj-${randomUUID().slice(0, 8)}`, source: "human" };
    if (issue.scope === "section" && sections.length && state.sections[sections[0]!]) {
        const prog = state.sections[sections[0]!]!;
        // For serious section objections, reviseGraph will clear candidate; store on pendingObjections so the objection stays visible and inherited.
        if (issue.severity === "minor" && prog.candidate)
            prog.candidate.objections.push(objection);
        else
            prog.pendingObjections = [...(prog.pendingObjections ?? []), objection];
    }
    else if (state.verification)
        state.verification.objections.push(objection);
    else if (state.gate)
        state.gate.objections.push(objection);
    else if (state.strategy)
        state.strategy.objections.push(objection);
    else
        throw new Error("No strategy, section, or review exists yet to attach an objection");
    // A serious human objection prevents silent acceptance.
    if (issue.severity !== "minor") {
        if (state.phase === "awaiting-acceptance" || state.phase === "accepted")
            state.phase = ["target", "strategy"].includes(issue.scope) ? "explore" : "revise";
        else if (state.phase === "awaiting-route")
            state.phase = "explore";
        if (issue.scope === "section" && sections.length && state.plan) {
            state.sections = reviseGraph(state.plan, state.plan, state.sections, sections);
            invalidateReview(state);
            if (state.phase === "revise" || state.phase === "verify")
                state.phase = "solve";
        }
    }
    humanDecision(state, "objection", `Added [${issue.severity}] objection ${objection.id}: ${issue.claim}`);
    state.revision++;
    StateSchema.parse(state);
    return objection;
}

/** Non-destructive human response or override on an existing objection. Never deletes the objection. */
export function disposeObjection(state: ResearchState, objectionId: string, argument: string, kind: "responded" | "override"): Objection {
    if (!argument.trim())
        throw new Error("An objection response or override requires an explicit argument");
    const all = collectAllObjections(state);
    const uniqueIds = [...new Set(all.map(x => x.objection.id))];
    const resolvedId = resolveIdPrefix(uniqueIds, objectionId, "objection");
    const found = all.filter(x => x.objection.id === resolvedId);
    const disposition = { kind, argument: argument.trim(), at: new Date().toISOString(), artifactHash: currentProofHash(state) };
    for (const item of found)
        item.objection.humanDisposition = disposition;
    humanDecision(state, "objection", `${kind === "override" ? "Overrode" : "Responded to"} objection ${resolvedId}: ${argument.trim()}`);
    state.revision++;
    StateSchema.parse(state);
    return found[0]!.objection;
}
