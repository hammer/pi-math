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
