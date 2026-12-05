import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, link, unlink, lstat, realpath, rename } from "node:fs/promises";
import { resolve, join } from "node:path";
import { StateSchema, type ResearchState } from "./schema.ts";
export interface SessionHead {
    sessionId: string;
    hash: string;
    target: string | null;
    phase: string;
    updatedAt: string;
}
export function hash(value: unknown): string {
    return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export interface CheckpointRef {
    version: 1;
    hash: string;
    runId: string;
}
export interface BranchEntry {
    type: string;
    customType?: string;
    data?: unknown;
}
export const CHECKPOINT_TYPE = "pi-math/checkpoint-v1";
/** No mutable "latest" pointer: Pi's current branch is the authority. */
export class ObjectStore {
    readonly root: string;
    constructor(readonly cwd: string) { this.root = join(resolve(cwd), ".pi", "math"); }
    async initialize(): Promise<void> {
        for (const path of [join(resolve(this.cwd), ".pi"), this.root, join(this.root, "objects")]) {
            await mkdir(path, { recursive: true });
            if ((await lstat(path)).isSymbolicLink())
                throw new Error("Research storage cannot use a symlink");
        }
        const actual = await realpath(this.root), base = await realpath(this.cwd);
        if (!actual.startsWith(base + "/") && !actual.startsWith(base + "\\"))
            throw new Error("Research storage escaped the project");
    }
    async put(value: unknown): Promise<string> {
        await this.initialize();
        const text = JSON.stringify(value), key = hash(value);
        const dest = join(this.root, "objects", `${key}.json`);
        const tmp = join(this.root, "objects", `${key}.${randomUUID()}.tmp`);
        const file = await open(tmp, "wx", 0o600);
        try {
            await file.writeFile(text);
            await file.sync();
        }
        finally {
            await file.close();
        }
        try {
            await link(tmp, dest);
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST")
                throw error;
            await this.get(key); // Existing content must really match its address.
        }
        finally {
            await unlink(tmp);
        }
        return key;
    }
    async get(key: string): Promise<unknown> {
        if (!/^[a-f0-9]{64}$/.test(key))
            throw new Error("Invalid object address");
        await this.initialize();
        const file = join(this.root, "objects", `${key}.json`);
        const stat = await lstat(file);
        if (stat.isSymbolicLink())
            throw new Error("Research object cannot be a symlink");
        if (stat.size > 32000000)
            throw new Error("Research object exceeds size limit");
        const text = await readFile(file, "utf8");
        if (text.length > 32000000)
            throw new Error("Research object exceeds size limit");
        const value: unknown = JSON.parse(text);
        if (hash(value) !== key)
            throw new Error("Corrupt research object: hash mismatch");
        return value;
    }
    async checkpoint(state: ResearchState): Promise<CheckpointRef> {
        StateSchema.parse(state);
        return { version: 1, hash: await this.put(state), runId: state.id };
    }
    async restore(entries: readonly BranchEntry[]): Promise<ResearchState | null> {
        const entry = [...entries].reverse().find(e => e.type === "custom" && e.customType === CHECKPOINT_TYPE);
        if (!entry)
            return null;
        const ref = entry.data as Partial<CheckpointRef> | undefined;
        if (ref?.version !== 1 || typeof ref.hash !== "string")
            throw new Error("Unsupported research checkpoint");
        const state = StateSchema.parse(await this.get(ref.hash));
        if (state.id !== ref.runId)
            throw new Error("Checkpoint run mismatch");
        return state;
    }
    private async writeAuxJson(filename: string, value: unknown): Promise<void> {
        await this.initialize();
        const dest = join(this.root, filename);
        try {
            if ((await lstat(dest)).isSymbolicLink())
                throw new Error(`Research storage file ${filename} cannot be a symlink`);
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT")
                throw error;
        }
        const tmp = join(this.root, `${filename}.${randomUUID()}.tmp`);
        const file = await open(tmp, "wx", 0o600);
        try {
            await file.writeFile(JSON.stringify(value, null, 2) + "\n");
            await file.sync();
        }
        finally {
            await file.close();
        }
        try {
            await rename(tmp, dest);
        }
        catch (error) {
            await unlink(tmp).catch(() => { });
            throw error;
        }
    }
    private async readAuxJson(filename: string): Promise<unknown | null> {
        const file = join(this.root, filename);
        try {
            const info = await lstat(file);
            if (info.isSymbolicLink())
                throw new Error(`Research storage file ${filename} cannot be a symlink`);
            if (!info.isFile() || info.size > 2000000)
                throw new Error(`Research storage file ${filename} is invalid or exceeds 2 MB`);
            return JSON.parse(await readFile(file, "utf8"));
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT")
                return null;
            throw error;
        }
    }
    /** Read-only recovery ledger so /math-only Pi sessions that never flushed can still be restored via /math restore. Never overrides a Pi branch. */
    async recordSessionHead(head: SessionHead): Promise<void> {
        const existing = await this.listSessionHeads().catch(() => []);
        const filtered = existing.filter(h => h.sessionId !== head.sessionId);
        filtered.unshift(head);
        await this.writeAuxJson("sessions.json", { version: 1, sessions: filtered.slice(0, 64) });
    }
    async listSessionHeads(): Promise<SessionHead[]> {
        const raw = await this.readAuxJson("sessions.json");
        if (!raw || typeof raw !== "object" || !Array.isArray((raw as { sessions?: unknown }).sessions))
            return [];
        return (raw as { sessions: unknown[] }).sessions.filter((item): item is SessionHead =>
            Boolean(item && typeof item === "object"
                && typeof (item as SessionHead).sessionId === "string"
                && typeof (item as SessionHead).hash === "string" && /^[a-f0-9]{64}$/.test((item as SessionHead).hash)
                && ((item as SessionHead).target === null || typeof (item as SessionHead).target === "string")
                && typeof (item as SessionHead).phase === "string"
                && typeof (item as SessionHead).updatedAt === "string"));
    }
    async saveDefaultSettings(settings: unknown): Promise<void> {
        await this.writeAuxJson("settings.json", { version: 1, settings });
    }
    async loadDefaultSettings(): Promise<unknown | null> {
        const raw = await this.readAuxJson("settings.json");
        if (!raw || typeof raw !== "object" || !("settings" in raw))
            return null;
        return (raw as { settings: unknown }).settings;
    }
}
