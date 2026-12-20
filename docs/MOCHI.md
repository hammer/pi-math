# Serving Marin Mochi on eight B300s

Use this guide for [Marin Mochi 535B-A23B, SFT step 400407](https://huggingface.co/open-athena/Marin-Mochi-535B-A23B/tree/56a34f1be354b99738e414dfdbbb962e1998a545) in BF16 on one NVLink host. The [examples](../examples/mochi) reproduce the engine configuration used in [the Nebius comparison](https://github.com/hammer/pi-math/issues/30). They run on an existing machine. They do not provision resources or enforce a cloud spending limit.

**Start with four concurrent calls for interactive proof work.** For independent batch jobs, measure 16 next. On short probes the higher concurrency nearly tripled total throughput relative to four, while the median first token took about 1.2 seconds longer. In the proof searches, time spent reasoning dominated time to a usable answer.

- [Prepare the runtime and weights](#prepare-before-allocating-gpus)
- [Start and check the server](#start-the-server)
- [Measure latency and throughput](#measure-the-server)
- [Connect Pi and preview searches](#connect-pi)
- [Interpret results](#what-the-trial-measured) and [reduce wasted output](#reduce-wasted-output)

## Prepare before allocating GPUs

Run from the repository root. These previews use only Python 3.11+ and the standard library. They work offline.

```sh
python3 -B examples/mochi/runtime.py /opt/mochi-env
python3 -B examples/mochi/weights.py /models/mochi
python3 -B examples/mochi/serve.py /models/mochi
python3 -B examples/mochi/probe.py --workload short --concurrency 16
python3 -B test/mochi_test.py
```

Plan for the 997.43 GiB checkpoint, download and build scratch space, compilation caches and host RAM for the page cache. Use fast storage in the GPU region. On Nebius, stage on a CPU machine with disks you can detach and reattach in the chosen location. Check attachment limits and aggregate read bandwidth first. Keep the runtime on the boot image so Python imports do not compete with reading the weights.

### Build a reusable image

Use Linux x86-64, Python 3.12 with matching development headers, GCC, G++, curl and uv. The GPU image also needs working NVIDIA drivers, NVLink, the CUDA toolkit with `nvcc` on PATH and enough shared memory for eight workers. The trial used Ubuntu 24.04, CUDA toolkit 13.4 and PyTorch 2.13.0+cu130. Check that `Python.h` is available on the final machine. Its absence caused a compilation failure **after** the weights had loaded.

The [Marin x86-64 release](https://github.com/marin-community/vllm/releases/tag/marin-vllm-gpu-20261129-c043b4a668db) listed only SM 9.0. The tested Blackwell workaround combines the native vLLM 0.30.0 wheel with 44 Python and configuration files from [Marin's fork](https://github.com/marin-community/vllm/tree/c043b4a668dbd67350d33caa27ca9e2fae1fca8c), including GrugMoE and the Grug parser. This is an experimental combination. It omits the fork's native change for quantized layer normalization. Keep this profile in BF16.

Review [both wheel hashes and the file list](../examples/mochi/overlay.json) and [the installer](../examples/mochi/runtime.py). It downloads both wheels over HTTPS, checks SHA-256, installs binary packages into a **new** virtual environment, copies only the listed sources and checks imports. Use a private, writable parent directory. Keep the environment at the same absolute path in the image. Archive the final package list privately because transitive dependencies can change.

```sh
umask 077
ENV_DIR="$HOME/mochi-env"
python3.12 -B examples/mochi/runtime.py "$ENV_DIR" --install
uv pip freeze --python "$ENV_DIR/bin/python" > "$HOME/mochi-packages.txt"
```

### Stage the checkpoint

Use a dedicated directory. The [manifest](../examples/mochi/weights-manifest.json) pins SHA-256 and size for 193 safetensors shards and six tokenizer, template, configuration and index files. The [staging helper](../examples/mochi/weights.py) fetches just those files using the public revision and verifies all 1,070,983,645,415 bytes. It permits the Hugging Face local download metadata directory. Extra files, symlinks in place of model files and bad hashes fail verification.

```sh
MODEL=/models/mochi
"$ENV_DIR/bin/python" -B examples/mochi/weights.py "$MODEL" --download --workers 14
```

Run the download on the staging host. To overlap it with image preparation, use another Python 3.12 environment containing `huggingface_hub`. Tune `--workers` to the disks. After verification, quiesce and unmount the volume before moving it. Reuse a trusted immutable snapshot on later launches. Keep credentials, logs and compiled code off the checkpoint volume.

## Start the server

On the GPU machine, check `nvidia-smi topo -m`, GPU health, free memory and a small eight-rank NCCL all-reduce. Use an independent shutdown timer and allow time for provisioning, compilation, smoke checks, inference and cleanup. Set `VLLM_API_KEY` from a secret store or a private file outside the repository. Use the same secret on the client. Keep the service on loopback and use a private tunnel for remote access.

```sh
umask 077
ENV_DIR="$HOME/mochi-env"
MODEL=/models/mochi
export VLLM_API_KEY="$(cat "$HOME/.mochi-key")"
"$ENV_DIR/bin/python" -B examples/mochi/serve.py "$MODEL" --launch
```

[The launcher](../examples/mochi/serve.py) checks the runtime, headers, eight visible B300s, peer access and a small BF16 matrix product. By default it rehashes the checkpoint in parallel before starting vLLM. This warms the shared page cache and adds a full read to the startup path. **Only for an already verified, immutable, read-only mount**, add `--preverified-read-only` to check names and sizes and skip that second hash pass. A read-only mount alone cannot establish integrity. To overlap warming with that launch, run `weights.py "$MODEL" --verify` in a second terminal on the GPU host. Confirm success before admitting traffic. The trial overlapped the second read with server startup.

The launcher scopes private vLLM, Triton and Inductor caches by model revision, overlay, installed package versions, GPU, driver, CUDA compiler and engine options. Keep `--cache` on fast persistent storage for repeated starts. Use a fresh directory for a cold trial or after modifying source code. Measure how much repeated compilation actually disappears.

| Setting | Why it matters | What to check |
| --- | --- | --- |
| TP 1, DP 8, expert parallel enabled, one API server | Attention runs on data-parallel ranks and experts are distributed across eight GPUs | All eight ranks start and communicate over NVLink. Check the `allgather_reducescatter` backend. |
| BF16, lazy safetensors loading, 90% GPU memory utilization | Leave room for non-weight allocations and KV cache | Check for FlashInfer attention, Triton experts, free memory and KV capacity on every rank. |
| 262,144 context, four sequences per rank, 2,048 batched tokens | Bound prefill work per iteration while allowing long requests | Watch queue time and decode stalls when mixing long prompts with active decodes. |
| Full decode graphs and piecewise prefill, capture sizes 1–4 | Cover the scheduled decode batch sizes | Preserve `vllm::grug_moe_short_conv` in the split list. Check for graph capture and fallback warnings. See [Marin's experiments](https://github.com/marin-community/marin/issues/11430). |
| Grug reasoning parser, string chat template, prefix caching and prompt details | Separate reasoning from answers and count actual cache hits | Test both channels with explicit thinking and local schema validation. |

## Measure the server

Set `MOCHI_API_KEY` privately on the client. A tunnel should forward local port 8000 to port 8000 on the server's loopback interface. [The probe](../examples/mochi/probe.py) first expects HTTP 401 without a key, then checks the model alias and context with the key. It never follows redirects. Preview each command by omitting `--live`. The following commands **send requests**.

```sh
export MOCHI_API_KEY="$(cat "$HOME/.mochi-key")"
python3 -B examples/mochi/probe.py --concurrency 8 --live
for n in 1 4 16
do
  python3 -B examples/mochi/probe.py --workload short --concurrency "$n" --live
done
for workload in shared shared unique
do
  python3 -B examples/mochi/probe.py --workload "$workload" --concurrency 4 --live
done
```

The first batch checks arithmetic, separate reasoning, normal stops and strict JSON under a conflicting extra-field request. Stop and investigate any failure. The other batches force 256 output tokens per call for timing. Their length stops are intentional. All six performance batches together request 8,448 tokens, in addition to up to 16,384 for the eight smoke checks. The example prompts are synthetic and can differ from the original probes. Reports contain aggregate metrics only.

**Tune one variable at a time.** Keep the checkpoint, prompts, sampling, output size and offered load fixed. Warm each profile, alternate trial order and collect enough independent batches for stable medians and p95. Record cold readiness separately. Repeat the smoke checks after every change.

| Question | Experiment | Decision metric |
| --- | --- | --- |
| Can the server be ready sooner? | Compare fresh and reused caches, then a preverified snapshot. Time provisioning, mount, load, compilation, capture and the first valid response separately. | End-to-end time to authenticated readiness and to the first validated result |
| Do graphs amortize their startup cost? | Compare `--graphs eager`, `--graphs piecewise` and the default `--graphs full`. | Time to complete the same number of valid jobs, including startup |
| Do long prefills block decoding? | Compare `--batched-tokens 2048` with `--batched-tokens 8192` under mixed traffic. | First-token p95, inter-token delays and aggregate tokens/s |
| Is prefix caching effective? | Compare shared and distinct prefixes with caching on and `--no-prefix-cache`. For a follow-up, ensure repeated requests reach the same data-parallel worker. | Actual cached prompt tokens, queue time and warmed first-token latency |
| How much traffic should be admitted? | Sweep 1, 4 and 16 requests before trying higher load. Record engine counters before and after each batch. | Valid results per minute subject to latency limits, memory pressure and zero avoidable preemptions |

## Connect Pi

Use [the model entry](../examples/mochi/models.json) with [the long search settings](../examples/mochi/long-search.json). In a fresh client shell with the key set, prepare an isolated Pi directory. Install project dependencies with `npm ci --ignore-scripts` if needed.

```sh
umask 077
export PI_CODING_AGENT_DIR="$(mktemp -d)"
cp examples/mochi/models.json "$PI_CODING_AGENT_DIR/models.json"
SETTINGS=examples/mochi/long-search.json
npm run benchmark:serving -- --settings "$SETTINGS" --workload short-shared \
  --max-output 4096 --concurrency 4 --warmup --repetitions 2
npm run evaluate:plan -- --settings "$SETTINGS" \
  --plan examples/proof-search/geometry-plan.json --seconds 4800
npm run evaluate:search -- --settings "$SETTINGS" \
  --task examples/proof-search/triangle-free.json --variant repair --seconds 4800
```

These are offline previews. The Pi benchmark exercises actual worker schemas. The preview reserves 11 calls including three warm-ups. To measure it, append `--live --out /path/to/new-private-report.json` with a new file in an existing private directory. Use the [proof plan protocol](PROOF-PLANS.md#protocol-for-the-first-pochi-trial) for a matched comparison. Live searches also require `--label`. Use both geometry and triangle-free tasks with both the fixed plan and repair. Budget each search separately for up to 14 calls, 1,648,000 generated tokens and 80 minutes. Keep independent shutdown limits. The provider's zero token prices exclude hardware and storage charges.

**Verify the wire payload.** The registry maps Pi's thinking switch to `chat_template_kwargs.enable_thinking`. The profile uses `reasoning: "auto"` so Pi sends `true`. Selecting `"default"` removes that override. The template default skipped the separate reasoning stream and admitted a forbidden field in a smoke check. Explicit thinking passed all eight checks in the trial. Keep local schema checks even when requesting constrained decoding. The [loopback integration test](../test/adapter.test.ts) exercises the serialized Pi request.

The comparison used temperature 1, top-p 0.95, no explicit top-k, selector temperature 0.3 and grouping seed 1729. The seed controls grouping only. Most calls allow 128,000 combined reasoning and answer tokens. Selection and final plan checks allow 56,000. Keep length retries off for the matched comparison. Store prompts, model outputs, per-request traces and environment details privately.

## What the trial measured

One eight-B300 trial ran the full decode and piecewise prefill configuration with 2,048 batched tokens. The other engine profiles were only checked for argument parsing. These observations establish a working starting point. There is no controlled speedup measurement against eager mode, an 8,192-token budget or cold downloads.

| Startup interval | Observation |
| --- | ---: |
| GPU request to first vLLM launch | 9 min 47 s |
| Parallel verification on the GPU host, overlapping startup | 4 min 26 s at 3.75 GiB/s |
| GPU request to authenticated readiness, including the missing-header failure and restart | 21 min |
| GPU request to first validated response with explicit thinking | 21 min 50 s |
| Successful restart with files already cached | 4 min 12 s |
| Weight loader within that restart | 22.45 s |
| Engine profiling, KV setup and warm-up within that restart | 175.16 s |

The last interval included 38.83 s compiling and 48 s capturing graphs. These intervals overlap. Staging on CPU preceded GPU allocation. Each worker reported about 149.42 GiB for model loading, 89.13 GiB for KV and capacity for 1,210,895 cached tokens. The trial did not stress-test four simultaneous full 262,144-token contexts per worker.

| Fixed 256-token probes | Median first token | Median decode tokens/s per stream | Aggregate tokens/s |
| --- | ---: | ---: | ---: |
| 1 short | 1.017 s | 51.1 | 42.6 |
| 4 short | 0.432 s | 49.1 | 181.7 |
| 16 short | 1.633 s | 41.8 | 526.6 |
| 4 with a shared long prefix | 2.034 s | 47.5 | 138.2 |
| Repeat of the shared batch | 0.740 s | 47.9 | 168.8 |
| 4 with distinct long prefixes | 0.709 s | 47.6 | 168.7 |

Each row is one batch in the order shown. Additional compilation can affect early calls. All three long batches reported zero cached prompt tokens. The faster second pass also occurred with distinct prefixes, so the experiment gives no evidence of a prefix-cache speedup.

Time to first token starts at client dispatch and ends at the first nonempty reasoning or answer delta. Time to first answer ends at the first visible content delta, before JSON validation. Decode rate divides output tokens minus one by seconds from first delta through completion. Aggregate rate divides total output tokens by elapsed wall time across the batch.

Across 36 calls in four primary searches, median first token was **0.691 s** and p95 was **2.377 s**. The median first visible answer took **245.63 s** among the 33 calls that reached one. Reasoning consumed 91.8% of output. Median decode was 40.2 tokens/s per stream, with 225 tokens/s over search wall time.

Other searches and controls overlapped part of that interval. Across the mixed 83-call workload, aggregate output reached 511 tokens/s, with 4.9% of prompt tokens cached and no recorded preemptions. There were 75 normal stops, four length stops and four interruptions at the external cutoff. Treat the search comparison as partial. A peak sampled minute of 1,030 tokens/s with 29 active requests is unsuitable for sustained capacity planning.

## Reduce wasted output

The original observer stopped at the first answer delta. Two graph drafts then produced highly repetitive bodies of about 60,000 characters each. Both ended with a normal stop. A length-stop count alone would miss them.

The [updated observer](EVALUATION.md#detect-repeated-reasoning-and-answers) watches reasoning and answer text in separate windows. Replaying the 77 nonempty saved final texts from the 83 calls as streamed content in 32-code-point chunks flagged both drafts and one length-limited critic response. This retrospective replay tests detection on saved text. It cannot establish how many tokens a live cutoff would save or how often the detector would flag correct proofs.

1. Keep alerts observational for the baseline. Inspect flagged outputs privately by role and stop reason. Check for legitimate repeated formulas, duplicate paragraphs and malformed JSON. Count a response flagged in both channels once in call totals.
2. In a separate run, lower one role's `maxOutputTokens` in a copy of the settings, for example `generation["section/critic"].maxOutputTokens`. This limits reasoning and the answer together. A reasoning-only cap needs verified server support. Check the preview, reserve time for a complete answer and count truncated calls as failures.
3. Before adopting automatic interruption, record how early each alert would fire, blind-grade the completed drafts and rerun all [seven review controls](PROOF-PLANS.md#test-the-reviewers). Compare correct proofs per elapsed hour and per dollar, false approvals, withheld correct proofs, abstentions and length stops. Keep the matched profile unchanged during the experiment. Never accept partial JSON or silently turn a warning into a rejection.
