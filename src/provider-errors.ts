/**
 * Provider-neutral classification of failed model requests.
 *
 * A request that is rejected before any generation (HTTP 4xx/5xx status with no
 * usage and no streamed content) is not billed by any provider this router
 * supports, so it must not poison task accounting. Mid-stream failures and
 * failures with no evidence stay uncertain.
 */

export type FailureKind = "rate_limited" | "overloaded" | "rejected" | "uncertain";

export interface FailureClassification {
  kind: FailureKind;
  status: number | null;
  /** True when the failure happened before any generation, so nothing was billed. */
  billable: boolean;
  retryAfterMs: number | null;
  retryable: boolean;
}

const MAX_RETRY_AFTER_MS = 10 * 60_000;
const rateLimitText = /\b429\b|rate[\s_-]?limit|resource[_\s]exhausted|quota|usage_limit_reached|too many requests|tokens? per minute|requests? per minute/i;
const overloadText = /overloaded|\b(?:500|502|503|504|529)\b|unavailable|temporar(?:y|ily)|try again/i;

function clampMs(value: number): number | null {
  return Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), MAX_RETRY_AFTER_MS) : null;
}

function header(headers: Readonly<Record<string, unknown>> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name && (typeof value === "string" || typeof value === "number")) return String(value);
  }
  return undefined;
}

/** Parses retry-after-ms, then retry-after (delta seconds or HTTP date). Returns null when absent or invalid. */
export function parseRetryAfter(headers: Readonly<Record<string, unknown>> | undefined, nowMs = Date.now()): number | null {
  const ms = header(headers, "retry-after-ms");
  if (ms !== undefined && /^\d+(?:\.\d+)?$/.test(ms.trim())) return clampMs(Number(ms));
  const raw = header(headers, "retry-after")?.trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return clampMs(Number(raw) * 1000);
  const date = Date.parse(raw);
  return Number.isNaN(date) ? null : clampMs(date - nowMs);
}

/** Providers such as Gemini put the delay in the error text ("Please retry in 12.3s", "retryDelay: 12s"). */
export function parseRetryDelayFromText(text: string | undefined): number | null {
  if (!text) return null;
  const match = text.match(/retry(?:\s+(?:in|after)|Delay"?\s*[:=]\s*"?)\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?)?/i);
  if (!match) return null;
  const value = Number(match[1]);
  return clampMs(match[2]?.toLowerCase() === "ms" ? value : value * 1000);
}

export interface FailureEvidence {
  status?: number | null;
  headers?: Readonly<Record<string, unknown>>;
  errorMessage?: string;
  /** Any generated tokens, streamed content or usage observed for the attempt. */
  producedOutput: boolean;
}

export function classifyFailure(evidence: FailureEvidence, nowMs = Date.now()): FailureClassification {
  const status = typeof evidence.status === "number" && evidence.status >= 100 ? evidence.status : null;
  const text = evidence.errorMessage;
  const retryAfterMs = parseRetryAfter(evidence.headers, nowMs) ?? parseRetryDelayFromText(text);
  const preGeneration = !evidence.producedOutput;
  const limited = status === 429 || (status === null && Boolean(text && rateLimitText.test(text)));
  if (limited) {
    return { kind: "rate_limited", status, billable: !preGeneration, retryAfterMs, retryable: true };
  }
  if (status !== null && status >= 500) {
    return { kind: "overloaded", status, billable: !preGeneration, retryAfterMs, retryable: true };
  }
  if (status !== null && status >= 400) {
    return { kind: "rejected", status, billable: !preGeneration, retryAfterMs, retryable: status === 408 || status === 409 };
  }
  if (status === null && preGeneration && text && overloadText.test(text)) {
    // Text-only evidence: retryable, but without an HTTP status the billing state stays uncertain.
    return { kind: "overloaded", status, billable: true, retryAfterMs, retryable: true };
  }
  return { kind: "uncertain", status, billable: true, retryAfterMs, retryable: false };
}

/**
 * True when the failure is positively known to have been rejected before generation.
 * Rate-limit text alone (no status) also qualifies, but only where the caller saw no stream events and no output.
 */
export function isUnbilledRejection(failure: FailureClassification, evidence: Pick<FailureEvidence, "producedOutput">): boolean {
  if (evidence.producedOutput) return false;
  if (failure.kind === "rate_limited") return true;
  // Only statuses that mean "the request was refused as sent". A 5xx or 408/409 can follow partial work on the
  // provider's side, so those stay uncertain and the ledger keeps them as unknown billing.
  return failure.kind === "rejected" && failure.status !== null && definiteRejections.has(failure.status);
}

/**
 * True for exactly one observed HTTP 5xx with no output. It may have been billed, so it is never free, but its cost can
 * be held at the admitted estimate. Text-only evidence, several responses, timeouts and interrupted streams stay unknown.
 */
export function isHeldOverload(failure: FailureClassification | null, observed: { responses: number; producedOutput: boolean }): boolean {
  return failure?.kind === "overloaded" && failure.status !== null && observed.responses === 1 && !observed.producedOutput;
}

const definiteRejections: ReadonlySet<number> = new Set([400, 401, 403, 404, 413, 422]);
