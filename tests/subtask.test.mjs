import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { TaskBudget } from "../src/cost.ts";
import { selectEngine } from "../src/engines.ts";
import extension from "../src/index.ts";
import { parsePolicy } from "../src/policy.ts";
import { freshContext, parseSubtask, planSubtask, runBoundedChild } from "../src/subtask.ts";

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
