import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { Recommendation, RoutingContext, Tier } from "./engines.ts";
import { parseRateCard, type BudgetSnapshot, type LatencyEstimate, type RateCard, type compareCalls } from "./cost.ts";
import type { ProviderHistoryCompatibility } from "./provider-history.ts";
import { classifyScope, validPath, type ScopeTracker } from "./scope.ts";
import { validRateLimit, type PacingAssessment, type RateLimitConfig, type RetryConfig } from "./pacing.ts";

const levels: readonly ModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const tierRank: Record<Tier, number> = { economy: 0, frontier: 1 };

export interface PolicyModel {
  provider: string;
  id: string;
  tier: Tier;
}

export interface ClassifierPolicyConfig {
  provider?: string;
  id?: string;
  strict?: boolean;
  timeoutMs?: number;
  allowUnknownScope?: boolean;
  allowSensitiveScope?: boolean;
  rateCard?: RateCard;
}

/** How much budget one call must reserve. Defaults reproduce the full-context-window bound. */
export interface ReservationConfig {
  /** Multiplier on the projected prompt size, covering projection error. Capped by the context window. */
  inputSafetyMultiplier: number;
  /** When set, the router enforces this output cap on outgoing requests and reserves only this much output. */
  maxOutputTokens: number | null;
}

export interface PolicyConfig {
  version: string;
  models: PolicyModel[];
  minimumTier: Tier;
  sensitive: { pathPrefixes: string[]; minimumTier: Tier; minimumThinking: ModelThinkingLevel };
  allowModelSwitches: boolean;
  taskCostCeilingUsd: number | null;
  referenceCostCeilingUsd: number | null;
  latencyTargetMs: number | null;
  rateCards: RateCard[];
  latencyBaselines: (ModelRef & { thinkingLevel: ModelThinkingLevel; estimatedMs: number; samples: number })[];
  classifier?: ClassifierPolicyConfig;
  rateLimits?: RateLimitConfig[];
  retry?: RetryConfig;
  reservation?: ReservationConfig;
}

export interface PreDispatchEvidence {
  economics: ReturnType<typeof compareCalls>;
  budget: BudgetSnapshot;
  latency: LatencyEstimate | null;
  compatibility?: ProviderHistoryCompatibility;
  pacing?: PacingAssessment;
}

type ModelRef = Pick<PolicyModel, "provider" | "id">;
export type PolicyConfigState =
  | { config: PolicyConfig; error?: never }
  | { config?: never; error: "policy_missing" | "policy_invalid" };

export interface PolicyInput {
  configState: PolicyConfigState;
  recommendation: Recommendation | null;
  reason: RoutingContext["reason"];
  previousModel: ModelRef | null;
  previousThinkingLevel?: ModelThinkingLevel | null;
  /** Complete workspace-relative scope supplied by a trusted caller. Null means unknown. */
  trustedPaths: readonly string[] | null;
  tools: RoutingContext["tools"];
  availableModels: readonly (ModelRef & { thinkingLevels: readonly ModelThinkingLevel[] })[];
  observedScope?: ReturnType<ScopeTracker["snapshot"]>;
  resolvedCodingScope?: boolean;
  frontierEscalated?: boolean;
  benchmarkPin?: { model: ModelRef; thinkingLevel: ModelThinkingLevel };
  /** Set by /route off in a coding task. Only this model may run, and every floor and the cost ceiling still apply to it. */
  operatorPin?: { model: ModelRef; thinkingLevel: ModelThinkingLevel };
  assess?: (model: PolicyModel, thinkingLevel: ModelThinkingLevel) => PreDispatchEvidence;
  enforce?: { journalEnabled: boolean; boundedTransport: boolean; referenceProbe?: boolean; referenceCoding?: boolean; codingTask?: boolean };
}

export interface PolicyDecision {
  mode: "shadow" | "active";
  dispatchReady: boolean;
  policyVersion: string | null;
  status: "approved" | "overridden" | "blocked";
  recommendation: Recommendation | null;
  approved: { model: PolicyModel; thinkingLevel: ModelThinkingLevel } | null;
  rules: string[];
  explanation: string;
  evidence: {
    scope: "ordinary" | "sensitive" | "unknown";
    minimumTier: Tier | null;
    minimumThinking: ModelThinkingLevel | null;
    previousModel: ModelRef | null;
    previousThinkingLevel: ModelThinkingLevel | null;
    tools: RoutingContext["tools"];
    scopeObservations: PolicyInput["observedScope"] | null;
    preDispatch: {
      model: string;
      thinkingLevel?: ModelThinkingLevel;
      assessment: PreDispatchEvidence | null;
      rejectedBy: string[];
      compatibility?: ProviderHistoryCompatibility;
    }[];
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTier(value: unknown): value is Tier {
  return value === "economy" || value === "frontier";
}

function isThinking(value: unknown): value is ModelThinkingLevel {
  return levels.includes(value as ModelThinkingLevel);
}

function validLimit(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isFinite(value) && value > 0);
}

function modelKey(model: ModelRef): string {
  return `${model.provider}/${model.id}`;
}

export function parsePolicy(value: unknown): PolicyConfigState {
  if (!record(value) || typeof value.version !== "string" || !/^\d+\.\d+\.\d+$/.test(value.version)
    || !isTier(value.minimumTier) || typeof value.allowModelSwitches !== "boolean"
    || !validLimit(value.taskCostCeilingUsd) || !validLimit(value.latencyTargetMs)
    || (value.referenceCostCeilingUsd !== undefined && !validLimit(value.referenceCostCeilingUsd))
    || !record(value.sensitive) || !isTier(value.sensitive.minimumTier) || !isThinking(value.sensitive.minimumThinking)
    || !Array.isArray(value.sensitive.pathPrefixes) || !value.sensitive.pathPrefixes.length
    || !value.sensitive.pathPrefixes.every(validPath) || !Array.isArray(value.models)) {
    return { error: "policy_invalid" };
  }
  const models: PolicyModel[] = [];
  const ids = new Set<string>();
  for (const candidate of value.models) {
    if (!record(candidate) || typeof candidate.provider !== "string" || !/^[\w.-]+$/.test(candidate.provider)
      || typeof candidate.id !== "string" || !/^\S+$/.test(candidate.id) || !isTier(candidate.tier)) {
      return { error: "policy_invalid" };
    }
    const model = { provider: candidate.provider, id: candidate.id, tier: candidate.tier };
    const id = modelKey(model);
    if (ids.has(id)) return { error: "policy_invalid" };
    ids.add(id);
    models.push(model);
  }
  const rateCards: RateCard[] = [];
  const priced = new Set<string>();
  const rawCards = value.rateCards === undefined ? [] : value.rateCards;
  if (!Array.isArray(rawCards)) return { error: "policy_invalid" };
  for (const raw of rawCards) {
    const card = parseRateCard(raw);
    if (!card || priced.has(card.model)) return { error: "policy_invalid" };
    priced.add(card.model);
    rateCards.push(card);
  }
  const latencyBaselines: PolicyConfig["latencyBaselines"] = [];
  const measured = new Set<string>();
  const rawBaselines = value.latencyBaselines === undefined ? [] : value.latencyBaselines;
  if (!Array.isArray(rawBaselines)) return { error: "policy_invalid" };
  for (const item of rawBaselines) {
    if (!record(item) || typeof item.provider !== "string" || typeof item.id !== "string"
      || !ids.has(modelKey({ provider: item.provider, id: item.id })) || !isThinking(item.thinkingLevel)
      || typeof item.estimatedMs !== "number" || !Number.isFinite(item.estimatedMs) || item.estimatedMs <= 0
      || typeof item.samples !== "number" || !Number.isSafeInteger(item.samples) || item.samples < 1) return { error: "policy_invalid" };
    const key = `${item.provider}/${item.id}:${item.thinkingLevel}`;
    if (measured.has(key)) return { error: "policy_invalid" };
    measured.add(key);
    latencyBaselines.push({ provider: item.provider, id: item.id, thinkingLevel: item.thinkingLevel,
      estimatedMs: item.estimatedMs, samples: item.samples });
  }
  let classifier: ClassifierPolicyConfig | undefined;
  if (value.classifier !== undefined) {
    if (!record(value.classifier)) return { error: "policy_invalid" };
    const rawClassifier = value.classifier;
    if (rawClassifier.provider !== undefined && (typeof rawClassifier.provider !== "string" || !/^[\w.-]+$/.test(rawClassifier.provider))) {
      return { error: "policy_invalid" };
    }
    if (rawClassifier.id !== undefined && (typeof rawClassifier.id !== "string" || !/^\S+$/.test(rawClassifier.id))) {
      return { error: "policy_invalid" };
    }
    if (rawClassifier.timeoutMs !== undefined && (!Number.isSafeInteger(rawClassifier.timeoutMs)
      || (rawClassifier.timeoutMs as number) < 50 || (rawClassifier.timeoutMs as number) > 10_000)) {
      return { error: "policy_invalid" };
    }
    if (rawClassifier.allowUnknownScope !== undefined && typeof rawClassifier.allowUnknownScope !== "boolean") {
      return { error: "policy_invalid" };
    }
    if (rawClassifier.allowSensitiveScope !== undefined && typeof rawClassifier.allowSensitiveScope !== "boolean") {
      return { error: "policy_invalid" };
    }
    if (rawClassifier.strict !== undefined && typeof rawClassifier.strict !== "boolean") {
      return { error: "policy_invalid" };
    }
    let classifierRateCard: RateCard | undefined;
    if (rawClassifier.rateCard !== undefined) {
      const parsedCard = parseRateCard(rawClassifier.rateCard);
      if (!parsedCard) return { error: "policy_invalid" };
      classifierRateCard = parsedCard;
    }
    classifier = {
      ...(typeof rawClassifier.provider === "string" ? { provider: rawClassifier.provider } : {}),
      ...(typeof rawClassifier.id === "string" ? { id: rawClassifier.id } : {}),
      ...(typeof rawClassifier.strict === "boolean" ? { strict: rawClassifier.strict } : {}),
      ...(typeof rawClassifier.timeoutMs === "number" ? { timeoutMs: rawClassifier.timeoutMs } : {}),
      ...(typeof rawClassifier.allowUnknownScope === "boolean" ? { allowUnknownScope: rawClassifier.allowUnknownScope } : {}),
      ...(typeof rawClassifier.allowSensitiveScope === "boolean" ? { allowSensitiveScope: rawClassifier.allowSensitiveScope } : {}),
      ...(classifierRateCard ? { rateCard: classifierRateCard } : {}),
    };
  }
  let rateLimits: RateLimitConfig[] | undefined;
  if (value.rateLimits !== undefined) {
    if (!Array.isArray(value.rateLimits) || !value.rateLimits.every(validRateLimit)
      || new Set(value.rateLimits.map((limit: RateLimitConfig) => limit.provider)).size !== value.rateLimits.length) {
      return { error: "policy_invalid" };
    }
    rateLimits = value.rateLimits.map((limit: RateLimitConfig) => ({ ...limit }));
  }
  let retry: RetryConfig | undefined;
  if (value.retry !== undefined) {
    const raw = value.retry;
    if (!record(raw) || !Number.isSafeInteger(raw.maxAttempts) || (raw.maxAttempts as number) < 0 || (raw.maxAttempts as number) > 5
      || !Number.isSafeInteger(raw.maxWaitMs) || (raw.maxWaitMs as number) < 0 || (raw.maxWaitMs as number) > 300_000
      || (raw.baseBackoffMs !== undefined && (!Number.isSafeInteger(raw.baseBackoffMs) || (raw.baseBackoffMs as number) < 100
        || (raw.baseBackoffMs as number) > 60_000))) return { error: "policy_invalid" };
    retry = { maxAttempts: raw.maxAttempts as number, maxWaitMs: raw.maxWaitMs as number,
      baseBackoffMs: (raw.baseBackoffMs as number | undefined) ?? 2000 };
  }
  let reservation: ReservationConfig | undefined;
  if (value.reservation !== undefined) {
    const raw = value.reservation;
    if (!record(raw) || typeof raw.inputSafetyMultiplier !== "number" || !Number.isFinite(raw.inputSafetyMultiplier)
      || raw.inputSafetyMultiplier < 1 || raw.inputSafetyMultiplier > 4
      || (raw.maxOutputTokens !== null && (!Number.isSafeInteger(raw.maxOutputTokens) || (raw.maxOutputTokens as number) < 256))) {
      return { error: "policy_invalid" };
    }
    reservation = { inputSafetyMultiplier: raw.inputSafetyMultiplier, maxOutputTokens: raw.maxOutputTokens as number | null };
  }
  return {
    config: {
      version: value.version,
      models,
      minimumTier: value.minimumTier,
      sensitive: {
        pathPrefixes: [...value.sensitive.pathPrefixes],
        minimumTier: value.sensitive.minimumTier,
        minimumThinking: value.sensitive.minimumThinking,
      },
      allowModelSwitches: value.allowModelSwitches,
      taskCostCeilingUsd: value.taskCostCeilingUsd as number | null,
      referenceCostCeilingUsd: (value.referenceCostCeilingUsd ?? null) as number | null,
      latencyTargetMs: value.latencyTargetMs as number | null,
      rateCards,
      latencyBaselines,
      ...(classifier ? { classifier } : {}),
      ...(rateLimits ? { rateLimits } : {}),
      ...(retry ? { retry } : {}),
      ...(reservation ? { reservation } : {}),
    },
  };
}

export function evaluatePolicy(input: PolicyInput): PolicyDecision {
  const { config, error } = input.configState;
  const { recommendation, previousModel, tools, trustedPaths } = input;
  const previousThinking = isThinking(input.previousThinkingLevel) ? input.previousThinkingLevel : null;
  const rules: string[] = [];
  const evidence: PolicyDecision["evidence"] = {
    scope: "unknown", minimumTier: null, minimumThinking: null, previousModel, previousThinkingLevel: previousThinking, tools,
    scopeObservations: input.observedScope ?? null, preDispatch: [],
  };
  const base = { mode: input.enforce ? "active" : "shadow", dispatchReady: false, policyVersion: config?.version ?? null,
    recommendation, rules, evidence } as const;
  function block(rule: string, explanation: string): PolicyDecision {
    rules.push(rule);
    return { ...base, status: "blocked", approved: null, explanation };
  }
  if (!config) return block(error, "A valid operator policy is required.");
  const referenceCosts = input.enforce?.referenceProbe === true || input.enforce?.referenceCoding === true;
  const ceiling = referenceCosts ? config.referenceCostCeilingUsd : config.taskCostCeilingUsd;
  const basis = referenceCosts ? "published_reference_usd" : "operator_verified_usd";
  if (input.enforce && (!input.enforce.journalEnabled || !input.enforce.boundedTransport
    || ceiling === null || config.latencyTargetMs === null || (referenceCosts && config.taskCostCeilingUsd !== null))) {
    return block("activation_requirements", "Active routing requires a journal, SSE without retries, and explicit budget and latency limits.");
  }
  if (input.enforce && input.reason === "direct") return block("internal_dispatch_disabled", "Direct requests are disabled in active mode.");
  if (!recommendation || !isTier(recommendation.tier) || !isThinking(recommendation.thinkingLevel)
    || !tools || !Object.values(tools).every((count) => Number.isSafeInteger(count) && count >= 0)
    || [tools.results, tools.openFailures, tools.failedTestCommands, tools.repeatedFailures, tools.recoveredTestCommands]
      .some((count) => count === undefined)) {
    return block("invalid_input", "Routing advice and observed tool counters are required.");
  }

  let minimumTier = config.minimumTier;
  let minimumThinking: ModelThinkingLevel = "off";
  rules.push("allowlist", "capability_floor", "supported_thinking");
  evidence.scope = classifyScope(trustedPaths, config.sensitive.pathPrefixes);
  if (input.observedScope?.classification === "sensitive") evidence.scope = "sensitive";
  else if (input.observedScope?.classification === "unknown" && evidence.scope !== "sensitive") evidence.scope = "unknown";
  else if (input.enforce?.codingTask && input.observedScope?.classification === "ordinary") evidence.scope = "ordinary";
  const pin = input.enforce?.codingTask ? input.benchmarkPin : undefined;
  const operatorPin = input.enforce?.codingTask && !pin ? input.operatorPin : undefined;
  if (!pin && evidence.scope !== "ordinary") {
    rules.push(evidence.scope === "unknown" ? "unknown_scope_sensitive_floor" : "sensitive_floor");
    if (tierRank[config.sensitive.minimumTier] > tierRank[minimumTier]) minimumTier = config.sensitive.minimumTier;
    minimumThinking = config.sensitive.minimumThinking;
  }
  const preEditRepro = tools.preEditReproductionFailures ?? 0;
  const postEditFailure = tools.postEditRepairFailures ?? 0;
  const repeatedNoProgress = tools.repeatedFailuresWithoutProgress ?? 0;
  const regressions = tools.regressionFailures ?? 0;
  const envFailures = tools.environmentFailures ?? 0;
  const escalationFailure = tools.failedTestCommands > 0
    || tools.repeatedFailures > 0
    || postEditFailure > 0
    || repeatedNoProgress > 0
    || regressions > 0;
  // Repeated edits to one file since the last passing run are a quality signal, not a cost decision.
  const repeatedEdits = !pin && (tools.repeatedFileEdits ?? 0) >= 3;
  if (repeatedEdits) {
    rules.push("repeated_edit_escalation");
    minimumTier = "frontier";
  }
  if (envFailures > 0) rules.push("environment_failure_observed");
  if (preEditRepro > 0 && !escalationFailure) rules.push("pre_edit_reproduction_deferred");
  if (!pin && escalationFailure) {
    rules.push("failure_escalation");
    if (regressions > 0) rules.push("regression_detected");
    if (repeatedNoProgress > 0 || tools.repeatedFailures > 0) rules.push("repeated_no_progress");
    minimumTier = "frontier";
  }
  const previousKey = previousModel ? modelKey(previousModel) : null;
  if (pin && previousKey !== null && previousKey !== modelKey(pin.model)) {
    return block("benchmark_pin_mismatch", "The previous dispatch did not use the pinned benchmark model.");
  }
  const previous = config.models.find((model) => modelKey(model) === previousKey);
  if (!pin && input.reason !== "user" && previous?.tier === "frontier") {
    const escalated = input.frontierEscalated ?? true;
    if (tools.recoveredTestCommands > 0 && tools.openFailures === 0 && preEditRepro === 0) {
      rules.push("recovery_observed");
    } else if (input.enforce?.codingTask && (input.resolvedCodingScope || !escalated)
      && evidence.scope === "ordinary" && tools.openFailures === 0) {
      rules.push("coding_scope_verified");
    } else {
      rules.push("hold_frontier_until_recovery");
      minimumTier = "frontier";
    }
  }
  if (pin) rules.push("benchmark_model_pin");
  if (operatorPin) rules.push("operator_model_pin");
  evidence.minimumTier = pin ? null : minimumTier;
  evidence.minimumThinking = pin ? null : minimumThinking;

  const locked = !operatorPin && (input.reason === "retry" || input.reason === "direct" || (!config.allowModelSwitches && previousKey !== null));
  if (locked) rules.push("model_switch_locked");
  const available = new Map(input.availableModels.map((model) => [modelKey(model), model]));
  const eligible = config.models.flatMap((model) => {
    const runtime = available.get(modelKey(model));
    if (pin) return modelKey(model) === modelKey(pin.model) && runtime?.thinkingLevels.includes(pin.thinkingLevel)
      ? [{ model, thinkingLevel: pin.thinkingLevel }] : [];
    if (!runtime || tierRank[model.tier] < tierRank[minimumTier]) return [];
    if (operatorPin && modelKey(model) !== modelKey(operatorPin.model)) return [];
    const supported = levels.filter((level, index) =>
      index >= levels.indexOf(minimumThinking) && runtime.thinkingLevels.includes(level));
    if (!supported.length) return [];
    const wanted = operatorPin?.thinkingLevel ?? recommendation.thinkingLevel;
    const thinkingLevel = supported.find((level) => levels.indexOf(level) >= levels.indexOf(wanted))
      ?? supported[supported.length - 1]!;
    return [{ model, thinkingLevel }];
  });
  if (!eligible.length) return block("no_eligible_model", "No available allowlisted model meets the capability and thinking floors.");
  const candidates = locked ? eligible.filter(({ model }) => modelKey(model) === previousKey) : eligible;
  if (!candidates.length) return block("conflicting_constraints", "The model lock and eligibility requirements cannot both be satisfied.");
  const ranked = [...candidates].sort((a, b) =>
    Number(b.model.tier === recommendation.tier) - Number(a.model.tier === recommendation.tier)
    || Number(modelKey(b.model) === previousKey) - Number(modelKey(a.model) === previousKey));
  const incompatibleReasons: string[] = [];
  const hasRequiredRates = (model: string | null) => config.rateCards.some((card) =>
    card.model === model && card.billingBasis === basis
    && (!(referenceCosts || input.enforce?.codingTask) || (card.upperInput !== undefined && card.upperOutput !== undefined)));
  function checkChoice(choice: { model: PolicyModel; thinkingLevel: ModelThinkingLevel }, modelSwitch: boolean) {
    const key = modelKey(choice.model);
    const assessment = input.assess?.(choice.model, choice.thinkingLevel) ?? null;
    const rejectedBy: string[] = [];
    const compatibility = assessment?.compatibility;
    if (compatibility && !compatibility.compatible) {
      rejectedBy.push(compatibility.code);
      incompatibleReasons.push(`${key}: ${compatibility.reason}`);
    }
    const savings = assessment?.economics.netSavingsUsd;
    if (input.enforce && !hasRequiredRates(key)) {
      rejectedBy.push(referenceCosts ? "published_reference_required" : "verified_billing_required");
    }
    if (input.enforce && modelSwitch && !hasRequiredRates(previousKey)) {
      rejectedBy.push(referenceCosts ? "published_stay_reference_required" : "verified_stay_billing_required");
    }
    if (modelSwitch && (typeof savings !== "number" || !Number.isFinite(savings))) rejectedBy.push("switch_cost_unknown");
    if (ceiling !== null) {
      const budget = assessment?.budget;
      const spent = referenceCosts ? budget?.referenceEstimatedUsd : budget?.knownAccountingUsd;
      const estimate = assessment?.economics.proposed;
      const cost = estimate && Math.max(estimate.modeledColdCostUsd, estimate.cost.totalUsd);
      if (!budget || budget.unknownCalls || budget.pendingCalls || budget.journalFailed
        || typeof spent !== "number" || !Number.isFinite(spent) || !Number.isFinite(budget.reservedUsd)
        || typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) rejectedBy.push("budget_unknown");
      else if (spent + budget.reservedUsd + (budget.unverifiedBoundUsd ?? 0) + cost > ceiling) rejectedBy.push("budget_exceeded");
    }
    const pacing = assessment?.pacing;
    if (pacing && (pacing.impossible || pacing.waitMs > (config.retry?.maxWaitMs ?? 0))) {
      rejectedBy.push(pacing.impossible ? "request_exceeds_rate_limit" : "rate_limit_wait_exceeded");
    }
    // The latency target chooses between models. A pinned operator has no alternative, so it does not stop the task.
    if (config.latencyTargetMs !== null && !operatorPin) {
      const latency = assessment?.latency?.estimatedMs;
      if (typeof latency !== "number" || !Number.isFinite(latency) || latency < 0) rejectedBy.push("latency_unknown");
      else if (latency > config.latencyTargetMs) rejectedBy.push("latency_exceeded");
    }
    evidence.preDispatch.push({
      model: key, thinkingLevel: choice.thinkingLevel, assessment, rejectedBy,
      ...(compatibility ? { compatibility } : {}),
    });
    return { choice, key, savings, assessment, rejectedBy };
  }
  const checked = ranked.map((choice) => checkChoice(choice, previousKey !== null && modelKey(choice.model) !== previousKey));
  if (incompatibleReasons.length) rules.push("provider_history_incompatible");
  let chosen = checked.find((entry) => !entry.rejectedBy.length);
  if (!chosen) {
    const detail = incompatibleReasons.length ? ` (${incompatibleReasons.join("; ")})` : "";
    return block("pre_dispatch_conflict", `No quality-eligible choice passes the compatibility, switching, budget, and latency checks.${detail}`);
  }
  const stay = checked.find((entry) => entry.key === previousKey && !entry.rejectedBy.length);
  const horizonOrSingleSavings = (economics: ReturnType<typeof compareCalls> | undefined) =>
    economics?.horizon ? economics.horizon.netSavingsUsd : (economics?.netSavingsUsd ?? null);
  if (chosen.key !== previousKey && previousKey !== null) {
    const switchSavings = horizonOrSingleSavings(chosen.assessment?.economics);
    // Savings gate only discretionary moves to an equal or cheaper tier. Raising the tier for quality is never cancelled by cost.
    const upgrade = Boolean(previous && tierRank[chosen.choice.model.tier] > tierRank[previous.tier]);
    if (operatorPin) {
      rules.push("switch_operator_pin");
    } else if (upgrade) {
      rules.push(tierRank[minimumTier] > tierRank[previous!.tier] ? "switch_required_by_constraints" : "switch_quality_upgrade");
    } else if (stay && (switchSavings === null || switchSavings <= 0)) {
      chosen.rejectedBy.push("stay_cheaper_or_equal");
      chosen = stay;
      rules.push("stay_cheaper_or_equal");
    } else {
      rules.push(stay ? "switch_expected_savings" : "switch_required_by_constraints");
    }
  }
  // Retain warm (model, thinkingLevel) when a discretionary effort reduction would lose reuse without positive net savings.
  const stayEconomics = chosen.assessment?.economics.stay;
  const warmStay = Boolean(stayEconomics && stayEconomics.tokens.cacheRead > 0);
  const effortSavings = horizonOrSingleSavings(chosen.assessment?.economics);
  if (!pin && !operatorPin && previousKey !== null && chosen.key === previousKey && previousThinking !== null && !escalationFailure
    && levels.indexOf(chosen.choice.thinkingLevel) < levels.indexOf(previousThinking)
    && warmStay && typeof effortSavings === "number" && Number.isFinite(effortSavings) && effortSavings <= 0) {
    const runtime = available.get(previousKey);
    const stayEffortEligible = Boolean(runtime?.thinkingLevels.includes(previousThinking)
      && levels.indexOf(previousThinking) >= levels.indexOf(minimumThinking));
    if (stayEffortEligible) {
      const warmCandidate = checkChoice({ model: chosen.choice.model, thinkingLevel: previousThinking }, false);
      if (!warmCandidate.rejectedBy.length) {
        chosen.rejectedBy.push("stay_cheaper_or_equal");
        chosen = warmCandidate;
        if (!rules.includes("stay_cheaper_or_equal")) rules.push("stay_cheaper_or_equal");
      }
    }
  }
  const approved = chosen.choice;
  if (!pin && approved.model.tier !== recommendation.tier) rules.push("tier_override");
  if (referenceCosts) rules.push("reference_cost_only");
  if (!pin && approved.thinkingLevel !== recommendation.thinkingLevel) rules.push("thinking_override");
  const overridden = !pin && (approved.model.tier !== recommendation.tier || approved.thinkingLevel !== recommendation.thinkingLevel);
  return { ...base, dispatchReady: Boolean(input.enforce), status: overridden ? "overridden" : "approved", approved,
    explanation: pin ? "The fixed benchmark model and effort passed dispatch admission."
      : operatorPin ? "Routing is off. The pinned model passed the safety and budget checks."
      : incompatibleReasons.length ? `Policy selected an eligible compatible model after rejecting incompatible history (${incompatibleReasons.join("; ")}).`
      : overridden ? "Policy changed the advised tier or effort to an eligible choice."
      : "The advised tier and effort have an eligible choice under the implemented rules." };
}
