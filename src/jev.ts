import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type {
  ClassifierApi, ClassifierChoiceAnswer, ClassifierContext, ClassifierModel, ClassifierResult, ModelsClassifierOptions,
} from "@earendil-works/pi-ai";
import type { RateCard, ReportedUsage, TaskBudget } from "./cost.ts";
import { selectEngine, type Recommendation, type RoutingContext, type Tier, type WorkType } from "./engines.ts";
import type { PolicyConfig } from "./policy.ts";

export const DEFAULT_JEV_TIMEOUT_MS = 1500;
const MAX_PROMPT_CHARS = 1200;
const MAX_SUBTASK_CHARS = 800;

export const JEV_CLASSIFIER_CANDIDATES: readonly { provider: string; id: string }[] = [
  { provider: "opencode", id: "jev-1.13-free" },
  { provider: "opencode", id: "jev-1.14" },
  { provider: "opencode", id: "jev-1.13" },
  { provider: "typesafe", id: "jev-latest" },
  { provider: "openrouter", id: "typesafe/jev-1.14" },
  { provider: "openrouter", id: "typesafe/jev-1.13" },
  { provider: "vercel-ai-gateway", id: "typesafe-ai/jev" },
  { provider: "cloudflare-workers-ai", id: "typesafe/jev" },
];

const WORK_TYPES: readonly WorkType[] = [
  "routine_exploration",
  "summarization_documentation",
  "straightforward_implementation",
  "complex_debugging",
  "verification_recovery",
];

const COMPLEXITIES = ["simple", "moderate", "complex"] as const;
const TIERS: readonly Tier[] = ["economy", "frontier"];
const EFFORTS = ["low", "medium", "high"] as const;

export interface ClassifierRegistry {
  findOfType?(type: "classifier", provider: string, id: string): ClassifierModel<ClassifierApi> | undefined;
  hasConfiguredAuth(model: ClassifierModel<ClassifierApi>): boolean;
  classify(
    model: ClassifierModel<ClassifierApi>,
    context: ClassifierContext,
    options?: ModelsClassifierOptions,
  ): Promise<ClassifierResult>;
}

export interface SubtaskClassifierMetadata {
  reason: string;
  instructions: string;
  inlineBytes: number;
  fileCount: number;
  fileRefCount: number;
}

export interface JevDecisionOutcome {
  recommendation: Recommendation;
  usedJev: boolean;
  cancelled: boolean;
  fallback: {
    fallbackEngine: "weighted";
    reason: string;
    detail?: string;
  } | null;
  classifier: {
    provider: string;
    id: string;
    latencyMs: number;
    upperBoundUsd: number | null;
    usage: ReportedUsage | null;
    reconciliation: ReturnType<TaskBudget["reconcileChild"]>;
    potentiallyBillable: boolean;
    stateSha256: string | null;
    answers?: Record<string, { choice: string; confidence: number }>;
  } | null;
}

function sanitizeTextForJev(text: string, sensitivePrefixes: readonly string[], maxChars: number): string {
  let clean = text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\bBearer\s+[A-Za-z0-9._+/=-]{8,}/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk|rk|pk|AIza|jev|ghp|github_pat|xoxb|xoxp)[-_A-Za-z0-9]{8,}/g, "[REDACTED_TOKEN]")
    .replace(/\b(?:api[_-]?key|secret|token|password|credential)\s*[:=]\s*\S+/gi, "[REDACTED_SECRET]")
    .replace(/(?:^|\s)(?:\/|~\/|\.\.?\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+/g, " <path>");
  for (const prefix of sensitivePrefixes) {
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (escaped) clean = clean.replace(new RegExp(`\\b${escaped}\\b`, "gi"), "<restricted>");
  }
  return clean.replace(/\s+/g, " ").trim().slice(0, maxChars);
}

export function resolveJevClassifier(
  registry: ClassifierRegistry,
  policyConfig?: PolicyConfig | null,
  preferredProvider?: string,
  preferredId?: string,
): ClassifierModel<ClassifierApi> | null {
  if (!registry.findOfType) return null;
  const cls = policyConfig?.classifier;
  const pinnedProvider = preferredProvider ?? cls?.provider;
  const sameProviderAsPolicy = !preferredProvider || !cls?.provider || preferredProvider === cls.provider;
  const pinnedId = preferredId ?? (sameProviderAsPolicy ? cls?.id : undefined);
  const strict = Boolean(cls?.strict || (pinnedProvider && pinnedId));
  const order: { provider: string; id: string }[] = [];
  if (pinnedProvider && pinnedId) {
    order.push({ provider: pinnedProvider, id: pinnedId });
  } else if (strict) {
    return null;
  } else if (pinnedProvider) {
    for (const candidate of JEV_CLASSIFIER_CANDIDATES) {
      if (candidate.provider === pinnedProvider) order.push(candidate);
    }
  } else {
    order.push(...JEV_CLASSIFIER_CANDIDATES);
  }
  const seen = new Set<string>();
  for (const { provider, id } of order) {
    const key = `${provider}/${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const model = registry.findOfType("classifier", provider, id);
    if (model && registry.hasConfiguredAuth(model)) return model;
  }
  return null;
}

function resolveClassifierRates(
  model: ClassifierModel<ClassifierApi>,
  policyConfig: PolicyConfig | null | undefined,
  referenceCosts: boolean,
): RateCard | null {
  const key = `${model.provider}/${model.id}`;
  const fromPolicyCards = policyConfig?.rateCards.find((card) => card.model === key);
  const fromClassifierConfig = policyConfig?.classifier?.rateCard;
  const configured = fromPolicyCards
    ?? (fromClassifierConfig && fromClassifierConfig.model === key ? fromClassifierConfig : undefined);
  if (configured) {
    if (referenceCosts && configured.billingBasis !== "published_reference_usd") return null;
    return configured;
  }
  if (referenceCosts) return null;
  const inputRate = Number.isFinite(model.cost?.input) && model.cost.input >= 0 ? model.cost.input : null;
  if (inputRate === null) return null;
  return {
    model: key,
    source: "pi_catalog_classifier_cost",
    input: inputRate,
    output: Number.isFinite(model.cost?.output) && model.cost.output >= 0 ? model.cost.output : 0,
    cacheRead: Number.isFinite(model.cost?.cacheRead) && model.cost.cacheRead >= 0 ? model.cost.cacheRead : 0,
    cacheWrite: Number.isFinite(model.cost?.cacheWrite) && model.cost.cacheWrite >= 0 ? model.cost.cacheWrite : 0,
    cacheMode: "none",
    ttlMs: 0,
    outputTokens: 1,
    upperInput: inputRate,
    upperOutput: 0,
  };
}

export function buildJevPayload(
  context: RoutingContext,
  promptText: string,
  sensitivePrefixes: readonly string[],
  subtask?: SubtaskClassifierMetadata,
): ClassifierContext {
  const state: ClassifierContext["state"] = {
    reason: context.reason,
    scope: context.scope ?? "unknown",
    workTypeHint: context.workType ?? "unknown",
    previousTier: context.previousModel?.tier ?? null,
    tools: {
      results: context.tools.results,
      openFailures: context.tools.openFailures,
      failedTestCommands: context.tools.failedTestCommands,
      repeatedFailures: context.tools.repeatedFailures,
      recoveredTestCommands: context.tools.recoveredTestCommands,
      preEditReproductionFailures: context.tools.preEditReproductionFailures ?? 0,
      postEditRepairFailures: context.tools.postEditRepairFailures ?? 0,
      repeatedFailuresWithoutProgress: context.tools.repeatedFailuresWithoutProgress ?? 0,
      regressionFailures: context.tools.regressionFailures ?? 0,
      validationFailures: context.tools.validationFailures ?? 0,
      editedFiles: context.tools.editedFiles ?? 0,
      repeatedFileEdits: context.tools.repeatedFileEdits ?? 0,
      workspaceRevision: context.tools.workspaceRevision ?? 0,
    },
    ...(context.diagnostics ? {
      diagnostics: {
        phase: context.diagnostics.phase,
        workspaceRevision: context.diagnostics.workspaceRevision,
        unresolvedTests: context.diagnostics.unresolvedTests,
        latestAction: context.diagnostics.latestAction ?? "none",
      },
    } : {}),
    ...(subtask
      ? {
          subtask: {
            isFreshSubtask: true,
            reason: sanitizeTextForJev(subtask.reason, sensitivePrefixes, 180),
            instructions: sanitizeTextForJev(subtask.instructions, sensitivePrefixes, MAX_SUBTASK_CHARS),
            inlineBytes: subtask.inlineBytes,
            fileCount: subtask.fileCount,
            fileRefCount: subtask.fileRefCount,
          },
        }
      : {
          promptSummary: sanitizeTextForJev(promptText, sensitivePrefixes, MAX_PROMPT_CHARS),
        }),
  };

  return {
    state,
    questions: {
      workType: {
        type: "choice",
        instructions: "Classify the next software engineering step from state and tool diagnostics.",
        criteria: {
          routine_exploration: "Reading, searching, or extracting facts with no unresolved edit failures.",
          summarization_documentation: "Summarizing, explaining, or drafting concise documentation.",
          straightforward_implementation: "Focused code change on ordinary scope without regression/multi-failure stalls.",
          complex_debugging: "Cross-module bugfixing, architectural change, or unresolved repair failures/regressions.",
          verification_recovery: "Final test verification or clean recovery after previous failures cleared.",
        },
      },
      complexity: {
        type: "choice",
        instructions: "Rate technical difficulty of the next step.",
        criteria: {
          simple: "Single-step lookup, summary, formatting, or trivial edit.",
          moderate: "Bounded single-module change or routine test fix.",
          complex: "Subtle reasoning, multi-file invariants, race conditions, or post-edit test regressions.",
        },
      },
      capability: {
        type: "choice",
        instructions: "Select the minimum capable tier.",
        criteria: {
          economy: "Fast economy model suffices for exploration, docs, or straightforward edits.",
          frontier: "Stronger frontier reasoning model is needed due to complexity or repair failures.",
        },
      },
      effort: {
        type: "choice",
        instructions: "Select minimum thinking effort.",
        criteria: {
          low: "Routine reads, docs, recovery checks, or simple changes.",
          medium: "Non-trivial implementation or standard debugging.",
          high: "Hard debugging, failing repair iterations, or regressions.",
        },
      },
    },
  };
}

function validChoice(answer: unknown, allowed: readonly string[]): answer is ClassifierChoiceAnswer {
  if (!answer || typeof answer !== "object") return false;
  const typed = answer as ClassifierChoiceAnswer;
  if (typed.type !== "choice" || typeof typed.choice !== "string" || !allowed.includes(typed.choice)) return false;
  if (typeof typed.confidence !== "number" || !Number.isFinite(typed.confidence) || typed.confidence < 0 || typed.confidence > 1) {
    return false;
  }
  if (!typed.probabilities || typeof typed.probabilities !== "object") return false;
  const probs = Object.values(typed.probabilities);
  return probs.length > 0 && probs.every((p) => typeof p === "number" && Number.isFinite(p) && p >= 0);
}

function toReportedUsage(usage: ClassifierResult["usage"]): ReportedUsage | null {
  if (!usage) return null;
  const input = Number.isSafeInteger(usage.input) && usage.input >= 0 ? usage.input : null;
  const output = Number.isSafeInteger(usage.output) && usage.output >= 0 ? usage.output : null;
  const cacheRead = Number.isSafeInteger(usage.cacheRead) && usage.cacheRead >= 0 ? usage.cacheRead : 0;
  const cacheWrite = Number.isSafeInteger(usage.cacheWrite) && usage.cacheWrite >= 0 ? usage.cacheWrite : 0;
  if (input === null || output === null) return null;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(usage.cost && typeof usage.cost.total === "number" && Number.isFinite(usage.cost.total) && usage.cost.total >= 0
      ? { cost: { total: usage.cost.total, totalFromProvider: usage.cost.totalFromProvider } }
      : {}),
  };
}

export async function recommendWithJev(input: {
  context: RoutingContext;
  promptText: string;
  registry?: ClassifierRegistry | null;
  policyConfig?: PolicyConfig | null;
  budget: TaskBudget;
  ceilingUsd: number | null;
  referenceCosts: boolean;
  networkBlocked?: boolean;
  preferredProvider?: string;
  preferredId?: string;
  subtask?: SubtaskClassifierMetadata;
  signal?: AbortSignal;
}): Promise<JevDecisionOutcome> {
  const weightedEngine = selectEngine("weighted")!;
  const fallbackWith = (reason: string, detail?: string, cancelled = false): JevDecisionOutcome => ({
    recommendation: weightedEngine.recommend(structuredClone(input.context)),
    usedJev: false,
    cancelled,
    fallback: { fallbackEngine: "weighted", reason, ...(detail ? { detail } : {}) },
    classifier: null,
  });

  if (input.signal?.aborted) return fallbackWith("task_aborted", "Task request was aborted before routing.", true);
  if (input.context.reason === "retry" || input.context.reason === "direct") {
    return fallbackWith("reason_locked", `Skipped classifier on ${input.context.reason} request.`);
  }
  const scope = input.context.scope ?? "unknown";
  if (scope === "sensitive" && !input.policyConfig?.classifier?.allowSensitiveScope) {
    return fallbackWith("sensitive_scope_blocked", "External classifier disabled on sensitive scope.");
  }
  if (scope === "unknown" && !input.policyConfig?.classifier?.allowUnknownScope) {
    return fallbackWith("unknown_scope_blocked", "External classifier disabled on unverified unknown scope.");
  }
  if (input.networkBlocked) {
    return fallbackWith("network_disabled", "Classifier skipped in offline/no-network mode.");
  }
  if (!input.registry) {
    return fallbackWith("unavailable", "Classifier registry is unavailable.");
  }

  const model = resolveJevClassifier(
    input.registry,
    input.policyConfig,
    input.preferredProvider,
    input.preferredId,
  );
  if (!model) {
    return fallbackWith("unavailable", "No Jev classifier model has configured credentials.");
  }

  const rates = resolveClassifierRates(model, input.policyConfig, input.referenceCosts);
  if (!rates && (input.referenceCosts || input.ceilingUsd !== null)) {
    return fallbackWith("classifier_rate_missing", `Missing rate card for ${model.provider}/${model.id}.`);
  }
  if (rates && rates.input === 0 && rates.output === 0 && ((model.cost?.input ?? 0) > 0 || (model.cost?.output ?? 0) > 0)) {
    return fallbackWith("paid_classifier_blocked", `Refusing paid catalog substitution for ${model.provider}/${model.id}.`);
  }

  const sensitivePrefixes = input.policyConfig?.sensitive.pathPrefixes ?? [];
  const payload = buildJevPayload(input.context, input.promptText, sensitivePrefixes, input.subtask);
  const serialized = JSON.stringify(payload);
  const stateSha256 = createHash("sha256").update(serialized).digest("hex").slice(0, 16);
  const upperInputTokens = Math.min(model.contextWindow || 64_000, Math.max(64, Math.ceil(Buffer.byteLength(serialized) / 2) + 512));
  const effectiveUpperRate = rates ? Math.max(rates.upperInput ?? rates.input, rates.input) : 0;
  const upperBoundUsd = (upperInputTokens * effectiveUpperRate) / 1e6;
  const reservationId = `classifier:${randomUUID()}`;

  if (input.ceilingUsd !== null) {
    const reserved = input.budget.reserveChild(reservationId, upperBoundUsd, input.ceilingUsd, input.referenceCosts);
    if (!reserved) {
      return fallbackWith("budget_exceeded", `Classifier reservation ($${upperBoundUsd.toFixed(6)}) exceeds remaining budget.`);
    }
  } else if (!input.budget.reserveChild(reservationId, upperBoundUsd, Number.MAX_SAFE_INTEGER, input.referenceCosts)) {
    return fallbackWith("budget_journal_failed", "Failed to journal classifier budget reservation.");
  }

  const timeoutMs = input.policyConfig?.classifier?.timeoutMs ?? DEFAULT_JEV_TIMEOUT_MS;
  const timeoutController = new AbortController();
  const timeoutTimer = setTimeout(() => timeoutController.abort(), timeoutMs);
  const combinedSignal = input.signal
    ? AbortSignal.any([input.signal, timeoutController.signal])
    : timeoutController.signal;
  let payloadSent = false;
  let httpStatus: number | undefined;
  const startedAt = performance.now();
  let result: ClassifierResult;
  try {
    result = await input.registry.classify(model, payload, {
      signal: combinedSignal,
      maxRetries: 0,
      onPayload: () => {
        payloadSent = true;
      },
      onResponse: (response) => {
        httpStatus = response.status;
      },
    });
  } catch (error) {
    clearTimeout(timeoutTimer);
    const elapsedMs = Math.round((performance.now() - startedAt) * 100) / 100;
    const cancelled = Boolean(input.signal?.aborted);
    const potentiallyBillable = payloadSent && (httpStatus === undefined || (httpStatus >= 200 && httpStatus < 300) || httpStatus >= 500);
    const fallbackReason = cancelled
      ? "task_aborted"
      : timeoutController.signal.aborted
        ? "classifier_timeout"
        : "classifier_exception";
    const reconciliation = rates
      ? input.budget.reconcileChild(reservationId, null, rates, payloadSent, potentiallyBillable)
      : input.budget.reconcileChild(reservationId, null, {
        model: `${model.provider}/${model.id}`, source: "unpriced", input: 0, output: 0,
        cacheRead: 0, cacheWrite: 0, cacheMode: "none", ttlMs: 0, outputTokens: 1,
      }, payloadSent, potentiallyBillable);
    return {
      recommendation: weightedEngine.recommend(structuredClone(input.context)),
      usedJev: false,
      cancelled,
      fallback: {
        fallbackEngine: "weighted",
        reason: fallbackReason,
        detail: error instanceof Error ? error.message.slice(0, 160) : "Classifier invocation failed.",
      },
      classifier: {
        provider: model.provider,
        id: model.id,
        latencyMs: elapsedMs,
        upperBoundUsd,
        usage: null,
        reconciliation,
        potentiallyBillable,
        stateSha256,
      },
    };
  } finally {
    clearTimeout(timeoutTimer);
  }

  const elapsedMs = Math.round((performance.now() - startedAt) * 100) / 100;
  const usage = toReportedUsage(result.usage);
  const potentiallyBillable = payloadSent && (httpStatus === undefined || (httpStatus >= 200 && httpStatus < 300) || httpStatus >= 500);
  const missingUsageUncertain = usage === null && (potentiallyBillable || result.stopReason === "stop");
  const settleRates: RateCard = rates ?? {
    model: `${model.provider}/${model.id}`,
    source: "unpriced_classifier",
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheMode: "none",
    ttlMs: 0,
    outputTokens: 1,
  };
  const reconciliation = input.budget.reconcileChild(
    reservationId,
    usage,
    settleRates,
    payloadSent || usage !== null || result.stopReason === "stop",
    missingUsageUncertain,
  );

  const cancelled = Boolean(input.signal?.aborted);
  const timedOut = !cancelled && (timeoutController.signal.aborted || (result.stopReason === "aborted" && !cancelled));
  if (result.stopReason !== "stop") {
    return {
      recommendation: weightedEngine.recommend(structuredClone(input.context)),
      usedJev: false,
      cancelled,
      fallback: {
        fallbackEngine: "weighted",
        reason: cancelled ? "task_aborted" : timedOut ? "classifier_timeout" : "classifier_error",
        ...(result.errorMessage ? { detail: result.errorMessage.slice(0, 160) } : {}),
      },
      classifier: {
        provider: model.provider,
        id: model.id,
        latencyMs: elapsedMs,
        upperBoundUsd,
        usage,
        reconciliation,
        potentiallyBillable,
        stateSha256,
      },
    };
  }

  const wt = result.answers.workType;
  const cx = result.answers.complexity;
  const cap = result.answers.capability;
  const eff = result.answers.effort;
  if (!validChoice(wt, WORK_TYPES) || !validChoice(cx, COMPLEXITIES)
    || !validChoice(cap, TIERS) || !validChoice(eff, EFFORTS)) {
    return {
      recommendation: weightedEngine.recommend(structuredClone(input.context)),
      usedJev: false,
      cancelled: false,
      fallback: {
        fallbackEngine: "weighted",
        reason: "invalid_response",
        detail: "Classifier returned missing or out-of-schema decision answers.",
      },
      classifier: {
        provider: model.provider,
        id: model.id,
        latencyMs: elapsedMs,
        upperBoundUsd,
        usage,
        reconciliation,
        potentiallyBillable,
        stateSha256,
      },
    };
  }

  const mappedComplexity: RoutingContext["complexity"] = cx.choice === "complex"
    ? "complex"
    : cx.choice === "simple" ? "simple" : "unknown";
  const confidence = Math.min(cap.confidence, eff.confidence, wt.confidence);
  const evidence: RoutingContext = {
    ...structuredClone(input.context),
    workType: input.context.scope === "sensitive" ? "sensitive" : wt.choice as WorkType,
    complexity: mappedComplexity,
  };
  return {
    recommendation: {
      engine: "jev",
      tier: cap.choice as Tier,
      thinkingLevel: eff.choice as "low" | "medium" | "high",
      confidence,
      reason: `Jev (${model.provider}/${model.id}) classified work=${wt.choice}, complexity=${cx.choice}, tier=${cap.choice}@${eff.choice}.`,
      evidence,
    },
    usedJev: true,
    cancelled: false,
    fallback: null,
    classifier: {
      provider: model.provider,
      id: model.id,
      latencyMs: elapsedMs,
      upperBoundUsd,
      usage,
      reconciliation,
      potentiallyBillable,
      stateSha256,
      answers: {
        workType: { choice: wt.choice, confidence: wt.confidence },
        complexity: { choice: cx.choice, confidence: cx.confidence },
        capability: { choice: cap.choice, confidence: cap.confidence },
        effort: { choice: eff.choice, confidence: eff.confidence },
      },
    },
  };
}
