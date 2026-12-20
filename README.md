# Pi Math

Pi Math is a [Pi](https://pi.dev/) extension for checking conjectures and writing proofs. You can try the mathematics before setting up a model.

| Try this | What happens | What to inspect |
| --- | --- | --- |
| `npm run demo` | Checks two supplied statements offline | Counterexamples and an algebraic certificate |
| `/math example` in Pi | Searches the bundled data for conjectures offline | Why the search rejects one certified statement and keeps another |
| `/math start …` then `/math run` | Sends a proof task to model workers | The strategy, plan, draft and objections before you accept |

## Check a claim in a terminal

Use Node **22.19+** and Git. The repository is public. After installing dependencies, the demo and verifier run without credentials, a model or Lean.

```sh
git clone https://github.com/hammer/pi-math.git
cd pi-math
npm ci --ignore-scripts
npm run demo
npm run verify:certificate -- test-output/demo/certificate.json
```

Look for `torus` and `two-spheres`. The guess **V − E + F = 2** fits every initially visible example. Across all six rows it fails on those two. The demo then gives the checker a second statement and two rank-nullity assumptions.

```text
Given   r1 + n1 = E    and    r2 + n2 = F
Check   V − E + F = (V − r1) − (n1 − r2) + n2
```

Substitute for E and F on the left to check the identity by hand. The verifier should print **Certificate verified**. It checks the algebra under the stated assumptions. [The fixture guide](docs/DATA.md#euler-fixture) explains what the variables mean and which topology facts are assumed.

## Run a search inside Pi

From that checkout, use the Pi **0.85.1** installed by the lockfile. An older global `pi` can fail to load the extension.

```sh
npm exec -- pi -e ./src/extension.ts
```

Already using Pi 0.85.1 in a different project? In a trusted project, run `pi install git:github.com/hammer/pi-math -l`, confirm the trust prompt and start Pi or use `/reload`. The project-local install includes the data.

Type `/math example` **inside Pi**. It runs a separate symbolic search, writes a new export under `.pi/math/` and leaves the current dataset, proof and settings alone. Round two gets a certificate for rearranging a given premise. The search keeps going. In round three it finds the conditional statement `V − E + n1 = n2 ⇒ V − F + r2 = r1`. [Verify its certificate](docs/VERIFY.md#verify-an-exported-discovery-round) using the path Pi prints.

To work on the example as your current dataset, run the following in Pi from the checkout. This changes the discovery policy, replaces the discovery dataset and uses your configured prover. The default algebra checker runs offline.

```text
/math discover policy symbolic
/math dataset examples/euler-data.json
/math discover run
/math export
```

`/math use-conjecture` turns the last candidate and its original premises into a proof task. For your own data, see the [dataset reference](docs/DATA.md).

## Work on a proof

Try the sum of the first n odd integers. If Pi already has an authenticated model selected, use `/math setup current-model --apply`. Otherwise [connect a hosted or local model](docs/ONBOARDING.md#choose-a-model). Run `/math doctor` and check the worker destination before continuing.

**The first `/math run` sends the problem and relevant context to the configured workers.** Hosted calls may cost money. The two-section example with `single` and no retries uses 5 calls to reach the route decision, 2 for the plan and 7 for the proof and review. Each run starts a fresh budget. Human acceptance records your judgment about the draft.

```text
/math profile single
/math start Prove that for every integer n >= 1, the sum of the first n positive odd integers is n^2.
/math run
/math show route
```

The following decisions fit one scripted run. Inspect what your model actually proposes before each decision. If the phase returns to `explore`, follow the [worked recovery example](docs/ONBOARDING.md#when-a-route-returns-to-exploration) before spending another round.

**Route.** Induct on the number of terms. Check that the next odd term is the difference between consecutive squares.

```text
/math approve The next term is (k+1)^2 - k^2 = 2k+1.
/math run
/math show plan
```

**Plan.** The first section must explain the indexing and base case. The second can then use that formula in the induction step.

```text
/math approve The base case covers n=1 and the step depends on the indexing formula.
/math run
/math show draft
/math object list
/math audit cone
```

**Draft.** The j-th positive odd integer is 1 + 2(j−1) = 2j−1. Let S(n) be the sum of the first n terms. Then S(1) = 1 = 1². For an integer k ≥ 1, assume S(k) = k². Then S(k+1) = S(k) + 2(k+1) − 1 = k² + 2k + 1 = (k+1)². Induction proves the claim for every integer n ≥ 1.

**If a step looks wrong**, use the section ID from `/math show plan`. For example, `/math challenge step` asks a fresh worker for a counterexample. Pi Math checks the example locally. Use `/math correct step Explain why the new term is 2k+1.` to preview a replacement and its critique. Only `/math correct step --apply` installs the preview. See [how to test and repair a lemma](docs/USAGE.md#test-and-repair-a-lemma) for a worked example and call costs.

**Acceptance.** At `awaiting-acceptance`, check the actual draft and resolve material objections and disputes. If you agree, record why and export.

```text
/math accept I checked the indexing, base case and induction step for all positive integers.
/math export
```

The export includes `research.md` for reading and `research.json` for inspection. A reviewed prose argument still needs independent checking. See the [walkthrough](docs/ONBOARDING.md) for editing, recovering from a stop and challenging a step, or the [command reference](docs/USAGE.md) for theory reuse and larger search budgets.

## Keep project data local

Add `.pi/math/` to your project's `.gitignore` before starting. This checkout already ignores `.pi/`. Checkpoints and exports can contain full questions, worker requests and responses. Inspect files before sharing them. Local-only mode restricts Pi Math workers to loopback addresses. Ordinary Pi conversation uses the parent model selected in `/model`.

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
- [Compare proof synthesis, repair and blind selection on one theorem](docs/EVALUATION.md#compare-proof-search-strategies)
- [Test proof decomposition and independent reviews on paired examples](docs/PROOF-PLANS.md)
- [Serving benchmarks](docs/EVALUATION.md#benchmark-serving) and [experimental Pochi deployment on Nebius](docs/LOCAL-MODELS.md#benchmark-pochi-on-nebius)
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

Pi Math adapts ideas from [Stellar Colosseum](https://arxiv.org/abs/2609.15983) and [Discovering mathematical concepts through a multi-agent system](https://arxiv.org/abs/2603.04528). The [paper-to-code map](docs/RESEARCH.md) explains which mechanisms are implemented and the limits of the experiments.

## License

Pi Math is licensed under the [Apache License, Version 2.0](LICENSE).
