import { createHash } from "node:crypto";

export const THINKING_LEVEL_KEYS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevelKey = (typeof THINKING_LEVEL_KEYS)[number];
export type OutputTokenBasis = "rate_card_thinking_level_estimate" | "rate_card_default_output_tokens";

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
  outputTokensByThinking?: Partial<Record<ThinkingLevelKey, number>>;
  billingBasis?: "operator_verified_usd" | "published_reference_usd";
  upperInput?: number;
  upperOutput?: number;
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
    || !Number.isSafeInteger(r.outputTokens) || r.outputTokens < 1
    || (r.billingBasis !== undefined && r.billingBasis !== "operator_verified_usd" && r.billingBasis !== "published_reference_usd")
    || (r.upperInput !== undefined && (!Number.isFinite(r.upperInput) || r.upperInput < Math.max(r.input, r.cacheRead, r.cacheWrite)))
    || (r.upperOutput !== undefined && (!Number.isFinite(r.upperOutput) || r.upperOutput < r.output))) return null;
  let outputTokensByThinking: Partial<Record<ThinkingLevelKey, number>> | undefined;
  if (r.outputTokensByThinking !== undefined) {
    if (typeof r.outputTokensByThinking !== "object" || r.outputTokensByThinking === null || Array.isArray(r.outputTokensByThinking)) {
      return null;
    }
    outputTokensByThinking = {};
    for (const [level, count] of Object.entries(r.outputTokensByThinking)) {
      if (!THINKING_LEVEL_KEYS.includes(level as ThinkingLevelKey) || !Number.isSafeInteger(count) || (count as number) < 1) {
        return null;
      }
      outputTokensByThinking[level as ThinkingLevelKey] = count;
    }
  }
  return { model: r.model, source: r.source, input: r.input, output: r.output, cacheRead: r.cacheRead,
    cacheWrite: r.cacheWrite, cacheMode: r.cacheMode, ttlMs: r.ttlMs, outputTokens: r.outputTokens,
    ...(outputTokensByThinking !== undefined ? { outputTokensByThinking } : {}),
    billingBasis: r.billingBasis, upperInput: r.upperInput, upperOutput: r.upperOutput };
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
  const mappedOutputTokens = rates.outputTokensByThinking && Object.hasOwn(rates.outputTokensByThinking, target.thinking)
    ? rates.outputTokensByThinking[target.thinking as ThinkingLevelKey]
    : undefined;
  const expectedOutputTokens = mappedOutputTokens ?? rates.outputTokens;
  const outputTokenBasis: OutputTokenBasis = mappedOutputTokens !== undefined
    ? "rate_card_thinking_level_estimate"
    : "rate_card_default_output_tokens";
  const cold = prefixTokens - cacheRead;
  const tokens = { input: rates.cacheMode === "write" ? 0 : cold, cacheRead,
    cacheWrite: rates.cacheMode === "write" ? cold : 0, output: expectedOutputTokens };
  // Keep budget admission conservative and separate from effort-specific expected output estimates.
  const conservativeOutputTokens = Math.max(rates.outputTokens, expectedOutputTokens);
  const modeledColdCostUsd = (prefixTokens * Math.max(rates.input, rates.cacheMode === "write" ? rates.cacheWrite : 0)
    + conservativeOutputTokens * (rates.upperOutput ?? rates.output)) / 1e6;
  return { target, rateSource: rates.source, cacheAssumption, outputTokenBasis,
    budgetAdmissionBasis: "conservative_cold_upper_bound" as const,
    prefixTokens, tokens, cost: priceTokens(tokens, rates), modeledColdCostUsd };
}

export type CallEstimate = ReturnType<typeof estimateCall>;

export const MAX_FORECAST_HORIZON = 4;

export interface TaskHorizonInput {
  remainingTurns?: number | null;
  observedCalls?: number;
  observedRetries?: number;
}

export interface HorizonForecast {
  maxForecastTurns: number;
  observedRemainingTurns: number | null;
  horizonCalls: number;
  stayCostUsd: number;
  proposedCostUsd: number;
  netSavingsUsd: number;
  breakEvenCalls: number | null;
  retryOverheadMultiplier: number;
  assumptions: string[];
  uncertainty: string;
}

export function forecastHorizon(
  stay: CallEstimate,
  stayRates: RateCard | undefined,
  proposed: CallEstimate,
  proposedRates: RateCard | undefined,
  horizon?: TaskHorizonInput,
): HorizonForecast | null {
  if (!stay || !proposed || !stayRates || !proposedRates) return null;
  const rawRemaining = horizon?.remainingTurns ?? null;
  const horizonCalls = typeof rawRemaining === "number" && Number.isSafeInteger(rawRemaining) && rawRemaining >= 1
    ? Math.min(MAX_FORECAST_HORIZON, rawRemaining)
    : 1;
  const observedCalls = Math.max(0, horizon?.observedCalls ?? 0);
  const observedRetries = Math.max(0, horizon?.observedRetries ?? 0);
  const retryOverheadMultiplier = observedCalls > 0 && observedRetries > 0
    ? Number((1 + Math.min(0.5, observedRetries / Math.max(2, observedCalls))).toFixed(4))
    : 1;
  const warmStepCost = (estimate: NonNullable<CallEstimate>, rates: RateCard) => {
    const warmInputRate = rates.cacheMode === "none" ? rates.input : rates.cacheRead;
    return (estimate.prefixTokens * warmInputRate + estimate.tokens.output * rates.output) / 1e6;
  };
  let stayCostUsd = 0;
  let proposedCostUsd = 0;
  let breakEvenCalls: number | null = null;
  for (let step = 1; step <= horizonCalls; step++) {
    const stayStep = (step === 1 ? stay.cost.totalUsd : warmStepCost(stay, stayRates)) * retryOverheadMultiplier;
    const proposedStep = (step === 1 ? proposed.cost.totalUsd : warmStepCost(proposed, proposedRates)) * retryOverheadMultiplier;
    stayCostUsd += stayStep;
    proposedCostUsd += proposedStep;
    if (breakEvenCalls === null && stayCostUsd - proposedCostUsd > 0) {
      breakEvenCalls = step;
    }
  }
  const assumptions = [
    `bounded_horizon_max_${MAX_FORECAST_HORIZON}_calls`,
    "constant_prefix_size_across_horizon",
    stay.outputTokenBasis === "rate_card_thinking_level_estimate"
    || proposed.outputTokenBasis === "rate_card_thinking_level_estimate"
      ? "effort_specific_output_estimates" : "rate_card_default_output_tokens",
  ];
  if (stayRates.cacheMode !== "none" || proposedRates.cacheMode !== "none") {
    assumptions.push("warm_cache_assumed_within_ttl");
  }
  if (retryOverheadMultiplier > 1) {
    assumptions.push("observed_retry_overhead_applied");
  }
  return {
    maxForecastTurns: MAX_FORECAST_HORIZON,
    observedRemainingTurns: rawRemaining,
    horizonCalls,
    stayCostUsd,
    proposedCostUsd,
    netSavingsUsd: stayCostUsd - proposedCostUsd,
    breakEvenCalls,
    retryOverheadMultiplier,
    assumptions,
    uncertainty: "non_binding_forecast_separate_from_conservative_budget_admission",
  };
}

export function compareCalls(
  stay: CallEstimate,
  proposed: CallEstimate,
  rates?: RateCard,
  stayRates?: RateCard,
  horizon?: TaskHorizonInput,
) {
  const lostReadTokens = stay && proposed ? Math.max(0, stay.tokens.cacheRead - proposed.tokens.cacheRead) : null;
  const cacheLossUsd = lostReadTokens !== null && rates && rates.cacheMode !== "none"
    ? lostReadTokens * Math.max(0, (rates.cacheMode === "write" ? rates.cacheWrite : rates.input) - rates.cacheRead) / 1e6
    : null;
  const horizonForecast = horizon ? forecastHorizon(stay, stayRates, proposed, rates, horizon) : null;
  return {
    stay, proposed, lostReadTokens, cacheLossUsd,
    netSavingsUsd: stay && proposed ? stay.cost.totalUsd - proposed.cost.totalUsd : null,
    ...(horizonForecast ? { horizon: horizonForecast } : {}),
  };
}

export interface LatencyEstimate { estimatedMs: number; samples: number; method: "median_same_model_and_effort" | "operator_measured" }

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

export interface LedgerCheckpoint {
  budget: BudgetSnapshot;
  pendingRequestIds: string[];
  reservations: { subtaskId: string; usd: number }[];
}

export class TaskBudget {
  private providerUsd = 0;
  private estimatedUsd = 0;
  private referenceUsd = 0;
  private unknownCalls = 0;
  private reservations = new Map<string, number>();
  private settledChildren = new Set<string>();
  private pendingRequests = new Set<string>();
  private settledRequests = new Set<string>();
  private journalFailed = false;
  private journal?: (checkpoint: LedgerCheckpoint) => void;
  private tokens: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  constructor(journal?: (checkpoint: LedgerCheckpoint) => void) {
    this.journal = journal;
    this.checkpoint();
  }

  private checkpoint(): void {
    if (!this.journal || this.journalFailed) return;
    try {
      this.journal({ budget: this.snapshot(null), pendingRequestIds: [...this.pendingRequests],
        reservations: [...this.reservations].map(([subtaskId, usd]) => ({ subtaskId, usd })) });
    } catch {
      this.journalFailed = true;
    }
  }

  beginRequest(id: string): boolean {
    if (this.settledRequests.has(id)) return false;
    this.pendingRequests.add(id);
    this.checkpoint();
    if (!this.journalFailed) return true;
    this.pendingRequests.delete(id);
    return false;
  }

  settleRequest(id: string, usage: ReportedUsage | null, rates?: RateCard, uncertain = false) {
    if (!this.pendingRequests.delete(id)) return null;
    this.settledRequests.add(id);
    return this.reconcile(usage, rates, uncertain);
  }

  snapshot(ceilingUsd: number | null, reference = false) {
    const knownAccountingUsd = this.providerUsd + this.estimatedUsd;
    const spentUsd = reference ? this.referenceUsd : knownAccountingUsd;
    const reservedUsd = [...this.reservations.values()].reduce((sum, amount) => sum + amount, 0);
    return { ceilingUsd, knownAccountingUsd, providerReportedUsd: this.providerUsd, rateCardEstimatedUsd: this.estimatedUsd,
      referenceEstimatedUsd: this.referenceUsd,
      unknownCalls: this.unknownCalls, reservedUsd, pendingCalls: this.pendingRequests.size, journalFailed: this.journalFailed,
      remainingUsd: ceilingUsd === null || this.unknownCalls || this.pendingRequests.size || this.journalFailed
        ? null : ceilingUsd - spentUsd - reservedUsd,
      tokens: { ...this.tokens } };
  }

  reserveChild(id: string, upperBoundUsd: number, ceilingUsd: number, reference = false): boolean {
    const remaining = this.snapshot(ceilingUsd, reference).remainingUsd;
    if (this.reservations.has(id) || this.settledChildren.has(id) || remaining === null
      || !Number.isFinite(remaining) || !Number.isFinite(upperBoundUsd) || upperBoundUsd < 0 || upperBoundUsd > remaining) return false;
    this.reservations.set(id, upperBoundUsd);
    this.checkpoint();
    if (this.journalFailed) {
      this.reservations.delete(id);
      return false;
    }
    return true;
  }

  reconcileChild(id: string, usage: ReportedUsage | null, rates: RateCard, attempted: boolean, uncertain = false) {
    if (!this.reservations.delete(id)) return null;
    this.settledChildren.add(id);
    if (attempted) return this.reconcile(usage, rates, uncertain);
    this.checkpoint();
    return null;
  }

  private conclude<T>(result: T, uncertain: boolean): T {
    if (uncertain) this.unknownCalls++;
    this.checkpoint();
    return result;
  }

  reconcile(usage: ReportedUsage | null, rates?: RateCard, uncertain = false) {
    const tokens = usage && [usage.input, usage.output, usage.cacheRead, usage.cacheWrite]
      .every((count) => Number.isSafeInteger(count) && count >= 0) ? usage : null;
    if (tokens) {
      this.tokens.input += tokens.input;
      this.tokens.output += tokens.output;
      this.tokens.cacheRead += tokens.cacheRead;
      this.tokens.cacheWrite += tokens.cacheWrite;
    }
    const reportedUsd = tokens?.cost?.totalFromProvider === true && Number.isFinite(tokens.cost.total) && tokens.cost.total >= 0
      ? tokens.cost.total : null;
    if (rates?.billingBasis === "published_reference_usd") {
      if (reportedUsd !== null) this.providerUsd += reportedUsd;
      if (!tokens || !parseRateCard(rates) || tokens.cacheWrite1h || (rates.cacheWrite === 0 && tokens.cacheWrite > 0)) {
        return this.conclude({ source: "unknown", costUsd: null } as const, true);
      }
      const costUsd = priceTokens(tokens, rates).totalUsd;
      this.referenceUsd += costUsd;
      return this.conclude({ source: "published_reference_estimate", costUsd } as const, uncertain);
    }
    if (reportedUsd !== null) {
      this.providerUsd += reportedUsd;
      return this.conclude({ source: "provider_reported", costUsd: reportedUsd } as const, uncertain);
    }
    if (tokens && rates && parseRateCard(rates) && !tokens.cacheWrite1h) {
      const costUsd = priceTokens(tokens, rates).totalUsd;
      this.estimatedUsd += costUsd;
      return this.conclude({ source: "operator_rate_card_estimate", costUsd } as const, uncertain);
    }
    return this.conclude({ source: "unknown", costUsd: null } as const, true);
  }
}

export type BudgetSnapshot = ReturnType<TaskBudget["snapshot"]>;
