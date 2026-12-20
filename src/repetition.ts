import { deflateSync } from "node:zlib";
import type { AuditRecord } from "./inference.ts";

export function repetitionSummary(records: readonly AuditRecord[]) {
    let repetitionAlerts = 0, reasoningRepetitionAlerts = 0, answerRepetitionAlerts = 0;
    for (const { response } of records) {
        const reasoning = response?.settings?.repetitionDetected === true;
        const answer = response?.settings?.answerRepetitionDetected === true;
        if (reasoning || answer) repetitionAlerts++;
        if (reasoning) reasoningRepetitionAlerts++;
        if (answer) answerRepetitionAlerts++;
    }
    return { repetitionAlerts, reasoningRepetitionAlerts, answerRepetitionAlerts };
}

// Pochi's primary compression test. Inspect only a bounded window in memory.
// https://github.com/fieldsmodelorg/pochi-imo26/blob/f7b26d683a9c139a5991d2bae48f3392920af9f2/evaluation/harness/loop_detect.py#L34-L121
export function repetitionObserver(flag: () => void) {
    const window: string[] = [];
    let streak = 0;
    let fired = false;
    return (delta: string) => {
        if (fired) return;
        for (const character of delta) {
            window.push(character);
            if (window.length < 12000) continue;
            const bytes = Buffer.from(window.join(""), "utf8");
            const ratio = deflateSync(bytes, { level: 6 }).length / bytes.length;
            window.splice(0, 1000);
            streak = ratio < 0.18 ? streak + 1 : 0;
            if (ratio < 0.05 || streak >= 20) {
                fired = true;
                window.length = 0;
                flag();
                return;
            }
        }
    };
}
