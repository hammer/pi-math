# Pi Math command reference

[First session](ONBOARDING.md) · [Troubleshooting](#troubleshoot-a-proof-session) · [Correct a lemma](#test-and-repair-a-lemma) · [Budgets](#configuration-and-budgets) · [Recovery](#sessions-and-recovery)

## What the human controls

You set the target, approve a strategy and plan, decide on edits and judge the final argument. Only slash commands can grant those approvals, change an existing target, promote a premise or apply a correction. The [four tools exposed to the parent model](#tools-for-the-parent-agent) cannot grant approval. Pi's other tools have their own permissions.

Use `/math status` to see the current phase and `/math show` to inspect the work. You can [export at any phase](#sessions-and-recovery). Keep these records private. They can include the complete requests, responses, earlier runs and objections.

## Commands

Enter these commands **inside Pi**. Angle brackets mark values to supply. Square brackets mark optional arguments. Use `/math help` for the short list.

### Setup and diagnostics

| Command | Effect |
| --- | --- |
| `/math example` | Search the bundled Euler data offline and write a separate export. Your current work stays intact. |
| `/math setup [preset\|current-model] [--apply]` | List or preview recipes. Applying a preset can update Pi's `models.json`. `current-model` reuses the selected model. Both save worker settings. |
| `/math doctor [--json]` | Check the configured models, credentials, endpoints, context and budgets offline. Inspect the parent model separately. |
| `/math doctor --probe [--json]` | Send two synthetic requests with at most 8,192 reserved output tokens in total. Hosted calls can incur charges. |
| `/math config [path [--replace]]` | Show the settings or load a project JSON file. See [how omitted fields behave](#configuration-and-budgets). |
| `/math profile single`, `compact` or `paper` | Choose a proof tree. With one reviewer these cost 2, 14 or 60 calls per stage before retries and curation. |
| `/math cancel` | Stop active work and retain completed checkpoints. |

### Write and review a proof

| Command | Effect |
| --- | --- |
| `/math start <question>` | Archive the previous proof and start a new one. Retain theory alignments. |
| `/math status` | Show the phase, next action, obligations, section failures, objections and disputes. |
| `/math step` | Advance one phase or one group of eligible sections. This can make several calls. |
| `/math run` | Continue until a human decision, completion, limit or failure. |
| `/math show route`, `/math show plan` | Inspect the strategy or plan. Add `--json` to `show plan` to get an edit template. |
| `/math approve [reason]` | Approve the displayed route or plan. |
| `/math show section <id>`, `/math show draft` | Read one section and its objections, or the assembled argument. |
| `/math accept <reason>` | Record human acceptance after global review. Resolve blocking objections and reachable disputes first. |
| `/math retry <reason>` | Reset local attempts on an eligible blocked plan. Retain accepted sections. |
| `/math reexplore <reason>` | Archive this attempt and pass the reason to the next exploration worker. The round count carries over. |
| `/math amend <new target>` | Restart exploration for a new statement. Explicit assumptions carry over. Use a new project to change them. |

### Challenge, correct or edit

Use the section IDs from `/math show plan`. [Worked correction](#test-and-repair-a-lemma) · [Editing and objections](#edit-a-proof-and-resolve-objections)

| Command | Effect | Model calls |
| --- | --- | ---: |
| `/math challenge <id>` | Ask a fresh worker for a counterexample and check it locally. | 1 |
| `/math challenge <id> --file @example.json` | Check a supplied example. A violation opens a major objection. | 0 |
| `/math correct <id> <guidance>` | Draft and review a replacement. More guidance refines the preview. | 2 |
| `/math correct <id> --show`, `--apply` or `--discard` | Read, install or drop the preview. | 0 |
| `/math edit steer <id> <guidance>` | Guide the next attempt. An accepted section and its dependents reopen immediately. Steering a failed section resets its attempts. | 0 |
| `/math edit section <id> <text>` | Replace the body directly. Use `--file @path` in place of text for a file. | 0 |
| `/math edit section <id> --pin` or `--unpin` | Change the pin without rewriting the section. | 0 |
| `/math edit plan --file @plan.json <reason>` | Apply an edited plan and reopen affected work. | 0 |
| `/math object list` | Read the objections and their current dispositions. | 0 |
| `/math object add --section <id> <claim> [:: <reason>]` | Record a human objection. This defaults to major severity. | 0 |
| `/math object respond <id> <argument>` or `override <id> <reason>` | Record a response or explicitly waive the block. Both preserve the objection. | 0 |
| `/math audit cone [id]` | Inspect the assumptions, definitions and claims reachable from the conclusion or a selected item. | 0 |
| `/math audit align <id> <reason>` or `dispute <id> <reason>` | Record agreement or a dispute against that revision. | 0 |

### Discover conjectures and reuse work

| Command | Effect |
| --- | --- |
| `/math dataset <path>` | Load a [dataset](DATA.md) and archive the previous discovery run. |
| `/math discover policy symbolic` or `model` | Choose offline enumeration or model search without changing inference settings. |
| `/math discover [run]` | Take one discovery round, or run a bounded search with `run`. |
| `/math discover promote-def <name> <reason>` | Add a proposed definition to the expression language. |
| `/math use-conjecture` | Start a proof using the last conjecture and its original premises, including any active definitions in the initial knowledge. |
| `/math premise <reason>` | Promote the last machine-checked conjecture to background knowledge. |
| `/math theory list`, `show <id>` or `add @entry.json` | Inspect reusable entries or import a [candidate](#theory-entry). |
| `/math theory promote <id> [--pin] <reason>`, `pin <id>`, `unpin <id>` or `deprecate <id> <reason>` | Record a human review, manage the active set or retire an entry. |
| `/math abstract generalize` or `refactor` | Ask workers to generalize the argument or extract reusable parts. The results start unverified. |
| `/math abstract unify <ref1> <ref2> ...` | Look for structure shared by several problems. Use `current` or a saved run hash. |
| `/math runs` | List archived proof and discovery runs with short hashes. |

### Save and restore

| Command | Effect |
| --- | --- |
| `/math sessions` | List recoverable project checkpoints. |
| `/math restore <hash>` | Restore a validated checkpoint by unique prefix into this session branch. |
| `/math export [--blueprint] [--card]` | Write a fresh export directory. [See which files to open](#sessions-and-recovery). |

Input paths resolve inside the current Pi project. Quote paths with spaces, for example `@"my notes.md"`. Project input files have a 2 MB limit. While a run is active you can still use `/math status`, `/math show`, `/math object list` and other read-only commands.

## Troubleshoot a proof session

Start with `/math status`. If a strategy exists, compare `/math show route` with `/math object list`. A gate model can recommend the route while its critic still has a serious objection. See the [tree example](ONBOARDING.md#when-a-route-returns-to-exploration) for a complete recovery sequence.

| Symptom | Check and next action |
| --- | --- |
| Strategy changed the target or hypotheses | Compare the worker's `target` and `hypotheses` with `task.problem` and `task.assumptions`. With `/math start`, conditions live in the target and the separate list is `[]`. Preserve that empty list. If retries fail, include this instruction in `/math reexplore <reason>`. |
| Reviewer attempted to resolve an unknown objection | Only full IDs from `inheritedObjections` are valid in `resolved`. With no inherited objections, return `[]`. Put new claims in `issues`. Check the failed review in the export before another step. Unique prefixes work in human commands only. |
| A reviewer mentions an unfamiliar claim | Compare the strategy in `state.proof.strategy.value`, the curator output and the relevant critic call in the same `research.json`. The gate now receives the current strategy and its objections. Curated notes remain unverified. In the [analysis session](https://github.com/hammer/pi-math/issues/24#issuecomment-7876403427), the curator supplied a false witness absent from the strategy. |
| A probe passes, but a proof ends with `length` | Reasoning and final text share the output allowance. Inspect the reported tokens, final text length and cap. Check the [server context, Pi limits and timeout](LOCAL-MODELS.md#fm-pochi-on-vllm) together. A short probe tests the connection. |
| Exploration round limit reached | Check `inference.maxRounds` in `/math config`. Re-exploration alone preserves the count. To continue, load a complete settings file with a higher limit, then use `/math reexplore <reason>` and `/math step`. |
| Local retry limit reached | Inspect `/math show section <id>`. If a draft exists, try `/math correct <id> <guidance>`. Otherwise steer the next attempt or use `/math retry <reason>` to reset unfinished sections. |
| Challenge says the quote is absent | Copy the exact text from the current section, including punctuation. Check that the test still applies to this revision. A challenge requires a current draft. |
| Correction is blocked | Read `/math correct <id> --show`. Resolve prerequisite objections first. For a pinned target, run `/math edit section <id> --unpin` on its own. |
| Preview is stale | Discard it with `/math correct <id> --discard`. Review the current section before requesting a fresh proposal. |

After `/math export`, run this optional command in the printed directory. It lists worker roles, provider stops, reported output tokens, final text lengths and errors in order. A dash means the field is absent. Older exports may lack stop reasons and failed-call usage. Errors can contain problem text, so keep the output private.

```sh
jq -r '.audit[].value | [.role, (.response.stopReason // "-"), (.response.usage.output // "-"), (if .response then (.response.text | length) else "-" end), (.error // "-")] | @tsv' research.json
```

## Test and repair a lemma

Use this workflow after approving the plan, once the target section has a draft. You can request a correction directly if you already know what needs changing. For a saved CLI experiment, follow [the plan report workflow](PROOF-PLANS.md#correct-one-lemma-in-a-saved-experiment).

### 1. Test a specific inference

Suppose a proof about integer roots has a section called `roots` containing “If x² = 1 then x = 1.” The [example file](../examples/proof-search/square-root.json) quotes this exact sentence. In your own proof, substitute the actual section ID and adapt both the quotation and the test. You can also [run the arithmetic without a Pi session](VERIFY.md#replay-a-counterexample-offline).

```text
/math show section roots
/math challenge roots --file @examples/proof-search/square-root.json
/math object list
```

The premise excludes 0. The conclusion holds for 1. **The assignment x = −1 satisfies x² = 1 and falsifies x = 1.**

| Result | What happens next |
| --- | --- |
| `counterexample` | Pi Math records a major objection, invalidates the global verdict and reopens the section and its dependents. Independent sections keep their reviews. A pinned target keeps its text and the objection blocks acceptance. |
| `inconclusive` | The search found no violation or the worker supplied no example. The proof status stays unchanged. |
| `inapplicable` | No assignment met the premises or the geometric test lacked a required condition. Recheck the example. The proof status stays unchanged. |

A challenge tests the **current** draft. Once the section reopens, `/math show section roots` shows its previous draft. The correction can use that draft and the new objection. If you disagree with the proposed connection, record your reasoning in the [objection ledger](#edit-a-proof-and-resolve-objections).

### 2. Preview a replacement

Correct prerequisites first. They need accepted drafts with no blocking local objections. For a pinned target use `/math edit section roots --unpin` before requesting a correction.

```text
/math correct roots Factor x²−1. Include both roots and check them in the equation.
/math correct roots --show
```

The preview uses one writer and one fresh critic, even with a larger profile. They get the prior draft, assigned claim, prerequisite claims and relevant objections. Check for the factorization $(x-1)(x+1)=0$, the two possible roots and a check of each root in the equation.

There is one pending preview per proof. Repeat `/math correct roots <more guidance>` to refine it or use `/math correct roots --discard` to drop it. Each refinement uses another pair of calls. Restoring the checkpoint restores the preview. Changing the proof or its inference settings makes the preview stale.

### 3. Apply and review

Only a complete, gap-free replacement with an accepting review and no blocking objections can be applied. A critic cannot clear a checked counterexample while the challenged wording remains unchanged.

```text
/math correct roots --apply
/math run
/math status
```

Application preserves the previous draft and review history, records your decision and reopens dependent work. The next run revisits unfinished sections and global verification. At `awaiting-acceptance` read `/math show draft`, `/math object list` and `/math audit cone` before deciding whether to accept.

### What the checker verifies

Omit `--file` to ask a fresh worker for one example. This sends the task, assumptions, dependency claims and section body to the configured worker. The worker sees no prior reviews. A file check uses zero model calls. Ordinary global verification can also submit up to four examples per draft during its existing calls.

Each file has an exact `quote`, an `explanation` of the proposed connection and a `test`. Inputs are data. The checker executes no user or model code.

| Test | Local check |
| --- | --- |
| [`integer`](../examples/proof-search/square-root.json) | Enumerate at most 4,096 assignments and look for true premises with a false conclusion. Use the [expression grammar](DATA.md#expression-grammar) with explicit variables and exact integer arithmetic. |
| [`interior`](../examples/proof-search/interior.json) | Opposite outermost points force the enclosing ball to be centered at zero. If zero is in the set, its one-point support can lie strictly inside. |
| `positive` | With the same center certificate, check a separating normal. For points `[[-1,0],[1,0],[0,1]]` and normal `[0,1]`, a zero mean forces the third contact's weight to vanish. |
| [`tie`](../examples/proof-search/tied-weights.json) | Validate positive centered weights and an affine relation on a common sphere. Cross-multiply to detect tied minimum ratios in the support reduction. |

The checker decides the encoded calculation. **You must check that the test captures the quoted inference and all its hypotheses.** A finite search alone cannot establish a universal statement. The [Pochi trial](POCHI-PLAN-TRIAL.md#offline-replay-after-the-trial) shows how the geometric checks apply to specific drafts.

## Edit a proof and resolve objections

`/math edit section base For n=1, the sum is 1=1^2.` replaces the entire section body. Use `/math edit section base --file @"my notes.md"` for multiline text. By default the section is pinned and dependent sections reopen. Edits and steering at `awaiting-plan` keep the gate open. Approve explicitly after inspection, even if you wrote all the sections yourself.

Keep both headers in a section template. The base hash detects changes since export. The target hash checks the theorem and assumptions even on a forced rebase. Older files without a target header lack that check, so export a fresh blueprint when possible. If you have compared a stale file with the current proof, supply a reason as in `/math edit section base --file @base.md --force-rebase Compared the indexing with the revised plan`. The decision log records that reason.

To flag a gap in prose, use `/math object add --section step Justify the last addend :: The indexing formula is missing.` The default severity is `major`. A serious section objection immediately reopens the section and its dependents. The positional form is `/math object add <severity> <scope> [sectionId] <claim> [:: <reason>]`. Choose `minor`, `major` or `fatal` and a scope of `artifact`, `target`, `strategy` or `section`.

Use `/math object list` to find an ID. A unique prefix works. A response records an argument and leaves the objection open. A serious objection blocks acceptance until reviewers resolve it or you explicitly override it. For example, if a test omitted a hypothesis, describe that omission with `/math object override <id> <reason>`. The objection stays visible.

`/math audit dispute <id> <reason>` separately flags an item in the dependency graph. A reachable dispute blocks acceptance. After reviewing the concern, record `/math audit align <id> <reason>`. A changed body makes its prior alignment stale.

### Edit a plan from JSON

Save the output of `/math show plan --json` as `plan.json`. You can also copy the template from `blueprint.md`. Preserve the real hash, target, assumptions and required obligation IDs. The following sketch shows how to make `s2` depend on `s1`. Apply your file with `/math edit plan --file @plan.json <reason>`.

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

### Theory entry

Import a project file with `/math theory add @entry.json`. Use a new ID. An import starts as a proposed candidate with empty reuse history. Promotion records a human review. Definitions, abstractions and interfaces need at least one witness and one non-example before promotion.

Supply `id`, `kind`, `title`, `statement`, `hypotheses` and `sources`. The kinds are `definition`, `abstraction`, `interface`, `lemma`, `analogy`, `obstruction`, `failure` and `reference`.

```json
{
  "id": "thales-diameter-lemma",
  "kind": "lemma",
  "title": "Thales Right-Angle Diameter Criterion",
  "statement": "A point D distinct from X and Y lies on the circle with diameter XY iff DX ⊥ DY.",
  "hypotheses": ["X, Y and D are pairwise distinct points in the Euclidean plane"],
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

**Settings changes also affect the active proof.** Applying `/math setup`, loading `/math config <path>` or choosing `/math profile` updates worker settings in the active proof and saves project defaults. Inspect or discard a correction preview before switching settings. Check `/math doctor` after changes.

[Setup presets](../examples/providers) replace inference settings and preserve discovery and Lean settings. Local presets restrict workers to loopback endpoints and refuse redirects. Select the parent separately in `/model`. See the [generation reference](MODELS.md#generation-settings) for worker-specific controls.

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

Limits are shared by all workers in **one command**. Each `/math step`, `/math run`, model challenge or correction preview starts a fresh call and output budget. Proof rounds and local attempt counts persist across invocations. Only a completed exploration consumes a round. A failed curator call can leave a saved strategy in `gate`. Per-role generation fields merge default → stage → suffix → full role. Model overrides resolve as whole entries. The parent thinking setting is independent of the workers.

Each dispatched call reserves its resolved maximum output tokens even if it fails or returns less. In a stage tree, a schema or local validation error can trigger a corrected draft, synthesis or review, up to `maxSectionAttempts` total attempts per slot including the first. Every attempt has its own reservation and audit record. An invalid critic response retries that review without regenerating the candidate. A persistent error stops the stage. Provider failures, malformed JSON and length stops receive no automatic retry.

`timeoutMs` is a per-request deadline, 120,000 ms by default and configurable from 10 to 86,400,000 ms. A timeout cancels the invocation, including queued calls. The adapter preserves the provider's stop reason, effective settings, final text and reported usage when a response arrives, including a length stop. Read `error` before using any response. A truncated response can contain valid-looking JSON.

These limits count calls and reserved output tokens. They do not cap spending. Input tokens, provider thinking-token conventions and cancellation billing depend on the provider. Reported usage/cost is recorded when supplied; interrupted calls may not report a charge. A run can stop midway through a stage. Completed artifacts remain auditable; an incomplete aggregation is recomputed on retry. Completed proof sections survive unrelated failures.

`/math doctor` checks the minimum cost of each proof tree against both invocation limits, using the generation, synthesis and critic output caps. An impossible tree stops before dispatch. For example, `paper` with the local Ollama preset needs 60 calls and 245,760 reserved output tokens per tree, exceeding the preset’s 32 calls and 131,072 tokens. Try `/math profile single`. A tree that fits can still use up the remaining budget in a run with parallel sections or retries.

For widths `w` and `r` reviewers, a stage costs `sum(w) * (1+r)` calls, before special curation calls. The compact default costs 14 and the paper profile 60 with one reviewer. The first paper's exploration setting `[32,16,8,5,1]` costs 124. Changing profiles leaves spending limits intact. The `single` profile also selects one reviewer. Widths end in one root; the sample size is clipped to the previous level's width. With default grouping, each group samples independently without replacement internally, so groups may overlap. The same seed controls sampling, not provider randomness or asynchronous scheduling.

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

**To pause**, run `/math export` and note the printed directory. To resume in the same project, use `/math sessions`, match the target and phase, then run `/math restore <hash>` and `/math status`. Use the checkpoint prefix from the session list. Restoring is offline. If a correction is pending, inspect it with `/math correct <id> --show`.

| Export file | Use it for |
| --- | --- |
| `research.md` | Read the draft, assumptions, review and previous attempts. |
| `research.json` | Inspect the state, requests, responses and evidence. Direct challenges appear in `evidence[].value`. The pending preview lives in `state.proof.correction`. |
| `proof.tex` and `review-cone.md` | Edit a LaTeX draft or inspect the claims supporting the conclusion. Review the raw proof text before compiling it. |
| `blueprint.md` | Copy revision-bound templates for plan and section edits. |
| `collaboration-card.md` and `collaboration-card.json` | Review the division of work and outstanding concerns. |
| `certificate-round-N.json` | [Verify an algebraically certified discovery round](VERIFY.md#verify-an-exported-discovery-round) separately. |

Plain `/math export` includes both the blueprint and the collaboration card. Specifying only `--blueprint` or only `--card` selects that extra alongside the core files. Keep exports private. To share one algebra calculation, consider sharing only its certificate after inspecting the statement and premises.

Keep `.pi/math/objects/` with the Pi session. Each branch refers to its own immutable checkpoints. Pi 0.85.1 can defer writing the session transcript until the first ordinary assistant reply. Pi Math also records checkpoint references in `.pi/math/sessions.json` so you can recover slash-command-only sessions. Project defaults in `.pi/math/settings.json` apply to new sessions without a branch checkpoint.

Starting another question archives the previous proof. Use `/math runs` for archived work and `/math sessions` for recoverable checkpoints. A missing, modified or invalid checkpoint produces an error. See [persistence details](ARCHITECTURE.md#persistence).
