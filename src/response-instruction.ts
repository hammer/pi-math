// Keep the entire JSON Schema on the wire and in local validation. Only
// shorten the model-facing instructions for the explicitly selected mode.
type Shape = Record<string, unknown>;
function record(value: unknown): value is Shape {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Limit this notation to constraints we can describe losslessly. In
// particular, never hide refinements, unions, descriptions or references.
function shape(node: unknown): string | null {
    if (!record(node)) return null;
    const only = (...keys: string[]) => Object.keys(node).every(k => k === "type" || keys.includes(k));
    const length = (min: unknown, max: unknown) =>
        min === undefined && max === undefined ? "" : `[${min ?? 0}..${max ?? ""}]`;
    if (node.type === "object" && only("properties", "required", "additionalProperties")
        && record(node.properties) && node.additionalProperties === false) {
        const fields: string[] = [];
        const required = node.required ?? [];
        if (!Array.isArray(required)) return null;
        for (const [name, property] of Object.entries(node.properties)) {
            const child = shape(property);
            if (!child) return null;
            fields.push(`${JSON.stringify(name)}${required.includes(name) ? "" : "?"}:${child}`);
        }
        return "{" + fields.join(",") + "}";
    }
    if (node.type === "array" && only("items", "minItems", "maxItems")) {
        const item = shape(node.items);
        return item && `array${length(node.minItems, node.maxItems)}<${item}>`;
    }
    if (node.type === "string") {
        if (only("enum") && Array.isArray(node.enum)) return node.enum.map(v => JSON.stringify(v)).join("|");
        if (only("pattern") && typeof node.pattern === "string") return "string matching " + JSON.stringify(node.pattern);
        if (only("minLength", "maxLength")) return "string" + length(node.minLength, node.maxLength);
    }
    if ((node.type === "integer" || node.type === "number") && only("minimum", "maximum"))
        return node.type + (node.minimum === undefined && node.maximum === undefined ? "" :
            `[${node.minimum ?? ""}..${node.maximum ?? ""}]`);
    if (node.type === "boolean" && only()) return "boolean";
    return null;
}

export function responseInstruction(schema: Shape, compact: boolean): string {
    const full = "Return exactly one JSON object matching this schema, without prose or tool calls:\n" + JSON.stringify(schema);
    if (!compact) return full;
    const { $schema: _dialect, ...root } = schema;
    const fields = shape(root);
    if (!fields) return full;
    const brief = "Return one JSON object without prose, tool calls or extra keys. Include every field unless marked ?. " +
        "Use [] for empty arrays. | means or. [min..max] bounds length, count or value inclusively.\n" + fields;
    return brief.length < full.length ? brief : full;
}
