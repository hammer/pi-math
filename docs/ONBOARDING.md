# Your first mathematical session

The [terminal demo](#check-a-supplied-identity) and [search in Pi](#search-for-a-statement-in-pi) work without a model, API key or Lean installation. For a model-assisted session, jump to the [induction proof](#review-an-induction-proof). You can also [replay a false lemma offline](VERIFY.md#replay-a-counterexample-offline).

Run shell commands in a terminal. Enter commands beginning with `/` inside Pi, one at a time. Each worked proof shows one possible outcome. Check `/math status` before following the next step.

## Check a supplied identity

Install [Node.js](https://nodejs.org/en/download) 22.19 or later and Git. In a terminal, clone the public repository and install the versions from the lockfile.

```sh
git clone https://github.com/hammer/pi-math.git
cd pi-math
npm ci --ignore-scripts
npm run demo
npm run verify:certificate -- test-output/demo/certificate.json
```

The demo first checks `V − E + F = 2`. Here V, E and F count vertices, edges and faces. The guess works on three visible rows. The full set of six includes a torus, which gives 0, and two disjoint spheres, which give 4. Look for `torus` and `two-spheres` in the output.

The second statement uses two supplied equations, `r1 + n1 = E` and `r2 + n2 = F`. Substitute them on the left to see why `V − E + F = (V − r1) − (n1 − r2) + n2`. The verifier checks the recorded arithmetic independently of the program that found the coefficients. You still have to justify the [mathematical interpretation](DATA.md#euler-fixture).

## Search for a statement in Pi

Launch Pi from the checkout. This command uses the tested **0.85.1** even if an older global Pi is on your path.

```sh
npm exec -- pi -e ./src/extension.ts
```

For use outside a checkout, run the following in a project you trust. If you already have Pi 0.85.1 you can skip the global install. Confirm the project trust prompt, then launch Pi or use `/reload`.

```sh
npm install -g @earendil-works/pi-coding-agent@0.85.1
pi --version
pi install git:github.com/hammer/pi-math -l
pi
```

Add `.pi/math/` to your own project’s `.gitignore`. That directory holds local research records, including model prompts and responses when workers are used. This repository already ignores it.

Run `/math help` and then `/math example`. This uses the bundled data and a separate offline algebra checker. Your current dataset, proof, saved settings and Lean configuration stay untouched.

| Round | What the search found | Why it matters |
| --- | --- | --- |
| 1 | `n1 + n2 = F` | `torus` and `sphere-and-torus` refute this guess. The search generated a different first guess from the terminal demo. |
| 2 | An implication ending in `E − r1 = n1` | The conclusion just rearranges a given equation. It earns a certificate but the search continues. |
| 3 | `V − E + n1 = n2 ⇒ V − F + r2 = r1` | The implication uses the premises and its left side. [Check it by substitution](REPLICATION.md#six-row-smoke-test). |

Open `research.md` at the printed path for the trajectory. To [verify round three](VERIFY.md#verify-an-exported-discovery-round), use its individual JSON file. A certificate covers one statement under the listed premises.

To run the search on the current branch from a checkout, use the commands below. They replace the active dataset and use the configured prover. The default is the algebra checker.

```text
/math discover policy symbolic
/math dataset examples/euler-data.json
/math discover run
/math export
```

`/math discover policy symbolic` changes just the search policy. Switch back with `/math discover policy model`. To write a proof about the last candidate, run `/math use-conjecture`. This starts a proof project with the premises from that round. [Choose a model](#choose-a-model) before running proof workers. See [how to format your own data](DATA.md).

## Review an induction proof

You can read this example before choosing a provider. It shows one scripted run. Live models may propose another argument, split the plan differently or stop at a budget limit.

If you already have an authenticated model selected in Pi, preview `/math setup current-model` and apply it with `/math setup current-model --apply`. If you have already configured dedicated workers, keep that configuration. Otherwise [choose a model](#choose-a-model) below and return here.

Run `/math profile single` and `/math doctor`. Check the worker destination carefully. Ordinary Pi messages use the separate parent model shown by `/model`.

**Before the first run**, remember that workers receive the problem, relevant research context and drafts. Hosted providers can charge for calls. With `single`, a two-section proof and no retries took **14 calls** across three runs, including two calls that collected reusable observations. Each `/math run` or `/math step` starts a new budget. Human acceptance records a decision about a natural-language proof. It supplies no algebraic or Lean certificate.

### Decide whether the route covers the target

```text
/math start Prove that for every integer n >= 1, the sum of the first n positive odd integers is n^2.
/math run
/math show route
```

After five calls the phase was `awaiting-route`. The strategy proposed induction. The gate added an obligation named `index` to explain the j-th odd term. Starting at 1 and adding 2 each time gives 1 + 2(j−1) = 2j−1. If the strategy fits, give your reason.

```text
/math approve The next odd term equals the difference between consecutive squares.
/math run
/math show plan
```

### Decide whether the plan covers every obligation

After two more calls the phase was `awaiting-plan`. Section `base` covered `index` and the case n = 1. Section `step` depended on `base`. A missing obligation needs a plan edit. For this plan the dependencies work.

```text
/math approve The first section justifies the indexing used by the induction step.
/math run
/math show draft
/math object list
/math audit cone
```

### Read the entire draft before accepting

After seven more calls the phase was `awaiting-acceptance`. Here is the mathematical text of the sample draft.

> **Index and base case.** The positive odd integers start at 1 and increase by 2, so the j-th is 1 + 2(j−1) = 2j−1. Let S(n) be the sum of the first n of them. Then S(1) = 1 = 1².
>
> **Induction step.** Suppose k ≥ 1 is an integer and S(k) = k². By the indexing formula, S(k+1) = S(k) + 2(k+1) − 1 = k² + 2k + 1 = (k+1)². The base case and induction give S(n) = n² for all integers n ≥ 1.

Try k = 1. The step adds 3 to 1, giving 4. For arbitrary k the next addend is 2k+1. Read the actual draft for both facts. The review cone highlights the assumptions, definitions and disputed claims that support the conclusion.

If you see a gap, [challenge or edit the step](#challenge-or-edit-a-step) before accepting. When you have checked the argument and resolved any serious objections and disputes, give your own reason for acceptance.

```text
/math accept I checked the indexing and the induction from n=1 for every positive integer.
/math export
```

### Challenge or edit a step

Suppose the draft jumps from `S(k) = k²` to `S(k+1) = (k+1)²`. You can ask for the missing calculation without replacing the draft. Substitute your own section ID from `/math show plan`.

```text
/math show section step
/math correct step Derive the next odd term from the formula for the j-th term. Show the algebra.
/math correct step --show
```

This costs two model calls for the proposal and critique. Inspect the argument. Does it explain why the next addend is `2(k+1)−1`? Has it kept the original assumptions? Give more guidance to refine the preview, or drop it with `/math correct step --discard`. If the review is clear and you agree, apply it.

```text
/math correct step --apply
/math run
/math status
```

The correction preserves independent sections. Dependents and the whole proof need review again. Use [the acceptance checks](#read-the-entire-draft-before-accepting) on the new draft.

| If you need to… | Try… |
| --- | --- |
| Test a suspected false inference | `/math challenge step` asks a fresh worker for an example. A [check from a file](USAGE.md#test-and-repair-a-lemma) runs offline. A checked violation reopens work immediately. |
| Record a gap without calling a model | `/math object add --section step Justify the last addend`. This opens a major objection and reopens the section and its dependents. |
| Supply the proof yourself | Run `/math export --blueprint` for a revision-bound template. Import it with `/math edit section step --file @"my notes.md"`. Human edits are pinned by default. |
| Guide an attempt before a draft exists | `/math edit steer step <guidance>` attaches a note for the next writer. |
| Pause and come back later | `/math cancel` stops active calls. Use [sessions and recovery](USAGE.md#sessions-and-recovery) to return to a saved branch. |

### When a route returns to exploration

The induction example took five calls to reach `awaiting-route`. In a [live tree problem](https://github.com/hammer/pi-math/issues/24#issuecomment-7876052197), Pi Math was back in `explore` after 14 calls, even though the gate model said “ready”. Here is how to investigate a run like that.

Use a fresh Pi session with your workers configured. Enter the commands one at a time. A single `/math step` can call a generator, a critic and a curator. Each step starts a fresh call budget.

```text
/math doctor
/math start Let T be a tree with n >= 2 vertices and no degree-2 vertex. Bound its number of leaves sharply and construct arbitrarily large equality examples.
/math step
/math status
/math show route
/math object list
```

Check the argument. For $L$ leaves the degree sum gives $2(n-1)\ge L+3(n-L)$, hence $2L\ge n+2$. Equality requires every nonleaf to have degree three. A list of trees on 2, 4, 6 and 8 vertices leaves the “arbitrarily large” part open. Starting from a single edge, attaching two leaves to any leaf increases the vertex count by two and the leaf count by one. That construction preserves equality indefinitely.

| Phase in `/math status` | What to do |
| --- | --- |
| `gate` | The strategy is saved. If it looks promising, run `/math step` to request the assessment, then inspect the phase again. |
| `explore` after assessment | Read the reasons under **Route approval unavailable**. The engine checks the decision, a stable architecture, serious objections on both artifacts, and every strategy and gate obligation. Only minor obligations can carry forward. |
| `awaiting-route` | The route is ready for your judgment. Review it before using `/math approve <reason>`. |

If only small examples were supplied, save the partial project and give one concrete instruction.

```text
/math export
/math reexplore Give one construction for every even size and verify the vertex degrees.
/math step
/math status
```

Re-exploration archives the route and records your guidance. It preserves the round count. Use `/math retry <reason>` for blocked section work after a plan exists. If no strategy was saved, check the last interruption in `/math status` and the [troubleshooting table](USAGE.md#troubleshoot-a-proof-session).

You can export at any phase. Only `accepted` records final human acceptance. See [how to resume from a checkpoint](USAGE.md#sessions-and-recovery).

## Choose a model

| Your situation | Start with | What you need |
| --- | --- | --- |
| You want the least setup or have an ordinary laptop | Hosted DeepSeek V4.1 Flash (`hosted-value`) | Internet and an OpenRouter account with API credit; questions go to the service |
| You want a model on your own computer and have about 24–32+ GB of available graphics/unified memory | Qwen3.8 27B in Ollama (`local-ollama`) | A large download, enough spare memory, and patience for local generation |
| You have a roughly 16 GB machine | Consider gpt-oss 20B in Ollama (`local-small`) | Check available memory first; its card describes 16 GB deployment, but other applications/context need space |
| You prefer a graphical model manager | Unsloth Qwen3.8 in LM Studio (`local-lmstudio`) | Follow the [LM Studio recipe](LOCAL-MODELS.md#lm-studio) |
| You want Bonsai, a specific Unsloth quantization, or ds4 | [Advanced local guide](LOCAL-MODELS.md) | A compatible runtime and a measured memory budget |

For a private FM-Pochi server, follow [the custom vLLM setup](LOCAL-MODELS.md#fm-pochi-on-vllm). The built-in `local-vllm` preset uses a different model.

These are starting points. See the [dated recommendations](MODELS.md) and [validation record](ONBOARDING-VALIDATION.md) for the limits of the testing. Setup saves project defaults in `.pi/math/settings.json`. Review the worker destination in `/math doctor` before returning to [the induction proof](#review-an-induction-proof).

### Connect a hosted model

Inside Pi:

```text
/login openrouter
/math setup hosted-value
```

Follow Pi's sign-in flow. Your OpenRouter API balance pays for requests; a chat subscription elsewhere does not pay this bill. Setup displays a **preview**: model name, memory note, file destination, and limits. It has not changed anything or sent a model request.

If the displayed settings are the ones you want:

```text
/math setup hosted-value --apply
/model
/math doctor
```

In the model picker, select **DeepSeek V4.1 Flash under openrouter**. Setup chooses the model for pi-math's isolated workers; `/model` chooses the model for ordinary Pi conversation. They are separate choices.

Expect “Offline configuration checks passed.” Warnings that no inference or RAM test was performed are normal. Setup preserves other provider entries, makes a private backup before changing an existing provider file, and refuses conflicting settings. It replaces this session's inference settings, including any previous role overrides. See [recovery](#if-something-goes-wrong) if it reports a conflict.

### Connect a local model with Ollama

Install and open [Ollama](https://docs.ollama.com/quickstart). Keep it running. Open a **second terminal**, still in your checkout, and download the model:

```sh
ollama pull qwen3.8:27b
```

This is about an 18 GB download. Use the local tag shown, not a cloud tag. Create a plain text file named `Modelfile` in this directory containing exactly:

```text
FROM qwen3.8:27b
PARAMETER num_ctx 32768
```

Back in that terminal:

```sh
ollama create pi-math-qwen38 -f Modelfile
ollama list
```

You should see `pi-math-qwen38`. The extra name gives us a known working-space limit: 32,768 tokens, where a token is a small piece of text. Pi's model metadata alone cannot increase Ollama's actual context. The model may load into memory only when the first request arrives. [Ollama configuration reference](https://docs.ollama.com/api/openai-compatibility).

Inside Pi:

```text
/math setup local-ollama
/math setup local-ollama --apply
/model
/math doctor
```

Select **Qwen3.8 27B via Ollama under math-ollama** in `/model`. Expect offline checks to pass and both parent and worker models to be local. These settings permit one worker at a time. Setup does not download weights or start Ollama.

For the smaller alternative, pull `gpt-oss:20b`, use `FROM gpt-oss:20b` in a separate Modelfile with the same `num_ctx`, create the name `pi-math-gpt-oss`, and apply `local-small`. Ollama supplies the model's required conversation format. The [model card](https://huggingface.co/openai/gpt-oss-20b) describes its memory and reasoning modes.

Local-only mode restricts **pi-math workers** to the configured loopback server and refuses redirects. Ordinary Pi messages use your selected parent model. You must also trust the server to use the local weights you loaded; a localhost service can itself forward requests elsewhere. Do not use cloud-backed server aliases when you intend local inference.

### Optionally test the connection

`/math doctor` is offline. This additional command sends **two synthetic maths requests**, with at most 8,192 reserved output tokens in total:

```text
/math doctor --probe
```

Hosted requests may incur charges. It asks for a small calculation and criticism of a false statement. Expect a message that two checks passed. This checks communication, JSON responses, and elementary behavior. It does not certify advanced mathematics, test every worker role, or test the parent model's tool use. A failure remains visible; there is no hidden retry. If it fails, use the troubleshooting table before starting research.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| `/math` is unknown | Start from the checkout with `npm exec -- pi -e ./src/extension.ts`, or install then `/reload`. |
| No model / no configured credential | Run `/math setup`, apply the correct preset, then `/login openrouter` for hosted. Local providers use a harmless placeholder credential, not a purchased key. |
| Connection refused | Open your local model application. Verify the guide's port. If the port is already in use, do not start a second server on it. |
| Model not found / server 404 | Compare `ollama list` or the server's `/v1/models` list with the recipe's alias. A file name and an API model ID are not necessarily the same. |
| Setup reports a conflict | Read the indicated entry in Pi's `models.json`; keep a backup and merge deliberately using the [example files](../examples/providers). Do not replace the whole file with an example. |
| Setup made a backup and you want to undo it | Stop other config edits, inspect the printed backup, and restore that file manually. Reopen Pi. Session inference settings can be replaced by another preset or your saved `/math config` file. |
| Out of memory, swapping, or very slow output | Close other large apps, keep concurrency 1, try a smaller model. Reducing context must be done in both the server and the [Pi/settings entries](LOCAL-MODELS.md#memory-and-context). |
| A stage exceeds the invocation limits | Try `/math profile single` and `/math doctor`. Repeating a run with the same impossible settings cannot finish the stage. |
| Timed out | Check whether the server is still loading weights or CPU-offloading. Start with a smaller model/task. A new run creates a new budget; repeated hosted attempts can be billed. |
| No final answer / ended with length | Check the [stop reason and token usage](USAGE.md#troubleshoot-a-proof-session). For long reasoning calls, see the [Pochi example](LOCAL-MODELS.md#fm-pochi-on-vllm). |
| Invalid JSON / schema rejected | Check the chat template and reasoning parser. Keep `structuredOutput: "prompt"` for initial setup; native schema support is opt-in and server-specific. |
| Context estimate exceeded | Narrow the problem or configure a larger actual server context and matching metadata. The diagnostic uses a conservative byte estimate, so it can reject some inputs that a tokenizer would fit. |
| Doctor warns the parent is remote | Select your local model in `/model` before ordinary conversation. `/math` commands invoke configured workers directly. |
| A mathematically false proof looks convincing | [Test a specific step](USAGE.md#test-and-repair-a-lemma) and check the hypotheses yourself. See [a case that fooled both reviewers](POCHI-PLAN-TRIAL.md#assisted-follow-ups). |

## A few words you will encounter

- **Open weights:** you can obtain the model's numerical parameters under its license. It does not mean every hosted service is free or every license is unrestricted.
- **Quantization:** storing those numbers with fewer bits to reduce size. The resulting model can make different mistakes.
- **Runtime / inference engine:** the program loading weights and producing responses; Ollama, llama.cpp, and ds4 are examples.
- **Context:** how much text a single request can hold, including room for its answer. More context consumes memory.
- **Reasoning effort:** a model-specific request to spend more or less work before the final answer. It is not a correctness setting.
- **Worker / critic:** a separate model call that drafts or reviews one piece. It cannot grant human approval.

For advanced choices, continue to [local engines and quantization](LOCAL-MODELS.md), [model/settings reference](MODELS.md), and [reproducible evaluation](EVALUATION.md).
