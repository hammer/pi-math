import { z } from "zod";
import { invalidateReview } from "./coauthor.ts";
import { checkExample, exampleInstruction, witnessObjection } from "./counterexample.ts";
import { descendants, reviseGraph } from "./graph.ts";
import { type Broker, throwIfAborted } from "./inference.ts";
import { canRetrySections, humanDecision, nextPlanPhase, validateSection } from "./proof.ts";
import { PROMPTS } from "./prompts.ts";
import { ExampleSchema, CorrectionSchema, ShortText, StateSchema, captureMotivationFor, sectionSchemaFor, serious,
    type Correction, type ResearchState } from "./schema.ts";
import { hash } from "./store.ts";
import { StageRunner } from "./tree.ts";

// Canonicalize object keys as on checkpoint restore. A preview does not change
// the proof it proposes to edit, and never counts as an applied revision.
function baseOf(state: ResearchState) {
    const { correction, ...proof } = StateSchema.parse(state);
    return hash(proof);
}
function context(state: ResearchState, id: string) {
    const plan = state.plan;
    const assigned = plan?.sections.find(s => s.id === id);
    if (!plan || !assigned || !state.sections[id]) throw new Error("Unknown proof section " + id);
    if (!["solve", "verify", "revise", "awaiting-acceptance", "accepted"].includes(state.phase) && !canRetrySections(state))
        throw new Error("An approved plan and a section draft are required");
    const progress = state.sections[id]!;
    const task = {
        problem: state.problem, assumptions: state.assumptions, assigned,
        dependencies: assigned.dependsOn.map(d => ({ id: d, claim: plan.sections.find(s => s.id === d)!.task })),
    };
    return { plan, progress, task };
}
const ChallengeSchema = z.object({ summary: ShortText, example: ExampleSchema.nullable() }).strict();
export async function challengeSection(state: ResearchState, id: string, source: { broker: Broker } | { file: unknown }) {
    const { task, progress } = context(state, id);
    if (!progress.candidate) throw new Error("Challenge a current draft. Inspect open objections with /math object list.");
    const subject = baseOf(state);
    const body = progress.candidate.value.body;
    const answer = "file" in source ? { example: ExampleSchema.parse(source.file), summary: "User-supplied example" }
        : await source.broker.ask("verify/challenge", exampleInstruction +
            " Return example=null if you have no concrete refutation. Describe the limits of your search in summary.",
            { ...task, body }, ChallengeSchema, result => { if (result.example) checkExample(body, result.example); });
    if ("broker" in source) throwIfAborted(source.broker.signal);
    return { kind: "section-challenge" as const, section: id, subject, source: "file" in source ? "file" : "model", ...answer };
}
export function recordChallenge(state: ResearchState, challenge: Awaited<ReturnType<typeof challengeSection>>) {
    const { section: id, subject, example } = challenge;
    if (baseOf(state) !== subject) throw new Error("Stale challenge. Check the current section again.");
    const { plan, progress } = context(state, id);
    if (!progress.candidate) throw new Error("No current draft");
    const result = example ? checkExample(progress.candidate.value.body, example) :
        { outcome: "inconclusive" as const, detail: "No example proposed.", example: null };
    const evidence = { ...challenge, ...result };
    if (result.outcome !== "counterexample") return evidence;

    const objection = witnessObjection(id, subject, result);
    // Keep a pinned text under human control. It still blocks acceptance.
    if (progress.pinned) progress.candidate.objections.push(objection);
    else progress.pendingObjections = [...(progress.pendingObjections ?? []), objection];
    const affected = [...descendants(plan, [id])].filter(d => d !== id || !progress.pinned);
    state.sections = reviseGraph(plan, plan, state.sections, affected);
    invalidateReview(state);
    state.failure = null;
    state.phase = nextPlanPhase(state);
    humanDecision(state, "objection", "Challenged section " + id + " with " + objection.id);
    state.revision++;
    return { ...evidence, objection, affected };
}

function editable(state: ResearchState, id: string) {
    const info = context(state, id);
    if (info.progress.pinned) throw new Error("Unpin this section first with /math edit section " + id + " --unpin");
    if (info.task.assigned.dependsOn.some(d => {
        const prereq = state.sections[d];
        return prereq?.status !== "accepted" || !prereq.candidate ||
            serious([...(prereq.pendingObjections ?? []), ...prereq.candidate.objections]);
    }))
        throw new Error("Correct and review the prerequisite sections first");
    const prior = info.progress.candidate ?? info.progress.previous.at(-1);
    if (!prior) throw new Error("No lemma draft to correct. Use /math step first.");
    return { ...info, prior };
}
function verifyBase(state: ResearchState, proposal: Correction) {
    const { digest, ...data } = CorrectionSchema.parse(proposal);
    if (baseOf(state) !== proposal.base || hash(data) !== digest)
        throw new Error("Stale or modified correction. Discard it and request a new one.");
}
export async function proposeCorrection(state: ResearchState, id: string, text: string, broker: Broker): Promise<Correction> {
    const { progress, prior, task } = editable(state, id);
    const guidance = ShortText.parse(text);
    const earlier = state.correction;
    if (earlier) {
        if (earlier.section !== id) throw new Error("Apply or discard the pending correction for " + earlier.section + " first");
        verifyBase(state, earlier);
    }
    const base = baseOf(state);
    const inherited = [...new Map([
        ...prior.objections, ...(progress.pendingObjections ?? []),
        ...[...(state.pendingReviewObjections ?? []), ...(state.verification?.objections ?? [])].filter(o => o.sections.includes(id)),
        ...(earlier?.candidate.objections ?? []),
    ].map(o => [o.id, o])).values()];
    const deps = task.assigned.dependsOn;
    const runner = new StageRunner(broker, { ...broker.config, widths: [1], reviewers: 1, maxSectionAttempts: 1 });
    const candidate = await runner.run("section", PROMPTS.section +
        " Correct this lemma in place. Test the revision against every supplied example. Replace faulty steps, preserve the assigned claim and state any remaining gaps.",
        { ...task, guidance, steering: progress.steering ?? [], captureMotivation: captureMotivationFor(state.config),
            previousBody: prior.value.body, gaps: prior.value.gaps, objections: inherited,
            ...(earlier ? { lastProposal: earlier.candidate.value, earlierGuidance: earlier.guidance } : {}) },
        sectionSchemaFor(state.assumptions, deps), {
            inheritedObjections: inherited, reviewedDependencies: deps.length > 0,
            validate: value => validateSection(value, state.assumptions, deps),
        });
    throwIfAborted(broker.signal);
    candidate.parents = [prior.id, ...(earlier ? [earlier.candidate.id] : [])];
    const data = CorrectionSchema.omit({ digest: true }).parse({ section: id, base, guidance, candidate });
    const proposal = { ...data, digest: hash(data) };
    verifyBase(state, proposal);
    return proposal;
}
function ready({ candidate: c }: Correction) {
    return c.value.status === "complete" && !c.value.gaps.length && !serious(c.objections) &&
        c.reviews.length === 1 && c.reviews[0]!.review.verdict === "accept";
}
export function pendingCorrection(state: ResearchState, id: string) {
    if (!state.correction || state.correction.section !== id) throw new Error("No pending correction for " + id);
    return state.correction;
}
export function showCorrection(state: ResearchState, id: string) {
    const proposal = pendingCorrection(state, id);
    const c = proposal.candidate;
    const follow = "/math correct " + id;
    const affected = state.plan ? [...descendants(state.plan, [id])].filter(d => d !== id) : [];
    let next = ready(proposal) ? "Apply with " + follow + " --apply" : "Blocked. Refine with " + follow + " <guidance>";
    try { verifyBase(state, proposal); } catch { next = "Stale or modified preview. Request a new one after discarding."; }
    return [
        "Correction preview for " + id + " (" + c.value.status + "). The proof is unchanged.",
        "Compare with /math show section " + id, "Guidance — " + proposal.guidance,
        "Claim — " + c.value.claimedResult, "", c.value.body, "",
        ...c.value.gaps.map(g => "Gap — " + g),
        ...c.reviews.map(({ review }) => "Review (" + review.verdict + ") — " + review.summary),
        ...c.reviews.flatMap(({ review }) => review.resolved.map(r => "Proposed resolution " + r.id + " — " + r.reason)),
        ...c.objections.map(o => "[" + o.severity + "] " + o.claim + " — " + o.reason),
        "Applying reopens " + (affected.join(", ") || "no dependent sections") + " and requires global review.",
        next + " or discard with " + follow + " --discard",
    ].join("\n");
}
export function applyCorrection(state: ResearchState, id: string) {
    const proposal = pendingCorrection(state, id);
    verifyBase(state, proposal);
    const { plan, task, progress } = editable(state, id);
    if (!ready(proposal)) throw new Error("Incomplete correction or unresolved review. Refine the proposal before applying.");
    const candidate = proposal.candidate;
    validateSection(candidate.value, state.assumptions, task.assigned.dependsOn);
    const revised = reviseGraph(plan, plan, state.sections, [id]);
    const section = revised[id]!;
    section.candidate = candidate;
    section.status = "accepted";
    section.author = "co-authored";
    section.attempts = progress.attempts + 1;
    delete section.pendingObjections;
    state.sections = revised;
    delete state.correction;
    invalidateReview(state);
    state.failure = null;
    state.phase = nextPlanPhase(state);
    humanDecision(state, "edit", "Applied reviewed correction to " + id + " — " + proposal.guidance);
    state.revision++;
}
