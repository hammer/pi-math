import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { ConfigSchema } from "../src/schema.ts";
import { observeDeltas } from "../src/adapter.ts";
import { repetitionObserver } from "../src/repetition.ts";
import { benchmark, benchmarkBatch, benchmarkConfig, benchmarkPlan } from "../src/benchmark.ts";
import type { WorkerRequest } from "../src/inference.ts";

const run = promisify(execFile);
const privateValue = "secret-data";
const cfg = ConfigSchema.parse({ models: { default: { provider: privateValue, id: privateValue } } });
const validReview = JSON.stringify({ verdict: "accept", summary: privateValue, issues: [], resolved: [] });
const validProof = JSON.stringify({ body: privateValue, claimedResult: "ok", status: "complete",
    assumptions: [], usedDependencies: [], gaps: [] });
const validWitness = JSON.stringify({ n: 40, factor: 41, explanation: privateValue });

test("stream timing handles fragmented UTF-8, empty deltas, comments and multi-line events without changing bytes", async () => {
    const wire = [
        ": keepalive", 'data: {"choices":[{"delta":{"role":"assistant","content":""}}]}',
        'data: {"choices":[{"delta":{"reasoning_content":"📝"}}]}',
        'data: {"choices":[{"delta":{"reasoning":"more"}}]}',
        'data: {"choices":\r\ndata: [{"delta":{"content":"{ "}}]}', "data: [DONE]",
    ].join("\r\n\r\n") + "\r\n\r\n";
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const b of new TextEncoder().encode(wire)) controller.enqueue(Uint8Array.of(b));
            controller.close();
        },
    });
    const events: string[] = [];
    const response = new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
    assert.equal(await observeDeltas(response, kind => events.push(kind)).text(), wire);
    assert.deepEqual(events, ["reasoning", "answer"]);
    const plain = new Response("no stream");
    assert.equal(observeDeltas(plain, () => assert.fail()), plain);
});

test("an opt-in repetition warning fires once without changing the stream or exposing text", async () => {
    const chunk = (delta: object) => "data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n";
    const wire = chunk({ reasoning_content: "private".repeat(1000) }).repeat(5) + chunk({ content: "answer" }) + "data: [DONE]\n\n";
    for (const enabled of [true, false]) {
        const events: string[] = [];
        const response = new Response(wire, { headers: { "content-type": "text/event-stream" } });
        assert.equal(await observeDeltas(response, kind => events.push(kind), enabled).text(), wire);
        assert.deepEqual(events, enabled ? ["reasoning", "repetition", "answer"] : ["reasoning", "answer"]);
    }
    const check = repetitionObserver(() => assert.fail("short repetition"));
    check("𝕏".repeat(11999));
});

test("answer windows accumulate streamed text independently from reasoning on both APIs", async () => {
    for (const responses of [true, false]) {
        const chunk = (answer: boolean, count: number) => {
            const text = "𝕏".repeat(count);
            const event = responses
                ? { type: answer ? "response.output_text.delta" : "response.reasoning_summary_text.delta", delta: text }
                : { choices: [{ delta: { [answer ? "content" : "reasoning_content"]: text } }] };
            return "data: " + JSON.stringify(event) + "\n\n";
        };
        const check = async (wire: string, enabled = true) => {
            const events: string[] = [];
            const response = new Response(wire, { headers: { "content-type": "text/event-stream" } });
            assert.equal(await observeDeltas(response, kind => events.push(kind), enabled).text(), wire);
            return events;
        };
        const short = chunk(false, 11999) + chunk(true, 6000) + chunk(true, 5999);
        assert.deepEqual(await check(short), ["reasoning", "answer"]);
        const long = short + chunk(true, 1) + chunk(true, 6000).repeat(3);
        assert.deepEqual(await check(long), ["reasoning", "answer", "answer-repetition"]);
        assert.deepEqual(await check(long, false), ["reasoning", "answer"]);
        assert.deepEqual(await check(chunk(true, 12000)), ["answer", "answer-repetition"]);
    }
});

test("the soft compression warning requires sustained repetition", () => {
    let alerts = 0;
    const inspect = repetitionObserver(() => alerts++);
    // Each window repeats ~1,200 distinct pseudorandom characters ten times.
    let seed = 1;
    const block = Array.from({ length: 1200 }, () => {
        seed = Math.imul(1664525, seed) + 1013904223;
        return String.fromCharCode(33 + (seed >>> 16) % 90);
    }).join("");
    const value = block.repeat(30);
    inspect(value.slice(0, 30999));
    assert.equal(alerts, 0);
    inspect(value.slice(30999));
    assert.equal(alerts, 1);
});

test("performance CLI defaults to an offline bounded plan, including warm-up", async () => {
    const args = ["--import", "tsx", "examples/benchmark-serving.ts"];
    const { stdout } = await run(process.execPath, [...args, "--settings", "/nonexistent/private", "--warmup", "--repetitions", "2", "--max-output", "256"]);
    assert.match(stdout, /"maxCalls": 15/);
    assert.match(stdout, /"maxReservedOutputTokens": 3840/);
    assert.match(stdout, /Dry run/);
    assert.doesNotMatch(stdout, /nonexistent/);
    await assert.rejects(run(process.execPath, [...args, "--live"]), /require --settings/);
    for (const bad of [{ concurrency: 0 }, { repetitions: 1.1 }, { deadlineSeconds: 0 }, { workload: "unknown" }, { endpoint: privateValue }])
        assert.throws(() => benchmarkPlan(bad));
});

test("CLI exercises identical public tasks at concurrency 1, 2 and 4 through a temporary Pi registry and SSE server", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-math-benchmark-"));
    let calls = 0, active = 0, peak = 0;
    let expected = 1, release!: () => void, firstGroup: Promise<void>;
    const seen: unknown[] = [];
    const server = createServer(async (req, res) => {
        calls++;
        peak = Math.max(peak, ++active);
        let body = "";
        for await (const chunk of req) body += chunk;
        const payload = JSON.parse(body);
        seen.push([req.headers.authorization, payload.max_tokens, payload.response_format?.type, payload.stream]);
        res.writeHead(200, { "content-type": "text/event-stream" });
        const event = (delta: unknown, finish_reason: string | null = null) =>
            res.write("data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
        event({ role: "assistant" });
        event({ reasoning_content: privateValue });
        // Hold the first group until the expected number of requests arrive.
        // The client's overall deadline also bounds this wait on regressions.
        if (active === expected) release();
        await firstGroup;
        const fields = payload.response_format?.json_schema?.schema?.properties;
        event({ content: fields?.factor ? validWitness : fields?.body ? validProof : validReview });
        event({}, "stop");
        res.end('data: {"choices":[],"usage":{"prompt_tokens":50,"prompt_tokens_details":{"cached_tokens":20},"completion_tokens":15,"completion_tokens_details":{"reasoning_tokens":5},"total_tokens":65}}\n\ndata: [DONE]\n\n');
        active--;
    });
    try {
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
        const port = (server.address() as { port: number }).port;
        const models = JSON.parse(await readFile("examples/pochi/benchmark-models.json", "utf8"));
        models.providers["pochi-benchmark"].baseUrl = `http://127.0.0.1:${port}/v1`;
        await writeFile(join(dir, "models.json"), JSON.stringify(models));
        const env = { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: dir, PI_MATH_BENCHMARK_KEY: privateValue };
        for (expected of [1, 2, 4]) {
            peak = 0;
            firstGroup = new Promise<void>(resolve => { release = resolve; });
            const out = join(dir, `report-${expected}.json`);
            const args = ["--import", "tsx", "examples/benchmark-serving.ts", "--live", "--settings", "examples/pochi/math.json",
                "--workload", "tasks", "--concurrency", String(expected), "--max-output", "256", "--deadline-seconds", "10", "--out", out];
            if (expected === 4) args.push("--compact-schema");
            await run(process.execPath, args, { env, timeout: 30000 });
            const raw = await readFile(out, "utf8");
            assert.doesNotMatch(raw, /secret-data|pochi-benchmark|127\.0\.0\.1|pi-math-benchmark-|differentiable|summary":"/);
            const result = JSON.parse(raw);
            assert.equal(peak, expected);
            assert.equal(result.plan.compactSchema, expected === 4);
            assert.deepEqual(new Set(Object.values(result.structuredOutputByRole)),
                new Set([expected === 4 ? "json-schema-compact" : "json-schema"]));
            assert.equal(result.summary.reportedInputTokens, 300);
            assert.equal(result.summary.cachedInputTokens.median, 20);
            assert.equal(result.summary.reasoningTokens.median, 5);
            assert.equal(result.summary.reportedOutputTokens, 90);
            assert.equal(result.summary.firstTokenMs.n, 6);
            assert.equal(result.summary.firstAnswerMs.n, 6);
            assert.equal(result.summary.returned, 6);
            assert.equal(result.batches[0].samples[4].exactWitness, true);
            assert.ok(result.firstValidMs > 0);
            if (expected === 1) await assert.rejects(run(process.execPath, args, { env }), /EEXIST/);
        }
        for (const request of seen) assert.deepEqual(request, ["Bearer " + privateValue, 256, "json_schema", true]);
        assert.equal(calls, 18);
    } finally {
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
        await rm(dir, { recursive: true, force: true });
    }
});

test("workloads vary the prefix before the schema while matching the rest of the work", () => {
    const shared = benchmarkBatch(benchmarkPlan({ workload: "long-shared" }), 0);
    const unique = benchmarkBatch(benchmarkPlan({ workload: "long-unique" }), 0);
    assert.equal(new Set(shared.map(t => t.instruction)).size, 1);
    assert.equal(new Set(unique.map(t => t.instruction)).size, 4);
    assert.deepEqual(shared.map(t => t.input), unique.map(t => t.input));
    assert.ok(JSON.stringify(shared[0]!.input).length > 8000);
});

test("compact benchmarks require native constraints on every role, including warm-up", () => {
    const base = ConfigSchema.parse({ generation: { default: { structuredOutput: "json-schema" },
        "section/generate": { structuredOutput: "prompt" } } });
    const options = { compactSchema: true, workload: "short-shared" };
    const config = benchmarkConfig(base, benchmarkPlan(options));
    assert.equal(config.generation["verify/critic"]!.structuredOutput, "json-schema-compact");
    assert.equal(base.generation["verify/critic"], undefined);
    assert.throws(() => benchmarkConfig(base, benchmarkPlan({ ...options, warmup: true })), /native JSON Schema/);
});

test("a report identifies settings-level schema modes for only the public roles in the plan", async () => {
    const base = ConfigSchema.parse({ generation: { default: { structuredOutput: "json-schema" },
        [privateValue]: { structuredOutput: "prompt" }, critic: { structuredOutput: "json-schema-compact" } } });
    const report = await benchmark({ async complete() { return { text: validReview }; } }, base,
        benchmarkPlan({ workload: "short-shared" }));
    assert.equal(report.plan.compactSchema, false);
    assert.deepEqual(report.structuredOutputByRole, { "verify/critic": "json-schema-compact" });
    assert.ok(!JSON.stringify(report).includes(privateValue));
});

test("measure the same tasks under bounded parallelism, separate queueing, and use elapsed batch time for throughput", async () => {
    const plan = benchmarkPlan({ concurrency: 2, workload: "short-shared", repetitions: 5 });
    let active = 0, peak = 0;
    const report = await benchmark({ async complete(request) {
        peak = Math.max(peak, ++active);
        request.onDelta?.("reasoning");
        await delay(4);
        request.onDelta?.("answer");
        active--;
        return { text: validReview, model: privateValue, settings: { endpoint: privateValue },
            usage: { input: 20, output: 10, cost: 0 } };
    } }, cfg, plan);
    assert.equal(peak, 2);
    assert.equal(report.calls, 20);
    assert.equal(report.complete, true);
    assert.equal(report.summary.aggregateTokensPerSecond, 200000 / report.summary.wallMs);
    assert.ok(report.summary.validatedMs.p95! > 0);
    const { timing, decodeTokensPerSecond } = report.batches[0]!.samples[2]!;
    assert.ok(timing!.queueMs > 0 && timing!.firstAnswerMs! > timing!.firstTokenMs!);
    assert.equal(decodeTokensPerSecond, 9000 / (timing!.completedMs! - timing!.firstTokenMs!));
    assert.ok(!JSON.stringify(report).includes(privateValue));
});

test("only public measurements survive absent usage, partial JSON, a bad witness and private failures", async () => {
    let calls = 0;
    const plan = { ...benchmarkPlan({}), clientMetadata: privateValue };
    const report = await benchmark({ async complete(request: WorkerRequest) {
        assert.ok(!request.prompt.includes("rubric"));
        calls++;
        if (calls === 2) throw new Error(privateValue);
        if (calls === 3) return { text: validReview };
        if (calls === 4) return { text: validReview, usage: { input: 0, output: 0, cost: 0 } };
        if (calls === 5) return { text: JSON.stringify({ n: 0, factor: 41, explanation: privateValue }) };
        return { text: '{"partial":"' + privateValue };
    } }, cfg, plan);
    const { summary } = report;
    assert.equal(report.complete, false);
    assert.equal(summary.returned, 3);
    assert.equal(summary.invalid, 2);
    assert.equal(summary.failed, 1);
    assert.equal(summary.aggregateTokensPerSecond, null);
    assert.equal(summary.cachedInputTokens.n, 0);
    assert.equal(summary.reasoningTokens.n, 0);
    assert.deepEqual(summary.firstTokenMs, { n: 0, median: null, p95: null });
    assert.equal(summary.validatedMs.p95, null);
    assert.equal(report.batches[0]!.samples[4]!.exactWitness, false);
    assert.ok(!JSON.stringify(report).includes(privateValue));
    assert.deepEqual(Object.keys(report.batches[0]!.samples[0]!).sort(),
        ["decodeTokensPerSecond", "exactWitness", "materialObjection", "outcome", "task", "timing"]);
});

test("a declared budget blocks the whole run before any warm-up or worker dispatch", async () => {
    let calls = 0;
    const worker = { async complete() { calls++; return { text: validReview }; } };
    const plan = benchmarkPlan({ warmup: true });
    await assert.rejects(benchmark(worker, { ...cfg, maxCalls: 8 }, plan), /exceeds the configured budget/);
    await assert.rejects(benchmark(worker, { ...cfg, maxReservedOutputTokens: 4096 }, plan), /exceeds the configured budget/);
    assert.equal(calls, 0);
});

test("warm-up shares the deadline and cancellation never dispatches queued or later batches", async () => {
    const controller = new AbortController();
    let calls = 0;
    const report = await benchmark({ async complete(request) {
        calls++;
        if (calls === 4) {
            setImmediate(() => controller.abort());
            return new Promise(() => {});
        }
        assert.match(request.system, /Warm-up task/);
        return { text: [validProof, validReview, validWitness][calls - 1]! };
    } }, cfg, benchmarkPlan({ warmup: true, repetitions: 2 }), controller.signal);
    assert.equal(calls, 4);
    assert.equal(report.warmup.length, 3);
    assert.ok(report.warmup.every(s => s.outcome === "returned"));
    assert.equal(report.cancelled, true);
    assert.equal(report.firstValidMs, null);
    assert.equal(report.batches.length, 1);
    assert.equal(report.summary.skipped, 5);
    assert.equal(report.summary.failed, 1);
});

test("the benchmark deadline aborts active requests and skips waiting ones", async () => {
    const report = await benchmark({ complete: () => new Promise(() => {}) }, cfg,
        benchmarkPlan({ deadlineSeconds: 1, repetitions: 2, concurrency: 2 }));
    assert.equal(report.complete, false);
    assert.equal(report.timedOut, true);
    assert.equal(report.calls, 2);
    assert.equal(report.summary.failed, 2);
    assert.equal(report.summary.skipped, 4);
});
