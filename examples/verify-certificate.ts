import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ExprSchema, FeatureName, parseExpr, validateDefinitionEnv } from "../src/expressions.ts";
import { verifyCertificate, type Certificate } from "../src/certificate.ts";
const path = process.argv[2];
if (!path)
    throw new Error("Usage: npm run verify:certificate -- path/to/certificate.json");
const record = z.object({
    features: z.array(FeatureName).max(24), expression: z.unknown(), premises: z.array(z.unknown()).max(32),
    definitions: z.record(FeatureName, ExprSchema).default({}), certificate: z.unknown(),
}).strict().parse(JSON.parse(await readFile(path, "utf8")));
const { features, definitions } = record;
validateDefinitionEnv(definitions, features);
const expr = parseExpr(record.expression, features, definitions);
const premises = record.premises.map(p => parseExpr(p, features, definitions));
if (!verifyCertificate(expr, premises, record.certificate as Certificate, definitions))
    throw new Error("Certificate rejected");
console.log("Certificate verified against the exact statement and premises. Inspect their mathematical interpretation separately.");
