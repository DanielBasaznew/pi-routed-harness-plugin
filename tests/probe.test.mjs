import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import extension, { chooseModel } from "../src/index.ts";

const modelA = { provider: "example-a", id: "model-a", api: "example-api" };
const modelB = { provider: "example-b", id: "model-b", api: "example-api" };
const refA = { provider: modelA.provider, id: modelA.id };
const refB = { provider: modelB.provider, id: modelB.id };
const user = { reason: "user", messages: [] };
const followUp = { reason: "continuation", previous: { model: modelA }, messages: [{ role: "toolResult" }] };

test("the temporary rule switches after a tool result and resets for a new user request", () => {
  assert.deepEqual(chooseModel(user, refA, refB), refA);
  assert.deepEqual(chooseModel(followUp, refA, refB), refB);
  assert.deepEqual(chooseModel({ ...user, previous: { model: modelB } }, refA, refB), refA);
  assert.deepEqual(chooseModel({ ...followUp, messages: [] }, refA, refB), refA);
  assert.deepEqual(chooseModel({ ...followUp, reason: "retry", failed: { model: modelB } }, refA, refB), refB);
  assert.deepEqual(chooseModel({ ...followUp, reason: "direct" }, refA, refB), refA);
});

test("the extension registers the probe and records completed assistant calls", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "routed-harness-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const trace = join(directory, "trace.jsonl");
  const variables = {
    ROUTED_HARNESS_MODEL_A: "example-a/model-a",
    ROUTED_HARNESS_MODEL_B: "example-b/model-b",
    ROUTED_HARNESS_TRACE: trace,
  };
  for (const [name, value] of Object.entries(variables)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }
  const handlers = new Map();
  const registrations = [];
  extension({
    registerCommand: () => {},
    on: (name, handler) => handlers.set(name, handler),
    registerVirtualModel: (definition) => registrations.push(definition),
  });
  assert.equal(registrations.length, 1);
  const [probe] = registrations;
  assert.equal(probe.provider, "routed-harness");
  assert.equal(probe.id, "probe");
  const ctx = {
    modelRegistry: {
      find: (provider, id) => [modelA, modelB].find((model) => model.provider === provider && model.id === id),
      hasConfiguredAuth: () => true,
    },
  };
  handlers.get("session_start")();
  const usage = { input: 20, output: 5, cacheRead: 7, cacheWrite: 3, totalTokens: 35 };
  function complete(model, stopReason) {
    handlers.get("message_end")({
      message: { role: "assistant", provider: model.provider, model: model.id, thinkingLevel: "off", usage, durationMs: 42, stopReason },
    });
  }
  assert.equal(probe.route({ ...user, thinkingLevel: "low" }, ctx).model, modelA);
  handlers.get("before_provider_request")({ payload: { test: "never written into the trace" } });
  handlers.get("after_provider_response")({ status: 503, headers: { secret: "never logged" } });
  handlers.get("after_provider_response")({ status: 200, headers: {} });
  complete(modelA, "toolUse");
  assert.equal(probe.route({ ...followUp, thinkingLevel: "low" }, ctx).model, modelB);
  complete(modelB, "stop");
  const [loaded, first, second] = readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(loaded.type, "extension_loaded");
  assert.equal(first.reason, "user");
  assert.equal(first.previous, null);
  assert.equal(first.switched, false);
  assert.equal(second.reason, "continuation");
  assert.deepEqual(second.previous, refA);
  assert.deepEqual(second.selected, refB);
  assert.deepEqual(second.dispatched, refB);
  assert.equal(second.switched, true);
  assert.equal(second.matched, true);
  assert.equal(second.effectiveThinkingLevel, "off");
  assert.deepEqual(second.usage, usage);
  assert.equal(second.latencyMs, 42);
  assert.equal(first.runId, second.runId);
  assert.notEqual(first.requestId, second.requestId);
  assert.equal(first.attempts.responseCount, 2);
  assert.equal(first.attempts.unverifiedResponse, true);
  assert.ok(first.attempts.payloadBytes > 0);
  assert.equal(first.budgetAfter.pendingCalls, 0);
  assert.equal(first.budgetAfter.unknownCalls, 1);
  assert.ok(!readFileSync(trace, "utf8").includes("never"));
  const baseline = second.budgetAfter.tokens.input;
  handlers.get("session_before_compact")();
  assert.equal(probe.route({ ...followUp, reason: "direct", thinkingLevel: "low" }, ctx).model, modelA);
  handlers.get("session_compact")({ compactionEntry: { usage: { ...usage, cost: { total: 0.01, totalFromProvider: true } } } });
  const records = readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse);
  const [direct, summary] = records.slice(-2);
  assert.equal(direct.accountingRequestId, summary.requestId);
  assert.equal(summary.budgetAfter.tokens.input, baseline + usage.input);
  assert.equal(summary.budgetAfter.providerReportedUsd, 0.01);
  assert.equal(summary.budgetAfter.pendingCalls, 0);
  assert.throws(() => probe.route(user, {
    modelRegistry: { ...ctx.modelRegistry, hasConfiguredAuth: () => false },
  }), /missing provider authentication/);
});
