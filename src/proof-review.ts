import { z } from "zod";
import { checkExample, exampleInstruction, witnessObjection } from "./counterexample.ts";
import { validatePlan } from "./graph.ts";
import { Broker, InvalidResponseError, isRejectedOutput } from "./inference.ts";
import { SearchTaskSchema } from "./proof-search.ts";
import { ExampleSchema, Id, PlanSchema, Text, reviewSchemaFor, serious, type Objection, type Review } from "./schema.ts";
import { hash } from "./store.ts";
import { reviewInstruction } from "./tree.ts";

// The inventory is independent of its assignment. Checking only graph connectivity
// would miss deletion of a required case from the plan.
const Key = Id.refine(s => !(s in Object.prototype), "Reserved identifier");
export const StudySchema = z.object({
    target: SearchTaskSchema, background: Text, setting: Text,
    obligations: z.array(z.object({ id: Key, claim: Text }).strict()).min(1).max(32),
    sections: z.array(z.object({
        id: Key, dependsOn: z.array(Key), obligations: z.array(Key).min(1),
    }).strict()).min(1).max(5),
    conclusionId: Key,
}).strict();

export function compileStudy(input: unknown) {
    const study = StudySchema.parse(input);
    if (study.target.dependencies.length) throw new Error("Start from a standalone task. Declare all internal dependencies in sections.");
    const claims = new Map(study.obligations.map(o => [o.id, o.claim]));
    if (claims.size !== study.obligations.length) throw new Error("Duplicate obligation");
    const owners = new Map<string, string>();
    const plan = PlanSchema.parse({
        title: study.target.problem, abstract: study.setting, conclusionId: study.conclusionId,
        sections: study.sections.map(s => ({
            ...s, title: s.id, task: s.obligations.map(id => {
                if (owners.has(id)) throw new Error("Multiple assignments for " + id);
                if (!claims.has(id)) throw new Error("Unknown obligation " + id);
                owners.set(id, s.id);
                return claims.get(id);
            }).join("\n"),
        })),
    });
    validatePlan(plan, [...claims.keys()]);
    return { study, plan, owners, fingerprint: hash(study) };
}
export type Study = ReturnType<typeof compileStudy>;
export type Bodies = Record<string, string>;
export function assemble({ plan }: Study, bodies: Bodies) {
    if (Object.keys(bodies).length !== plan.sections.length) throw new Error("Missing or extra section");
    return plan.sections.map(s => {
        if (!Object.hasOwn(bodies, s.id) || !Text.safeParse(bodies[s.id]).success)
            throw new Error("Missing body for " + s.id);
        return "[" + s.id + "]\n" + bodies[s.id];
    }).join("\n\n");
}

export const checks = ["coverage", "challenge"] as const;
export type Check = typeof checks[number];
function findingsSchema({ study }: Study) {
    const ids = z.enum(study.sections.map(s => s.id));
    const finding = z.object({
        status: z.enum(["proved", "defect", "unverified"]),
        location: Text, reason: Text, relatedSections: z.array(ids).max(study.sections.length),
    }).strict();
    // Exact keys enforce complete coverage in native and prompt-only modes.
    const fields: Record<string, typeof finding> = Object.fromEntries(study.obligations.map(o => [o.id, finding]));
    return z.object({
        findings: z.object(fields).strict(),
        otherDefects: z.array(z.object({ sections: z.array(ids).min(1), claim: Text, reason: Text }).strict()).max(32),
        counterexamples: z.array(ExampleSchema.extend({ section: ids })).max(4).optional(),
    }).strict();
}
type Findings = z.infer<ReturnType<typeof findingsSchema>>;
export interface BoundCheck {
    role: Check;
    subject: string;
    result: Findings | null;
    digest: string;
}
export function subjectOf(spec: Study, bodies: Bodies, revisions: Record<string, string> = {}) {
    return hash({ target: spec.fingerprint, document: assemble(spec, bodies),
        revisions: spec.study.sections.map(s => revisions[s.id] ?? null) });
}
const instruction = [
    "Independently audit the entire proof against the original problem and permitted background. Never repair it or take a section's claim as evidence.",
    "For every obligation use proved only if the argument is present. Give its location (section and step) and the mathematical justification.",
    "For a defect identify the exact invalid inference or missing argument. If uncertain use unverified. Include both producer and consumer in relatedSections for a dependency error.",
    "Check that actual lemma conclusions warrant each use. Demand proofs of auxiliary results outside the allowed background. Record any additional gaps in otherDefects.",
].join(" ");
export async function blindCheck(broker: Broker, role: Check, spec: Study, bodies: Bodies, revisions: Record<string, string>): Promise<BoundCheck> {
    const { target, background, obligations, sections } = spec.study;
    const payload = { problem: target.problem, assumptions: target.assumptions, background,
        obligations, sections, document: assemble(spec, bodies) };
    const subject = subjectOf(spec, bodies, revisions);
    const schema = findingsSchema(spec);
    const focus = role === "challenge"
        ? exampleInstruction + " Scrutinize boundary cases and both directions of equivalences. Put only concrete refutations in counterexamples, with the section ID. Report all other concerns in findings or otherDefects."
        : "Reconstruct the logical implications step by step. Check omitted cases and that every needed intermediate claim has a proof.";
    let result: Findings | null = null;
    try {
        result = await broker.ask("verify/" + role, instruction + " " + focus, payload, schema);
    } catch (e) {
        if (!isRejectedOutput(e)) throw e;
    }
    return { role, subject, result, digest: hash({ role, subject, result }) };
}

// Reconcile only after both reviewers have finished. Neither sees the ledger or
// has authority to discharge an inherited objection by reporting a clean proof.
export function reconcile(spec: Study, bodies: Bodies, reports: BoundCheck[], inherited: Objection[] = [], revisions: Record<string, string> = {}) {
    const subject = subjectOf(spec, bodies, revisions);
    const objections = [...spec.study.target.objections, ...inherited];
    const invalid: string[] = [];
    const schema = findingsSchema(spec);
    for (const role of checks) {
        const matches = reports.filter(r => r.role === role);
        const r = matches[0];
        const parsed = schema.safeParse(r?.result);
        if (matches.length !== 1 || !r || r.subject !== subject || !parsed.success ||
            r.digest !== hash({ role, subject, result: r.result })) {
            invalid.push(role);
            continue;
        }
        const add = (claim: string, reason: string, sections: string[]) => {
            objections.push({ id: "blind-" + role + "-" + objections.length, source: "blind-" + role,
                severity: "major", scope: "section", claim, reason, sections: [...new Set(sections)] });
        };
        for (const [id, entry] of Object.entries(parsed.data.findings)) {
            if (entry.status !== "proved") add(id + " " + entry.status, entry.location + " — " + entry.reason,
                [spec.owners.get(id)!, ...entry.relatedSections]);
        }
        for (const d of parsed.data.otherDefects) add(d.claim, d.reason, d.sections);
        // Do not trust the reviewer's verdict or even a previously stored
        // reconciliation. Replay each asserted refutation against this revision.
        for (const { section, ...example } of parsed.data.counterexamples ?? []) {
            try {
                const objection = witnessObjection(section, subject, checkExample(bodies[section]!, example));
                if (!objections.some(o => o.id === objection.id)) objections.push(objection);
            } catch {
                if (!invalid.includes(role)) invalid.push(role);
            }
        }
    }
    if (reports.length !== checks.length) invalid.push("report count");
    return { subject, invalid, objections, clean: !invalid.length && !serious(objections) };
}

/** Baseline for the paired reviewer experiment. No control names or answer keys in prompts. */
export async function currentReview(broker: Broker, spec: Study, bodies: Bodies): Promise<Review | null> {
    const { problem, assumptions, dependencies } = spec.study.target;
    const artifact = { body: assemble(spec, bodies), claimedResult: problem, assumptions, status: "complete", usedDependencies: [], gaps: [] };
    try {
        return await broker.ask("section/critic", reviewInstruction("section"), {
            task: { problem, assumptions, dependencies, assigned: { task: problem, dependsOn: [] }, captureMotivation: false },
            artifact, inheritedObjections: [], proposedResolutions: [], perspective: "constructive proof",
        }, reviewSchemaFor([]), r => {
            if (r.issues.some(i => i.sections.some(id => !spec.study.sections.some(s => s.id === id))))
                throw new InvalidResponseError("Unknown section in baseline review");
        });
    } catch (e) {
        if (!isRejectedOutput(e)) throw e;
        return null;
    }
}
