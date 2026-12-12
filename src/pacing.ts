/**
 * Provider-neutral request pacing: sliding-window RPM/TPM budgets, Retry-After
 * blocks and bounded exponential backoff. Time is injectable for tests.
 */

export interface RateLimitConfig {
  provider: string;
  requestsPerMinute?: number;
  tokensPerMinute?: number;
}

export interface RetryConfig {
  /** Maximum agent-level retries Pi may perform for one failed request. */
  maxAttempts: number;
  /** Longest pacing or Retry-After wait the router will absorb before blocking. */
  maxWaitMs: number;
  baseBackoffMs: number;
}

export interface PacingAssessment {
  waitMs: number;
  reason: "rpm" | "tpm" | "retry_after" | "backoff" | null;
  /** True when no amount of waiting admits this request (for example estimated tokens exceed the TPM budget). */
  impossible: boolean;
}

const WINDOW_MS = 60_000;
const MAX_BACKOFF_MS = 60_000;

type Event = { id: number; at: number; tokens: number };

export function validRateLimit(value: unknown): value is RateLimitConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const r = value as RateLimitConfig;
  const positive = (x: unknown) => x === undefined || (typeof x === "number" && Number.isSafeInteger(x) && x > 0);
  return typeof r.provider === "string" && /^[\w.-]+$/.test(r.provider) && positive(r.requestsPerMinute)
    && positive(r.tokensPerMinute) && (r.requestsPerMinute !== undefined || r.tokensPerMinute !== undefined);
}

export class ProviderPacer {
  private limits = new Map<string, RateLimitConfig>();
  private events = new Map<string, Event[]>();
  private blockedUntil = new Map<string, { until: number; reason: "retry_after" | "backoff" }>();
  private consecutiveLimits = new Map<string, number>();
  private nextId = 1;

  private readonly retry: RetryConfig;
  private readonly now: () => number;

  constructor(limits: readonly RateLimitConfig[] = [], retry: RetryConfig = { maxAttempts: 0, maxWaitMs: 0, baseBackoffMs: 2000 },
    now: () => number = () => performance.now()) {
    this.retry = retry;
    this.now = now;
    for (const limit of limits) this.limits.set(limit.provider, limit);
  }

  private prune(provider: string, at: number): Event[] {
    const live = (this.events.get(provider) ?? []).filter((event) => at - event.at < WINDOW_MS);
    this.events.set(provider, live);
    return live;
  }

  assess(provider: string, estimatedTokens: number): PacingAssessment {
    const at = this.now();
    let waitMs = 0;
    let reason: PacingAssessment["reason"] = null;
    const blocked = this.blockedUntil.get(provider);
    if (blocked && blocked.until > at) {
      waitMs = blocked.until - at;
      reason = blocked.reason;
    }
    const limit = this.limits.get(provider);
    if (limit) {
      const live = this.prune(provider, at);
      if (limit.tokensPerMinute !== undefined && estimatedTokens > limit.tokensPerMinute) {
        return { waitMs: Infinity, reason: "tpm", impossible: true };
      }
      if (limit.requestsPerMinute !== undefined && live.length >= limit.requestsPerMinute) {
        const release = live[live.length - limit.requestsPerMinute]!.at + WINDOW_MS - at;
        if (release > waitMs) { waitMs = release; reason = "rpm"; }
      }
      if (limit.tokensPerMinute !== undefined) {
        let used = live.reduce((sum, event) => sum + event.tokens, 0);
        let index = 0;
        while (used + estimatedTokens > limit.tokensPerMinute && index < live.length) {
          used -= live[index]!.tokens;
          index++;
        }
        if (index > 0) {
          const release = live[index - 1]!.at + WINDOW_MS - at;
          if (release > waitMs) { waitMs = release; reason = "tpm"; }
        }
      }
    }
    return { waitMs: Math.max(0, Math.ceil(waitMs)), reason: waitMs > 0 ? reason : null, impossible: false };
  }

  /** Records a dispatch at the time it will actually be sent (now plus any wait). Returns a settlement handle. */
  reserve(provider: string, estimatedTokens: number, waitMs = 0): number {
    const id = this.nextId++;
    const live = this.prune(provider, this.now());
    live.push({ id, at: this.now() + waitMs, tokens: Math.max(0, estimatedTokens) });
    return id;
  }

  /** Replaces the estimate with the provider-reported total, or removes the reservation when nothing was sent. */
  settle(provider: string, id: number, actualTokens: number | null | "keep"): void {
    if (actualTokens === "keep") return;
    const live = this.events.get(provider) ?? [];
    const index = live.findIndex((event) => event.id === id);
    if (index < 0) return;
    if (actualTokens === null) live.splice(index, 1);
    else live[index]!.tokens = Math.max(0, actualTokens);
  }

  noteSuccess(provider: string): void {
    this.consecutiveLimits.set(provider, 0);
  }

  /** A 429 or overload response. Honors Retry-After; otherwise bounded exponential backoff. */
  noteRateLimited(provider: string, retryAfterMs: number | null): { blockMs: number; basis: "retry_after" | "backoff" } {
    const count = (this.consecutiveLimits.get(provider) ?? 0) + 1;
    this.consecutiveLimits.set(provider, count);
    const backoff = Math.min(MAX_BACKOFF_MS, this.retry.baseBackoffMs * 2 ** (count - 1));
    const blockMs = retryAfterMs !== null ? retryAfterMs : backoff;
    this.blockedUntil.set(provider, { until: this.now() + blockMs, reason: retryAfterMs !== null ? "retry_after" : "backoff" });
    return { blockMs, basis: retryAfterMs !== null ? "retry_after" : "backoff" };
  }

  get maxWaitMs(): number { return this.retry.maxWaitMs; }
  get maxAttempts(): number { return this.retry.maxAttempts; }
  get enabled(): boolean { return this.limits.size > 0 || this.retry.maxAttempts > 0; }

  snapshot(provider: string) {
    const at = this.now();
    const live = this.prune(provider, at);
    return { requestsInWindow: live.length, tokensInWindow: live.reduce((sum, event) => sum + event.tokens, 0),
      consecutiveLimits: this.consecutiveLimits.get(provider) ?? 0,
      blockedForMs: Math.max(0, (this.blockedUntil.get(provider)?.until ?? 0) - at) };
  }
}
