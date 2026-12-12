import { createHash } from "node:crypto";

export const THINKING_LEVEL_KEYS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevelKey = (typeof THINKING_LEVEL_KEYS)[number];
export type OutputTokenBasis = "rate_card_thinking_level_estimate" | "rate_card_default_output_tokens" | "observed_mean_output_tokens";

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
  /** Price of the 1-hour cache-write subset, when the provider reports that split (for example Anthropic). */
  cacheWrite1h?: number;
  /** Implicit-cache providers cache only prompts of at least this many tokens, in multiples of cacheGranularity. */
  cacheMinTokens?: number;
  cacheGranularity?: number;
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
    || (r.upperOutput !== undefined && (!Number.isFinite(r.upperOutput) || r.upperOutput < r.output))
    || (r.cacheWrite1h !== undefined && (!Number.isFinite(r.cacheWrite1h) || r.cacheWrite1h < 0))
    || (r.cacheMinTokens !== undefined && (!Number.isSafeInteger(r.cacheMinTokens) || r.cacheMinTokens < 0))
    || (r.cacheGranularity !== undefined && (!Number.isSafeInteger(r.cacheGranularity) || r.cacheGranularity < 1))) return null;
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
    billingBasis: r.billingBasis, upperInput: r.upperInput, upperOutput: r.upperOutput,
    ...(r.cacheWrite1h !== undefined ? { cacheWrite1h: r.cacheWrite1h } : {}),
    ...(r.cacheMinTokens !== undefined ? { cacheMinTokens: r.cacheMinTokens } : {}),
    ...(r.cacheGranularity !== undefined ? { cacheGranularity: r.cacheGranularity } : {}) };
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

/** True when usage reports a 1-hour cache-write split this rate card cannot price. */
export function unpricedCacheSplit(tokens: Tokens & { cacheWrite1h?: number }, rates: RateCard): boolean {
  return Boolean(tokens.cacheWrite1h) && (rates.cacheWrite1h === undefined || tokens.cacheWrite1h! > tokens.cacheWrite);
}

export function priceTokens(tokens: Tokens & { cacheWrite1h?: number }, rates: RateCard) {
  const input = tokens.input * rates.input / 1e6;
  const output = tokens.output * rates.output / 1e6;
  const cacheRead = tokens.cacheRead * rates.cacheRead / 1e6;
  const longWrite = rates.cacheWrite1h !== undefined && tokens.cacheWrite1h ? Math.min(tokens.cacheWrite1h, tokens.cacheWrite) : 0;
  const cacheWrite = ((tokens.cacheWrite - longWrite) * rates.cacheWrite + longWrite * (rates.cacheWrite1h ?? 0)) / 1e6;
  return { input, output, cacheRead, cacheWrite, totalUsd: input + output + cacheRead + cacheWrite };
}

/** Learned corrections for one target. Absent fields leave the rate-card behavior unchanged. */
export interface EstimateModel {
  /** Actual tokens per projected token. Scales the economics estimate, never the budget bound. */
  tokenRatio?: number;
  /** Probability that a candidate prefix reuse is actually served from the provider cache, 0..1. */
  reuseConfidence?: number;
  expectedOutputTokens?: number | null;
}

export function estimateCall(
  target: CallIdentity, prefix: Prefix, cache: CacheState, rates: RateCard | undefined, now: number,
  learned?: EstimateModel,
) {
  if (!rates || rates.model !== target.model || !parseRateCard(rates)) return null;
  const projectedTokens = prefix.reduce((sum, part) => sum + part.tokens, 0);
  const prefixTokens = learned?.tokenRatio ? Math.max(1, Math.ceil(projectedTokens * learned.tokenRatio)) : projectedTokens;
  let cacheCandidateTokens = 0;
  let cacheAssumption: string;
  let cacheRead = 0;
  if (rates.cacheMode === "none") cacheAssumption = "cache_disabled";
  else if (!cache || typeof cache === "string") cacheAssumption = cache ?? "no_cache_observation";
  else if (cache.target.model !== target.model || cache.target.thinking !== target.thinking) cacheAssumption = "unknown_compatibility";
  else if (now < cache.observedAt || now - cache.observedAt >= rates.ttlMs) cacheAssumption = "cache_expired";
  else if (!cache.prefix.length || !cache.prefix.every((part, index) => part.hash === prefix[index]?.hash)) cacheAssumption = "prefix_changed";
  else {
    let candidate = Math.min(cache.reusableTokens, prefixTokens);
    if (rates.cacheGranularity) candidate -= candidate % rates.cacheGranularity;
    if (rates.cacheMinTokens && candidate < rates.cacheMinTokens) candidate = 0;
    cacheCandidateTokens = candidate;
    const confidence = learned?.reuseConfidence ?? 1;
    // Repeated misses mean this provider is not serving the cache for this workload: stop crediting reuse.
    const reliable = confidence >= MIN_REUSE_CONFIDENCE;
    cacheRead = reliable ? Math.floor(candidate * confidence) : 0;
    cacheAssumption = candidate === 0 ? "no_observed_cache_tokens"
      : !reliable ? "observed_cache_misses"
        : confidence < 1 ? "observed_prefix_reuse_weighted" : "observed_prefix_reuse";
  }
  const mappedOutputTokens = rates.outputTokensByThinking && Object.hasOwn(rates.outputTokensByThinking, target.thinking)
    ? rates.outputTokensByThinking[target.thinking as ThinkingLevelKey]
    : undefined;
  const observedOutput = typeof learned?.expectedOutputTokens === "number" && learned.expectedOutputTokens > 0
    ? Math.round(learned.expectedOutputTokens) : undefined;
  const expectedOutputTokens = observedOutput ?? mappedOutputTokens ?? rates.outputTokens;
  const outputTokenBasis: OutputTokenBasis = observedOutput !== undefined
    ? "observed_mean_output_tokens"
    : mappedOutputTokens !== undefined
      ? "rate_card_thinking_level_estimate"
      : "rate_card_default_output_tokens";
  const cold = prefixTokens - cacheRead;
  const tokens = { input: rates.cacheMode === "write" ? 0 : cold, cacheRead,
    cacheWrite: rates.cacheMode === "write" ? cold : 0, output: expectedOutputTokens };
  // Keep budget admission conservative and separate from effort-specific expected output estimates.
  const conservativeOutputTokens = Math.max(rates.outputTokens, mappedOutputTokens ?? 0);
  const modeledColdCostUsd = (projectedTokens * Math.max(rates.input, rates.cacheMode === "write" ? rates.cacheWrite : 0)
    + conservativeOutputTokens * (rates.upperOutput ?? rates.output)) / 1e6;
  return { target, rateSource: rates.source, cacheAssumption, outputTokenBasis,
    budgetAdmissionBasis: "conservative_cold_upper_bound" as const,
    prefixTokens, projectedTokens, cacheCandidateTokens, tokens, cost: priceTokens(tokens, rates), modeledColdCostUsd };
}

export type CallEstimate = ReturnType<typeof estimateCall>;

export const MAX_FORECAST_HORIZON = 4;
/** Below this observed hit rate a predicted cache reuse is not credited at all. */
export const MIN_REUSE_CONFIDENCE = 0.4;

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
  private rejectedCalls = 0;
  private unverifiedCalls = 0;
  private unverifiedBoundUsd = 0;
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

  /**
   * Settles a request that was rejected before any generation (for example HTTP 429). Nothing was billed,
   * so the ledger records zero cost and no unknown call.
   */
  settleRejected(id: string) {
    if (!this.pendingRequests.delete(id)) return null;
    this.settledRequests.add(id);
    this.rejectedCalls++;
    this.checkpoint();
    return { source: "rejected_before_generation", costUsd: 0 } as const;
  }

  /**
   * Settles an overloaded request (5xx) that returned no usage and no content. Whether it was billed is not known, so
   * the upper estimate the call was admitted at is held against the ceiling for the rest of the task. It is never
   * counted as spend or tokens, and the task's accounting is reported as incomplete. The amount is an estimate (input
   * projection with a safety factor, requested output cap, upper rates), not a limit the provider guarantees.
   */
  settleUnverified(id: string, boundUsd: number) {
    if (!Number.isFinite(boundUsd) || boundUsd < 0 || !this.pendingRequests.delete(id)) return null;
    this.settledRequests.add(id);
    this.unverifiedCalls++;
    this.unverifiedBoundUsd += boundUsd;
    this.checkpoint();
    return { source: "unverified_bounded", costUsd: null, boundUsd } as const;
  }

  /** The child counterpart of `settleUnverified`: the reservation becomes a held bound. */
  settleChildUnverified(id: string) {
    const boundUsd = this.reservations.get(id);
    if (boundUsd === undefined) return null;
    this.reservations.delete(id);
    this.settledChildren.add(id);
    this.unverifiedCalls++;
    this.unverifiedBoundUsd += boundUsd;
    this.checkpoint();
    return { source: "unverified_bounded", costUsd: null, boundUsd } as const;
  }

  /** A child request the provider rejected before generating: release the reservation at zero cost, no unknown call. */
  settleChildRejected(id: string) {
    if (!this.reservations.delete(id)) return null;
    this.settledChildren.add(id);
    this.rejectedCalls++;
    this.checkpoint();
    return { source: "rejected_before_generation", costUsd: 0 } as const;
  }

  snapshot(ceilingUsd: number | null, reference = false) {
    const knownAccountingUsd = this.providerUsd + this.estimatedUsd;
    const spentUsd = reference ? this.referenceUsd : knownAccountingUsd;
    const reservedUsd = [...this.reservations.values()].reduce((sum, amount) => sum + amount, 0);
    return { ceilingUsd, knownAccountingUsd, providerReportedUsd: this.providerUsd, rateCardEstimatedUsd: this.estimatedUsd,
      referenceEstimatedUsd: this.referenceUsd,
      unknownCalls: this.unknownCalls, rejectedCalls: this.rejectedCalls, unverifiedCalls: this.unverifiedCalls,
      unverifiedBoundUsd: this.unverifiedBoundUsd, reservedUsd, pendingCalls: this.pendingRequests.size, journalFailed: this.journalFailed,
      remainingUsd: ceilingUsd === null || this.unknownCalls || this.pendingRequests.size || this.journalFailed
        ? null : ceilingUsd - spentUsd - reservedUsd - this.unverifiedBoundUsd,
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
      if (!tokens || !parseRateCard(rates) || unpricedCacheSplit(tokens, rates) || (rates.cacheWrite === 0 && tokens.cacheWrite > 0)) {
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
    if (tokens && rates && parseRateCard(rates) && !unpricedCacheSplit(tokens, rates)) {
      const costUsd = priceTokens(tokens, rates).totalUsd;
      this.estimatedUsd += costUsd;
      return this.conclude({ source: "operator_rate_card_estimate", costUsd } as const, uncertain);
    }
    return this.conclude({ source: "unknown", costUsd: null } as const, true);
  }
}

export type BudgetSnapshot = ReturnType<TaskBudget["snapshot"]>;


const MIN_TOKEN_RATIO = 0.25;
const MAX_TOKEN_RATIO = 1.5;
const OUTPUT_HISTORY = 8;

/**
 * Learns, per target, how the byte-based prompt projection relates to reported tokens, how many output tokens
 * calls really produce, and how often a predicted cache reuse is actually served. Estimates stay labeled as
 * estimates; budget admission keeps using the unscaled conservative bound.
 */
export class CallCalibration {
  private ratios = new Map<string, number>();
  private overallRatio: number | null = null;
  private outputs = new Map<string, number[]>();
  private reuse = new Map<string, { hits: number; trials: number }>();

  private readonly reusePrior: number;
  private readonly reusePriorWeight: number;

  constructor(reusePrior = 0.5, reusePriorWeight = 2) {
    this.reusePrior = reusePrior;
    this.reusePriorWeight = reusePriorWeight;
  }

  observeInput(model: string, projectedTokens: number, actualInputTokens: number): void {
    if (!(projectedTokens > 0) || !(actualInputTokens > 0)) return;
    const ratio = Math.min(MAX_TOKEN_RATIO, Math.max(MIN_TOKEN_RATIO, actualInputTokens / projectedTokens));
    const previous = this.ratios.get(model);
    this.ratios.set(model, previous === undefined ? ratio : previous * 0.5 + ratio * 0.5);
    this.overallRatio = this.overallRatio === null ? ratio : this.overallRatio * 0.7 + ratio * 0.3;
  }

  /** Observed actual/projected ratio for the model, else the cross-model ratio, else undefined (no scaling). */
  tokenRatio(model: string): number | undefined {
    return this.ratios.get(model) ?? this.overallRatio ?? undefined;
  }

  /** Largest ratio ever observed above 1, used to widen budget reservations when the projection under-counts. */
  underestimateRatio(model: string): number {
    return Math.max(1, this.ratios.get(model) ?? 1);
  }

  observeOutput(target: CallIdentity, tokens: number): void {
    if (!Number.isFinite(tokens) || tokens < 0) return;
    const key = JSON.stringify(target);
    this.outputs.set(key, [...(this.outputs.get(key) ?? []), tokens].slice(-OUTPUT_HISTORY));
  }

  /** Mean of recent outputs shrunk toward the rate-card prior, so one sample cannot dominate. */
  expectedOutput(target: CallIdentity, prior: number): number | null {
    // A target with no samples borrows the pooled mean of every observed target, so comparing an observed model
    // with an unobserved one does not favor whichever happens to have data.
    const own = this.outputs.get(JSON.stringify(target));
    const values = own?.length ? own : [...this.outputs.values()].flat();
    if (!values.length) return null;
    return (prior + values.reduce((sum, value) => sum + value, 0)) / (values.length + 1);
  }

  observeReuse(model: string, predictedCandidateTokens: number, actualCacheRead: number): void {
    if (!(predictedCandidateTokens > 0)) return;
    const entry = this.reuse.get(model) ?? { hits: 0, trials: 0 };
    entry.hits += Math.min(1, Math.max(0, actualCacheRead / predictedCandidateTokens));
    entry.trials += 1;
    this.reuse.set(model, entry);
  }

  reuseConfidence(model: string): number {
    const entry = this.reuse.get(model) ?? { hits: 0, trials: 0 };
    return (entry.hits + this.reusePrior * this.reusePriorWeight) / (entry.trials + this.reusePriorWeight);
  }

  learned(target: CallIdentity, outputPrior: number): EstimateModel {
    return { tokenRatio: this.tokenRatio(target.model), reuseConfidence: this.reuseConfidence(target.model),
      expectedOutputTokens: this.expectedOutput(target, outputPrior) };
  }
}
