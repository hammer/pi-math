import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { PiWorker, workerSettings } from "../src/adapter.ts";
import type { Config } from "../src/schema.ts";
import type { WorkerProgress } from "../src/inference.ts";

export function read(path: string, maxMB = 2) {
    if (statSync(path).size > maxMB * 1_000_000) throw new Error("Input exceeds " + maxMB + " MB");
    return JSON.parse(readFileSync(path, "utf8"));
}
interface Runtime {
    worker: PiWorker;
    label: string;
    signal: AbortSignal;
    checkpoint: (snapshot: unknown) => Promise<void>;
    onProgress: (event: WorkerProgress) => void;
}
export async function runLive(config: Config, roles: readonly string[],
    options: { settings?: string; label?: string; out?: string }, run: (ctx: Runtime) => Promise<void>) {
    const label = options.label?.trim();
    if (!options.out || !label || !options.settings || !config.models.default)
        throw new Error("Live runs require --out, --label and --settings with a default worker model");
    const runtime = await ModelRuntime.create({ allowModelNetwork: false });
    const registry = new ModelRegistry(runtime);
    const ctx = { model: registry.find(config.models.default.provider, config.models.default.id), modelRegistry: registry, scopedModels: [] };
    if (registry.getError()) throw new Error("Invalid model registry");
    for (const role of roles) workerSettings(ctx, config, role);
    const file = resolve(options.out);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    closeSync(openSync(file, "wx", 0o600));
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    try {
        await run({
            worker: new PiWorker(ctx, config), label, signal: controller.signal,
            onProgress: e => {
                if (!e.done) console.log(new Date().toISOString(), e.role, e.call, e.phase ?? "start");
            },
            checkpoint: async snapshot => {
                // Serialize the audit update before another concurrent worker can finish.
                const tmp = file + "." + randomUUID();
                writeFileSync(tmp, JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600, flag: "wx" });
                renameSync(tmp, file);
            },
        });
    } finally {
        process.removeListener("SIGINT", cancel);
        process.removeListener("SIGTERM", cancel);
    }
}
