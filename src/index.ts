import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import type { ExtensionAPI, ExtensionVirtualModel, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { selectEngine, type Recommendation } from "./engines.ts";
import { evaluatePolicy, parsePolicy, type PolicyConfigState, type PolicyDecision } from "./policy.ts";
import { buildRoutingContext } from "./routing-context.ts";
import { compareCalls, estimateCall, LatencyHistory, projectPrefix, TaskBudget, type CacheState, type CallIdentity, type ReportedUsage } from "./cost.ts";
import { isProbeRead, ScopeTracker } from "./scope.ts";
import { parseSubtask, planSubtask, runBoundedChild } from "./subtask.ts";
import { createLedgerJournal } from "./ledger-journal.ts";
import { crossProviderTask, readmeTask } from "./probe-task.ts";
import { CodingTask, codingTools, installCodingTools, localCodingApi } from "./coding-task.ts";

export { readmeTask } from "./probe-task.ts";

type ModelRef = { provider: string; id: string };
const rule = "temporary-tool-follow-up-v1";
const hostedCodingModels = [
  { provider: "google", id: "gemini-3.5-flash-lite", api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
  { provider: "openai-codex", id: "gpt-6.2-sol", api: "openai-codex-responses", baseUrl: "https://chatgpt.com/backend-api" },
] as const;

const isCoding = (model?: ModelRef) => model?.provider === "routed-harness" && model.id === "coding";
const isAuto = (model?: ModelRef) => model?.provider === "routed-harness" && (model.id === "auto" || isCoding(model));

function isPublicReadmeTask(request: ModelRouteRequest): boolean {
  const users = request.messages.filter((message) => message.role === "user");
  if (users.length !== 1) return false;
  const [user] = users;
  if (!user || user.role !== "user") return false;
  const text = typeof user.content === "string" ? user.content
    : user.content.length === 1 && user.content[0]?.type === "text" ? user.content[0].text : null;
  return text === readmeTask || text === crossProviderTask;
}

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
  const optIn = process.env.ROUTED_HARNESS_MODE === "active";
  const coding = process.env.ROUTED_HARNESS_MODE === "coding";
  const trustedReadme = process.env.ROUTED_HARNESS_SCOPE === "public-readme";
  const referenceProbe = process.env.ROUTED_HARNESS_REFERENCE_PROBE === "1";
  const hostedCoding = coding && process.env.ROUTED_HARNESS_HOSTED_CODING === "1";
  const configState = loadPolicy();
  const ceiling = configState.config?.taskCostCeilingUsd ?? null;
  const rates = new Map(configState.config?.rateCards.map((card) => [card.model, card]));
  const prefixes = configState.config?.sensitive.pathPrefixes ?? [];
  const ledgerDirectory = process.env.ROUTED_HARNESS_LEDGER_DIR;
  const latency = new LatencyHistory();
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
  let latest: { mode: string; summary: string; taskId: string } | undefined;
  let taskCalls: { model: string; pinnedEstimateUsd: number | null }[] = [];
  let taskStatus = "settled";
  let taskTouched = false;
  let referenceRequests = 0;
  let codingTask: CodingTask | undefined;
  const getCodingTask = () => {
    if (!codingTask) throw new Error("Coding task initialization failed.");
    return codingTask;
  };
  let budget = new TaskBudget();
  let taskId = randomUUID();
  let scope = new ScopeTracker(prefixes, optIn ? ["README.md"] : null);
  let newTask = false;
  let cache: CacheState = null;
  let cacheEpoch = 0;
  const runId = randomUUID();
  function write(record: object): void {
    if (tracePath) appendFileSync(tracePath, JSON.stringify({ runId, rule, ...record }) + "\n", { mode: 0o600 });
  }

  function makeCall(request: ModelRouteRequest, selected: ModelRef, recommendation: Recommendation | undefined,
    policy: PolicyDecision | undefined, probeEstimate: ReturnType<typeof compareCalls>,
    latencyEstimate: ReturnType<LatencyHistory["estimate"]>, pinnedEstimateUsd: number | null) {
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
      pinnedEstimateUsd,
      routingMode: policy?.mode === "active" ? "active" : engine ? "shadow" : "probe",
      switchReason: policy?.mode === "active"
        ? policy.rules.find((name) => name.startsWith("switch_")) ?? "no_model_switch"
        : "fixed_integration_rule",
      budgetBefore: budget.snapshot(ceiling),
      scope: scope.snapshot(),
      cacheEpoch,
    };
  }

  type Attempts = { responseCount: number; unverifiedResponse: boolean; payloadBytes?: number };
  let pending: { call: ReturnType<typeof makeCall>; startedAt: number; prefix: ReturnType<typeof projectPrefix>;
    ledger: TaskBudget; attempts: Attempts; googleResponseIds: Set<string> } | undefined;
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
    taskStatus = "settled";
    taskTouched = false;
    referenceRequests = 0;
    const owner = taskId;
    let journal: ReturnType<typeof createLedgerJournal> | undefined;
    budget = new TaskBudget(ledgerDirectory ? (checkpoint) => {
      journal ??= createLedgerJournal(ledgerDirectory, owner);
      journal(checkpoint);
    } : undefined);
    newTask = false;
  }
  if (coding) installCodingTools(pi, getCodingTask);
  pi.on("session_start", (_event, ctx) => {
    finishInternal(null, true);
    resetTask();
    cache = null;
    cacheEpoch++;
    write({ type: "extension_loaded", model: coding ? "routed-harness/coding" : "routed-harness/probe" });
    if (coding) {
      pi.setActiveTools(codingTools);
      const path = process.env.ROUTED_HARNESS_TASK_MANIFEST;
      const harborJson = ctx.mode === "json" && process.env.ROUTED_HARNESS_HARBOR === "1";
      if ((ctx.mode !== "print" && !harborJson) || !isCoding(ctx.model) || referenceProbe || !path) return;
      if (hostedCoding && (!harborJson || process.env.ROUTED_HARNESS_ENGINE !== "weighted")) return;
      try {
        codingTask = new CodingTask(ctx.cwd, JSON.parse(readFileSync(path, "utf8")), harborJson);
      } catch {
        write({ type: "coding_init_blocked", taskId });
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
      write({ type: "coding_tool_blocked", taskId, rule: "coding_tool_allowlist" });
      return { block: true, reason: "Coding mode permits only its workspace tools." };
    }
    scope.observe(event.toolName, event.input, ctx.cwd);
    if (ctx.model?.provider === "routed-harness" && !isProbeRead(event.toolName, event.input, ctx.cwd)) {
      write({ type: "probe_tool_blocked", taskId, reason: "outside_readme_probe" });
      return { block: true, reason: "The integration probe permits reading only README.md." };
    }
  });
  pi.on("cache_warming_decision", (_event, ctx) => {
    if (isAuto(ctx.model)) return { action: "stop" };
  });
  pi.on("session_before_compact", (_event, ctx) => {
    if (isAuto(ctx?.model)) return { cancel: true };
    cache = "compaction";
    cacheEpoch++;
    beginInternal("compaction");
  });
  pi.on("session_compact", (event) => {
    cache = "compaction";
    cacheEpoch++;
    if (!internal) beginInternal("compaction");
    finishInternal(event.compactionEntry.usage ?? null, event.fromExtension);
  });
  pi.on("session_compact_failed", () => finishInternal(null, true));
  pi.on("session_before_tree", ({ preparation }, ctx) => {
    if (preparation.userWantsSummary && isAuto(ctx.model)) return { cancel: true };
    if (preparation.userWantsSummary && preparation.entriesToSummarize.length) beginInternal("branch_summary");
  });
  pi.on("session_tree", (event) => {
    if (!internal && event.summaryEntry) beginInternal("branch_summary");
    if (internal?.kind === "branch_summary") finishInternal(event.summaryEntry?.usage ?? null, event.fromExtension ?? false);
    cache = "unobserved_call";
    cacheEpoch++;
  });
  pi.on("session_shutdown", () => {
    codingTask?.close();
    finishInternal(null, true);
    finishPending();
  });
  pi.on("before_provider_request", ({ payload }) => {
    const attempts = internal?.attempts ?? pending?.attempts;
    if (!attempts) return;
    const serialized = JSON.stringify(payload);
    if (serialized !== undefined) attempts.payloadBytes = Buffer.byteLength(serialized);
  });
  pi.on("after_provider_response", ({ status }) => {
    const attempts = internal?.attempts ?? pending?.attempts;
    if (!attempts) return;
    attempts.responseCount++;
    attempts.unverifiedResponse ||= status < 200 || status >= 300;
  });
  pi.on("provider_stream_event", ({ provider, model, data }) => {
    if (!pending || internal || provider !== "google" || pending.call.selected.provider !== provider
      || pending.call.selected.id !== model || !data || typeof data !== "object") return;
    const id = (data as { responseId?: unknown }).responseId;
    if (typeof id === "string" && id && pending.googleResponseIds.size < 2) pending.googleResponseIds.add(id);
  });
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant" || !pending) return;
    const { call, startedAt, prefix, ledger, attempts, googleResponseIds } = pending;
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
    const reconciled = ledger.settleRequest(call.requestId, hasUsage ? message.usage : null, rates.get(target.model),
      (attempts.responseCount !== 1 && !googleStreamMatched) || googleResponseIds.size > 1 || attempts.unverifiedResponse
      || message.stopReason === "error" || message.stopReason === "aborted");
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
    if (matched && hasUsage) taskCalls.push({ model: target.model, pinnedEstimateUsd: call.pinnedEstimateUsd });
    if (!matched || message.stopReason === "error" || message.stopReason === "aborted") taskStatus = message.stopReason === "aborted" ? "aborted" : "error";
    const projectedInputTokens = prefix.reduce((sum, part) => sum + part.tokens, 0);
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
      attempts: { ...attempts, responseEvidence: googleStreamMatched ? "matched_google_stream" : "http_callbacks" },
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
    cache = "unobserved_call";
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
    write({ type: "task_receipt", taskId, status: event?.aborted ? "aborted" : taskStatus, modelMix: mix, budget: snapshot,
      ...(coding ? { codingLimits: codingTask?.snapshot() ?? null } : {}),
      accountingComplete: !snapshot.unknownCalls && !snapshot.pendingCalls && !snapshot.journalFailed && !snapshot.reservedUsd,
      referenceBudget: referenceProbe || hostedCoding ? { ceilingUsd: configState.config?.referenceCostCeilingUsd ?? null,
        estimatedUsd: snapshot.referenceEstimatedUsd, actual: false } : null,
      cacheHitRate: totalInput ? snapshot.tokens.cacheRead / totalInput : null, actualBillingUsd: null,
      pinnedA: { model: baseline ? `${baseline.provider}/${baseline.id}` : null, basis: "cold_reference_estimate_on_observed_turns",
        estimateUsd: taskCalls.length && taskCalls.every((call) => call.pinnedEstimateUsd !== null)
          ? taskCalls.reduce((sum, call) => sum + call.pinnedEstimateUsd!, 0) : null } });
    taskTouched = false;
  });

  pi.registerCommand("route", {
    description: "Explain the latest route or use /route off to pin a physical model",
    async handler(args, ctx) {
      let summary: string;
      if (coding && args.trim() === "off") {
        summary = "Coding mode requires shared routing policy.";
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

  function routeFor(active: boolean, codingRoute = false): ExtensionVirtualModel["route"] {
    return (request, ctx) => {
      const modelA = active ? baseline ?? { provider: "openai-codex", id: "gpt-6.2-sol" }
        : readModelRef(process.env.ROUTED_HARNESS_MODEL_A, "ROUTED_HARNESS_MODEL_A");
      const modelB = active ? configState.config?.models.find((model) => model.tier === "economy")
        ?? { provider: "google", id: "gemini-3.5-flash-lite" }
        : readModelRef(process.env.ROUTED_HARNESS_MODEL_B, "ROUTED_HARNESS_MODEL_B");
      if (routingOff) throw new Error("Routing is off for this extension session.");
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
      if (hosted && hostedCandidates.length !== hostedCodingModels.length) {
        taskStatus = "blocked";
        write({ type: "route_blocked", requestId: randomUUID(), taskId, reason: request.reason, rule: "hosted_coding_credentials" });
        throw new Error("Both pinned hosted providers must have configured credentials.");
      }
      const reference = active && referenceProbe;
      if (reference && (!trustedReadme || !isPublicReadmeTask(request) || referenceRequests >= 2)) {
        taskStatus = "blocked";
        write({ type: "route_blocked", requestId: randomUUID(), taskId, reason: request.reason,
          rule: "reference_probe_boundary" });
        throw new Error("The reference-only probe allows at most two calls on the predefined README task.");
      }
      const prefix = projectPrefix(request.messages);
      const now = performance.now();
      const previous = request.failed ?? request.previous;
      const staying = previous ? { model: `${previous.model.provider}/${previous.model.id}`,
        thinking: previous.thinkingLevel ?? "unknown" } : null;
      const estimate = (target: CallIdentity) => estimateCall(target, prefix, cache, rates.get(target.model), now);
      const stayEstimate = staying ? estimate(staying) : null;
      function assess(ref: ModelRef, thinking: string) {
        const target = { model: `${ref.provider}/${ref.id}`, thinking };
        const rate = rates.get(target.model);
        let proposed = estimate(target);
        if (active && proposed && rate) {
          const physical = ctx.modelRegistry.find(ref.provider, ref.id);
          if (!physical || !(physical.contextWindow > 0) || !(physical.maxTokens > 0)) proposed = null;
          else proposed.modeledColdCostUsd = (physical.contextWindow * (rate.upperInput ?? Math.max(rate.input, rate.cacheRead, rate.cacheWrite))
            + physical.maxTokens * (rate.upperOutput ?? rate.output)) / 1e6;
        }
        return { economics: compareCalls(stayEstimate, proposed, rate),
          budget: budget.snapshot(ceiling), latency: estimateLatency(target) };
      }
      const context = engine && buildRoutingContext(request, modelB, modelA);
      const recommendation = context && engine?.recommend(structuredClone(context));
      const settings = active ? pi.getSettings() : undefined;
      const policy = (context || active) ? evaluatePolicy({
        configState,
        recommendation: recommendation ?? null,
        reason: request.reason,
        previousModel: previous ? modelRef(previous.model) : null,
        trustedPaths: active && !codingRoute && trustedReadme && isPublicReadmeTask(request) ? ["README.md"] : null,
        observedScope: scope.snapshot(),
        enforce: active ? { journalEnabled: Boolean(ledgerDirectory && tracePath),
          boundedTransport: settings?.transport === "sse" && settings.retry?.enabled === false
            && settings.retry.provider?.maxRetries === 0, referenceProbe: reference, referenceCoding: hosted, codingTask: codingRoute } : undefined,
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
        taskStatus = "blocked";
        latest = { mode: "active", taskId, summary: policy?.explanation ?? "Routing denied." };
        write({ type: "route_blocked", requestId: randomUUID(), taskId, reason: request.reason, recommendation, policy });
        throw new Error(latest.summary);
      }
      const selected = active ? policy!.approved!.model : chooseModel(request, modelA, modelB);
      const thinking = active ? policy!.approved!.thinkingLevel : request.thinkingLevel;
      const assessment = assess(selected, thinking);
      const pinnedKey = baseline ? `${baseline.provider}/${baseline.id}` : null;
      const pinnedEstimate = pinnedKey ? estimateCall({ model: pinnedKey, thinking: "default" }, prefix, null, rates.get(pinnedKey), now) : null;
      const call = makeCall(request, selected, recommendation, policy, assessment.economics, assessment.latency, pinnedEstimate?.cost.totalUsd ?? null);
      const switchExplanation = call.switchReason === "switch_expected_savings" ? " The switch is estimated to save money."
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
      if (request.reason === "direct") {
        if (internal) {
          internal.routedModel = `${model.provider}/${model.id}`;
          internal.routeCount++;
        }
        const reconciliation = internal ? null : budget.reconcile(null);
        cache = "unobserved_call";
        cacheEpoch++;
        write({ type: "direct_route", ...call, accountingRequestId: internal?.requestId ?? null,
          reconciliation, budgetAfter: budget.snapshot(ceiling) });
      } else {
        if (!budget.beginRequest(call.requestId)) {
          write({ type: "probe_unavailable", ...call, reason: "journal_write_failed" });
          throw new Error("The request could not be recorded in the task journal.");
        }
        if (reference) referenceRequests++;
        pending = { call, startedAt: performance.now(), prefix, ledger: budget, attempts: newAttempts(), googleResponseIds: new Set() };
      }
      return { model, thinkingLevel: thinking };
    };
  }
  if (coding) pi.registerVirtualModel({ provider: "routed-harness", id: "coding", name: "Routed Harness local coding task",
    thinkingLevels: ["off", "low", "medium", "high"], route: routeFor(true, true) });
  if (!coding) pi.registerVirtualModel({ provider: "routed-harness", id: "probe", name: "Routed Harness integration probe",
    thinkingLevels: ["off", "low", "medium", "high"], route: routeFor(false) });
  if (optIn) pi.registerVirtualModel({ provider: "routed-harness", id: "auto", name: "Routed Harness guarded routing",
    thinkingLevels: ["off", "low", "medium", "high"], route: routeFor(true) });
}
