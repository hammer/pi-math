import { z } from "zod";
import { hash } from "./store.ts";
export type Expr = {
    kind: "int";
    value: number;
} | {
    kind: "var";
    name: string;
} | {
    kind: "def";
    name: string;
} | {
    kind: "not";
    arg: Expr;
} | {
    kind: "add" | "sub" | "mul" | "eq" | "and" | "implies";
    left: Expr;
    right: Expr;
};
export type DefinitionEnv = Readonly<Record<string, Expr>>;
export const FeatureName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
export const ExprSchema: z.ZodType<Expr> = z.lazy(() => z.union([
    z.object({ kind: z.literal("int"), value: z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER) }).strict(),
    z.object({ kind: z.literal("var"), name: FeatureName }).strict(),
    z.object({ kind: z.literal("def"), name: FeatureName }).strict(),
    z.object({ kind: z.literal("not"), arg: ExprSchema }).strict(),
    z.object({ kind: z.enum(["add", "sub", "mul", "eq", "and", "implies"]), left: ExprSchema, right: ExprSchema }).strict(),
]));
export function referencedDefinitions(expr: Expr): string[] {
    if (expr.kind === "def")
        return [expr.name];
    if (expr.kind === "int" || expr.kind === "var")
        return [];
    return [...new Set(expr.kind === "not" ? referencedDefinitions(expr.arg) : [...referencedDefinitions(expr.left), ...referencedDefinitions(expr.right)])].sort();
}
function checkBounds(value: unknown): void {
    const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
    let count = 0;
    while (pending.length) {
        const current = pending.pop()!;
        if (++count > 127 || current.depth > 20)
            throw new Error("Expression exceeds complexity limit");
        if (current.value && typeof current.value === "object")
            for (const key of ["arg", "left", "right"]) {
                const child = (current.value as Record<string, unknown>)[key];
                if (child !== undefined)
                    pending.push({ value: child, depth: current.depth + 1 });
            }
    }
}
/** Acyclic, depth-bounded expansion of promoted definitions into a flat AST. */
export function expandDefinitions(expr: Expr, defs: DefinitionEnv = {}, maxDepth = 4): Expr {
    function expand(node: Expr, depth: number, visiting: ReadonlySet<string>): Expr {
        if (node.kind === "int" || node.kind === "var")
            return node;
        if (node.kind === "def") {
            if (!Object.hasOwn(defs, node.name))
                throw new Error(`Unknown definition ${node.name}`);
            if (visiting.has(node.name))
                throw new Error(`Cyclic definition reference: ${node.name}`);
            if (depth >= maxDepth)
                throw new Error(`Definition expansion exceeds max depth (${maxDepth})`);
            const nextVisiting = new Set(visiting);
            nextVisiting.add(node.name);
            return expand(defs[node.name]!, depth + 1, nextVisiting);
        }
        if (node.kind === "not")
            return { kind: "not", arg: expand(node.arg, depth, visiting) };
        return { kind: node.kind, left: expand(node.left, depth, visiting), right: expand(node.right, depth, visiting) };
    }
    const flat = expand(expr, 0, new Set());
    checkBounds(flat);
    return flat;
}
/** Validate an entire definition environment: bounded size, acyclic, integer-typed, no feature collision. */
export function validateDefinitionEnv(defs: DefinitionEnv, features: readonly string[], maxDepth = 4): void {
    const names = Object.keys(defs);
    if (names.length > 8)
        throw new Error("Active definition environment exceeds limit of 8 definitions");
    for (const name of names) {
        FeatureName.parse(name);
        if (features.includes(name))
            throw new Error(`Definition ${name} collides with a raw dataset feature`);
    }
    for (const name of names) {
        const flat = expandDefinitions({ kind: "def", name }, defs, maxDepth);
        if (typeOf(flat, features) !== "integer")
            throw new Error(`Definition ${name} must evaluate to an integer expression`);
    }
}
export function parseExpr(value: unknown, features: readonly string[], defs: DefinitionEnv = {}): Expr {
    checkBounds(value);
    const expr = ExprSchema.parse(value);
    typeOf(expr, features, defs);
    if (referencedDefinitions(expr).length)
        expandDefinitions(expr, defs);
    return expr;
}
export function typeOf(expr: Expr, features: readonly string[], defs: DefinitionEnv = {}): "integer" | "boolean" {
    if (expr.kind === "int")
        return "integer";
    if (expr.kind === "var") {
        if (!features.includes(expr.name))
            throw new Error(`Unknown feature ${expr.name}`);
        return "integer";
    }
    if (expr.kind === "def") {
        if (!Object.hasOwn(defs, expr.name))
            throw new Error(`Unknown definition ${expr.name}`);
        return typeOf(expandDefinitions(expr, defs), features);
    }
    if (expr.kind === "not") {
        if (typeOf(expr.arg, features, defs) !== "boolean")
            throw new Error("Negation needs a proposition");
        return "boolean";
    }
    const left = typeOf(expr.left, features, defs), right = typeOf(expr.right, features, defs);
    const need = ["and", "implies"].includes(expr.kind) ? "boolean" : "integer";
    if (left !== need || right !== need)
        throw new Error(`Ill-typed ${expr.kind}`);
    return ["eq", "and", "implies"].includes(expr.kind) ? "boolean" : "integer";
}
export function evaluate(expr: Expr, values: Readonly<Record<string, number>>, defs: DefinitionEnv = {}): bigint | boolean {
    const flat = referencedDefinitions(expr).length ? expandDefinitions(expr, defs) : expr;
    function evalFlat(e: Expr): bigint | boolean {
        if (e.kind === "int")
            return BigInt(e.value);
        if (e.kind === "var") {
            if (!Object.hasOwn(values, e.name) || !Number.isSafeInteger(values[e.name]))
                throw new Error(`Missing or unsafe feature ${e.name}`);
            return BigInt(values[e.name]!);
        }
        if (e.kind === "def")
            throw new Error(`Unexpanded definition ${e.name}`);
        if (e.kind === "not") {
            const x = evalFlat(e.arg);
            if (typeof x !== "boolean")
                throw new Error("Ill-typed not");
            return !x;
        }
        const left = evalFlat(e.left), right = evalFlat(e.right);
        if (e.kind === "and" || e.kind === "implies") {
            if (typeof left !== "boolean" || typeof right !== "boolean")
                throw new Error("Ill-typed connective");
            return e.kind === "and" ? left && right : !left || right;
        }
        if (typeof left !== "bigint" || typeof right !== "bigint")
            throw new Error("Ill-typed arithmetic");
        switch (e.kind) {
            case "add": return left + right;
            case "sub": return left - right;
            case "mul": return left * right;
            case "eq": return left === right;
        }
    }
    return evalFlat(flat);
}
export function canonical(expr: Expr, defs?: DefinitionEnv): string {
    const target = defs && referencedDefinitions(expr).length ? expandDefinitions(expr, defs) : expr;
    if (target.kind === "int")
        return `n:${target.value}`;
    if (target.kind === "var")
        return `v:${target.name}`;
    if (target.kind === "def")
        return `d:${target.name}`;
    if (target.kind === "not")
        return `not(${canonical(target.arg)})`;
    const children = [canonical(target.left), canonical(target.right)];
    if (["add", "mul", "eq", "and"].includes(target.kind))
        children.sort();
    return `${target.kind}(${children.join(",")})`;
}
const PREC: Record<Expr["kind"], number> = {
    implies: 1,
    and: 2,
    eq: 3,
    add: 4,
    sub: 4,
    mul: 5,
    not: 6,
    int: 7,
    var: 7,
    def: 7,
};
export function formatExpr(expr: Expr): string {
    if (expr.kind === "int")
        return String(expr.value);
    if (expr.kind === "var" || expr.kind === "def")
        return expr.name;
    if (expr.kind === "not") {
        const inner = formatExpr(expr.arg);
        return PREC[expr.arg.kind] < PREC.not ? `¬(${inner})` : `¬${inner}`;
    }
    const op = { add: "+", sub: "−", mul: "×", eq: "=", and: "∧", implies: "⇒" }[expr.kind];
    const p = PREC[expr.kind];
    const wrapLeft = PREC[expr.left.kind] < p || (expr.kind === "implies" && expr.left.kind === "implies") || (expr.kind === "eq" && expr.left.kind === "eq");
    const wrapRight = PREC[expr.right.kind] < p || (expr.kind === "sub" && (expr.right.kind === "add" || expr.right.kind === "sub")) || (expr.kind === "eq" && expr.right.kind === "eq");
    const left = wrapLeft ? `(${formatExpr(expr.left)})` : formatExpr(expr.left);
    const right = wrapRight ? `(${formatExpr(expr.right)})` : formatExpr(expr.right);
    return `${left} ${op} ${right}`;
}
export function size(expr: Expr): number { return expr.kind === "int" || expr.kind === "var" || expr.kind === "def" ? 1 : expr.kind === "not" ? 1 + size(expr.arg) : 1 + size(expr.left) + size(expr.right); }
export function variables(expr: Expr, defs: DefinitionEnv = {}): string[] {
    const target = referencedDefinitions(expr).length ? expandDefinitions(expr, defs) : expr;
    if (target.kind === "var")
        return [target.name];
    if (target.kind === "int" || target.kind === "def")
        return [];
    return [...new Set(target.kind === "not" ? variables(target.arg) : [...variables(target.left), ...variables(target.right)])].sort();
}
export function statementHash(expr: Expr): string { return hash(expr); }
/** Propositional tautology check treats each distinct expanded equality as an atom. */
export function tautology(expr: Expr, defs: DefinitionEnv = {}): boolean {
    const target = referencedDefinitions(expr).length ? expandDefinitions(expr, defs) : expr;
    const atoms = new Set<string>();
    function collect(e: Expr) { if (e.kind === "eq") {
        atoms.add(canonical(e));
        return;
    } if (e.kind === "not")
        collect(e.arg);
    else if (e.kind === "and" || e.kind === "implies") {
        collect(e.left);
        collect(e.right);
    } }
    collect(target);
    if (atoms.size > 10)
        return false;
    const ids = [...atoms];
    function truth(e: Expr, mask: number): boolean {
        if (e.kind === "eq")
            return Boolean(mask & (1 << ids.indexOf(canonical(e))));
        if (e.kind === "not")
            return !truth(e.arg, mask);
        if (e.kind === "and")
            return truth(e.left, mask) && truth(e.right, mask);
        if (e.kind === "implies")
            return !truth(e.left, mask) || truth(e.right, mask);
        throw new Error("Expected proposition");
    }
    for (let mask = 0; mask < 2 ** ids.length; mask++)
        if (!truth(target, mask))
            return false;
    return true;
}
export const v = (name: string): Expr => ({ kind: "var", name });
export const defRef = (name: string): Expr => ({ kind: "def", name });
export const n = (value: number): Expr => ({ kind: "int", value });
export const op = (kind: "add" | "sub" | "mul" | "eq" | "and" | "implies", left: Expr, right: Expr): Expr => ({ kind, left, right });
