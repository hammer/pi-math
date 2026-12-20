// Only fixed public inputs, for the local tokenizer in profile_prompts.py.
import { benchmarkBatch, benchmarkPlan } from "../../src/benchmark.ts";
import { evaluationSchema } from "../../src/evaluation.ts";
import { workerPrompt } from "../../src/inference.ts";

for (const workload of ["tasks", "short-shared", "short-unique", "long-shared", "long-unique"]) {
    const tasks = benchmarkBatch(benchmarkPlan({ workload }), 0);
    for (const compact of [false, true]) {
        const prompts = tasks.map(t => {
            const { system, prompt } = workerPrompt(t.role, t.instruction, t.input, evaluationSchema(t.kind), compact);
            return [{ role: "system", content: system }, { role: "user", content: prompt }];
        });
        console.log(JSON.stringify({ workload, compact, prompts }));
    }
}
