import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import type { ExtensionAPI, ExtensionToolContext, ExtensionVirtualModel, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { selectEngine, type Recommendation, type RoutingContext } from "./engines.ts";
import { recommendWithJev, type ClassifierRegistry, type JevDecisionOutcome, type SubtaskClassifierMetadata } from "./jev.ts";
import { evaluatePolicy, parsePolicy, type PolicyConfigState, type PolicyDecision, type PolicyModel } from "./policy.ts";
import { buildRoutingContext } from "./routing-context.ts";
import { CompactedHistory, compactionSource } from "./compaction.ts";
import {
  CallCalibration, compareCalls, estimateCall, LatencyHistory, projectPrefix, TaskBudget,
  type CacheObservation, type CacheState, type CallIdentity, type HorizonForecast, type OutputTokenBasis, type ReportedUsage, type TaskHorizonInput,
} from "./cost.ts";
import { checkProviderHistoryCompatibility } from "./provider-history.ts";
import { classifyFailure, isHeldOverload, isUnbilledRejection, type FailureClassification } from "./provider-errors.ts";
import { ProviderPacer } from "./pacing.ts";
import { applyOutputCap, canCapOutput, unsendablePayload } from "./output-cap.ts";
import { isProbeRead, ScopeTracker } from "./scope.ts";
import {
  buildSubtaskRoutingContext, compareDelegationEconomics, MAX_RESOLVED_SUBTASK_BYTES, parseSubtask, planSubtask,
  resolveSubtaskFiles, runBoundedChild, type SubtaskSpec,
} from "./subtask.ts";
import { createLedgerJournal } from "./ledger-journal.ts";
import { crossProviderTask, delegateParentTask, readmeTask } from "./probe-task.ts";
import { CodingTask, CodingToolError, codingTools, installCodingTools, installTaskTestTool, localCodingApi } from "./coding-task.ts";

export { readmeTask } from "./probe-task.ts";

type ModelRef = { provider: string; id: string };
const rule = "temporary-tool-follow-up-v1";
const hostedCodingModels = [
  { provider: "google", id: "gemini-3.5-flash-lite", api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
  { provider: "openai-codex", id: "gpt-6.2-sol", api: "openai-codex-responses", baseUrl: "https://chatgpt.com/backend-api" },
] as const;

const isCoding = (model?: ModelRef) => model?.provider === "routed-harness" && model.id === "coding";
const isAuto = (model?: ModelRef) => model?.provider === "routed-harness" && (model.id === "auto" || isCoding(model));

function userPromptText(request: ModelRouteRequest): string | null {
  const users = request.messages.filter((message) => message.role === "user");
  if (users.length !== 1) return null;
  const [user] = users;
  if (!user || user.role !== "user") return null;
  return typeof user.content === "string" ? user.content
    : user.content.length === 1 && user.content[0]?.type === "text" ? user.content[0].text : null;
}

function isPublicReadmeTask(request: ModelRouteRequest): boolean {
  const text = userPromptText(request);
  return text === readmeTask || text === crossProviderTask;
}

function modelRef(model: ModelRef): ModelRef {
  return { provider: model.provider, id: model.id };
}

function sameModel(left: ModelRef, right: ModelRef): boolean {
  return left.provider === right.provider && left.id === right.id;
}

function safeErrorReason(error: unknown, fallback: string): string {
  const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : null;
  const raw = error instanceof Error ? error.message : fallback;
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").replace(/(Bearer\s+|sk-|AIza)\S+/gi, "[REDACTED]").trim() || fallback;
  return (code && !cleaned.startsWith(code) ? `${code}: ${cleaned}` : cleaned).slice(0, 160);
}

type PolicyInitDiagnostic = { error: "policy_missing" | "policy_invalid"; phase: "policy_read" | "policy_json" | "policy_schema"; reason: string };

function loadPolicy(): { configState: PolicyConfigState; diagnostic: PolicyInitDiagnostic | null } {
  const path = process.env.ROUTED_HARNESS_POLICY ?? new URL("../policy.json", import.meta.url);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code === "ENOENT" ? "policy_missing" : "policy_invalid";
    return {
      configState: { error: code },
      diagnostic: { error: code, phase: "policy_read", reason: safeErrorReason(error, "Unable to read policy file.") },
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      configState: { error: "policy_invalid" },
      diagnostic: { error: "policy_invalid", phase: "policy_json", reason: safeErrorReason(error, "Invalid policy JSON.") },
    };
  }
  const configState = parsePolicy(parsed);
  if (!configState.config) {
    return {
      configState,
      diagnostic: { error: configState.error, phase: "policy_schema", reason: "Policy schema validation failed." },
    };
  }
  return { configState, diagnostic: null };
}

function readModelRef(value: string | undefined, variable: string): ModelRef {
  const separator = value?.indexOf("/") ?? -1;
  if (!value || separator < 1 || separator === value.length - 1 || /\s/.test(value)) {
    throw new Error(`Set ${variable} to a physical model as provider/model-id`);
  }
  return { provider: value.slice(0, separator), id: value.slice(separator + 1) };
}

// Step 2 integration rule. A new user request starts on A. A tool result
// advances the current request to B. Retries reuse the failed physical model.
export function chooseModel(
  request: Pick<ModelRouteRequest, "reason" | "previous" | "failed" | "messages">,
  modelA: ModelRef,
  modelB: ModelRef,
): ModelRef {
  if (request.reason === "user") return modelA;
  if (request.reason === "retry" && request.failed) return modelRef(request.failed.model);
  if (request.reason === "continuation" && request.messages.at(-1)?.role === "toolResult") {
    return modelB;
  }
  return request.previous ? modelRef(request.previous.model) : modelA;
}

export default function routedHarnessProbe(pi: ExtensionAPI): void {
  const tracePath = process.env.ROUTED_HARNESS_TRACE;
  const engine = selectEngine(process.env.ROUTED_HARNESS_ENGINE);
  const optIn = process.env.ROUTED_HARNESS_MODE === "active";
  const coding = process.env.ROUTED_HARNESS_MODE === "coding";
  const trustedReadme = process.env.ROUTED_HARNESS_SCOPE === "public-readme";
  const referenceProbe = process.env.ROUTED_HARNESS_REFERENCE_PROBE === "1";
  const referenceDelegate = optIn && referenceProbe && process.env.ROUTED_HARNESS_REFERENCE_DELEGATE === "1";
  const hostedCoding = coding && process.env.ROUTED_HARNESS_HOSTED_CODING === "1";
  const runMode = process.env.ROUTED_HARNESS_BENCHMARK_MODE;
  const benchmark = runMode === "A" || runMode === "B" || runMode === "Best";
  const benchmarkPin = runMode === "A" ? { model: modelRef(hostedCodingModels[1]), thinkingLevel: "medium" as const }
    : runMode === "B" ? { model: modelRef(hostedCodingModels[0]), thinkingLevel: "low" as const } : undefined;
  const { configState, diagnostic: policyDiagnostic } = loadPolicy();
  const ceiling = configState.config?.taskCostCeilingUsd ?? null;
  const rates = new Map(configState.config?.rateCards.map((card) => [card.model, card]));
  const prefixes = configState.config?.sensitive.pathPrefixes ?? [];
  const ledgerDirectory = process.env.ROUTED_HARNESS_LEDGER_DIR;
  const latency = new LatencyHistory();
  // Adapters that call onPayload (before_provider_request) before any bytes leave, for every transport.
  const payloadHookApis: ReadonlySet<string> = new Set(["google-generative-ai", "openai-codex-responses"]);
  const pacer = new ProviderPacer(configState.config?.rateLimits ?? [], configState.config?.retry);
  // Prior confidence 1 keeps the rate-card behavior until real cache misses are observed.
  const calibration = new CallCalibration(1, 1);
  const cacheSlots = new Map<string, CacheObservation>();
  const slotKey = (target: CallIdentity) => `${target.model}\u0000${target.thinking}`;
  type TransportSettings = { transport?: string; retry?: { enabled?: boolean; maxRetries?: number; provider?: { maxRetries?: number } } } | undefined;
  /** Provider-level retries must stay off (they hide billed attempts). Agent-level retries are allowed only when policy bounds them. */
  const boundedTransport = (settings: TransportSettings) => {
    const retry = settings?.retry;
    if (settings?.transport !== "sse" || retry?.provider?.maxRetries !== 0) return false;
    if (retry.enabled === false) return true;
    const allowed = configState.config?.retry?.maxAttempts ?? 0;
    return retry.enabled === true && allowed > 0 && typeof retry.maxRetries === "number" && retry.maxRetries <= allowed;
  };
  const baseline = configState.config?.models.find((model) => model.tier === "frontier");
  const pin = process.env.ROUTED_HARNESS_PIN;
  const estimateLatency = (target: CallIdentity) => {
    const measured = configState.config?.latencyBaselines.find((entry) =>
      `${entry.provider}/${entry.id}` === target.model && entry.thinkingLevel === target.thinking);
    return latency.estimate(target) ?? (measured ? {
      estimatedMs: measured.estimatedMs, samples: measured.samples, method: "operator_measured" as const,
    } : null);
  };
  let routingOff = false;
  /** What /route off pinned in coding mode. The session keeps its virtual model, so budget, journal and turn limits still apply. */
  let operatorPin: { model: PolicyModel; thinkingLevel: "medium" | "high" } | undefined;
  const history = new CompactedHistory();
  let proposedCompaction: { messages: readonly unknown[]; summary: string } | undefined;
  let lastRoute: ModelRouteRequest["previous"];
  let latest: { mode: string; summary: string; taskId: string } | undefined;
  let taskCalls: {
    model: string;
    pinnedEstimateUsd: number | null;
    reportedUsd: number | null;
    outputTokenBasis: OutputTokenBasis | null;
    horizon: HorizonForecast | null;
  }[] = [];
  let taskClassifiers: {
    engineRequested: string;
    usedJev: boolean;
    cancelled: boolean;
    fallbackReason: string | null;
    model: string | null;
    latencyMs: number;
    costUsd: number | null;
    uncertain: boolean;
    potentiallyBillable: boolean;
  }[] = [];
  let taskStatus = "settled";
  let taskTouched = false;
  let referenceRequests = 0;
  let taskRetries = 0;
  let codingTask: CodingTask | undefined;
  let codingInitFailure: { phase: string; reason: string } | undefined;
  let unverifiedCodingFloorOverride = false;
  let frontierEscalated = false;
  let latestRoutedModel: PolicyModel | null = null;
  let activeDelegations = 0;
  let parentExposedPaths = new Set<string>();
  let taskDelegations: {
    subtaskId: string;
    model: string;
    thinkingLevel: string;
    status: string;
    costUsd: number | null;
    directParentEstimatedUsd: number | null;
    netSavingsUsd: number | null;
  }[] = [];
  /** Every delegation request in this task, by final status. "Never requested" is an empty object on a receipt that says available. */
  let delegationStatuses: Record<string, number> = {};
  let delegationDispatched = 0;
  /** Why delegation cannot run for the whole task, or null when the tool can be used. */
  const delegationUnavailable = () => !codingTask ? "coding_task_unavailable"
    : routingOff ? "routing_off"
      : benchmark && benchmarkPin ? "benchmark_pinned_disabled"
        : !configState.config?.models.some((model) => model.tier === "economy") ? "no_economy_model" : null;
  const delegationLifecycle = () => {
    const requested = Object.values(delegationStatuses).reduce((sum, count) => sum + count, 0);
    const completed = delegationStatuses.completed ?? 0;
    const unavailable = delegationUnavailable();
    return { available: unavailable === null, unavailableReason: unavailable, requested, dispatched: delegationDispatched,
      completed, failed: delegationDispatched - completed, rejected: requested - delegationDispatched, statuses: { ...delegationStatuses } };
  };
  const getCodingTask = () => {
    if (!codingTask) {
      const detail = codingInitFailure ? ` (${codingInitFailure.phase}: ${codingInitFailure.reason})` : "";
      throw new Error(`Coding task initialization failed${detail}.`);
    }
    return codingTask;
  };
  let budget = new TaskBudget();
  let taskId = randomUUID();
  let scope = new ScopeTracker(prefixes, optIn ? ["README.md"] : null);
  let newTask = false;
  let cache: CacheState = null;
  let cacheEpoch = 0;
  let baselineShadow: CacheObservation | null = null;
  let consecutiveFailures = 0;
  let transientFailure = false;
  let taskFailures: { kind: string; status: number | null; retryAfterMs: number | null; unbilled: boolean }[] = [];
  /** Any event that can change what a provider has cached invalidates every model's slot. */
  function invalidateCache(state: "compaction" | "unobserved_call" | null) {
    cache = state;
    cacheSlots.clear();
    baselineShadow = null;
  }
  const runId = randomUUID();
  function write(record: object): void {
    if (tracePath) appendFileSync(tracePath, JSON.stringify({ runId, rule, ...record }) + "\n", { mode: 0o600 });
  }

  function makeCall(request: ModelRouteRequest, selected: ModelRef, selectedThinking: string,
    recommendation: Recommendation | undefined, policy: PolicyDecision | undefined,
    probeEstimate: ReturnType<typeof compareCalls>, latencyEstimate: ReturnType<LatencyHistory["estimate"]>,
    pinnedEstimateUsd: number | null,
    classifierOutcome?: JevDecisionOutcome | null) {
    const previous = request.failed ?? request.previous;
    const previousThinking = previous?.thinkingLevel ?? null;
    const switchPlanned = previous ? !sameModel(previous.model, selected) : false;
    const thinkingChangePlanned = Boolean(!switchPlanned && previousThinking && previousThinking !== selectedThinking);
    return {
      requestId: randomUUID(),
      taskId,
      reason: request.reason,
      selected,
      previous: previous ? modelRef(previous.model) : null,
      previousThinkingLevel: previousThinking,
      plannedThinkingLevel: selectedThinking,
      switchPlanned,
      thinkingChangePlanned,
      recommendation,
      policy,
      probeEstimate,
      ...(classifierOutcome ? {
        classifier: {
          usedJev: classifierOutcome.usedJev,
          cancelled: classifierOutcome.cancelled,
          fallbackReason: classifierOutcome.fallback?.reason ?? null,
          model: classifierOutcome.classifier ? `${classifierOutcome.classifier.provider}/${classifierOutcome.classifier.id}` : null,
          latencyMs: classifierOutcome.classifier?.latencyMs ?? null,
          costUsd: classifierOutcome.classifier?.reconciliation?.costUsd ?? null,
        },
      } : {}),
      estimationBasis: {
        proposedOutputTokens: probeEstimate.proposed?.outputTokenBasis ?? null,
        stayOutputTokens: probeEstimate.stay?.outputTokenBasis ?? null,
        budgetAdmission: "conservative_cold_upper_bound",
        cacheAssumption: probeEstimate.proposed?.cacheAssumption ?? null,
        horizon: probeEstimate.horizon ?? null,
      },
      latencyEstimate,
      pinnedEstimateUsd,
      ...(benchmark ? { benchmarkMode: runMode } : {}),
      ...(routingOff ? { routingOff } : {}),
      routingMode: policy?.mode === "active" ? "active" : engine ? "shadow" : "probe",
      switchReason: policy?.mode === "active"
        ? policy.rules.find((name) => name.startsWith("switch_")) ?? "no_model_switch"
        : "fixed_integration_rule",
      budgetBefore: budget.snapshot(ceiling),
      scope: scope.snapshot(),
      cacheEpoch,
    };
  }

  type Attempts = { responseCount: number; unverifiedResponse: boolean; payloadBytes?: number; lastStatus?: number;
    retryAfterMs?: number | null; outputCap?: { applied: boolean; field: string | null; limit: number | null };
    payloadBuilt?: boolean; refusedBeforeDispatch?: boolean };
  let pending: { call: ReturnType<typeof makeCall>; startedAt: number; prefix: ReturnType<typeof projectPrefix>;
    ledger: TaskBudget; attempts: Attempts; googleResponseIds: Set<string>; pacingId: number | null; pacingWaitMs: number;
    dispatchApi: string } | undefined;
  let internal: { requestId: string; taskId: string; ledger: TaskBudget; kind: "compaction" | "branch_summary";
    attempts: Attempts; routedModel?: string; routeCount: number } | undefined;
  const newAttempts = (): Attempts => ({ responseCount: 0, unverifiedResponse: false });

  function finishInternal(usage: ReportedUsage | null, uncertain = false) {
    if (!internal) return;
    const { requestId, taskId: owner, ledger, kind, attempts, routedModel, routeCount } = internal;
    internal = undefined;
    const reconciliation = ledger.settleRequest(requestId, usage, routeCount === 1 && routedModel ? rates.get(routedModel) : undefined,
      uncertain || attempts.unverifiedResponse || attempts.responseCount !== 1 || routeCount > 1);
    write({ type: "internal_usage", taskId: owner, requestId, kind, attempts,
      usage: usage && { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite },
      reconciliation, budgetAfter: ledger.snapshot(ceiling) });
  }

  function beginInternal(kind: "compaction" | "branch_summary") {
    finishInternal(null, true);
    const requestId = randomUUID();
    internal = { requestId, taskId, ledger: budget, kind, attempts: newAttempts(), routeCount: 0 };
    budget.beginRequest(requestId);
  }

  function resetTask() {
    taskId = randomUUID();
    scope = new ScopeTracker(prefixes, optIn ? ["README.md"] : null);
    taskCalls = [];
    taskClassifiers = [];
    taskDelegations = [];
    delegationStatuses = {};
    delegationDispatched = 0;
    taskStatus = "settled";
    taskFailures = [];
    consecutiveFailures = 0;
    transientFailure = false;
    taskTouched = false;
    referenceRequests = 0;
    taskRetries = 0;
    unverifiedCodingFloorOverride = false;
    frontierEscalated = false;
    latestRoutedModel = null;
    activeDelegations = 0;
    parentExposedPaths.clear();
    const owner = taskId;
    let journal: ReturnType<typeof createLedgerJournal> | undefined;
    budget = new TaskBudget(ledgerDirectory ? (checkpoint) => {
      journal ??= createLedgerJournal(ledgerDirectory, owner);
      journal(checkpoint);
    } : undefined);
    newTask = false;
  }
  async function resolveEngineRecommendation(input: {
    context: RoutingContext;
    promptText: string;
    registry?: ClassifierRegistry | null;
    targetBudget: TaskBudget;
    ceilingUsd: number | null;
    referenceCosts: boolean;
    codingRoute: boolean;
    subtaskId?: string;
    subtask?: SubtaskClassifierMetadata;
    signal?: AbortSignal;
  }): Promise<{ recommendation: Recommendation | undefined; jevOutcome: JevDecisionOutcome | null }> {
    if (!engine) return { recommendation: undefined, jevOutcome: null };
    if (engine.id !== "jev") {
      return { recommendation: engine.recommend(structuredClone(input.context)), jevOutcome: null };
    }
    const networkBlocked = input.codingRoute && process.env.ROUTED_HARNESS_HARBOR === "1" && !hostedCoding;
    const outcome = await recommendWithJev({
      context: input.context,
      promptText: input.promptText,
      registry: input.registry,
      policyConfig: configState.config,
      budget: input.targetBudget,
      ceilingUsd: input.ceilingUsd,
      referenceCosts: input.referenceCosts,
      networkBlocked,
      preferredProvider: process.env.ROUTED_HARNESS_JEV_PROVIDER,
      preferredId: process.env.ROUTED_HARNESS_JEV_MODEL,
      subtask: input.subtask,
      signal: input.signal,
    });
    const recSummary = outcome.classifier?.reconciliation;
    taskClassifiers.push({
      engineRequested: "jev",
      usedJev: outcome.usedJev,
      cancelled: outcome.cancelled,
      fallbackReason: outcome.fallback?.reason ?? null,
      model: outcome.classifier ? `${outcome.classifier.provider}/${outcome.classifier.id}` : null,
      latencyMs: outcome.classifier?.latencyMs ?? 0,
      costUsd: recSummary?.costUsd ?? null,
      uncertain: Boolean(recSummary?.source === "unknown" && outcome.classifier?.potentiallyBillable),
      potentiallyBillable: Boolean(outcome.classifier?.potentiallyBillable),
    });
    if (outcome.classifier) {
      write({
        type: "classifier_usage",
        taskId,
        ...(input.subtaskId ? { subtaskId: input.subtaskId } : {}),
        ...(benchmark ? { benchmarkMode: runMode } : {}),
        reason: input.context.reason,
        model: `${outcome.classifier.provider}/${outcome.classifier.id}`,
        usedJev: outcome.usedJev,
        latencyMs: outcome.classifier.latencyMs,
        upperBoundUsd: outcome.classifier.upperBoundUsd,
        usage: outcome.classifier.usage,
        reconciliation: outcome.classifier.reconciliation,
        potentiallyBillable: outcome.classifier.potentiallyBillable,
        stateSha256: outcome.classifier.stateSha256,
        ...(outcome.classifier.answers ? { answers: outcome.classifier.answers } : {}),
        budgetAfter: input.targetBudget.snapshot(input.ceilingUsd, input.referenceCosts),
      });
    }
    if (outcome.fallback) {
      write({
        type: "router_fallback",
        taskId,
        ...(input.subtaskId ? { subtaskId: input.subtaskId } : {}),
        ...(benchmark ? { benchmarkMode: runMode } : {}),
        engineRequested: "jev",
        fallbackEngine: outcome.fallback.fallbackEngine,
        reason: outcome.fallback.reason,
        cancelled: outcome.cancelled,
        ...(outcome.fallback.detail ? { detail: outcome.fallback.detail } : {}),
        latencyMs: outcome.classifier?.latencyMs ?? 0,
      });
    }
    return { recommendation: outcome.recommendation, jevOutcome: outcome };
  }
  async function runSubtaskDelegation(input: Parameters<typeof evaluateSubtaskDelegation>[0]) {
    const result = await evaluateSubtaskDelegation(input);
    if (input.delegationReason === "autonomous_tool") {
      delegationStatuses[result.status] = (delegationStatuses[result.status] ?? 0) + 1;
    }
    return result;
  }
  async function evaluateSubtaskDelegation(input: {
    spec: SubtaskSpec;
    delegationReason: "operator_requested" | "autonomous_tool";
    parentTaskId: string;
    parentBudget: TaskBudget;
    parentModel: PolicyModel | null;
    ctx: Pick<ExtensionToolContext, "modelRegistry" | "signal">;
    signal?: AbortSignal;
  }) {
    const { spec, delegationReason, parentTaskId, parentBudget, parentModel, ctx } = input;
    const subtaskId = randomUUID();
    const base = {
      type: "subtask", parentTaskId, subtaskId, delegationReason,
      ...(benchmark ? { benchmarkMode: runMode } : {}),
    };
    const isAutonomous = delegationReason === "autonomous_tool";
    const rawSpecBytes = Buffer.byteLength(JSON.stringify(spec));
    const freshSkeleton = {
      parentMessagesCopied: 0, userMessages: 1, snapshots: spec.files.length,
      fileReferences: spec.filePaths?.length ?? 0, specBytes: rawSpecBytes,
      tools: [], maxOutputTokens: spec.maxOutputTokens, timeoutMs: spec.timeoutMs,
    };
    if (isAutonomous && benchmark && benchmarkPin) {
      write({ ...base, fresh: freshSkeleton, status: "benchmark_pinned_disabled" });
      return {
        status: "benchmark_pinned_disabled", text: null as string | null,
        errorCategory: "policy_rejected" as const,
        message: "Autonomous delegation is disabled when the benchmark model is pinned.",
      };
    }
    if (routingOff || (isAutonomous && (!codingTask || activeDelegations > 0))) {
      const status = activeDelegations > 0 ? "recursive_delegation_blocked" : "delegation_unavailable";
      write({ ...base, fresh: freshSkeleton, status });
      return {
        status, text: null as string | null, errorCategory: "policy_rejected" as const,
        message: activeDelegations > 0 ? "Recursive delegation is disabled." : "Delegation is unavailable right now.",
      };
    }
    let effectiveSpec = spec;
    let resolvedFileRefPaths: string[] = [];
    let resolvedSpecBytes = rawSpecBytes;
    let trustedPaths: readonly string[] | null = null;
    if (coding && codingTask) {
      const requestedPaths = [...spec.files.map((entry) => entry.path), ...(spec.filePaths ?? [])];
      for (const path of requestedPaths) {
        if (!codingTask.permitted(path, "read")) {
          scope.observeVerified(null);
          write({ ...base, fresh: freshSkeleton, status: "path_denied" });
          return {
            status: "path_denied", text: null as string | null, errorCategory: "policy_rejected" as const,
            message: "Coding task file access denied for delegated file path.",
          };
        }
      }
      if (spec.filePaths?.length) {
        let resolvedBundle;
        try {
          resolvedBundle = resolveSubtaskFiles(spec, (path) => codingTask!.read(path), MAX_RESOLVED_SUBTASK_BYTES);
        } catch (error) {
          const isPolicyDeny = !(error instanceof CodingToolError) || error.outcome.category === "policy_rejected";
          const status = isPolicyDeny ? "path_denied" : "file_read_failed";
          write({ ...base, fresh: freshSkeleton, status });
          return {
            status, text: null as string | null,
            errorCategory: (isPolicyDeny ? "policy_rejected" : "validation_error"),
            message: error instanceof Error ? error.message : "Coding task file access denied for delegated file path.",
          };
        }
        if (!resolvedBundle) {
          write({ ...base, fresh: freshSkeleton, status: "resolved_spec_too_large" });
          return {
            status: "resolved_spec_too_large", text: null as string | null,
            errorCategory: "validation_error" as const,
            message: "Resolved delegated files exceed the bounded child context limit.",
          };
        }
        effectiveSpec = resolvedBundle.resolved;
        resolvedFileRefPaths = resolvedBundle.resolvedFromFilePaths;
        resolvedSpecBytes = resolvedBundle.resolvedBytes;
      }
      if (effectiveSpec.files.length) scope.observeVerified(effectiveSpec.files.map((entry) => entry.path));
      if (scope.snapshot().classification === "ordinary") {
        trustedPaths = effectiveSpec.files.length
          ? effectiveSpec.files.map((entry) => entry.path)
          : codingTask.verifiedOrdinaryPaths(prefixes);
      }
    } else if (referenceDelegate && trustedReadme) {
      trustedPaths = ["README.md"];
    }
    const candidates = (configState.config?.models ?? []).flatMap((entry) => {
      const physical = ctx.modelRegistry.find(entry.provider, entry.id);
      if (!physical || physical.api === "pi-virtual" || !ctx.modelRegistry.hasConfiguredAuth(physical)) return [];
      if (coding) {
        if (hostedCoding) {
          if (!hostedCodingModels.some((allowed) => sameModel(allowed, physical)
            && physical.api === allowed.api && physical.baseUrl === allowed.baseUrl)) return [];
        } else if (physical.api !== localCodingApi) {
          return [];
        }
      }
      return [{ physical, thinkingLevels: getSupportedThinkingLevels(physical),
        rates: rates.get(`${physical.provider}/${physical.id}`) }];
    });
    const settings = optIn || coding ? pi.getSettings() : undefined;
    const referenceMode = (referenceDelegate && trustedReadme) || hostedCoding;
    const delegateEnforce = coding ? {
      journalEnabled: Boolean(ledgerDirectory && tracePath),
      boundedTransport: boundedTransport(settings),
      referenceCoding: hostedCoding,
      codingTask: true,
    } : referenceDelegate && trustedReadme ? {
      journalEnabled: Boolean(ledgerDirectory && tracePath),
      boundedTransport: boundedTransport(settings),
      referenceProbe: true,
    } : undefined;
    const delegateCeiling = referenceMode ? configState.config?.referenceCostCeilingUsd ?? null : ceiling;
    const { routingContext } = buildSubtaskRoutingContext(effectiveSpec, {
      configState, scope: scope.snapshot(), enforce: delegateEnforce, trustedPaths,
    });
    const { recommendation: subtaskRecommendation } = await resolveEngineRecommendation({
      context: routingContext,
      promptText: `${effectiveSpec.reason} ${effectiveSpec.instructions}`,
      registry: ctx.modelRegistry as unknown as ClassifierRegistry,
      targetBudget: parentBudget,
      ceilingUsd: delegateCeiling,
      referenceCosts: Boolean(referenceMode),
      codingRoute: Boolean(coding),
      subtaskId,
      subtask: {
        reason: effectiveSpec.reason,
        instructions: effectiveSpec.instructions,
        inlineBytes: rawSpecBytes,
        fileCount: effectiveSpec.files.length,
        fileRefCount: resolvedFileRefPaths.length,
      },
      signal: input.signal ?? ctx.signal,
    });
    const budgetBefore = parentBudget.snapshot(delegateCeiling, Boolean(referenceMode));
    const plan = planSubtask(effectiveSpec, {
      engine, recommendation: subtaskRecommendation, configState, candidates, scope: scope.snapshot(), budget: budgetBefore,
      latency: (model, thinking) => estimateLatency({ model, thinking }),
      enforce: delegateEnforce,
      trustedPaths,
    });
    const latencyLimit = configState.config?.latencyTargetMs;
    const executionSpec = { ...effectiveSpec, timeoutMs: Math.min(effectiveSpec.timeoutMs, Math.floor(latencyLimit ?? effectiveSpec.timeoutMs)) };
    const fresh = {
      parentMessagesCopied: 0, userMessages: plan.context.messages.length,
      snapshots: effectiveSpec.files.length, fileReferences: resolvedFileRefPaths.length,
      inlineFiles: spec.files.length, specBytes: rawSpecBytes, resolvedSpecBytes,
      tools: [], maxOutputTokens: effectiveSpec.maxOutputTokens, timeoutMs: executionSpec.timeoutMs,
    };
    const trace = { ...base, fresh, policy: plan.policy, selected: plan.policy.approved };
    const approved = plan.policy.approved;
    const candidate = approved && candidates.find(({ physical }) =>
      physical.provider === approved.model.provider && physical.id === approved.model.id);
    const bound = candidate && plan.policy.evidence.preDispatch.find(({ model }) =>
      model === `${candidate.physical.provider}/${candidate.physical.id}`)?.assessment?.economics.proposed?.modeledColdCostUsd;
    if (!plan.policy.dispatchReady || !approved || !candidate || !candidate.rates || delegateCeiling === null
      || latencyLimit == null || executionSpec.timeoutMs < 1 || bound === undefined) {
      write({ ...trace, status: "dispatch_blocked", budgetBefore, reservedUsd: 0, budgetAfter: budgetBefore });
      return {
        status: "dispatch_blocked", text: null as string | null, errorCategory: "policy_rejected" as const,
        message: "Subtask evaluated. Child dispatch is disabled or policy prerequisites are missing.",
      };
    }
    const comparison = isAutonomous ? compareDelegationEconomics({
      spec: executionSpec, policy: plan.policy, parentModel,
      parentRates: parentModel ? rates.get(`${parentModel.provider}/${parentModel.id}`) : undefined,
      resolvedFileRefPaths,
      alreadyExposedPaths: parentExposedPaths,
      expectedOutputTokens: calibration.expectedOutput(
        { model: `${approved.model.provider}/${approved.model.id}`, thinking: approved.thinkingLevel }, executionSpec.maxOutputTokens) ?? null,
      parentRepeatsResult: routingContext.workType !== "routine_exploration",
    }) : null;
    if (comparison && !comparison.economical) {
      write({ ...trace, comparison, status: "delegation_uneconomical", budgetBefore, reservedUsd: 0, budgetAfter: budgetBefore });
      return {
        status: "delegation_uneconomical", text: null as string | null, errorCategory: "policy_rejected" as const,
        comparison,
        message: `Delegation skipped (${comparison.reason}). Perform this step directly.`,
      };
    }
    if (codingTask) codingTask.checkTime();
    // Child calls use the same provider quota as parent calls. Delegation is optional, so it never waits for the quota.
    const childProvider = approved.model.provider;
    const childTokens = plan.policy.evidence.preDispatch.find(({ model }) =>
      model === `${candidate.physical.provider}/${candidate.physical.id}`)?.assessment?.economics.proposed;
    const childPacing = pacer.enabled
      ? pacer.assess(childProvider, (childTokens?.prefixTokens ?? 0) + executionSpec.maxOutputTokens) : null;
    if (childPacing && (childPacing.impossible || childPacing.waitMs > 0)) {
      write({ ...trace, ...(comparison ? { comparison } : {}), status: "rate_limit_deferred", pacing: childPacing,
        budgetBefore, reservedUsd: 0, budgetAfter: budgetBefore });
      return {
        status: "rate_limit_deferred", text: null as string | null, errorCategory: "policy_rejected" as const,
        message: "Delegation skipped: the child provider's request quota is in use. Perform this step directly.",
      };
    }
    const childPacingId = pacer.enabled
      ? pacer.reserve(childProvider, (childTokens?.prefixTokens ?? 0) + executionSpec.maxOutputTokens) : null;
    activeDelegations++;
    // Written before sending, so an interrupted child still leaves evidence that delegation passed every gate.
    write({ ...base, type: "subtask_admitted", selected: approved });
    let childUsageTokens: number | null | "keep" = "keep";
    try {
      const outcome = await runBoundedChild({
        spec: executionSpec, approved, physical: candidate.physical, rates: candidate.rates, subtaskId, budget: parentBudget,
        ceilingUsd: delegateCeiling, upperBoundUsd: bound, signal: input.signal ?? ctx.signal, reference: Boolean(referenceMode),
        allowResolvedSize: resolvedFileRefPaths.length > 0, holdOverload: Boolean(configState.config?.retry?.maxAttempts),
        stream: (model, context, options) => ctx.modelRegistry.streamSimple(model, context, options),
      });
      // reservedUsd is zero only when the child was refused before sending, so nothing used the provider's quota.
      if (isAutonomous && outcome.reservedUsd > 0) delegationDispatched++;
      childUsageTokens = outcome.reservedUsd === 0 ? null : outcome.usage ? outcome.usage.totalTokens : "keep";
      if (outcome.status === "rate_limited") pacer.noteRateLimited(childProvider, null);
      else if (outcome.status === "completed") pacer.noteSuccess(childProvider);
      if (isAutonomous && (outcome.reservedUsd > 0 || outcome.reconciliation)) {
        taskDelegations.push({
          subtaskId, model: `${approved.model.provider}/${approved.model.id}`,
          thinkingLevel: approved.thinkingLevel, status: outcome.status,
          costUsd: outcome.reconciliation?.costUsd ?? null,
          directParentEstimatedUsd: comparison?.directParentEstimatedUsd ?? null,
          netSavingsUsd: comparison?.netSavingsUsd ?? null,
        });
      }
      write({ ...trace, ...(comparison ? { comparison } : {}), ...outcome });
      return {
        ...outcome, subtaskId, selectedModel: `${approved.model.provider}/${approved.model.id}`,
        thinkingLevel: approved.thinkingLevel, comparison,
        errorCategory: outcome.status === "timeout" || outcome.status === "budget_blocked"
          ? "runtime_limit" as const : "execution_failed" as const,
        message: outcome.text ?? `Subtask ended with status ${outcome.status}.`,
      };
    } finally {
      activeDelegations--;
      if (childPacingId !== null) pacer.settle(childProvider, childPacingId, childUsageTokens);
    }
  }
  if (coding) {
    installCodingTools(pi, getCodingTask);
    pi.registerTool({
      name: "task_delegate",
      label: "Delegate bounded subtask",
      description: "Delegate an independent, tool-free routine subtask (summarization, docs, or info extraction) to a fresh context when economically justified. Prefer passing unread workspace-relative filePaths instead of reading large files into the parent context first.",
      promptSnippet: "Delegate an independent, tool-free routine subtask (summarization, extraction, or docs) when economically justified.",
      promptGuidelines: [
        "Use task_delegate only for independent routine summarization, documentation, or info extraction that does not require tools or the full repository.",
        "When delegating unread repository files, pass workspace-relative filePaths instead of reading their full contents into parent context first.",
        "Do not force delegation for small inline tasks or files you have already read in full; inspect task_list byte sizes and skip delegation if direct execution is cheaper.",
      ],
      parameters: Type.Object({
        reason: Type.String(),
        instructions: Type.String(),
        context: Type.String(),
        files: Type.Optional(Type.Array(Type.Object({ path: Type.String(), content: Type.String() }), { maxItems: 8 })),
        filePaths: Type.Optional(Type.Array(Type.String(), { maxItems: 8 })),
        maxOutputTokens: Type.Integer({ minimum: 1, maximum: 1024 }),
        timeoutMs: Type.Integer({ minimum: 1, maximum: 120000 }),
      }),
      executionMode: "sequential",
      async execute(_id, params, signal, _onUpdate, ctx) {
        const spec = parseSubtask(params, { allowFilePaths: true });
        if (!spec) {
          delegationStatuses.invalid_spec = (delegationStatuses.invalid_spec ?? 0) + 1;
          write({ type: "subtask", parentTaskId: taskId, subtaskId: randomUUID(), delegationReason: "autonomous_tool", status: "invalid_spec" });
          return {
            content: [{ type: "text" as const, text: "Invalid subtask specification." }],
            details: { outcome: { category: "validation_error", tool: "task_delegate", executed: false } },
            isError: true,
          };
        }
        try {
          const task = getCodingTask();
          const result = await runSubtaskDelegation({
            spec, delegationReason: "autonomous_tool", parentTaskId: taskId,
            parentBudget: budget, parentModel: latestRoutedModel, ctx, signal,
          });
          if (result.status === "completed" && result.text) {
            return {
              content: [{ type: "text" as const, text: result.text }],
              details: {
                outcome: { category: "passed", tool: "task_delegate", executed: true, workspaceRevision: task.currentWorkspaceRevision() },
                subtaskId: result.subtaskId,
                model: result.selectedModel,
                thinkingLevel: result.thinkingLevel,
                comparison: result.comparison ?? null,
                costUsd: result.reconciliation?.costUsd ?? null,
              },
            };
          }
          return {
            content: [{ type: "text" as const, text: result.message }],
            details: {
              outcome: {
                category: result.errorCategory, tool: "task_delegate",
                executed: result.errorCategory === "execution_failed",
              },
              ...(result.comparison ? { comparison: result.comparison } : {}),
            },
            isError: true,
          };
        } catch (error) {
          if (error instanceof CodingToolError) {
            return {
              content: [{ type: "text" as const, text: error.message }],
              details: { outcome: error.outcome },
              isError: true,
            };
          }
          throw error;
        }
      },
    });
  }
  pi.on("session_start", (_event, ctx) => {
    finishInternal(null, true);
    resetTask();
    history.clear();
    proposedCompaction = undefined;
    lastRoute = undefined;
    invalidateCache(null);
    cacheEpoch++;
    write({ type: "extension_loaded", model: coding ? "routed-harness/coding" : "routed-harness/probe" });
    if (policyDiagnostic && (optIn || coding)) {
      write({ type: "policy_init_blocked", taskId, ...policyDiagnostic });
    }
    if (coding) {
      codingTask = undefined;
      codingInitFailure = undefined;
      pi.setActiveTools(codingTools);
      const path = process.env.ROUTED_HARNESS_TASK_MANIFEST;
      const harborJson = ctx.mode === "json" && process.env.ROUTED_HARNESS_HARBOR === "1";
      const recordInitFailure = (phase: string, reason: string) => {
        codingInitFailure = { phase, reason };
        write({ type: "coding_init_blocked", taskId, phase, reason });
      };
      if ((ctx.mode !== "print" && !harborJson) || !isCoding(ctx.model)) return;
      if (referenceProbe) return recordInitFailure("precondition", "ROUTED_HARNESS_REFERENCE_PROBE cannot be enabled in coding mode.");
      if (!path) return recordInitFailure("precondition", "Missing ROUTED_HARNESS_TASK_MANIFEST.");
      if (runMode !== undefined && (!benchmark || !hostedCoding)) {
        return recordInitFailure("precondition", "Benchmark mode requires hosted coding mode.");
      }
      const hostedEngine = process.env.ROUTED_HARNESS_ENGINE;
      if (hostedCoding && (!harborJson || (hostedEngine !== "rules" && hostedEngine !== "weighted" && hostedEngine !== "jev"))) {
        return recordInitFailure("precondition", "Hosted coding requires Harbor JSON mode and engine rules, weighted, or jev.");
      }
      let phase = "manifest_read";
      try {
        const rawManifest = readFileSync(path, "utf8");
        phase = "manifest_json";
        const manifest = JSON.parse(rawManifest);
        phase = "coding_task_init";
        codingTask = new CodingTask(ctx.cwd, manifest, harborJson,
          (paths) => scope.observeVerified(paths));
        const verifiedInitialPaths = codingTask.verifiedOrdinaryPaths(prefixes, process.env.ROUTED_HARNESS_SCOPE_AUDIT !== "0");
        if (verifiedInitialPaths) scope = new ScopeTracker(prefixes, verifiedInitialPaths);
        const audit = codingTask.scopeEvidence();
        if (audit) write({ type: "scope_audit", taskId, result: audit.result, basis: audit.basis ?? null, entries: audit.entries,
          matched: audit.matched, startingScope: scope.snapshot().classification });
        installTaskTestTool(pi, getCodingTask, codingTask.testNames());
        const unavailable = delegationUnavailable();
        write({ type: "delegation_availability", taskId, tool: "task_delegate", available: unavailable === null, reason: unavailable });
      } catch (error) {
        recordInitFailure(phase, safeErrorReason(error, "Coding task initialization failed."));
      }
    }
  });
  pi.on("before_agent_start", (_event, ctx) => {
    finishInternal(null, true);
    if (coding) {
      if (!codingTask || !isCoding(ctx.model)) ctx.abort();
      return;
    }
    if (newTask) resetTask();
  });
  if (coding) pi.on("user_bash", () => ({
    result: { output: "Shell access is disabled in coding mode.", exitCode: 1, cancelled: false, truncated: false },
  }));
  pi.on("tool_call", (event, ctx) => {
    if (coding) {
      if (codingTask && isCoding(ctx.model) && ctx.cwd === codingTask.root && codingTools.includes(event.toolName)) return;
      if (codingTask?.repositoryMode) scope.observeVerified(null);
      write({ type: "coding_tool_blocked", taskId, rule: "coding_tool_allowlist" });
      return { block: true, reason: "Coding mode permits only its workspace tools." };
    }
    scope.observe(event.toolName, event.input, ctx.cwd);
    if (ctx.model?.provider === "routed-harness" && !isProbeRead(event.toolName, event.input, ctx.cwd)) {
      write({ type: "probe_tool_blocked", taskId, reason: "outside_readme_probe" });
      return { block: true, reason: "The integration probe permits reading only README.md." };
    }
  });
  pi.on("tool_result", (event) => {
    if (!coding) return;
    if (!event.isError && event.details && typeof event.details === "object") {
      const details = event.details as { path?: unknown; paths?: unknown };
      if (event.toolName === "task_read" && typeof details.path === "string") {
        parentExposedPaths.add(details.path.toLowerCase());
      } else if (event.toolName === "task_read_many" && Array.isArray(details.paths)) {
        for (const path of details.paths) {
          if (typeof path === "string") parentExposedPaths.add(path.toLowerCase());
        }
      }
      return;
    }
    if (!event.isError) return;
    const existingOutcome = event.details && typeof event.details === "object" && "outcome" in event.details
      ? (event.details as { outcome?: { category?: unknown } }).outcome : undefined;
    if (existingOutcome?.category === "validation_error") taskRetries++;
    if (existingOutcome) return;
    const text = event.content.map((part) => (part.type === "text" ? part.text : "")).join(" ");
    if (text.startsWith("Coding mode permits only its workspace tools.") || text.startsWith("Coding task test is not allowed.")) {
      return {
        details: {
          outcome: { category: "policy_rejected", tool: event.toolName, executed: false },
        },
      };
    }
  });
  pi.on("cache_warming_decision", (_event, ctx) => {
    if (isAuto(ctx.model)) return { action: "stop" };
  });
  pi.on("session_before_compact", (event, ctx) => {
    if (isAuto(ctx?.model)) {
      // Pi's own summarizer would need an unrouted model call while another request may be reserved. Supply the summary instead.
      const { preparation } = event;
      const messages = [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages];
      const limits = codingTask?.snapshot();
      const summary = history.summarize(messages, [
        `Protected-work scope: ${scope.snapshot().classification}.`,
        ...(limits ? [`Workspace revision ${limits.workspaceRevision}. Turns used: ${limits.turns} of ${limits.maxTurns}.`] : []),
      ], preparation.previousSummary);
      proposedCompaction = { messages, summary };
      return { compaction: { summary, firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore,
        details: { source: compactionSource } } };
    }
    invalidateCache("compaction");
    cacheEpoch++;
    beginInternal("compaction");
  });
  pi.on("session_compact", (event) => {
    invalidateCache("compaction");
    cacheEpoch++;
    parentExposedPaths.clear();
    const { summary, tokensBefore, details } = event.compactionEntry as { summary?: string; tokensBefore?: number; details?: unknown };
    const proposed = proposedCompaction;
    proposedCompaction = undefined;
    if (proposed && event.fromExtension && proposed.summary === summary
      && (details as { source?: unknown } | undefined)?.source === compactionSource) {
      history.commit(proposed.messages, summary);
      // The request already routed was priced on the old prompt; the new epoch marks its estimate stale when it settles.
      write({ type: "compaction", taskId, reason: event.reason, source: compactionSource, tokensBefore, summaryBytes: Buffer.byteLength(summary),
        messagesReplaced: proposed.messages.length, modelCalls: 0, costUsd: 0, cacheEpoch, routedRequestInFlight: pending?.call.requestId ?? null,
        scope: scope.snapshot().classification, budgetAfter: budget.snapshot(ceiling) });
      return;
    }
    if (!internal) beginInternal("compaction");
    finishInternal(event.compactionEntry.usage ?? null, event.fromExtension);
  });
  pi.on("session_compact_failed", () => {
    proposedCompaction = undefined;
    finishInternal(null, true);
  });
  pi.on("session_before_tree", ({ preparation }, ctx) => {
    if (preparation.userWantsSummary && isAuto(ctx.model)) return { cancel: true };
    if (preparation.userWantsSummary && preparation.entriesToSummarize.length) beginInternal("branch_summary");
  });
  pi.on("session_tree", (event) => {
    if (!internal && event.summaryEntry) beginInternal("branch_summary");
    history.clear();
    if (internal?.kind === "branch_summary") finishInternal(event.summaryEntry?.usage ?? null, event.fromExtension ?? false);
    invalidateCache("unobserved_call");
    cacheEpoch++;
  });
  pi.on("session_shutdown", () => {
    codingTask?.close();
    finishInternal(null, true);
    finishPending();
  });
  pi.on("before_provider_request", ({ payload }, ctx) => {
    const attempts = internal?.attempts ?? pending?.attempts;
    if (!attempts) return;
    attempts.payloadBuilt = true;
    let outgoing: unknown = payload;
    const cap = configState.config?.reservation?.maxOutputTokens ?? null;
    if (cap !== null && pending && !internal) {
      const { provider, id } = pending.call.selected;
      const api = ctx.modelRegistry.find(provider, id)?.api;
      const result = applyOutputCap(payload, api, cap);
      attempts.outputCap = { applied: result.applied, field: result.field, limit: result.limit };
      if (result.applied) outgoing = result.payload;
      // The reservation assumed this cap. Pi swallows errors thrown by this hook and would send the original payload,
      // so failing closed means aborting the run and, where cancellation travels in the payload, replacing it.
      else {
        attempts.refusedBeforeDispatch = true;
        ctx.abort();
        return unsendablePayload(payload, api);
      }
    }
    const serialized = JSON.stringify(outgoing);
    if (serialized !== undefined) attempts.payloadBytes = Buffer.byteLength(serialized);
    if (outgoing !== payload) return outgoing;
  });
  pi.on("after_provider_response", ({ status, headers }) => {
    const attempts = internal?.attempts ?? pending?.attempts;
    if (!attempts) return;
    attempts.responseCount++;
    attempts.unverifiedResponse ||= status < 200 || status >= 300;
    attempts.lastStatus = status;
    if (status === 429 || status >= 500) {
      const retryAfter = classifyFailure({ status, headers, producedOutput: false }).retryAfterMs;
      if (retryAfter !== null) attempts.retryAfterMs = retryAfter;
    }
  });
  pi.on("provider_stream_event", ({ provider, model, data }) => {
    if (!pending || internal || provider !== "google" || pending.call.selected.provider !== provider
      || pending.call.selected.id !== model || !data || typeof data !== "object") return;
    const id = (data as { responseId?: unknown }).responseId;
    if (typeof id === "string" && id && pending.googleResponseIds.size < 2) pending.googleResponseIds.add(id);
  });
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant" || !pending) return;
    const { call, startedAt, prefix, ledger, attempts, googleResponseIds, pacingId, pacingWaitMs, dispatchApi } = pending;
    pending = undefined;
    const dispatched = { provider: message.provider, id: message.model };
    const matched = sameModel(call.selected, dispatched);
    const { input, output, totalTokens, cacheRead, cacheWrite, cacheWrite1h, reasoning } = message.usage;
    const hasUsage = matched && (call.routingMode !== "active" || totalTokens > 0) && (
      (message.stopReason !== "error" && message.stopReason !== "aborted") ||
      input > 0 || output > 0 || totalTokens > 0 || cacheRead > 0 || cacheWrite > 0
    );
    const target = { model: `${message.provider}/${message.model}`, thinking: message.thinkingLevel ?? "unknown" };
    const actualLatency = matched ? message.durationMs ?? performance.now() - startedAt : null;
    // Gemini's Pi adapter emits stream events but has no success HTTP callback.
    // A finished matching stream identifies one logical response in retry-off active mode.
    const googleStreamMatched = call.routingMode === "active" && matched && target.model.startsWith("google/")
      && attempts.responseCount === 0 && googleResponseIds.size === 1 && Boolean(message.responseId && googleResponseIds.has(message.responseId));
    const producedOutput = hasUsage || (Array.isArray(message.content) && message.content.length > 0);
    // Two cases prove nothing was sent: this router aborted the request itself, or an adapter that always builds its
    // payload before sending failed without ever building one. Anything else stays unknown.
    const notDispatched = !producedOutput && attempts.responseCount === 0 && googleResponseIds.size === 0
      ? attempts.refusedBeforeDispatch ? "output_cap_unenforceable"
        : !attempts.payloadBuilt && message.stopReason === "error" && payloadHookApis.has(dispatchApi)
          ? "client_failure_before_payload" : null
      : null;
    const failure: FailureClassification | null = message.stopReason === "error" && matched && !notDispatched
      ? classifyFailure({ status: attempts.lastStatus ?? null, errorMessage: message.errorMessage, producedOutput,
        headers: attempts.retryAfterMs != null ? { "retry-after-ms": String(attempts.retryAfterMs) } : undefined })
      : null;
    // A request rejected before generation (HTTP 429, other 4xx/5xx with no usage or content) was not billed.
    const unbilled = Boolean(failure && attempts.responseCount <= 1 && googleResponseIds.size === 0
      && isUnbilledRejection(failure, { producedOutput }));
    const settledAtZero = unbilled || Boolean(notDispatched);
    const reservedBoundUsd = call.probeEstimate.proposed?.modeledColdCostUsd ?? null;
    // An overloaded provider that returned nothing: hold the admitted estimate so a bounded retry can still run.
    const unverifiedBoundUsd = isHeldOverload(failure, { responses: attempts.responseCount, producedOutput: producedOutput || googleResponseIds.size > 0 })
      && configState.config?.retry?.maxAttempts
      ? reservedBoundUsd : null;
    const reconciled = settledAtZero ? ledger.settleRejected(call.requestId)
      : unverifiedBoundUsd !== null ? ledger.settleUnverified(call.requestId, unverifiedBoundUsd) : ledger.settleRequest(call.requestId, hasUsage ? message.usage : null, rates.get(target.model),
      (attempts.responseCount !== 1 && !googleStreamMatched) || googleResponseIds.size > 1 || attempts.unverifiedResponse
      || message.stopReason === "error" || message.stopReason === "aborted");
    const stale = cacheEpoch !== call.cacheEpoch;
    const projectedInputTokens = prefix.reduce((sum, part) => sum + part.tokens, 0);
    const succeeded = hasUsage && message.stopReason !== "error" && message.stopReason !== "aborted";
    const providerKey = call.selected.provider;
    if (pacingId !== null) pacer.settle(providerKey, pacingId, settledAtZero ? null : hasUsage ? totalTokens : "keep");
    if (failure) {
      taskFailures.push({ kind: failure.kind, status: failure.status, retryAfterMs: failure.retryAfterMs, unbilled });
      consecutiveFailures++;
      if (failure.kind === "rate_limited" || failure.kind === "overloaded") {
        transientFailure = true;
        pacer.noteRateLimited(providerKey, failure.retryAfterMs);
      }
    } else if (message.stopReason !== "error" && message.stopReason !== "aborted") {
      consecutiveFailures = 0;
      pacer.noteSuccess(providerKey);
    }
    if (configState.config?.reservation && reservedBoundUsd !== null && reconciled?.costUsd != null && reconciled.costUsd > reservedBoundUsd) {
      // The input estimate is calibrated, not enforceable. Record the breach; the next assessment already uses actual spend.
      write({ type: "reservation_breach", requestId: call.requestId, taskId, reservedUsd: reservedBoundUsd, actualUsd: reconciled.costUsd });
    }
    if (succeeded && !stale) {
      const rate = rates.get(target.model);
      const observation: CacheObservation = { target, prefix, observedAt: performance.now(),
        // Implicit-cache providers cache the whole prompt after a call; explicit-write providers report what they wrote.
        reusableTokens: rate?.cacheMode === "write" ? cacheRead + cacheWrite : input + cacheRead + cacheWrite };
      cache = observation;
      cacheSlots.set(slotKey(target), observation);
      calibration.observeInput(target.model, projectedInputTokens, input + cacheRead + cacheWrite);
      calibration.observeOutput(target, output);
      const candidate = call.probeEstimate.proposed?.cacheCandidateTokens ?? 0;
      if (candidate > 0) calibration.observeReuse(target.model, candidate, cacheRead);
      // What staying pinned to A would have found warm: the whole previous prompt, valid for A's TTL.
      if (baseline) baselineShadow = { target: { model: `${baseline.provider}/${baseline.id}`, thinking: "default" }, prefix,
        observedAt: performance.now(), reusableTokens: input + cacheRead + cacheWrite };
    } else if (!stale && !settledAtZero) {
      invalidateCache("unobserved_call");
    }
    if (matched && message.durationMs !== undefined && message.stopReason !== "error" && message.stopReason !== "aborted") {
      latency.observe(target, message.durationMs);
    }
    const estimate = call.probeEstimate.proposed;
    if (matched && hasUsage) {
      const cost = message.usage.cost;
      taskCalls.push({ model: target.model, pinnedEstimateUsd: call.pinnedEstimateUsd,
        reportedUsd: cost?.totalFromProvider === true && Number.isFinite(cost.total) && cost.total >= 0 ? cost.total : null,
        outputTokenBasis: estimate?.outputTokenBasis ?? null,
        horizon: call.probeEstimate.horizon ?? null });
    }
    if (!matched || message.stopReason === "error" || message.stopReason === "aborted") {
      taskStatus = attempts.refusedBeforeDispatch ? "blocked"
        : message.stopReason === "aborted" ? "aborted"
        : failure?.kind === "rate_limited" ? "rate_limited"
          : failure?.kind === "overloaded" ? "provider_unavailable" : "error";
      if (message.stopReason === "error") taskRetries++;
    } else if (transientFailure && succeeded) {
      // A bounded retry recovered: the transient failure is recorded in the trace but no longer defines the task outcome.
      transientFailure = false;
      if (taskStatus === "rate_limited" || taskStatus === "provider_unavailable" || taskStatus === "error") taskStatus = "settled";
    }
    write({
      type: "call",
      ...call,
      dispatched,
      matched,
      switched: matched ? call.switchPlanned : null,
      thinkingChanged: matched
        ? Boolean(!call.switchPlanned && call.previousThinkingLevel && message.thinkingLevel
          && call.previousThinkingLevel !== message.thinkingLevel)
        : null,
      effectiveThinkingLevel: matched ? message.thinkingLevel ?? null : null,
      providerThinkingLevel: matched ? message.providerThinkingLevel ?? null : null,
      stopReason: message.stopReason,
      usage: hasUsage ? { input, output, totalTokens, cacheRead, cacheWrite, cacheWrite1h, reasoning } : null,
      latencyMs: actualLatency,
      latencySource: matched ? (message.durationMs === undefined ? "route_to_message_end" : "pi_response") : null,
      attempts: { ...attempts, responseEvidence: googleStreamMatched ? "matched_google_stream" : "http_callbacks" },
      failure: failure ? { kind: failure.kind, status: failure.status, retryAfterMs: failure.retryAfterMs, unbilledRejection: unbilled,
        consecutiveFailures } : null,
      ...(notDispatched ? { notDispatched } : {}),
      pacing: pacer.enabled ? { waitedMs: pacingWaitMs, window: pacer.snapshot(providerKey) } : null,
      budgetAfter: ledger.snapshot(ceiling),
      reconciliation: {
        ...reconciled,
        piCatalogEstimateUsd: hasUsage && message.usage.cost?.totalFromProvider !== true ? message.usage.cost?.total ?? null : null,
        cacheInvalidatedAfterEstimate: stale,
        projectedInputTokens,
        projectedInputDelta: !stale && hasUsage
          ? input + cacheRead + cacheWrite - projectedInputTokens : null,
        costDeltaUsd: !stale && estimate && (reconciled.source === "operator_rate_card_estimate"
          || reconciled.source === "published_reference_estimate")
          ? reconciled.costUsd - estimate.cost.totalUsd : null,
        tokenDeltas: !stale && estimate && hasUsage ? {
          input: input - estimate.tokens.input, output: output - estimate.tokens.output,
          cacheRead: cacheRead - estimate.tokens.cacheRead, cacheWrite: cacheWrite - estimate.tokens.cacheWrite,
        } : null,
        latencyDeltaMs: call.latencyEstimate && message.durationMs !== undefined && matched
          ? message.durationMs - call.latencyEstimate.estimatedMs : null,
      },
    });
  });
  function finishPending() {
    if (!pending) return;
    const { call, ledger } = pending;
    const reconciliation = ledger.settleRequest(call.requestId, null);
    invalidateCache("unobserved_call");
    taskStatus = "unobserved";
    write({ type: "call_unobserved", ...call, reconciliation, budgetAfter: ledger.snapshot(ceiling) });
    pending = undefined;
  }
  pi.on("agent_settled", (event) => {
    newTask = true;
    codingTask?.close();
    finishInternal(null, true);
    finishPending();
    if (!taskTouched) return;
    const snapshot = budget.snapshot(ceiling);
    const totalInput = snapshot.tokens.input + snapshot.tokens.cacheRead + snapshot.tokens.cacheWrite;
    const mix: Record<string, number> = Object.create(null);
    for (const { model } of taskCalls) mix[model] = (mix[model] ?? 0) + 1;
    const accountingComplete = !snapshot.unknownCalls && !snapshot.unverifiedCalls && !snapshot.pendingCalls
      && !snapshot.journalFailed && !snapshot.reservedUsd;
    const actualBillingUsd = benchmark && accountingComplete && taskCalls.length && taskCalls.every((call) => call.reportedUsd !== null)
      ? taskCalls.reduce((sum, call) => sum + call.reportedUsd!, 0) : null;
    const latestHorizon = [...taskCalls].reverse().find((call) => call.horizon)?.horizon ?? null;
    const classifierLatencies = taskClassifiers.filter((c) => c.latencyMs > 0).map((c) => c.latencyMs).sort((a, b) => a - b);
    const medianClassifierLatencyMs = classifierLatencies.length
      ? classifierLatencies.length % 2
        ? classifierLatencies[Math.floor(classifierLatencies.length / 2)]!
        : (classifierLatencies[classifierLatencies.length / 2 - 1]! + classifierLatencies[classifierLatencies.length / 2]!) / 2
      : null;
    write({ type: "task_receipt", taskId, status: event?.aborted && taskStatus !== "blocked" ? "aborted" : taskStatus, modelMix: mix, budget: snapshot,
      ...(coding ? { codingLimits: codingTask?.snapshot() ?? null } : {}),
      ...(benchmark ? { benchmarkMode: runMode, actualBillingBasis: actualBillingUsd === null ? null : "provider_reported_all_calls" } : {}),
      accountingComplete,
      ...(routingOff ? { routingOff } : {}),
      ...(taskFailures.length ? { providerFailures: taskFailures } : {}),
      referenceBudget: referenceProbe || hostedCoding ? { ceilingUsd: configState.config?.referenceCostCeilingUsd ?? null,
        estimatedUsd: snapshot.referenceEstimatedUsd, actual: false } : null,
      cacheHitRate: totalInput ? snapshot.tokens.cacheRead / totalInput : null, actualBillingUsd,
      pinnedA: { model: baseline ? `${baseline.provider}/${baseline.id}` : null, basis: "warm_shadow_reference_estimate_on_observed_turns",
        estimateUsd: taskCalls.length && taskCalls.every((call) => call.pinnedEstimateUsd !== null)
          ? taskCalls.reduce((sum, call) => sum + call.pinnedEstimateUsd!, 0) : null },
      ...(taskClassifiers.length || engine?.id === "jev" ? {
        classifier: {
          engine: engine?.id ?? null,
          attempts: taskClassifiers.length,
          jevCalls: taskClassifiers.filter((c) => c.usedJev).length,
          fallbacks: taskClassifiers.filter((c) => c.fallbackReason !== null).length,
          cancelled: taskClassifiers.filter((c) => c.cancelled).length,
          unknownUsageCalls: taskClassifiers.filter((c) => c.uncertain).length,
          totalCostUsd: taskClassifiers.reduce((sum, c) => sum + (c.costUsd ?? 0), 0),
          totalLatencyMs: taskClassifiers.reduce((sum, c) => sum + c.latencyMs, 0),
          medianLatencyMs: medianClassifierLatencyMs,
          models: [...new Set(taskClassifiers.map((c) => c.model).filter((m): m is string => m !== null))],
        },
      } : {}),
      ...(coding ? { delegationLifecycle: delegationLifecycle() } : {}),
      ...(taskDelegations.length ? {
        delegations: {
          count: taskDelegations.length,
          completed: taskDelegations.filter((item) => item.status === "completed").length,
          totalCostUsd: taskDelegations.reduce((sum, item) => sum + (item.costUsd ?? 0), 0),
          estimatedDirectUsd: taskDelegations.reduce((sum, item) => sum + (item.directParentEstimatedUsd ?? 0), 0),
          estimatedNetSavingsUsd: taskDelegations.reduce((sum, item) => sum + (item.netSavingsUsd ?? 0), 0),
          models: [...new Set(taskDelegations.map((item) => item.model))],
        },
      } : {}),
      estimationBasis: {
        expectedOutputTokens: [...new Set(taskCalls.map((call) => call.outputTokenBasis)
          .filter((basis): basis is OutputTokenBasis => basis !== null))],
        budgetAdmission: "conservative_cold_upper_bound",
        billing: referenceProbe || hostedCoding ? "published_reference_usd"
          : actualBillingUsd !== null ? "provider_reported_all_calls" : "operator_rate_card_or_provider_reported",
        horizonForecastsObserved: taskCalls.filter((call) => call.horizon).length,
        latestHorizon: latestHorizon ? {
          maxForecastTurns: latestHorizon.maxForecastTurns,
          observedRemainingTurns: latestHorizon.observedRemainingTurns,
          horizonCalls: latestHorizon.horizonCalls,
          breakEvenCalls: latestHorizon.breakEvenCalls,
          retryOverheadMultiplier: latestHorizon.retryOverheadMultiplier,
          assumptions: latestHorizon.assumptions,
          uncertainty: latestHorizon.uncertainty,
        } : null,
      } });
    taskTouched = false;
  });

  pi.registerCommand("route", {
    description: "Explain the latest route or use /route off to stop routing and pin one model",
    async handler(args, ctx) {
      let summary: string;
      if (coding && args.trim() === "off") {
        const config = configState.config;
        const entry = pin ? config?.models.find((model) => `${model.provider}/${model.id}` === pin) : baseline;
        const physical = entry && ctx.modelRegistry.find(entry.provider, entry.id);
        if (benchmarkPin) {
          summary = `This run is already pinned to ${benchmarkPin.model.provider}/${benchmarkPin.model.id}. It never routes.`;
        } else if (!config || !entry || !physical || physical.api === "pi-virtual" || !ctx.modelRegistry.hasConfiguredAuth(physical)) {
          summary = "Routing was not changed: no authenticated, allowlisted model is available to pin.";
        } else if (entry.tier !== "frontier" && (config.sensitive.minimumTier === "frontier" || config.minimumTier === "frontier")) {
          // Scope can become protected at any step, and a pin cannot move up when it does.
          summary = `Routing was not changed: ${pin} is below the tier that protected work requires.`;
        } else {
          routingOff = true;
          operatorPin = { model: entry, thinkingLevel: config.sensitive.minimumThinking === "high" ? "high" : "medium" };
          summary = `Routing off. Every further call uses ${entry.provider}/${entry.id} at ${operatorPin.thinkingLevel} effort. Budget, turn and file limits still apply.`;
        }
      } else if (args.trim() === "off") {
        const entry = pin ? configState.config?.models.find((model) => `${model.provider}/${model.id}` === pin) : baseline;
        const physical = entry && ctx.modelRegistry.find(entry.provider, entry.id);
        if (!ctx.isIdle() || !physical || physical.api === "pi-virtual" || !ctx.modelRegistry.hasConfiguredAuth(physical)
          || !(await pi.setModel(physical))) {
          summary = "The session could not switch to an authenticated, allowlisted physical pin.";
        } else {
          routingOff = true;
          summary = `Routing off. Pi is pinned to ${physical.provider}/${physical.id}.`;
        }
      } else if (args.trim()) {
        summary = "Use /route to inspect or /route off to pin.";
      } else {
        summary = routingOff ? "Routing is off for this extension session."
          : latest?.summary ?? "No routing decision has been recorded.";
      }
      write({ type: "routing_control", taskId: latest?.taskId ?? taskId, action: args.trim() === "off" ? "off" : "inspect",
        routingOff, summary, mode: latest?.mode ?? null });
      if (ctx.hasUI) ctx.ui.notify(summary, "info");
    },
  });

  if (!coding) pi.registerCommand("delegate", {
    description: "Evaluate a bounded, fresh-context subtask from a JSON specification",
    async handler(args, ctx) {
      const parentTaskId = taskId;
      const parentBudget = budget;
      let spec;
      try {
        spec = parseSubtask(JSON.parse(args));
      } catch {
        spec = null;
      }
      if (!spec || !ctx.isIdle()) {
        write({ type: "subtask", parentTaskId, subtaskId: randomUUID(), delegationReason: "operator_requested",
          status: spec ? "parent_busy" : "invalid_spec" });
        if (ctx.hasUI) ctx.ui.notify("Delegation requires an idle parent and a valid JSON specification.", "warning");
        return;
      }
      const outcome = await runSubtaskDelegation({
        spec, delegationReason: "operator_requested", parentTaskId, parentBudget, parentModel: latestRoutedModel, ctx,
      });
      if (ctx.hasUI) ctx.ui.notify(outcome.message, outcome.text ? "info" : "warning");
    },
  });

  function routeFor(active: boolean, codingRoute = false): ExtensionVirtualModel["route"] {
    return (request, ctx) => {
      const modelA = active ? baseline ?? { provider: "openai-codex", id: "gpt-6.2-sol" }
        : readModelRef(process.env.ROUTED_HARNESS_MODEL_A, "ROUTED_HARNESS_MODEL_A");
      const modelB = active ? configState.config?.models.find((model) => model.tier === "economy")
        ?? { provider: "google", id: "gemini-3.5-flash-lite" }
        : readModelRef(process.env.ROUTED_HARNESS_MODEL_B, "ROUTED_HARNESS_MODEL_B");
      if (routingOff && !codingRoute) throw new Error("Routing is off for this extension session.");
      const fixedPin = codingRoute ? benchmarkPin ?? operatorPin : undefined;
      if (sameModel(modelA, modelB)) throw new Error("Configure two distinct physical models");

      taskTouched = true;
      if (codingRoute) {
        try {
          getCodingTask().start(() => ctx.abort());
          getCodingTask().takeTurn();
        } catch (error) {
          taskStatus = "blocked";
          write({ type: "route_blocked", requestId: randomUUID(), taskId, reason: request.reason, rule: "coding_task_limits" });
          throw error;
        }
      }
      const hosted = codingRoute && hostedCoding;
      const hostedCandidates = hosted ? hostedCodingModels.filter((entry) => {
        const candidate = ctx.modelRegistry.find(entry.provider, entry.id);
        return candidate?.api === entry.api && candidate.baseUrl === entry.baseUrl
          && ctx.modelRegistry.hasConfiguredAuth(candidate);
      }) : [];
      if (hosted && (fixedPin
        ? !hostedCandidates.some((entry) => sameModel(entry, fixedPin.model))
        : hostedCandidates.length !== hostedCodingModels.length)) {
        taskStatus = "blocked";
        write({ type: "route_blocked", requestId: randomUUID(), taskId, reason: request.reason, rule: "hosted_coding_credentials" });
        throw new Error(fixedPin ? "The pinned benchmark provider must have configured credentials."
          : "Both pinned hosted providers must have configured credentials.");
      }
      const reference = active && referenceProbe;
      const authorizedDelegateParent = referenceDelegate && userPromptText(request) === delegateParentTask;
      if (reference && (!trustedReadme || (!isPublicReadmeTask(request) && !authorizedDelegateParent) || referenceRequests >= 2)) {
        taskStatus = "blocked";
        write({ type: "route_blocked", requestId: randomUUID(), taskId, reason: request.reason,
          rule: "reference_probe_boundary" });
        throw new Error("The reference-only probe allows at most two calls on the predefined README task.");
      }
      if (request.reason === "retry") {
        taskRetries++;
        const retryPolicy = configState.config?.retry;
        if (retryPolicy && consecutiveFailures > retryPolicy.maxAttempts) {
          taskStatus = transientFailure ? "rate_limited" : "error";
          write({ type: "route_blocked", requestId: randomUUID(), taskId, reason: request.reason, rule: "retry_budget_exhausted",
            consecutiveFailures, maxAttempts: retryPolicy.maxAttempts });
          throw new Error("The bounded retry budget for provider failures is exhausted.");
        }
      }
      const prefix = projectPrefix(request.messages);
      const now = performance.now();
      // After a compaction, routing evidence comes from the whole conversation. Prices and provider compatibility use what will be sent.
      const observed: ModelRouteRequest = history.active
        ? { ...request, messages: history.restore(request.messages), previous: request.previous ?? lastRoute } : request;
      const previous = observed.failed ?? observed.previous;
      const staying = previous ? { model: `${previous.model.provider}/${previous.model.id}`,
        thinking: previous.thinkingLevel ?? "unknown" } : null;
      const stayRates = staying ? rates.get(staying.model) : undefined;
      const codingSnapshot = codingRoute && codingTask ? codingTask.snapshot() : null;
      const horizonInput: TaskHorizonInput = {
        remainingTurns: codingSnapshot ? Math.max(1, codingSnapshot.maxTurns - codingSnapshot.turns + 1) : null,
        observedCalls: taskCalls.length,
        observedRetries: taskRetries,
      };
      const estimate = (target: CallIdentity) => {
        const rate = rates.get(target.model);
        return estimateCall(target, prefix, cacheSlots.get(slotKey(target)) ?? cache, rate, now,
          calibration.learned(target, rate?.outputTokens ?? 512));
      };
      const stayEstimate = staying ? estimate(staying) : null;
      const effectiveCeiling = reference || hosted ? configState.config?.referenceCostCeilingUsd ?? null : ceiling;
      function assess(ref: ModelRef, thinking: string) {
        const target = { model: `${ref.provider}/${ref.id}`, thinking };
        const rate = rates.get(target.model);
        const physical = ctx.modelRegistry.find(ref.provider, ref.id);
        let proposed = estimate(target);
        let pacing;
        if (active && proposed && rate) {
          if (!physical || !(physical.contextWindow > 0) || !(physical.maxTokens > 0)) proposed = null;
          else {
            // Without a reservation policy the bound stays the full context window and full output limit.
            const reservation = configState.config?.reservation;
            const capEnforceable = reservation?.maxOutputTokens != null && canCapOutput(physical.api);
            const outputTokens = capEnforceable ? Math.min(physical.maxTokens, reservation!.maxOutputTokens!) : physical.maxTokens;
            const inputTokens = reservation
              ? Math.min(physical.contextWindow, Math.ceil(proposed.projectedTokens
                * Math.max(reservation.inputSafetyMultiplier, calibration.underestimateRatio(target.model))))
              : physical.contextWindow;
            proposed.modeledColdCostUsd = (inputTokens * (rate.upperInput ?? Math.max(rate.input, rate.cacheRead, rate.cacheWrite))
              + outputTokens * (rate.upperOutput ?? rate.output)) / 1e6;
            if (pacer.enabled) pacing = pacer.assess(ref.provider, proposed.prefixTokens + proposed.tokens.output);
          }
        }
        return {
          pacing,
          economics: compareCalls(stayEstimate, proposed, rate, stayRates, horizonInput),
          budget: budget.snapshot(effectiveCeiling, reference || hosted),
          latency: estimateLatency(target),
          compatibility: checkProviderHistoryCompatibility(request.messages, {
            provider: ref.provider, id: ref.id, api: physical?.api,
          }),
        };
      }
      const observedSnapshot = scope.snapshot();
      const trustedScope = codingRoute
        ? observedSnapshot.classification
        : observedSnapshot.classification === "sensitive"
          ? "sensitive" as const
          : active && trustedReadme && isPublicReadmeTask(request)
            ? observedSnapshot.classification
            : "unknown" as const;
      const previousFromUnknownScopeFloor = codingRoute && unverifiedCodingFloorOverride && !frontierEscalated;
      const context = engine && buildRoutingContext(observed, modelB, modelA, previousFromUnknownScopeFloor,
        codingRoute ? codingTask?.currentWorkspaceRevision() : undefined, trustedScope);
      const finishRoute = (resolved: { recommendation: Recommendation | undefined; jevOutcome: JevDecisionOutcome | null }) => {
        if (resolved.jevOutcome?.cancelled) taskStatus = "aborted";
        const recommendation = resolved.recommendation;
        const settings = active ? pi.getSettings() : undefined;
        const policy = (context || active) ? evaluatePolicy({
          configState,
          recommendation: recommendation ?? null,
          reason: request.reason,
          previousModel: previous ? modelRef(previous.model) : null,
          previousThinkingLevel: previous?.thinkingLevel ?? null,
          trustedPaths: active && !codingRoute && trustedReadme && isPublicReadmeTask(request) ? ["README.md"] : null,
          observedScope: scope.snapshot(),
          resolvedCodingScope: previousFromUnknownScopeFloor,
          frontierEscalated: codingRoute ? frontierEscalated : undefined,
          benchmarkPin: hosted && benchmark ? benchmarkPin : undefined,
          operatorPin: codingRoute ? operatorPin : undefined,
          enforce: active ? { journalEnabled: Boolean(ledgerDirectory && tracePath),
            boundedTransport: boundedTransport(settings), referenceProbe: reference, referenceCoding: hosted, codingTask: codingRoute } : undefined,
          assess,
          tools: context?.tools ?? { results: 0, openFailures: 0, failedTestCommands: 0, repeatedFailures: 0, recoveredTestCommands: 0 },
          availableModels: (configState.config?.models ?? []).flatMap((entry) => {
            const candidate = ctx.modelRegistry.find(entry.provider, entry.id);
            if (!candidate || candidate.api === "pi-virtual" || (codingRoute && (hosted
              ? !hostedCandidates.some((entry) => sameModel(entry, candidate))
              : candidate.api !== localCodingApi))
              || !ctx.modelRegistry.hasConfiguredAuth(candidate)) return [];
            return [{ ...modelRef(candidate), thinkingLevels: getSupportedThinkingLevels(candidate) }];
          }),
        }) : undefined;
        if (active && (!policy?.dispatchReady || !policy.approved)) {
          taskStatus = policy?.evidence.preDispatch.some((item) =>
            item.rejectedBy.some((code) => code === "rate_limit_wait_exceeded" || code === "request_exceeds_rate_limit"))
            ? "rate_limited" : "blocked";
          latest = { mode: "active", taskId, summary: policy?.explanation ?? "Routing denied." };
          write({ type: "route_blocked", requestId: randomUUID(), taskId, reason: request.reason, recommendation, policy });
          throw new Error(latest.summary);
        }
        const selected = active ? policy!.approved!.model : chooseModel(request, modelA, modelB);
        const thinking = active ? policy!.approved!.thinkingLevel : request.thinkingLevel;
        const assessment = assess(selected, thinking);
        const pinnedKey = baseline ? `${baseline.provider}/${baseline.id}` : null;
        const pinnedTarget = { model: pinnedKey ?? "", thinking: "default" };
        const pinnedEstimate = pinnedKey
          ? estimateCall(pinnedTarget, prefix, baselineShadow, rates.get(pinnedKey), now,
            calibration.learned(pinnedTarget, rates.get(pinnedKey)?.outputTokens ?? 512))
          : null;
        const call = makeCall(observed, selected, thinking, recommendation, policy, assessment.economics, assessment.latency,
          pinnedEstimate?.cost.totalUsd ?? null, resolved.jevOutcome);
        const switchExplanation = call.switchReason === "switch_expected_savings" ? " The switch is estimated to save money."
          : call.switchReason === "switch_operator_pin" ? " You turned routing off."
          : call.switchReason === "switch_required_by_constraints" ? " Staying failed the policy constraints." : "";
        const decisionSummary = active ? policy!.explanation : "The fixed integration rule selected this model.";
        latest = { mode: call.routingMode, taskId,
          summary: `${selected.provider}/${selected.id} at ${thinking}. ${recommendation?.reason ?? ""} ${decisionSummary}${switchExplanation}` };
        const model = ctx.modelRegistry.find(selected.provider, selected.id);
        if (!model || model.api === "pi-virtual" || !ctx.modelRegistry.hasConfiguredAuth(model)) {
          write({ type: "probe_unavailable", ...call });
          throw new Error("The selected probe model is unavailable or missing provider authentication");
        }

        if (codingRoute) getCodingTask().checkTime();
        let pacingWaitMs = 0;
        if (request.reason === "direct") {
          if (internal) {
            internal.routedModel = `${model.provider}/${model.id}`;
            internal.routeCount++;
          }
          const reconciliation = internal ? null : budget.reconcile(null);
          invalidateCache("unobserved_call");
          cacheEpoch++;
          write({ type: "direct_route", ...call, accountingRequestId: internal?.requestId ?? null,
            reconciliation, budgetAfter: budget.snapshot(ceiling) });
        } else {
          if (!budget.beginRequest(call.requestId)) {
            write({ type: "probe_unavailable", ...call, reason: "journal_write_failed" });
            throw new Error("The request could not be recorded in the task journal.");
          }
          if (reference) referenceRequests++;
          pacingWaitMs = assessment.pacing?.waitMs ?? 0;
          const pacingId = pacer.enabled
            ? pacer.reserve(selected.provider, (assessment.economics.proposed?.prefixTokens ?? 0) + (assessment.economics.proposed?.tokens.output ?? 0), pacingWaitMs)
            : null;
          pending = { call, startedAt: performance.now(), prefix, ledger: budget, attempts: newAttempts(), googleResponseIds: new Set(),
            pacingId, pacingWaitMs, dispatchApi: ctx.modelRegistry.find(selected.provider, selected.id)?.api ?? "" };
          if (pacingWaitMs > 0) write({ type: "pacing_wait", requestId: call.requestId, taskId, provider: selected.provider,
            waitMs: pacingWaitMs, reason: assessment.pacing?.reason ?? null });
        }
        if (codingRoute && policy) {
          const genuineSignal = policy.evidence.scope === "sensitive"
            || policy.evidence.tools.failedTestCommands > 0
            || policy.evidence.tools.repeatedFailures > 0
            || policy.evidence.tools.openFailures > 0
            || (policy.evidence.tools.postEditRepairFailures ?? 0) > 0
            || (policy.evidence.tools.repeatedFailuresWithoutProgress ?? 0) > 0
            || (policy.evidence.tools.regressionFailures ?? 0) > 0
            || (recommendation?.tier === "frontier" && !previousFromUnknownScopeFloor);
          if (genuineSignal) {
            frontierEscalated = true;
            unverifiedCodingFloorOverride = false;
          } else if (policy.rules.includes("recovery_observed") || policy.approved?.model.tier === "economy") {
            frontierEscalated = false;
            unverifiedCodingFloorOverride = false;
          } else if (policy.evidence.scope === "unknown"
            && policy.approved?.model.tier === "frontier"
            && policy.rules.includes("unknown_scope_sensitive_floor")) {
            unverifiedCodingFloorOverride = true;
          }
        }
        latestRoutedModel = policy?.approved?.model
          ?? configState.config?.models.find((entry) => sameModel(entry, model))
          ?? null;
        const routed = { model, thinkingLevel: thinking };
        if (request.reason !== "direct") lastRoute = routed;
        if (pacingWaitMs <= 0 || !pending) return routed;
        // Honor the pacing or Retry-After wait before the request leaves. An abort releases the reservation unsent.
        const waitingFor = pending.call.requestId;
        return new Promise<typeof routed>((resolve, reject) => {
          const timer = setTimeout(() => {
            request.signal?.removeEventListener("abort", onAbort);
            if (pending?.call.requestId === waitingFor) pending.startedAt = performance.now();
            resolve(routed);
          }, pacingWaitMs);
          const onAbort = () => {
            clearTimeout(timer);
            if (pending?.call.requestId === waitingFor) {
              pending.ledger.settleRejected(waitingFor);
              if (pending.pacingId !== null) pacer.settle(selected.provider, pending.pacingId, null);
              pending = undefined;
              taskStatus = "aborted";
            }
            reject(new Error("Request aborted while waiting for the provider rate limit."));
          };
          if (request.signal?.aborted) onAbort();
          else request.signal?.addEventListener("abort", onAbort, { once: true });
        });
      };
      if (!context) return finishRoute({ recommendation: undefined, jevOutcome: null });
      if (codingRoute && operatorPin) {
        return finishRoute({ jevOutcome: null, recommendation: { engine: engine!.id, tier: operatorPin.model.tier,
          thinkingLevel: operatorPin.thinkingLevel, confidence: 1, reason: "The operator turned routing off; no engine was asked.", evidence: context } });
      }
      if (engine?.id !== "jev") {
        return finishRoute({ recommendation: engine!.recommend(structuredClone(context)), jevOutcome: null });
      }
      const lastUserContent = observed.messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
      const promptText = typeof lastUserContent === "string"
        ? lastUserContent
        : lastUserContent.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(" ");
      return resolveEngineRecommendation({
        context,
        promptText,
        registry: ctx.modelRegistry as unknown as ClassifierRegistry,
        targetBudget: budget,
        ceilingUsd: effectiveCeiling,
        referenceCosts: reference || hosted,
        codingRoute,
        signal: request.signal,
      }).then(finishRoute);
    };
  }
  if (coding) pi.registerVirtualModel({ provider: "routed-harness", id: "coding", name: "Routed Harness local coding task",
    thinkingLevels: ["off", "low", "medium", "high"], route: routeFor(true, true) });
  if (!coding) pi.registerVirtualModel({ provider: "routed-harness", id: "probe", name: "Routed Harness integration probe",
    thinkingLevels: ["off", "low", "medium", "high"], route: routeFor(false) });
  if (optIn) pi.registerVirtualModel({ provider: "routed-harness", id: "auto", name: "Routed Harness guarded routing",
    thinkingLevels: ["off", "low", "medium", "high"], route: routeFor(true) });
}
