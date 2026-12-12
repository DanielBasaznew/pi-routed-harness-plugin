/**
 * Output-token caps are the only request rewrite the router makes, and only when the operator policy sets
 * `reservation.maxOutputTokens`. The cap bounds what a call can spend, which is what makes a budget
 * reservation enforceable. Context (messages, system prompt, tools) is never touched.
 */

/**
 * Where each wire API carries its output-token limit in the payload Pi builds. An API not listed cannot be capped.
 * `create`: the adapter's request type defines the field, so it may be added to an existing container. Otherwise the
 * adapter must already have set it: its absence means the model/adapter does not support the parameter, and adding
 * it would not be enforcement.
 */
type OutputField = { path: readonly string[]; create: boolean };

const outputFields: Readonly<Record<string, OutputField>> = {
  "google-generative-ai": { path: ["config", "maxOutputTokens"], create: true },
  "google-vertex": { path: ["config", "maxOutputTokens"], create: true },
  "openai-responses": { path: ["max_output_tokens"], create: false },
  "openai-codex-responses": { path: ["max_output_tokens"], create: false },
  "azure-openai-responses": { path: ["max_output_tokens"], create: false },
  "openai-completions": { path: ["max_completion_tokens"], create: false },
  "anthropic-messages": { path: ["max_tokens"], create: false },
};

export function canCapOutput(api: string | undefined): boolean {
  return api !== undefined && Object.hasOwn(outputFields, api);
}

export type OutputCapResult = { payload: unknown; applied: boolean; field: string | null; limit: number | null };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Returns a payload whose output limit is at most `cap`. Only the objects on the path to the limit are copied, so
 * abort signals, callbacks and every other property keep their identity. The input is never mutated.
 */
export function applyOutputCap(payload: unknown, api: string | undefined, cap: number): OutputCapResult {
  const refused = { payload, applied: false, field: null, limit: null };
  if (!canCapOutput(api) || !isObject(payload) || !Number.isSafeInteger(cap) || cap < 1) return refused;
  const { path, create } = outputFields[api!]!;
  const holders: Record<string, unknown>[] = [payload];
  for (const key of path.slice(0, -1)) {
    const next = holders.at(-1)![key];
    if (!isObject(next)) return refused;
    holders.push(next);
  }
  const leaf = path.at(-1)!;
  const existing = holders.at(-1)![leaf];
  const present = typeof existing === "number" && Number.isFinite(existing) && existing > 0;
  if (!present && (!create || existing !== undefined)) return refused;
  const field = path.join(".");
  if (present && existing <= cap) return { payload, applied: true, field, limit: existing };
  let value: unknown = cap;
  for (let i = path.length - 1; i >= 0; i--) value = { ...holders[i], [path[i]!]: value };
  return { payload: value, applied: true, field, limit: cap };
}

/**
 * The payload to hand back when a call must not be sent. Adapters that carry cancellation inside the request
 * (Google: `config.abortSignal`) get an already-aborted signal, which holds even if the original lost it. Adapters
 * that pass the signal to the transport separately rely on the caller aborting the run.
 */
export function unsendablePayload(payload: unknown, api: string | undefined): unknown {
  if (api !== "google-generative-ai" && api !== "google-vertex") return undefined;
  const base = isObject(payload) ? payload : {};
  return { ...base, config: { ...(isObject(base.config) ? base.config : {}), abortSignal: AbortSignal.abort() } };
}
