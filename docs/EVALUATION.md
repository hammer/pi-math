# Evaluate your model before relying on it

The diagnostic probe checks basic communication. This six-task suite checks more of the behavior pi-math needs, while keeping the cost bounded. It uses the actual worker broker, adapter, and proof/review schemas. It does not replace a complete proof workflow with human gates, measure frontier mathematical ability, or establish a winning model from six examples.

The manifest and human rubrics are in [`src/evaluation.ts`](../src/evaluation.ts). Revision `math-onboarding-v2` keeps the six v1 problems and tightens the review schema. These reviews have no inherited objections, so `resolved` must be empty. Compare runs from the same revision. Only the integer counterexample gets an automatic exact check. Human reviewers score the other answers using rubrics that stay out of model requests.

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
