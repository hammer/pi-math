import { evaluate, formatExpr, parseExpr, typeOf } from "./expressions.ts";
import { ExampleSchema, type Example, type Objection } from "./schema.ts";
import { hash } from "./store.ts";

export const exampleInstruction = [
    "Look for a counterexample to a specific step, including uses of earlier lemmas. Quote the exact faulty text and explain how the example satisfies the hypotheses but contradicts that step.",
    "The local checker accepts only the following tests. integer: give finite domains (at most 4096 assignments), premises and a conclusion as JSON expression trees.",
    'Use {"kind":"var","name":"x"}, {"kind":"int","value":1}, nodes with kind add, sub, mul, eq, and, implies and fields left,right, or not with arg. Use Boolean premises and conclusion.',
    "For centered integer point sets with a nonzero antipodal pair of outermost points, interior tests a minimum support chosen from all points when the center belongs to the set. positive tests strict positivity on every contact via a separating normal.",
    "tie tests whether subtracting a multiple of an affine relation from positive weights can eliminate several coefficients on a centered sphere. Use integer weights proportional to the intended probabilities.",
    "A test of a different claim is irrelevant. Never infer a universal statement from passing examples.",
].join(" ");

type Result = { outcome: "counterexample" | "inconclusive" | "inapplicable"; detail: string };
type Test = Example["test"];
function integers(test: Extract<Test, { kind: "integer" }>): Result {
    const vars = test.domains.map(d => d.name);
    if (new Set(vars).size !== vars.length) throw new Error("Duplicate variable");
    const count = test.domains.reduce((n, d) => n * d.values.length, 1);
    if (count > 4096) throw new Error("At most 4096 assignments per check");
    function proposition(raw: unknown) {
        const expr = parseExpr(raw, vars);
        if (typeOf(expr, vars) !== "boolean") throw new Error("Expected a Boolean proposition");
        return expr;
    }
    const premises = test.premises.map(proposition);
    const conclusion = proposition(test.conclusion);
    let eligible = 0;
    for (let i = 0; i < count; i++) {
        let index = i;
        const values = Object.fromEntries(test.domains.map(d => {
            const value = d.values[index % d.values.length]!;
            index = Math.floor(index / d.values.length);
            return [d.name, value];
        }));
        if (!premises.every(p => evaluate(p, values) === true)) continue;
        eligible++;
        if (evaluate(conclusion, values) === false) return {
            outcome: "counterexample",
            detail: JSON.stringify(values) + " satisfies " + (premises.map(p => formatExpr(p)).join(", ") || "the specified domain") +
                " and falsifies " + formatExpr(conclusion) + ".",
        };
    }
    return eligible ? { outcome: "inconclusive", detail: "No violation in " + eligible + " applicable assignments." }
        : { outcome: "inapplicable", detail: "No assignment satisfied the premises." };
}
const dot = (a: bigint[], b: bigint[]) => a.reduce((s, x, i) => s + x * b[i]!, 0n);
function geometry(test: Exclude<Test, { kind: "integer" }>): Result {
    const points = test.points.map(v => v.map(BigInt));
    const dim = points[0]!.length;
    if (points.some(v => v.length !== dim) || new Set(points.map(v => v.join(","))).size !== points.length)
        throw new Error("Use distinct points of the same dimension");
    const norms = points.map(v => dot(v, v));
    const r = norms.reduce((x, y) => x > y ? x : y);
    const contacts = points.filter((_, i) => norms[i] === r);
    const miss = (detail: string): Result => ({ outcome: "inapplicable", detail });
    const set = "For " + JSON.stringify(test.points) + " ";
    if (test.kind === "tie") {
        const w = test.weights.map(BigInt), a = test.relation.map(BigInt);
        if ([w, a].some(v => v.length !== points.length)) throw new Error("Supply one weight and coefficient per point");
        const centered = (v: bigint[]) => points[0]!.every((_, j) => dot(v, points.map(p => p[j]!)) === 0n);
        if (contacts.length !== points.length || w.some(x => x <= 0n) || !centered(w) ||
            !a.some(x => x > 0n) || a.reduce((s, x) => s + x, 0n) !== 0n || !centered(a))
            return miss("Need a common sphere, positive centered weights and a nonzero affine relation.");
        const positive = a.flatMap((x, i) => x > 0n ? [i] : []);
        const m = positive.reduce((i, j) => w[i]! * a[j]! <= w[j]! * a[i]! ? i : j);
        const zeros = positive.filter(i => w[i]! * a[m]! === w[m]! * a[i]!);
        return zeros.length > 1 ? { outcome: "counterexample", detail: set + "weights " + JSON.stringify(test.weights) +
            " and relation " + JSON.stringify(test.relation) + " eliminate indices " + zeros.join(", ") + " together (zero-based)." }
            : { outcome: "inconclusive", detail: "Only one index attains the minimum in this example." };
    }
    // Opposite contacts prove optimality without a floating-point ball solver.
    if (!contacts.some(v => contacts.some(u => dot(v, u) === -r)))
        return miss("An antipodal pair of contacts is required to certify this center.");
    if (test.kind === "interior") {
        if (!norms.includes(0n)) return miss("The origin is absent.");
        return { outcome: "counterexample", detail: set + "opposite contacts force squared radius " + r +
            ". The origin alone is a smallest support in the full set and is strictly inside the ball." };
    }
    if (test.normal.length !== dim) throw new Error("Normal dimension mismatch");
    const normal = test.normal.map(BigInt);
    const products = contacts.map(p => dot(normal, p));
    if (products.some(x => x < 0n) || !products.some(x => x > 0n)) return miss("The normal does not separate the contact points as required.");
    return { outcome: "counterexample", detail: set + "opposite contacts force squared radius " + r +
        ". The contact dot products with " + JSON.stringify(test.normal) + " are " + products.join(", ") +
        ". Strictly positive weights cannot give mean zero." };
}
export function checkExample(body: string, input: unknown) {
    const example = ExampleSchema.parse(input);
    if (!body.includes(example.quote)) throw new Error("The quoted step is absent from this section revision");
    const test = example.test;
    const result = test.kind === "integer" ? integers(test) : geometry(test);
    return { example, ...result };
}
export function witnessObjection(section: string, subject: string, checked: ReturnType<typeof checkExample>): Objection {
    if (checked.outcome !== "counterexample") throw new Error("No counterexample to attach");
    return { id: "witness-" + hash([section, subject, checked]), source: "counterexample", severity: "major",
        scope: "section", sections: [section], claim: checked.example.quote,
        reason: checked.detail + " Proposed connection to the proof: " + checked.example.explanation };
}
