# Pi Math

Pi Math is a [Pi](https://pi.dev/) extension for exploring conjectures and writing proofs. You choose the theorem, approve a strategy and review the argument. Model workers draft and critique individual lemmas. If a step fails, you can test a counterexample and correct that lemma while keeping independent work.

| I want to… | Start here | Model calls |
| --- | --- | --- |
| See a false conjecture and verify a related identity | [Terminal demo](#check-a-claim-in-a-terminal) | None |
| Search for a conjecture on sample data | [`/math example`](#run-a-search-inside-pi) | None |
| Prove a theorem with a model | [Interactive proof](#work-on-a-proof) | Depends on the plan and retries |
| Test a step or revise a lemma | [Challenge and correction guide](docs/USAGE.md#test-and-repair-a-lemma) | Zero for a file check, one for a model challenge, two for a correction preview |
| Compare proof strategies or reproduce the Pochi trials | [Proof plan experiments](docs/PROOF-PLANS.md) | Previews are offline |

## Check a claim in a terminal

Install Git and [Node.js](https://nodejs.org/en/download) **22.19 or later**. Once dependencies are installed, this example runs offline with no API key or Lean installation.

```sh
git clone https://github.com/hammer/pi-math.git
cd pi-math
npm ci --ignore-scripts
npm run demo
npm run verify:certificate -- test-output/demo/certificate.json
```

The guess **V − E + F = 2** fits the first three examples. The torus gives **0** and two disjoint spheres give **4**. The demo then uses two supplied equations to prove a different identity.

```text
Given   r1 + n1 = E    and    r2 + n2 = F
Check   V − E + F = (V − r1) − (n1 − r2) + n2
```

Look for **Certificate verified**. The verifier checks the algebra under those assumptions. The [fixture guide](docs/DATA.md#euler-fixture) explains their mathematical meaning.

## Run a search inside Pi

From the checkout, launch Pi **0.85.1**, the version pinned in the lockfile.

```sh
npm exec -- pi -e ./src/extension.ts
```

Type **`/math example`** inside Pi. The search rejects a false guess, recognizes a restatement of a premise and finds a new implication. Open `research.md` at the printed path to follow all three rounds. This example leaves your active project unchanged.

[Install in another project or run on your own data](docs/ONBOARDING.md#search-for-a-statement-in-pi) · [Verify an exported certificate](docs/VERIFY.md#verify-an-exported-discovery-round)

## Work on a proof

Already configured dedicated workers? Keep those settings. To use your authenticated Pi model as a worker, run `/math setup current-model` to preview the worker settings. Apply them with `/math setup current-model --apply` if they look right. Otherwise [choose a hosted or local model](docs/ONBOARDING.md#choose-a-model).

```text
/math profile single
/math doctor
```

Check the worker destination before sending a theorem. **`/math run` sends your problem and relevant context to the configured workers.** Hosted calls can cost money. Each run starts a fresh budget. The [worked induction example](docs/ONBOARDING.md#review-an-induction-proof) used 14 calls across three runs.

```text
/math start Prove that for every integer n >= 1, the sum of the first n positive odd integers is n^2.
/math run
/math status
```

| Phase | Inspect | When satisfied |
| --- | --- | --- |
| `awaiting-route` | `/math show route` — does the strategy cover the theorem? | `/math approve <reason>` then `/math run` |
| `awaiting-plan` | `/math show plan` — does every required claim have a section? | `/math approve <reason>` then `/math run` |
| `awaiting-acceptance` | `/math show draft`, `/math object list` and `/math audit cone` | `/math accept <reason>` records your judgment |

If a run stops elsewhere, [check the phase and objections](docs/USAGE.md#troubleshoot-a-proof-session). You can `/math export` at any phase.

### If a lemma looks wrong

Use the section ID from your plan. For example, if the induction step is named `step`, run `/math challenge step` to look for a counterexample. To request a specific change, try

```text
/math correct step Derive the next addend from the indexing formula before invoking induction.
/math correct step --show
```

Read the replacement and its critique. `/math correct step --apply` installs a reviewed correction, reopens dependent sections and requires a new global review. `/math correct step --discard` drops the preview. [See the worked counterexample](docs/USAGE.md#test-and-repair-a-lemma).

**Model agreement can miss a false step.** In the [Pochi geometry trial](docs/POCHI-PLAN-TRIAL.md#assisted-follow-ups), two reviewers missed the claim that a smallest support for the center must consist of boundary points. For `{−1, 0, 1}`, the center 0 alone suffices and lies strictly inside the ball. Pi Math checks the calculation. You decide whether the example applies to the proof.

## Keep project data local

Keep `.pi/math/` and private reports out of version control. Exports can include complete prompts, responses and earlier work. `localOnly` restricts worker connections to loopback. Check the server behind that address and the separate parent model in `/model`.

## Verify the implementation

Run `npm run check` for type checking and tests. The [verification guide](docs/VERIFY.md) covers offline experiments, certificate checks and optional live tests.

## Read and review

[Documentation index](docs/README.md) · [Command reference](docs/USAGE.md#commands) · [Pochi setup](docs/LOCAL-MODELS.md#fm-pochi-on-vllm) · [Mochi on eight B300s](docs/MOCHI.md) · [Architecture](docs/ARCHITECTURE.md) · [Research and limitations](docs/RESEARCH.md) · [Issues](https://github.com/hammer/pi-math/issues)

Pi Math adapts ideas from [Stellar Colosseum](https://arxiv.org/abs/2609.15983) and [Discovering mathematical concepts through a multi-agent system](https://arxiv.org/abs/2603.04528).

## License

[Apache License, Version 2.0](LICENSE)
