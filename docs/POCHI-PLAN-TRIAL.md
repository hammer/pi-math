# Pochi with five proof sections

**Both strategies abstained on both problems.** A later assisted run produced a geometry proof that passed agent grading. It required extra guidance after two whole-proof reviewers missed a false inference. The interactive commands and automatic counterexample checks were added after the trial.

[Matched searches](#matched-searches) · [Reviewer controls](#reviewer-controls) · [Assisted proof](#a-proof-after-interactive-corrections) · [Serving measurements](#serving-observations) · [Run a new experiment](PROOF-PLANS.md)

## Trial design

An agent ran [the protocol for #27](PROOF-PLANS.md#protocol-for-the-first-pochi-trial) on 2026-12-20. The two search strategies each got one attempt on the [minimum enclosing ball](../examples/proof-search/geometry.json) and one on [triangle-free graphs](../examples/proof-search/triangle-free.json). The second task tests transfer beyond geometry. Each search had up to 14 calls, 1,648,000 reserved output tokens and 80 minutes. The authors of the proof sections saw the assigned claims and dependency statements. Neither search saw a reference proof or the reviewer controls. The graph and geometry plans were agent-prepared. Human planning time and independent human grades are unavailable.

The four searches started together on one Nebius spot VM with eight H200s. It served FM-Pochi-32B-IMO26 step 225 in BF16 with [vLLM 0.25.1 and the pinned Olmo3Sink plugin](LOCAL-MODELS.md#benchmark-pochi-on-nebius). Four replicas used two GPUs each and allowed four sequences per replica. The server used FlashAttention 3, prefix caching, 32-token blocks, decode graphs, DFlash and the guarded scheduler. Authenticated requests used a 262,144-token context and JSON schema output. Sampling used temperature 1 and top-p 0.95, with temperature 0.3 for selection. Seed 1729 controls pi-math's grouping.

## Matched searches

An agent graded the bodies without reviewer verdicts or rank in the grading packet. The agent also ran the experiments, so these judgments are provisional. A human can grade the same packet independently. The last column counts bodies that passed agent grading out of those available, including rejected drafts.

| Task | Strategy | Calls | Input tokens | Output tokens | Wall time | Correct bodies |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Enclosing ball | Fixed plan | 6 | 6,496 | 88,306 | 13 min 00 s | No assembly |
| Enclosing ball | Repair | 10 | 28,755 | 474,219 | 35 min 57 s | 0/4 |
| Triangle-free graph | Fixed plan | 12 | 16,430 | 126,930 | 26 min 55 s | 1/1 |
| Triangle-free graph | Repair | 14 | 28,206 | 156,742 | 21 min 42 s | 4/6 |

No proof was returned, so there were zero false approvals in the four matched searches. Both graph runs withheld correct work. The planned graph proof covered the edge bound, regularity, the complete bipartite structure, its converse and the case $k=1$. The challenge reviewer hit the 56,000-token ceiling. The repair run reached a ballot with a correct candidate, but one ballot hit the same ceiling. Two of the four graph drafts counted as correct compress a counting step. Disjoint neighbor sets whose sizes sum to $2k$ cover every vertex, which justifies the adjacency inference in those drafts.

In geometry, two whole-proof generations hit 128,000 tokens without usable answers. The four reviewed drafts included an unfinished proof, unsupported appeals to convex analysis, a separation argument with the wrong sign, and an unproved lower bound for the simplex. Repetition warnings occurred in all four length-stopped calls across the two problems. Those warnings were diagnostic only.

### What the fixed plan caught

The fixed plan stopped after three drafts and their local reviews. Two sections failed, exceeding the single repair allowance.

- **A.** The minimizing sequence and nearest-point argument had the right idea. The local critic accepted the proof, even though it took a maximum over noncontacts without handling the empty set. The author also asserted compactness of the finite convex hull without deriving it.
- **B.** The draft used an unproved convex geometry theorem and inferred strict positivity from a relative interior claim. The critic pointed to the center of a square. Every triangle of three vertices places the center on an edge, so one cannot insist on three positive coefficients. A minimal support can have fewer vertices than the dimension plus one.
- **D.** The draft compared the radius to the simplex's minimum enclosing radius and stopped. The critic correctly demanded a calculation of that radius or a direct lower bound for an arbitrary center.

The runner never sent B's claim to C, assembled a proof or requested a global review. This distinction matters when interpreting rejection counts.

## Reviewer controls

On a separate on-demand H200, three reviewers saw each of the [six frozen bodies](../examples/proof-search/controls.ts). The old critic accepted one defective proof. It objected to unrelated steps in the other three, so it identified **none of the four planted defects**. At least one of the two fresh reviewers identified the specific error on **three of four**. A missing report makes the pair invalid even when the other reviewer finds the defect.

| Body | Existing critic | Coverage | Challenge | Output tokens |
| --- | --- | --- | --- | ---: |
| Correct | Accept | Clear | Clear | 79,744 |
| Valid alternative | Accept | Clear | Clear | 92,942 |
| Unproved support theorem | Accept | Related concern | Located | 68,949 |
| Positive weights on every contact | Unrelated objection | Missed | Length stop | 110,203 |
| Unproved simplex radius | Unrelated objection | Length stop | Located | 92,822 |
| Requires exactly the vertices | Unrelated objection | Located | Missed | 90,370 |

The coverage reviewer questioned positivity on the missing-support example without clearly identifying the missing proof of the theorem. The baseline critic repeatedly faulted the weighted inequality even though deleting the zero diagonal and using the diameter gives it directly.

All six controls were submitted before starting the searches. To use available spot capacity, the searches overlapped these controls. Submitting 18 requests to a four-slot server at once caused ten queued connections to close after about five minutes. The controller retained the original reports, matched completed responses against their exact prompts, and resubmitted only the ten lost requests in groups of at most three. No length-stopped answer was retried. The 18 scored calls used 38,127 input and 535,030 generated tokens over about 35 minutes including queueing and recovery. The disconnected attempts reported no usage.

## Assisted follow-ups

These separate experiments overlapped the longer searches. They had additional mathematical guidance and must be excluded from the matched comparison.

1. **Hints in the setting.** Pochi derived the lower bound using the centroid, but it cited separation without proof. It also assumed affine dependence makes one point a convex combination of the others. The four corners of a square disprove that implication. Its allowed repair failed on the same issue. The run abstained after eight calls, 87,279 generated tokens and 16 min 10 s.
2. **More specific intermediate claims.** The [guided plan](../examples/proof-search/geometry-guided-plan.json) makes the first four lemmas independent. It spells out the projection inequality, the lifted linear relation, and the two sums to expand. Calls were limited to 56,000 output tokens each. The argument in B eliminated a coefficient but incorrectly asserted every other coefficient stayed positive. Ties can eliminate several. The critic for the conclusion demanded proofs of all four earlier lemmas, then the repaired conclusion omitted the main argument. The run abstained after 12 calls, 113,824 generated tokens and 14 min 55 s.
3. **Interactive correction.** Asked about ties, Pochi supplied a valid replacement B in one call. A private controller retained A, C and D after checking their prompts, supplied B for fresh local review and regenerated E. The new conclusion chose a minimal support among all points of the ball and claimed that every chosen point was a contact. Its local reviewer and **both global reviewers approved the flawed proof**. For $S=\{-1,0,1\}$, the center has the one-point support $\{0\}$ of norm zero, while the enclosing radius is one. The new [interior control](../examples/proof-search/controls.ts) isolates this mistake.
4. **Revising the conclusion.** Given that counterexample, Pochi restricted the support to the contact set, but then confused diameter zero with dimension zero. One revision retained a stray claim about a 0-simplex. With the opening about $D=0$ supplied explicitly, Pochi wrote a valid conclusion from the four lemma statements. The local critic was now instructed to check the hypotheses of previously proved dependencies without demanding their proofs again. The controller retained the four unchanged, reviewed sections, supplied the new conclusion and requested a fresh local review and two whole-proof reviews. All three passed. The assembled proof also passed agent grading. Section E mentions that the centroid attains the simplex radius. This follows by substituting each vertex for $z$ in D. Only the lower bound proved explicitly in D is needed.

The four assisted stages used **32 new calls and 395,671 generated tokens** in total, counting unsuccessful revisions. This includes the four individual editing calls. Reuse of earlier answers was recorded separately and charged once. The two edited documents had identical first four sections. Of the two approvals, one was false. Keep the runner opt-in and use the blind packet for human grading.

In a separate post-trial test of the shorter interior control, the existing critic and challenge reviewer both identified the faulty contact inference. The coverage reviewer marked support proved and raised a different concern. Those three calls used 86,487 generated tokens in 3 min 28 s. The full-length failure shows why passing a short control is insufficient.

### Offline replay after the trial

The [assisted revision command](PROOF-PLANS.md#correct-one-lemma-in-a-saved-experiment) now handles the reuse that originally required a private controller. The following offline previews used the saved guided-plan reports, supplied counterexamples and [long search settings](../examples/pochi/long-search.json).

| Target and test | Verified calculation | Retained sections | New calls if run live |
| --- | --- | --- | ---: |
| B · [Tied weights](../examples/proof-search/tied-weights.json) | Coefficients 0 and 2 vanish together. | A, C, D | 6–8 |
| E · [Interior support](../examples/proof-search/interior.json) | The center alone represents zero but has norm below the radius. | A, B, C, D | 4–6 |

The ranges include two final checks and allow one extra repair pair. Early failures can stop sooner. The faulty sentence was absent from the final E, so replay rejected the stale quote. These previews made no model calls. They leave open whether a model would discover either example unaided.

### A proof after interactive corrections

The following is an agent-edited account of Pochi's five sections. I supplied the intermediate claims, asked about ties, gave the counterexample with an interior point, and specified the opening of the conclusion after two drafts confused zero diameter with zero dimension. I have made the division by a positive parameter explicit and used the arbitrary-center inequality from D directly. This is an assisted solution.

**A.** For a nonempty finite $S\subset\mathbb R^d$ the continuous function $f(c)=\max_{s\in S}\|c-s\|$ tends to infinity as $\|c\|$ grows. A minimizing sequence is bounded, so a subsequence converges to a minimizer $c$. Translate $c$ to zero, write $R=f(c)$ in the original coordinates, and let $T$ be the translated points at distance $R$. There is at least one such point by finiteness.

The convex hull of $T$ is compact as the continuous image of its closed bounded simplex of coefficients. Let $p$ have smallest norm in this hull. For $v\in T$ and $0<t\le1$, the vector $p+t(v-p)$ belongs to the hull, so

$$
0\le 2t\,p\cdot(v-p)+t^2\|v-p\|^2.
$$

Divide by $t$ and let $t$ decrease to zero to obtain $p\cdot v\ge\|p\|^2$. If $p\ne0$, moving the center to $tp$ gives $\|v-tp\|^2\le R^2-(2t-t^2)\|p\|^2<R^2$. Each noncontact stays strictly inside for sufficiently small $t$ by continuity. There are only finitely many restrictions, possibly none. Thus all distances are strictly smaller than $R$, a contradiction. Hence $p=0$.

**B.** Represent zero by a convex combination of points of $T$ using the fewest positive terms. Write these points and weights as $v_i,p_i$ for $1\le i\le m$. A nontrivial relation $\sum_i a_i(v_i,1)=0$ has coefficients of both signs. For $s=\min_{a_i>0}p_i/a_i$, replacing $p_i$ by $p_i-sa_i$ preserves the sum and the weighted vector. All coefficients remain nonnegative and at least one vanishes, including when several ratios attain the minimum. This contradicts minimality. Thus the lifted vectors are linearly independent, so the support is affinely independent and $m\le d+1$.

**C.** For fixed $i$, expand the squares, using $\sum_j p_jv_j=0$ and $\|v_j\|=R$. The diagonal term vanishes, giving

$$
2R^2=\sum_j p_j\|v_i-v_j\|^2\le (1-p_i)D^2.
$$

Average this inequality with weights $p_i$. Expanding $\sum_i(p_i-1/m)^2\ge0$ then gives

$$
2R^2\le (1-\sum_i p_i^2)D^2\le (1-1/m)D^2\le \frac d{d+1}D^2.
$$

For $D>0$, equality requires $m=d+1$ and uniform weights. Every weight is positive, so each fixed-$i$ inequality is an equality. Each distinct pair must be distance $D$ apart.

**D.** Suppose $S$ contains regular simplex vertices $w_1,\ldots,w_n$ with $n=d+1$ and side $D>0$. Let $b$ be their average. For any center $z$,

$$
\frac1n\sum_i\|z-w_i\|^2
=\|z-b\|^2+\frac1{2n^2}\sum_{i,j}\|w_i-w_j\|^2
=\|z-b\|^2+\frac{dD^2}{2(d+1)}.
$$

Indeed the double sum expands to $2n\sum_i\|w_i\|^2-2n^2\|b\|^2$, and it has $n(n-1)$ nonzero terms of size $D^2$. The squared radius of any enclosing ball is at least the displayed average.

**E.** If $D=0$, all points coincide and $R=0$. For $D>0$, A and B supply the hypotheses of C using only translated contacts. In the equality case translating the support back gives the required simplex in $S$. Conversely, D supplies the matching lower bound even if $S$ contains additional points.

## Serving observations

The first five active GPU samples spanned 60.7 seconds. The server generated 1,581 tokens per second in aggregate during that window, including reasoning. The initial sample showed 12 active requests and all eight GPUs at 89–91% utilization. Over the first 288.5 seconds the aggregate rate was 1,220 tokens per second. Later the server concentrated six requests on two replicas, leaving the other four GPUs idle. After speculative acceptance stopped, the aggregate rate fell to about 300 tokens per second for a minute. These samples measure the mixed workload. They do not establish the best topology or a speedup for an individual proof.

The four matched searches accounted for 846,197 generated tokens over 35 min 58 s of shared wall time, about 392 tokens per second. The separate assisted attempts began after the planned geometry run had stopped. Counting those and the post-trial control, the eight-GPU server recorded 77 completed requests, 163,555 prompt tokens and 1,328,355 generated tokens. All three counts agreed with private traces. No vLLM cache preemptions were recorded. Earlier spot capacity interruptions occurred during setup. A regular eight-GPU allocation was unavailable in the first region.
