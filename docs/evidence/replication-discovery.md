# Concept-discovery replication attempt

The bounded heuristic runs on 30 generated D0-style datasets of integer summaries. Each mode sees the same datasets. These trials measure sensitivity to the data. The experiment uses no trained policies, PySR or incidence matrices from the paper.

| Mode | Episodes | Noticed χ | Noticed b1 | Certified relation using both | Any certified nondegenerate statement |
| --- | ---: | ---: | ---: | ---: | ---: |
| M0-full | 30 | 0 | 0 | 0 | 0 |
| M1-no-provability-feedback | 30 | 0 | 0 | 0 | 30 |
| M2-no-skeptic | 30 | 0 | 0 | 0 | 0 |
| regression-only | 30 | 0 | 0 | 0 | 30 |

The JSON report contains every statement, proof outcome, and nondegeneracy reason. Only the column requiring both concepts measures completion of the learning problem. The final column also counts other relations.
