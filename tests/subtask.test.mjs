import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { TaskBudget } from "../src/cost.ts";
import { selectEngine } from "../src/engines.ts";
import extension from "../src/index.ts";
import { parsePolicy } from "../src/policy.ts";
import { delegateParentTask } from "../src/probe-task.ts";
import {
  compareDelegationEconomics, freshContext, MAX_RESOLVED_SUBTASK_BYTES, parseSubtask, planSubtask,
  resolveSubtaskFiles, runBoundedChild,
} from "../src/subtask.ts";

const model = { provider: "synthetic", id: "frontier", api: "synthetic", contextWindow: 4096, maxTokens: 1024 };
const rates = { model: "synthetic/frontier", source: "synthetic fixture", input: 1, output: 2,
  cacheRead: 0, cacheWrite: 0, cacheMode: "none", ttlMs: 0, outputTokens: 50 };
const frontier = { provider: model.provider, id: model.id, tier: "frontier" };
const economy = { provider: model.provider, id: "economy", tier: "economy" };
const spec = { reason: "review", instructions: "Summarize the snapshot", context: "limited context",
  files: [{ path: "auth/example.ts", content: "example snapshot" }], maxOutputTokens: 128, timeoutMs: 500 };
const policy = { version: "0.2.0", models: [economy, frontier], minimumTier: "economy",
  sensitive: { pathPrefixes: ["auth"], minimumTier: "frontier", minimumThinking: "medium" }, allowModelSwitches: true,
  taskCostCeilingUsd: 0.1, latencyTargetMs: 1000, rateCards: [rates] };
const usage = { input: 100, output: 15, totalTokens: 115, cacheRead: 0, cacheWrite: 0 };
const message = { provider: model.provider, model: model.id, role: "assistant", stopReason: "stop",
  content: [{ type: "text", text: "done" }], usage, durationMs: 5 };
const response = (value = message) => ({ result: async () => value });

function execute(overrides = {}) {
  return runBoundedChild({ spec, approved: { model: frontier, thinkingLevel: "medium" }, physical: model,
    budget: new TaskBudget(), ceilingUsd: 0.1, upperBoundUsd: 0.06, rates, subtaskId: "child",
    stream: (_model, _context, options) => {
      options.onResponse({ status: 200, headers: {} });
      return response();
    }, ...overrides });
}

test("the fresh child context has one user message, explicit snapshots and no tools or inherited context", () => {
  assert.deepEqual(parseSubtask(spec), spec);
  const context = freshContext(spec);
  assert.equal(context.messages.length, 1);
  assert.equal(context.messages[0].role, "user");
  assert.deepEqual(JSON.parse(context.messages[0].content), {
    instructions: spec.instructions, context: spec.context, snapshots: spec.files,
  });
  assert.deepEqual(context.tools, []);
  assert.equal(parseSubtask({ ...spec, tools: ["delegate"] }), null);
  assert.equal(parseSubtask({ ...spec, parentMessages: ["secret parent message"] }), null);
  assert.equal(parseSubtask({ ...spec, files: [{ path: "../auth.json", content: "fixture" }] }), null);
});

test("both engines apply the same protected floor and delegated latency and budget checks", () => {
  for (const id of ["rules", "weighted"]) {
    const input = { engine: selectEngine(id), configState: parsePolicy(policy),
      candidates: [{ physical: model, rates, thinkingLevels: ["low", "medium"] },
        { physical: { ...model, id: "economy" }, thinkingLevels: ["low", "medium"] }],
      scope: undefined, budget: new TaskBudget().snapshot(0.1),
      latency: () => ({ estimatedMs: 20, samples: 1, method: "median_same_model_and_effort" }) };
    const plan = planSubtask(spec, input);
    assert.equal(plan.policy.recommendation.engine, id);
    assert.deepEqual(plan.policy.approved, { model: frontier, thinkingLevel: "medium" });
    assert.equal(plan.policy.dispatchReady, false);
    assert.equal(planSubtask(spec, { ...input, latency: () => null }).policy.status, "blocked");
    assert.equal(planSubtask(spec, { ...input, configState: parsePolicy({ ...policy, taskCostCeilingUsd: 0.001 }) }).policy.status, "blocked");
    assert.equal(planSubtask(spec, { ...input, configState: parsePolicy({ ...policy, models: [economy] }) }).policy.status, "blocked");
  }
});

test("Pi registry and stream fixture verify one fresh call and exact parent reconciliation", async () => {
  const ledger = new TaskBudget();
  let dispatched = 0;
  const registry = new ModelRegistry({
    streamSimple(_model, context, options) {
      dispatched++;
      assert.deepEqual(context.tools, []);
      assert.equal(context.messages.length, 1);
      assert.equal(options.toolChoice, "none");
      assert.equal(options.maxRetries, 0);
      assert.equal(options.transport, "sse");
      assert.equal(options.reasoning, "medium");
      assert.equal(options.maxTokens, 128);
      options.onResponse({ status: 200, headers: {} });
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "done", reason: "stop", message });
      stream.end();
      return stream;
    },
  });
  const child = await execute({ budget: ledger, stream: registry.streamSimple.bind(registry) });
  assert.equal(dispatched, 1);
  assert.equal(child.status, "completed");
  assert.equal(child.reservedUsd, 0.06);
  assert.equal(child.budgetAfter.reservedUsd, 0);
  assert.deepEqual(child.usage, usage);
  assert.equal(child.budgetAfter.tokens.output, 15);
  assert.equal(ledger.reconcileChild("child", usage, rates, true), null);
  assert.equal(ledger.snapshot(0.1).tokens.output, 15);
});

test("concurrent children cannot double-spend or reuse a reservation ID", async () => {
  const budget = new TaskBudget();
  let complete;
  const running = execute({ budget, stream: (_model, _context, options) => {
    options.onResponse({ status: 200, headers: {} });
    return { result: () => new Promise((resolve) => { complete = resolve; }) };
  } });
  assert.equal(budget.snapshot(0.1).reservedUsd, 0.06);
  const blocked = await execute({ budget, subtaskId: "second", stream: () => assert.fail("must not dispatch") });
  assert.equal(blocked.status, "budget_blocked");
  complete(message);
  assert.equal((await running).status, "completed");
  assert.equal((await execute({ budget })).status, "budget_blocked");
  assert.equal(budget.snapshot(0.1).reservedUsd, 0);
});

test("timeout, cancellation and provider failure release reservations and account for unknown usage", async () => {
  const stalled = () => ({ result: () => new Promise(() => {}) });
  const timeout = await execute({ spec: { ...spec, timeoutMs: 10 }, stream: stalled });
  assert.equal(timeout.status, "timeout");
  assert.equal(timeout.budgetAfter.reservedUsd, 0);
  assert.equal(timeout.budgetAfter.unknownCalls, 1);
  const controller = new AbortController();
  const pending = execute({ stream: stalled, signal: controller.signal });
  controller.abort();
  assert.equal((await pending).status, "cancelled");
  const failed = await execute({ stream: () => { throw new Error("provider failure fixture"); } });
  assert.equal(failed.status, "provider_failure");
  assert.equal(failed.budgetAfter.unknownCalls, 1);
});

test("a child holds exactly one HTTP 5xx, and only under a retry policy", async () => {
  const overloaded = (times, status = 503) => (_model, _context, options) => {
    for (let i = 0; i < times; i++) options.onResponse({ status, headers: {} });
    return response({ ...message, stopReason: "error", errorMessage: "overloaded", content: [],
      usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0 } });
  };
  const counts = async (overrides) => {
    const { budgetAfter } = await execute(overrides);
    return [budgetAfter.unknownCalls, budgetAfter.unverifiedCalls, budgetAfter.unverifiedBoundUsd, budgetAfter.reservedUsd];
  };
  assert.deepEqual(await counts({ holdOverload: true, stream: overloaded(1) }), [0, 1, 0.06, 0]);
  assert.deepEqual(await counts({ stream: overloaded(1) }), [1, 0, 0, 0]);
  assert.deepEqual(await counts({ holdOverload: true, stream: overloaded(2) }), [1, 0, 0, 0]);
  assert.deepEqual(await counts({ holdOverload: true, stream: overloaded(0) }), [1, 0, 0, 0]);
  assert.deepEqual(await counts({ holdOverload: true, stream: overloaded(1, 408) }), [1, 0, 0, 0]);
});

test("invalid output, tool requests, missing usage and model substitution fail closed", async () => {
  for (const [mutation, status] of [
    [{ content: [] }, "invalid_output"],
    [{ content: [{ type: "toolCall", name: "delegate" }], stopReason: "toolUse" }, "unauthorized_tool"],
    [{ usage: null }, "usage_incomplete"],
    [{ usage: { ...usage, output: 129, totalTokens: 229 } }, "output_limit_exceeded"],
    [{ model: "unapproved" }, "model_mismatch"],
  ]) {
    const result = await execute({ stream: (_model, _context, options) => {
      options.onResponse({ status: 200, headers: {} });
      return response({ ...message, ...mutation });
    } });
    assert.equal(result.status, status);
    assert.equal(result.text, null);
    assert.equal(result.budgetAfter.reservedUsd, 0);
  }
});

test("child transport attempt evidence keeps successful-looking retry usage incomplete", async () => {
  const child = await execute({ stream: (_model, _context, options) => {
    options.onResponse({ status: 429, headers: {} });
    options.onResponse({ status: 200, headers: {} });
    return response();
  } });
  assert.equal(child.status, "usage_incomplete");
  assert.equal(child.budgetAfter.unknownCalls, 1);
  assert.equal(child.budgetAfter.tokens.output, usage.output);
  assert.equal(child.budgetAfter.reservedUsd, 0);
});

test("Pi command traces a blocked fresh delegation without calling the provider or leaking context", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "router-subtask-"));
  const trace = join(dir, "trace.jsonl");
  const previousTrace = process.env.ROUTED_HARNESS_TRACE;
  process.env.ROUTED_HARNESS_TRACE = trace;
  t.after(() => {
    if (previousTrace === undefined) delete process.env.ROUTED_HARNESS_TRACE;
    else process.env.ROUTED_HARNESS_TRACE = previousTrace;
    rmSync(dir, { recursive: true, force: true });
  });
  let command;
  extension({ on() {}, registerVirtualModel() {}, registerCommand(_, options) { command = options; } });
  await command.handler(JSON.stringify(spec), { isIdle: () => true, hasUI: false,
    modelRegistry: { find: () => undefined, streamSimple: () => assert.fail("must not call hosted child") } });
  const raw = readFileSync(trace, "utf8");
  const evidence = JSON.parse(raw);
  assert.equal(evidence.status, "dispatch_blocked");
  assert.equal(evidence.fresh.parentMessagesCopied, 0);
  assert.notEqual(evidence.parentTaskId, evidence.subtaskId);
  assert.equal(evidence.reservedUsd, 0);
  assert.equal(raw.includes(spec.files[0].content), false);
});

test("fresh-context delegation permits Gemini 3+ on cold snapshot messages without parent tool-call history", () => {
  const googleModel = {
    provider: "google",
    id: "gemini-3.5-flash-lite",
    api: "google-generative-ai",
    contextWindow: 4096,
    maxTokens: 1024,
  };
  const googleRates = {
    model: "google/gemini-3.5-flash-lite",
    source: "synthetic fixture",
    input: 0.3,
    output: 2.5,
    cacheRead: 0.03,
    cacheWrite: 0,
    cacheMode: "read",
    ttlMs: 300000,
    outputTokens: 50,
  };
  const ordinarySpec = {
    ...spec,
    files: [{ path: "docs/note.md", content: "ordinary snapshot" }],
  };
  const plan = planSubtask(ordinarySpec, {
    engine: selectEngine("weighted"),
    configState: parsePolicy({
      ...policy,
      sensitive: { pathPrefixes: ["auth"], minimumTier: "economy", minimumThinking: "low" },
      models: [{ provider: "google", id: "gemini-3.5-flash-lite", tier: "economy" }, frontier],
      rateCards: [googleRates, rates],
    }),
    candidates: [
      { physical: googleModel, rates: googleRates, thinkingLevels: ["low", "medium"] },
      { physical: model, rates, thinkingLevels: ["low", "medium"] },
    ],
    scope: { classification: "ordinary", observedActions: 2, opaqueActions: 0 },
    budget: new TaskBudget().snapshot(0.1),
    latency: () => ({ estimatedMs: 20, samples: 1, method: "median_same_model_and_effort" }),
  });
  assert.equal(plan.context.messages.length, 1);
  assert.equal(plan.policy.status, "approved");
  assert.equal(plan.policy.approved.model.provider, "google");
  assert.equal(plan.policy.approved.model.id, "gemini-3.5-flash-lite");
  assert.deepEqual(plan.policy.evidence.preDispatch[0].compatibility, { compatible: true });
});

test("reference-mode hosted /delegate probe runs GPT-6.2 Sol parent then reconciles Gemini 3.5 child via stream id", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "router-delegate-probe-"));
  const tracePath = join(dir, "trace.jsonl");
  const policyPath = join(dir, "policy.json");
  const tunedPolicy = JSON.parse(readFileSync(new URL("../benchmark-tuning-policy.json", import.meta.url), "utf8"));
  writeFileSync(policyPath, JSON.stringify(tunedPolicy));
  writeFileSync(join(dir, "README.md"), "# TRP2 Week 1: The Routed Harness\n");

  const vars = {
    ROUTED_HARNESS_MODE: "active",
    ROUTED_HARNESS_ENGINE: "weighted",
    ROUTED_HARNESS_SCOPE: "public-readme",
    ROUTED_HARNESS_REFERENCE_PROBE: "1",
    ROUTED_HARNESS_REFERENCE_DELEGATE: "1",
    ROUTED_HARNESS_POLICY: policyPath,
    ROUTED_HARNESS_TRACE: tracePath,
    ROUTED_HARNESS_LEDGER_DIR: dir,
  };
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  t.after(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const gpt = { provider: "openai-codex", id: "gpt-6.2-sol", reasoning: true, contextWindow: 4000, maxTokens: 400, api: "openai-codex-responses" };
  const gemini = { provider: "google", id: "gemini-3.5-flash-lite", reasoning: true, contextWindow: 4000, maxTokens: 400, api: "google-generative-ai" };
  const handlers = new Map();
  const virtuals = new Map();
  let delegateCommand;
  extension({
    on: (name, fn) => handlers.set(name, fn),
    registerVirtualModel: (def) => virtuals.set(def.id, def.route),
    registerCommand: (name, cmd) => { if (name === "delegate") delegateCommand = cmd; },
    getSettings: () => ({ transport: "sse", retry: { enabled: false, provider: { maxRetries: 0 } } }),
  });

  let streamCalls = 0;
  let lastChildContext = null;
  let lastChildOptions = null;
  const ctx = {
    cwd: dir,
    hasUI: false,
    isIdle: () => true,
    modelRegistry: {
      find: (provider, id) => [gpt, gemini].find((m) => m.provider === provider && m.id === id),
      hasConfiguredAuth: () => true,
      streamSimple(target, context, options) {
        streamCalls += 1;
        lastChildContext = context;
        lastChildOptions = options;
        // Google adapter omits HTTP onResponse callback and sends chunk responseId via onProviderStreamEvent.
        const stream = createAssistantMessageEventStream();
        queueMicrotask(async () => {
          if (target.provider === "google") {
            await options.onProviderStreamEvent({ responseId: "gem-resp-1" }, target);
          } else {
            options.onResponse({ status: 200 });
          }
          stream.push({
            type: "done",
            reason: "stop",
            message: {
              role: "assistant",
              provider: target.provider,
              model: target.id,
              api: target.api,
              stopReason: "stop",
              responseId: "gem-resp-1",
              durationMs: 25,
              content: [{ type: "text", text: "TRP2 Week 1: The Routed Harness" }],
              usage: { input: 30, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 40 },
            },
          });
          stream.end();
        });
        return stream;
      },
    },
  };

  handlers.get("session_start")({}, ctx);
  t.after(() => handlers.get("session_shutdown")());

  // Parent turn 1: starts unknown -> routed to GPT-6.2 Sol.
  const first = virtuals.get("auto")({
    reason: "user",
    thinkingLevel: "low",
    messages: [{ role: "user", content: delegateParentTask }],
  }, ctx);
  assert.equal(first.model.provider, "openai-codex");
  handlers.get("tool_call")({ toolName: "read", input: { path: "README.md" } }, ctx);
  handlers.get("after_provider_response")({ status: 200 });
  handlers.get("message_end")({
    message: {
      role: "assistant",
      provider: "openai-codex",
      model: "gpt-6.2-sol",
      thinkingLevel: first.thinkingLevel,
      stopReason: "toolUse",
      durationMs: 50,
      usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120 },
    },
  });

  // Parent turn 2: OpenAI toolCall in history forces provider_history_incompatible fallback to GPT.
  const second = virtuals.get("auto")({
    reason: "continuation",
    previous: first,
    messages: [
      { role: "user", content: delegateParentTask },
      {
        role: "assistant",
        provider: "openai-codex",
        model: "gpt-6.2-sol",
        api: "openai-codex-responses",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "call_r1", name: "read", arguments: { path: "README.md" } }],
      },
      { role: "toolResult", toolCallId: "call_r1", isError: false },
    ],
  }, ctx);
  assert.equal(second.model.provider, "openai-codex");
  handlers.get("after_provider_response")({ status: 200 });
  handlers.get("message_end")({
    message: {
      role: "assistant",
      provider: "openai-codex",
      model: "gpt-6.2-sol",
      thinkingLevel: second.thinkingLevel,
      stopReason: "stop",
      durationMs: 40,
      usage: { input: 150, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 160 },
    },
  });
  handlers.get("agent_settled")({ aborted: false });

  // Fresh-context /delegate on public README selects Gemini 3.5 Flash-Lite despite OpenAI parent history.
  const childSpec = {
    reason: "verify fresh child",
    instructions: "Report the title",
    context: "",
    files: [{ path: "README.md", content: "# TRP2 Week 1: The Routed Harness" }],
    maxOutputTokens: 64,
    timeoutMs: 5000,
  };
  await delegateCommand.handler(JSON.stringify(childSpec), ctx);
  assert.equal(streamCalls, 1);
  assert.equal(lastChildContext.messages.length, 1);
  assert.deepEqual(lastChildContext.tools, []);
  assert.equal(lastChildOptions.toolChoice, "none");

  // Non-empty context still forces unknown_scope_sensitive_floor -> GPT-6.2 Sol.
  await delegateCommand.handler(JSON.stringify({ ...childSpec, context: "parent context" }), ctx);
  // Sensitive snapshot still enforces sensitive_floor -> GPT-6.2 Sol.
  await delegateCommand.handler(JSON.stringify({
    ...childSpec, files: [{ path: "payments/card.ts", content: "secret" }],
  }), ctx);

  const rawTrace = readFileSync(tracePath, "utf8");
  const events = rawTrace.trim().split("\n").map(JSON.parse);
  const subtasks = events.filter((e) => e.type === "subtask");
  assert.equal(subtasks.length, 3);
  const [gemChild, unknownCtxChild, sensitiveChild] = subtasks;
  assert.equal(gemChild.status, "completed");
  assert.equal(gemChild.selected.model.provider, "google");
  assert.equal(gemChild.selected.model.id, "gemini-3.5-flash-lite");
  assert.equal(gemChild.fresh.parentMessagesCopied, 0);
  assert.equal(gemChild.budgetAfter.unknownCalls, 0);
  assert.equal(gemChild.budgetAfter.reservedUsd, 0);
  assert.equal(gemChild.reconciliation.source, "published_reference_estimate");
  assert.ok(Math.abs(gemChild.budgetAfter.referenceEstimatedUsd - (gemChild.budgetBefore.referenceEstimatedUsd + gemChild.reconciliation.costUsd)) < 1e-12);
  assert.ok(Math.abs(gemChild.budgetAfter.remainingUsd - (tunedPolicy.referenceCostCeilingUsd - gemChild.budgetAfter.referenceEstimatedUsd)) < 1e-12);
  assert.equal(unknownCtxChild.selected.model.provider, "openai-codex");
  assert.equal(sensitiveChild.selected.model.provider, "openai-codex");
  assert.equal(rawTrace.includes("# TRP2 Week 1: The Routed Harness"), false);
});

test("coding task_delegate delegates economical ordinary work, blocks uneconomical/recursive/pinned/sensitive abuse, and reconciles parent budget", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "router-coding-delegate-"));
  const tunedPolicy = JSON.parse(readFileSync(new URL("../benchmark-tuning-policy.json", import.meta.url), "utf8"));
  const manifestPath = join(dir, "manifest.json");
  const policyPath = join(dir, "policy.json");
  const tracePath = join(dir, "trace.jsonl");
  const ledgerDir = join(dir, "ledger");
  mkdtempSync;
  const { mkdirSync } = await import("node:fs");
  mkdirSync(ledgerDir);
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "payments"));
  writeFileSync(join(dir, "src/notes.md"), "# Architecture\nDetails about interval merging.\n");
  // Delegation only pays when the parent avoids reading a large file: inline snapshots must be written by the parent.
  writeFileSync(join(dir, "src/handbook.md"), "# Architecture\n" + "Interval merge rules and edge cases. ".repeat(500));
  writeFileSync(join(dir, "payments/ledger.ts"), "export const secret = 1;\n");
  writeFileSync(manifestPath, JSON.stringify({
    read: ["src/notes.md", "src/handbook.md"],
    edit: [],
    repository: { readRoots: ["payments"], editRoots: [] },
    tests: {},
    deadlineMs: 30_000,
    maxTurns: 10,
  }));
  writeFileSync(policyPath, JSON.stringify({
    ...tunedPolicy,
    latencyTargetMs: 10_000,
    referenceCostCeilingUsd: 0.25,
    latencyBaselines: [
      { provider: "google", id: "gemini-3.5-flash-lite", thinkingLevel: "low", estimatedMs: 500, samples: 1 },
      { provider: "openai-codex", id: "gpt-6.2-sol", thinkingLevel: "medium", estimatedMs: 1500, samples: 1 },
      { provider: "openai-codex", id: "gpt-6.2-sol", thinkingLevel: "low", estimatedMs: 1000, samples: 1 },
    ],
  }));

  const envVars = [
    "ROUTED_HARNESS_MODE", "ROUTED_HARNESS_HOSTED_CODING", "ROUTED_HARNESS_HARBOR", "ROUTED_HARNESS_BENCHMARK_MODE",
    "ROUTED_HARNESS_ENGINE", "ROUTED_HARNESS_TASK_MANIFEST", "ROUTED_HARNESS_POLICY",
    "ROUTED_HARNESS_TRACE", "ROUTED_HARNESS_LEDGER_DIR",
  ];
  const saved = Object.fromEntries(envVars.map((name) => [name, process.env[name]]));
  const setupSession = (mode = "Best") => {
    process.env.ROUTED_HARNESS_MODE = "coding";
    process.env.ROUTED_HARNESS_HOSTED_CODING = "1";
    process.env.ROUTED_HARNESS_HARBOR = "1";
    process.env.ROUTED_HARNESS_BENCHMARK_MODE = mode;
    process.env.ROUTED_HARNESS_ENGINE = "weighted";
    process.env.ROUTED_HARNESS_TASK_MANIFEST = manifestPath;
    process.env.ROUTED_HARNESS_POLICY = policyPath;
    process.env.ROUTED_HARNESS_TRACE = tracePath;
    process.env.ROUTED_HARNESS_LEDGER_DIR = ledgerDir;
  };
  setupSession("Best");
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const gpt = { provider: "openai-codex", id: "gpt-6.2-sol", reasoning: true, contextWindow: 4000, maxTokens: 1024,
    api: "openai-codex-responses", baseUrl: "https://chatgpt.com/backend-api" };
  const gemini = { provider: "google", id: "gemini-3.5-flash-lite", reasoning: true, contextWindow: 4000, maxTokens: 1024,
    api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com/v1beta" };

  function makeHarness(benchmarkMode = "Best") {
    setupSession(benchmarkMode);
    const handlers = new Map();
    const virtuals = new Map();
    const tools = new Map();
    extension({
      on: (name, fn) => handlers.set(name, fn),
      registerVirtualModel: (def) => virtuals.set(def.id, def.route),
      registerCommand: () => {},
      registerTool: (tool) => tools.set(tool.name, tool),
      setActiveTools: () => {},
      getSettings: () => ({ transport: "sse", retry: { enabled: false, provider: { maxRetries: 0 } } }),
    });
    let streamCalls = 0;
    let lastChildContext = null;
    let triggerNested = false;
    const ctx = {
      cwd: dir,
      mode: "json",
      hasUI: false,
      model: { provider: "routed-harness", id: "coding" },
      abort: () => {},
      isIdle: () => true,
      modelRegistry: {
        find: (provider, id) => [gpt, gemini].find((m) => m.provider === provider && m.id === id),
        hasConfiguredAuth: () => true,
        streamSimple(target, context, options) {
          streamCalls += 1;
          lastChildContext = context;
          const stream = createAssistantMessageEventStream();
          queueMicrotask(async () => {
            if (triggerNested) {
              triggerNested = false;
              const nested = await tools.get("task_delegate").execute("nested", {
                reason: "nested", instructions: "Try nested", context: "",
                files: [{ path: "src/notes.md", content: "x" }], maxOutputTokens: 64, timeoutMs: 2000,
              }, undefined, undefined, ctx);
              assert.equal(nested.isError, true);
              assert.match(nested.content[0].text, /Recursive delegation is disabled/);
            }
            if (target.provider === "google") {
              await options.onProviderStreamEvent({ responseId: "gem-child-1" }, target);
            } else {
              options.onResponse({ status: 200 });
            }
            stream.push({
              type: "done",
              reason: "stop",
              message: {
                role: "assistant",
                provider: target.provider,
                model: target.id,
                api: target.api,
                stopReason: "stop",
                responseId: "gem-child-1",
                durationMs: 30,
                content: [{ type: "text", text: "Concise extraction result." }],
                usage: { input: 240, output: 45, cacheRead: 0, cacheWrite: 0, totalTokens: 285 },
              },
            });
            stream.end();
          });
          return stream;
        },
      },
    };
    handlers.get("session_start")({}, ctx);
    t.after(() => handlers.get("session_shutdown")());
    return {
      handlers, virtuals, tools, ctx,
      getStreamCalls: () => streamCalls,
      getLastChildContext: () => lastChildContext,
      setTriggerNested: (v) => { triggerNested = v; },
    };
  }

  // 1. Frontier parent delegates ordinary summarization subtask to Gemini@low cleanly with recursion blocked.
  const best = makeHarness("Best");
  const parentPrompt = { role: "user", content: "Refactor the complex interval merge architecture in src/notes.md." };
  const route1 = best.virtuals.get("coding")({ reason: "user", messages: [parentPrompt], thinkingLevel: "medium" }, best.ctx);
  assert.equal(route1.model.id, "gpt-6.2-sol");
  best.handlers.get("after_provider_response")({ status: 200 });
  best.handlers.get("message_end")({
    message: {
      role: "assistant", provider: "openai-codex", model: "gpt-6.2-sol", thinkingLevel: "medium",
      stopReason: "toolUse", durationMs: 60,
      content: [{ type: "toolCall", id: "del-1", name: "task_delegate", arguments: {} }],
      usage: { input: 500, output: 80, cacheRead: 0, cacheWrite: 0, totalTokens: 580 },
    },
  });

  best.setTriggerNested(true);
  const delOk = await best.tools.get("task_delegate").execute("del-1", {
    reason: "summarize notes",
    instructions: "Summarize key interval rules from src/notes.md",
    context: "Ordinary docs helper",
    files: [], filePaths: ["src/handbook.md"],
    maxOutputTokens: 256,
    timeoutMs: 5000,
  }, undefined, undefined, best.ctx);
  assert.equal(delOk.isError, undefined);
  assert.equal(delOk.content[0].text, "Concise extraction result.");
  assert.equal(delOk.details.model, "google/gemini-3.5-flash-lite");
  assert.equal(delOk.details.thinkingLevel, "low");
  assert.equal(delOk.details.comparison.economical, true);
  assert.ok(delOk.details.comparison.netSavingsUsd > 0);
  assert.equal(best.getStreamCalls(), 1);
  assert.equal(best.getLastChildContext().messages.length, 1);
  assert.deepEqual(best.getLastChildContext().tools, []);

  // Sensitive snapshot forces frontier floor -> same tier -> uneconomical vs direct parent -> skipped without child call!
  const sensitiveSkip = await best.tools.get("task_delegate").execute("del-2", {
    reason: "inspect payments",
    instructions: "Summarize payments file",
    context: "",
    files: [{ path: "payments/ledger.ts", content: "export const secret = 1;\n".repeat(10) }],
    maxOutputTokens: 256,
    timeoutMs: 5000,
  }, undefined, undefined, best.ctx);
  assert.equal(sensitiveSkip.isError, true);
  assert.equal(sensitiveSkip.details.outcome.category, "policy_rejected");
  assert.equal(best.getStreamCalls(), 1);

  // Settle and verify parent+child accounting reconciliation & delegation summary in task_receipt.
  best.handlers.get("agent_settled")({ aborted: false });
  const events = readFileSync(tracePath, "utf8").trim().split("\n").map(JSON.parse);
  const completedSubtask = events.find((e) => e.type === "subtask" && e.status === "completed");
  assert.ok(completedSubtask);
  assert.equal(completedSubtask.delegationReason, "autonomous_tool");
  assert.equal(completedSubtask.fresh.parentMessagesCopied, 0);
  assert.ok(completedSubtask.costUsd === undefined && completedSubtask.reconciliation.costUsd > 0);
  const receipt = events.at(-1);
  assert.equal(receipt.type, "task_receipt");
  assert.equal(receipt.accountingComplete, true);
  assert.equal(receipt.delegations.count, 1);
  assert.equal(receipt.delegations.completed, 1);
  assert.deepEqual([receipt.delegationLifecycle.requested, receipt.delegationLifecycle.dispatched, receipt.delegationLifecycle.completed,
    receipt.delegationLifecycle.rejected], [3, 1, 1, 2], "nested and sensitive requests are rejected, one child ran");
  assert.ok(completedSubtask.comparison.copyBackCostUsd > 0, "re-writing a summary is charged to delegation");
  assert.equal(receipt.budget.tokens.input, 500 + 240);
  assert.equal(receipt.budget.tokens.output, 80 + 45);

  // 2. Pinned benchmark mode A disables autonomous delegation cleanly while exposing identical tool schema.
  const pinnedA = makeHarness("A");
  const pinnedRes = await pinnedA.tools.get("task_delegate").execute("del-pin", {
    reason: "summarize notes",
    instructions: "Summarize src/notes.md",
    context: "",
    files: [{ path: "src/notes.md", content: "hello" }],
    maxOutputTokens: 128,
    timeoutMs: 5000,
  }, undefined, undefined, pinnedA.ctx);
  assert.equal(pinnedRes.isError, true);
  assert.equal(pinnedRes.details.outcome.category, "policy_rejected");
  assert.match(pinnedRes.content[0].text, /pinned/);
  assert.equal(pinnedA.getStreamCalls(), 0);

  // 3. Parent already on economy (ordinary manifest) skips cold same-tier delegation as uneconomical, and escaping path poisons scope.
  const ordinaryManifest = join(dir, "ordinary-manifest.json");
  writeFileSync(ordinaryManifest, JSON.stringify({
    verifiedScope: "ordinary",
    read: ["src/notes.md"], edit: [], repository: { readRoots: ["src"], editRoots: [] },
    tests: {}, deadlineMs: 30_000, maxTurns: 10,
  }));
  const econParent = makeHarness("Best");
  process.env.ROUTED_HARNESS_TASK_MANIFEST = ordinaryManifest;
  econParent.handlers.get("session_start")({}, econParent.ctx);
  const routeEcon = econParent.virtuals.get("coding")({
    reason: "user", messages: [{ role: "user", content: "Read src/notes.md and summarize it." }], thinkingLevel: "low",
  }, econParent.ctx);
  assert.equal(routeEcon.model.id, "gemini-3.5-flash-lite");
  await econParent.handlers.get("provider_stream_event")({ provider: "google", model: "gemini-3.5-flash-lite", data: { responseId: "gem-par-1" } });
  econParent.handlers.get("message_end")({
    message: {
      role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", thinkingLevel: "low",
      stopReason: "toolUse", responseId: "gem-par-1", durationMs: 20,
      content: [{ type: "toolCall", id: "del-econ", name: "task_delegate", arguments: {} }],
      usage: { input: 200, output: 30, cacheRead: 0, cacheWrite: 0, totalTokens: 230 },
    },
  });
  const skipSameTier = await econParent.tools.get("task_delegate").execute("del-econ", {
    reason: "summarize notes",
    instructions: "Summarize src/notes.md",
    context: "",
    files: [{ path: "src/notes.md", content: "short note" }],
    maxOutputTokens: 128,
    timeoutMs: 5000,
  }, undefined, undefined, econParent.ctx);
  assert.equal(skipSameTier.isError, true);
  assert.equal(skipSameTier.details.comparison.economical, false);
  assert.equal(econParent.getStreamCalls(), 0);

  const escapeAttempt = await econParent.tools.get("task_delegate").execute("del-escape", {
    reason: "escape",
    instructions: "Read secret",
    context: "",
    files: [{ path: ".env", content: "SECRET=1" }],
    maxOutputTokens: 128,
    timeoutMs: 5000,
  }, undefined, undefined, econParent.ctx);
  assert.equal(escapeAttempt.isError, true);
  assert.equal(escapeAttempt.details.outcome.category, "policy_rejected");

  // 4. Bounded filePaths reference delegation: parent passes paths without pre-reading content,
  // harness resolves them cleanly with zero parent-history copy and exact non-double-counted economics.
  writeFileSync(join(dir, "src/runbook.md"), "# Runbook\n" + "Keep lease fencing strict across failovers. ".repeat(120));
  writeFileSync(join(dir, "src/huge.md"), "X".repeat(60_000));
  const refSpecStrict = parseSubtask({
    reason: "strict reject", instructions: "Summarize runbook", context: "",
    files: [], filePaths: ["src/runbook.md"], maxOutputTokens: 256, timeoutMs: 5000,
  });
  assert.equal(refSpecStrict, null);
  const refSpecAllowed = parseSubtask({
    reason: "allow filePaths", instructions: "Summarize runbook", context: "",
    filePaths: ["src/runbook.md"], maxOutputTokens: 256, timeoutMs: 5000,
  }, { allowFilePaths: true });
  assert.ok(refSpecAllowed && refSpecAllowed.filePaths?.length === 1);
  assert.equal(parseSubtask({
    reason: "dup path", instructions: "dup", context: "",
    files: [{ path: "src/runbook.md", content: "a" }],
    filePaths: ["src/runbook.md"], maxOutputTokens: 64, timeoutMs: 5000,
  }, { allowFilePaths: true }), null);

  const refManifest = join(dir, "ref-manifest.json");
  writeFileSync(refManifest, JSON.stringify({
    read: [], edit: [], repository: { readRoots: ["src", "payments"], editRoots: [] },
    tests: {}, deadlineMs: 30_000, maxTurns: 10,
  }));
  const refParent = makeHarness("Best");
  process.env.ROUTED_HARNESS_TASK_MANIFEST = refManifest;
  refParent.handlers.get("session_start")({}, refParent.ctx);
  const refRoute = refParent.virtuals.get("coding")({
    reason: "user", messages: [{ role: "user", content: "Refactor complex queue race and summarize src/runbook.md." }], thinkingLevel: "medium",
  }, refParent.ctx);
  assert.equal(refRoute.model.id, "gpt-6.2-sol");
  refParent.handlers.get("after_provider_response")({ status: 200 });
  refParent.handlers.get("message_end")({
    message: {
      role: "assistant", provider: "openai-codex", model: "gpt-6.2-sol", thinkingLevel: "medium",
      stopReason: "toolUse", durationMs: 50,
      content: [{ type: "toolCall", id: "del-ref-1", name: "task_delegate", arguments: {} }],
      usage: { input: 600, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 640 },
    },
  });
  const delRefOk = await refParent.tools.get("task_delegate").execute("del-ref-1", {
    reason: "summarize runbook",
    instructions: "Summarize src/runbook.md concisely",
    context: "",
    filePaths: ["src/runbook.md"],
    maxOutputTokens: 256,
    timeoutMs: 5000,
  }, undefined, undefined, refParent.ctx);
  assert.equal(delRefOk.isError, undefined, delRefOk.content[0].text);
  assert.equal(delRefOk.details.model, "google/gemini-3.5-flash-lite");
  assert.equal(delRefOk.details.comparison.economical, true);
  assert.ok(delRefOk.details.comparison.avoidedParentInputTokens > 1500);
  assert.ok(delRefOk.details.comparison.avoidedParentInputUsd > 0);
  assert.ok(delRefOk.details.comparison.netSavingsUsd > 0);
  assert.equal(refParent.getLastChildContext().messages.length, 1);
  assert.match(refParent.getLastChildContext().messages[0].content, /Keep lease fencing strict/);
  assert.deepEqual(refParent.getLastChildContext().tools, []);

  // Disallow oversized resolved batch (> MAX_RESOLVED_SUBTASK_BYTES) and sensitive/protected filePaths without calling child.
  const callsBeforeBlocks = refParent.getStreamCalls();
  writeFileSync(join(dir, "src/notes2.md"), "B".repeat(12_000));
  const tooLargeRes = await refParent.tools.get("task_delegate").execute("del-large", {
    reason: "too large", instructions: "Summarize large docs", context: "",
    filePaths: ["src/huge.md", "src/notes2.md"], maxOutputTokens: 256, timeoutMs: 5000,
  }, undefined, undefined, refParent.ctx);
  assert.equal(tooLargeRes.isError, true);
  assert.equal(tooLargeRes.details.outcome.category, "validation_error");
  assert.equal(refParent.getStreamCalls(), callsBeforeBlocks);

  const sensitiveRef = await refParent.tools.get("task_delegate").execute("del-sens-ref", {
    reason: "sensitive doc", instructions: "Summarize payments ledger", context: "",
    filePaths: ["payments/ledger.ts"], maxOutputTokens: 256, timeoutMs: 5000,
  }, undefined, undefined, refParent.ctx);
  assert.equal(sensitiveRef.isError, true);
  assert.equal(sensitiveRef.details.outcome.category, "policy_rejected");
  assert.equal(refParent.getStreamCalls(), callsBeforeBlocks);

  const deniedRef = await refParent.tools.get("task_delegate").execute("del-deny-ref", {
    reason: "hidden file", instructions: "Read .env", context: "",
    filePaths: [".env"], maxOutputTokens: 128, timeoutMs: 5000,
  }, undefined, undefined, refParent.ctx);
  assert.equal(deniedRef.isError, true);
  assert.equal(deniedRef.details.outcome.category, "policy_rejected");
  assert.equal(refParent.getStreamCalls(), callsBeforeBlocks);

  // Verify resolveSubtaskFiles helper rejects duplicates and over-limit resolves cleanly.
  assert.ok(MAX_RESOLVED_SUBTASK_BYTES === 64 * 1024);
  assert.equal(resolveSubtaskFiles(refSpecAllowed, () => "x".repeat(70_000)), null);

  // Reading a file via task_read marks it exposed in parent context so delegating it claims 0 avoided parent input.
  await refParent.tools.get("task_read").execute("read-ref-exposed", { path: "src/runbook.md" });
  refParent.handlers.get("tool_result")({
    toolName: "task_read",
    isError: false,
    content: [{ type: "text", text: "ok" }],
    details: { path: "src/runbook.md", workspaceRevision: 0, fileSha256: "abc" },
  });
  const delAfterRead = await refParent.tools.get("task_delegate").execute("del-ref-exposed", {
    reason: "summarize already-read runbook",
    instructions: "Summarize src/runbook.md",
    context: "",
    filePaths: ["src/runbook.md"],
    maxOutputTokens: 256,
    timeoutMs: 5000,
  }, undefined, undefined, refParent.ctx);
  assert.equal(delAfterRead.isError, true);
  assert.equal(delAfterRead.details.comparison.alreadyExposedFileRefs, 1);
  assert.equal(delAfterRead.details.comparison.avoidedParentInputTokens, 0);
  assert.equal(delAfterRead.details.comparison.avoidedParentInputUsd, 0);
  assert.equal(delAfterRead.details.comparison.economical, false);

  // Neutral delegation guidelines are exposed identically in Best and pinned A without altering schema.
  const pinnedForPrompt = makeHarness("A");
  assert.equal(pinnedForPrompt.tools.get("task_delegate").promptSnippet, refParent.tools.get("task_delegate").promptSnippet);
  assert.deepEqual(pinnedForPrompt.tools.get("task_delegate").promptGuidelines, refParent.tools.get("task_delegate").promptGuidelines);
  assert.ok(refParent.tools.get("task_delegate").promptGuidelines.some((g) => /already read/i.test(g)));

  // Route a continuation turn so stayEstimate exists and Stage 4 horizon metadata populates call & task receipts.
  const contRoute = refParent.virtuals.get("coding")({
    reason: "continuation",
    previous: { model: { provider: "openai-codex", id: "gpt-6.2-sol" }, thinkingLevel: "medium" },
    messages: [
      { role: "user", content: "Refactor complex queue race and summarize src/runbook.md." },
      { role: "assistant", content: [{ type: "toolCall", id: "read-ref-exposed", name: "task_read", arguments: { path: "src/runbook.md" } }] },
      { role: "toolResult", toolCallId: "read-ref-exposed", isError: false, content: [{ type: "text", text: "ok" }] },
    ],
    thinkingLevel: "medium",
  }, refParent.ctx);
  assert.equal(contRoute.model.id, "gpt-6.2-sol");
  refParent.handlers.get("after_provider_response")({ status: 200 });
  refParent.handlers.get("message_end")({
    message: {
      role: "assistant", provider: "openai-codex", model: "gpt-6.2-sol", thinkingLevel: "medium",
      stopReason: "stop", durationMs: 40, content: [{ type: "text", text: "Done." }],
      usage: { input: 700, output: 20, cacheRead: 500, cacheWrite: 0, totalTokens: 1220 },
    },
  });

  // Settling records Stage 4 horizon metadata in call and task receipts.
  refParent.handlers.get("agent_settled")({ aborted: false });
  const refTracePath = process.env.ROUTED_HARNESS_TRACE;
  const refEvents = readFileSync(refTracePath, "utf8").trim().split("\n").map(JSON.parse);
  const contCall = refEvents.filter((e) => e.type === "call").at(-1);
  const finalReceipt = refEvents.at(-1);
  assert.ok(contCall.estimationBasis.horizon);
  assert.equal(contCall.estimationBasis.horizon.horizonCalls, 4);
  assert.equal(finalReceipt.type, "task_receipt");
  assert.equal(finalReceipt.estimationBasis.horizonForecastsObserved, 1);
  assert.equal(finalReceipt.estimationBasis.latestHorizon.maxForecastTurns, 4);
});
