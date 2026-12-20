# Onboarding validation record

Date: **2026-09-19**. Scope: software and documentation implementing [issue #9](https://github.com/hammer/pi-math/issues/9), following its posted research plan and adversarial review.

> This dated record preserves the original run. For the later discovery results, see the [current verification guide](VERIFY.md#reproducible-ablation) and [experiment summaries](REPLICATION.md).

## Executed locally

Environment: Linux x64, Node **24.19.0**, Pi coding-agent/pi-ai **0.85.1** from the lockfile. The normal suite requires no API key, GPU, model weights, or Lean installation.

| Check | Result |
| --- | --- |
| `npm run check` | TypeScript clean; **62 tests passed**, zero failed/skipped |
| Every preset loaded by Pi | All **11** provider/settings pairs accepted by the actual registry |
| Every preset's request | Actual Pi HTTP client sent to a loopback mock server; expected reasoning mapping, alias, and output cap checked |
| Transport adversarial cases | Streamed reasoning separated from final JSON; native numeric effort; explicit/default/off controls; mandatory thinking; fixed Kimi sampling; schema request; both cap fields; 401/404/429; malformed/truncated/empty replies; tools; disconnect; cancellation; timeout |
| Reservation and isolation attacks | Inherited payload fields and post-hook serialized model/cap/tool/completion-count changes refused; local remote destinations/redirects rejected |
| Setup/doctor | Preview, idempotent merge, private backup, conflicts, malformed files, symlinks, cancellation, custom agent directory, legacy settings/checkpoints, role overrides, scope, parent distinction, two-call probe |
| Evaluation | Credential-free default dry run, bounded scripted execution, exact divisor checking, retained errors, rubric isolation, no automatic human/proof-quality verdict |
| `npm run demo` | Exact fixture exposes torus/two-spheres counterexamples and produces a linear certificate conditional on supplied premises |
| `npm run verify:certificate -- test-output/demo/certificate.json` | Independent checker accepts the generated certificate against the exact statement/premises |
| `npm run ablate` | Corrected five-seed engineering fixture: 0/5 in every mode after excluding algebraic restatements of supplied premises; not a paper replication |
| `npm run evaluate -- --preset local-ds4 --max-output 1024` | Dry run reports six requests / 6,144 reserved output tokens; no inference sent |
| `npm pack --dry-run --json` | Package assembles with source, examples, and guides |
| `git diff --check` | No whitespace errors |

GitHub Actions runs the same credential-free checks on Node **22.19.0** and **24**. Consult the [workflow runs](https://github.com/hammer/pi-math/actions/workflows/ci.yml) for the exact published commit's CI result; this record's local results do not assert a CI result before it runs.

## Findings corrected during implementation

1. Workers previously omitted their own reasoning controls. The new adapter resolves and records role settings; tests inspect actual HTTP requests rather than only mocked method arguments.
2. Generic payload overrides could evade budget and isolation assumptions. Requests are checked again after provider hooks, immediately before fetch.
3. Input character bounds alone could exceed a local context. A labeled conservative UTF-8 byte estimate plus output reserve is checked against declared model/server bounds. It can overestimate; the server's actual configuration still matters.
4. Local parent selection could conceal hosted worker overrides, or vice versa. Doctor checks workers separately and reports the parent; local worker transport rejects other origins and redirects.
5. Setup could overwrite unrelated provider entries or repeat backups. It now previews, refuses conflicting values, preserves unknown unrelated fields, locks writes, backs up once per actual change, and reloads without a network catalog refresh. It is not a transaction with unrelated editors; avoid concurrent manual writes.
6. A schema-valid false acceptance could become a misleading evaluation “pass”. The runner records `returned` separately from mathematical correctness, leaves human judgments null, and checks only the explicit integer witness automatically.
7. Unsupported non-OpenAI controls were detected only at dispatch, and automatic reasoning was reported more strongly than applied. Doctor now rejects explicit unsupported controls in preflight and reports provider defaults accurately for those APIs. Undeclared generic off mappings also fail visibly.
8. Download size and an API model ID could be mistaken for RAM fit or exact weights. Documentation now separates deployed packing, working memory, engine compatibility, aliases, and recorded provenance.

## Not executed; no claim of validation

- No paid hosted inference, real local weight inference, GPU memory measurement, throughput benchmark, or proof-quality comparison was run in this environment. No provider credential or suitable loaded model/hardware was available for these exercises.
- Bonsai, Unsloth, Ollama, LM Studio, ds4, and vLLM recipes are **source-reviewed and mock-transport-tested; live-validation-pending**. No recipe is labeled tested on hardware merely because its JSON loads.
- Source pins document reviewed code, not an executed engine build: llama.cpp `5b59b83f4e2101ea173d4f853a0522d9971f48c6`; PrismML fork `9a9394a895b96003ca842a6041cb28ac49a108f7`; ds4 `8db1d1d155cb0400a86a86b9c62d0defb3a6148b`.
- The six-task runner is a worker sanity suite. Full live proof gates, parent tool invocation, interactive navigation, and independent mathematical adjudication remain acceptance exercises described in [EVALUATION.md](EVALUATION.md) and [VERIFY.md](VERIFY.md).
- Native constrained-output success depends on the actual endpoint/schema/parser combination. The default remains prompt JSON with strict local validation; unsupported native constraints fail without fallback.
- Local-only policy controls worker destination URLs, not a local server's internals, OS networking, or other Pi extensions. API keys remain in Pi's existing credential system. Hosted workers receive their prompts; audit exports contain mathematical prompts and answers.
- Output reservations do not provide a dollar cap, deterministic generation, or a mathematical correctness guarantee. A completed natural-language proof remains separate from an executed formal certificate.

Keep issue #9 open for real hosted/local smoke evidence and broader human-reviewed model recommendations. Do not change a preset's validation status without recording the exact model/runtime/hardware and results.

## December 2026 Pochi field test

On **2026-12-19**, an agent ran three interactive Pi sessions at [`7c76174`](https://github.com/hammer/pi-math/tree/7c76174) with Pochi as the selected parent and worker. The agent used slash commands and supplied guidance during each session. The [custom configuration](LOCAL-MODELS.md#fm-pochi-on-vllm) used BF16 step 225 on one H200 with vLLM 0.25.1, Olmo3Sink `463682bb`, FlashAttention 3, the `deepseek_r1` parser and native JSON schema. Worker settings were temperature 1, top-p 0.95, 65,536 context, 32,768 combined output tokens and a 900 s timeout. Each session used one candidate and one reviewer. Some sessions overlapped.

| Interactive problem | Outcome after feedback | Saved phase | Calls | Generated tokens |
| --- | --- | --- | ---: | ---: |
| [Tree leaf bound](https://github.com/hammer/pi-math/issues/24#issuecomment-7876052197) | Sharp bound and construction. A stale objection and major obligations remained. | `explore`, round 2 | 14 | 76,671 |
| [Uniform convergence](https://github.com/hammer/pi-math/issues/24#issuecomment-7876403427) | Valid route and examples. The curator added a false witness. | `explore`, round 1 | 8 | 127,739 |
| [Minimum enclosing ball](https://github.com/hammer/pi-math/issues/24#issuecomment-7876812805) | The critic caught an invalid comparison of upper bounds. The agent paused before gate assessment. | `gate`, round 1 | 7 | 138,519 |

All three checkpoints reloaded. Their exported audit records and artifacts matched the stored objects. The [separate comparison](EVALUATION.md#score-a-proof-one-claim-at-a-time) added three direct proof calls and two fresh reviews. Token totals include failed requests recovered from private traces.

None of these three sessions reached route approval. They did not exercise decomposition, final acceptance, independent human grading or autonomous parent tool use. They provide evidence for the custom Pochi setup only. The built-in `local-vllm` recipe uses different weights and hardware. The fixes motivated by this run have separate regression tests. See [issue #24](https://github.com/hammer/pi-math/issues/24) for methods and interventions.

**Offline follow-up, 2026-12-20.** Replaying final text, stop reasons and usage from all 34 requests through Pi's HTTP client and the updated adapter reproduced the server totals of 87,159 input and 407,414 generated tokens. All four length stops remained errors. The updated status and route views loaded the three saved workbenches. This replay checks accounting and compatibility. The effect of the changed prompts and schemas on live model answers remains unmeasured.

## Subsequent proof experiments

The [longer single-H200 runs](POCHI-GEOMETRY.md) and [eight-H200 comparison](POCHI-PLAN-TRIAL.md) used separate command-line experiments. They tested whole-proof search, fixed plans and two fresh reviewers. The assisted corrections used a private controller during the trial. The [interactive correction commands](USAGE.md#test-and-repair-a-lemma) have since been checked with scripted workers and the [counterexample calculations](VERIFY.md#replay-a-counterexample-offline) replayed locally. These results leave live end-to-end validation of the current interactive commands open.
