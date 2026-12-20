# Architecture and maintenance

The deterministic core owns state, transitions, constraints and evidence. Model workers propose typed objects. A human can inspect every proposal and retain control at route, outline and final-acceptance gates.

```mermaid
flowchart TD
  H["Human /math commands"] --> W["Branch workbench"]
  P["Pi model tools"] --> W
  W --> F["Proof state machine"]
  W --> D["Discovery environment"]
  F --> T["Sampling and review tree"]
  F --> C["Lemma correction and challenges"]
  C --> T
  C --> X["Local counterexample checks"]
  T --> X
  X --> S
  D --> B
  T --> B["Bounded isolated workers"]
  D --> E["Exact evaluator and prover"]
  W --> S["Immutable objects and Pi branch references"]
  B --> S
  E --> S
```

Discovery calls the budgeted worker broker directly. The proof workflow also uses it for generation, synthesis and review. The [CLI experiments](#proof-search-experiments) share the worker interface and local checks but keep their own reports outside the interactive workbench.

## Modules

Paths are relative to [`src/`](../src).

| Module | Responsibility |
| --- | --- |
| `schema.ts` | Strict proof/configuration schemas and typed artifacts |
| `graph.ts` | Validated proof DAG, eligible frontier, transitive repair invalidation |
| `inference.ts` | Worker interface, budget reservations, cancellable semaphore, deadlines, parsing, audit records, seeded sampling |
| `tree.ts` | Diverse generation, independent review, constructive overlapping aggregation, objection dispositions and lineage |
| `proof.ts`, `prompts.ts` | Research transitions, optional motivation capture and mathematical role instructions |
| [`correction.ts`](../src/correction.ts) | Check a challenge against the current draft, prepare a reviewed replacement and guard application against changes to the proof |
| [`counterexample.ts`](../src/counterexample.ts) | Match the quotation, run bounded integer and geometric tests and construct section objections |
| `proof-search.ts`, `search-grading.ts` | Whole-proof experiments, selection, blind grading packets and scoring |
| `decomposition.ts`, `proof-review.ts` | Fixed plans, revision-bound reviews, selective reruns and reconciliation of whole-proof checks |
| `theory.ts` | Persistent hash-addressed Theory Registry, active working set curation, reuse telemetry, multi-hop graph retrieval (`GraphRetriever`) |
| `coauthor.ts` | Human co-editing (`--file` with `baseArtifactHash` lock), section pinning/steering and non-destructive objection dispositions |
| `audit.ts` | Deterministic semantic Review Cones (`DeclarationGraphProvider`), hash-bound alignment, living blueprints and Human-AI Collaboration Cards |
| `abstract.ts` | Post-proof vertical digestion (`generalize`/`refactor`) and cross-problem anti-unification (`unify`) with anti-fluff validation |
| `expressions.ts` | Bounded typed integer/Boolean AST with acyclic `def` expansion, exact evaluation, canonicalization and tautology checks |
| `certificate.ts` | Certificate production by Gaussian elimination (including `def` expansion); separate identity-based verification and complexity count |
| `discovery.ts`, `policies.ts` | Mathematical environment, MECA mechanisms, multi-signal compression diagnostics, policy interfaces and deduplicated symbolic search |
| `concepts.ts` | Declarative linear concept-spec detection (`detectConcepts`) and Euler/Betti metrics |
| `lean.ts` | Deterministic Lean translation (with topologically ordered `let` bindings for promoted definitions) and bounded external execution |
| `store.ts`, `workbench.ts` | Content-addressed objects, strict v2 restoration with lossless v1→v2 migration, composite workbench state |
| `adapter.ts`, `extension.ts` | Published Pi API adapter, tools/commands, lifecycle and human controls |
| `export.ts` | Human-readable drafts, living blueprints, review cones, Collaboration Cards and portable complete JSON dossiers |

## Proof transitions

```mermaid
flowchart TD
  E["Explore"] --> G{"Stable route?"}
  G -->|No| E
  G -->|Yes| H["Human route approval"]
  H --> P["Decompose and approve plan"]
  P --> S["Solve eligible sections"]
  S -->|Local failure| S
  S --> V{"Whole-proof review"}
  V -->|Localized flaw| R["Revise and invalidate dependents"]
  R --> S
  V -->|Central flaw| E
  V -->|Clean| A["Human acceptance"]
```

Strict schemas do not guarantee correct mathematics. The engine separately checks target/assumption equality, graph validity, obligation coverage, undeclared dependencies, blocked statuses, incomplete gaps and unresolved major/fatal objections. A revised outline requires new human approval. A target amendment resets the argument. Knowledge entries are sourced but remain unverified.

## Challenges and corrections

```mermaid
flowchart LR
  D["Existing draft"] -->|Guidance| P["Writer and critic"]
  P --> H{"Inspect preview"}
  H -->|Refine| P
  H -->|Discard| D
  H -->|Apply reviewed change| R{"Unfinished sections?"}
  R -->|Yes| S["Solve open sections"]
  S --> V["Global review"]
  R -->|No| V
```

A [challenge](USAGE.md#test-and-repair-a-lemma) starts with either a project-local example file or a fresh `verify/challenge` worker. The worker receives the task, dependencies and current section text without prior judgments. The checker matches the exact quote, validates the data and computes the result locally. A checked violation creates a major objection tied to that section and revision. Inconclusive and inapplicable results leave the proof state alone. The workbench stores the challenge evidence separately.

An unpinned challenged draft moves to `previous`. Its objection remains in `pendingObjections`. The section and its dependents reopen. A pinned target retains its text and the objection. The correction writer can use the last draft after reopening. It needs accepted prerequisites free of blocking local objections.

A correction uses a single writer and a fresh critic. The preview lives in `state.proof.correction` in the exported workbench. Its base hash covers the parsed proof excluding the preview itself. A second digest binds the proposed section, guidance, base and reviewed candidate. Application checks both, records the human edit, preserves prior drafts and invalidates the global verdict. Outstanding global objections carry forward. `nextPlanPhase` chooses `solve` if work remains or `verify` otherwise.

A global verifier may submit examples with its findings. After local validation, `StageRunner` keeps those objections through synthesis even if a critic tries to clear them. When a section is rewritten, the reviewer must address the objection and the challenged wording must change. A human override stays in the ledger. The [regression tests](https://github.com/hammer/pi-math/blob/main/test/correction.test.ts) cover stale previews, quotation checks, locked evidence and the return to review.

## Proof search experiments

The [single-task runner](EVALUATION.md#compare-proof-search-strategies) saves `proof-search-v1` reports. The [fixed-plan runner](PROOF-PLANS.md) saves `proof-plan-v1` reports. Neither issues human approvals.

The fixed-plan runner binds each accepted section to the plan, its reviewed candidate and the exact revisions of its dependencies. Two fresh reviewers see the assembled argument without local judgments. Reconciliation checks both reports against the assembled revision and replays claimed counterexamples. Offline grading repeats those checks. An [assisted run](PROOF-PLANS.md#correct-one-lemma-in-a-saved-experiment) also validates the source report before reusing unaffected branches. It records new calls in a separate report.

## Inference and objections

In a proof tree, every generated or synthesized node receives `reviewers` separate critiques. Each synthesis sees complete parent artifacts and inherited objections. A proposed resolution requires explicit agreement from every reviewer. Unknown IDs fail validation. Target objections survive sampling across groups. Global verification carries all unresolved objections forward. Each reviewed artifact records its parents and reviews.

The broker reserves a call and maximum output allocation before dispatch. Active workers share a semaphore; queued work is cancellable. Invalid JSON, incomplete provider output, timeout and budget exhaustion are errors, not empty successful artifacts. There is no hidden provider retry. A draft rejected by the response schema or by local validation is re-asked with the exact rejection reason, at most `maxSectionAttempts` times per stage slot; these retries are ordinary audited calls, and a persistently rejected draft ends the stage with the validator's error. Audit records contain the actual request, model identifier if returned, response or error, timestamps, and reported usage. The selected provider is trusted to honor its model contract; remote cancellation and cost reporting cannot be guaranteed by this extension.

## Persistence

Objects are named by SHA-256 of their serialized bytes. Writes use an exclusive temporary file, fsync and an immutable link; reads verify size, path, absence of symlinks and content hash. The workbench references objects by hash. Pi custom entries contain a workbench checkpoint hash and schema version. Only the current session branch is replayed. There is no shared mutable `latest.json`.

All user-facing mutations are serialized. The busy marker is installed before asynchronous initialization. Session navigation cancels work and waits for saves; an epoch check rejects stale checkpoint appends. Immutable internal objects may remain after cancellation for audit, but must not advance another branch. This is designed for a trusted project filesystem, not a hostile concurrent OS process with write access.

## Extension points

- Implement `Worker.complete` to replace Pi transport while retaining budgets, audit and strict output parsing.
- Implement `Policy` to experiment with a trained controller, another symbolic regressor, or alternative skepticism. Keep visible-data boundaries explicit.
- Implement `Prover.prove` for another restricted formal environment. Extend feedback validation and evidence schemas together; do not map textual confidence to `rho=1`.
- Expand the AST only with matching type checks, exact evaluator semantics, certificate/Lean translation, nondegeneracy checks and tests. Adding a syntax token alone is insufficient.
- Implement `GraphRetriever` (`src/theory.ts`) to plug external Mathlib/arXiv retrieval tools into cross-problem unification while keeping the deterministic local multi-hop baseline.
- Implement `DeclarationGraphProvider` (`src/audit.ts`) to feed external Lean declaration dependency graphs into deterministic semantic Review Cones and alignment tracking.
- Add experimental ablation modes with recorded interventions and identical task/seed budgets. Do not infer statistical significance from one fixture.

The exported functions are source-level TypeScript interfaces, not a stable public semver API. Workbench checkpoints use `pi-math/workbench-v2` with a pure, lossless in-memory upgrader (`migrateWorkbenchV1toV2`) for historical `pi-math/workbench-v1` objects; unknown versions fail closed.
