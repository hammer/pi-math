# Testing a proof plan and two independent reviews

Use this experiment to ask whether smaller claims help a model finish a self-contained proof. It operates on a fixed task outside the interactive workbench. A returned proof is a candidate for grading. It carries no route, plan or human acceptance decision.

See the [first Pochi trial](POCHI-PLAN-TRIAL.md) for the mathematical results and the limitations of the two reviewers.

## Protocol for the first Pochi trial

Before generating any proofs, fix the [geometry task](../examples/proof-search/geometry.json) and [plan](../examples/proof-search/geometry-plan.json) from [#27](https://github.com/hammer/pi-math/issues/27). Include the [triangle-free graph task](../examples/proof-search/triangle-free.json) with a [separate plan](../examples/proof-search/triangle-free-plan.json) as a second problem. This additional problem was held out of the geometry prompt design. Its presence in pretraining is unknown. The agent transcribed the issue into explicit claims and supplied the second plan. Independent human planning time is unknown.

1. Compare the current section critic with two fresh reviewers on **the same six fixed bodies**, once per body per reviewer. Each call has up to 56,000 generated tokens. Use both valid arguments, then four single changes that omit the support reduction, assert positivity on every contact, skip the simplex lower bound or disallow extra points. Inspect the reasons. Count a defect as located only when a reviewer describes the planted error. Record timeouts and invalid reports separately.
2. Run one search for each pair of problem and strategy. Compare the [#26 repair search](EVALUATION.md#compare-proof-search-strategies) with decomposition using the same problem text, BF16 checkpoint, seed 1729, temperature 1, top-p 0.95 and concurrency four per search. Keep the existing selection temperature of 0.3. Share the server across trials. Wall times include contention. Stop at 80 minutes, 14 calls or 1,648,000 reserved output tokens per search. The decomposition gets five drafts and five reviews, at most one repair with fresh review, and two final checks. Allow up to 128,000 tokens for local calls and 56,000 for final checks or ballots. Do not retry truncated ballots or add calls outside the budget.
3. Grade complete bodies without strategy, confidence, reviews or rank. Keep the controls separate. Report incomplete searches and abstentions, including a correct proof that was rejected. Preserve all attempts when a service fails. Clearly identify any follow-up with hints or changes to the protocol. Treat a single repetition as exploratory.

## Run locally

Preview from the repository root after installing dependencies. No model is contacted by a preview.

```sh
npm run evaluate:plan -- --settings examples/pochi/long-search.json
npm run evaluate:plan -- --settings examples/pochi/long-search.json --control missing
npm run evaluate:plan -- --settings examples/pochi/long-search.json --plan examples/proof-search/triangle-free-plan.json
```

Inspect the statement, background, setting and cases in the JSON plan before a live run. Record the preview fingerprint. Each obligation has exactly one owner, every dependency names a section and all sections contribute to the conclusion. These structural checks cannot tell whether the plan covers all of the mathematics.

Supply a [configured private endpoint](LOCAL-MODELS.md#fm-pochi-on-vllm) and use a new output path. The registration, actual server context and worker limits must agree. A long-context run can incur substantial charges. The CLI deadline stops requests, while infrastructure shutdown remains separate.

```sh
npm run evaluate:plan -- --settings private/math.json --expect-hash "$PLAN_HASH" \
  --live --label "$MODEL_AND_HARDWARE" --out test-output/planned.json
npm run evaluate:search -- --settings private/math.json --variant repair --seconds 4800 \
  --live --label "$MODEL_AND_HARDWARE" --out test-output/repair.json
npm run grade:search -- --out test-output/blind.json test-output/planned.json test-output/repair.json
npm run grade:search -- --grades test-output/graded.json test-output/planned.json test-output/repair.json
```

Use `--planning-minutes N` when that time is known. For the fixed geometry reviews, add one of `--control correct`, `alternative`, `missing`, `positivity`, `converse` or `extras` to the plan command. Use a different filename for each. The three workers receive the same proof text. The baseline uses the existing section critic. Neither blind reviewer receives a control label, expected verdict, previous judgment or objection ledger. The proof generator receives no control bodies.

On a four-slot server, run one control at a time. Each control can occupy three slots. The concurrency limit applies to one process. Launching all six together can leave requests waiting long enough to lose their connections before the first token, even with an hour-long worker timeout.

```sh
for control in correct alternative missing positivity converse extras
do
  npm run evaluate:plan -- --control "$control" --settings private/math.json \
    --expect-hash "$PLAN_HASH" --live --label "$MODEL_AND_HARDWARE" \
    --out "test-output/control-$control.json" || break
done
npm run grade:controls -- test-output/control-*.json
```

Check that all six reports finished. The summary distinguishes an invalid check from a rejection and shows how each blind reviewer marked the planted obligation. Inspect the underlying reasons before crediting a detection. A failed connection still leaves completed reports and the audit trail in the private output. Retain the original if you repeat a failed experiment.

Two optional follow-ups come from the [trial](POCHI-PLAN-TRIAL.md). Keep their results separate.

- `--control interior` chooses a smallest support from the whole set and then claims each selected point is a contact. Test it on the origin and the two endpoints of a unit interval centered at zero.
- `--plan examples/proof-search/geometry-guided-plan.json` gives more specific hints. Four independent lemmas develop the contact set, support reduction, weighted bound and converse. E must check all four hypotheses when it assembles the proof. Editing B now reopens only E because C proves a conditional statement about any suitable vectors.

Give a grader only the blind file. Fill in `correct` and `reason` for every body in a separate copy. A grader may infer the approach from the exposition. An abstention before assembly contributes no complete proof to grade. A candidate rejected after assembly remains in the packet. Report false approvals, excluded correct drafts and abstentions separately. The server logs and full JSON reports may contain private mathematics. Keep them out of version control.

## Correct one lemma in a saved experiment

For an active Pi session use [the interactive preview](USAGE.md#test-and-repair-a-lemma). For a completed or abstained plan experiment, start a separate assisted run from the private report. The following preview assumes B has a draft. Use the actual section ID from your report.

```sh
npm run evaluate:plan -- --from test-output/planned.json --correct B \
  --guidance "Use a minimal support among contacts. Allow ties in the minimum ratio." \
  --settings private/math.json
```

To attach a concrete test, add `--example examples/proof-search/tied-weights.json`. The bundled [tie](../examples/proof-search/tied-weights.json) and [interior](../examples/proof-search/interior.json) examples quote specific steps from the Pochi trial. Adapt a copy to your actual text and check the hypotheses first. An absent quote or an example that fails to refute the encoded claim stops the revision before inference.

The preview checks the frozen plan, section reviews and dependency revisions. It reports which sections can be reused, the counterexample calculation if supplied, and the budget for new work. To proceed, append `--live --label "$MODEL_AND_HARDWARE" --out test-output/assisted.json`. Keep the original report. The new one records its source hash, guidance, example, retained sections and new calls. Use `--plan` or `--expect-hash` to check against a separately frozen plan.

The writer sees the previous draft, guidance and relevant objections. A fresh critic must assess the replacement. Dependents, unfinished work and sections implicated in global dissent also need fresh review. The two final reviewers see the new assembled proof without the intervention history. The grading summary marks the run `assisted`. Keep it separate from the original comparison.

## How a decision is made

In the geometry plan, A locates a center, B reduces the support and C proves the upper bound and necessity. D proves the converse independently. E combines C and D and covers zero diameter. Writers get the assigned claims, approved assumptions and exact claims of completed dependencies. A repair also gets the prior text and outstanding issues. Editing B reopens C and E while preserving A and D.

The coverage reviewer checks every implication. The challenge reviewer looks for counterexamples, edge cases and invalid uses of earlier lemmas. Both must justify each finding with a location and reason. The ledger keeps both judgments. A missing, invalid or stale review, an unverified claim or an unresolved serious objection blocks a clean result. A clean pair still represents two samples from the same model when both use Pochi. Independent human grading is needed before drawing conclusions about correctness.

Both reports can include concrete [counterexamples](USAGE.md#what-the-checker-verifies). Pi Math checks their exact quotations and replays the calculations during evaluation and offline grading. A checked refutation blocks release even if every finding says `proved`. A purported refutation that cannot be reproduced makes that review invalid. A reviewer can still miss a flaw or encode the wrong implication.
