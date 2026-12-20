# Local models, quantization, and engines

Start with the [beginner guide](ONBOARDING.md) for Ollama. The built-in recipes below were source-reviewed on **2026-09-19** and await hardware validation. For Pochi, [choose a client profile](#fm-pochi-on-vllm) or [preview the Nebius launcher](#benchmark-pochi-on-nebius).

## What should I try?

| Weights / precision | Approximate language-weight download | Engine / preset | Practical interpretation |
| --- | --- | --- | --- |
| Qwen3.8 27B, Ollama distribution | 18 GB | Ollama / `local-ollama` | Easiest local starting route; allow memory beyond the file |
| Unsloth Qwen3.8 27B, UD-Q4_K_XL | 17.6 GB | llama.cpp / `local-unsloth`; LM Studio / `local-lmstudio` | More control over the quantization; start with 24–32+ GB available memory as a planning estimate |
| Unsloth UD-Q3_K_XL / UD-Q5_K_XL / Q8_0 | 13.1 / 20.9 / 29 GB | Same compatible GGUF engine | Trade memory against changed model behavior; compare the actual files on your tasks |
| Ternary Bonsai 27B, PQ2_0 | About 7.2 GB deployed | PrismML fork / `local-bonsai` | Experimental footprint-first alternative derived from Qwen3.6-27B |
| Binary Bonsai 27B, Q1_0 | About 3.9 GB | PrismML fork / `local-bonsai-1bit` | Smaller again; proof reliability has not been measured here |
| gpt-oss 20B | See distribution | Ollama / `local-small` | Its author documents 16 GB deployment; correct Harmony formatting is essential |
| DeepSeek V4 Flash 0731, ds4 Q2 | About 81 GiB | DwarfStar / `local-ds4` | Start with upstream's 96/128 GB hardware guidance; very different from a laptop-sized model |
| Qwen3.8 27B NVFP4 | See exact checkpoint | vLLM / `local-vllm` | Blackwell-specific advanced route; not interchangeable with GGUF |
| [FM-Pochi-32B-IMO26](#fm-pochi-on-vllm), BF16 step 225 | 60.60 GiB in the [target manifest](../examples/pochi/target-manifest.json) | vLLM / custom example | [Single-H200 search](POCHI-GEOMETRY.md) and [eight-H200 plan trial](POCHI-PLAN-TRIAL.md) |
| [Marin Mochi 535B-A23B](MOCHI.md), BF16 SFT step 400407 | 997.43 GiB in the [checkpoint manifest](../examples/mochi/weights-manifest.json) | vLLM 0.30.0 with Marin Python changes | [Eight-B300 serving profile and measurements](MOCHI.md#what-the-trial-measured) |

File sizes come from the [Unsloth file listing](https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/tree/main), [Bonsai ternary card](https://huggingface.co/prism-ml/Ternary-Bonsai-27B-gguf), [binary card](https://huggingface.co/prism-ml/Bonsai-27B-gguf), and [ds4 model guide](https://github.com/antirez/ds4/blob/8db1d1d155cb0400a86a86b9c62d0defb3a6148b/docs/MODELS.md). GB and GiB are different units; the table retains the source's convention. These are not measured peak RAM numbers.

Quantization reduces precision in the weights. Unsloth's mixed-precision files and PrismML's specialized ternary/binary models use different techniques. A suffix such as “Q2” is not a universal quality score or a promise that any GGUF engine can load the file. General benchmark retention does not establish retained ability to detect a subtle false proof.

## Memory and context

Allow room for **weights + the model's working buffers + the conversation cache + other applications**. Longer context and simultaneous requests can increase memory use. CPU/RAM or SSD offload can make a model fit while making it too slow for a multi-call proof workflow. Active parameter count describes computation, not total weight residency.

All supplied local presets start with concurrency 1, declared context 32,768, and 4,096 output tokens per call. This is a starting configuration to measure. If you reduce context to 16,384, change all three locations: the server launch/Modelfile, the corresponding model's `contextWindow` in Pi's `models.json`, and `inference.generation.default.contextWindow` in your settings JSON. Load the full settings with `/math config <project-local file>`. Keep the output allowance lower than context; it must leave room for prompts and schemas. Reapplying a preset restores its initial settings.

The examples in `examples/providers` are **merge examples**, not files to copy over a populated global configuration. `/math setup` performs the cautious merge for the supplied defaults. Pi normally uses `~/.pi/agent/models.json`, or the directory named by `PI_CODING_AGENT_DIR`. Use `/math doctor` after edits. It checks declared values; it cannot inspect physical RAM or verify a server's real context.

## Unsloth GGUF with llama.cpp

Prerequisites: Git, a C/C++ compiler, CMake, Python with the [Hugging Face CLI](https://huggingface.co/docs/huggingface_hub/guides/cli), and enough disk space. Commands below are for macOS/Linux shells. On Windows use the runtime's Windows build instructions and equivalent paths; the Pi settings are identical.

In a directory for local engines, build a reviewed upstream revision:

```sh
git clone https://github.com/ggml-org/llama.cpp.git
cd llama.cpp
git checkout 5b59b83f4e2101ea173d4f853a0522d9971f48c6
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release -j --target llama-server
hf download unsloth/Qwen3.8-27B-GGUF --include '*UD-Q4_K_XL*' --local-dir models/qwen38
./build/bin/llama-server -m models/qwen38/Qwen3.8-27B-UD-Q4_K_XL.gguf --alias pi-math-qwen38 --host 127.0.0.1 --port 8080 --ctx-size 32768 --parallel 1 -ngl 99 --jinja --reasoning-format deepseek
```

The CMake command uses Metal on supported Macs; for NVIDIA CUDA add `-DGGML_CUDA=ON` when configuring and install its build prerequisites. CPU-only operation is possible but can be slow; adjust GPU offload for your hardware. Leave the server terminal open. The alias is intentional: it matches the preset. `--reasoning-format deepseek` separates reasoning from the final answer; it does not change Qwen into a DeepSeek model. [llama.cpp build instructions](https://github.com/ggml-org/llama.cpp/blob/5b59b83f4e2101ea173d4f853a0522d9971f48c6/docs/build.md), [server flags](https://github.com/ggml-org/llama.cpp/blob/5b59b83f4e2101ea173d4f853a0522d9971f48c6/tools/server/README.md).

Inside Pi, preview and apply `local-unsloth`, select its model in `/model`, then run `/math doctor` and optionally `/math doctor --probe`. The preset requests medium reasoning and the model author's thinking-mode sampling settings. To try 3-bit or 5-bit, download the exact alternative file and change `-m`; keep the alias and record the file identity in your evaluation. [Unsloth model guide](https://unsloth.ai/docs/models/qwen3.8).

## LM Studio

1. Install [LM Studio](https://lmstudio.ai/download) and its CLI. Search its model browser for **unsloth/Qwen3.8-27B-GGUF** and select **UD-Q4_K_XL**. Wait for the download.
2. Run `lms ls` to get the exact downloaded model key. Replace `YOUR_MODEL_KEY` below with that key; it is not a literal model name.
3. Preview memory, load with the matching alias/context, and start the local server:

```sh
lms load YOUR_MODEL_KEY --context-length 32768 --estimate-only
lms load YOUR_MODEL_KEY --identifier pi-math-qwen38 --context-length 32768
lms server start
```

Confirm the server is listening locally on port **1234** in the Developer panel. Choose `local-lmstudio` in Pi setup, then `/model` and `/math doctor`. The GUI can also load models, but the API identifier and context must match. Memory estimates do not establish successful runtime fit. [Loading models](https://lmstudio.ai/docs/cli/local-models/load), [OpenAI compatibility](https://lmstudio.ai/docs/developer/openai-compat).

Unsloth Desktop is another model manager; its `unsloth run` uses llama-server options. Follow its [API instructions](https://unsloth.ai/docs/basics/api) to set the same alias, loopback endpoint, and context before using a matching custom Pi entry. This is an alternative frontend, not an additional tested preset.

## Bonsai: use PrismML's matching runtime

Bonsai is PrismML's model family. These 27B releases derive from **Qwen3.6-27B**, rather than Qwen3.8. The ternary release's ideal 1.71-bit storage estimate is about 5.9 GB, but its current deployed format occupies about **7.2 GB**. Working memory is additional. Do not plan a 6 GB machine around the ideal number. Author-reported retained benchmark performance is not a pi-math measurement. [PrismML release](https://prismml.com/news/bonsai-27b), [format details](https://huggingface.co/prism-ml/Ternary-Bonsai-27B-gguf).

Use a separate directory so this fork does not replace your ordinary llama.cpp installation:

```sh
git clone --branch prism https://github.com/PrismML-Eng/llama.cpp.git prism-llama
cd prism-llama
git checkout 9a9394a895b96003ca842a6041cb28ac49a108f7
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release -j --target llama-server
hf download prism-ml/Ternary-Bonsai-27B-gguf Ternary-Bonsai-27B-PQ2_0.gguf --local-dir models/bonsai
./build/bin/llama-server -m models/bonsai/Ternary-Bonsai-27B-PQ2_0.gguf --alias pi-math-bonsai-ternary --host 127.0.0.1 --port 8080 --ctx-size 32768 --parallel 1 -ngl 99 --jinja --reasoning-format deepseek
```

For NVIDIA, configure with `-DGGML_CUDA=ON` and the fork's CUDA prerequisites. In Pi, use `local-bonsai`. For the binary model, stop the ternary server first, then:

```sh
hf download prism-ml/Bonsai-27B-gguf Bonsai-27B-Q1_0.gguf --local-dir models/bonsai
./build/bin/llama-server -m models/bonsai/Bonsai-27B-Q1_0.gguf --alias pi-math-bonsai-1bit --host 127.0.0.1 --port 8080 --ctx-size 32768 --parallel 1 -ngl 99 --jinja --reasoning-format deepseek
```

Apply `local-bonsai-1bit`, select it in `/model`, and diagnose/probe again. These recipes load text weights only. Optional vision projectors and speculative draft models require extra files/memory and are deliberately absent. The selected PQ2_0 file uses PrismML's specialized kernels; a generic Hugging Face auto-generated loader snippet is not evidence of compatibility. The native MLX variant also has matching runtime requirements; do not assume vanilla MLX can read these GGUF files. [PrismML runtime](https://github.com/PrismML-Eng/llama.cpp/tree/9a9394a895b96003ca842a6041cb28ac49a108f7), [binary file card](https://huggingface.co/prism-ml/Bonsai-27B-gguf).

## ds4 / DwarfStar

[antirez/ds4](https://github.com/antirez/ds4) is now called DwarfStar. It is a specialized engine with its own supported model files. The Pi recipe uses **ds4-server**, not ds4-agent: Pi remains your application and pi-math remains the research workflow. Reviewed revision: `8db1d1d155cb0400a86a86b9c62d0defb3a6148b`.

For a supported large-memory Apple Silicon machine, begin with the engine's **V4 Flash 0731 Q2** download:

```sh
git clone https://github.com/antirez/ds4.git
cd ds4
git checkout 8db1d1d155cb0400a86a86b9c62d0defb3a6148b
make
./download_model.sh ds4f-q2
./ds4-server --ctx 32768
```

Upstream describes `make cuda-spark`, `make cuda-generic`, and `make strix-halo` for its other supported hardware. Follow the matching build prerequisites, rather than running all targets. Allow roughly 81 GiB for this download and the upstream 96/128 GB memory starting range. The server binds locally on port **8000** by default. Check its startup log for the loaded file and context. [Build/readme](https://github.com/antirez/ds4/tree/8db1d1d155cb0400a86a86b9c62d0defb3a6148b).

Inside Pi, preview/apply `local-ds4`, choose its model with `/model`, and run doctor/probe. The custom entry follows the upstream [Pi client guide](https://github.com/antirez/ds4/blob/8db1d1d155cb0400a86a86b9c62d0defb3a6148b/docs/CLIENTS.md): OpenAI completions, DeepSeek-style thinking, `max_tokens`, and separated reasoning. Start with high effort; the engine's max mode has additional context requirements.

**Record the file, not just the API name.** An API alias such as `deepseek-v4-flash` does not choose or prove the identity of the loaded weights. The download helper's default model symlink can change with a later download. For reproducible runs, inspect it and use the server's `-m` option with the specific file path. Save its checksum, engine commit, launch arguments, and hardware with results. [Server behavior](https://github.com/antirez/ds4/blob/8db1d1d155cb0400a86a86b9c62d0defb3a6148b/docs/SERVER.md).

V4.1 Flash is a **different deployment**, with additional disk-backed Engram data. The reviewed model guide lists Q2 around **341 GiB on disk / 152 GiB main weights**, and Q4 around **483 GiB / 294 GiB**, each including about 189 GiB of Engram storage. A 128 GB machine can use SSD streaming for the appropriate setup, with a latency tradeoff; this does not make the model an 81 GiB V4 Flash replacement. Multi-machine configurations add networking and per-node storage requirements. Use the [specific model guide](https://github.com/antirez/ds4/blob/8db1d1d155cb0400a86a86b9c62d0defb3a6148b/docs/MODELS.md) before buying hardware or downloading. The supplied preset and first recipe target V4 Flash, not V4.1.

## vLLM and NVFP4

This route is for users already comfortable managing a GPU Python environment. Unsloth's NVFP4 release requires compatible Blackwell hardware; the reviewed recipe calls for vLLM ≥0.25.0, FlashInfer ≥0.6.13, and CUTLASS DSL ≥4.5.2. Follow its [installation recipe](https://unsloth.ai/docs/models/qwen3.8#nvfp4) in a separate environment, then adapt the server launch:

```sh
vllm serve unsloth/Qwen3.8-27B-NVFP4 --served-model-name pi-math-qwen38 --host 127.0.0.1 --port 8000 --max-model-len 32768 --reasoning-parser qwen3
```

The Qwen parser must separate reasoning and final text; the preset supplies Qwen's chat-template variables. This launch is a source-derived integration recipe awaiting live validation. Confirm your installed release's parser support and record the actual versions. Upstream's [parser registry](https://github.com/vllm-project/vllm/blob/main/vllm/reasoning/__init__.py) registers `qwen3`; [reasoning documentation](https://docs.vllm.ai/en/latest/features/reasoning_outputs/) explains the boundary.

Apply `local-vllm` and run the probe. Native JSON-schema decoding also depends on the model/parser combination; consult [structured outputs](https://docs.vllm.ai/en/latest/features/structured_outputs/) before opting in. The Unsloth page contains conflicting SGLang support notes, so there is no copy-paste SGLang preset here. Resolve that against the exact release before using it.

## FM-Pochi on vLLM

Pochi uses a custom provider. The `local-vllm` preset targets Qwen NVFP4 on Blackwell. Choose a row below and keep the server alias, Pi registry and worker settings together. These are example loopback ports. A private tunnel can connect the client to a remote host.

| Goal | Pi registry and local port | Worker settings | Context / output per call | Concurrent calls |
| --- | --- | --- | ---: | ---: |
| [Interactive field test](ONBOARDING-VALIDATION.md#december-2026-pochi-field-test) | [models.json](../examples/pochi/models.json) · 8000 | [settings.json](../examples/pochi/settings.json) | 65,536 / 32,768 | 1 |
| [Serving baseline](#prepare-a-baseline) | [benchmark-models.json](../examples/pochi/benchmark-models.json) · 8100 | [math.json](../examples/pochi/math.json) | 32,768 / 4,096 | 1 |
| [Four-worker profile](#try-the-combined-profile) | [benchmark-models.json](../examples/pochi/benchmark-models.json) · 8100 | [optimized.json](../examples/pochi/optimized.json) | 32,768 / 4,096 | 4 |
| [Long proof search](PROOF-PLANS.md#run-locally) | [Adjusted benchmark entry](#allow-more-reasoning-time) · 8100 | [long-search.json](../examples/pochi/long-search.json) | 262,144 / up to 128,000 | 4 |

All four profiles use [FM-Pochi-32B-IMO26 step 225](https://huggingface.co/fieldsmodelorg/FM-Pochi-32B-IMO26/tree/f14030d3c65e1ed59e4e70477297053fc9a75151/opd-32b-bf16-step-225) in BF16. The trials used vLLM 0.25.1, the [authors' Olmo3Sink plugin](https://github.com/fieldsmodelorg/pochi-imo26/tree/463682bbf4137dac6366246ee7aefa1b0d0a4a68/vllm_patches), FlashAttention 3 and `--reasoning-parser deepseek_r1`. Confirm that the plugin loads, sink-aware attention is active and the parser separates reasoning from final JSON. The provider files list zero token prices. GPU rental is billed separately.

### Connect an interactive session

These instructions use the first row and an existing authenticated endpoint. For the other rows use [the isolated benchmark profile](#send-bounded-requests).

1. Make the server available on loopback. The example assumes `fm-pochi-32b-imo26-225` with `--max-model-len 65536`. Set `POCHI_API_KEY` in the environment launching Pi. Keep credentials outside the checkout.
2. Back up Pi's `models.json`, normally in `~/.pi/agent/`. Merge the `pochi-private` entry from [the provider example](../examples/pochi/models.json) into `providers`. Keep existing entries. Adjust the local port if needed. If the served name differs, update both the registry and worker file.
3. Start Pi from the checkout with `npm exec -- pi -e ./src/extension.ts`. Use `/model` to select the parent for ordinary chat. Review [the worker file](../examples/pochi/settings.json) before loading it. Loading settings changes the active proof and project defaults.

```text
/math config examples/pochi/settings.json
/math doctor
```

Check both destinations. The workers request native JSON schema, provider-default reasoning, temperature 1 and top-p 0.95. The optional `/math doctor --probe` sends two short requests. For a longer, potentially billable test, try one step.

```text
/math start Prove that every finite tree on at least two vertices has at least two leaves.
/math step
/math status
```

One step can run generation, criticism and curation. On the first single-H200 setup, one 32,768-token request took about 13 minutes. Check the [saved phase and stop reason](USAGE.md#troubleshoot-a-proof-session) before continuing.

### Allow more reasoning time

Reasoning and the answer share one allowance. In the first three interactive sessions four requests exhausted 32,768 tokens without returning final text. The [authors' medium configuration](https://github.com/fieldsmodelorg/pochi-imo26/blob/463682bbf4137dac6366246ee7aefa1b0d0a4a68/config-model-step225-budget-medium.yaml#L29-L72) allows a 128,000-token first segment and uses separate continuations. Interactive Pi Math stops on truncation.

For the **long search CLI**, use the `pochi-benchmark` provider and model alias on port 8100. Configure all three layers before a live run.

1. Add `--context 262144` to the [optimized launcher](#try-the-combined-profile). Confirm the loaded context and available cache memory.
2. In a **dedicated copy** of [benchmark-models.json](../examples/pochi/benchmark-models.json), set the model's `contextWindow` to `262144` and `maxTokens` to `128000`. The shipped entry has smaller limits. Use the benchmark credential `PI_MATH_BENCHMARK_KEY`.
3. Pass `--settings examples/pochi/long-search.json` to [`evaluate:search`](EVALUATION.md#compare-proof-search-strategies) or [`evaluate:plan`](PROOF-PLANS.md). This sets a one-hour request timeout. The plan runner caps final reviews at 56,000 tokens. The search runner caps ballots at 56,000.

For a **longer interactive session**, keep the `pochi-private` alias and adjust the server, registry and a copy of `settings.json` together. Match the same context and output values above in `generation.default.contextWindow` and `maxOutputTokens` under `inference`. Allow enough time for the hardware. At 42 tokens/s, 128,000 tokens alone take about 51 minutes. A 5,400,000 ms timeout gives 90 minutes. The existing 1,048,576-token reservation limit covers eight full calls at this cap. Reload the settings and run `/math doctor` again.

See the [single-H200 results](POCHI-GEOMETRY.md) and the [eight-H200 results](POCHI-PLAN-TRIAL.md). Longer outputs helped finish some drafts. Missing lemmas and incorrect inferences still required mathematical review.

## Verify the server and keep a record

A read-only terminal check such as `curl http://127.0.0.1:8080/v1/models` lists served IDs without generating text; substitute 11434, 1234, or 8000 for your engine. It does not prove what weights are behind an alias. Never put a remote URL into a local-only preset to work around a failing server.

After the two-call probe, complete the small theorem in the beginner guide. Then use [the six-task evaluation](EVALUATION.md) to inspect valid-proof review, false-proof rejection, missing hypotheses, repair, and an exactly checked counterexample. Record peak memory and wall time on your own machine. Keep model revision, quantization filename, runtime version, context, and effort with each result; changing any one of them creates a different experiment.

## Benchmark Pochi on Nebius

The optional [serving example](../examples/pochi) is for a **dedicated benchmark host**. Treat the tuning settings as experiments until you measure them on your hardware and review mathematical quality. The scripts never provision, resize, start or stop a VM. Set a spending limit and arrange independent shutdown before using paid hardware. Leave existing Pi profiles, endpoints, proof sessions and caches alone.

Preview both sides offline from a source checkout with dependencies installed and Python 3.11+ on Linux. These commands need no checkpoint, GPU, Docker daemon or credentials.

```sh
python3 -B examples/pochi/serve.py --mode decode --sequences 2 --interactivity
npm run benchmark:serving -- --workload tasks --concurrency 1
python3 -B test/pochi_test.py
```

### Single-node multi-GPU runs

Preview the eight-GPU layout used for the [proof plan experiment](PROOF-PLANS.md).

```sh
python3 -B examples/pochi/serve.py --optimized --context 262144 \
  --tensor-parallel-size 2 --data-parallel-size 4 \
  --draft /path/to/draft --draft-manifest examples/pochi/draft-manifest.json
```

The same flags work with the live launcher below. Each replica splits one model over two GPUs. A [single vLLM endpoint](https://docs.vllm.ai/en/v0.25.1/serving/data_parallel_deployment/) distributes requests over four replicas. The four sequence slots per replica allow 16 active requests in total, subject to available cache memory. The launcher selects consecutive GPU indices starting at `--gpu` (default 0) and checks for matching models and drivers. Keep communication within this host. The launcher binds the API to loopback and uses loopback for local coordination.

The 16 server slots are shared across clients. The long profile permits four requests per process. The standard geometry plan starts with two eligible sections, while the guided plan starts with four. Critics wait for drafts and later sections wait for prerequisites. A single proof may leave GPUs idle. The [trial measurements](POCHI-PLAN-TRIAL.md#serving-observations) report aggregate throughput under a mixed workload.

To use this layout, add `--context 262144 --tensor-parallel-size 2 --data-parallel-size 4` to the [live combined launch](#try-the-combined-profile), then follow the [long client settings](#allow-more-reasoning-time).

### Prepare a baseline

Use a private Linux host with an idle supported NVIDIA GPU, enough VRAM for BF16 weights, KV cache and workspace, Docker with BuildKit, NVIDIA Container Toolkit and `nvidia-smi`. Start with Hopper and confirm sink-aware FlashAttention is active. The [Pochi authors](https://github.com/fieldsmodelorg/pochi-imo26) provide a [pinned Olmo3Sink plugin](https://github.com/fieldsmodelorg/pochi-imo26/tree/463682bbf4137dac6366246ee7aefa1b0d0a4a68/vllm_patches). The image installs it once with vLLM 0.25.1 and selects the V1 runner. Reject a launch with missing sink support or a mismatched parser. Verify that thinking is separated from the JSON answer on the public tasks.

1. Prepare the `opd-32b-bf16-step-225` directory from the [pinned IMO26 checkpoint](https://huggingface.co/fieldsmodelorg/FM-Pochi-32B-IMO26/tree/f14030d3c65e1ed59e4e70477297053fc9a75151/opd-32b-bf16-step-225). Set `MODEL` to a dedicated, immutable disk directory of regular files with the model, tokenizer and chat template. Keep only the required `.json`, `.jinja` and `.safetensors` files there. Materialize symlinks and keep download metadata elsewhere.
2. Use the bundled [target manifest](../examples/pochi/target-manifest.json) for this revision. It lists 20 files totaling 60.60 GiB. The [draft manifest](../examples/pochi/draft-manifest.json) adds 4.49 GiB on disk. The manifests use Hugging Face's SHA-256 values for LFS objects and SHA-256 computed over Git blob contents checked against the pinned Git object IDs for smaller files. Keep keys, cache and logs outside the repository.
3. Build once before the timed trials. Record the base image digest and resulting image ID privately. For a rebuild use `--build-arg BASE=...` with the reviewed digest. Save the new private state directory on persistent storage for restarts.

```sh
umask 077
STATE=$(mktemp -d "$HOME/pochi-bench.XXXXXXXX")
openssl rand -hex 32 > "$STATE/api-key"
docker build -t pochi-local:benchmark examples/pochi
```

For another revision, independently verify the upstream files first. Generate a separate manifest once with `python3 -B examples/pochi/stage.py "$MODEL" > "$STATE/other.json"`. Regenerating it at every boot would accept damaged weights and add a cold read.

Start the foreground benchmark server on the dedicated host. It uses GPU 0, loopback port 8100, context 32768, one sequence, prefix caching and eager execution. Verify the GPU is free first. The launcher checks port availability and avoids pulling an image during startup.

```sh
python3 -B examples/pochi/serve.py --live --disk "$MODEL" --manifest examples/pochi/target-manifest.json \
  --cache "$STATE/cache" --key-file "$STATE/api-key" --mode eager --sequences 1 \
  > "$STATE/eager.jsonl" 2> "$STATE/eager.log"
```

Use a new log name for every run. Watch the milestones file in a second terminal. Wait for `authenticated_ready`, which requires both rejection without a key and an authenticated model listing. Keep stderr private. Check engine logs for compatibility failures. Startup markers depend on the runtime's log format.

### Try the combined profile

After collecting the baseline, stop the foreground server. Set `DRAFT` to a new directory on persistent storage. The optional downloader uses anonymous HTTPS with `curl` and verifies all seven files before publishing the directory. Download it once. If the host cannot reach Hugging Face, run the downloader elsewhere and transfer only the verified directory. The launcher verifies it again. Match file ownership to the launcher's user and group. The container drops all capabilities so even root inside the container needs read access to each file and search permission on each directory.

```sh
DRAFT="$STATE/draft"
python3 -B examples/pochi/fetch_draft.py --live "$DRAFT"
python3 -B examples/pochi/serve.py --live --optimized \
  --disk "$MODEL" --manifest examples/pochi/target-manifest.json \
  --cache "$STATE/cache" --key-file "$STATE/api-key" \
  --draft "$DRAFT" --draft-manifest examples/pochi/draft-manifest.json \
  > "$STATE/optimized.jsonl" 2> "$STATE/optimized.log"
```

`--optimized` sets decode-only CUDA graphs, interactivity, 32-token cache blocks and four server sequences. Explicit flags override each setting. Omit both draft flags to isolate the target model. For a private mirror, add the [object storage options](#change-one-factor-per-trial) to either launch. Measure the cost of checking the draft on a cold disk.

The draft flags also select the [Pochi scheduler](../examples/pochi/pochi_scheduler.py) and synchronous scheduling. In vLLM 0.25.1, a speculative block can cross the reasoning boundary and leave the JSON grammar out of sync. For structured requests the scheduler cuts unverified proposals just before `</think>`. Only the target can emit that marker, at the end of a decoding step. Normal sampling resumes with the answer grammar on the next step. This integration uses the V1 scheduler API of the pinned version. Check for grammar errors and run both prompt modes through the evaluation after any runtime change. Keep strict local validation enabled.

Use [benchmark-models.json](../examples/pochi/benchmark-models.json) in the isolated profile described below. This example has its own model alias and port, separate from [the standard Pochi example](#fm-pochi-on-vllm). For a fresh proof project load [optimized.json](../examples/pochi/optimized.json) with `/math config examples/pochi/optimized.json`. This raises the worker limit to four and keeps the baseline’s full schema instructions. For an existing project, change only `inference.concurrency` in a copy of its settings.

Test [compact instructions](EVALUATION.md#compare-prompt-and-cache-settings) separately with `--compact-schema`. Shorter inputs can lead to longer answers. Alternate the order of the two modes and compare time to finish all six tasks, output tokens and validation results before changing the prompt default.

Run `/math doctor` after loading settings. A [configuration change](USAGE.md#configuration-and-budgets) updates the current proof as well as project defaults and can make a pending correction stale. The broker can schedule independent sections and reviewers concurrently. Reviews wait for their drafts, dependent sections wait for accepted prerequisites, and reservations remain shared. The six-case quality evaluation stays sequential. For serving benchmarks, choose client concurrency explicitly with `--concurrency 4`. Lower both limits together if preemptions or queueing increase.

### Send bounded requests

Use a separate client shell on the host or a private SSH tunnel, for example `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8100:127.0.0.1:8100 "$BENCH_HOST"`. Set `KEY_FILE` to the client's protected copy of the same disposable key. Keep shell tracing off. The commands below create a private Pi profile and report directory for the short benchmark. For long search, adjust the copied registry as described [above](#allow-more-reasoning-time) before starting the search CLI.

```sh
umask 077
export PI_CODING_AGENT_DIR="$(mktemp -d)"
cp examples/pochi/benchmark-models.json "$PI_CODING_AGENT_DIR/models.json"
export PI_MATH_BENCHMARK_KEY="$(cat "$KEY_FILE")"
REPORTS=$(mktemp -d "$HOME/pochi-reports.XXXXXXXX")
npm run benchmark:serving -- --live --settings examples/pochi/math.json --out "$REPORTS/eager.json" \
  --workload tasks --concurrency 1 --repetitions 1 --deadline-seconds 600
```

Follow the [comparison protocol](EVALUATION.md#benchmark-serving) for warm-up, shared versus unique prefixes, and the 1/2/4 concurrency sweep. Use a private six-case evaluation for each finalist. Set `RUN_LABEL` to the actual checkpoint, precision, runtime and hardware. The settings file supplies the benchmark worker model.

```sh
npm run evaluate -- --preset local-vllm --settings examples/pochi/math.json --live \
  --label "$RUN_LABEL" --out "$REPORTS/quality.json"
```

### Change one factor per trial

| Experiment | Launcher change and check |
| --- | --- |
| Disk | Compare [Nebius disk sizes and performance](https://docs.nebius.com/compute/storage/types#disk-performance) on separate test disks. Measure `--prefetch` separately. Disk verification reads every file and can warm the OS page cache. Include it in startup time. |
| Object storage | Add `--source "$SOURCE" --region "$REGION" --ram "$RAM"` as described below. Inspect the actual path used before counting a successful trial. |
| Graphs | Replace `--mode eager` with `--mode graphs` for engine defaults, then `--mode decode` for [decode-only capture](https://docs.vllm.ai/en/v0.25.1/design/cuda_graphs/). Compare first compile and restart with the same cache. Check peak VRAM and graph capture cost. |
| Latency | Try [`--interactivity`](https://docs.vllm.ai/en/v0.25.1/configuration/engine_args/) on its own. Compare `--no-prefix-cache` separately. Charge client `--warmup` to the wait for the first validated answer. |
| Prefix reuse | Compare `--block-size 32` against the default 256 with [full and compact prompts](EVALUATION.md#compare-prompt-and-cache-settings). The launcher enables [prompt token details](https://docs.vllm.ai/en/v0.25.1/cli/serve/) for cache measurements. Check observed hits and decode speed together. |
| Batching | Try `--sequences 2` and `4` within available memory. Check queueing, preemptions, aggregate output tokens per second and per-request latency. |
| Speculation | Prepare the [matching DFlash draft](https://huggingface.co/fieldsmodelorg/FM-Pochi-32B-ProofPilot/tree/87707b8030800b1e531b78c9823cb80a63d66e5e/dflash-32b-draft-v2test-phaseL) on disk. Add `--draft "$DRAFT" --draft-manifest examples/pochi/draft-manifest.json`. This tests ten proposed tokens at the example context without the optional upstream long-context patch. Check acceptance, extra memory and startup, short and long decode speed, JSON and proof quality. |

For RAM staging, mirror the verified target files under a private same-region `s3://bucket/prefix` named by `SOURCE`. Set `REGION` to the bucket region and `RAM` to an existing bounded tmpfs with `findmnt` available. Check host and cgroup limits separately. Both free tmpfs space and available host RAM must accommodate the manifest size plus `--reserve-gib` (16 by default). Raise the reserve for other memory needs. Each file has a 120-second timeout by default.

Choose one method for reading objects. The default is two files at a time (`--jobs 2`).

- On a Nebius VM, add `--vm-identity` to use an [attached service account](https://docs.nebius.com/compute/virtual-machines/instance-metadata). Grant only `storage.object-viewer` on the checkpoint prefix through a [bucket policy](https://docs.nebius.com/object-storage/buckets/bucket-policy). The host reads a short-lived token from VM metadata and writes HTTPS ranges directly to tmpfs. Try `--streams 10` per file with `--jobs 2`, then six streams with four files. For [aligned reads](https://docs.nebius.com/object-storage/performance-cost-best-practices), use 32 MiB parts when uploading.
- On an existing host without an attached account, use `--access-token-stdin` with the same prefix-restricted reader. From a trusted controller, pipe the output of [service account impersonation](https://docs.nebius.com/iam/service-accounts/impersonation) through host-key-verified SSH to the launcher. Use `nebius iam get-access-token --impersonate-service-account-id "$READER_ID"` after verifying the identity with `iam whoami`. Keep shell tracing off. Never pass an account owner's token or put credentials in command arguments, unit files or the container. This uses the same parallel reader as `--vm-identity`.
- Otherwise use an isolated, read-only [AWS CLI profile for Nebius](https://docs.nebius.com/object-storage/interfaces/aws-cli) on the host. Set concurrency and part size in the CLI's [multipart transfer settings](https://docs.aws.amazon.com/cli/latest/topic/s3-config.html).

Only a fully verified directory is mounted read-only. Low memory, timeout or checksum failure triggers full disk verification. A bad fallback aborts startup. Count `ram_verified` and `disk_verified` separately. RAM files remain until server exit. The private [compilation cache](https://docs.vllm.ai/en/v0.25.1/design/torch_compile/) is keyed by image, GPU type and driver, target and draft manifests, draft scheduler and engine flags. Use an empty cache root for cold compilation. A populated directory alone does not prove a cache hit.

### Interpret startup and roll back

Record VM start, guest reachability and first valid response from one controller clock. Compare stopped-to-ready starts separately from process restarts. Use `bootSeconds` differences within one boot to locate staging, container initialization, weight load, device load, compilation, capture and authenticated readiness. Mark unavailable events as missing. Use end-to-end elapsed time for totals because phases can overlap. Track bytes divided by transfer and verification time, peak host RAM, GPU memory, and failed attempts. Include [storage and request charges](https://docs.nebius.com/object-storage/resources/pricing). Divide added fixed monthly cost by net savings per start for the break-even starts per month. Net savings equal billable GPU seconds saved times price per second less extra per-start charges. There is no break-even if net savings are zero or negative.

Stop the client and foreground launcher with Ctrl-C. Verify its benchmark container exited, close the tunnel and discard the temporary key and profile. To retry the baseline, omit object storage, draft and tuning flags, restore eager mode and one sequence, and use a fresh cache directory if needed. Stop the dedicated VM separately and check for retained billable storage. Leave production defaults unchanged until a combined retest and mathematical review pass.
