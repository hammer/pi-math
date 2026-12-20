import { z } from "zod";
import { hash } from "./store.ts";
import { SearchTaskSchema, SearchVariant } from "./proof-search.ts";
import { Id, SectionSchema, Text } from "./schema.ts";
import { parsePlanReport } from "./decomposition.ts";

// Read only the fields needed for grading. Private requests and reviews stay in the report.
const Input = z.object({
    revision: z.literal("proof-search-v1"), task: SearchTaskSchema, taskHash: Text,
    plan: z.object({ variant: SearchVariant }), status: z.enum(["returned", "abstained", "error"]),
    drafts: z.array(z.object({ id: Id, value: SectionSchema, digest: Text })),
    shortlist: z.array(Id), ranked: z.array(Id), selected: Id.nullable(),
});
const Grade = z.object({
    key: Text, target: z.object({ problem: Text, assumptions: z.array(Text),
        dependencies: z.array(z.object({ id: Id, claim: Text }).strict()) }).strict(),
    body: z.string().min(1).max(301000), correct: z.boolean(), reason: Text,
}).strict();

function parseWhole(data: unknown) {
    const { r, spec, body, selected } = parsePlanReport(data);
    const { problem, assumptions, dependencies } = spec.study.target;
    const target = { problem, assumptions, dependencies };
    const proofs = new Map(body ? [["whole", { key: hash({ target, body }), target, body, correct: null, reason: "" }]] : []);
    return { plan: { variant: r.correction ? "assisted" : "decomposed" }, taskHash: hash(spec.study.target), status: r.status,
        proofs, selected, ranked: selected ? [selected] : [], shortlist: selected ? [selected] : [],
        planningMinutes: r.planningMinutes };
}

function parse(data: unknown) {
    if (z.object({ revision: z.literal("proof-plan-v1") }).safeParse(data).success) return parseWhole(data);
    const r = Input.parse(data);
    if (hash(r.task) !== r.taskHash) throw new Error("The target, assumptions, dependencies or objections changed");
    const { problem, assumptions, dependencies } = r.task;
    const target = { problem, assumptions, dependencies };
    const proofs = new Map(r.drafts.map(d => {
        if (hash(d.value) !== d.digest) throw new Error("Draft changed after review");
        const body = d.value.body;
        return [d.id, { key: hash({ target, body }), target, body, correct: null, reason: "" }];
    }));
    if (proofs.size !== r.drafts.length || [...r.shortlist, ...r.ranked, ...(r.selected ? [r.selected] : [])].some(id => !proofs.has(id))
        || (r.status === "returned") !== !!r.selected || (r.selected && !r.shortlist.includes(r.selected)))
        throw new Error("Inconsistent draft references");
    return { ...r, proofs, planningMinutes: null };
}

export function blindPacket(reports: unknown[]) {
    const unique = new Map(reports.map(parse).flatMap(r => [...r.proofs.values()].map(p => [p.key, p] as const)));
    return [...unique.values()].sort((a, b) => a.key.localeCompare(b.key));
}
export function scoreSearch(reports: unknown[], grades: unknown) {
    const rows = Grade.array().parse(grades);
    for (const { key, target, body } of rows) {
        if (hash({ target, body }) !== key) throw new Error("The grading target or proof changed");
    }
    const byKey = new Map(rows.map(g => [g.key, g.correct]));
    if (byKey.size !== rows.length) throw new Error("Duplicate grade");
    return reports.map(parse).map(r => {
        const correct = (id: string) => {
            const grade = byKey.get(r.proofs.get(id)!.key);
            if (grade === undefined) throw new Error("Missing grade");
            return grade;
        };
        const all = [...r.proofs.keys()].map(correct);
        return { variant: r.plan.variant, taskHash: r.taskHash, status: r.status, drafts: all.length,
            hadCorrect: all.includes(true), shortlistedCorrect: r.shortlist.some(correct),
            rankFirstCorrect: r.ranked.length ? correct(r.ranked[0]!) : null,
            returnedCorrect: r.selected ? correct(r.selected) : null,
            falseApproval: !!r.selected && !correct(r.selected),
            correctDraftsExcluded: [...r.proofs.keys()].filter(id => correct(id) && !r.ranked.includes(id)).length,
            planningMinutes: r.planningMinutes };
    });
}
