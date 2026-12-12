/**
 * Output-token caps are the only request rewrite the router makes, and only when the operator policy sets
 * `reservation.maxOutputTokens`. The cap bounds what a call can spend, which is what makes a budget
 * reservation enforceable. Context (messages, system prompt, tools) is never touched.
 */

type FieldPath = readonly string[];

/** Where each wire API carries its output-token limit. An API not listed here cannot be capped. */
const outputFields: Readonly<Record<string, FieldPath>> = {
  "google-generative-ai": ["generationConfig", "maxOutputTokens"],
  "google-vertex": ["generationConfig", "maxOutputTokens"],
  "openai-responses": ["max_output_tokens"],
  "openai-codex-responses": ["max_output_tokens"],
  "azure-openai-responses": ["max_output_tokens"],
  "openai-completions": ["max_completion_tokens"],
  "anthropic-messages": ["max_tokens"],
};

export function canCapOutput(api: string | undefined): boolean {
  return api !== undefined && Object.hasOwn(outputFields, api);
}

export type OutputCapResult = { payload: unknown; applied: boolean; field: string | null; limit: number | null };

/** Returns a copy of the payload whose output limit is at most `cap`. The input payload is never mutated. */
export function applyOutputCap(payload: unknown, api: string | undefined, cap: number): OutputCapResult {
  if (!canCapOutput(api) || typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return { payload, applied: false, field: null, limit: null };
  }
  const path = outputFields[api!]!;
  const copy = structuredClone(payload) as Record<string, unknown>;
  let holder: Record<string, unknown> = copy;
  for (const key of path.slice(0, -1)) {
    const next = holder[key];
    if (next === undefined) holder[key] = {};
    else if (typeof next !== "object" || next === null || Array.isArray(next)) {
      return { payload, applied: false, field: null, limit: null };
    }
    holder = holder[key] as Record<string, unknown>;
  }
  const leaf = path[path.length - 1]!;
  const existing = holder[leaf];
  const limit = typeof existing === "number" && Number.isFinite(existing) && existing > 0 ? Math.min(existing, cap) : cap;
  holder[leaf] = limit;
  return { payload: copy, applied: true, field: path.join("."), limit };
}
