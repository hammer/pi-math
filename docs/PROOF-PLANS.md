# Evaluate a proof plan

Use `npm run evaluate:plan` to test a fixed decomposition outside Pi. Give each lemma a precise task, let independent sections run concurrently and send the assembled proof to two fresh reviewers. A returned proof is a candidate for grading. The experiment cannot approve a route, change a Pi session or record human acceptance.

| Starting point | Use |
| --- | --- |
| A draft in your current Pi session | [`/math challenge` and `/math correct`](USAGE.md#test-and-repair-a-lemma) |
| One problem without a prescribed decomposition | [`evaluate:search`](EVALUATION.md#compare-proof-search-strategies) |
| A theorem split into lemmas | [Preview a fixed plan](#run-locally) |
| A private report from a previous plan run | [Correct one lemma](#correct-one-lemma-in-a-saved-experiment) |
| A known proof or planted error | [Test the reviewers](#test-the-reviewers) |

## Run locally

From the checkout after `npm ci --ignore-scripts`, preview the [minimum enclosing ball](../examples/proof-search/geometry-plan.json) or [triangle-free graph](../examples/proof-search/triangle-free-plan.json) plan. These commands use the long Pochi settings to calculate budgets. They require no model, server or credentials.

```sh
npm run evaluate:plan -- --settings examples/pochi/long-search.json
npm run evaluate:plan -- --settings examples/pochi/long-search.json \
  --plan examples/proof-search/triangle-free-plan.json
```

Look for `"live":false`. Save the `fingerprint` of the plan you reviewed. With the bundled five-section plans and [long profile](../examples/pochi/long-search.json), the preview gives these limits.

| Work | Calls | Reserved output tokens |
| --- | ---: | ---: |
| Five writers, five local critics and two final reviews | 12 | 1,392,000 |
| Same run with one additional draft and critique | 14 | 1,648,000 |
| One reviewer control | 3 | 168,000 |

These are reservations for completing the work. Early failures can use fewer calls. Reasoning shares each output allowance. The default deadline is 80 minutes, including time waiting for workers. The worker timeout also applies. Neither deadline shuts down rented infrastructure.

### Read the plan

The [geometry plan](../examples/proof-search/geometry-plan.json) separates the list of required claims from the assignment of each claim to a section. An arrow means the later section may use the earlier result.

```mermaid
flowchart LR
  A["A · Center and contacts"] --> B["B · Reduce support"]
  A --> C["C · Upper bound and necessity"]
  B --> C
  C --> E["E · Combine directions and handle zero diameter"]
  D["D · Converse"] --> E
```

A and D can start together. B can start as soon as A clears review. Correcting B reopens C and E and preserves A and D, provided no other concerns remain. In the [guided version](../examples/proof-search/geometry-guided-plan.json), C proves a conditional statement independently. Only E depends on B.

To make your own plan, copy a bundled JSON file. State the original problem in `target.problem`, permitted results in `background` and common notation in `setting`. Each obligation needs exactly one owner. Use up to five sections, keep the graph acyclic and make every section contribute to `conclusionId`. Check the inventory yourself. A valid graph can still omit an equality case.

### Run with a model

**The following commands send private mathematical text to workers and may incur charges.** Configure a default worker and a matching Pi registry. For Pochi, [match the server, registry and worker limits](LOCAL-MODELS.md#allow-more-reasoning-time) first. Use fresh output paths. Keep reports private.

Set `PLAN_HASH` to the geometry fingerprint from the preview and `MODEL_AND_HARDWARE` to a description of your checkpoint, runtime and machine. Use your own settings file in place of `examples/pochi/long-search.json` if needed, and preview with those settings first.

```sh
npm run evaluate:plan -- --settings examples/pochi/long-search.json \
  --expect-hash "$PLAN_HASH" --live --label "$MODEL_AND_HARDWARE" \
  --out test-output/planned.json
```

Supply `--planning-minutes N` when that time is known. Check the status and reason in the private report. For a matched comparison on the same task, run the [whole-proof repair strategy](EVALUATION.md#compare-proof-search-strategies) with the same deadline and no length retry.

```sh
npm run evaluate:search -- --settings examples/pochi/long-search.json \
  --variant repair --seconds 4800 --live --label "$MODEL_AND_HARDWARE" \
  --out test-output/repair.json
```

For the graph comparison, pass `--plan examples/proof-search/triangle-free-plan.json` and the corresponding fingerprint to the plan runner. Pass `--task examples/proof-search/triangle-free.json` to the search runner. Give both new output paths.

## How a decision is made

1. **Local review.** Each writer receives the assigned claims, assumptions and statements of completed prerequisites. A local critic checks the argument and whether every use of a prerequisite is justified. A failed section can receive one repair with fresh review, shared across the whole run.
2. **Whole-proof review.** Both reviewers read the same assembled argument, original task and required claims. Coverage reconstructs each implication. Challenge looks for counterexamples, boundary cases and incorrect uses of lemmas. Neither sees the other judgment, local verdicts or objection ledger.
3. **Reconciliation.** Pi Math checks the report against the exact section revisions and replays any supplied [counterexamples](USAGE.md#what-the-checker-verifies). A checked violation blocks release even if every finding says `proved`. An unreproducible refutation invalidates the review. Missing, stale or incomplete reviews and unresolved serious objections also block release.

`returned` means the proof cleared both reviews. `abstained` means the runner withheld a proof, possibly before assembly. For `error` inspect the failure and partial records. Two calls to the same model can share a mistake, as the [Pochi trial](POCHI-PLAN-TRIAL.md#assisted-follow-ups) illustrates.

## Correct one lemma in a saved experiment

Use a finished `proof-plan-v1` report from a regular plan run, including an abstention with a draft. The source must have a draft for the section you name. A Pi `research.json` export, a blind grading packet and a control report are different formats.

```sh
npm run evaluate:plan -- --from test-output/planned.json --correct B \
  --guidance "Use a minimal support among contacts. Allow ties in the minimum ratio." \
  --settings examples/pochi/long-search.json
```

This is an offline preview. It validates the source and lists `retained` sections and the budget for new calls. To attach a counterexample, add `--example examples/proof-search/tied-weights.json`. The [tie](../examples/proof-search/tied-weights.json) and [interior](../examples/proof-search/interior.json) files quote specific Pochi drafts. Adapt a copy to your claim. An absent quote or a test that fails to refute the encoded claim stops the revision before inference.

To proceed, append `--live --label "$MODEL_AND_HARDWARE" --out test-output/assisted.json`. The writer receives the previous draft, guidance and relevant objections. The runner also revisits dependents, unfinished work and sections implicated in global objections. It repeats both final reviews without exposing your intervention history.

Keep the original report. The new report records a source hash, guidance, any example, retained sections and new calls. The grader labels it `assisted`. Keep these results separate from the original comparison. [See how the saved Pochi drafts behaved](POCHI-PLAN-TRIAL.md#offline-replay-after-the-trial).

## Grade the assembled proofs

Create the blind packet locally. It contains the mathematical targets and proof bodies, which can themselves be private.

```sh
npm run grade:search -- --out test-output/blind.json test-output/planned.json test-output/repair.json
```

Give the grader only `blind.json`. Have them fill in `correct` and `reason` for each body in a separate copy called `graded.json`. Then score the same reports in the same order.

```sh
npm run grade:search -- --grades test-output/graded.json test-output/planned.json test-output/repair.json
```

An abstention before assembly contributes no complete plan proof to grade. A completed proof rejected by the reviewers remains in the packet. Count false approvals, correct drafts that were withheld and abstentions separately. A grader may recognize the approach from the exposition.

## Test the reviewers

Each [control](../examples/proof-search/controls.ts) gives the same proof text to the baseline section critic and both whole-proof reviewers. They receive no case name or expected verdict. Preview one with

```sh
npm run evaluate:plan -- --settings examples/pochi/long-search.json --control interior
```

The original six cases were `correct` and `alternative` (valid arguments), `missing` (unproved support reduction), `positivity` (positive weights on every contact), `converse` (unproved simplex radius) and `extras` (incorrectly excludes extra points). The later `interior` control selects a minimal support from the whole set and claims every chosen point is a contact. The set `{−1, 0, 1}` exposes the mistake.

To reproduce the **six live controls**, use the same geometry fingerprint and label as above. Run one at a time on a four-slot server. Each can occupy three slots. Use a fresh directory to keep earlier results separate.

```sh
CONTROL_DIR=$(mktemp -d "$HOME/pi-math-controls.XXXXXXXX")
for control in correct alternative missing positivity converse extras
do
  npm run evaluate:plan -- --control "$control" --settings examples/pochi/long-search.json \
    --expect-hash "$PLAN_HASH" --live --label "$MODEL_AND_HARDWARE" \
    --out "$CONTROL_DIR/$control.json" || break
done
npm run grade:controls -- "$CONTROL_DIR"/*.json
```

Check that all six reports finished. Count a detection only when the reviewer identifies the planted error. Read the reasons behind rejections and report invalid responses separately. Preserve partial reports if you repeat a failed run.

## Protocol for the first Pochi trial

The [trial report](POCHI-PLAN-TRIAL.md) records the results and deviations from [issue #27](https://github.com/hammer/pi-math/issues/27). An agent prepared both plans. The graph task was held out of geometry prompt design. Its presence in pretraining and independent human planning time are unknown.

The matched searches used the same BF16 checkpoint, seed 1729, temperature 1, top-p 0.95 and concurrency four per search. Selection used temperature 0.3. The two strategies each received one attempt per task, up to 14 calls and 1,648,000 reserved output tokens over 80 minutes. Local calls allowed up to 128,000 tokens, final checks and ballots up to 56,000. Wall times include server contention. The assisted follow-ups used extra guidance and calls. Treat the comparison as exploratory.
