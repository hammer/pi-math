# Pi Math

A mathematical research helper for [Pi](https://pi.dev/) that keeps a human in charge of the argument. It turns a question into a reviewed strategy, a dependency-aware proof plan, independently critiqued section drafts, and a whole-proof review. A complementary discovery loop proposes conjectures from weighted data, exposes counterexamples, and feeds executed proof outcomes back into the next search.

Implemented from the harness ideas in [Stellar Colosseum](https://arxiv.org/abs/2609.15983) and [Discovering mathematical concepts through a multi-agent system](https://arxiv.org/abs/2603.04528). See the [paper-to-code map](docs/RESEARCH.md) for mechanisms, tests, and explicit adaptations. This project does not reproduce either paper's trained policies, benchmark scores, or discoveries.

## Start here

Follow the **[beginner walkthrough](docs/ONBOARDING.md)** to choose a hosted or local model, connect it, and work through a familiar induction proof. It explains the vocabulary, expected results, and common fixes.

Already running Pi with this extension? Use `/math setup` to choose a preset, preview it with `/math setup <name>`, apply with `--apply`, then run `/math doctor`. Offline diagnostics send no inference; the optional `--probe` sends two bounded requests. Eleven presets cover hosted DeepSeek/Qwen/Kimi and local Ollama, Unsloth/llama.cpp, LM Studio, PrismML Bonsai, ds4/DwarfStar, and vLLM. Recipes are source-reviewed and mock-tested; [live hardware/model validation is still pending](docs/ONBOARDING-VALIDATION.md).

## Install

Requires **Node 22.19+** and **Pi 0.85.1** (`pi --version`); the integration is tested against that published version, and older global Pi binaries can fail silently when loading the extension. With GitHub credentials that can read this repository:

```sh
pi install git:github.com/hammer/pi-math
```

For a project-local install, pass `-l` (`pi install <source> -l`) and approve project trust in Pi when prompted (or pass `--approve` in non-interactive runs). Then start Pi, or run `/reload` in an existing session. Pi resolves the package's extension entry and runtime dependencies. Alternatively, for development (and to access `examples/*.json`):

```sh
git clone https://github.com/hammer/pi-math.git
cd pi-math
npm ci --ignore-scripts
pi -e ./src/extension.ts
```

Use a project you trust in Pi. Follow the setup guide to select a model (or use `/math setup current-model --apply` if you already authenticated a model in Pi); hosted providers need authentication and local providers need a running server. Nested workers use Pi's model registry and scoped-model restrictions. They have isolated contexts and no tools.

## Work on a proof

```text
/math start Prove that every finite subgroup of the multiplicative group of a field is cyclic.
/math run
/math show route
```

The run stops at a human gate. `/math status` summarizes the route, obligations, gateway test, objections, and review-cone alignment; `/math show [route|plan|section <id>|draft]` prints full details inline without exporting first. If the route is suitable, use `/math approve <reason>`, then `/math run`. Inspect and approve the section plan at the next gate. Further runs construct eligible sections, retry local failures, and review the assembled proof. Budgets or errors can stop a run earlier; `/math status` explains the state.

### Co-proving, semantic review, Theory Registry, and abstraction

- **Human co-authoring & steering:** Export a living blueprint with `/math export --blueprint`, edit a section in a project-local `.md` file using its scoped `<!-- pi-math-base-hash: ... -->` lock, and apply with `/math edit section <id> --file @path.md` (auto-pinning the section and invalidating only downstream dependents), or steer a section with `/math edit steer <id> <guidance>`.
- **Non-destructive objections & semantic review cone:** Inspect or inject objections with `/math object list|add|respond|override`, audit semantic bottlenecks with `/math audit cone`, and record hash-bound sign-offs with `/math audit align <id> <reason>`. Unique ID prefixes work across `object`, `audit`, and `theory` commands.
- **Persistent Theory Registry & abstraction digestion:** After a proof has accepted sections, extract hypotheses/abstractions via `/math abstract generalize` or helper lemmas via `/math abstract refactor`. Inspect with `/math theory show <prefix>`, promote and pin for reuse across future theorems with `/math theory promote <prefix> --pin <reason>`, list archived theorems with `/math runs`, and synthesize cross-theorem interfaces/analogies/obstructions with `/math abstract unify current <pastRunHash>`.
- **Acceptance & Collaboration Card:** After global review succeeds, `/math accept <reason>` records **human acceptance**, distinct from a formal certificate. `/math export [--blueprint] [--card]` writes `research.md`, `proof.tex`, `research.json`, `review-cone.md`, `blueprint.md`, and `collaboration-card.md`/`.json`.

Use `/math reexplore <reason>` when the central idea fails, or `/math amend <new target>` to change the problem and invalidate the current argument. Record reusable observations through the `math_note` tool.

The original default `[4, 2, 1]` sampling tree (`compact`) uses 14 calls/stage with one reviewer; `paper` uses `[16, 8, 5, 1]` (60 calls/stage); onboarding presets and `/math profile single` use `[1]` (2 calls/stage) for a manageable first session. Settings applied via `/math setup --apply`, `/math config`, or `/math profile` persist as project defaults in `.pi/math/settings.json` for future sessions. `/math sessions` and `/math restore <hash>` recover checkpoints from `.pi/math/` if a `/math`-only Pi session exited before Pi flushed a `.jsonl` transcript. `/math config` displays limits; `/math cancel` cancels current work. Read [configuration and budgets](docs/USAGE.md#configuration-and-budgets) before increasing widths.

## Explore conjectures

From a **git checkout of this repository** (these sample files are not copied into unrelated projects after `pi install`), an offline symbolic policy can run without model credentials:

```text
/math config examples/symbolic-config.json
/math dataset examples/euler-data.json
/math discover run
/math export
```

The default discovery policy uses models instead. Both policies follow the same controller → local feature spotters → logical scaffolder → executed check → skeptical data update loop. Zero-weight rows are withheld from proposers. Only the skeptic and exact evaluator see the whole dataset. Unknown proof outcomes are returned as feedback, never treated as counterexamples.

`/math use-conjecture` moves the last conjecture and its explicit premises into the proof workflow. `/math premise <reason>` can add a machine-checked conjecture to the discovery background. See the [dataset and expression reference](docs/DATA.md).

## Verify the implementation

```sh
npm ci --ignore-scripts
npm run check
npm run demo
npm run verify:certificate -- test-output/demo/certificate.json
npm run ablate
npm run replicate:colosseum
npm run replicate:discovery
npm pack --dry-run
```

These checks need no API keys or Lean installation. Tests include the real Pi extension loader, scripted orchestration failures, concurrency and cancellation, immutable branch restoration, exact arithmetic, independent certificate verification, and actual bounded subprocesses. The demo and ablations execute the mathematics and symbolic search they report. Scripted model tests verify orchestration, not the quality of a live model's proofs.

An optional Lean adapter runs a deterministic translation in a locally configured mathlib project. Lean source generation and process handling are tested; a live Lean/mathlib run and a paid model run are separate [acceptance exercises](docs/VERIFY.md). No automatic natural-language-to-Lean correctness claim is made.

## Read and review

- [Beginner onboarding](docs/ONBOARDING.md)
- [Local engines, Bonsai, Unsloth, and ds4](docs/LOCAL-MODELS.md)
- [Model recommendations and generation settings](docs/MODELS.md)
- [Opt-in model evaluation and human adjudication](docs/EVALUATION.md)
- [Onboarding implementation plan and review](docs/ONBOARDING-PLAN.md)
- [User guide, command reference, and budgets](docs/USAGE.md)
- [Paper mechanisms and adaptation boundaries](docs/RESEARCH.md)
- [Architecture, state, and extension points](docs/ARCHITECTURE.md)
- [Dataset, expression language, and proof evidence](docs/DATA.md)
- [Verification and reproducible review](docs/VERIFY.md)
- [Paper replication attempts and boundaries](docs/REPLICATION.md)
- [Implementation plan](docs/PLAN.md) and [adversarial plan review](docs/ADVERSARIAL-PLAN-REVIEW.md)
- [Adversarial code review and verification record](docs/ADVERSARIAL-CODE-REVIEW.md)
- [Executed example evidence](docs/evidence/demo.json) and [ablation trajectories](docs/evidence/ablations.json)
- [Incremental work issues](https://github.com/hammer/pi-math/issues?q=is%3Aissue)

Research files contain your mathematical questions and full worker prompts/responses. Audit files are saved in the current project's `.pi/math/`. Worker prompts are sent to your configured inference provider; hosted services receive them. Local-only worker mode requires a loopback server, and ordinary Pi conversation uses its separately selected parent model. Preserve that directory with the corresponding Pi session to resume its checkpoints. The repository ignores it by default.
