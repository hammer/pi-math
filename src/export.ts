import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ObjectStore } from "./store.ts";
import type { Workbench } from "./workbench.ts";
import { canRetrySections, draft, routeBlockers, routeObligations } from "./proof.ts";
import { formatExpr, referencedDefinitions, type DefinitionEnv, type Expr } from "./expressions.ts";
import { loadAllTheory, type TheoryEntry } from "./theory.ts";
import { resolveIdPrefix, sectionAuthor, type Objection } from "./schema.ts";
import { collectAllObjections, currentProofHash } from "./coauthor.ts";
import { buildCollaborationCard, extractReviewCone, formatReviewCone, renderBlueprint, renderCollaborationCardMarkdown } from "./audit.ts";
import type { CertificateTree } from "./certificate.ts";

function ensurePeriod(text: string): string {
    const trimmed = text.trim();
    return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
function formatObjectionLine(o: Objection, location?: string): string {
    const loc = location ? `(${location}) ` : "";
    const tag = o.humanDisposition ? ` [HUMAN ${o.humanDisposition.kind.toUpperCase()}: ${o.humanDisposition.argument}]` : "";
    return `- ${loc}[${o.severity}] ${o.id}: ${o.claim} — ${o.reason}${tag}`;
}
function formatCertTree(tree: CertificateTree): string {
    if (tree.kind === "linear")
        return `linear(${tree.weights.join(", ")})`;
    if (tree.kind === "implies")
        return `implies(${formatCertTree(tree.consequent)})`;
    return `and(${formatCertTree(tree.left)}, ${formatCertTree(tree.right)})`;
}
function roundPremises(premises: Expr[]): string {
    return `Round premises: ${premises.map(formatExpr).join("; ") || "None"}`;
}
function roundDefinitions(expressions: Expr[], definitions: DefinitionEnv = {}) {
    const used = new Map<string, Expr>();
    const visit = (expr: Expr) => {
        for (const name of referencedDefinitions(expr)) {
            if (used.has(name)) continue;
            const definition = definitions[name];
            if (!definition) throw new Error(`Missing definition ${name}`);
            used.set(name, definition);
            visit(definition);
        }
    };
    expressions.forEach(visit);
    return used.size ? { definitions: Object.fromEntries(used) } : {};
}
function obligationLines(p: NonNullable<Workbench["proof"]>): string[] {
    const obligations = routeObligations(p);
    return obligations.length ? obligations.map(o =>
        `- [${o.severity}] ${o.id}: ${o.statement} (source: ${o.source}, path: ${o.path})`) : ["- None"];
}
function routeStatus(p: NonNullable<Workbench["proof"]>): string[] {
    const lines: string[] = [];
    if (p.gate) {
        const g = p.gate.value;
        lines.push(`Gate model proposed "${g.decision}" (stable=${g.stableArchitecture}) — ${g.reason}`);
    }
    if (p.phase === "gate")
        lines.push("Route assessment pending. Use /math step to request it or /math reexplore <reason> to change the route.");
    if (p.strategy && (p.phase === "explore" || p.phase === "blocked" && !canRetrySections(p))) {
        const reasons = routeBlockers(p);
        if (reasons.length) lines.push("Route approval unavailable", ...reasons.map(reason => `- ${reason}`));
        if (p.phase === "explore")
            lines.push("Review /math show route and /math object list. Use /math reexplore <reason> for guidance before the next /math step.");
    }
    return lines;
}
export function summary(w: Workbench, theoryEntries: readonly TheoryEntry[] = []): string {
    const p = w.proof, d = w.discovery;
    const parts = ["Pi Math — research status"];
    if (p) {
        parts.push(`Target: ${p.problem}`, `Phase: ${p.phase}; round ${p.round}; revision ${p.revision}`);
        if (p.assumptions.length)
            parts.push(`Assumptions: ${p.assumptions.join("; ")}`);
        if (p.failure)
            parts.push(`Last interruption: ${p.failure}`);
        if (p.strategy) {
            parts.push(`Route: ${p.strategy.value.mechanism}`);
            if (p.phase === "awaiting-route") {
                const st = p.strategy.value;
                if (st.motivation?.keyIdea)
                    parts.push(`Key idea: ${st.motivation.keyIdea}`);
                parts.push(`Bottleneck: ${st.bottleneck}`);
                parts.push(`Gateway test: ${st.gateway.test} (if pass: ${st.gateway.ifPass}; if fail: ${st.gateway.ifFail})`);
                if (st.alternatives.length)
                    parts.push(`Alternatives: ${st.alternatives.join(" | ")}`);
            }
        }
        if (p.strategy && (p.strategy.value.obligations.length || p.gate?.value.obligations.length))
            parts.push("Obligations:", ...obligationLines(p));
        parts.push(...routeStatus(p));
        if (p.phase === "awaiting-route")
            parts.push("Next: inspect full details with /math show route, approve with /math approve [reason], or try a different direction with /math reexplore <reason>.");
        if (p.plan) {
            parts.push("Sections:", ...p.plan.sections.map(s => {
                const prog = p.sections[s.id];
                const author = sectionAuthor(prog);
                const badges = [author !== "model" ? author : "", prog?.pinned ? "pinned" : "", prog?.steering?.length ? `steered:${prog.steering.length}` : ""].filter(Boolean).join(", ");
                const failNote = prog?.status === "failed" && prog.failure ? ` — ${prog.failure.slice(0, 160)}` : "";
                const baseLine = `- ${s.id}: ${s.title} — ${prog?.status ?? "pending"}${badges ? ` (${badges})` : ""}; depends on ${s.dependsOn.join(", ") || "none"}${failNote}`;
                if (p.phase === "awaiting-plan") {
                    const obNote = s.obligations.length ? ` [obligations: ${s.obligations.join(", ")}]` : "";
                    return `${baseLine}\n  Task: ${s.task}${obNote}`;
                }
                return baseLine;
            }));
            if (p.phase === "awaiting-plan")
                parts.push("Next: inspect with /math show plan (or /math show plan --json), edit with /math edit plan --file @plan.json, or continue with /math approve [reason].");
        }
        if (p.correction)
            parts.push("Pending correction. Inspect with /math correct " + p.correction.section + " --show");
        if (p.phase === "awaiting-acceptance")
            parts.push("Next: read /math show draft, /math object list and /math audit cone. Resolve serious objections and disputes before /math accept <reason>.");
        if (p.phase === "blocked")
            parts.push(!canRetrySections(p)
                ? "Review the last route and /math config. To continue exploring, load settings with a higher inference.maxRounds, then use /math reexplore <reason> and /math step."
                : "Inspect /math show section <id>, steer with /math edit steer <id> <guidance>, edit directly with /math edit section <id>, or reset retries with /math retry <reason>.");
        const allObjections = collectAllObjections(p);
        if (allObjections.length)
            parts.push("Objections and dispositions:", ...allObjections.map(({ location, objection }) => formatObjectionLine(objection, location)));
        if (p.verification)
            parts.push(`Global model review: ${p.verification.value.verdict} — ${p.verification.value.summary}`);
        parts.push(p.phase === "accepted" ? "Human acceptance recorded. This does not imply a formal proof certificate." : "No final human acceptance is recorded for the current argument.");
    }
    else
        parts.push("No proof project. Start with /math start <question>.");
    if (d) {
        parts.push(`Discovery: ${d.status}; ${d.rounds.length}/${d.maxRounds} rounds; ${d.dataset.rows.length} rows`);
        const last = d.rounds.at(-1);
        if (last) {
            parts.push(`Conjecture: ${formatExpr(last.conjecture)}`, roundPremises(last.premises),
                `Evidence: ${last.proof.outcome}; ${last.evidence.counterexamples.length} counterexamples; ${last.evidence.nondegenerate ? "nondegenerate" : "blocked by " + last.evidence.reasons.join(", ")}`);
            if (last.evidence.counterexamples.length)
                parts.push(`Counterexamples (first 5): ${last.evidence.counterexamples.slice(0, 5).join(", ")}`);
        }
    }
    const theoryCount = Object.keys(w.theory).length;
    if (theoryCount)
        parts.push(`Theory: ${w.activeTheory.length} active pinned / ${theoryCount} stored`);
    if (p) {
        const cone = extractReviewCone(w, theoryEntries);
        if (cone.coneNodes.length && (Object.keys(w.alignments).length || cone.staleCount || cone.disputedCount || ["awaiting-acceptance", "accepted"].includes(p.phase))) {
            const notes = [
                cone.disputedCount ? `${cone.disputedCount} disputed` : "",
                cone.staleCount ? `${cone.staleCount} stale` : "",
            ].filter(Boolean).join(", ");
            const detail = notes ? ` (${notes})` : "";
            const flagged = cone.flaggedCount ? `; ${cone.flaggedCount} flagged` : "";
            parts.push(`Alignment: ${cone.alignedCount}/${cone.coneNodes.length} review-cone nodes aligned${detail}${flagged}`);
        }
    }
    else if (Object.keys(w.alignments).length) {
        const alignedCount = Object.values(w.alignments).filter(a => a.status === "human-aligned").length;
        parts.push(`Alignment: ${alignedCount}/${Object.keys(w.alignments).length} recorded entries human-aligned`);
    }
    if (w.pastRuns.length)
        parts.push(`Past runs: ${w.pastRuns.length} (use /math runs to list hashes for /math abstract unify)`);
    parts.push(`Session audit: ${w.audit.length} model calls; ${w.artifacts.length} inference artifacts; ${w.evidence.length} evidence records.`);
    if (d)
        parts.push(`Current discovery: ${d.rounds.length} prover checks (${d.rounds.filter(r => r.proof.outcome === "certified").length} algebraic certificates).`);
    return parts.join("\n");
}
export function formatShow(w: Workbench, sub?: string, arg?: string): string {
    const p = w.proof;
    if (!p)
        throw new Error("No proof project. Start with /math start <question>.");
    const mode = sub || (p.phase === "awaiting-route" ? "route" : p.phase === "awaiting-plan" ? "plan" : p.plan ? "draft" : "route");
    if (mode === "route") {
        if (!p.strategy)
            throw new Error("No route strategy exists yet. Run /math step or /math run first.");
        const st = p.strategy.value;
        const lines = [
            `# Route Strategy (round ${p.round})`,
            `Target: ${st.target}`,
            `Assumptions: ${st.hypotheses.join("; ") || "None declared"}`,
            `Mechanism: ${st.mechanism}`,
        ];
        if (st.motivation) {
            lines.push(`Key idea: ${st.motivation.keyIdea}`);
            lines.push(`Why this move: ${st.motivation.whyThisMove}`);
            if (st.motivation.rejectedNaive) lines.push(`Rejected naive approach: ${st.motivation.rejectedNaive}`);
            if (st.motivation.generalizationHint) lines.push(`Generalization hint: ${st.motivation.generalizationHint}`);
        }
        lines.push(
            `Bottleneck: ${st.bottleneck}`,
            `Gateway test: ${st.gateway.test}`,
            `  If pass: ${st.gateway.ifPass}`,
            `  If fail: ${st.gateway.ifFail}`,
            `Lemmas: ${st.lemmas.join("; ") || "None"}`,
            `Alternatives: ${st.alternatives.join(" | ") || "None"}`,
            `Obligations:`,
            ...obligationLines(p),
        );
        lines.push(...routeStatus(p));
        const objs = (["strategy", "gate"] as const).flatMap(source =>
            (p[source]?.objections ?? []).map(o => formatObjectionLine(o, source)));
        if (objs.length) lines.push("Objections:", ...objs);
        return lines.join("\n");
    }
    if (mode === "plan") {
        if (!p.plan)
            throw new Error("No proof plan exists yet. Approve a route and run /math run first.");
        if (arg === "--json")
            return JSON.stringify({ baseArtifactHash: currentProofHash(p), problem: p.problem, assumptions: p.assumptions, plan: p.plan }, null, 2);
        const lines = [
            `# Proof Plan: ${p.plan.title}`,
            `Abstract: ${p.plan.abstract}`,
            `Conclusion section: ${p.plan.conclusionId}`,
            ``,
        ];
        for (const s of p.plan.sections) {
            const prog = p.sections[s.id];
            const author = sectionAuthor(prog);
            lines.push(
                `## ${s.id}: ${s.title}`,
                `Status: ${prog?.status ?? "pending"} | Author: ${author}${prog?.pinned ? " (pinned)" : ""} | Attempts: ${prog?.attempts ?? 0}`,
                `Depends on: ${s.dependsOn.join(", ") || "none"} | Obligations: ${s.obligations.join(", ") || "none"}`,
                `Task: ${s.task}`,
            );
            if (prog?.steering?.length)
                lines.push(`Steering: ${prog.steering.map(n => n.text).join(" | ")}`);
            if (prog?.failure)
                lines.push(`Failure: ${prog.failure}`);
            lines.push(``);
        }
        return lines.join("\n").trimEnd();
    }
    if (mode === "section") {
        if (!p.plan)
            throw new Error("No proof plan exists yet.");
        if (!arg)
            throw new Error("Use /math show section <sectionId>");
        const secId = resolveIdPrefix(p.plan.sections.map(s => s.id), arg, "section");
        const task = p.plan.sections.find(s => s.id === secId)!;
        const prog = p.sections[secId];
        const lines = [
            `# Section ${task.id}: ${task.title}`,
            `Status: ${prog?.status ?? "pending"} | Author: ${sectionAuthor(prog)}${prog?.pinned ? " (pinned)" : ""} | Attempts: ${prog?.attempts ?? 0}`,
            `Depends on: ${task.dependsOn.join(", ") || "none"} | Obligations: ${task.obligations.join(", ") || "none"}`,
            `Task: ${task.task}`,
        ];
        if (prog?.steering?.length)
            lines.push(`Human steering: ${prog.steering.map(n => n.text).join(" | ")}`);
        if (prog?.failure)
            lines.push(`Failure: ${prog.failure}`);
        if (prog?.candidate) {
            lines.push(`Claimed result: ${prog.candidate.value.claimedResult}`);
            if (prog.candidate.value.gaps.length)
                lines.push(`Gaps: ${prog.candidate.value.gaps.join("; ")}`);
            if (prog.candidate.value.motivation) {
                const m = prog.candidate.value.motivation;
                lines.push(`Motivation: ${ensurePeriod(m.keyIdea)} ${ensurePeriod(m.whyThisMove)}`);
            }
            lines.push(``, prog.candidate.value.body);
        }
        else
            lines.push(``, `[No current draft for section ${task.id}]`);
        if (!prog?.candidate && prog?.previous.length)
            lines.push("", "Previous draft (superseded)", prog.previous.at(-1)!.value.body);
        if (p.correction?.section === task.id)
            lines.push("", "Inspect the pending correction with /math correct " + task.id + " --show");
        const objs = [...(prog?.pendingObjections ?? []), ...(prog?.candidate?.objections ?? [])];
        if (objs.length)
            lines.push(``, `Objections:`, ...objs.map(o => formatObjectionLine(o, `section:${task.id}`)));
        return lines.join("\n");
    }
    if (mode === "draft") {
        const text = draft(p);
        if (!text)
            throw new Error("No proof draft exists yet.");
        return text;
    }
    throw new Error("Use /math show [route|plan|section <id>|draft]");
}
export function markdown(w: Workbench, theoryEntries: readonly TheoryEntry[] = []): string {
    const p = w.proof;
    let output = `# Pi Math research dossier\n\n${summary(w, theoryEntries)}\n\n`;
    if (p) {
        output += `## Explicit assumptions\n\n${p.assumptions.map(x => `- ${x}`).join("\n") || "See the exact target statement; no additional assumptions declared."}\n\n## Current proof draft\n\n${draft(p) || "No proof draft yet."}\n\n`;
        output += `## Section audit\n\n${p.plan?.sections.map(task => {
            const item = p.sections[task.id]!;
            const mot = item.candidate?.value.motivation;
            const motBlock = mot ? `\n\nMotivation — Key idea: ${ensurePeriod(mot.keyIdea)} Why this move: ${ensurePeriod(mot.whyThisMove)}${mot.rejectedNaive ? ` Rejected naive attempt: ${ensurePeriod(mot.rejectedNaive)}` : ""}${mot.generalizationHint ? ` Generalization hint: ${ensurePeriod(mot.generalizationHint)}` : ""}` : "";
            const steerBlock = item.steering?.length ? `\n\nHuman steering: ${item.steering.map(n => n.text).join(" | ")}` : "";
            const failBlock = item.failure ? `\n\nFailure: ${item.failure}` : "";
            const objList = [...(item.pendingObjections ?? []), ...(item.candidate?.objections ?? [])];
            const objBlock = objList.length ? `\n\n${objList.map(o => formatObjectionLine(o)).join("\n")}` : "";
            return `### ${task.id}\n\nTask: ${task.task}\n\nStatus: ${item.status}; author: ${sectionAuthor(item)}${item.pinned ? " (pinned)" : ""}; attempts: ${item.attempts}\n\nGaps: ${item.candidate?.value.gaps.join("; ") || "None reported (not a guarantee)"}${failBlock}${motBlock}${steerBlock}${objBlock}`;
        }).join("\n\n") ?? "No sections."}\n\n`;
        output += `## Research knowledge\n\n${p.knowledge.length ? p.knowledge.map(k => `### ${k.kind}: ${k.id}\n\n${k.statement}\n\nHypotheses: ${k.hypotheses.join("; ") || "None specified"}\n\nEvidence status: ${k.status}\n\nSources: ${k.sources.join(", ")}\n\nCaveats: ${k.caveats.join("; ") || "None supplied"}`).join("\n\n") : "None recorded."}\n\n`;
        if (p.archives.length)
            output += `## Previous attempts\n\n${p.archives.map(a => `### Round ${a.round}: ${a.problem}\n\n${a.draft || a.strategy?.value.mechanism || "No draft"}\n\nReview: ${a.verification?.value.summary ?? "Not globally reviewed"}`).join("\n\n")}\n\n`;
        output += `## Human decisions\n\n${p.decisions.length ? p.decisions.map(d => `- ${d.at}: ${d.kind} — ${d.reason} (artifact ${d.artifactHash})`).join("\n") : "None recorded."}\n\n`;
    }
    if (theoryEntries.length) {
        const pinned = new Set(w.activeTheory);
        output += `## Theory registry\n\n${theoryEntries.map(e => `### ${e.title} [${e.id}]\n\nKind: ${e.kind}; status: ${e.status}${pinned.has(e.id) ? " (pinned)" : ""}; evidence: ${e.evidenceClass}\n\n${e.statement}\n\nHypotheses: ${e.hypotheses.join("; ") || "None"}\n\nWitnesses: ${e.witnesses.map(x => `${x.label}: ${x.detail}`).join("; ") || "None"}\n\nNon-examples: ${e.nonExamples.map(x => `${x.label} (violates ${x.violatedAxiom}): ${x.detail}`).join("; ") || "None"}\n\nReuse: cited=${e.reuse.citedByRuns.length}, accepted=${e.reuse.acceptedInRuns.length}`).join("\n\n")}\n\n`;
    }
    if (w.discovery) {
        output += `## Discovery trajectory\n\n${w.discovery.rounds.map(r => {
            const parts = [
                `### Round ${r.index + 1}`,
                formatExpr(r.conjecture),
                roundPremises(r.premises),
                r.rationale,
                `Prover: ${r.proof.outcome} — ${r.proof.explanation}`,
                ...(r.proof.certificate ? [`Certificate: ${formatCertTree(r.proof.certificate.tree)} ([verify this round](certificate-round-${r.index + 1}.json))`] : []),
                `Nondegenerate: ${r.evidence.nondegenerate ? "yes" : `blocked by ${r.evidence.reasons.join(", ")}`}`,
                `Exact data counterexamples: ${r.evidence.counterexamples.join(", ") || "None found"}`,
                ...(r.mechanism ? [`Mechanism (${r.mechanism.kind}): ${r.mechanism.explanation} (falsification: ${r.mechanism.falsificationRegime})`] : []),
                ...(r.diagnostics ? [`Diagnostics: statementSize=${r.diagnostics.statementSize}, expandedSize=${r.diagnostics.expandedSize}, proofComplexity=${r.diagnostics.proofComplexity}, compressionRatio=${r.diagnostics.compressionRatio.toFixed(2)}, premiseNovelty=${r.diagnostics.premiseNovelty}, dataSupport=${(r.diagnostics.dataSupport * 100).toFixed(0)}%${r.diagnostics.usesDefinitions.length ? `, defs=[${r.diagnostics.usesDefinitions.join(", ")}]` : ""}`] : []),
                `Skeptic: ${r.skepticReason}`,
                `Statement hash: ${r.proof.statementHash}`,
                `Premises hash: ${r.proof.premisesHash}`,
            ];
            return parts.join("\n\n");
        }).join("\n\n")}\n\n`;
        if (w.discovery.definitions.length)
            output += `## Proposed discovery definitions\n\n${w.discovery.definitions.map(def => `- **${def.name}** (round ${def.round + 1}): \`${formatExpr(def.expression)}\` — ${def.meaning}`).join("\n")}\n\n`;
    }
    return output + "## Reproducibility\n\nThe adjacent JSON includes state, complete model requests and responses, sampled aggregation ancestry, proof evidence, theory entries, and prior-run references. Model reviews can share errors; inspect hypotheses, conjecture translations and proof certificates independently.\n";
}
function texEscape(value: string): string { return value.replace(/[\\{}$&#_%~^]/g, c => ({ "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "$": "\\$", "&": "\\&", "#": "\\#", "_": "\\_", "%": "\\%", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}" }[c]!)); }
const LATEX_UNICODE_PREAMBLE = [
    `\\usepackage{iftex}`,
    `\\ifPDFTeX`,
    `  \\usepackage[utf8]{inputenc}`,
    `  \\DeclareUnicodeCharacter{03B8}{\\ensuremath{\\theta}}`,
    `  \\DeclareUnicodeCharacter{03C0}{\\ensuremath{\\pi}}`,
    `  \\DeclareUnicodeCharacter{00B2}{\\ensuremath{^2}}`,
    `  \\DeclareUnicodeCharacter{00D7}{\\ensuremath{\\times}}`,
    `  \\DeclareUnicodeCharacter{00AC}{\\ensuremath{\\neg}}`,
    `  \\DeclareUnicodeCharacter{21D2}{\\ensuremath{\\Rightarrow}}`,
    `  \\DeclareUnicodeCharacter{2208}{\\ensuremath{\\in}}`,
    `  \\DeclareUnicodeCharacter{2212}{\\ensuremath{-}}`,
    `  \\DeclareUnicodeCharacter{221E}{\\ensuremath{\\infty}}`,
    `  \\DeclareUnicodeCharacter{2220}{\\ensuremath{\\angle}}`,
    `  \\DeclareUnicodeCharacter{2227}{\\ensuremath{\\land}}`,
    `  \\DeclareUnicodeCharacter{2260}{\\ensuremath{\\neq}}`,
    `  \\DeclareUnicodeCharacter{2261}{\\ensuremath{\\equiv}}`,
    `  \\DeclareUnicodeCharacter{2264}{\\ensuremath{\\le}}`,
    `  \\DeclareUnicodeCharacter{2265}{\\ensuremath{\\ge}}`,
    `  \\DeclareUnicodeCharacter{22A5}{\\ensuremath{\\perp}}`,
    `  \\DeclareUnicodeCharacter{25B3}{\\ensuremath{\\triangle}}`,
    `\\fi`,
].join("\n");
export function latex(w: Workbench): string {
    const p = w.proof;
    const assumptions = p?.assumptions.length
        ? `\n\\paragraph{Explicit assumptions}\n\\begin{itemize}\n${p.assumptions.map(a => `  \\item ${texEscape(a)}`).join("\n")}\n\\end{itemize}\n`
        : "";
    return `% Draft exported from Pi Math; review any Markdown formatting in section bodies before final compilation.\n\\documentclass{article}\n\\usepackage{amsmath,amssymb}\n${LATEX_UNICODE_PREAMBLE}\n\\begin{document}\n\\section*{Pi Math research draft}\nThis is a research draft. Evidence and review status are in the accompanying dossier.\n\n\\paragraph{Target theorem}\n${texEscape(p?.problem ?? "No proof target")}\n${assumptions}\n${p?.plan?.sections.map(s => `\\section{${texEscape(s.title)}}\n${p.sections[s.id]?.candidate?.value.body ?? texEscape("Unfinished: " + s.task)}`).join("\n\n") ?? ""}\n\\end{document}\n`;
}
export async function exportWorkbench(store: ObjectStore, w: Workbench, write: (path: string, text: string) => Promise<void> = async (path, text) => { await writeFile(path, text, { flag: "wx", mode: 0o600 }); }, options: { blueprint?: boolean | undefined; card?: boolean | undefined } = {}): Promise<string> {
    await store.initialize();
    const dir = await mkdtemp(join(store.root, "export-"));
    const load = async (refs: string[]) => Promise.all(refs.map(async (key) => ({ hash: key, value: await store.get(key) })));
    const theoryEntries = await loadAllTheory(store, w);
    const cone = extractReviewCone(w, theoryEntries);
    const card = buildCollaborationCard(w, theoryEntries, cone);
    const dossier = {
        version: 2, state: w, audit: await load(w.audit), artifacts: await load(w.artifacts),
        evidence: await load(w.evidence), pastRuns: await load(w.pastRuns),
        theory: theoryEntries.map(entry => ({ hash: w.theory[entry.id]!, value: entry })),
        abstractions: await load(w.abstractions),
        reviewCone: cone,
        collaborationCard: card,
    };
    await write(join(dir, "research.json"), JSON.stringify(dossier, null, 2));
    if (w.discovery) {
        const { dataset, rounds, activeDefinitions } = w.discovery;
        for (const round of rounds) {
            if (round.proof.outcome !== "certified" || !round.proof.certificate) continue;
            const record = {
                features: dataset.features, expression: round.conjecture, premises: round.premises,
                ...roundDefinitions([round.conjecture, ...round.premises], activeDefinitions),
                certificate: round.proof.certificate,
            };
            await write(join(dir, `certificate-round-${round.index + 1}.json`), JSON.stringify(record, null, 2) + "\n");
        }
    }
    await write(join(dir, "research.md"), markdown(w, theoryEntries));
    await write(join(dir, "proof.tex"), latex(w));
    await write(join(dir, "review-cone.md"), formatReviewCone(cone) + "\n");
    if (options.blueprint || (!options.blueprint && !options.card))
        await write(join(dir, "blueprint.md"), renderBlueprint(w, theoryEntries, cone));
    if (options.card || (!options.blueprint && !options.card)) {
        await write(join(dir, "collaboration-card.md"), renderCollaborationCardMarkdown(card));
        await write(join(dir, "collaboration-card.json"), JSON.stringify(card, null, 2));
    }
    return dir;
}
