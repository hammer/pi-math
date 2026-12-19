# Offline ablation

A bounded search and an exact linear prover run on six hand-written rows. A success means a conjecture passed the nondegeneracy checks and has a certificate conditional on the supplied premises. All modes record proof outcomes. The feedback ablation hides them from future policy inputs, including history. This fixture measures software behavior only.

| Mode | Episodes | Successful episodes | Mean distinct conjectures | Mean visible rows |
| --- | ---: | ---: | ---: | ---: |
| full | 5 | 5 | 3 | 6 |
| no-skeptic | 5 | 5 | 3 | 6 |
| no-proof-feedback | 5 | 0 | 3 | 6 |
| regression-only | 5 | 0 | 3 | 6 |

Five seeds perturb the initial weights of a single task. The JSON report records the trajectories, exposures and seeds.
