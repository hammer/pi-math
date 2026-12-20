# Pochi on the minimum enclosing ball problem

The [task](../examples/proof-search/geometry.json) asks for the best upper bound on the radius of a ball containing a finite set in $\mathbb R^d$. The answer must prove the equality criterion in both directions and supply its own convex geometry lemmas. The [proof search runner](EVALUATION.md#compare-proof-search-strategies) receives only the task. Keep the checks below out of worker inputs.

The [follow-up on eight H200s](POCHI-PLAN-TRIAL.md) tests the five-section plan and the same repair strategy on this problem.

## Field test on 2026-12-20

An agent ran the single-section pilot on FM-Pochi-32B-IMO26 step 225 (BF16, revision `f14030d3`) on one H200. It used vLLM 0.25.1, the Olmo3Sink plugin at `463682bb`, FlashAttention, the DFlash draft, the guarded scheduler, decode graphs, 32-token blocks, prefix caching and four slots. The service verified the weights from object storage and reused the installed image. The longer context needed a new compilation cache.

The target context was 262,144 tokens. The model could spend up to 128,000 tokens per draft or review, including reasoning. Sampling used temperature 1 and top-p 0.95 with full schema instructions. Both pilots had grouping seed 1729, a 14-call ceiling, 80 minutes of wall time, a one-hour timeout per request and one optional 16,384-token fresh attempt. No repair hints or reference proofs were given. This is a single theorem and agent assessment. It has no independent human grade or claim of general improvement.

| Run | Calls | Input tokens | Generated tokens | Elapsed | Outcome |
| --- | ---: | ---: | ---: | ---: | --- |
| [Earlier direct call (#24)](https://github.com/hammer/pi-math/issues/24#issuecomment-7876680675) | 1 | 513 | 32,768 | 12 min 54 s | Length stop with no final text |
| Same direct prompt with longer context | 1 | 513 | 80,426 | 14 min 12 s | Final text returned, rejected for changed assumptions |
| First repair pilot | 10 | 20,290 | 254,203 | 15 min 1 s | Sole finalist had a proof gap |
| Repeat after schema fix | 13 | 44,435 | 533,011 | 58 min 17 s | All six reviewed drafts had unresolved objections |

**Direct comparison.** The system and task prompts matched the earlier direct call exactly. Generated throughput rose from 42.3 to 94.4 tokens/s, including reasoning. This is one sample with several serving changes. The newer answer derived the right weighted identity and the forward equality conditions. It treated the support result as an assumption. Its proposed coefficient correction subtracted a multiple of the all-ones vector, which can break the vector relation. The converse asserted the simplex radius without proof. To preserve the comparison, the direct reference still uses the original general response schema followed by local validation.

**First run.** Four initial drafts used 39,956–60,253 tokens each. Two were rejected before review for changed assumptions or undeclared dependencies. One repair derived the sharp estimate with the correct weights and gave a good equality argument conditional on a small support. The reviewer accepted it despite unproved separation, support reduction and simplex radius claims.

**Repeat.** The section schema now requires empty assumption and dependency lists when the task provides none. All four initial drafts passed those checks. The two repair groups used drafts 2, 1, 3 and 0, 2, 1 respectively. One original finished at 80,135 generated tokens. The final reviewer spent 128,000 tokens with no answer. A fresh review finished in 9,054 tokens and rejected the proof. All attempts counted. Neither run reached two eligible finalists, so the ballot mechanism has only scripted coverage in this experiment.

**Speed and reliability.** The initial draft batches delivered 366 and 233 generated tokens per second in aggregate. Across all calls, including failures and sequential rounds, the corresponding rates were 282 and 152. A shared batch lost speculative acceptance once the longest request crossed the 65,536-token draft context. Target decoding continued. In a replay, the [repetition warning](EVALUATION.md#compare-proof-search-strategies) fired 33,000 characters into the failed review and on none of the 22 completed pilot calls. This diagnostic and stronger instructions for checking self-contained proofs were added after the pilots.

**Reviewer recheck.** I sent the first finalist and its original review payload to a fresh critic with the strengthened instructions. In 18,312 generated tokens and 151 seconds it changed the verdict from accept to revise, identifying the unproved use of Carathéodory's theorem. It still missed the gap in the simplex radius argument. One sample cannot separate a prompt effect from sampling variability.

Across the two searches, the new direct attempt and the reviewer recheck, all 25 calls matched the local trace counts of 68,692 input and 885,952 generated tokens. The server recorded no preemptions. All ten reviewed drafts fell short of the task in agent grading. Keep selection experimental and check auxiliary lemmas and both directions of equality independently.

## Independent reference proof for grading

The following proof is an agent-written reference. A model can use any valid method.

Let $D$ be the diameter of the finite nonempty set $S$. If $D=0$, all points coincide and the minimum radius $R$ is zero. Assume $D>0$.

**Find a small support.** The continuous function $c\mapsto\max_{x\in S}\|x-c\|$ tends to infinity as $\|c\|$ grows, so it attains a minimum on a sufficiently large closed ball. Translate a minimizing center to zero and put $T=\{x\in S:\|x\|=R\}$. Finiteness guarantees at least one such point.

The convex hull of $T$ is compact as the continuous image of the closed bounded simplex of convex coefficients. Choose a point $p$ of smallest norm in this hull. For any $v\in T$ and $0<t\le1$, expanding $\|p+t(v-p)\|^2\ge\|p\|^2$, dividing by $t$ and taking $t\downarrow0$ gives $p\cdot v\ge\|p\|^2$. If $p\ne0$, moving the center to $tp$ gives

$$
\|v-tp\|^2\le R^2-(2t-t^2)\|p\|^2<R^2.
$$

The remaining points stay strictly inside for small enough $t$ by finiteness and continuity. This contradicts minimality, so $p=0$.

Choose a representation $\sum_{i=1}^m\lambda_i v_i=0$ with $v_i\in T$, $\lambda_i>0$, $\sum_i\lambda_i=1$ and $m$ minimal. If the vectors $(v_i,1)$ were linearly dependent, take nonzero coefficients $a_i$ with $\sum_i a_i(v_i,1)=0$. Some $a_i$ are positive. Subtracting $s a_i$ from each $\lambda_i$ with $s=\min_{a_i>0}\lambda_i/a_i$ preserves both sums and nonnegativity, and removes at least one term. This contradicts minimality. Thus the points are affinely independent and $m\le d+1$.

**Bound the radius and identify equality.** Expand the weighted sum. The cross term vanishes since the weighted center is zero.

$$
2R^2=\sum_{i,j}\lambda_i\lambda_j\|v_i-v_j\|^2
\le D^2\left(1-\sum_i\lambda_i^2\right)
\le D^2(1-1/m)\le \frac{dD^2}{d+1}.
$$

The middle bound follows by expanding $\sum_i(\lambda_i-1/m)^2\ge0$. Equality forces $m=d+1$, uniform weights and, by strict positivity, every distinct pair at distance $D$. These affinely independent points form the required regular simplex.

**Prove the converse with extra points allowed.** Suppose $S$ contains such vertices $w_1,\ldots,w_{d+1}$ and let $b$ be their average. For any center $z$, expanding squares around $b$ and using $\sum_i(w_i-b)=0$ gives

$$
\frac1{d+1}\sum_i\|z-w_i\|^2
=\|z-b\|^2+\frac{1}{2(d+1)^2}\sum_{i,j}\|w_i-w_j\|^2
=\|z-b\|^2+\frac{dD^2}{2(d+1)}.
$$

Every enclosing ball covers these vertices, so its squared radius is at least their mean squared distance to its center. This matches the upper bound even when $S$ has other points.

## Quick checks on proposed arguments

The [local checker](USAGE.md#what-the-checker-verifies) can replay the first two examples against a matching draft. Check the hypotheses and the exact quote before using either file.

- **Contact set.** In `{−1, 0, 1}` the center alone is a smallest support drawn from the whole set. It lies inside the ball. Choose a support from the contacts before using their common radius. [Interior example](../examples/proof-search/interior.json)
- **Tied ratios.** Put equal weights on the four points $(1,0),(0,1),(-1,0),(0,-1)$. Subtracting a suitable multiple of $(1,-1,1,-1)$ eliminates two weights simultaneously. Minimality requires only that at least one disappears. [Tie example](../examples/proof-search/tied-weights.json)

- The set $\{(-1,0),(1,0),(0,1/2)\}$ spans the plane. The two endpoints force radius at least one, and the unit disk covers all three points. A two-point support does not imply that the entire set lies on a line.
- Replace $(0,1/2)$ by $(0,1)$. All three points are now on the boundary. The vertical coordinate forces the third point to have weight zero in any convex combination representing the center. Choose a minimal support before requiring all its weights to be positive.
- For $S=\{-1,1\}$, the maximum distance function is $1+|c|$. It fails to be differentiable at the minimizing center.
- For an equilateral triangle of side $D$, the point antipodal to one vertex on the circumcircle lies $2D/\sqrt{3}>D$ from that vertex. The intersection of the three closed radius-$D$ disks centered at the vertices is therefore different from the closed circumdisk. The mean-square argument above needs no such identification.
