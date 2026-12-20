# User guide

New to models or agents? Begin with the [step-by-step onboarding guide](ONBOARDING.md).

## What the human controls

Pi Math organizes exploration and review; humans choose the target, approve a strategy and proof architecture, judge the evidence, and accept or reject the final argument. Only explicit `/math` commands can approve a route or plan, change an existing target, promote a premise, or record acceptance. Those operations are absent from model-callable tool schemas. Ordinary Pi tools remain subject to Pi's own permissions; this extension is not a security boundary against a parent agent with general shell access.

At each gate, use `/math status` and `/math export`. The Markdown dossier contains the draft, assumptions, section review, knowledge and prior attempts. The JSON contains full requests/responses, objections and their resolutions, aggregation ancestry, snapshots of discovery weights and premises, and executed evidence. Each decision records a reason and the current artifact's hash.

## Commands

| Command | Effect |
| --- | --- |
| `/math help` | Show grouped command reference. |
| `/math example` | Search the bundled Euler data offline with the algebra checker. Write a separate export while keeping the current workbench and settings intact. |
| `/math setup [preset\|current-model] [--apply]` | List or preview hosted/local presets or your active Pi model; apply writes a cautious provider merge (`models.json`), session inference settings, and project defaults (`.pi/math/settings.json`). |
| `/math doctor [--json]` | Check declared model/auth/scope/endpoint/context/budgets offline; show the parent separately. |
| `/math doctor --probe [--json]` | Send two bounded synthetic generation/review requests, at most 8,192 reserved output tokens; hosted calls may be billed. |
| `/math start <question>` | Start a proof project; archive the previous proof into `pastRuns` and reset proof-scoped alignments (retaining `theory.*` alignments). |
| `/math status` | Inspect the current branch's state, gate obligations/tasks, section failures/objections, review-cone alignment, and past-run count. |
| `/math show [route\|plan [--json]\|section <id>\|draft]` | Inspect the full route strategy, proof plan (or copyable edit JSON via `--json`), section draft/objections, or assembled proof inline without exporting. |
| `/math challenge <id> [--file @example.json]` | Ask a fresh worker for a counterexample or check a project file offline. A checked violation opens a major objection. |
| `/math correct <id> <guidance>` | Preview a replacement for one lemma and its local review. Further guidance refines the pending preview. |
| `/math correct <id> --show\|--apply\|--discard` | Inspect, install or drop a preview without further model calls. Application requires a complete, reviewed replacement. |
| `/math step` | Advance one phase or one eligible wave of sections. |
| `/math run` | Advance until a human gate, completion, limit, or failure. |
| `/math approve [reason]` | Approve the current route or plan. |
| `/math accept <reason>` | Record final human acceptance after global review. Resolve all current major or fatal objections and reachable disputes first. |
| `/math reexplore <reason>` | Archive the current attempt and search again, passing your reason to the next exploration worker as human guidance. |
| `/math amend <new target>` | Archive (when work exists) and invalidate the old argument; start exploration on a new target. Existing explicit assumptions are retained; use a new project if those should change. |
| `/math retry <reason>` | Reset exhausted local attempt counters on a blocked plan; preserve accepted sections. |
| `/math edit <plan\|section <id>\|steer <id>> [--file @path] [--pin\|--unpin] [--force-rebase <reason>] [<text>]` | Human-only co-authoring, pinning, or steering with minimal transitive invalidation (`reviseGraph`) and scoped per-section/whole-proof `baseArtifactHash` locking on file imports. Steering a failed/blocked section automatically resets its retry counter and resumes `solve`. |
| `/math object <list\|add\|respond\|override> ...` | Inspect objections, add a sourced human objection (positional or `--section <id> --severity <...> --scope <...>` flags), submit a rebuttal, or record a non-destructive visible override (supports unique ID prefixes). |
| `/math audit [cone [id]\|align <id> <reason>\|dispute <id> <reason>]` | Compute the deterministic semantic Review Cone (suppressing internal proof-body bulk) and record hash-bound `human-aligned` / `disputed` status (supports unique ID prefixes; disputed nodes block `/math accept` until resolved and re-aligned). |
| `/math dataset <JSON path>` | Replace the discovery environment, retaining its previous run. |
| `/math discover [run\|policy <symbolic\|model>\|promote-def <name> <reason>]` | Execute one discovery round, run a bounded episode, toggle `discoveryPolicy` without altering inference settings, or promote a proposed definition into the typed AST vocabulary. |
| `/math use-conjecture` | Start a proof project from the last conjecture using the exact premises from that discovery round (never circularly assuming a newly promoted conjecture), carrying active definitions and any MECA mechanism hypothesis into initial knowledge. |
| `/math premise <reason>` | Promote the last machine-checked conjecture to background knowledge. |
| `/math theory [list\|show\|add\|promote [--pin]\|pin\|unpin\|deprecate]` | Manage the cross-project hash-addressed Theory Registry and bounded active working set (supports unique ID prefixes; definitions/abstractions require concrete witnesses and non-examples before promotion; promoting a `proposed` entry upgrades its evidence class to `human-reviewed`). |
| `/math abstract <generalize\|refactor\|unify <ref1> <ref2> ...>` | Run lean post-proof vertical digestion (`generalize`, `refactor`) or cross-problem anti-unification (`unify`) into strictly unverified candidate theory entries. |
| `/math runs` | List archived proof/discovery runs in `pastRuns` with short hash prefixes ready for `/math abstract unify`. |
| `/math sessions` | List recoverable project checkpoints recorded in `.pi/math/sessions.json`. |
| `/math restore <hash>` | Restore a validated checkpoint from `.pi/math/objects/` by unique hash prefix into the current Pi session branch. |
| `/math config [JSON path [--replace]]` | Display settings (read-only), or load settings from a validated JSON file and persist as project defaults. If `inference` is omitted from the file, existing inference settings (`localOnly`, model overrides, widths) are preserved unless `--replace` is passed. |
| `/math profile single` / `compact` / `paper` | Set tree widths to `[1]` / `[4,2,1]` / `[16,8,5,1]` (2, 14, or 60 calls/stage with 1 reviewer) and persist as project defaults. |
| `/math export [--blueprint] [--card]` | Create a fresh export directory containing `research.md`, `research.json`, `proof.tex`, `review-cone.md`, `blueprint.md`, `collaboration-card.md`/`.json` and an individual `certificate-round-N.json` for each algebraically certified discovery round. |
| `/math cancel` | Abort work and retain completed checkpoints. |

Paths are relative to the current Pi project, may have a leading `@`, and must resolve inside that project. Input JSON is limited to 2 MB. Use quotation marks around paths containing spaces. Read-only commands (`/math status`, `/math show`, `/math config`, offline `/math doctor`, `/math setup` previews, `/math theory list|show`, `/math object list`, `/math audit cone`, `/math runs`, `/math sessions`) can run even while `/math run` is executing. The LaTeX export wraps the model's raw mathematical body; it is a draft to inspect and edit, not an automatically compiled or verified document.

### Troubleshoot a proof session

Start with `/math status`. If a strategy exists, compare `/math show route` with `/math object list`. A gate model can recommend the route while its critic still has a serious objection. See the [tree example](ONBOARDING.md#when-a-route-returns-to-exploration) for a complete recovery sequence.

| Symptom | Check and next action |
| --- | --- |
| Strategy changed the target or hypotheses | Compare the worker's `target` and `hypotheses` with `task.problem` and `task.assumptions`. With `/math start`, conditions live in the target and the separate list is `[]`. Preserve that empty list. If retries fail, include this instruction in `/math reexplore <reason>`. |
| Reviewer attempted to resolve an unknown objection | Only full IDs from `inheritedObjections` are valid in `resolved`. With no inherited objections, return `[]`. Put new claims in `issues`. Check the failed review in the export before another step. Unique prefixes work in human commands only. |
| A reviewer mentions an unfamiliar claim | Compare the strategy in `state.proof.strategy.value`, the curator output and the relevant critic call in the same `research.json`. The gate now receives the current strategy and its objections. Curated notes remain unverified. In the [analysis session](https://github.com/hammer/pi-math/issues/24#issuecomment-7876403427), the curator supplied a false witness absent from the strategy. |
| A probe passes, but a proof ends with `length` | Reasoning and final text share the output allowance. Inspect the reported tokens, final text length and cap. Check the [server context, Pi limits and timeout](LOCAL-MODELS.md#fm-pochi-on-vllm) together. A short probe tests the connection. |
| Exploration round limit reached | Check `inference.maxRounds` in `/math config`. Re-exploration alone preserves the count. To continue, load a complete settings file with a higher limit, then use `/math reexplore <reason>` and `/math step`. |
| Local retry limit reached | Inspect the failed section with `/math show section <id>`. Use `/math edit steer <id> <guidance>` to focus the repair or `/math retry <reason>` to reset unfinished section attempts. |

After `/math export`, run this optional command in the printed directory. It lists worker roles, provider stops, reported output tokens, final text lengths and errors in order. A dash means the field is absent. Older exports may lack stop reasons and failed-call usage. Errors can contain problem text, so keep the output private.

```sh
jq -r '.audit[].value | [.role, (.response.stopReason // "-"), (.response.usage.output // "-"), (if .response then (.response.text | length) else "-" end), (.error // "-")] | @tsv' research.json
```

### Test and repair a lemma

Suppose the approved plan has a section called `roots` whose draft says “If x² = 1 then x = 1.” The [example file](../examples/proof-search/square-root.json) quotes that sentence, encodes the premise and conclusion, and asks Pi Math to try three integers. Run these commands from a checkout with that draft, or copy the example into your project and adapt the quote and test to your claim.

```text
/math show section roots
/math challenge roots --file @examples/proof-search/square-root.json
/math object list
/math correct roots Factor x²−1. Include both roots and check them in the equation.
/math correct roots --show
```

The premise excludes zero. One satisfies the conclusion. **Minus one falsifies it.** The checker attaches the example to the quoted section and reopens that section and its dependents. Other branches keep their reviews. A pinned section keeps its text and the objection blocks acceptance. To let the writer change it, use `/math edit section roots --unpin` on its own.

The correction uses one writer call and one fresh critic call, even with a larger profile. They receive the prior draft, the assigned claim, the declared prerequisite claims and outstanding objections. Inspect the proof, gaps and proposed resolutions. Repeat `/math correct roots <more guidance>` to refine it, or use `/math correct roots --discard`. A saved preview survives session restoration. Changes to the underlying proof make it stale.

When the corrected argument establishes both directions and the review is clear, continue with

```text
/math correct roots --apply
/math run
/math show draft
/math object list
```

Application preserves previous drafts, records your decision and reopens dependent work. The proof needs a fresh global review and human acceptance. A critic cannot dismiss a counterexample while the challenged wording remains. If the test misrepresents the mathematics, record the specific reason with `/math object override <id> <reason>`. The original evidence remains available in the exported `research.json`.

#### What the checker verifies

Omit `--file` to ask a fresh worker for one example. This sends the task, assumptions, dependency claims and section body to the configured worker. The worker sees no prior reviews. A file check uses zero model calls. Ordinary global verification can also submit up to four examples per draft during its existing calls.

Each file has an exact `quote`, an `explanation` of the proposed connection and a `test`. Inputs are data. The checker executes no user or model code.

| Test | Local check |
| --- | --- |
| [`integer`](../examples/proof-search/square-root.json) | Enumerate at most 4,096 assignments and look for true premises with a false conclusion. Expressions use `var`, `int`, `add`, `sub`, `mul`, `eq`, `not`, `and` and `implies` with exact integer arithmetic. |
| [`interior`](../examples/proof-search/interior.json) | Opposite outermost points force the enclosing ball to be centered at zero. If zero is in the set, its one-point support can lie strictly inside. |
| `positive` | With the same center certificate, check a separating normal. For points `[[-1,0],[1,0],[0,1]]` and normal `[0,1]`, a zero mean forces the third contact's weight to vanish. |
| [`tie`](../examples/proof-search/tied-weights.json) | Validate positive centered weights and an affine relation on a common sphere. Cross-multiply to detect tied minimum ratios in the support reduction. |

The checker decides the encoded calculation. **You must check that the test captures the quoted inference and all its hypotheses.** A failed search, an inapplicable example or an abstaining model provides no proof. A shortened or changed quote must be matched to the current draft before replay.

### Edit a proof and resolve objections

`/math edit section base For n=1, the sum is 1=1^2.` replaces the entire section body. Use `/math edit section base --file @"my notes.md"` for multiline text. By default the section is pinned and dependent sections reopen. Edits and steering at `awaiting-plan` keep the gate open. Approve explicitly after inspection, even if you wrote all the sections yourself.

Keep both headers in a section template. The base hash detects changes since export. The target hash checks the theorem and assumptions even on a forced rebase. Older files without a target header lack that check, so export a fresh blueprint when possible. If you have compared a stale file with the current proof, supply a reason as in `/math edit section base --file @base.md --force-rebase Compared the indexing with the revised plan`. The decision log records that reason.

Use `/math object list` to inspect objections. A response records an argument. A serious objection remains blocking until reviewers explicitly resolve it or you use `/math object override <id> <reason>`. A dispute on a reachable proof body is visible even when the review cone would normally hide that body. After reviewing the concern, record `/math audit align <id> <reason>`. A changed body makes its prior alignment stale.

### JSON templates for `/math edit plan` and `/math theory add`

Run `/math show plan --json` (or copy the `Plan Co-Editing JSON Template` block from `blueprint.md`) to generate a hash-locked file for `/math edit plan --file @plan.json <reason>`:

```json
{
  "baseArtifactHash": "<64-char sha256 from /math show plan --json>",
  "problem": "<exact target statement>",
  "assumptions": [],
  "plan": {
    "title": "Proof title",
    "abstract": "Short summary",
    "conclusionId": "s2",
    "sections": [
      { "id": "s1", "title": "Setup", "task": "Prove setup lemma", "dependsOn": [], "obligations": [] },
      { "id": "s2", "title": "Conclusion", "task": "Deduce main claim", "dependsOn": ["s1"], "obligations": [] }
    ]
  }
}
```

Use a new ID for `/math theory add @entry.json`. Existing entries cannot be replaced by import. Imported entries start with candidate status, proposed evidence and empty reuse history. The extension rejects stronger evidence labels. Required fields include `id`, `kind` (`definition`, `abstraction`, `interface`, `lemma`, `analogy`, `obstruction`, `failure`, `reference`), `title`, `statement`, `hypotheses`, and `sources` (definitions/abstractions/interfaces also require at least one concrete `witnesses` item and one `nonExamples` item before `/math theory promote`):

```json
{
  "id": "thales-diameter-lemma",
  "kind": "lemma",
  "title": "Thales Right-Angle Diameter Criterion",
  "statement": "A point D lies on the circle with diameter XY iff DX ⊥ DY.",
  "hypotheses": ["X and Y are distinct points in the Euclidean plane"],
  "witnesses": [{ "label": "Unit circle", "detail": "D=(0,1) lies on the circle with diameter (-1,0)-(1,0)." }],
  "nonExamples": [{ "label": "Acute vertex", "violatedAxiom": "DX ⊥ DY", "detail": "D=(0,2) lies outside the circle." }],
  "sources": ["human:custom-notes"]
}
```

## Tools for the parent agent

| Tool | Actions / input |
| --- | --- |
| `math_research` | `start`, `status`, `step`, `run`; optional exact problem and explicit assumptions when starting. Cannot replace an existing project. |
| `math_discover` | `import`, `status`, `step`, `run`; import a project-local dataset. Cannot replace an existing environment. |
| `math_check` | JSON expression AST, checked against the current dataset's premises. Produces exact empirical evaluation plus independently validated prover feedback. |
| `math_note` | An unverified lemma, failure, reference or observation with hypotheses, sources and caveats. |

Tool text is capped at 12,000 characters and points to the full checkpoint. The parent receives at most 9,000 characters of branch context before a turn. Complete records remain on disk. This prevents a long audit from filling every conversational context.

## Configuration and budgets

For models, start with [the supplied preset examples](../examples/providers) and [generation reference](MODELS.md#generation-settings). `/math setup` replaces only inference settings; it preserves discovery/Lean settings, and local presets enforce loopback worker endpoints with no redirect fallback. Select the parent separately in `/model`.

Use `/math discover policy symbolic` to change only discovery policy. Loading [symbolic-config.json](../examples/symbolic-config.json) preserves inference because the file omits it. Other omitted settings, including Lean, reset to defaults. A file with an `inference` block replaces the worker settings. `--replace` resets omitted inference settings too.

The following file configures model-backed discovery and a compact tree. By default each synthesis call samples independently. To give every draft a turn when enough slots are available, add `"grouping": "balanced"` inside `inference`. Each layer shuffles its drafts once using the configured seed and deals consecutive groups, wrapping around as needed. Two groups of three will see all four original drafts. A single group of three can still miss a fourth draft. This setting leaves single mode and the call count unchanged. See [proof search experiments](EVALUATION.md#compare-proof-search-strategies) for the separate selection pilot.

```json
{
  "discoveryPolicy": "model",
  "discoveryRounds": 10,
  "inference": {
    "widths": [4, 2, 1],
    "sampleSize": 3,
    "reviewers": 1,
    "concurrency": 3,
    "maxCalls": 160,
    "maxOutputTokens": 4096,
    "maxReservedOutputTokens": 655360,
    "maxInputChars": 240000,
    "timeoutMs": 120000,
    "maxSectionAttempts": 3,
    "maxRounds": 5,
    "seed": 1729,
    "models": {}
  },
  "lean": null
}
```

Limits are shared across all workers in **one step/run invocation**. A later invocation starts a fresh inference budget and keeps the proof rounds and local attempts. Only a completed exploration consumes a round. A failed curator call can leave a saved strategy in `gate`. Per-role generation fields merge default → stage → suffix → full role. Model overrides resolve as whole entries. The parent thinking setting is independent of the workers.

Each dispatched call reserves its resolved maximum output tokens even if it fails or returns less. In a stage tree, a schema or local validation error can trigger a corrected draft, synthesis or review, up to `maxSectionAttempts` total attempts per slot including the first. Every attempt has its own reservation and audit record. An invalid critic response retries that review without regenerating the candidate. A persistent error stops the stage. Provider failures, malformed JSON and length stops receive no automatic retry.

`timeoutMs` is a per-request deadline, 120,000 ms by default and configurable from 10 to 86,400,000 ms. A timeout cancels the invocation, including queued calls. The adapter preserves the provider's stop reason, effective settings, final text and reported usage when a response arrives, including a length stop. Read `error` before using any response. A truncated response can contain valid-looking JSON.

These are call/output limits, not a dollar cap. Input tokens, provider thinking-token conventions and cancellation billing depend on the provider. Reported usage/cost is recorded when supplied; interrupted calls may not report a charge. A run can stop midway through a stage. Completed artifacts remain auditable; an incomplete aggregation is recomputed on retry. Completed proof sections survive unrelated failures.

`/math doctor` checks the minimum cost of each proof tree against both invocation limits, using the generation, synthesis and critic output caps. An impossible tree stops before dispatch. For example, `paper` with the local Ollama preset needs 60 calls and 245,760 reserved output tokens per tree, exceeding the preset’s 32 calls and 131,072 tokens. Try `/math profile single`. A tree that fits can still use up the remaining budget in a run with parallel sections or retries.

For widths `w` and `r` reviewers, a stage costs `sum(w) * (1+r)` calls, before special curation calls. The compact default costs 14 and the paper profile 60 with one reviewer. The first paper's exploration setting `[32,16,8,5,1]` costs 124. Changing profiles leaves spending limits intact. The `single` profile also selects one reviewer. Widths end in one root; the sample size is clipped to the previous level's width. Each group samples independently without replacement internally, so groups may overlap. The same seed controls sampling, not provider randomness or asynchronous scheduling.

Model overrides use `{ "provider": "...", "id": "..." }` values in `inference.models`. Resolution order is full role (for example `section/critic`), role suffix (`critic`), stage (`section`), `default`, then Pi's selected model. Use IDs shown by your installed Pi registry. All chosen models must lie within the session's scoped models when a scope is configured.

## Discovery and proof feedback

The `model` policy delegates search choices to isolated model calls. The `symbolic` policy uses a deterministic bounded enumerator and simple feedback rules; it can run offline. Neither policy is a trained MADDPG implementation. The default prover checks exact linear consequences of supplied premises over integer-valued features, using rational coefficient certificates. Unsupported nonlinear goals return `unknown`.

To use Lean, first prepare a **trusted local Lake project** with mathlib and a working `lake env lean`. Put a settings file inside your research project, for example:

```json
{
  "discoveryPolicy": "model",
  "lean": {"project": "/absolute/path/to/your/mathlib-project", "timeoutMs": 30000}
}
```

The prover translates the bounded integer AST itself; it never runs model-written Lean or shell commands. It invokes `lake env lean` with an argument array, applies time/output bounds, records the source hash and compiler output, and checks the theorem's axiom report. The trusted project and its compiler remain part of the evidence boundary. The tactic is intentionally small and many true statements return unknown.

## Sessions and recovery

Checkpoints are immutable SHA-256-addressed JSON objects. Pi custom entries store only references to them. Restoration walks `sessionManager.getBranch()`, so navigating to another branch does not reuse a global latest snapshot. Work is cancelled and awaited before switching/forking/navigating; late writes are rejected by a session epoch guard. Starting another question archives the previous state into `pastRuns` (inspectable with `/math runs`).

Because Pi `0.85.1` only flushes a session `.jsonl` file after the first ordinary assistant reply, `pi-math` also maintains a read-only recovery ledger in `.pi/math/sessions.json` and project default settings in `.pi/math/settings.json` (used only when starting a fresh session with no branch checkpoint; Pi's branch entries always remain authoritative). If a `/math`-only session exits before Pi flushes its session file, run `/math sessions` and `/math restore <hash>` in a new session to recover any checkpoint directly into your branch.

Keep `.pi/math/objects` and the associated Pi session together. A missing, modified or invalid checkpoint fails closed with a visible error. Exports embed the referenced audit/evidence objects for offline review. A fresh project/session can start clean work without deleting previous evidence.

If a provider returns invalid JSON or a section exhausts attempts, read the error and inspect the export. Adjust the model, budget or strategy as appropriate. `/math retry` is for exhausted section work; `/math reexplore` changes the mathematical route. Formal proof outcomes never turn a free-form proof draft into a certified theorem automatically.
