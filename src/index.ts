import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import type { ExtensionAPI, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { selectEngine, type Recommendation } from "./engines.ts";
import { evaluatePolicy, parsePolicy, type PolicyConfigState, type PolicyDecision } from "./policy.ts";
import { buildRoutingContext } from "./routing-context.ts";
import { compareCalls, estimateCall, LatencyHistory, projectPrefix, TaskBudget, type CacheState, type CallIdentity } from "./cost.ts";
import { ScopeTracker } from "./scope.ts";
import { parseSubtask, planSubtask, runBoundedChild } from "./subtask.ts";

type ModelRef = { provider: string; id: string };
const rule = "temporary-tool-follow-up-v1";

function modelRef(model: ModelRef): ModelRef {
  return { provider: model.provider, id: model.id };
}

function sameModel(left: ModelRef, right: ModelRef): boolean {
  return left.provider === right.provider && left.id === right.id;
}

function loadPolicy(): PolicyConfigState {
  try {
    const path = process.env.ROUTED_HARNESS_POLICY ?? new URL("../policy.json", import.meta.url);
    return parsePolicy(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    return { error: (error as NodeJS.ErrnoException).code === "ENOENT" ? "policy_missing" : "policy_invalid" };
  }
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
  const configState = loadPolicy();
  const ceiling = configState.config?.taskCostCeilingUsd ?? null;
  const rates = new Map(configState.config?.rateCards.map((card) => [card.model, card]));
  const prefixes = configState.config?.sensitive.pathPrefixes ?? [];
  const latency = new LatencyHistory();
  let budget = new TaskBudget();
  let taskId = randomUUID();
  let scope = new ScopeTracker(prefixes);
  let newTask = false;
  let cache: CacheState = null;
  let cacheEpoch = 0;
  const runId = randomUUID();
  function write(record: object): void {
    if (tracePath) appendFileSync(tracePath, JSON.stringify({ runId, rule, ...record }) + "\n", { mode: 0o600 });
  }

  function makeCall(request: ModelRouteRequest, selected: ModelRef, recommendation: Recommendation | undefined,
    policy: PolicyDecision | undefined, probeEstimate: ReturnType<typeof compareCalls>,
    latencyEstimate: ReturnType<LatencyHistory["estimate"]>) {
    const previous = request.failed?.model ?? request.previous?.model;
    return {
      requestId: randomUUID(),
      taskId,
      reason: request.reason,
      selected,
      previous: previous ? modelRef(previous) : null,
      switchPlanned: previous ? !sameModel(previous, selected) : false,
      recommendation,
      policy,
      probeEstimate,
      latencyEstimate,
      budgetBefore: budget.snapshot(ceiling),
      scope: scope.snapshot(),
      cacheEpoch,
    };
  }

  let pending: { call: ReturnType<typeof makeCall>; startedAt: number; prefix: ReturnType<typeof projectPrefix> } | undefined;

  function resetTask() {
    taskId = randomUUID();
    scope = new ScopeTracker(prefixes);
    budget = new TaskBudget();
    newTask = false;
  }
  pi.on("session_start", () => {
    resetTask();
    cache = null;
    cacheEpoch++;
    write({ type: "extension_loaded", model: "routed-harness/probe" });
  });
  pi.on("before_agent_start", () => {
    if (newTask) resetTask();
  });
  pi.on("tool_call", (event, ctx) => scope.observe(event.toolName, event.input, ctx.cwd));
  pi.on("session_before_compact", () => {
    cache = "compaction";
    cacheEpoch++;
  });
  pi.on("session_compact", () => {
    cache = "compaction";
    cacheEpoch++;
  });
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant" || !pending) return;
    const { call, startedAt, prefix } = pending;
    pending = undefined;
    const dispatched = { provider: message.provider, id: message.model };
    const matched = sameModel(call.selected, dispatched);
    const { input, output, totalTokens, cacheRead, cacheWrite, cacheWrite1h, reasoning } = message.usage;
    const hasUsage = matched && (
      (message.stopReason !== "error" && message.stopReason !== "aborted") ||
      input > 0 || output > 0 || totalTokens > 0 || cacheRead > 0 || cacheWrite > 0
    );
    const target = { model: `${message.provider}/${message.model}`, thinking: message.thinkingLevel ?? "unknown" };
    const actualLatency = matched ? message.durationMs ?? performance.now() - startedAt : null;
    const reconciled = budget.reconcile(hasUsage ? message.usage : null, rates.get(target.model));
    const stale = cacheEpoch !== call.cacheEpoch;
    if (hasUsage && !stale && message.stopReason !== "error" && message.stopReason !== "aborted") {
      cache = { target, prefix, observedAt: performance.now(), reusableTokens: cacheRead + cacheWrite };
    } else if (!stale) {
      cache = "unobserved_call";
    }
    if (matched && message.durationMs !== undefined && message.stopReason !== "error" && message.stopReason !== "aborted") {
      latency.observe(target, message.durationMs);
    }
    const estimate = call.probeEstimate.proposed;
    write({
      type: "call",
      ...call,
      dispatched,
      matched,
      switched: matched ? call.switchPlanned : null,
      effectiveThinkingLevel: matched ? message.thinkingLevel ?? null : null,
      providerThinkingLevel: matched ? message.providerThinkingLevel ?? null : null,
      stopReason: message.stopReason,
      usage: hasUsage ? { input, output, totalTokens, cacheRead, cacheWrite, cacheWrite1h, reasoning } : null,
      latencyMs: actualLatency,
      latencySource: matched ? (message.durationMs === undefined ? "route_to_message_end" : "pi_response") : null,
      budgetAfter: budget.snapshot(ceiling),
      reconciliation: {
        ...reconciled,
        piCatalogEstimateUsd: hasUsage && message.usage.cost?.totalFromProvider !== true ? message.usage.cost?.total ?? null : null,
        cacheInvalidatedAfterEstimate: stale,
        costDeltaUsd: !stale && estimate && reconciled.source === "operator_rate_card_estimate"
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
  pi.on("agent_settled", () => {
    newTask = true;
    if (!pending) return;
    const reconciliation = budget.reconcile(null);
    cache = "unobserved_call";
    write({ type: "call_unobserved", ...pending.call, reconciliation, budgetAfter: budget.snapshot(ceiling) });
    pending = undefined;
  });

  pi.registerCommand("delegate", {
    description: "Evaluate a bounded, fresh-context subtask from a JSON specification",
    async handler(args, ctx) {
      const parentTaskId = taskId;
      const parentBudget = budget;
      const subtaskId = randomUUID();
      const base = { type: "subtask", parentTaskId, subtaskId, delegationReason: "operator_requested" };
      let spec;
      try {
        spec = parseSubtask(JSON.parse(args));
      } catch {
        spec = null;
      }
      if (!spec || !ctx.isIdle()) {
        write({ ...base, status: spec ? "parent_busy" : "invalid_spec" });
        if (ctx.hasUI) ctx.ui.notify("Delegation requires an idle parent and a valid JSON specification.", "warning");
        return;
      }
      const candidates = (configState.config?.models ?? []).flatMap((entry) => {
        const physical = ctx.modelRegistry.find(entry.provider, entry.id);
        if (!physical || physical.api === "pi-virtual" || !ctx.modelRegistry.hasConfiguredAuth(physical)) return [];
        return [{ physical, thinkingLevels: getSupportedThinkingLevels(physical),
          rates: rates.get(`${physical.provider}/${physical.id}`) }];
      });
      const budgetBefore = parentBudget.snapshot(ceiling);
      const plan = planSubtask(spec, { engine, configState, candidates, scope: scope.snapshot(), budget: budgetBefore,
        latency: (model, thinking) => latency.estimate({ model, thinking }) });
      const latencyLimit = configState.config?.latencyTargetMs;
      const executionSpec = { ...spec, timeoutMs: Math.min(spec.timeoutMs, Math.floor(latencyLimit ?? spec.timeoutMs)) };
      const fresh = { parentMessagesCopied: 0, userMessages: plan.context.messages.length,
        snapshots: spec.files.length, tools: [], maxOutputTokens: spec.maxOutputTokens, timeoutMs: executionSpec.timeoutMs };
      const trace = { ...base, fresh, policy: plan.policy, selected: plan.policy.approved };
      const approved = plan.policy.approved;
      const candidate = approved && candidates.find(({ physical }) =>
        physical.provider === approved.model.provider && physical.id === approved.model.id);
      const bound = candidate && plan.policy.evidence.preDispatch.find(({ model }) =>
        model === `${candidate.physical.provider}/${candidate.physical.id}`)?.assessment?.economics.proposed?.modeledColdCostUsd;
      if (!plan.policy.dispatchReady || !approved || !candidate || !candidate.rates || ceiling === null
        || latencyLimit == null || executionSpec.timeoutMs < 1 || bound === undefined) {
        write({ ...trace, status: "dispatch_blocked", budgetBefore, reservedUsd: 0, budgetAfter: budgetBefore });
        if (ctx.hasUI) ctx.ui.notify("Subtask evaluated. Child dispatch is disabled or policy prerequisites are missing.", "warning");
        return;
      }
      const { text, ...outcome } = await runBoundedChild({
        spec: executionSpec, approved, physical: candidate.physical, rates: candidate.rates, subtaskId, budget: parentBudget,
        ceilingUsd: ceiling, upperBoundUsd: bound, signal: ctx.signal,
        stream: (model, context, options) => ctx.modelRegistry.streamSimple(model, context, options),
      });
      write({ ...trace, ...outcome });
      if (ctx.hasUI) ctx.ui.notify(text ?? `Subtask ended with status ${outcome.status}.`, text ? "info" : "warning");
    },
  });

  pi.registerVirtualModel({
    provider: "routed-harness",
    id: "probe",
    name: "Routed Harness integration probe",
    thinkingLevels: ["off", "low", "medium", "high"],
    route(request, ctx) {
      const modelA = readModelRef(process.env.ROUTED_HARNESS_MODEL_A, "ROUTED_HARNESS_MODEL_A");
      const modelB = readModelRef(process.env.ROUTED_HARNESS_MODEL_B, "ROUTED_HARNESS_MODEL_B");
      if (sameModel(modelA, modelB)) throw new Error("Configure two distinct physical models");

      const selected = chooseModel(request, modelA, modelB);
      const prefix = projectPrefix(request.messages);
      const now = performance.now();
      const previous = request.failed ?? request.previous;
      const staying = previous ? { model: `${previous.model.provider}/${previous.model.id}`,
        thinking: previous.thinkingLevel ?? "unknown" } : null;
      const estimate = (target: CallIdentity) => estimateCall(target, prefix, cache, rates.get(target.model), now);
      const stayEstimate = staying ? estimate(staying) : null;
      function assess(ref: ModelRef, thinking: string) {
        const target = { model: `${ref.provider}/${ref.id}`, thinking };
        return { economics: compareCalls(stayEstimate, estimate(target), rates.get(target.model)),
          budget: budget.snapshot(ceiling), latency: latency.estimate(target) };
      }
      const probeAssessment = assess(selected, request.thinkingLevel);
      const context = engine && buildRoutingContext(request, modelB, modelA);
      const recommendation = context && engine?.recommend(structuredClone(context));
      const policy = context && evaluatePolicy({
        configState,
        recommendation: recommendation ?? null,
        reason: request.reason,
        previousModel: context.previousModel && modelRef(context.previousModel),
        trustedPaths: null,
        observedScope: scope.snapshot(),
        assess,
        tools: context.tools,
        availableModels: (configState.config?.models ?? []).flatMap((entry) => {
          const candidate = ctx.modelRegistry.find(entry.provider, entry.id);
          if (!candidate || candidate.api === "pi-virtual" || !ctx.modelRegistry.hasConfiguredAuth(candidate)) return [];
          return [{ ...modelRef(candidate), thinkingLevels: getSupportedThinkingLevels(candidate) }];
        }),
      });
      const call = makeCall(request, selected, recommendation, policy, probeAssessment.economics, probeAssessment.latency);
      const model = ctx.modelRegistry.find(selected.provider, selected.id);
      if (!model || model.api === "pi-virtual" || !ctx.modelRegistry.hasConfiguredAuth(model)) {
        write({ type: "probe_unavailable", ...call });
        throw new Error("The selected probe model is unavailable or missing provider authentication");
      }

      // The integration probe is the only dispatch path until pre-dispatch checks are complete.
      if (request.reason === "direct") {
        // Pi's agent-loop message_end cannot supply usage for direct calls such as compaction.
        const reconciliation = budget.reconcile(null);
        cache = "unobserved_call";
        cacheEpoch++;
        write({ type: "direct_route", ...call, reconciliation, budgetAfter: budget.snapshot(ceiling) });
      } else {
        pending = { call, startedAt: performance.now(), prefix };
      }
      return { model, thinkingLevel: request.thinkingLevel };
    },
  });
}
