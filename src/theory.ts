import { z } from "zod";
import { Id, Strings, Text, resolveIdPrefix } from "./schema.ts";
import { ExprSchema, formatExpr } from "./expressions.ts";
import { ObjectStore, hash } from "./store.ts";
import type { Definition } from "./discovery.ts";

export const Address = z.string().regex(/^[a-f0-9]{64}$/);
export const TheoryKind = z.enum(["definition", "abstraction", "interface", "lemma", "analogy", "obstruction", "failure", "reference"]);
export type TheoryKindType = z.infer<typeof TheoryKind>;
export const EvidenceClass = z.enum(["proposed", "model-reviewed", "empirical", "certified", "lean-checked", "human-reviewed"]);
export type EvidenceClassType = z.infer<typeof EvidenceClass>;

export const WitnessSchema = z.object({
    label: Text,
    detail: Text,
}).strict();
export const NonExampleSchema = z.object({
    label: Text,
    violatedAxiom: Text,
    detail: Text,
}).strict();
export const InstantiationMapSchema = z.object({
    domain: Text,
    targetRef: Text,
    mapping: z.array(z.object({
        abstractTerm: Text,
        concreteTerm: Text,
        justification: Text,
    }).strict()).min(1).max(32),
}).strict();
export const ReuseStatsSchema = z.object({
    citedByRuns: z.array(Id).max(200),
    acceptedInRuns: z.array(Id).max(200),
    compressionEvents: z.array(z.object({
        runId: Id,
        deltaSummary: Text,
        at: Text,
    }).strict()).max(100),
    failedInstantiations: z.array(z.object({
        domain: Text,
        reason: Text,
        at: Text,
    }).strict()).max(100),
}).strict();
export type ReuseStats = z.infer<typeof ReuseStatsSchema>;

export function emptyReuse(): ReuseStats {
    return { citedByRuns: [], acceptedInRuns: [], compressionEvents: [], failedInstantiations: [] };
}

export const TheoryEntrySchema = z.object({
    version: z.literal(1),
    id: Id,
    kind: TheoryKind,
    title: Text,
    statement: Text,
    hypotheses: Strings,
    witnesses: z.array(WitnessSchema).max(32).default([]),
    nonExamples: z.array(NonExampleSchema).max(32).default([]),
    instantiations: z.array(InstantiationMapSchema).max(16).default([]),
    formal: z.object({
        expr: ExprSchema.optional(),
        leanDecl: Text.optional(),
    }).strict().optional(),
    evidenceClass: EvidenceClass,
    status: z.enum(["candidate", "active", "deprecated"]),
    derivedFrom: z.array(Address).max(64).default([]),
    dependsOn: z.array(Id).max(64).default([]),
    sources: Strings.min(1),
    caveats: Strings.default([]),
    reuse: ReuseStatsSchema.default(() => emptyReuse()),
    createdAt: Text,
    updatedAt: Text,
}).strict();
export type TheoryEntry = z.infer<typeof TheoryEntrySchema>;

export interface CompactTheoryEntry {
    id: string;
    kind: TheoryKindType;
    title: string;
    statement: string;
    hypotheses: string[];
    witnesses: { label: string; detail: string }[];
    nonExamples: { label: string; violatedAxiom: string; detail: string }[];
    evidenceClass: EvidenceClassType;
    dependsOn: string[];
    caveats: string[];
}

export interface TheoryHost {
    theory: Record<string, string>;
    activeTheory: string[];
    humanEvents: { action: string; reason: string; at: string; artifactHash: string }[];
}

export function compactTheoryEntry(entry: TheoryEntry): CompactTheoryEntry {
    return {
        id: entry.id,
        kind: entry.kind,
        title: entry.title,
        statement: entry.statement,
        hypotheses: entry.hypotheses,
        witnesses: entry.witnesses.slice(0, 4),
        nonExamples: entry.nonExamples.slice(0, 4),
        evidenceClass: entry.evidenceClass,
        dependsOn: entry.dependsOn,
        caveats: entry.caveats.slice(0, 6),
    };
}

export function slugifyTheoryId(prefix: string, name: string, salt?: string): string {
    const cleanPrefix = prefix.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    let clean = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (cleanPrefix && clean.startsWith(`${cleanPrefix}-`))
        clean = clean.slice(cleanPrefix.length + 1);
    clean = clean.slice(0, 48) || "entry";
    const suffix = salt ? `-${salt.slice(0, 8)}` : "";
    return `${prefix}-${clean}${suffix}`.slice(0, 96);
}

/**
 * Deterministic promotion gate: prevents vacuous or trivial definitions/abstractions
 * from entering active background theory without concrete witnesses and non-examples.
 */
export function validatePromotion(entry: TheoryEntry): void {
    TheoryEntrySchema.parse(entry);
    if (entry.status === "deprecated")
        throw new Error(`Theory entry ${entry.id} is deprecated; create a new candidate entry instead of re-promoting`);
    if (["definition", "abstraction", "interface"].includes(entry.kind)) {
        if (!entry.witnesses.length)
            throw new Error(`Cannot promote ${entry.kind} ${entry.id} without at least one concrete positive witness`);
        if (!entry.nonExamples.length)
            throw new Error(`Cannot promote ${entry.kind} ${entry.id} without at least one concrete non-example identifying a boundary or violated axiom`);
    }
    if (entry.kind === "analogy" && entry.instantiations.length < 2)
        throw new Error(`Cannot promote analogy ${entry.id} without instantiation dictionaries for at least two domains`);
}

/** New candidates cannot replace a registry entry. Lifecycle updates use putTheoryEntry. */
export async function addTheoryCandidate(store: ObjectStore, host: TheoryHost, entry: TheoryEntry): Promise<string> {
    if (Object.hasOwn(host.theory, entry.id))
        throw new Error(`Theory entry ${entry.id} already exists. Choose a new ID for a separate candidate.`);
    if (entry.status !== "candidate" || entry.evidenceClass !== "proposed")
        throw new Error("New theory entries must have candidate status and proposed evidence. Review them with /math theory promote.");
    return putTheoryEntry(store, host, entry);
}

export async function putTheoryEntry(store: ObjectStore, host: TheoryHost, entry: TheoryEntry): Promise<string> {
    const parsed = TheoryEntrySchema.parse(entry);
    const key = await store.put(parsed);
    host.theory[parsed.id] = key;
    return key;
}

export function resolveTheoryId(host: Pick<TheoryHost, "theory">, id: string): string {
    return resolveIdPrefix(Object.keys(host.theory).sort(), id, "theory entry");
}

export async function loadTheoryEntry(store: ObjectStore, host: Pick<TheoryHost, "theory">, id: string): Promise<TheoryEntry> {
    const resolved = resolveTheoryId(host, id);
    const key = host.theory[resolved];
    if (!key)
        throw new Error(`Unknown theory entry ${id}`);
    const loaded = TheoryEntrySchema.parse(await store.get(key));
    if (loaded.id !== resolved)
        throw new Error(`Theory index mismatch for ${resolved}`);
    return loaded;
}

export async function loadAllTheory(store: ObjectStore, host: Pick<TheoryHost, "theory">): Promise<TheoryEntry[]> {
    const ids = Object.keys(host.theory).sort();
    return Promise.all(ids.map(id => loadTheoryEntry(store, host, id)));
}

export async function loadActiveTheory(store: ObjectStore, host: Pick<TheoryHost, "theory" | "activeTheory">): Promise<TheoryEntry[]> {
    const entries = await Promise.all(host.activeTheory.map(id => loadTheoryEntry(store, host, id)));
    for (const entry of entries)
        if (entry.status !== "active")
            throw new Error(`Pinned theory entry ${entry.id} has status ${entry.status}. Run /math theory unpin ${entry.id} and review it before continuing.`);
    return entries;
}

/** Human-only promotion: upgrades a candidate entry to active background theory. */
export async function promoteTheoryEntry(store: ObjectStore, host: TheoryHost, id: string, reason: string): Promise<{ entry: TheoryEntry; hash: string }> {
    if (!reason.trim())
        throw new Error("Promoting a theory entry requires an explicit human reason");
    const resolved = resolveTheoryId(host, id);
    const current = await loadTheoryEntry(store, host, resolved);
    validatePromotion(current);
    const now = new Date().toISOString();
    const updated: TheoryEntry = TheoryEntrySchema.parse({
        ...current,
        status: "active",
        evidenceClass: current.evidenceClass === "proposed" ? "human-reviewed" : current.evidenceClass,
        updatedAt: now,
    });
    const key = await putTheoryEntry(store, host, updated);
    host.humanEvents.push({ action: "promote-theory", reason: `${resolved}: ${reason.trim()}`, at: now, artifactHash: key });
    return { entry: updated, hash: key };
}

/** Human-only deprecation: retires an entry and removes it from active working sets. */
export async function deprecateTheoryEntry(store: ObjectStore, host: TheoryHost, id: string, reason: string): Promise<{ entry: TheoryEntry; hash: string }> {
    if (!reason.trim())
        throw new Error("Deprecating a theory entry requires an explicit human reason");
    const resolved = resolveTheoryId(host, id);
    const current = await loadTheoryEntry(store, host, resolved);
    const now = new Date().toISOString();
    const updated: TheoryEntry = TheoryEntrySchema.parse({
        ...current,
        status: "deprecated",
        updatedAt: now,
    });
    const key = await putTheoryEntry(store, host, updated);
    host.activeTheory = host.activeTheory.filter(activeId => activeId !== resolved);
    host.humanEvents.push({ action: "deprecate-theory", reason: `${resolved}: ${reason.trim()}`, at: now, artifactHash: key });
    return { entry: updated, hash: key };
}

/** Human-only working-set curation: pins an active entry into worker contexts (bounded). */
export async function pinTheoryEntry(store: ObjectStore, host: TheoryHost, id: string, maxActive: number): Promise<TheoryEntry> {
    const resolved = resolveTheoryId(host, id);
    const entry = await loadTheoryEntry(store, host, resolved);
    if (entry.status !== "active")
        throw new Error(`Theory entry ${resolved} has status "${entry.status}"; promote it to active before pinning into worker context`);
    if (host.activeTheory.includes(resolved))
        return entry;
    if (host.activeTheory.length >= maxActive)
        throw new Error(`Active theory working set is at its limit (${maxActive}); unpin an entry before pinning ${resolved}`);
    host.activeTheory.push(resolved);
    host.humanEvents.push({ action: "pin-theory", reason: `Pinned ${resolved} into active working set`, at: new Date().toISOString(), artifactHash: host.theory[resolved]! });
    return entry;
}

export function unpinTheoryEntry(host: TheoryHost, id: string): boolean {
    const resolved = host.activeTheory.includes(id)
        ? id
        : Object.keys(host.theory).length
            ? (() => { try { return resolveTheoryId(host, id); } catch { return id; } })()
            : id;
    const before = host.activeTheory.length;
    host.activeTheory = host.activeTheory.filter(activeId => activeId !== resolved);
    if (host.activeTheory.length === before)
        return false;
    host.humanEvents.push({ action: "unpin-theory", reason: `Unpinned ${resolved} from active working set`, at: new Date().toISOString(), artifactHash: host.theory[resolved] ?? hash({ unpin: resolved }) });
    return true;
}

/** Record empirical reuse telemetry (guardrail against single-use library bloat). */
export async function recordTheoryReuse(store: ObjectStore, host: TheoryHost, id: string, event: { kind: "cited" | "accepted"; runId: string } | { kind: "compression"; runId: string; deltaSummary: string } | { kind: "failed-instantiation"; domain: string; reason: string }): Promise<TheoryEntry> {
    const current = await loadTheoryEntry(store, host, id);
    const now = new Date().toISOString();
    const reuse: ReuseStats = structuredClone(current.reuse);
    if (event.kind === "cited") {
        if (!reuse.citedByRuns.includes(event.runId))
            reuse.citedByRuns.push(event.runId);
    }
    else if (event.kind === "accepted") {
        if (!reuse.citedByRuns.includes(event.runId))
            reuse.citedByRuns.push(event.runId);
        if (!reuse.acceptedInRuns.includes(event.runId))
            reuse.acceptedInRuns.push(event.runId);
    }
    else if (event.kind === "compression")
        reuse.compressionEvents.push({ runId: event.runId, deltaSummary: event.deltaSummary, at: now });
    else if (event.kind === "failed-instantiation")
        reuse.failedInstantiations.push({ domain: event.domain, reason: event.reason, at: now });
    const updated = TheoryEntrySchema.parse({ ...current, reuse, updatedAt: now });
    await putTheoryEntry(store, host, updated);
    return updated;
}

/** Sync proposed discovery definitions into the Theory Registry as immutable candidate entries. */
export async function syncDiscoveryDefinitions(store: ObjectStore, host: TheoryHost, definitions: readonly Definition[], discoveryId: string, sourceHash: string): Promise<string[]> {
    const created: string[] = [];
    const now = new Date().toISOString();
    for (const def of definitions) {
        const exprHash = hash(def.expression);
        const id = slugifyTheoryId("def", def.name, exprHash);
        if (host.theory[id])
            continue;
        const entry: TheoryEntry = TheoryEntrySchema.parse({
            version: 1,
            id,
            kind: "definition",
            title: def.name,
            statement: `${def.name} := ${formatExpr(def.expression)} — ${def.meaning}`,
            hypotheses: [],
            witnesses: [{ label: `discovery-round-${def.round + 1}`, detail: `Proposed during discovery ${discoveryId} round ${def.round + 1} with expression ${formatExpr(def.expression)}` }],
            nonExamples: [],
            instantiations: [],
            formal: { expr: def.expression },
            evidenceClass: "proposed",
            status: "candidate",
            derivedFrom: [sourceHash],
            dependsOn: [],
            sources: [`discovery:${discoveryId}:round-${def.round + 1}`],
            caveats: ["Proposed by discovery feature spotter; requires non-example boundary check and human promotion before entering active theory."],
            reuse: emptyReuse(),
            createdAt: now,
            updatedAt: now,
        });
        await addTheoryCandidate(store, host, entry);
        created.push(id);
    }
    return created;
}

/** Extension seam for multi-hop dependency-graph retrieval (local by default; #13 tool adapters plug in here). */
export interface GraphRetrievalQuery {
    seedIds: readonly string[];
    terms?: readonly string[];
    maxHops?: number;
    limit?: number;
    includeCandidates?: boolean;
}
export interface RetrievedTheoryHit {
    entry: TheoryEntry;
    hops: number;
    score: number;
    via: string[];
}
export interface GraphRetriever {
    retrieve(entries: readonly TheoryEntry[], query: GraphRetrievalQuery): Promise<RetrievedTheoryHit[]>;
}

/** Deterministic multi-hop BFS + lexical tie-breaker over the local Theory Registry dependency graph. */
export class LocalTheoryGraphRetriever implements GraphRetriever {
    async retrieve(entries: readonly TheoryEntry[], query: GraphRetrievalQuery): Promise<RetrievedTheoryHit[]> {
        const eligible = entries.filter(e => e.status !== "deprecated" && (query.includeCandidates || e.status === "active"));
        const byId = new Map(eligible.map(e => [e.id, e]));
        const adj = new Map<string, Set<string>>();
        const link = (a: string, b: string) => {
            if (!byId.has(a) || !byId.has(b) || a === b)
                return;
            if (!adj.has(a)) adj.set(a, new Set());
            if (!adj.has(b)) adj.set(b, new Set());
            adj.get(a)!.add(b);
            adj.get(b)!.add(a);
        };
        for (const e of eligible) {
            for (const dep of e.dependsOn)
                link(e.id, dep);
            for (const inst of e.instantiations)
                if (byId.has(inst.targetRef))
                    link(e.id, inst.targetRef);
        }
        // Connect entries sharing derivedFrom artifacts or overlapping hypotheses/terms.
        const bySource = new Map<string, string[]>();
        for (const e of eligible)
            for (const src of e.derivedFrom) {
                const list = bySource.get(src) ?? [];
                list.push(e.id);
                bySource.set(src, list);
            }
        for (const group of bySource.values())
            for (let i = 0; i < group.length; i++)
                for (let j = i + 1; j < group.length; j++)
                    link(group[i]!, group[j]!);

        const maxHops = Math.max(0, Math.min(query.maxHops ?? 3, 6));
        const limit = Math.max(1, Math.min(query.limit ?? 8, 32));
        const terms = (query.terms ?? []).map(t => t.toLowerCase()).filter(t => t.length >= 2);
        const termScore = (e: TheoryEntry) => {
            if (!terms.length)
                return 0;
            const hay = `${e.title} ${e.statement} ${e.hypotheses.join(" ")}`.toLowerCase();
            return terms.reduce((acc, term) => acc + (hay.includes(term) ? 1 : 0), 0) / terms.length;
        };

        const best = new Map<string, { hops: number; via: string[] }>();
        const queue: { id: string; hops: number; via: string[] }[] = [];
        for (const seed of query.seedIds)
            if (byId.has(seed) && !best.has(seed)) {
                best.set(seed, { hops: 0, via: [seed] });
                queue.push({ id: seed, hops: 0, via: [seed] });
            }
        // If no seed IDs matched, seed from top lexical hits so multi-hop expansion still finds non-lexical stepping stones.
        if (!queue.length && terms.length) {
            const lexicalSeeds = eligible.map(e => ({ e, s: termScore(e) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s || a.e.id.localeCompare(b.e.id)).slice(0, 3);
            for (const { e } of lexicalSeeds) {
                best.set(e.id, { hops: 0, via: [e.id] });
                queue.push({ id: e.id, hops: 0, via: [e.id] });
            }
        }
        while (queue.length) {
            const current = queue.shift()!;
            if (current.hops >= maxHops)
                continue;
            for (const next of [...(adj.get(current.id) ?? [])].sort()) {
                if (best.has(next))
                    continue;
                const item = { id: next, hops: current.hops + 1, via: [...current.via, next] };
                best.set(next, { hops: item.hops, via: item.via });
                queue.push(item);
            }
        }
        const hits: RetrievedTheoryHit[] = [];
        for (const [id, info] of best) {
            const entry = byId.get(id)!;
            const hopDecay = 1 / (1 + info.hops);
            const reuseBonus = Math.min(entry.reuse.acceptedInRuns.length * 0.1, 0.4);
            const score = hopDecay + termScore(entry) * 0.5 + reuseBonus;
            hits.push({ entry, hops: info.hops, score, via: info.via });
        }
        return hits.sort((a, b) => b.score - a.score || a.hops - b.hops || a.entry.id.localeCompare(b.entry.id)).slice(0, limit);
    }
}

export function formatTheoryList(entries: readonly TheoryEntry[], activeIds: readonly string[]): string {
    if (!entries.length)
        return "Theory registry is empty. Run /math discover, /math abstract, or promote a definition to populate it.";
    const active = new Set(activeIds);
    return [
        `Theory registry (${activeIds.length} active pinned / ${entries.length} stored):`,
        ...entries.map(e => `- ${e.id} [${e.kind}; ${e.status}${active.has(e.id) ? "; PINNED" : ""}; ${e.evidenceClass}; reuse=${e.reuse.citedByRuns.length}/${e.reuse.acceptedInRuns.length}]: ${e.title}`),
    ].join("\n");
}

export function formatTheoryEntry(entry: TheoryEntry, isPinned: boolean): string {
    const lines = [
        `# ${entry.title} [${entry.id}]`,
        `Kind: ${entry.kind} | Status: ${entry.status}${isPinned ? " (PINNED)" : ""} | Evidence: ${entry.evidenceClass}`,
        `Statement: ${entry.statement}`,
        `Hypotheses: ${entry.hypotheses.join("; ") || "None"}`,
        `Witnesses (${entry.witnesses.length}): ${entry.witnesses.map(w => `${w.label}: ${w.detail}`).join(" | ") || "None"}`,
        `Non-examples (${entry.nonExamples.length}): ${entry.nonExamples.map(n => `${n.label} (violates ${n.violatedAxiom}): ${n.detail}`).join(" | ") || "None"}`,
        `Reuse: cited in ${entry.reuse.citedByRuns.length} runs, accepted in ${entry.reuse.acceptedInRuns.length} runs, ${entry.reuse.compressionEvents.length} compression events, ${entry.reuse.failedInstantiations.length} failed instantiations`,
        `Dependencies: ${entry.dependsOn.join(", ") || "None"} | Sources: ${entry.sources.join(", ")}`,
    ];
    if (entry.instantiations.length)
        lines.push(`Instantiation maps: ${entry.instantiations.map(m => `${m.domain} -> ${m.targetRef} (${m.mapping.length} bindings)`).join("; ")}`);
    if (entry.caveats.length)
        lines.push(`Caveats: ${entry.caveats.join("; ")}`);
    return lines.join("\n");
}
