# Evaluate your model before relying on it

Choose the smallest experiment that answers your question. Run terminal commands from the checkout. The `npm run` evaluation and benchmark commands below preview their plans by default. Adding `--live` sends requests and can incur charges.

| Question | Start here | What you get |
| --- | --- | --- |
| Is the worker reachable? | [`/math doctor --probe` in Pi](ONBOARDING.md#optionally-test-the-connection) | Two live synthetic requests |
| Can it follow the mathematical prompts? | [`npm run evaluate`](#preview-without-sending-requests) | Six tasks with an exact check for one counterexample and rubrics for human review |
| Can it write a whole argument? | [`npm run evaluate:search`](#compare-proof-search-strategies) | Drafts, critiques or ballots depending on the variant |
| Does splitting the proof help? | [`npm run evaluate:plan`](PROOF-PLANS.md) | Reviewed lemmas, two final checks and a report that supports assisted revisions |
| Does it catch known errors? | [`evaluate:plan --control`](PROOF-PLANS.md#test-the-reviewers) | Three reviews of the same argument |
| Is the server faster? | [`npm run benchmark:serving`](#benchmark-serving) | Timing and usage without saved answer text |

For the measured results and their limits see [the Pochi trials](README.md#what-happened-in-the-pochi-trials). Keep original attempts and [assisted repairs](PROOF-PLANS.md#correct-one-lemma-in-a-saved-experiment) separate. To challenge a claim during an active proof, use [the interactive workflow](USAGE.md#test-and-repair-a-lemma).

## Six-task worker evaluation

The suite uses the worker broker, adapter and proof schemas. The [manifest and human rubrics](../src/evaluation.ts) stay separate from the answers. Revision `math-onboarding-v2` keeps the six v1 problems and tightens the review schema. These reviews have no inherited objections, so `resolved` must be empty. Compare runs from the same revision. Only the integer counterexample gets an automatic exact check in this suite. Human reviewers score the other answers using rubrics withheld from workers.

## Preview without sending requests

From the checkout after `npm ci --ignore-scripts`:

```sh
npm run evaluate -- --preset local-ollama
```

Expect a JSON plan followed by “No files changed; no model requests sent.” The default is **six sequential requests, 4,096 output tokens each, at most 24,576 reserved output tokens**, without retries. No model registry or credentials are read in dry-run mode. You can preview other presets and caps the same way.

For the [custom Pochi profile](LOCAL-MODELS.md#fm-pochi-on-vllm), preview the tested worker cap explicitly. The evaluation CLI uses 4,096 tokens unless you supply `--max-output`, even with a settings file.

```sh
npm run evaluate -- --settings examples/pochi/settings.json --max-output 32768
```

Expect `preset: null`, the Pochi parent, and 196,608 reserved output tokens. The worker settings come from the file. Inspect `config.models` for any role-specific overrides.

## Run the six requests explicitly

First configure your model through Pi's `/math setup ... --apply` and run `/math doctor`. Leave a local server running if using one. Then, in the terminal:

```sh
npm run evaluate -- --preset local-ollama --live --out test-output/models/qwen-local-01.json --label 'Qwen3.8 27B; Ollama VERSION; model digest DIGEST; MACHINE and RAM; context 32768'
```

Replace the capitalized label placeholders with the values from your machine and model manager. For hosted models, label the endpoint, snapshot if known, actual upstream route, and date. For GGUF/ds4, record the filename, checksum, engine commit, GPU/CPU and memory, context, cache precision, and launch command. Unknown provenance should say **unknown**, not be inferred from an API alias.

`--live` may incur hosted charges. Token reservations are not a dollar cap. The output file must be new; the command refuses to overwrite it before making any model call. It uses Pi's existing auth and provider file, with no second credential store or automatic catalog network refresh. It records progress after each case and handles Ctrl-C cancellation. A request failure remains in the report. A timeout cancels the broker and prevents further dispatches; skipped/failed cases are not successes.

The report contains prompts, final response text, model identifiers, effective requested settings, endpoint origins, configuration/task hashes, call timestamps, reported usage, errors, exact-counterexample results and blank human judgments. Pi Math excludes separate reasoning blocks. Use start and finish timestamps for elapsed time. Reported cost comes from provider metadata. Track hardware charges, peak memory and actual weight identity separately. Files are created with owner-only permissions where supported.

## Judge the mathematics

Keep the original report unchanged and write a separate review file with each case ID, judgment, reviewer, and reason. For every output, first ask whether it parsed and completed; then ask whether its mathematics was correct. A case marked `returned` means schema-valid output, **not** a passed proof. `humanJudgment` stays null until a human adjudicates in the separate review record.

Check the proof's base case, induction step, and domain. On the reviewer cases, identify whether each objection is real and material. On repair, make sure the model retains the amended hypothesis. On the counterexample, `exactWitness: true` confirms the integer domain and a proper divisor of n²+n+41; it establishes that one counterexample only. If you disagree with an automatic witness result, independently multiply and divide the reported integers.

For these three review cases, treat the flawed and missing-hypothesis arguments as positives for **material error detection**. Count a true positive only if the reviewer locates a real material error; a spurious fatal objection to the valid proof is a false positive. Report precision TP/(TP+FP) and recall TP/(TP+FN), with undefined denominators shown as undefined. With only three cases these are sanity checks, not statistically reliable quality estimates. Have a second reviewer assess contested outputs without seeing model names when feasible.

### Score a proof one claim at a time

The [Pochi field test](ONBOARDING-VALIDATION.md#december-2026-pochi-field-test) used new statements in addition to the standard suite. The [direct comparison](https://github.com/hammer/pi-math/issues/24#issuecomment-7876680675) asked for one proof per statement without prior history. For each completed proof, a [fresh critic](https://github.com/hammer/pi-math/issues/24#issuecomment-7876757878) received the target and answer without the agent's checks. Keep the guided sessions and these direct calls separate.

| Claim or event | Evidence | Judgment |
| --- | --- | --- |
| Tree equality occurs for arbitrarily large orders | The direct proof attached a leaf to each internal vertex of an $m$-vertex path. This gives $2m-2$ vertices and $m$ leaves for every $m\ge2$. | Correct in 4,337 generated tokens. The critic agreed. |
| Monotone convergence to a continuous limit on a compact space is uniform | $f_n\le f$ and the closed sets $\{f-f_n\ge\varepsilon\}$ decrease to the empty set. Compactness makes one empty. | Correct proof in the direct answer. Score the two requested examples separately. |
| Dropping compactness | At $x=1$ the proposed ramp fell from $f_1(1)=1$ to $f_2(1)=0$, violating monotonicity. | Invalid example. Critic caught it. |
| Dropping continuity of the limit | The pieces disagreed at $1/n$. In the interior, $f_2(3/4)=3/2$ exceeded the requested bound of 1. | Invalid example. Critic endorsed it despite requesting revision overall. |
| Geometry, direct call | The provider reported a length stop after 32,768 generated tokens with empty final text. | No proof to grade. |
| Geometry, interactive route | The strategy inferred a comparison of two quantities from two upper bounds on the same sum. For instance, $1\le3$ and $1\le2$ do not imply $3\le2$. | Invalid inference, identified by the critic even after an agent hint supplied the weighted identity. |

For each attempt record the worker role, hints, stop reason, schema and local validation errors, mathematical checks, reviewer findings and resulting phase. A model's “complete” or “ready” describes its own assessment. Check where a disputed claim first appeared. In the guided analysis run the curator claimed that $\min(1,nx)$ had error 1 at $0$ and $1/n$. The actual error is zero at both points and $1/2$ at $1/(2n)$.

**Count failed requests.** Four of the 34 calls spent their entire allowance on reasoning. They accounted for 131,072 of 407,414 generated tokens. In the tested revision these counts were missing from the Pi Math audit and were recovered from server traces. Current [worker records](USAGE.md#troubleshoot-a-proof-session) preserve reported usage on length stops. A disconnect may still leave usage unknown. Keep source artifacts, errors, elapsed times and any server traces private. Publish redacted measurements. When sessions overlap, adding request durations overstates elapsed time.

### Check the certificate boundary

Run the offline checks from the checkout.

```sh
npm run demo
npm run verify:certificate -- test-output/demo/certificate.json
npm run ablate
```

Those execute the existing exact discovery/checking fixture independently of the language model. See [VERIFY.md](VERIFY.md) for premises, counterexamples, and supported linear certificates. Changing the language model does not extend the Lean adapter's expression language or tactic support.

## Compare models fairly

Use the same manifest revision, output caps, context bounds, and repetitions. The runner removes explicit thinking-token splits for the matched-cap comparison, uses concurrency 1, and retains the selected preset's supported effort/sampling unless you override effort. Inspect the printed plan. The same cap is only a matched reservation, not identical compute: models tokenize and spend reasoning differently. Record actual usage and elapsed time; compare costs against real billing where necessary.

```sh
npm run evaluate -- --preset hosted-value --max-output 4096
npm run evaluate -- --preset hosted-kimi --max-output 4096
npm run evaluate -- --preset hosted-qwen --max-output 4096
```

These remain dry runs. Add `--live`, a unique `--out`, and a provenance `--label` to each run only when ready. Repeat, rather than trusting one sample. Reviewers should distinguish truncation caused by the cap from incorrect completed reasoning. More demanding trials can use `--max-output 16384` and a supported `--effort`; label that a separate quality track. If local metadata or context rejects the cap, fix the actual server/model configuration deliberately; the CLI does not bypass it.

For homogeneous versus mixed-family review, copy and edit a complete settings file and pass `--settings project-settings.json`. Providers must already exist in Pi. Configure both model and generation role overrides. The CLI uses `inference.models.default` as its parent when present and the preset's model otherwise. Compare the same cases and human judgments. A different critic may still make the same errors.

Parent-agent tools are a separate optional acceptance exercise. In a fresh Pi session after selecting the model, ask it to use `math_research` with action `status`, and inspect that actual tool invocation. This single conversation may be billed and is governed by Pi's parent settings, not the six-call runner's budget. A successful worker suite does not prove tool compatibility. The slash-command workflow works without parent tool calls.

Before calling a recipe validated end to end, also complete the beginner theorem through its route and plan gates and export, cancel a running request, and inspect the recovered state. Store the report, human judgments, software versions, hardware and failures together. Update the preset status only with that evidence.

## Compare proof search strategies

To split a whole theorem into claims and audit the assembled argument, see the [fixed proof plan experiment](PROOF-PLANS.md). The same blind grading command accepts both types of report.

Use the separate [proof search runner](../examples/evaluate-proof-search.ts) to study one fixed proof obligation. It never changes a proof session, approves a route or accepts a proof. The default task is the [minimum enclosing ball problem](../examples/proof-search/geometry.json) from [#24](https://github.com/hammer/pi-math/issues/24). Supply `--task file.json` for another statement. Include a nonempty `problem` string and, if needed, `assumptions` (strings), `dependencies` (objects with `id` and `claim`) and `objections` from the existing ledger. Verify these inputs before running the experiment. Changing any of them requires a new run.

Other bundled tasks cover the [tree bound](../examples/proof-search/tree.json), [uniform convergence](../examples/proof-search/convergence.json) and [triangle-free graphs](../examples/proof-search/triangle-free.json). For grading, consult the [geometry reference proof](POCHI-GEOMETRY.md#independent-reference-proof-for-grading) and [claim-by-claim checks](#score-a-proof-one-claim-at-a-time). Keep grading material out of worker prompts.

Preview a run without loading credentials, contacting a server or writing results.

```sh
npm run evaluate:search -- --variant repair --settings examples/pochi/long-search.json --seconds 4800 --retry-tokens 16384
```

| Variant | First drafts | New drafts from critiques | Reviews | Ballots | Maximum calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| `single` | 1 | 0 | 0 | 0 | 1 |
| `compact` | 4 | 2 then 1 | 7 | 0 | 14 |
| `balanced` | 4 | 2 then 1 | 7 | 0 | 14 |
| `independent` | 6 | 0 | 6 | 2 | 14 |
| `repair` | 4 | 2 | 6 | 2 | 14 |

The reference reproduces the direct prompt used for standalone problems in #24. Compact and balanced both return the reviewed root when eligible. Only the parent sampling differs. Repair gives each reviser three drafts and their critiques when all four originals are available. Both selection variants keep every reviewed draft eligible across rounds. They exclude incomplete drafts, declared gaps and unresolved serious objections. Invalid outputs and their costs remain in the audit. A missing review disqualifies that draft. Shared objections about the target and human objections follow every candidate unless the reviewers for that candidate explicitly resolve them. A human override stays visible.

The shortlist orders eligible drafts by the fewest remaining concerns with seeded tie-breaking. A sole eligible draft is selected without ballots. With two finalists the selector gets the statement, assumptions, dependencies and two proof bodies in both orders. It gets no reviews, rank or source IDs. Both votes must identify the same draft. A split, invalid ballot, explicit abstention or empty pool returns no proof. A winner still needs independent checking.

For a live run, use a settings file with a default worker and a matching Pi registry. For the [long Pochi example](../examples/pochi/long-search.json), [match the server, registry and worker settings](LOCAL-MODELS.md#allow-more-reasoning-time) first. The 128,000-token cap includes reasoning. Ballots have a 56,000-token cap. These limits can be expensive. The example reserves up to 1,648,000 tokens for repair and 1,792,000 for a compact tree. Choose lower caps if needed.

```sh
npm run evaluate:search -- --variant repair --settings examples/pochi/long-search.json \
  --seconds 4800 --retry-tokens 16384 --live --out test-output/search/repair.json \
  --label 'Describe the actual weights, revision, runtime and hardware'
```

Each call counts against the limits, including failures. By default there are no retries. For multi-call runs, `--retry-tokens` allows **one** fresh attempt on the first eligible length stop, capped at the smaller of that amount and the original cap. The fresh request asks for a shorter answer to the original task. The truncated response remains a failure. No partial response is supplied as evidence. A retry uses a call slot, so it can prevent the two ballots or exhaust the budget before a root. Ballots are never retried. `--seconds` limits the entire run, including queued calls. The configured worker timeout also applies.

The final summary includes the first locally valid draft time, reported tokens, elapsed time, failed calls, length stops and repetition alerts. Throughput includes failed requests and returns null if any request lacks output usage. `originalDraftsUsed` counts distinct first-round drafts in the parent lists of reviewed revisions. This measures exposure. It cannot tell whether a good argument survived rewriting.

The [matched plan comparison](PROOF-PLANS.md#protocol-for-the-first-pochi-trial) omitted `--retry-tokens`.

### Detect repeated reasoning and answers

Set `inference.observeRepetition` to `true` to watch for loops. Both long profiles ([Pochi](../examples/pochi/long-search.json) and [Mochi](../examples/mochi/long-search.json)) enable it. Omit the setting to disable it.

On compatible OpenAI streams, Pi Math applies the [Pochi compression test](https://github.com/fieldsmodelorg/pochi-imo26/blob/f7b26d683a9c139a5991d2bae48f3392920af9f2/evaluation/harness/loop_detect.py#L34-L121) separately to reasoning and final text. It checks the first 12,000 Unicode code points and slides each window by 1,000. A zlib-compressed UTF-8 byte fraction below 5% once or below 18% for 20 consecutive checks triggers one warning per channel per call. The final window includes the streamed JSON syntax. A missing stream, a short answer or a less regular loop can escape detection. Repeated equations and legitimate tables can trigger it.

| Channel | Progress event | Flag in `response.settings` | Calls in search and plan summaries |
| --- | --- | --- | --- |
| Reasoning | `repetition` | `repetitionDetected` | `reasoningRepetitionAlerts` |
| Answer | `answer-repetition` | `answerRepetitionDetected` | `answerRepetitionAlerts` |

`repetitionAlerts` counts calls with either flag once. Older reports only observed reasoning. The diagnostic records flags without saving excerpts or reasoning. Normal private audit records still contain the final text. Warnings preserve the stream, timing, token charges, validation and stopping rules. Inspect the answer before treating a warning as a failed proof. See the [Mochi replay and proposed comparison](MOCHI.md#reduce-wasted-output).

### Grade the drafts without seeing ranks

Keep the reports private. They include the task, prompts, final answers, objections and timing. For a comparison, fix tasks, seeds, checkpoint, sampling, call ceiling, total output allowance and deadline before running each variant. Include the one-shot reference and use held-out problems for decisions about deployment. A grouping seed controls the local shuffle. It cannot ensure identical model sampling.

```sh
npm run grade:search -- --out test-output/search/blind.json test-output/search/repair.json test-output/search/compact.json
# Have an independent reviewer fill in correct (true or false) and reason for each proof.
npm run grade:search -- --grades test-output/search/blind.json test-output/search/repair.json test-output/search/compact.json
```

Identical proof bodies on the same target appear once. The grading file still contains your problem and answers. The scorer checks the saved target and draft hashes, then reports whether each run contained a correct draft, shortlisted one, ranked one first and delivered one. A null result means no selection. Count abstentions, errors, incomplete runs and invalid approvals separately. Report elapsed time and actual input and output usage alongside reservations. Keep selection experimental until blind grading shows more correct answers at comparable cost without more false approvals or lost objections.

## Benchmark serving

Use `npm run benchmark:serving` to compare one serving configuration at a time. Use the six-case evaluation above for private review of the actual mathematics. The performance runner discards model text and only writes a metrics report. Both commands default to a dry run.

```sh
npm run benchmark:serving -- --workload tasks
npm run benchmark:serving -- --workload long-shared --concurrency 2 --repetitions 5 --warmup --deadline-seconds 600
```

The first plan reserves six calls. The second reserves 23, including three sequential warm-ups. Neither reads the Pi registry, credentials or settings file. For a live run, use a separate Pi profile with a configured provider and a complete settings file selecting that provider for the worker roles. See the [Pochi example](LOCAL-MODELS.md#benchmark-pochi-on-nebius). Check the destination in `/math doctor` before sending requests. Run against an idle, dedicated server. Shared traffic changes both queueing and cache hits.

```sh
npm run benchmark:serving -- --live --settings examples/pochi/math.json --out baseline.json \
  --workload tasks --concurrency 1 --repetitions 1 --max-output 4096 --deadline-seconds 600 \
  --min-speedup-pct 10 --max-regression-pct 10
```

A live run can cost money. Use a new report filename each time. The benchmark applies the chosen output cap to all roles like the sequential evaluation and checks the total reservation against the settings file. The deadline covers warm-up and measured requests. Ctrl-C and the deadline cancel queued and active work. A per-request timeout also stops the broker. The timer does not stop VM billing. Set a separate infrastructure spending limit and shutdown policy.

### Compare like workloads

| Workload | One repetition |
| --- | --- |
| `tasks` | All six public cases, including proof, review, repair and the exact witness |
| `short-shared`, `long-shared` | Four independent proof reviews with matching prefixes and distinct suffixes |
| `short-unique`, `long-unique` | The same four reviews with distinct early tags to break long prefix reuse |

1. Record hardware, checkpoint, server version and flags privately. Fix sampling, parser, schema mode, context, output cap and repetitions. Select a primary metric and thresholds before running. The threshold flags record a decision rule for manual comparison. They do not change the workload or automatically promote a configuration.
2. After a restart, run `tasks` at concurrency 1 with and without `--warmup` on separate starts. Compare time to the first validated task including all warm-up work. For cache comparisons use a fresh server cache per condition. Unique tags repeat across invocations. Compare short and long prompts separately and check actual input counts.
3. For aggregate throughput, run the same workload at `--concurrency 1`, `2`, then `4` if memory permits. Hold the server's sequence limit fixed for this sweep, then test changes to that limit separately. Repetitions run sequentially. Inside a repetition the shared broker limits parallel work. The ordinary `evaluate` command stays serial.
4. Repeat promising changes together. Keep failures and truncated answers in the comparison. Inspect provider-reported queue time, prefill, prefix hits, preemptions, decode time and peak memory alongside the client report using [vLLM metrics](https://docs.vllm.ai/en/stable/usage/metrics/) where available. Use differences between counter snapshots on an otherwise idle server.
5. Recheck valid and flawed proofs, the missing hypothesis, repair and the exact witness with the private evaluation. Review the mathematics independently. Finally compare wall time for the same approved proof plan with independent sections. Set `inference.concurrency` in separate settings before starting each proof. Keep the same widths, reviewers, gates, retries and total budget. A critic still needs its draft and dependent sections still wait for prerequisites.

### Compare prompt and cache settings

For an offline comparison, install the repository dependencies with `npm ci` and the Python packages `jinja2` and `tokenizers` in a virtual environment. Set `MODEL` to a local directory containing the pinned Pochi `tokenizer.json` and `chat_template.jinja`. The script verifies both files against the [manifest](../examples/pochi/target-manifest.json). It uses only public prompts and needs no model weights or credentials.

```sh
python3 -B examples/pochi/profile_prompts.py "$MODEL"
npm run benchmark:serving -- --workload tasks --compact-schema
```

The first command counts tokens with the chat template. The second previews the client plan. Each pair below shows the full prompt followed by the compact prompt for one repetition.

| Workload | Input tokens | Estimated uncached at 256 tokens per block | Estimated uncached at 32 tokens per block |
| --- | ---: | ---: | ---: |
| Six public tasks | 2,447 → 1,744 | 1,935 → 1,232 | 1,679 → 1,232 |
| Four short shared prompts | 2,256 → 1,728 | 720 → 960 | 624 → 480 |
| Four long shared prompts | 10,192 → 9,664 | 3,280 → 2,752 | 2,608 → 2,464 |

The estimates assume an empty cache, serial requests, reuse of all matching whole blocks and no eviction. A shorter prefix can lose a reusable block, as in the short shared workload at 256. The counts do not measure cache hits, latency or decode speed.

On a dedicated server, repeat the live command above with a fresh report name and `--compact-schema`. The flag requires native schema mode on every role in the run, including warm-ups. Repeat both prompt modes with the launcher set to `--block-size 32` instead of its default 256. Start each condition with an empty prefix cache. Compare both shared and unique workloads, measured cache use, time to first token and validated responses per minute. For private quality review set `inference.generation.default.structuredOutput` to `json-schema-compact` in a copy of the Pochi settings and check for role overrides.

### Reading the report

- `plan.compactSchema` records the command-line override. `structuredOutputByRole` lists the resolved modes for the public roles in this run, including settings-file overrides. A compact mode may still use the full prompt for unsupported schemas.
- `warmup` holds one short generation per schema. `firstValidMs` starts before warm-up and ends at the first validated measured response. `batches` keeps samples in submission order. At concurrency 1, inspect the first sample separately from subsequent samples. `summary` covers all measured requests including the first, excluding warm-up.
- `queueMs` measures waiting for a Pi slot. Other sample times start at worker dispatch. `firstTokenMs` counts the first nonempty reasoning or answer delta. `firstAnswerMs` counts the first answer text. `completedMs` includes transport and Pi assembly. `validatedMs` includes JSON parsing and schema checks. Streaming observations use the guarded OpenAI-compatible HTTP event stream. Missing signals are null. The Pi status line reports milestones without showing intermediate text.
- `inputTokens` includes cached tokens and `outputTokens` includes reasoning tokens. The `cachedInputTokens` and `reasoningTokens` fields show the corresponding subsets. Pi can supply zeros when usage is missing, so only positive counts are recorded. A null breakdown cannot confirm a cache miss or the absence of reasoning. `reportedInputTokens` and `reportedOutputTokens` sum available counts only.
- Per-request decode rate estimates (generated tokens − 1) divided by seconds from first delta to completion. Batched deltas and transport overhead affect the estimate. Aggregate rate divides all reported output tokens by measured wall time, including incomplete generations. Missing output usage makes that rate null. Distributions show observed counts and median, plus nearest-rank p95 for at least 20 samples.
- `truncated` counts responses that hit the length limit. `reportedFailedOutputTokens` counts reported output spent on failed or invalid calls, already included in `reportedOutputTokens`. `timing.workerFailure` distinguishes truncation, empty text, tool use, aborts and provider errors when Pi returns a finish reason. Private audit records retain the provider finish reason, final-text blocks and reported usage, including on truncation. The benchmark discards all text. A fast run where every request hits its cap has zero validated responses per minute.
- `complete` requires every planned call to return schema-valid output. `materialObjection` records whether a review raised a non-minor issue. Check `exactWitness` separately. A nonzero exit can indicate an incomplete run or a false witness. Check calls against the plan for batches never started. No automatic retries occur.
- Review the JSON before sharing. Its fields exclude provider configuration, endpoints, timestamps, identifiers from the deployment, raw errors, prompts, answers and reasoning. Keep private evaluation files, process output and infrastructure logs separate.
