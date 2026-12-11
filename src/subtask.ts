import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Api, AssistantMessage, Context, Model, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { compareCalls, estimateCall, parseRateCard, projectPrefix, type BudgetSnapshot, type LatencyEstimate, type RateCard, type TaskBudget } from "./cost.ts";
import type { RoutingEngine, WorkType } from "./engines.ts";
import { evaluatePolicy, type PolicyDecision, type PolicyInput, type PolicyModel } from "./policy.ts";
import { checkProviderHistoryCompatibility } from "./provider-history.ts";
import { classifyScope, validPath } from "./scope.ts";

const childSystem = "Complete the bounded subtask using only the supplied text and snapshots. Return a concise text result.";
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
  maxOutputTokens: number;
  timeoutMs: number;
}

export function parseSubtask(value: unknown): SubtaskSpec | null {
  if (!value || typeof value !== "object") return null;
  const spec = value as SubtaskSpec;
  const keys = ["reason", "instructions", "context", "files", "maxOutputTokens", "timeoutMs"];
  if (Object.keys(spec).some((key) => !keys.includes(key))
    || typeof spec.reason !== "string" || !spec.reason.trim() || spec.reason.length > 240
    || typeof spec.instructions !== "string" || !spec.instructions.trim()
    || typeof spec.context !== "string" || !Array.isArray(spec.files) || spec.files.length > 8
    || !Number.isSafeInteger(spec.maxOutputTokens) || spec.maxOutputTokens < 1 || spec.maxOutputTokens > 1024
    || !Number.isSafeInteger(spec.timeoutMs) || spec.timeoutMs < 1 || spec.timeoutMs > 120_000) return null;
  const files: SubtaskSpec["files"] = [];
  const paths = new Set<string>();
  for (const entry of spec.files) {
    if (!entry || !validPath(entry.path) || typeof entry.content !== "string" || paths.has(entry.path.toLowerCase())) return null;
    paths.add(entry.path.toLowerCase());
    files.push({ path: entry.path, content: entry.content });
  }
  const parsed = { reason: spec.reason, instructions: spec.instructions, context: spec.context, files,
    maxOutputTokens: spec.maxOutputTokens, timeoutMs: spec.timeoutMs };
  return Buffer.byteLength(JSON.stringify(parsed)) <= 16_384 ? parsed : null;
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

export function planSubtask(spec: SubtaskSpec, input: {
  engine: RoutingEngine | undefined;
  configState: PolicyInput["configState"];
  candidates: ChildModel[];
  scope: PolicyInput["observedScope"];
  budget: BudgetSnapshot;
  latency: (model: string, level: string) => LatencyEstimate | null;
  enforce?: PolicyInput["enforce"];
  trustedPaths?: readonly string[] | null;
}) {
  const context = freshContext(spec);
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
  const recommendation = input.engine?.recommend({
    reason: "user", complexity: "unknown", scope: observedScope.classification, workType, previousModel: null, tools,
  }) ?? null;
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
        estimate.modeledColdCostUsd = (window * Math.max(rate.input, rate.cacheRead, rate.cacheWrite)
          + spec.maxOutputTokens * rate.output) / 1e6;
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
  childProposedCostUsd: number | null;
  returnToParentCostUsd: number | null;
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
}): DelegationComparison {
  const approved = input.policy.approved;
  if (!approved) {
    return {
      economical: false, childProposedCostUsd: null, returnToParentCostUsd: null,
      delegationTotalUsd: null, directParentEstimatedUsd: null, netSavingsUsd: null,
      reason: "no approved child model",
    };
  }
  const approvedKey = `${approved.model.provider}/${approved.model.id}`;
  const pre = input.policy.evidence.preDispatch.find((entry) =>
    entry.model === approvedKey && (entry.thinkingLevel === undefined || entry.thinkingLevel === approved.thinkingLevel));
  const childProposedCostUsd = pre?.assessment?.economics.proposed?.cost.totalUsd ?? null;
  if (!input.parentModel || !input.parentRates || childProposedCostUsd === null) {
    return {
      economical: childProposedCostUsd !== null,
      childProposedCostUsd, returnToParentCostUsd: null,
      delegationTotalUsd: childProposedCostUsd, directParentEstimatedUsd: null, netSavingsUsd: null,
      reason: childProposedCostUsd === null ? "missing child cost estimate" : "parent comparison rates unavailable",
    };
  }
  const payloadBytes = Buffer.byteLength(input.spec.instructions) + Buffer.byteLength(input.spec.context)
    + input.spec.files.reduce((sum, file) => sum + Buffer.byteLength(file.path) + Buffer.byteLength(file.content), 0);
  const directInputTokens = Math.max(1, Math.ceil(payloadBytes / 3));
  const expectedOutputTokens = input.spec.maxOutputTokens;
  const directParentEstimatedUsd = (directInputTokens * input.parentRates.input
    + expectedOutputTokens * input.parentRates.output) / 1e6;
  const returnToParentCostUsd = (expectedOutputTokens * input.parentRates.input) / 1e6;
  const delegationTotalUsd = childProposedCostUsd + returnToParentCostUsd;
  const netSavingsUsd = directParentEstimatedUsd - delegationTotalUsd;
  if (input.parentModel.tier === "economy" && approved.model.tier === "economy" && directInputTokens < 1024) {
    return {
      economical: false, childProposedCostUsd, returnToParentCostUsd, delegationTotalUsd,
      directParentEstimatedUsd, netSavingsUsd,
      reason: "parent is already on the economy tier with lower marginal cost than cold delegation",
    };
  }
  if (netSavingsUsd <= 0) {
    return {
      economical: false, childProposedCostUsd, returnToParentCostUsd, delegationTotalUsd,
      directParentEstimatedUsd, netSavingsUsd,
      reason: "direct execution on the current model is estimated cheaper or equal to cold child delegation",
    };
  }
  return {
    economical: true, childProposedCostUsd, returnToParentCostUsd, delegationTotalUsd,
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
  if (!parseRateCard(input.rates) || !parseSubtask(spec) || spec.maxOutputTokens > physical.maxTokens) return result("invalid_limits");
  if (input.signal?.aborted) return result("cancelled");
  if (!budget.reserveChild(subtaskId, upperBoundUsd, ceilingUsd, reference)) return result("budget_blocked");
  const started = performance.now();
  const controller = new AbortController();
  const transportSignal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
  let attempted = false;
  let responseCount = 0;
  let ambiguousCharge = false;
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
      onResponse: ({ status }) => {
        responseCount++;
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
  const reconciliation = budget.reconcileChild(subtaskId, usage, input.rates, attempted,
    ambiguousCharge || transportSignal.aborted || status === "provider_failure");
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
