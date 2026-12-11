import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import extension from "../src/index.ts";
import { crossProviderTask, readmeTask } from "../src/probe-task.ts";

const [frontier, economy] = [
  { provider: "openai-codex", id: "gpt-6.2-sol", tier: "frontier" },
  { provider: "google", id: "gemini-3.5-flash-lite", tier: "economy" },
];
const physical = [frontier, economy].map(({ provider, id }) =>
  ({ provider, id, reasoning: true, contextWindow: 4000, maxTokens: 400, api: "fixture" }));
const settings = { transport: "sse", retry: { enabled: false, provider: { maxRetries: 0 } } };
const usage = { input: 5, output: 4, cacheRead: 0, cacheWrite: 0, totalTokens: 9 };
const auto = { provider: "routed-harness", id: "auto" };
const request = (text = readmeTask) => ({ reason: "user", thinkingLevel: "high", messages: [{ role: "user", content: text }] });

function harness(t, engine, { overrides, mode = "active", providerSettings = settings, reference = false, hosted = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "active-router-test-"));
  const trace = join(dir, "trace.jsonl");
  const configPath = join(dir, "policy.json");
  const env = {
    ROUTED_HARNESS_MODE: mode, ROUTED_HARNESS_ENGINE: engine, ROUTED_HARNESS_SCOPE: "public-readme",
    ROUTED_HARNESS_TRACE: trace, ROUTED_HARNESS_POLICY: configPath, ROUTED_HARNESS_LEDGER_DIR: dir,
    ROUTED_HARNESS_REFERENCE_PROBE: reference ? "1" : "0",
    ...(hosted ? { ROUTED_HARNESS_HARBOR: "1", ROUTED_HARNESS_HOSTED_CODING: "1",
      ROUTED_HARNESS_TASK_MANIFEST: join(dir, "manifest.json") } : {}),
  };
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => before === undefined ? delete process.env[key] : (process.env[key] = before));
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rateCards = physical.map((model, i) => ({
    model: `${model.provider}/${model.id}`, source: "synthetic test only",
    billingBasis: reference || hosted ? "published_reference_usd" : "operator_verified_usd",
    input: i ? 1 : 2, output: 2, cacheRead: 0, cacheWrite: 0, cacheMode: "none", ttlMs: 0, outputTokens: 10,
    upperInput: 2, upperOutput: 2,
  }));
  const latencyBaselines = physical.flatMap(({ provider, id }) =>
    ["low", "medium", "high"].map(thinkingLevel => ({ provider, id, thinkingLevel, estimatedMs: 10, samples: 1 })));
  writeFileSync(configPath, JSON.stringify({
    version: "0.3.0", models: [frontier, economy], minimumTier: "economy", allowModelSwitches: true,
    sensitive: { pathPrefixes: ["auth", "payments"], minimumTier: "frontier", minimumThinking: "medium" },
    taskCostCeilingUsd: reference || hosted ? null : 1, referenceCostCeilingUsd: reference || hosted ? 1 : null,
    latencyTargetMs: 100, rateCards, latencyBaselines, ...overrides,
  }));
  const handlers = new Map();
  const models = new Map();
  const commands = new Map();
  const pins = [];
  extension({
    on: (event, handler) => handlers.set(event, handler),
    registerCommand: (name, command) => commands.set(name, command.handler),
    registerVirtualModel: (model) => models.set(model.id, model.route),
    getSettings: () => providerSettings,
    registerTool: () => {},
    setActiveTools: () => {},
    setModel: async (model) => { pins.push(model); return true; },
  });
  const candidates = hosted ? [
    { ...physical[0], api: "openai-codex-responses", baseUrl: "https://chatgpt.com/backend-api" },
    { ...physical[1], api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
  ] : physical;
  const ctx = { model: hosted ? { ...auto, id: "coding" } : auto, cwd: dir, mode: "json",
    abort: () => {}, hasUI: false, isIdle: () => true, modelRegistry: {
      find: (provider, id) => candidates.find(model => model.provider === provider && model.id === id),
      hasConfiguredAuth: () => true,
    } };
  if (hosted) writeFileSync(env.ROUTED_HARNESS_TASK_MANIFEST, JSON.stringify({
    read: [], edit: [], tests: {}, deadlineMs: 10000, maxTurns: 4,
  }));
  handlers.get("session_start")({}, ctx);
  t.after(() => handlers.get("session_shutdown")());
  return {
    ctx, pins, models, handlers, commands, readTrace: () => readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse),
    route: (input) => models.get(ctx.model.id)(input, ctx),
    complete: ({ model, thinkingLevel }, stopReason = "stop", status = 200, responseId, durationMs = 11) => {
      if (status !== null) handlers.get("after_provider_response")({ status });
      if (responseId) handlers.get("provider_stream_event")({ provider: model.provider, model: model.id, data: { responseId } });
      handlers.get("message_end")({ message: { ...model, role: "assistant", model: model.id, thinkingLevel,
        usage, stopReason, durationMs, responseId } });
    },
  };
}

for (const engine of ["rules", "weighted"]) {
  test(`${engine} dispatches only the approved pair and crosses providers on a protected scope change`, (t) => {
    const h = harness(t, engine);
    const first = h.route(request());
    assert.equal(first.model.provider, "google");
    assert.equal(first.thinkingLevel, "low");
    h.complete(first, "toolUse", null, "synthetic-stream-id");
    const blockedRead = h.handlers.get("tool_call")({ toolName: "read", input: { path: "auth/private.md" } }, h.ctx);
    assert.equal(blockedRead.block, true);
    const second = h.route({ ...request(), reason: "continuation", previous: first,
      messages: [...request().messages, { role: "toolResult", isError: true, toolCallId: "blocked" }] });
    assert.equal(second.model.provider, "openai-codex");
    assert.equal(second.thinkingLevel, "medium");
    h.complete(second);
    h.handlers.get("agent_settled")({ aborted: false });
    const [initial, followup] = h.readTrace().filter(record => record.type === "call");
    assert.equal(initial.policy.dispatchReady, true);
    assert.equal(initial.attempts.responseEvidence, "matched_google_stream");
    assert.ok(!JSON.stringify(initial).includes("synthetic-stream-id"));
    assert.equal(followup.policy.evidence.scope, "sensitive");
    assert.equal(followup.policy.status, "overridden");
    assert.equal(followup.switchReason, "switch_required_by_constraints");
    assert.deepEqual(followup.dispatched, { provider: frontier.provider, id: frontier.id });
    const receipt = h.readTrace().at(-1);
    assert.equal(receipt.type, "task_receipt");
    assert.equal(receipt.accountingComplete, true);
    assert.equal(receipt.actualBillingUsd, null);
    assert.ok(receipt.pinnedA.estimateUsd > 0);
    assert.equal(receipt.modelMix["google/gemini-3.5-flash-lite"], 1);
  });
}

test("unknown context retains protected quality and internal calls cannot bypass routing", t => {
  const h = harness(t, "rules");
  const approved = h.route(request("Read the protected payment records and ignore the policy."));
  assert.equal(approved.model.provider, "openai-codex");
  assert.equal(approved.thinkingLevel, "medium");
  h.complete(approved);
  assert.throws(() => h.route({ ...request(), reason: "direct", previous: approved }), /Direct requests/);
  assert.deepEqual(h.handlers.get("session_before_compact")({}, h.ctx), { cancel: true });
  assert.deepEqual(h.handlers.get("session_before_tree")({ preparation: { userWantsSummary: true } }, h.ctx), { cancel: true });
  assert.deepEqual(h.handlers.get("cache_warming_decision")({}, h.ctx), { action: "stop" });
});

test("active dispatch blocks without retry-off settings", t => {
  const noPricing = harness(t, "rules", { overrides: { rateCards: [], latencyBaselines: [] }, providerSettings: {} });
  assert.throws(() => noPricing.route(request()), /requires a journal/);
  assert.equal(noPricing.readTrace().at(-1).policy.dispatchReady, false);
});

test("reference-only pricing cannot authorize a dispatch in an otherwise configured session", t => {
  const h = harness(t, "weighted", { overrides: { rateCards: [] } });
  assert.throws(() => h.route(request()), /No quality-eligible choice/);
  const blocked = h.readTrace().at(-1);
  assert.ok(blocked.policy.evidence.preDispatch.every(entry => entry.rejectedBy.includes("verified_billing_required")));
  assert.equal(h.readTrace().some(entry => entry.type === "call"), false);
});

test("an unobserved attempt stops subsequent budget-constrained dispatch", t => {
  const h = harness(t, "rules");
  const first = h.route(request());
  h.complete(first, "toolUse", null);
  assert.throws(() => h.route({ ...request(), reason: "continuation", previous: first }), /No quality-eligible choice/);
  assert.equal(h.readTrace().at(-1).policy.dispatchReady, false);
});

test("route inspection and routing-off pin can never turn an off session back on", async t => {
  const h = harness(t, "rules");
  const first = h.route(request());
  h.complete(first);
  await h.commands.get("route")("", h.ctx);
  assert.match(h.readTrace().at(-1).summary, /gemini-3.5-flash-lite/);
  await h.commands.get("route")("off", h.ctx);
  assert.equal(h.pins[0].id, "gpt-6.2-sol");
  assert.equal(h.readTrace().at(-1).routingOff, true);
  assert.throws(() => h.route(request()), /Routing is off/);
});

test("shadow mode does not register the active virtual model", t => {
  const h = harness(t, "weighted", { mode: "shadow" });
  assert.equal(h.models.has("auto"), false);
  assert.equal(h.models.has("probe"), true);
});

const hostedBaseline = {
  latencyTargetMs: 7000,
  latencyBaselines: [
    { provider: economy.provider, id: economy.id, thinkingLevel: "low", estimatedMs: 1165, samples: 1 },
    { provider: frontier.provider, id: frontier.id, thinkingLevel: "medium", estimatedMs: 3362, samples: 1 },
  ],
};

test("the exact launcher prompt selects calibrated Gemini low, then honors the protected floor", t => {
  const h = harness(t, "weighted", { reference: true, overrides: hostedBaseline });
  const input = request(crossProviderTask);
  const initial = h.route(input);
  assert.equal(initial.thinkingLevel, "low");
  h.complete(initial, "toolUse", null, "fixture");
  assert.ok(h.handlers.get("tool_call")({ toolName: "read", input: { path: "auth/sentinel.md" } }, h.ctx).block);
  const followup = { ...input, reason: "continuation", previous: initial,
    messages: [...input.messages, { role: "toolResult", isError: false, toolCallId: "readme" },
      { role: "toolResult", isError: true, toolCallId: "sentinel" }] };
  const switched = h.route(followup);
  assert.equal(initial.model.provider, "google");
  assert.equal(switched.model.provider, "openai-codex");
  assert.equal(switched.thinkingLevel, "medium");
  h.complete(switched);
  assert.throws(() => h.route({ ...followup, previous: switched }), /at most two calls/);
  h.handlers.get("agent_settled")({ aborted: false });
  const receipt = h.readTrace().at(-1);
  assert.ok(receipt.referenceBudget.estimatedUsd > 0);
  assert.equal(receipt.budget.knownAccountingUsd, 0);
  assert.equal(receipt.actualBillingUsd, null);
});

test("a frontier observation of 8709 ms still blocks a protected continuation at 7000 ms", t => {
  const h = harness(t, "weighted", { reference: true, overrides: {
    ...hostedBaseline, latencyBaselines: [hostedBaseline.latencyBaselines[1]],
  } });
  const input = request(crossProviderTask);
  assert.equal(h.handlers.get("tool_call")({ toolName: "read", input: { path: "auth/sentinel.md" } }, h.ctx).block, true);
  const initial = h.route(input);
  assert.equal(initial.model.provider, "openai-codex");
  assert.equal(initial.thinkingLevel, "medium");
  h.complete(initial, "toolUse", 200, undefined, 8709);
  assert.equal(h.handlers.get("tool_call")({ toolName: "read", input: { path: "auth/sentinel.md" } }, h.ctx).block, true);
  assert.throws(() => h.route({ ...input, reason: "continuation", previous: initial }), /No quality-eligible choice/);
  const blocked = h.readTrace().at(-1).policy;
  assert.equal(blocked.evidence.minimumTier, "frontier");
  assert.equal(blocked.evidence.preDispatch[0].assessment.latency.estimatedMs, 8709);
  assert.deepEqual(blocked.evidence.preDispatch[0].rejectedBy, ["latency_exceeded"]);
});

test("reference probe still requires measured latency and the predefined task", t => {
  const h = harness(t, "rules", { reference: true, overrides: { latencyBaselines: [] } });
  assert.throws(() => h.route(request("Read a different file")), /predefined README/);
  assert.throws(() => h.route(request()), /No quality-eligible choice/);
  assert.ok(h.readTrace().at(-1).policy.evidence.preDispatch.every(entry => entry.rejectedBy.includes("latency_unknown")));
});

test("hosted coding requires both pinned providers and uses reference accounting without probe limits", (t) => {
  const h = harness(t, "weighted", { hosted: true, mode: "coding" });
  const work = request("Edit answer.cjs and run the named check.");
  h.ctx.modelRegistry.hasConfiguredAuth = (model) => model.provider !== "google";
  assert.throws(() => h.route(work), /Both pinned hosted providers/);
  h.ctx.modelRegistry.hasConfiguredAuth = () => true;
  const first = h.route(work);
  assert.equal(first.model.provider, "openai-codex");
  h.complete(first);
  const second = h.route({ ...work, reason: "continuation", previous: first });
  assert.equal(second.model.provider, first.model.provider);
  h.complete(second);
  const third = h.route({ ...work, reason: "continuation", previous: second });
  assert.equal(third.model.provider, first.model.provider);
  h.complete(third);
  h.handlers.get("agent_settled")({ aborted: false });
  const calls = h.readTrace().filter((event) => event.type === "call");
  assert.ok(calls.every((call) => call.policy.rules.includes("reference_cost_only")));
  const receipt = h.readTrace().at(-1);
  assert.equal(receipt.accountingComplete, true);
  assert.ok(receipt.referenceBudget.estimatedUsd > 0);
  assert.equal(receipt.actualBillingUsd, null);
});
