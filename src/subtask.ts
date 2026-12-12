import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Api, AssistantMessage, Context, Model, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { compareCalls, estimateCall, parseRateCard, projectPrefix, type BudgetSnapshot, type LatencyEstimate, type RateCard, type TaskBudget } from "./cost.ts";
import type { Recommendation, RoutingContext, RoutingEngine, WorkType } from "./engines.ts";
import { evaluatePolicy, type PolicyDecision, type PolicyInput, type PolicyModel } from "./policy.ts";
import { checkProviderHistoryCompatibility } from "./provider-history.ts";
import { classifyScope, validPath } from "./scope.ts";
import { classifyFailure, isHeldOverload, isUnbilledRejection } from "./provider-errors.ts";

const childSystem = "Complete the bounded subtask using only the supplied text and snapshots. Return a concise text result.";
export const MAX_INLINE_SUBTASK_BYTES = 16_384;
export const MAX_RESOLVED_SUBTASK_BYTES = 64 * 1024;
const childDocPattern = /^(?:(?:please|first)\s+)*(?:summarize|summarise|document|draft|explain|describe)\b|\b(?:summary|documentation|docs|docstring|notes?|changelog|review)\b/i;
const childExplorePattern = /^(?:(?:please|first)\s+)*(?:read|list|show|locate|find|search|inspect|identify|extract|check)\b/i;

function classifySubtaskWorkType(spec: SubtaskSpec, scope: "ordinary" | "sensitive" | "unknown"): WorkType {
  if (scope === "sensitive") return "sensitive";
  const text = `${spec.reason} ${spec.instructions}`.trim();
  if (childDocPattern.test(text)) return "summarization_documentation";
  if (childExplorePattern.test(text)) return "routine_exploration";
  return "unknown";
}

export interface SubtaskSpec {
  reason: string;
  instructions: string;
  context: string;
  files: { path: string; content: string }[];
  filePaths?: string[];
  maxOutputTokens: number;
  timeoutMs: number;
}

export function parseSubtask(
  value: unknown,
  options: { allowFilePaths?: boolean; maxBytes?: number } = {},
): SubtaskSpec | null {
  if (!value || typeof value !== "object") return null;
  const spec = value as SubtaskSpec;
  const allowFilePaths = Boolean(options.allowFilePaths);
  const maxBytes = options.maxBytes ?? MAX_INLINE_SUBTASK_BYTES;
  const keys = allowFilePaths
    ? ["reason", "instructions", "context", "files", "filePaths", "maxOutputTokens", "timeoutMs"]
    : ["reason", "instructions", "context", "files", "maxOutputTokens", "timeoutMs"];
  if (Object.keys(spec).some((key) => !keys.includes(key))
    || typeof spec.reason !== "string" || !spec.reason.trim() || spec.reason.length > 240
    || typeof spec.instructions !== "string" || !spec.instructions.trim()
    || typeof spec.context !== "string"
    || (allowFilePaths && spec.files !== undefined && !Array.isArray(spec.files))
    || (!allowFilePaths && !Array.isArray(spec.files))
    || (spec.filePaths !== undefined && !Array.isArray(spec.filePaths))
    || !Number.isSafeInteger(spec.maxOutputTokens) || spec.maxOutputTokens < 1 || spec.maxOutputTokens > 1024
    || !Number.isSafeInteger(spec.timeoutMs) || spec.timeoutMs < 1 || spec.timeoutMs > 120_000) return null;
  const rawFiles = spec.files ?? [];
  const rawFilePaths = spec.filePaths ?? [];
  if (rawFiles.length + rawFilePaths.length > 8) return null;
  const files: SubtaskSpec["files"] = [];
  const paths = new Set<string>();
  for (const entry of rawFiles) {
    if (!entry || !validPath(entry.path) || typeof entry.content !== "string" || paths.has(entry.path.toLowerCase())) return null;
    paths.add(entry.path.toLowerCase());
    files.push({ path: entry.path, content: entry.content });
  }
  const filePaths: string[] = [];
  for (const refPath of rawFilePaths) {
    if (!validPath(refPath) || paths.has(refPath.toLowerCase())) return null;
    paths.add(refPath.toLowerCase());
    filePaths.push(refPath);
  }
  const parsed: SubtaskSpec = {
    reason: spec.reason,
    instructions: spec.instructions,
    context: spec.context,
    files,
    ...(filePaths.length ? { filePaths } : {}),
    maxOutputTokens: spec.maxOutputTokens,
    timeoutMs: spec.timeoutMs,
  };
  return Buffer.byteLength(JSON.stringify(parsed)) <= maxBytes ? parsed : null;
}

export function resolveSubtaskFiles(
  spec: SubtaskSpec,
  readFile: (path: string) => string,
  maxResolvedBytes = MAX_RESOLVED_SUBTASK_BYTES,
): { resolved: SubtaskSpec; resolvedFromFilePaths: string[]; resolvedBytes: number } | null {
  const filePaths = spec.filePaths ?? [];
  const existing = new Set(spec.files.map((entry) => entry.path.toLowerCase()));
  const resolvedFiles = [...spec.files];
  const resolvedFromFilePaths: string[] = [];
  for (const path of filePaths) {
    if (existing.has(path.toLowerCase())) return null;
    existing.add(path.toLowerCase());
    const content = readFile(path);
    resolvedFiles.push({ path, content });
    resolvedFromFilePaths.push(path);
  }
  if (resolvedFiles.length > 8) return null;
  const resolved: SubtaskSpec = {
    reason: spec.reason,
    instructions: spec.instructions,
    context: spec.context,
    files: resolvedFiles,
    maxOutputTokens: spec.maxOutputTokens,
    timeoutMs: spec.timeoutMs,
  };
  const resolvedBytes = Buffer.byteLength(JSON.stringify(resolved));
  if (resolvedBytes > maxResolvedBytes) return null;
  return { resolved, resolvedFromFilePaths, resolvedBytes };
}

export function freshContext(spec: SubtaskSpec): Context {
  return {
    systemPrompt: childSystem,
    messages: [{ role: "user", timestamp: Date.now(), content: JSON.stringify({
      instructions: spec.instructions, context: spec.context, snapshots: spec.files,
    }) }],
    tools: [],
  };
}

type ChildModel = { physical: Model<Api>; thinkingLevels: PolicyInput["availableModels"][number]["thinkingLevels"]; rates?: RateCard };

export function buildSubtaskRoutingContext(spec: SubtaskSpec, input: {
  configState: PolicyInput["configState"];
  scope: PolicyInput["observedScope"];
  enforce?: PolicyInput["enforce"];
  trustedPaths?: readonly string[] | null;
}) {
  const tools = { results: 0, openFailures: 0, failedTestCommands: 0, repeatedFailures: 0, recoveredTestCommands: 0 };
  const sensitive = classifyScope(spec.files.map(({ path }) => path), input.configState.config?.sensitive.pathPrefixes ?? []);
  const trustedOrdinary = Boolean(
    ((input.enforce?.referenceProbe && spec.context === "")
      || (input.enforce?.codingTask && input.trustedPaths?.length))
    && input.trustedPaths?.length
    && (input.enforce?.codingTask || spec.files.length > 0)
    && spec.files.every(({ path }) => input.trustedPaths!.includes(path))
    && sensitive === "ordinary"
    && input.scope?.classification !== "sensitive"
    && (input.scope?.opaqueActions ?? 0) === 0,
  );
  const observedScope = {
    classification: (sensitive === "sensitive" || input.scope?.classification === "sensitive")
      ? "sensitive" as const
      : trustedOrdinary ? "ordinary" as const : "unknown" as const,
    observedActions: input.scope?.observedActions ?? 0,
    opaqueActions: input.scope?.opaqueActions ?? 0,
  };
  const workType = classifySubtaskWorkType(spec, observedScope.classification);
  const routingContext: RoutingContext = {
    reason: "user", complexity: "unknown", scope: observedScope.classification, workType, previousModel: null, tools,
  };
  return { tools, trustedOrdinary, observedScope, workType, routingContext };
}

export function planSubtask(spec: SubtaskSpec, input: {
  engine: RoutingEngine | undefined;
  recommendation?: Recommendation | null;
  configState: PolicyInput["configState"];
  candidates: ChildModel[];
  scope: PolicyInput["observedScope"];
  budget: BudgetSnapshot;
  latency: (model: string, level: string) => LatencyEstimate | null;
  enforce?: PolicyInput["enforce"];
  trustedPaths?: readonly string[] | null;
}) {
  const context = freshContext(spec);
  const { tools, trustedOrdinary, observedScope, routingContext } = buildSubtaskRoutingContext(spec, input);
  const recommendation = input.recommendation !== undefined
    ? input.recommendation
    : (input.engine?.recommend(routingContext) ?? null);
  const prefix = projectPrefix([context.systemPrompt, ...context.messages]);
  const candidates = input.candidates.filter(({ physical }) => physical.api !== "pi-virtual");
  const policy = evaluatePolicy({
    configState: input.configState, recommendation, reason: "user", previousModel: null,
    trustedPaths: trustedOrdinary ? input.trustedPaths ?? null : null,
    observedScope, enforce: input.enforce, tools, availableModels: candidates.map(({ physical, thinkingLevels }) =>
      ({ provider: physical.provider, id: physical.id, thinkingLevels })),
    assess(model, level) {
      const key = `${model.provider}/${model.id}`;
      const child = candidates.find(({ physical }) => physical.provider === model.provider && physical.id === model.id);
      const rate = child?.rates && { ...child.rates, outputTokens: spec.maxOutputTokens, outputTokensByThinking: undefined };
      const window = child?.physical.contextWindow;
      const estimate = rate && window && window > 0 && spec.maxOutputTokens <= (child?.physical.maxTokens ?? 0)
        ? estimateCall({ model: key, thinking: level }, prefix, null, rate, performance.now()) : null;
      if (estimate && rate && window) {
        // The same conservative bound the parent uses: the provider's upper prices, not the (possibly lower) card prices.
        estimate.modeledColdCostUsd = (window * (rate.upperInput ?? Math.max(rate.input, rate.cacheRead, rate.cacheWrite))
          + spec.maxOutputTokens * (rate.upperOutput ?? rate.output)) / 1e6;
      }
      return {
        economics: compareCalls(null, estimate),
        budget: input.budget,
        latency: input.latency(key, level),
        compatibility: checkProviderHistoryCompatibility(context.messages, {
          provider: model.provider, id: model.id, api: child?.physical.api,
        }),
      };
    },
  });
  return { context, policy };
}

export interface DelegationComparison {
  economical: boolean;
  avoidedParentInputTokens: number | null;
  avoidedParentInputUsd: number | null;
  alreadyExposedFileRefs: number;
  inlineInputTokens: number | null;
  childProposedCostUsd: number | null;
  returnToParentCostUsd: number | null;
  /** Parent output spent repeating the child's text, because only the parent can write files or answer the user. */
  copyBackCostUsd?: number | null;
  delegationTotalUsd: number | null;
  directParentEstimatedUsd: number | null;
  netSavingsUsd: number | null;
  reason: string;
}

export function compareDelegationEconomics(input: {
  spec: SubtaskSpec;
  policy: PolicyDecision;
  parentModel: PolicyModel | null;
  parentRates: RateCard | undefined;
  resolvedFileRefPaths?: readonly string[];
  alreadyExposedPaths?: ReadonlySet<string>;
  /** Observed mean output of a child call. The model-chosen cap is a ceiling, not an expectation. */
  expectedOutputTokens?: number | null;
  /** Documentation and summaries are re-emitted by the parent; extracted facts are only read. Defaults to true. */
  parentRepeatsResult?: boolean;
}): DelegationComparison {
  const approved = input.policy.approved;
  if (!approved) {
    return {
      economical: false, avoidedParentInputTokens: null, avoidedParentInputUsd: null,
      alreadyExposedFileRefs: 0, inlineInputTokens: null, childProposedCostUsd: null,
      returnToParentCostUsd: null, delegationTotalUsd: null, directParentEstimatedUsd: null,
      netSavingsUsd: null, reason: "no approved child model",
    };
  }
  const approvedKey = `${approved.model.provider}/${approved.model.id}`;
  const pre = input.policy.evidence.preDispatch.find((entry) =>
    entry.model === approvedKey && (entry.thinkingLevel === undefined || entry.thinkingLevel === approved.thinkingLevel));
  const childProposedCostUsd = pre?.assessment?.economics.proposed?.cost.totalUsd ?? null;
  if (!input.parentModel || !input.parentRates || childProposedCostUsd === null) {
    // Without a parent baseline there is no evidence delegation saves anything, so it does not run autonomously.
    return {
      economical: false,
      avoidedParentInputTokens: null, avoidedParentInputUsd: null, alreadyExposedFileRefs: 0,
      inlineInputTokens: null, childProposedCostUsd, returnToParentCostUsd: null,
      delegationTotalUsd: childProposedCostUsd, directParentEstimatedUsd: null, netSavingsUsd: null,
      reason: childProposedCostUsd === null ? "missing child cost estimate" : "parent comparison rates unavailable",
    };
  }
  const refSet = new Set((input.resolvedFileRefPaths ?? []).map((p) => p.toLowerCase()));
  const exposedSet = new Set([...(input.alreadyExposedPaths ?? [])].map((p) => p.toLowerCase()));
  let avoidedBytes = 0;
  let alreadyExposedFileRefs = 0;
  let inlineBytes = Buffer.byteLength(input.spec.instructions) + Buffer.byteLength(input.spec.context);
  for (const file of input.spec.files) {
    const lower = file.path.toLowerCase();
    const fileBytes = Buffer.byteLength(file.path) + Buffer.byteLength(file.content);
    if (refSet.has(lower)) {
      if (exposedSet.has(lower)) alreadyExposedFileRefs++;
      else avoidedBytes += fileBytes;
    } else {
      inlineBytes += fileBytes;
    }
  }
  const avoidedParentInputTokens = avoidedBytes > 0 ? Math.ceil(avoidedBytes / 3) : 0;
  const inlineInputTokens = Math.max(avoidedBytes > 0 || alreadyExposedFileRefs > 0 ? 0 : 1, Math.ceil(inlineBytes / 3));
  const directInputTokens = avoidedParentInputTokens + inlineInputTokens;
  const expectedOutputTokens = Math.min(input.spec.maxOutputTokens,
    Math.max(1, Math.ceil(input.expectedOutputTokens ?? input.spec.maxOutputTokens)));
  const avoidedParentInputUsd = (avoidedParentInputTokens * input.parentRates.input) / 1e6;
  const directParentEstimatedUsd = (directInputTokens * input.parentRates.input
    + expectedOutputTokens * input.parentRates.output) / 1e6;
  // Delegating makes the parent write the spec (instructions, context and inline snapshots are parent output)
  // and then read the child's answer back as input. The extra delegation turn replaces the turn that would have read the
  // files, so its cached prefix re-read is not added; that makes no difference for files the parent has not read.
  const specWrittenTokens = Math.ceil(inlineBytes / 3);
  const specWriteCostUsd = (specWrittenTokens * input.parentRates.output) / 1e6;
  const returnToParentCostUsd = (expectedOutputTokens * input.parentRates.input) / 1e6 + specWriteCostUsd;
  const copyBackCostUsd = input.parentRepeatsResult === false ? 0 : (expectedOutputTokens * input.parentRates.output) / 1e6;
  const delegationTotalUsd = childProposedCostUsd + returnToParentCostUsd + copyBackCostUsd;
  const netSavingsUsd = directParentEstimatedUsd - delegationTotalUsd;
  if (input.parentModel.tier === "economy" && approved.model.tier === "economy" && directInputTokens < 4096) {
    return {
      economical: false, avoidedParentInputTokens, avoidedParentInputUsd, alreadyExposedFileRefs,
      inlineInputTokens, childProposedCostUsd, returnToParentCostUsd, copyBackCostUsd, delegationTotalUsd,
      directParentEstimatedUsd, netSavingsUsd,
      reason: "parent is already on the economy tier with lower marginal cost than cold delegation",
    };
  }
  if (netSavingsUsd <= 0) {
    return {
      economical: false, avoidedParentInputTokens, avoidedParentInputUsd, alreadyExposedFileRefs,
      inlineInputTokens, childProposedCostUsd, returnToParentCostUsd, copyBackCostUsd, delegationTotalUsd,
      directParentEstimatedUsd, netSavingsUsd,
      reason: alreadyExposedFileRefs > 0 && avoidedBytes === 0
        ? "referenced files were already exposed in parent context; direct execution is estimated cheaper or equal"
        : "direct execution on the current model is estimated cheaper or equal to cold child delegation",
    };
  }
  return {
    economical: true, avoidedParentInputTokens, avoidedParentInputUsd, alreadyExposedFileRefs,
    inlineInputTokens, childProposedCostUsd, returnToParentCostUsd, copyBackCostUsd, delegationTotalUsd,
    directParentEstimatedUsd, netSavingsUsd,
    reason: "fresh-context economy delegation saves estimated cost relative to direct parent execution",
  };
}

type ChildStream = (model: Model<Api>, context: Context, options: ModelsSimpleStreamOptions) =>
  { result(): Promise<AssistantMessage> };

export async function runBoundedChild(input: {
  spec: SubtaskSpec;
  approved: NonNullable<PolicyDecision["approved"]>;
  physical: Model<Api>;
  budget: TaskBudget;
  ceilingUsd: number;
  upperBoundUsd: number;
  rates: RateCard;
  subtaskId: string;
  stream: ChildStream;
  signal?: AbortSignal;
  reference?: boolean;
  allowResolvedSize?: boolean;
  /** Same condition as the parent: only a policy with bounded retries holds an overloaded call instead of blocking. */
  holdOverload?: boolean;
}) {
  const { spec, approved, physical, budget, subtaskId, ceilingUsd, upperBoundUsd } = input;
  const reference = Boolean(input.reference);
  const requestId = randomUUID();
  const budgetBefore = budget.snapshot(ceilingUsd, reference);
  const expected = `${approved.model.provider}/${approved.model.id}`;
  const result = (status: string) => ({ requestId, status, budgetBefore, reservedUsd: 0 as number,
    budgetAfter: budget.snapshot(ceilingUsd, reference), reconciliation: null as ReturnType<TaskBudget["reconcileChild"]>,
    usage: null as Pick<AssistantMessage["usage"], "input" | "output" | "cacheRead" | "cacheWrite" | "totalTokens"> | null,
    latencyMs: null as number | null, text: null as string | null });
  if (physical.api === "pi-virtual" || `${physical.provider}/${physical.id}` !== expected || input.rates.model !== expected) {
    return result("model_mismatch");
  }
  const specLimit = input.allowResolvedSize ? MAX_RESOLVED_SUBTASK_BYTES : MAX_INLINE_SUBTASK_BYTES;
  if (!parseRateCard(input.rates) || !parseSubtask(spec, { maxBytes: specLimit }) || spec.maxOutputTokens > physical.maxTokens) {
    return result("invalid_limits");
  }
  if (input.signal?.aborted) return result("cancelled");
  if (!budget.reserveChild(subtaskId, upperBoundUsd, ceilingUsd, reference)) return result("budget_blocked");
  const started = performance.now();
  const controller = new AbortController();
  const transportSignal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
  let attempted = false;
  let responseCount = 0;
  let ambiguousCharge = false;
  let lastStatus: number | null = null;
  let lastHeaders: Record<string, string> | undefined;
  const googleResponseIds = new Set<string>();
  let status = "provider_failure";
  let message: AssistantMessage | null = null;
  let text: string | null = null;
  let onAbort: () => void = () => {};
  // Keep the timeout alive even if a broken adapter never settles.
  const timer = setTimeout(() => controller.abort(), spec.timeoutMs);
  try {
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error("child aborted"));
      transportSignal.addEventListener("abort", onAbort, { once: true });
    });
    attempted = true;
    const pending = input.stream(physical, freshContext(spec), {
      signal: transportSignal, reasoning: approved.thinkingLevel === "off" ? undefined : approved.thinkingLevel,
      maxTokens: spec.maxOutputTokens, toolChoice: "none", deferred: false,
      maxRetries: 0, transport: "sse",
      onResponse: ({ status, headers }) => {
        responseCount++;
        lastStatus = status;
        lastHeaders = headers;
        if (responseCount > 1 || status < 200 || status >= 300) ambiguousCharge = true;
      },
      onProviderStreamEvent: (data, model) => {
        if (physical.provider !== "google" || model.provider !== "google" || model.id !== physical.id
          || !data || typeof data !== "object") return;
        const id = (data as { responseId?: unknown }).responseId;
        if (typeof id === "string" && id && googleResponseIds.size < 2) googleResponseIds.add(id);
      },
    } as ModelsSimpleStreamOptions).result();
    message = await Promise.race([pending, aborted]);
    if (message.provider !== physical.provider || message.model !== physical.id) {
      message = null;
      status = "model_mismatch";
    } else if (message.content.some((part) => part.type === "toolCall")) {
      status = "unauthorized_tool";
    } else if (message.stopReason === "stop") {
      text = message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("").trim();
      status = text ? "completed" : "invalid_output";
    } else if (message.stopReason === "length") {
      status = "invalid_output";
    }
  } catch {
    if (input.signal?.aborted) status = "cancelled";
    else if (controller.signal.aborted) status = "timeout";
  } finally {
    clearTimeout(timer);
    transportSignal.removeEventListener("abort", onAbort);
  }
  const observed = message?.usage;
  const usage = observed && observed.totalTokens > 0 ? observed : null;
  const googleStreamMatched = physical.provider === "google"
    && responseCount === 0 && googleResponseIds.size === 1
    && Boolean(message?.responseId && googleResponseIds.has(message.responseId));
  ambiguousCharge ||= (responseCount !== 1 && !googleStreamMatched) || googleResponseIds.size > 1;
  // One HTTP rejection (429/5xx/4xx) with no usage and no stream is not billed: release the reservation at zero cost.
  const failure = status === "provider_failure" && !usage && responseCount === 1 && googleResponseIds.size === 0
    ? classifyFailure({ status: lastStatus, headers: lastHeaders, errorMessage: message?.errorMessage, producedOutput: false }) : null;
  const unbilledRejection = Boolean(failure && isUnbilledRejection(failure, { producedOutput: false }));
  const rejectedOutcome = unbilledRejection ? budget.settleChildRejected(subtaskId) : null;
  // An overloaded provider that returned nothing: whether it billed is unknown, so keep the reservation as a bound.
  const heldOutcome = input.holdOverload && !transportSignal.aborted
    && isHeldOverload(failure, { responses: responseCount, producedOutput: googleResponseIds.size > 0 }) ? budget.settleChildUnverified(subtaskId) : null;
  const reconciliation = rejectedOutcome ? null : heldOutcome ?? budget.reconcileChild(subtaskId, usage, input.rates, attempted,
    ambiguousCharge || transportSignal.aborted || status === "provider_failure");
  if (failure) status = failure.kind === "rate_limited" ? "rate_limited" : "provider_failure";
  if (status === "completed" && (!reconciliation || reconciliation.costUsd === null)) status = "usage_incomplete";
  else if (status === "completed" && ambiguousCharge) status = "usage_incomplete";
  else if (reconciliation?.costUsd !== null && reconciliation?.costUsd !== undefined && reconciliation.costUsd > upperBoundUsd) {
    status = "budget_overrun";
  } else if (status === "completed" && usage && usage.output > spec.maxOutputTokens) {
    status = "output_limit_exceeded";
  }
  return { ...result(status), reservedUsd: upperBoundUsd, budgetAfter: budget.snapshot(ceilingUsd, reference), reconciliation,
    usage: usage && { input: usage.input, output: usage.output, cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite, totalTokens: usage.totalTokens },
    latencyMs: message?.durationMs ?? performance.now() - started, text: status === "completed" ? text : null };
}
