import { createHash } from "node:crypto";

export interface RateCard {
  model: string;
  source: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheMode: "none" | "read" | "write";
  ttlMs: number;
  outputTokens: number;
}

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export function parseRateCard(value: unknown): RateCard | null {
  if (!value || typeof value !== "object") return null;
  const r = value as RateCard;
  if (typeof r.model !== "string" || !/^[\w.-]+\/\S+$/.test(r.model)
    || typeof r.source !== "string" || !r.source.trim()
    || ![r.input, r.output, r.cacheRead, r.cacheWrite].every((x) => Number.isFinite(x) && x >= 0)
    || !["none", "read", "write"].includes(r.cacheMode)
    || !Number.isSafeInteger(r.ttlMs) || r.ttlMs < (r.cacheMode === "none" ? 0 : 1)
    || !Number.isSafeInteger(r.outputTokens) || r.outputTokens < 1) return null;
  return { model: r.model, source: r.source, input: r.input, output: r.output, cacheRead: r.cacheRead,
    cacheWrite: r.cacheWrite, cacheMode: r.cacheMode, ttlMs: r.ttlMs, outputTokens: r.outputTokens };
}

export function projectPrefix(messages: readonly unknown[]) {
  return messages.map((message) => {
    const text = JSON.stringify(message);
    return { hash: createHash("sha256").update(text).digest("hex"), tokens: Math.ceil(Buffer.byteLength(text) / 3) };
  });
}

type Prefix = ReturnType<typeof projectPrefix>;
export type CallIdentity = { model: string; thinking: string };
export type CacheObservation = { target: CallIdentity; prefix: Prefix; observedAt: number; reusableTokens: number };
export type CacheState = CacheObservation | "compaction" | "unobserved_call" | null;

export function priceTokens(tokens: Tokens, rates: RateCard) {
  const input = tokens.input * rates.input / 1e6;
  const output = tokens.output * rates.output / 1e6;
  const cacheRead = tokens.cacheRead * rates.cacheRead / 1e6;
  const cacheWrite = tokens.cacheWrite * rates.cacheWrite / 1e6;
  return { input, output, cacheRead, cacheWrite, totalUsd: input + output + cacheRead + cacheWrite };
}

export function estimateCall(
  target: CallIdentity, prefix: Prefix, cache: CacheState, rates: RateCard | undefined, now: number,
) {
  if (!rates || rates.model !== target.model || !parseRateCard(rates)) return null;
  const prefixTokens = prefix.reduce((sum, part) => sum + part.tokens, 0);
  let cacheAssumption: string;
  let cacheRead = 0;
  if (rates.cacheMode === "none") cacheAssumption = "cache_disabled";
  else if (!cache || typeof cache === "string") cacheAssumption = cache ?? "no_cache_observation";
  else if (cache.target.model !== target.model || cache.target.thinking !== target.thinking) cacheAssumption = "unknown_compatibility";
  else if (now < cache.observedAt || now - cache.observedAt >= rates.ttlMs) cacheAssumption = "cache_expired";
  else if (!cache.prefix.length || !cache.prefix.every((part, index) => part.hash === prefix[index]?.hash)) cacheAssumption = "prefix_changed";
  else {
    cacheRead = Math.min(cache.reusableTokens, prefixTokens);
    cacheAssumption = cacheRead > 0 ? "observed_prefix_reuse" : "no_observed_cache_tokens";
  }
  const cold = prefixTokens - cacheRead;
  const tokens = { input: rates.cacheMode === "write" ? 0 : cold, cacheRead,
    cacheWrite: rates.cacheMode === "write" ? cold : 0, output: rates.outputTokens };
  const modeledColdCostUsd = (prefixTokens * Math.max(rates.input, rates.cacheMode === "write" ? rates.cacheWrite : 0)
    + rates.outputTokens * rates.output) / 1e6;
  return { target, rateSource: rates.source, cacheAssumption, prefixTokens, tokens, cost: priceTokens(tokens, rates), modeledColdCostUsd };
}

export type CallEstimate = ReturnType<typeof estimateCall>;

export function compareCalls(stay: CallEstimate, proposed: CallEstimate, rates?: RateCard) {
  const lostReadTokens = stay && proposed ? Math.max(0, stay.tokens.cacheRead - proposed.tokens.cacheRead) : null;
  const cacheLossUsd = lostReadTokens !== null && rates && rates.cacheMode !== "none"
    ? lostReadTokens * Math.max(0, (rates.cacheMode === "write" ? rates.cacheWrite : rates.input) - rates.cacheRead) / 1e6
    : null;
  return { stay, proposed, lostReadTokens, cacheLossUsd,
    netSavingsUsd: stay && proposed ? stay.cost.totalUsd - proposed.cost.totalUsd : null };
}

export interface LatencyEstimate { estimatedMs: number; samples: number; method: "median_same_model_and_effort" }

export class LatencyHistory {
  private samples = new Map<string, number[]>();

  observe(target: CallIdentity, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    const key = JSON.stringify(target);
    this.samples.set(key, [...(this.samples.get(key) ?? []), ms].slice(-5));
  }

  estimate(target: CallIdentity): LatencyEstimate | null {
    const values = this.samples.get(JSON.stringify(target))?.slice().sort((a, b) => a - b);
    if (!values?.length) return null;
    const middle = Math.floor(values.length / 2);
    const estimatedMs = values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
    return { estimatedMs, samples: values.length, method: "median_same_model_and_effort" };
  }
}

export type ReportedUsage = Tokens & { cacheWrite1h?: number; cost?: { total: number; totalFromProvider?: boolean } };

export class TaskBudget {
  private providerUsd = 0;
  private estimatedUsd = 0;
  private unknownCalls = 0;
  private reservations = new Map<string, number>();
  private settledChildren = new Set<string>();
  private tokens: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  snapshot(ceilingUsd: number | null) {
    const knownAccountingUsd = this.providerUsd + this.estimatedUsd;
    const reservedUsd = [...this.reservations.values()].reduce((sum, amount) => sum + amount, 0);
    return { ceilingUsd, knownAccountingUsd, providerReportedUsd: this.providerUsd, rateCardEstimatedUsd: this.estimatedUsd,
      unknownCalls: this.unknownCalls, reservedUsd,
      remainingUsd: ceilingUsd === null || this.unknownCalls ? null : ceilingUsd - knownAccountingUsd - reservedUsd,
      tokens: { ...this.tokens } };
  }

  reserveChild(id: string, upperBoundUsd: number, ceilingUsd: number): boolean {
    const remaining = this.snapshot(ceilingUsd).remainingUsd;
    if (this.reservations.has(id) || this.settledChildren.has(id) || remaining === null
      || !Number.isFinite(remaining) || !Number.isFinite(upperBoundUsd) || upperBoundUsd < 0 || upperBoundUsd > remaining) return false;
    this.reservations.set(id, upperBoundUsd);
    return true;
  }

  reconcileChild(id: string, usage: ReportedUsage | null, rates: RateCard, attempted: boolean) {
    if (!this.reservations.delete(id)) return null;
    this.settledChildren.add(id);
    return attempted ? this.reconcile(usage, rates) : null;
  }

  reconcile(usage: ReportedUsage | null, rates?: RateCard) {
    const tokens = usage && [usage.input, usage.output, usage.cacheRead, usage.cacheWrite]
      .every((count) => Number.isSafeInteger(count) && count >= 0) ? usage : null;
    if (tokens) {
      this.tokens.input += tokens.input;
      this.tokens.output += tokens.output;
      this.tokens.cacheRead += tokens.cacheRead;
      this.tokens.cacheWrite += tokens.cacheWrite;
    }
    if (tokens?.cost?.totalFromProvider === true && Number.isFinite(tokens.cost.total) && tokens.cost.total >= 0) {
      this.providerUsd += tokens.cost.total;
      return { source: "provider_reported", costUsd: tokens.cost.total } as const;
    }
    if (tokens && rates && parseRateCard(rates) && !tokens.cacheWrite1h) {
      const costUsd = priceTokens(tokens, rates).totalUsd;
      this.estimatedUsd += costUsd;
      return { source: "operator_rate_card_estimate", costUsd } as const;
    }
    this.unknownCalls += 1;
    return { source: "unknown", costUsd: null } as const;
  }
}

export type BudgetSnapshot = ReturnType<TaskBudget["snapshot"]>;
