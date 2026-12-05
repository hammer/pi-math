import { linear, proportionalLinear } from "./certificate.ts";
import { type DefinitionEnv, type Expr } from "./expressions.ts";

export interface ConceptSpec {
    id: string;
    /** Linear form coefficients (variable -> integer coefficient) matched up to nonzero rational scaling, ignoring additive constants. */
    linearForm: Readonly<Record<string, number>>;
}

export interface ConceptFlags {
    chi: boolean;
    b1: boolean;
}

export const EULER_CONCEPT_SPECS: readonly ConceptSpec[] = [
    { id: "chi", linearForm: { V: 1, E: -1, F: 1 } },
    { id: "b1", linearForm: { n1: 1, r2: -1 } },
];

function arithmeticSubexpressions(expr: Expr): Expr[] {
    if (expr.kind === "int" || expr.kind === "var" || expr.kind === "def")
        return [expr];
    if (expr.kind === "not")
        return arithmeticSubexpressions(expr.arg);
    return [expr, ...arithmeticSubexpressions(expr.left), ...arithmeticSubexpressions(expr.right)];
}

/** Declarative held-out concept detection over arbitrary linear concept specs, supporting promoted definitions. */
export function detectConcepts(expr: Expr, specs: readonly ConceptSpec[], defs: DefinitionEnv = {}): Record<string, boolean> {
    const targets = specs.map(spec => ({
        id: spec.id,
        form: new Map<string, bigint>(Object.entries(spec.linearForm).map(([k, coef]) => [k, BigInt(coef)])),
    }));
    const flags: Record<string, boolean> = Object.fromEntries(specs.map(s => [s.id, false]));
    for (const part of arithmeticSubexpressions(expr)) {
        const form = linear(part, defs);
        if (!form)
            continue;
        for (const target of targets)
            if (!flags[target.id] && proportionalLinear(form, target.form))
                flags[target.id] = true;
    }
    return flags;
}

/** Paper-aligned weak concept metric: an arithmetic subexpression contains χ or b₁. */
export function conceptFlags(expr: Expr, defs: DefinitionEnv = {}): ConceptFlags {
    const detected = detectConcepts(expr, EULER_CONCEPT_SPECS, defs);
    return { chi: Boolean(detected.chi), b1: Boolean(detected.b1) };
}
