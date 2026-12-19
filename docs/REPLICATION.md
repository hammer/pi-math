# Paper replication attempts

This repository implements adaptations of two papers, so a software check and a paper replication are different claims. The commands below make that boundary executable and retain every episode in JSON.

## Stellar Colosseum

Run:

```sh
npm run replicate:colosseum
```

The experiment rotates one exactly correct candidate among four and injects exact, deterministic critics. A single-candidate condition is compared with the real `StageRunner` using widths `[4,2,1]`, sample size two and one reviewer. In the first 100 seeded episodes, the single candidate succeeded 25 times and the adversarial tree 50 times, using one versus fourteen calls per episode.

Here success means the candidate predicts the right numbers. The [per-episode report](evidence/replication-colosseum.json) also records objections remaining at the root. A correct prediction can carry unresolved objections from other candidates because the scripted critic supplies no resolutions. Those counts are separate from prediction accuracy.

This verifies a mechanism: overlapping, critique-preserving aggregation can recover a correct minority candidate more often under the declared fault process. It does **not** reproduce TCS-Bench, language-model errors, independent research results, or the paper's 71.0% result. The conditions do not match inference compute. Use `--episodes` and `--out` to change the bounded run.

A model-level replication still requires an authenticated live model, a benchmark with withheld judgments, repeated samples, and human or formal grading. The current environment reported no Pi models or credentials, so no model-quality result is claimed.

## Mathematical concept discovery

Run:

```sh
npm run replicate:discovery
```

The experiment generates 30 paired D0-style datasets of connected orientable spheres and tori. The integer dimension/rank/nullity summaries obey the corresponding closed-surface identities. It compares the full heuristic loop with no-provability-feedback, no-skeptic and regression-only interventions. The weak concept metric follows the paper: a statement notices `χ` when an arithmetic subexpression is proportional to `V-E+F`, and notices `b1` when one is proportional to `n1-r2`. Completing the adapted learning problem additionally requires both concepts in one exactly certified, nondegenerate statement.

In the [30-dataset run](evidence/replication-discovery.md), **all four modes scored zero** for noticing χ, noticing b1 and completing the two-concept task. The broader count of any certified nondegenerate statement was 30/30 with proof feedback disabled and 30/30 for regression only. It was 0/30 for the full loop and 0/30 without the skeptic. That broader count includes unrelated algebraic consequences. These are paired sensitivity trials of a bounded heuristic. The results give no estimate of the paper’s trained system. Use `--episodes`, `--rounds` and `--out` to change the run.

The failed attempt exposed two false-positive paths in the earlier smoke ablation:

1. An algebraic rearrangement of one supplied rank-nullity premise was treated as a novel terminal result.
2. A conditional could terminate even when its consequent followed from the premises without using its antecedent.

The nondegeneracy checks now reject both. The heuristic also receives its prior conjecture history and broadens after a certified but degenerate result, preventing it from silently presenting the same known statement as progress.

## Six-row smoke test

`npm run ablate` uses five perturbations of the initial weights on one hand-written fixture. [The current run](evidence/ablations.md) reached a certified nondegenerate statement on all five seeds in full and no-skeptic modes, and on zero seeds in the other two modes.

In the full run, the second conjecture’s conclusion `E − r1 = n1` follows directly from the first premise. It receives a certificate but fails the search filter. The third conjecture passes.

```text
Given  r1 + n1 = E  and  r2 + n2 = F
Check  V − E + n1 = n2  ⇒  V − F + r2 = r1
```

Substitute `E = r1+n1` into the left side to get `V−r1=n2`. Substitute `F = r2+n2` into the right side to get `V−n2=r1`. Both say `V=r1+n2`. The certificate checks this conditional relationship. It cannot establish the antecedent for arbitrary inputs or the two target concepts in the larger experiment.

The full JSON reports are written under `test-output/`. The [committed trajectories](evidence/ablations.json) record the exact inputs and outcomes for the small experiment. The summaries were regenerated on 2026-12-19 after isolating proof feedback in policy history.
