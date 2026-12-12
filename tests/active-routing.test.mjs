import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import extension from "../src/index.ts";
import { DEFAULT_THINKING_LEVEL } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/defaults.js";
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

function harness(t, engine, { overrides, mode = "active", providerSettings = settings, reference = false, hosted = false, repository = false, benchmarkMode, manifest, scopeAudit = "0" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "active-router-test-"));
  const trace = join(dir, "trace.jsonl");
  const configPath = join(dir, "policy.json");
  const env = {
    ROUTED_HARNESS_MODE: mode, ROUTED_HARNESS_ENGINE: engine, ROUTED_HARNESS_SCOPE: "public-readme",
    ROUTED_HARNESS_TRACE: trace, ROUTED_HARNESS_POLICY: configPath, ROUTED_HARNESS_LEDGER_DIR: dir,
    ROUTED_HARNESS_REFERENCE_PROBE: reference ? "1" : "0",
    ROUTED_HARNESS_BENCHMARK_MODE: benchmarkMode,
    ROUTED_HARNESS_SCOPE_AUDIT: scopeAudit,
    ROUTED_HARNESS_HARBOR: hosted ? "1" : undefined,
    ROUTED_HARNESS_HOSTED_CODING: hosted ? "1" : undefined,
    ROUTED_HARNESS_TASK_MANIFEST: repository || hosted ? join(dir, "manifest.json") : undefined,
  };
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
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
  const tools = new Map();
  extension({
    on: (event, handler) => handlers.set(event, handler),
    registerCommand: (name, command) => commands.set(name, command.handler),
    registerVirtualModel: (model) => models.set(model.id, model.route),
    getSettings: () => providerSettings,
    registerTool: (tool) => tools.set(tool.name, tool),
    setActiveTools: () => {},
    setModel: async (model) => { pins.push(model); return true; },
  });
  const candidates = hosted ? [
    { ...physical[0], api: "openai-codex-responses", baseUrl: "https://chatgpt.com/backend-api" },
    { ...physical[1], api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
  ] : repository ? physical.map((entry) => ({ ...entry, api: "routed-harness-local-coding" })) : physical;
  const ctx = { model: hosted || repository ? { ...auto, id: "coding" } : auto, cwd: dir, mode: hosted || !repository ? "json" : "print",
    abort: () => {}, hasUI: false, isIdle: () => true, modelRegistry: {
      find: (provider, id) => candidates.find(model => model.provider === provider && model.id === id),
      hasConfiguredAuth: () => true,
    } };
  if (hosted) writeFileSync(env.ROUTED_HARNESS_TASK_MANIFEST, JSON.stringify({
    read: [], edit: [], tests: {}, deadlineMs: 10000, maxTurns: 4,
  }));
  if (repository) {
    mkdirSync(join(dir, "payments"));
    writeFileSync(join(dir, "answer.cjs"), "ordinary");
    writeFileSync(join(dir, "payments/code.cjs"), "sensitive");
    writeFileSync(env.ROUTED_HARNESS_TASK_MANIFEST, JSON.stringify(manifest ?? {
      repository: { readRoots: ["payments"], editRoots: [] }, read: ["answer.cjs"], edit: [],
      tests: {}, deadlineMs: 10000, maxTurns: 8,
    }));
  }
  handlers.get("session_start")({}, ctx);
  t.after(() => handlers.get("session_shutdown")());
  return {
    ctx, pins, models, handlers, commands, tools, readTrace: () => readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse),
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

for (const engine of ["rules", "weighted"]) {
  test(`${engine} applies verified coding scope, failure escalation and recovery through shared policy`, async (t) => {
    const h = harness(t, engine, { mode: "coding", repository: true });
    const work = request("Read answer.cjs");
    const observe = (path) => h.tools.get("task_read").execute("read", { path });
    const messages = [...work.messages];
    const addTest = (id, name, isError) => messages.push(
      { role: "assistant", content: [{ type: "toolCall", id, name: "task_test", arguments: { name } }] },
      { role: "toolResult", toolName: "task_test", toolCallId: id, isError });
    const first = h.route(work);
    assert.equal(first.model.provider, "openai-codex");
    h.complete(first);
    await observe("answer.cjs");
    const next = (previous) => h.route({ ...work, messages: [...messages], reason: "continuation", previous });
    const ordinary = next(first);
    if (engine === "weighted") assert.equal(ordinary.model.provider, "google");
    h.complete(ordinary);
    const addEdit = () => messages.push(
      { role: "assistant", content: [{ type: "toolCall", id: "edit1", name: "task_patch", arguments: { changes: [{ path: "answer.cjs", oldText: "a", newText: "b" }] } }] },
      { role: "toolResult", toolName: "task_patch", toolCallId: "edit1", isError: false,
        details: { outcome: { category: "passed", tool: "task_patch", executed: true, workspaceRevision: 1 } } });
    addEdit();
    addTest("failed", "check", true);
    const escalated = next(ordinary);
    assert.equal(escalated.model.provider, "openai-codex");
    assert.equal(escalated.thinkingLevel, "medium", "the first failed repair raises the model, not the effort as well");
    h.complete(escalated);
    addTest("different", "unrelated", false);
    const stillFailed = next(escalated);
    assert.equal(stillFailed.model.provider, "openai-codex");
    h.complete(stillFailed);
    addTest("passed", "check", false);
    const recovered = next(stillFailed);
    assert.equal(recovered.model.provider, "google");
    h.complete(recovered);
    await observe("payments/code.cjs");
    await observe("answer.cjs");
    await assert.rejects(observe("../unknown"), /denied/);
    const sensitive = next(recovered);
    assert.equal(sensitive.model.provider, "openai-codex");
    h.complete(sensitive);
    const calls = h.readTrace().filter((entry) => entry.type === "call");
    assert.deepEqual(calls.map((call) => call.policy.evidence.scope),
      ["unknown", "ordinary", "ordinary", "ordinary", "ordinary", "sensitive"]);
    assert.ok(calls[2].policy.rules.includes("failure_escalation"));
    assert.ok(calls[4].policy.rules.includes("recovery_observed"));
    assert.ok(calls[5].policy.rules.includes("sensitive_floor"));
  });
}

test("ambiguous coding operations keep the unknown floor on later ordinary reads", async (t) => {
  const h = harness(t, "weighted", { mode: "coding", repository: true });
  const work = request("Read answer.cjs");
  const first = h.route(work);
  h.complete(first);
  const read = h.tools.get("task_read").execute;
  await assert.rejects(read("denied", { path: "../outside" }), /denied/);
  await read("ordinary", { path: "answer.cjs" });
  const second = h.route({ ...work, reason: "continuation", previous: first });
  h.complete(second);
  assert.equal(h.readTrace().at(-1).policy.evidence.scope, "unknown");
  assert.equal(second.model.provider, "openai-codex");
});

test("benchmark A and B never switch, and Best applies the shared unknown-scope floor", async (t) => {
  for (const [mode, expected, effort] of [["A", frontier, DEFAULT_THINKING_LEVEL], ["B", economy, "low"], ["Best", frontier, "medium"]]) {
    await t.test(mode, (subtest) => {
      const h = harness(subtest, "weighted", { hosted: true, mode: "coding", benchmarkMode: mode });
      const work = request("Read the repository files");
      const first = h.route(work);
      assert.equal(first.model.provider, expected.provider);
      assert.equal(first.thinkingLevel, effort);
      h.complete(first);
      const next = h.route({ ...work, reason: "continuation", previous: first, messages: [...work.messages,
        { role: "assistant", content: [{ type: "toolCall", id: "f", name: "task_test", arguments: { name: "native" } }] },
        { role: "toolResult", toolCallId: "f", isError: true }] });
      assert.equal(next.model.provider, expected.provider);
      if (mode !== "Best") assert.equal(next.thinkingLevel, effort);
      h.complete(next);
      h.handlers.get("agent_settled")({ aborted: false });
      const trace = h.readTrace();
      const calls = trace.filter((event) => event.type === "call");
      assert.ok(calls.every((call) => call.benchmarkMode === mode && !call.switched));
      assert.ok(calls.every((call) => call.policy.rules.includes(mode === "Best" ? "unknown_scope_sensitive_floor" : "benchmark_model_pin")));
      assert.equal(trace.at(-1).benchmarkMode, mode);
      assert.equal(trace.at(-1).accountingComplete, true);
    });
  }
});

test("benchmark pin fails closed on missing authentication and a mismatched prior dispatch", (t) => {
  const h = harness(t, "weighted", { hosted: true, mode: "coding", benchmarkMode: "B" });
  h.ctx.modelRegistry.hasConfiguredAuth = (candidate) => candidate.provider !== economy.provider;
  assert.throws(() => h.route(request()), /pinned benchmark provider/);
  h.ctx.modelRegistry.hasConfiguredAuth = () => true;
  assert.throws(() => h.route({ ...request(), reason: "continuation", previous: { model: frontier, thinkingLevel: "medium" } }),
    /previous dispatch did not use the pinned/);
});

test("initialization failures report safe policy and coding diagnostic reasons without leaking secrets", (t) => {
  const keys = [
    "ROUTED_HARNESS_MODE", "ROUTED_HARNESS_ENGINE", "ROUTED_HARNESS_HARBOR", "ROUTED_HARNESS_HOSTED_CODING",
    "ROUTED_HARNESS_BENCHMARK_MODE", "ROUTED_HARNESS_TRACE", "ROUTED_HARNESS_POLICY",
    "ROUTED_HARNESS_LEDGER_DIR", "ROUTED_HARNESS_TASK_MANIFEST", "SECRET_TOKEN_FIXTURE",
  ];
  const beforeEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(beforeEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const scenario of ["missing_policy", "invalid_policy_json", "missing_manifest", "invalid_manifest"]) {
    const dir = mkdtempSync(join(tmpdir(), "active-init-diag-"));
    const trace = join(dir, "trace.jsonl");
    const policyPath = join(dir, "policy.json");
    const manifestPath = join(dir, "manifest.json");
    const env = {
      ROUTED_HARNESS_MODE: "coding",
      ROUTED_HARNESS_ENGINE: "weighted",
      ROUTED_HARNESS_HARBOR: "1",
      ROUTED_HARNESS_HOSTED_CODING: "1",
      ROUTED_HARNESS_BENCHMARK_MODE: "A",
      ROUTED_HARNESS_TRACE: trace,
      ROUTED_HARNESS_POLICY: scenario === "missing_policy" ? join(dir, "absent-policy.json") : policyPath,
      ROUTED_HARNESS_LEDGER_DIR: dir,
      ROUTED_HARNESS_TASK_MANIFEST: scenario === "missing_manifest" ? join(dir, "absent-manifest.json") : manifestPath,
      SECRET_TOKEN_FIXTURE: "sk-secret-sentinel-should-never-appear",
    };
    Object.assign(process.env, env);
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(policyPath, scenario === "invalid_policy_json" ? "{bad json sk-leaked-token" : JSON.stringify({
      version: "0.3.0", models: [frontier, economy], minimumTier: "economy", allowModelSwitches: true,
      sensitive: { pathPrefixes: ["auth", "payments"], minimumTier: "frontier", minimumThinking: "medium" },
      taskCostCeilingUsd: null, referenceCostCeilingUsd: 1, latencyTargetMs: 100, rateCards: [], latencyBaselines: [],
    }));
    writeFileSync(manifestPath, scenario === "invalid_manifest"
      ? JSON.stringify({ workdir: "/testbed", read: ["../escape"], edit: [], tests: {}, deadlineMs: 1000, maxTurns: 2 })
      : JSON.stringify({ read: [], edit: [], tests: {}, deadlineMs: 1000, maxTurns: 2 }));
    const handlers = new Map();
    const models = new Map();
    extension({
      on: (event, handler) => handlers.set(event, handler),
      registerCommand: () => {},
      registerVirtualModel: (model) => models.set(model.id, model.route),
      getSettings: () => settings,
      registerTool: () => {},
      setActiveTools: () => {},
      setModel: async () => true,
    });
    const ctx = {
      model: { ...auto, id: "coding" }, cwd: dir, mode: "json", abort: () => {}, hasUI: false, isIdle: () => true,
      modelRegistry: { find: () => undefined, hasConfiguredAuth: () => true },
    };
    handlers.get("session_start")({}, ctx);
    t.after(() => handlers.get("session_shutdown")());
    const events = readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse);
    assert.doesNotMatch(readFileSync(trace, "utf8"), /sk-secret-sentinel-should-never-appear|sk-leaked-token/);
    if (scenario === "missing_policy" || scenario === "invalid_policy_json") {
      const policyEvent = events.find((entry) => entry.type === "policy_init_blocked");
      assert.ok(policyEvent, `expected policy_init_blocked for ${scenario}`);
      assert.equal(policyEvent.error, scenario === "missing_policy" ? "policy_missing" : "policy_invalid");
      assert.equal(policyEvent.phase, scenario === "missing_policy" ? "policy_read" : "policy_json");
      assert.ok(typeof policyEvent.reason === "string" && policyEvent.reason.length > 0);
    } else {
      const codingEvent = events.find((entry) => entry.type === "coding_init_blocked");
      assert.ok(codingEvent, `expected coding_init_blocked for ${scenario}`);
      assert.equal(codingEvent.phase, scenario === "missing_manifest" ? "manifest_read" : "coding_task_init");
      assert.ok(typeof codingEvent.reason === "string" && codingEvent.reason.length > 0);
      assert.throws(() => models.get("coding")(request(), ctx),
        scenario === "missing_manifest" ? /manifest_read/ : /coding_task_init/);
    }
  }
});

test("unknown-complexity coding prompt can downgrade after ordinary scope without escalation stickiness, while keeping real escalation", async (t) => {
  const h = harness(t, "weighted", { mode: "coding", repository: true });
  // Non-simplePrompt bug report => complexity "unknown" (score 2).
  const bugPrompt = request("Library crashes when helper receives a keyword parameter named func.");
  const first = h.route(bugPrompt);
  assert.equal(first.model.provider, "openai-codex");
  h.complete(first);

  // Observe ordinary read => scope turns ordinary with zero open failures.
  await h.tools.get("task_read").execute("r1", { path: "answer.cjs" });
  const second = h.route({ ...bugPrompt, reason: "continuation", previous: first });
  assert.equal(second.model.provider, "google");
  h.complete(second);
  const calls = h.readTrace().filter((entry) => entry.type === "call");
  assert.ok(calls[1].policy.rules.includes("coding_scope_verified"));
  assert.ok(!calls[1].policy.rules.includes("hold_frontier_until_recovery"));

  // Genuine post-edit execution_failed test escalates and holds frontier until recovery.
  const messages = [
    ...bugPrompt.messages,
    { role: "assistant", content: [{ type: "toolCall", id: "p1", name: "task_patch", arguments: { changes: [{ path: "answer.cjs", oldText: "a", newText: "b" }] } }] },
    { role: "toolResult", toolName: "task_patch", toolCallId: "p1", isError: false,
      details: { outcome: { category: "passed", tool: "task_patch", executed: true, workspaceRevision: 1 } } },
    { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "task_test", arguments: { name: "check" } }] },
    { role: "toolResult", toolName: "task_test", toolCallId: "t1", isError: true,
      content: [{ type: "text", text: "Test failed (exit 1)." }],
      details: { outcome: { category: "execution_failed", tool: "task_test", executed: true, testName: "check", exitCode: 1, workspaceRevision: 1, phase: "post_edit_repair_failure" } } },
  ];
  const escalated = h.route({ ...bugPrompt, reason: "continuation", previous: second, messages });
  assert.equal(escalated.model.provider, "openai-codex");
  h.complete(escalated);
  // Passing unrelated command keeps frontier via hold_frontier_until_recovery.
  const stillEscalated = h.route({
    ...bugPrompt,
    reason: "continuation",
    previous: escalated,
    messages: [
      ...messages,
      { role: "assistant", content: [{ type: "toolCall", id: "t2", name: "task_test", arguments: { name: "other" } }] },
      { role: "toolResult", toolName: "task_test", toolCallId: "t2", isError: false },
    ],
  });
  assert.equal(stillEscalated.model.provider, "openai-codex");
  h.complete(stillEscalated);
  assert.ok(h.readTrace().filter((entry) => entry.type === "call").at(-1).policy.rules.includes("hold_frontier_until_recovery"));
});

test("rejected task_test and validation errors do not trigger failedTestCommands or high thinking escalation", async (t) => {
  const h = harness(t, "weighted", { mode: "coding", repository: true });
  const work = request("Fix decorator keyword forwarding bug.");
  const first = h.route(work);
  assert.equal(first.model.provider, "openai-codex");
  h.complete(first);

  await h.tools.get("task_read").execute("r1", { path: "answer.cjs" });
  const msgs = [
    ...work.messages,
    { role: "assistant", content: [{ type: "toolCall", id: "bad-test", name: "task_test", arguments: { name: "pytest" } }] },
    { role: "toolResult", toolName: "task_test", toolCallId: "bad-test", isError: true,
      content: [{ type: "text", text: "Coding task test is not allowed." }],
      details: { outcome: { category: "policy_rejected", tool: "task_test", executed: false, testName: "pytest" } } },
    { role: "assistant", content: [{ type: "toolCall", id: "dup-patch", name: "task_patch", arguments: { changes: [] } }] },
    { role: "toolResult", toolName: "task_patch", toolCallId: "dup-patch", isError: true,
      content: [{ type: "text", text: "Coding task file access denied: each path may appear at most once per task_patch call." }],
      details: { outcome: { category: "validation_error", tool: "task_patch", executed: false } } },
  ];
  const next = h.route({ ...work, reason: "continuation", previous: first, messages: msgs });
  assert.equal(next.model.provider, "google");
  assert.equal(next.thinkingLevel, "low");
  h.complete(next);
  const lastCall = h.readTrace().filter((entry) => entry.type === "call").at(-1);
  assert.equal(lastCall.recommendation.evidence.tools.openFailures, 0);
  assert.equal(lastCall.recommendation.evidence.tools.failedTestCommands, 0);
  assert.equal(lastCall.policy.evidence.scope, "ordinary");
  assert.ok(!lastCall.policy.rules.includes("failure_escalation"));
});

test("cache-aware tuning policy models observed prefix reuse, switch cache loss and compaction invalidation while keeping cold bounds", async (t) => {
  const tunedPolicy = JSON.parse(readFileSync(new URL("../benchmark-tuning-policy.json", import.meta.url), "utf8"));
  const h = harness(t, "weighted", { hosted: true, mode: "coding", overrides: tunedPolicy });
  const work = request(`Read the repository bug report.\n${"context ".repeat(400)}`);
  const first = h.route(work);
  assert.equal(first.model.provider, "openai-codex");
  // Complete first turn with zero observed cacheRead -> next call must NOT assume cache reuse.
  h.handlers.get("after_provider_response")({ status: 200 });
  h.handlers.get("message_end")({
    message: { ...first.model, role: "assistant", model: first.model.id, thinkingLevel: first.thinkingLevel,
      usage: { input: 1000, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 1020 }, stopReason: "stop", durationMs: 50 },
  });
  const second = h.route({ ...work, reason: "continuation", previous: first, messages: [
    ...work.messages,
    { role: "assistant", content: [{ type: "text", text: "checking" }] },
  ] });
  // Stay candidate had 0 observed reusable tokens.
  const callsBeforeHit = h.readTrace().filter((entry) => entry.type === "call");
  assert.equal(callsBeforeHit[0].policy.evidence.preDispatch[0].assessment.economics.proposed.cacheAssumption, "no_cache_observation");

  // Complete second call on frontier with positive cacheRead to verify observed reuse & cross-model loss calculation.
  h.handlers.get("after_provider_response")({ status: 200 });
  h.handlers.get("message_end")({
    message: { ...second.model, role: "assistant", model: second.model.id, thinkingLevel: second.thinkingLevel,
      usage: { input: 200, output: 20, cacheRead: 800, cacheWrite: 0, totalTokens: 1020 }, stopReason: "stop", durationMs: 50 },
  });
  const third = h.route({ ...work, reason: "continuation", previous: second, messages: [
    ...work.messages,
    { role: "assistant", content: [{ type: "text", text: "checking" }] },
    { role: "user", content: "Read more" },
  ] });
  h.complete(third);
  // Compaction invalidates warm cache observation and (with extension-driven unknown billing) fails closed.
  h.handlers.get("session_compact")({ compactionEntry: { usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 60 } }, fromExtension: true });
  assert.throws(() => h.route({ ...work, reason: "continuation", previous: third, messages: [
    ...work.messages,
    { role: "user", content: "After compact" },
  ] }), /No quality-eligible choice/);
  const events = h.readTrace();
  const calls = events.filter((entry) => entry.type === "call");
  const stayAssessment = calls[2].policy.evidence.preDispatch.find((item) => item.model === "openai-codex/gpt-6.2-sol").assessment;
  // The whole 1000-token prompt of the previous call is the reuse candidate. The first prediction (candidate 0, actual 800)
  // is not scored, so confidence is 1 until a real prediction misses: 800/1000 on the second call gives (0.8 + 1) / 2.
  const stay = stayAssessment.economics.stay;
  assert.equal(stay.cacheCandidateTokens, 1000);
  assert.equal(stay.cacheAssumption, "observed_prefix_reuse_weighted");
  assert.equal(stay.tokens.cacheRead, Math.floor(1000 * (0.8 + 1) / 2));
  // Modeled cold upper bound remains governed by contextWindow * upperInput + maxTokens * upperOutput.
  assert.equal(stayAssessment.economics.proposed.modeledColdCostUsd, (4000 * 10 + 400 * 15) / 1e6);
  const blocked = events.filter((entry) => entry.type === "route_blocked").at(-1);
  const compactEntry = blocked.policy.evidence.preDispatch.find((item) => item.model === "openai-codex/gpt-6.2-sol");
  assert.equal(compactEntry.assessment.economics.stay.cacheAssumption, "compaction");
  assert.ok(compactEntry.rejectedBy.includes("budget_unknown"));
});

test("provider-history compatibility gate rejects incompatible switches to Gemini 3+ and falls back through shared policy", async (t) => {
  const h = harness(t, "weighted", { mode: "coding", repository: true });
  const bugPrompt = request("Library crashes when helper receives a keyword argument.");
  const first = h.route(bugPrompt);
  assert.equal(first.model.provider, "openai-codex");
  h.complete(first, "toolUse");

  // Simulate ordinary scope after an OpenAI Codex tool call (Best-v2 sequence).
  await h.tools.get("task_read").execute("r1", { path: "answer.cjs" });
  const foreignHistory = [
    ...bugPrompt.messages,
    {
      role: "assistant",
      provider: "openai-codex",
      model: "gpt-6.2-sol",
      api: "openai-codex-responses",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "call_1", name: "task_read", arguments: { path: "answer.cjs" } }],
    },
    { role: "toolResult", toolName: "task_read", toolCallId: "call_1", isError: false },
  ];
  const fallback = h.route({ ...bugPrompt, reason: "continuation", previous: first, messages: foreignHistory });
  assert.equal(fallback.model.provider, "openai-codex");
  assert.equal(fallback.model.id, "gpt-6.2-sol");
  h.complete(fallback);

  const calls = h.readTrace().filter((entry) => entry.type === "call");
  const decision = calls[1].policy;
  assert.equal(calls[1].switched, false);
  assert.equal(calls[1].switchReason, "no_model_switch");
  assert.ok(decision.rules.includes("coding_scope_verified"));
  assert.ok(decision.rules.includes("provider_history_incompatible"));
  assert.match(decision.explanation, /thought_signature/);
  const geminiCheck = decision.evidence.preDispatch.find((item) => item.model === "google/gemini-3.5-flash-lite");
  assert.deepEqual(geminiCheck.rejectedBy, ["provider_history_incompatible"]);
  assert.equal(geminiCheck.compatibility.compatible, false);
  assert.equal(geminiCheck.compatibility.code, "provider_history_incompatible");
  const gptCheck = decision.evidence.preDispatch.find((item) => item.model === "openai-codex/gpt-6.2-sol");
  assert.deepEqual(gptCheck.rejectedBy, []);
  assert.deepEqual(gptCheck.compatibility, { compatible: true });

  // Same-model Gemini 3+ toolCall missing thoughtSignature also rejects cleanly.
  const unsignedGemini = [
    ...bugPrompt.messages,
    {
      role: "assistant",
      provider: "google",
      model: "gemini-3.5-flash-lite",
      api: "google-generative-ai",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "g1", name: "task_read", arguments: { path: "answer.cjs" } }],
    },
    { role: "toolResult", toolName: "task_read", toolCallId: "g1", isError: false },
  ];
  const unsignedFallback = h.route({ ...bugPrompt, reason: "continuation", previous: first, messages: unsignedGemini });
  assert.equal(unsignedFallback.model.provider, "openai-codex");
  assert.ok(h.readTrace().filter((entry) => entry.type === "call").at(-1).policy.rules.includes("provider_history_incompatible"));
  h.complete(unsignedFallback);

  // Errored OpenAI turn without retained tool calls does NOT block Gemini.
  const abortedOpenAi = [
    ...bugPrompt.messages,
    {
      role: "assistant",
      provider: "openai-codex",
      model: "gpt-6.2-sol",
      api: "openai-codex-responses",
      stopReason: "error",
      content: [{ type: "toolCall", id: "err_1", name: "task_read", arguments: { path: "answer.cjs" } }],
    },
  ];
  const compatibleAfterError = h.route({ ...bugPrompt, reason: "continuation", previous: first, messages: abortedOpenAi });
  assert.equal(compatibleAfterError.model.provider, "google");
  h.complete(compatibleAfterError);
});

test("compatible signed Gemini history stays eligible and Gemini-to-GPT switching remains valid", (t) => {
  const h = harness(t, "weighted");
  const first = h.route(request());
  assert.equal(first.model.provider, "google");
  h.complete(first, "toolUse", null, "stream-g1");

  // Same-model Gemini 3+ continuation with valid base64 thoughtSignature stays on Gemini.
  const signedGeminiHistory = [
    ...request().messages,
    {
      role: "assistant",
      provider: "google",
      model: "gemini-3.5-flash-lite",
      api: "fixture",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "g1", name: "read", arguments: { path: "README.md" }, thoughtSignature: "c2lnbmF0dXJl" }],
    },
    { role: "toolResult", toolCallId: "g1", isError: false },
  ];
  const stayGemini = h.route({ ...request(), reason: "continuation", previous: first, messages: signedGeminiHistory });
  assert.equal(stayGemini.model.provider, "google");
  h.complete(stayGemini, "toolUse", null, "stream-g2");

  // Sensitive scope after Gemini toolCall still cleanly switches UP to GPT-6.2 Sol.
  const blocked = h.handlers.get("tool_call")({ toolName: "read", input: { path: "auth/private.md" } }, h.ctx);
  assert.equal(blocked.block, true);
  const escalateToGpt = h.route({
    ...request(),
    reason: "continuation",
    previous: stayGemini,
    messages: [...signedGeminiHistory, { role: "toolResult", toolCallId: "blocked", isError: true }],
  });
  assert.equal(escalateToGpt.model.provider, "openai-codex");
  assert.equal(escalateToGpt.model.id, "gpt-6.2-sol");
  h.complete(escalateToGpt);
  const calls = h.readTrace().filter((entry) => entry.type === "call");
  assert.equal(calls[2].switched, true);
  assert.deepEqual(calls[2].policy.evidence.preDispatch.find((item) => item.model === "openai-codex/gpt-6.2-sol").compatibility, {
    compatible: true,
  });
});

test("shared policy blocks fail-closed when Gemini 3+ is incompatible and no compatible fallback exists", (t) => {
  const onlyEconomy = { provider: "google", id: "gemini-3.5-flash-lite", tier: "economy" };
  const h = harness(t, "weighted", {
    overrides: {
      models: [onlyEconomy],
      sensitive: { pathPrefixes: ["auth", "payments"], minimumTier: "economy", minimumThinking: "medium" },
      latencyBaselines: ["low", "medium", "high"].map((thinkingLevel) => ({
        provider: onlyEconomy.provider, id: onlyEconomy.id, thinkingLevel, estimatedMs: 10, samples: 1,
      })),
    },
  });
  const incompatibleMessages = [
    ...request().messages,
    {
      role: "assistant",
      provider: "openai-codex",
      model: "gpt-6.2-sol",
      api: "openai-codex-responses",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "o1", name: "read", arguments: { path: "README.md" } }],
    },
    { role: "toolResult", toolCallId: "o1", isError: false },
  ];
  assert.throws(
    () => h.route({ ...request(), reason: "continuation", messages: incompatibleMessages }),
    /No quality-eligible choice passes the compatibility/,
  );
  const blocked = h.readTrace().filter((entry) => entry.type === "route_blocked").at(-1);
  assert.ok(blocked.policy.rules.includes("provider_history_incompatible"));
  assert.ok(blocked.policy.rules.includes("pre_dispatch_conflict"));
  assert.deepEqual(blocked.policy.evidence.preDispatch[0].rejectedBy, ["provider_history_incompatible"]);
});

test("post-recovery routing selects compatible calibrated gpt-6.2-sol low fallback instead of blocking on latency_unknown", async (t) => {
  const tunedPolicy = JSON.parse(readFileSync(new URL("../benchmark-tuning-policy.json", import.meta.url), "utf8"));
  const bugPrompt = request("Library crashes when helper forwards keyword argument func.");
  const buildMessages = (passed) => [
    ...bugPrompt.messages,
    {
      role: "assistant",
      provider: "openai-codex",
      model: "gpt-6.2-sol",
      api: "openai-codex-responses",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "o1", name: "task_read", arguments: { path: "answer.cjs" } }],
    },
    { role: "toolResult", toolName: "task_read", toolCallId: "o1", isError: false },
    {
      role: "assistant",
      provider: "openai-codex",
      model: "gpt-6.2-sol",
      api: "openai-codex-responses",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "p1", name: "task_patch", arguments: { changes: [{ path: "answer.cjs", oldText: "a", newText: "b" }] } }],
    },
    {
      role: "toolResult",
      toolName: "task_patch",
      toolCallId: "p1",
      isError: false,
      details: { outcome: { category: "passed", tool: "task_patch", executed: true, workspaceRevision: 1 } },
    },
    {
      role: "assistant",
      provider: "openai-codex",
      model: "gpt-6.2-sol",
      api: "openai-codex-responses",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "t1", name: "task_test", arguments: { name: "suite" } }],
    },
    {
      role: "toolResult",
      toolName: "task_test",
      toolCallId: "t1",
      isError: true,
      content: [{ type: "text", text: "Test failed (exit 1)." }],
      details: { outcome: { category: "execution_failed", tool: "task_test", executed: true, testName: "suite", exitCode: 1, workspaceRevision: 1, phase: "post_edit_repair_failure" } },
    },
    ...(passed ? [
      {
        role: "assistant",
        provider: "openai-codex",
        model: "gpt-6.2-sol",
        api: "openai-codex-responses",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "t2", name: "task_test", arguments: { name: "suite" } }],
      },
      {
        role: "toolResult",
        toolName: "task_test",
        toolCallId: "t2",
        isError: false,
        content: [{ type: "text", text: "10 passed" }],
        details: { outcome: { category: "passed", tool: "task_test", executed: true, testName: "suite", exitCode: 0 } },
      },
    ] : []),
  ];

  const uncalibratedPolicy = {
    ...tunedPolicy,
    latencyBaselines: tunedPolicy.latencyBaselines.filter(
      (entry) => !(entry.provider === "openai-codex" && entry.id === "gpt-6.2-sol" && entry.thinkingLevel === "low"),
    ),
  };

  // Uncalibrated gpt-6.2-sol@low reproduces Best-v4 Turn 12 pre_dispatch_conflict (latency_unknown).
  const uncalibrated = harness(t, "weighted", { hosted: true, repository: true, mode: "coding", overrides: uncalibratedPolicy });
  const firstUncal = uncalibrated.route(bugPrompt);
  uncalibrated.complete(firstUncal, "toolUse");
  await uncalibrated.tools.get("task_read").execute("r1", { path: "answer.cjs" });
  assert.throws(
    () => uncalibrated.route({ ...bugPrompt, reason: "continuation", previous: firstUncal, messages: buildMessages(true) }),
    /No quality-eligible choice passes the compatibility/,
  );
  const blockedEntry = uncalibrated.readTrace().filter((entry) => entry.type === "route_blocked").at(-1);
  assert.ok(blockedEntry.policy.rules.includes("recovery_observed"));
  assert.ok(blockedEntry.policy.rules.includes("provider_history_incompatible"));
  assert.deepEqual(blockedEntry.policy.evidence.preDispatch.find((p) => p.model === "openai-codex/gpt-6.2-sol").rejectedBy, ["latency_unknown"]);

  // Adding calibrated gpt-6.2-sol@low allows compatible fallback after recovery_observed.
  const calibratedPolicy = {
    ...uncalibratedPolicy,
    latencyBaselines: [
      ...uncalibratedPolicy.latencyBaselines,
      { provider: "openai-codex", id: "gpt-6.2-sol", thinkingLevel: "low", estimatedMs: 2100, samples: 1 },
    ],
  };
  const h = harness(t, "weighted", { hosted: true, repository: true, mode: "coding", overrides: calibratedPolicy });
  const first = h.route(bugPrompt);
  h.complete(first, "toolUse");
  await h.tools.get("task_read").execute("r1", { path: "answer.cjs" });
  const escalated = h.route({ ...bugPrompt, reason: "continuation", previous: first, messages: buildMessages(false) });
  assert.equal(escalated.model.provider, "openai-codex");
  assert.equal(escalated.thinkingLevel, "medium");
  h.complete(escalated, "toolUse");

  const recovered = h.route({ ...bugPrompt, reason: "continuation", previous: escalated, messages: buildMessages(true) });
  assert.equal(recovered.model.provider, "openai-codex");
  assert.equal(recovered.model.id, "gpt-6.2-sol");
  // Low is calibrated, so it is priced instead of blocked. Medium wins only because its prompt cache is already warm.
  assert.equal(recovered.thinkingLevel, "medium");
  h.complete(recovered);

  const recoveredCall = h.readTrace().filter((entry) => entry.type === "call").at(-1);
  assert.equal(recoveredCall.switched, false);
  assert.equal(recoveredCall.policy.dispatchReady, true);
  assert.ok(recoveredCall.policy.rules.includes("recovery_observed"));
  assert.ok(recoveredCall.policy.rules.includes("provider_history_incompatible"));
  assert.ok(recoveredCall.policy.rules.includes("stay_cheaper_or_equal"));
  const low = recoveredCall.policy.evidence.preDispatch.find((p) => p.model === "openai-codex/gpt-6.2-sol" && p.thinkingLevel === "low");
  assert.deepEqual(low.rejectedBy, ["stay_cheaper_or_equal"]);
  assert.equal(low.assessment.latency.estimatedMs, 2100);
});

test("verified ordinary coding manifest starts on Gemini, escalates to GPT on failed test with cache loss, and fails closed on sensitive roots", async (t) => {
  const tunedPolicy = JSON.parse(readFileSync(new URL("../benchmark-tuning-policy.json", import.meta.url), "utf8"));
  const h = harness(t, "weighted", {
    hosted: true,
    repository: true,
    mode: "coding",
    benchmarkMode: "Best",
    overrides: tunedPolicy,
    manifest: {
      verifiedScope: "ordinary",
      repository: { readRoots: ["answer.cjs", "app", "tests"], editRoots: ["app"] },
      read: ["answer.cjs"],
      edit: [],
      tests: { unit: { runner: "node", path: "tests/unit.mjs" } },
      deadlineMs: 10000,
      maxTurns: 8,
    },
  });
  mkdirSync(join(h.ctx.cwd, "app"));
  mkdirSync(join(h.ctx.cwd, "tests"));
  writeFileSync(join(h.ctx.cwd, "tests/unit.mjs"), "console.log('ok');\n");
  const prompt = request("Inspect the files under app/ and tests/, fix the bugs, and verify with task_test.");

  // Turn 1: verified ordinary scope dispatches economy Gemini without unknown_scope_sensitive_floor.
  const first = h.route(prompt);
  assert.equal(first.model.provider, "google");
  assert.equal(first.model.id, "gemini-3.5-flash-lite");
  h.handlers.get("provider_stream_event")({ provider: "google", model: first.model.id, data: { responseId: "gem-1" } });
  h.handlers.get("message_end")({
    message: {
      ...first.model, role: "assistant", model: first.model.id, thinkingLevel: first.thinkingLevel,
      stopReason: "toolUse", durationMs: 40, responseId: "gem-1",
      usage: { input: 300, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 320 },
    },
  });

  // Turn 2: signed Gemini read continuation stays on Gemini and seeds observed cacheRead.
  await h.tools.get("task_read").execute("r1", { path: "answer.cjs" });
  const signedReadMsgs = [
    ...prompt.messages,
    {
      role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", api: "google-generative-ai",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "g1", name: "task_read", arguments: { path: "answer.cjs" }, thoughtSignature: "AAAA" }],
    },
    { role: "toolResult", toolName: "task_read", toolCallId: "g1", isError: false },
  ];
  const second = h.route({ ...prompt, reason: "continuation", previous: first, messages: signedReadMsgs });
  assert.equal(second.model.provider, "google");
  assert.equal(second.model.id, "gemini-3.5-flash-lite");
  h.handlers.get("provider_stream_event")({ provider: "google", model: second.model.id, data: { responseId: "gem-2" } });
  h.handlers.get("message_end")({
    message: {
      ...second.model, role: "assistant", model: second.model.id, thinkingLevel: second.thinkingLevel,
      stopReason: "toolUse", durationMs: 35, responseId: "gem-2",
      usage: { input: 200, output: 30, cacheRead: 900, cacheWrite: 0, totalTokens: 1130 },
    },
  });

  // Turn 3: Initial pre-edit baseline test failure (reproduction) keeps economy Gemini eligible to repair.
  const preEditReproMsgs = [
    ...signedReadMsgs,
    {
      role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", api: "google-generative-ai",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "g2", name: "task_test", arguments: { name: "unit" }, thoughtSignature: "BBBB" }],
    },
    {
      role: "toolResult", toolName: "task_test", toolCallId: "g2", isError: true,
      content: [{ type: "text", text: "Test failed (exit 1)." }],
      details: { outcome: { category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1, workspaceRevision: 0, failureFingerprint: "repro-fp1", phase: "pre_edit_reproduction" } },
    },
  ];
  const thirdRepro = h.route({ ...prompt, reason: "continuation", previous: second, messages: preEditReproMsgs });
  assert.equal(thirdRepro.model.provider, "google");
  assert.equal(thirdRepro.model.id, "gemini-3.5-flash-lite");
  h.handlers.get("provider_stream_event")({ provider: "google", model: thirdRepro.model.id, data: { responseId: "gem-3" } });
  h.handlers.get("message_end")({
    message: {
      ...thirdRepro.model, role: "assistant", model: thirdRepro.model.id, thinkingLevel: thirdRepro.thinkingLevel,
      stopReason: "toolUse", durationMs: 30, responseId: "gem-3",
      usage: { input: 220, output: 30, cacheRead: 950, cacheWrite: 0, totalTokens: 1200 },
    },
  });

  // Turn 4: Gemini edits workspace (revision 1), re-runs task_test which fails -> post_edit_repair_failure escalates to GPT with measured cache loss.
  const postEditFailMsgs = [
    ...preEditReproMsgs,
    {
      role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", api: "google-generative-ai",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "g3", name: "task_patch", arguments: { changes: [{ path: "app/fix.js", create: "1" }] }, thoughtSignature: "CCCC" }],
    },
    {
      role: "toolResult", toolName: "task_patch", toolCallId: "g3", isError: false,
      details: { outcome: { category: "passed", tool: "task_patch", executed: true, workspaceRevision: 1 } },
    },
    {
      role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", api: "google-generative-ai",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "g4", name: "task_test", arguments: { name: "unit" }, thoughtSignature: "DDDD" }],
    },
    {
      role: "toolResult", toolName: "task_test", toolCallId: "g4", isError: true,
      content: [{ type: "text", text: "Test failed (exit 1)." }],
      details: { outcome: { category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1, workspaceRevision: 1, failureFingerprint: "post-fp2", phase: "post_edit_repair_failure" } },
    },
  ];
  const fourth = h.route({ ...prompt, reason: "continuation", previous: thirdRepro, messages: postEditFailMsgs });
  assert.equal(fourth.model.provider, "openai-codex");
  assert.equal(fourth.model.id, "gpt-6.2-sol");
  h.complete(fourth, "stop", 200, undefined, 50);
  h.handlers.get("agent_settled")({ aborted: false });

  const calls = h.readTrace().filter((entry) => entry.type === "call");
  assert.equal(calls.length, 4);
  assert.equal(calls[0].policy.evidence.scope, "ordinary");
  assert.ok(!calls[0].policy.rules.includes("unknown_scope_sensitive_floor"));
  assert.equal(calls[1].switched, false);
  assert.equal(calls[2].switched, false);
  assert.ok(calls[2].policy.rules.includes("pre_edit_reproduction_deferred"));
  assert.equal(calls[3].switched, true);
  assert.equal(calls[3].switchReason, "switch_required_by_constraints");
  assert.ok(calls[3].policy.rules.includes("failure_escalation"));
  assert.ok(calls[3].probeEstimate.lostReadTokens > 0);
  assert.equal(calls[3].probeEstimate.lostReadTokens, calls[3].probeEstimate.stay.tokens.cacheRead);
  assert.ok(calls[3].probeEstimate.cacheLossUsd > 0);
  const receipt = h.readTrace().find((entry) => entry.type === "task_receipt");
  assert.equal(receipt.accountingComplete, true);
  assert.equal(receipt.benchmarkMode, "Best");

  // Sensitive root combined with verifiedScope: "ordinary" must still fail closed to sensitive_floor -> GPT.
  const sensitive = harness(t, "weighted", {
    hosted: true,
    repository: true,
    mode: "coding",
    benchmarkMode: "Best",
    overrides: tunedPolicy,
    manifest: {
      verifiedScope: "ordinary",
      repository: { readRoots: ["payments"], editRoots: [] },
      read: ["answer.cjs"],
      edit: [],
      tests: {},
      deadlineMs: 10000,
      maxTurns: 8,
    },
  });
  const sensitiveFirst = sensitive.route(prompt);
  assert.equal(sensitiveFirst.model.provider, "openai-codex");
  sensitive.complete(sensitiveFirst);
  sensitive.handlers.get("agent_settled")({ aborted: false });
});

test("Stage 3A runtime: retains warm Gemini medium after post-edit recovery while allowing cold reduction and keeping thoughtSignatures intact", async (t) => {
  const tunedPolicy = JSON.parse(readFileSync(new URL("../benchmark-tuning-policy.json", import.meta.url), "utf8"));
  const prompt = request("Inspect app/ and fix failing unit test.");

  async function runPostRecoveryScenario(warmCacheTokens) {
    const h = harness(t, "weighted", {
      hosted: true,
      repository: true,
      mode: "coding",
      benchmarkMode: "Best",
      overrides: {
        ...tunedPolicy,
        sensitive: { ...tunedPolicy.sensitive, minimumTier: "economy", minimumThinking: "medium" },
      },
      manifest: {
        repository: { readRoots: ["answer.cjs", "app", "tests"], editRoots: ["app"] },
        read: ["answer.cjs"],
        edit: [],
        tests: { unit: { runner: "node", path: "tests/unit.mjs" } },
        deadlineMs: 10000,
        maxTurns: 8,
      },
    });
    const first = h.route(prompt);
    assert.equal(first.model.provider, "google");
    assert.equal(first.thinkingLevel, "medium");
    h.handlers.get("provider_stream_event")({ provider: "google", model: first.model.id, data: { responseId: "g-1" } });
    h.handlers.get("message_end")({
      message: {
        ...first.model, role: "assistant", model: first.model.id, thinkingLevel: first.thinkingLevel,
        stopReason: "toolUse", durationMs: 40, responseId: "g-1",
        usage: { input: 3000, output: 120, cacheRead: 0, cacheWrite: 0, totalTokens: 3120 },
      },
    });

    const editSig = "QUFBQUFBQUFBQUFB";
    const msgsAfterPatchAndPass = [
      ...prompt.messages,
      {
        role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", api: "google-generative-ai",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "repro1", name: "task_test", arguments: { name: "unit" }, thoughtSignature: "AAAA" }],
      },
      {
        role: "toolResult", toolName: "task_test", toolCallId: "repro1", isError: true,
        content: [{ type: "text", text: "Test failed." }],
        details: { outcome: { category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1, workspaceRevision: 0, failureFingerprint: "fp1", phase: "pre_edit_reproduction" } },
      },
      {
        role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", api: "google-generative-ai",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "edit1", name: "task_edit", arguments: { path: "app/fix.js", text: "ok" }, thoughtSignature: editSig }],
      },
      {
        role: "toolResult", toolName: "task_edit", toolCallId: "edit1", isError: false,
        details: { outcome: { category: "passed", tool: "task_edit", executed: true, workspaceRevision: 1 } },
      },
      {
        role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", api: "google-generative-ai",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "pass1", name: "task_test", arguments: { name: "unit" }, thoughtSignature: "BBBB" }],
      },
      {
        role: "toolResult", toolName: "task_test", toolCallId: "pass1", isError: false,
        content: [{ type: "text", text: "10 passed" }],
        details: { outcome: { category: "passed", tool: "task_test", executed: true, testName: "unit", exitCode: 0, workspaceRevision: 1, phase: "genuine_recovery" } },
      },
    ];
    // Turn 2 runs while scope is still unverified ("unknown"), keeping gemini@medium and recording warmCacheTokens.
    const preRecovery = h.route({ ...prompt, reason: "continuation", previous: first, messages: msgsAfterPatchAndPass.slice(0, 3) });
    assert.equal(preRecovery.thinkingLevel, "medium");
    h.handlers.get("provider_stream_event")({ provider: "google", model: preRecovery.model.id, data: { responseId: "g-2" } });
    h.handlers.get("message_end")({
      message: {
        ...preRecovery.model, role: "assistant", model: preRecovery.model.id, thinkingLevel: preRecovery.thinkingLevel,
        stopReason: "toolUse", durationMs: 35, responseId: "g-2",
        usage: { input: 2000, output: 50, cacheRead: warmCacheTokens, cacheWrite: 0, totalTokens: 2050 + warmCacheTokens },
      },
    });

    // A second consecutive zero-hit prediction means the provider is not serving this prefix, so reuse is no longer credited.
    let previousCall = preRecovery;
    if (warmCacheTokens === 0) {
      const extra = h.route({ ...prompt, reason: "continuation", previous: preRecovery, messages: msgsAfterPatchAndPass.slice(0, 3) });
      h.handlers.get("provider_stream_event")({ provider: "google", model: extra.model.id, data: { responseId: "g-2b" } });
      h.handlers.get("message_end")({
        message: {
          ...extra.model, role: "assistant", model: extra.model.id, thinkingLevel: extra.thinkingLevel,
          stopReason: "toolUse", durationMs: 35, responseId: "g-2b",
          usage: { input: 2100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 2150 },
        },
      });
      previousCall = extra;
    }
    // Verify ordinary scope via task_read before Turn 3 so Stage 3B drops the unknown floor and allows low on recovery.
    await h.tools.get("task_read").execute("r1", { path: "answer.cjs" });
    const postRecovery = h.route({ ...prompt, reason: "continuation", previous: previousCall, messages: msgsAfterPatchAndPass });
    h.handlers.get("provider_stream_event")({ provider: "google", model: postRecovery.model.id, data: { responseId: "g-3" } });
    h.handlers.get("message_end")({
      message: {
        ...postRecovery.model, role: "assistant", model: postRecovery.model.id, thinkingLevel: postRecovery.thinkingLevel,
        stopReason: "stop", durationMs: 25, responseId: "g-3",
        usage: { input: 500, output: 40, cacheRead: warmCacheTokens, cacheWrite: 0, totalTokens: 540 + warmCacheTokens },
      },
    });
    h.handlers.get("agent_settled")({ aborted: false });
    assert.equal(msgsAfterPatchAndPass[3].content[0].thoughtSignature, editSig);
    return { postRecovery, calls: h.readTrace().filter((entry) => entry.type === "call") };
  }

  // Warm cache (like v2-Best Call 8): retains gemini@medium instead of dropping to low.
  const warm = await runPostRecoveryScenario(10648);
  assert.equal(warm.postRecovery.model.provider, "google");
  assert.equal(warm.postRecovery.thinkingLevel, "medium");
  const warmFinal = warm.calls.at(-1);
  assert.equal(warmFinal.switched, false);
  assert.equal(warmFinal.thinkingChanged, false);
  assert.equal(warmFinal.previousThinkingLevel, "medium");
  assert.equal(warmFinal.effectiveThinkingLevel, "medium");
  assert.ok(warmFinal.policy.rules.includes("stay_cheaper_or_equal"));
  assert.ok(warmFinal.policy.rules.includes("thinking_override"));

  // Cold cache (cacheRead = 0): allows discretionary reduction from medium -> low and records thinkingChanged = true.
  const cold = await runPostRecoveryScenario(0);
  assert.equal(cold.postRecovery.model.provider, "google");
  assert.equal(cold.postRecovery.thinkingLevel, "low");
  const coldFinal = cold.calls.at(-1);
  assert.equal(coldFinal.switched, false);
  assert.equal(coldFinal.thinkingChanged, true);
  assert.equal(coldFinal.previousThinkingLevel, "medium");
  assert.equal(coldFinal.effectiveThinkingLevel, "low");
  assert.ok(!coldFinal.policy.rules.includes("stay_cheaper_or_equal"));
});

test("Stage 3B runtime: verified ordinary bugfix starts on Gemini low, keeps floors and escalation, and records estimationBasis", async (t) => {
  const tunedPolicy = JSON.parse(readFileSync(new URL("../benchmark-tuning-policy.json", import.meta.url), "utf8"));
  const bugPrompt = request("Inspect the files under app/ and tests/scheduler.test.mjs, fix the bugs in app/ so all unit tests pass, and verify your changes with task_test.");

  // 1. Both weighted and rules start verified ordinary non-complex work on Gemini@low (complexity remains "unknown"),
  //    defer pre_edit_reproduction at low, escalate on post_edit_repair_failure, preserve thoughtSignature, and record basis.
  const operatorTunedPolicy = {
    ...tunedPolicy,
    taskCostCeilingUsd: 8.5,
    referenceCostCeilingUsd: null,
    rateCards: tunedPolicy.rateCards.map((card) => ({ ...card, billingBasis: "operator_verified_usd" })),
  };
  for (const engineId of ["weighted", "rules"]) {
    await t.test(`Stage 3B runtime (${engineId})`, async (subtest) => {
      const h = harness(subtest, engineId, {
        ...(engineId === "weighted" ? { hosted: true, benchmarkMode: "Best" } : {}),
        repository: true,
        mode: "coding",
        overrides: engineId === "weighted" ? tunedPolicy : operatorTunedPolicy,
        manifest: {
          verifiedScope: "ordinary",
          repository: { readRoots: ["answer.cjs", "app", "tests"], editRoots: ["app"] },
          read: ["answer.cjs"],
          edit: [],
          tests: { unit: { runner: "node", path: "tests/unit.mjs" } },
          deadlineMs: 10000,
          maxTurns: 8,
        },
      });
      const first = h.route(bugPrompt);
      assert.equal(first.model.provider, "google");
      assert.equal(first.model.id, "gemini-3.5-flash-lite");
      assert.equal(first.thinkingLevel, "low");
      if (engineId === "weighted") {
        h.handlers.get("provider_stream_event")({ provider: "google", model: first.model.id, data: { responseId: "s3b-1" } });
        h.handlers.get("message_end")({
          message: {
            ...first.model, role: "assistant", model: first.model.id, thinkingLevel: first.thinkingLevel,
            stopReason: "toolUse", durationMs: 30, responseId: "s3b-1",
            usage: { input: 1000, output: 30, cacheRead: 0, cacheWrite: 0, totalTokens: 1030 },
          },
        });
      } else {
        h.complete(first, "toolUse");
      }

      const editSig = "Q0NDQ0NDQ0NDQ0ND";
      const reproMsgs = [
        ...bugPrompt.messages,
        {
          role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", api: first.model.api,
          stopReason: "toolUse",
          content: [{ type: "toolCall", id: "r1", name: "task_test", arguments: { name: "unit" }, thoughtSignature: "AAAA" }],
        },
        {
          role: "toolResult", toolName: "task_test", toolCallId: "r1", isError: true,
          content: [{ type: "text", text: "Test failed." }],
          details: { outcome: { category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1, workspaceRevision: 0, failureFingerprint: "fp1", phase: "pre_edit_reproduction" } },
        },
      ];
      const second = h.route({ ...bugPrompt, reason: "continuation", previous: first, messages: reproMsgs });
      assert.equal(second.model.provider, "google");
      assert.equal(second.thinkingLevel, "low");
      if (engineId === "weighted") {
        h.handlers.get("provider_stream_event")({ provider: "google", model: second.model.id, data: { responseId: "s3b-2" } });
        h.handlers.get("message_end")({
          message: {
            ...second.model, role: "assistant", model: second.model.id, thinkingLevel: second.thinkingLevel,
            stopReason: "toolUse", durationMs: 30, responseId: "s3b-2",
            usage: { input: 500, output: 30, cacheRead: 900, cacheWrite: 0, totalTokens: 1430 },
          },
        });
      } else {
        h.complete(second, "toolUse");
      }

      const postEditFailMsgs = [
        ...reproMsgs,
        {
          role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", api: first.model.api,
          stopReason: "toolUse",
          content: [{ type: "toolCall", id: "e1", name: "task_patch", arguments: { changes: [] }, thoughtSignature: editSig }],
        },
        {
          role: "toolResult", toolName: "task_patch", toolCallId: "e1", isError: false,
          details: { outcome: { category: "passed", tool: "task_patch", executed: true, workspaceRevision: 1 } },
        },
        {
          role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", api: first.model.api,
          stopReason: "toolUse",
          content: [{ type: "toolCall", id: "t2", name: "task_test", arguments: { name: "unit" }, thoughtSignature: "BBBB" }],
        },
        {
          role: "toolResult", toolName: "task_test", toolCallId: "t2", isError: true,
          content: [{ type: "text", text: "Test failed." }],
          details: { outcome: { category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1, workspaceRevision: 1, failureFingerprint: "fp2", phase: "post_edit_repair_failure" } },
        },
      ];
      const third = h.route({ ...bugPrompt, reason: "continuation", previous: second, messages: postEditFailMsgs });
      assert.equal(third.model.provider, "openai-codex");
      assert.equal(third.thinkingLevel, "medium");
      h.complete(third, "stop");
      h.handlers.get("agent_settled")({ aborted: false });
      assert.equal(postEditFailMsgs[3].content[0].thoughtSignature, editSig);

      const trace = h.readTrace();
      const calls = trace.filter((entry) => entry.type === "call");
      const receipt = trace.find((entry) => entry.type === "task_receipt");
      assert.equal(calls[0].recommendation.evidence.complexity, "unknown");
      assert.equal(calls[0].recommendation.evidence.scope, "ordinary");
      assert.equal(calls[0].estimationBasis.proposedOutputTokens, "rate_card_default_output_tokens");
      assert.equal(calls[0].estimationBasis.budgetAdmission, "conservative_cold_upper_bound");
      assert.ok(calls[1].policy.rules.includes("pre_edit_reproduction_deferred"));
      assert.ok(calls[2].policy.rules.includes("failure_escalation"));
      assert.ok(receipt.estimationBasis.expectedOutputTokens.includes("rate_card_default_output_tokens"));
      assert.ok(receipt.estimationBasis.expectedOutputTokens.every((basis) =>
        ["rate_card_default_output_tokens", "observed_mean_output_tokens"].includes(basis)));
      assert.equal(receipt.estimationBasis.budgetAdmission, "conservative_cold_upper_bound");
    });
  }

  // 2. Complex prompt on verified ordinary scope still triggers frontier@medium.
  const complexH = harness(t, "weighted", {
    hosted: true,
    repository: true,
    mode: "coding",
    benchmarkMode: "Best",
    overrides: tunedPolicy,
    manifest: {
      verifiedScope: "ordinary",
      repository: { readRoots: ["answer.cjs"], editRoots: [] },
      read: ["answer.cjs"], edit: [], tests: {}, deadlineMs: 10000, maxTurns: 4,
    },
  });
  const complexRoute = complexH.route(request("Refactor multiple files to eliminate the race condition."));
  assert.equal(complexRoute.model.provider, "openai-codex");
  assert.equal(complexRoute.thinkingLevel, "medium");
  complexH.complete(complexRoute);
  complexH.handlers.get("agent_settled")({ aborted: false });

  // 3. Unverified manifest without verifiedScope stays unknown_scope_sensitive_floor -> gpt-6.2-sol@medium.
  const unverifiedH = harness(t, "weighted", {
    hosted: true,
    repository: true,
    mode: "coding",
    benchmarkMode: "Best",
    overrides: tunedPolicy,
    manifest: {
      repository: { readRoots: ["answer.cjs"], editRoots: [] },
      read: ["answer.cjs"], edit: [], tests: {}, deadlineMs: 10000, maxTurns: 4,
    },
  });
  const unverifiedRoute = unverifiedH.route(bugPrompt);
  assert.equal(unverifiedRoute.model.provider, "openai-codex");
  assert.equal(unverifiedRoute.thinkingLevel, "medium");
  unverifiedH.complete(unverifiedRoute);
  unverifiedH.handlers.get("agent_settled")({ aborted: false });

  // 4. Pinned modes A and B remain completely unchanged on verified ordinary work.
  for (const [mode, expectedProvider, expectedThinking] of [["A", "openai-codex", "medium"], ["B", "google", "low"]]) {
    const pinnedH = harness(t, "weighted", {
      hosted: true,
      repository: true,
      mode: "coding",
      benchmarkMode: mode,
      overrides: tunedPolicy,
      manifest: {
        verifiedScope: "ordinary",
        repository: { readRoots: ["answer.cjs"], editRoots: [] },
        read: ["answer.cjs"], edit: [], tests: {}, deadlineMs: 10000, maxTurns: 4,
      },
    });
    const r = pinnedH.route(bugPrompt);
    assert.equal(r.model.provider, expectedProvider);
    assert.equal(r.thinkingLevel, expectedThinking);
    pinnedH.complete(r);
    pinnedH.handlers.get("agent_settled")({ aborted: false });
  }

  // 5. Sensitive root fails closed to sensitive_floor even if verifiedScope: "ordinary" is claimed.
  const sensitiveH = harness(t, "weighted", {
    hosted: true,
    repository: true,
    mode: "coding",
    benchmarkMode: "Best",
    overrides: tunedPolicy,
    manifest: {
      verifiedScope: "ordinary",
      repository: { readRoots: ["payments"], editRoots: [] },
      read: ["payments/code.cjs"], edit: [], tests: {}, deadlineMs: 10000, maxTurns: 4,
    },
  });
  const sensitiveRoute = sensitiveH.route(bugPrompt);
  assert.equal(sensitiveRoute.model.provider, "openai-codex");
  assert.equal(sensitiveRoute.thinkingLevel, "medium");
  sensitiveH.complete(sensitiveRoute);
  sensitiveH.handlers.get("agent_settled")({ aborted: false });

  // 6. Optional outputTokensByThinking records rate_card_thinking_level_estimate in decision receipts.
  const customPolicy = {
    ...tunedPolicy,
    rateCards: tunedPolicy.rateCards.map((card) =>
      card.model === "google/gemini-3.5-flash-lite"
        ? { ...card, outputTokensByThinking: { low: 256, medium: 2048 } }
        : card),
  };
  const customH = harness(t, "weighted", {
    hosted: true,
    repository: true,
    mode: "coding",
    benchmarkMode: "Best",
    overrides: customPolicy,
    manifest: {
      verifiedScope: "ordinary",
      repository: { readRoots: ["answer.cjs"], editRoots: [] },
      read: ["answer.cjs"], edit: [], tests: {}, deadlineMs: 10000, maxTurns: 4,
    },
  });
  const customFirst = customH.route(bugPrompt);
  assert.equal(customFirst.model.provider, "google");
  assert.equal(customFirst.thinkingLevel, "low");
  customH.handlers.get("provider_stream_event")({ provider: "google", model: customFirst.model.id, data: { responseId: "c-1" } });
  customH.handlers.get("message_end")({
    message: {
      ...customFirst.model, role: "assistant", model: customFirst.model.id, thinkingLevel: customFirst.thinkingLevel,
      stopReason: "stop", durationMs: 25, responseId: "c-1",
      usage: { input: 1000, output: 30, cacheRead: 0, cacheWrite: 0, totalTokens: 1030 },
    },
  });
  customH.handlers.get("agent_settled")({ aborted: false });
  const customTrace = customH.readTrace();
  const customCall = customTrace.find((entry) => entry.type === "call");
  const customReceipt = customTrace.find((entry) => entry.type === "task_receipt");
  assert.equal(customCall.probeEstimate.proposed.tokens.output, 256);
  assert.equal(customCall.estimationBasis.proposedOutputTokens, "rate_card_thinking_level_estimate");
  assert.deepEqual(customReceipt.estimationBasis.expectedOutputTokens, ["rate_card_thinking_level_estimate"]);
});

// ---- Remediation: rate limits, bounded retries, accounting, reservations -------------------------------------------
const retryPolicy = { retry: { maxAttempts: 2, maxWaitMs: 5000, baseBackoffMs: 100 } };
const boundedSettings = { transport: "sse", retry: { enabled: true, maxRetries: 2, provider: { maxRetries: 0 } } };
const rejected = (h, routed, status, headers, errorMessage = "rate limited") => {
  h.handlers.get("after_provider_response")({ status, headers });
  h.handlers.get("message_end")({ message: { ...routed.model, role: "assistant", model: routed.model.id,
    thinkingLevel: routed.thinkingLevel, stopReason: "error", errorMessage, durationMs: 5,
    content: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 } } });
};

test("a 429 before generation is settled as rejected (not unknown billing) and the retry honors Retry-After", async (t) => {
  const h = harness(t, "weighted", { overrides: retryPolicy, providerSettings: boundedSettings });
  const first = h.route(request());
  rejected(h, first, 429, { "retry-after-ms": "120" });
  const retry = h.route({ ...request(), reason: "retry", previous: first });
  assert.ok(retry instanceof Promise, "a blocked provider must delay the retry instead of sending it immediately");
  const started = performance.now();
  const routed = await retry;
  assert.ok(performance.now() - started >= 100, "the retry waited for Retry-After");
  assert.ok(routed.model);
  h.complete(routed);
  h.handlers.get("agent_settled")({ aborted: false });
  const events = h.readTrace();
  const [failed, recovered] = events.filter((entry) => entry.type === "call");
  assert.equal(failed.failure.kind, "rate_limited");
  assert.equal(failed.failure.unbilledRejection, true);
  assert.equal(failed.failure.retryAfterMs, 120);
  assert.equal(failed.budgetAfter.unknownCalls, 0);
  assert.equal(failed.budgetAfter.rejectedCalls, 1);
  assert.equal(recovered.failure, null);
  assert.ok(events.some((entry) => entry.type === "pacing_wait" && entry.reason === "retry_after"));
  const receipt = events.at(-1);
  assert.equal(receipt.status, "settled", "a recovered transient failure does not define the outcome");
  assert.equal(receipt.accountingComplete, true);
  assert.equal(receipt.providerFailures[0].kind, "rate_limited");
});

test("bounded retries stop after the policy limit and the task is reported rate_limited", async (t) => {
  const h = harness(t, "weighted", { overrides: { retry: { maxAttempts: 1, maxWaitMs: 5000, baseBackoffMs: 100 } },
    providerSettings: { ...boundedSettings, retry: { ...boundedSettings.retry, maxRetries: 1 } } });
  let routed = h.route(request());
  rejected(h, routed, 429, { "retry-after-ms": "10" });
  routed = await h.route({ ...request(), reason: "retry", previous: routed });
  rejected(h, routed, 429, { "retry-after-ms": "10" });
  assert.throws(() => h.route({ ...request(), reason: "retry", previous: routed }), /retry budget/);
  h.handlers.get("agent_settled")({ aborted: false });
  assert.equal(h.readTrace().at(-1).status, "rate_limited");
});

test("agent retries are rejected unless the policy bounds them; provider retries never are", (t) => {
  assert.throws(() => harness(t, "weighted", { providerSettings: boundedSettings }).route(request()));
  assert.throws(() => harness(t, "weighted", { overrides: retryPolicy,
    providerSettings: { ...boundedSettings, retry: { ...boundedSettings.retry, maxRetries: 3 } } }).route(request()));
  assert.throws(() => harness(t, "weighted", { overrides: retryPolicy,
    providerSettings: { ...boundedSettings, retry: { ...boundedSettings.retry, provider: { maxRetries: 1 } } } }).route(request()));
});

test("RPM pacing delays instead of dispatching into a known limit, and an impossible request is refused", async (t) => {
  const h = harness(t, "weighted", { overrides: {
    ...retryPolicy,
    rateLimits: [{ provider: "synthetic-none", requestsPerMinute: 1 }, { provider: "google", requestsPerMinute: 1 },
      { provider: "openai-codex", requestsPerMinute: 1 }],
    retry: { maxAttempts: 2, maxWaitMs: 1000, baseBackoffMs: 100 },
  } });
  const first = h.route(request());
  h.complete(first);
  // Both providers' one-request window is spent by the first call to `first`'s provider; the other provider is free.
  const second = h.route({ ...request(), reason: "continuation", previous: first,
    messages: [...request().messages, { role: "assistant", content: [{ type: "text", text: "x" }] }] });
  const settled = await second;
  assert.notEqual(settled.model.provider, first.model.provider, "paced away from the exhausted provider rather than waiting a minute");
  h.complete(settled);
  assert.throws(() => h.route({ ...request(), reason: "continuation", previous: settled,
    messages: [...request().messages, { role: "assistant", content: [{ type: "text", text: "y" }] }] }), /No quality-eligible choice/);
  const blocked = h.readTrace().filter((entry) => entry.type === "route_blocked").at(-1);
  assert.ok(blocked.policy.evidence.preDispatch.every((item) => item.rejectedBy.includes("rate_limit_wait_exceeded")));
});

test("budget reservation reflects the projected prompt, so Sol stays dispatchable after real spend", (t) => {
  const tight = { taskCostCeilingUsd: 0.05 };
  const unbounded = harness(t, "weighted", { overrides: { ...tight } });
  const full = unbounded.route(request());
  unbounded.complete(full);
  const bounded = harness(t, "weighted", { overrides: { ...tight, reservation: { inputSafetyMultiplier: 1.5, maxOutputTokens: 256 } } });
  const calls = [];
  for (let i = 0; i < 4; i++) {
    const routed = bounded.route({ ...request(), reason: i ? "continuation" : "user", previous: calls.at(-1),
      messages: [...request().messages, ...calls.map(() => ({ role: "assistant", content: [{ type: "text", text: "s" }] }))] });
    bounded.complete(routed);
    calls.push(routed);
  }
  const [firstCall] = bounded.readTrace().filter((entry) => entry.type === "call");
  const economics = firstCall.policy.evidence.preDispatch[0].assessment.economics.proposed;
  // 4000-token window * upperInput 2 + 400 * 2 would be $0.0088 unbounded; the reservation uses the prompt, not the window.
  assert.ok(economics.modeledColdCostUsd < (4000 * 2 + 400 * 2) / 1e6);
  assert.equal(bounded.readTrace().filter((entry) => entry.type === "route_blocked").length, 0);
});

test("the output cap rewrites only the provider's output-token field, never the context", (t) => {
  const h = harness(t, "weighted", { hosted: true, mode: "coding", overrides: { reservation: { inputSafetyMultiplier: 1.5, maxOutputTokens: 256 } } });
  const routed = h.route(request());
  const payload = routed.model.provider === "google"
    ? { generationConfig: { maxOutputTokens: 4096, temperature: 1 }, contents: [{ role: "user" }] }
    : { max_output_tokens: 4096, input: [{ role: "user" }] };
  const sent = h.handlers.get("before_provider_request")({ payload }, h.ctx);
  assert.equal(sent.generationConfig?.maxOutputTokens ?? sent.max_output_tokens, 256);
  assert.deepEqual(sent.contents ?? sent.input, payload.contents ?? payload.input);
  assert.equal(payload.generationConfig?.maxOutputTokens ?? payload.max_output_tokens, 4096, "the original payload is not mutated");
  h.complete(routed);
});

test("scope audit lets Best start on Gemini for an ordinary workspace without verifiedScope, and refuses it when a sensitive segment exists", async (t) => {
  const ordinary = harness(t, "weighted", { mode: "coding", repository: true, scopeAudit: "1", manifest: {
    repository: { readRoots: [], editRoots: [] }, read: ["answer.cjs"], edit: [], tests: {}, deadlineMs: 10000, maxTurns: 8 } });
  const first = ordinary.route(request("Read answer.cjs"));
  assert.equal(first.model.provider, "google");
  ordinary.complete(first);
  const audit = ordinary.readTrace().find((entry) => entry.type === "scope_audit");
  assert.equal(audit.result, "ordinary");
  assert.match(audit.basis, /audited/);

  // payments/ is a sensitive prefix and sits inside the readable roots, so the audit must not call the workspace ordinary.
  const sensitive = harness(t, "weighted", { mode: "coding", repository: true, scopeAudit: "1" });
  const guarded = sensitive.route(request("Read answer.cjs"));
  assert.equal(guarded.model.provider, "openai-codex");
  sensitive.complete(guarded);
});

test("rules engine: four repeated edits keep the escalated Sol tier instead of being cancelled by the savings gate", async (t) => {
  const h = harness(t, "rules", { mode: "coding", repository: true, scopeAudit: "1" });
  const work = request("Read answer.cjs");
  const messages = [...work.messages];
  let previous = h.route(work);
  h.complete(previous);
  for (let i = 1; i <= 4; i++) {
    messages.push(
      { role: "assistant", content: [{ type: "toolCall", id: `e${i}`, name: "task_patch", arguments: { changes: [{ path: "answer.cjs", oldText: "a", newText: "b" }] } }] },
      { role: "toolResult", toolName: "task_patch", toolCallId: `e${i}`, isError: false,
        details: { outcome: { category: "passed", tool: "task_patch", executed: true, workspaceRevision: i } } });
    previous = h.route({ ...work, messages: [...messages], reason: "continuation", previous });
    h.complete(previous);
  }
  assert.equal(previous.model.provider, "openai-codex");
  const last = h.readTrace().filter((entry) => entry.type === "call").at(-1);
  assert.ok(last.policy.rules.includes("repeated_edit_escalation"));
  assert.ok(!last.policy.rules.includes("stay_cheaper_or_equal"));
});

test("only definite pre-generation rejections settle at zero: 5xx, interrupted streams and timeouts stay unknown", (t) => {
  const outcome = (status, { usageTokens = 0, content = [], headers, errorMessage = status === null ? "socket hang up" : "failed" } = {}) => {
    const h = harness(t, "weighted", { overrides: retryPolicy, providerSettings: boundedSettings });
    const routed = h.route(request());
    if (status !== null) h.handlers.get("after_provider_response")({ status, headers });
    h.handlers.get("message_end")({ message: { ...routed.model, role: "assistant", model: routed.model.id,
      thinkingLevel: routed.thinkingLevel, stopReason: "error", errorMessage, durationMs: 5,
      content, usage: { input: 0, output: usageTokens, cacheRead: 0, cacheWrite: 0, totalTokens: usageTokens } } });
    return h.readTrace().find((entry) => entry.type === "call").budgetAfter;
  };
  assert.equal(outcome(429).unknownCalls, 0);
  assert.equal(outcome(401).unknownCalls, 0);
  const overloaded = outcome(503);
  assert.deepEqual([overloaded.unknownCalls, overloaded.unverifiedCalls, overloaded.rejectedCalls], [0, 1, 0],
    "a 5xx is not proof that nothing was generated: it is held as unverified, never settled at zero");
  assert.ok(overloaded.unverifiedBoundUsd > 0 && overloaded.referenceEstimatedUsd === 0, "the bound is held, not counted as spend");
  assert.equal(outcome(null).unknownCalls, 1, "a dropped connection is ambiguous");
  assert.equal(outcome(null, { errorMessage: "service temporarily unavailable" }).unknownCalls, 1, "wording alone, without an HTTP status, is not held");
  assert.equal(outcome(503, { content: [{ type: "text", text: "partial" }] }).unknownCalls, 1, "a 503 after output stays unknown");
  assert.equal(outcome(408).unknownCalls, 1, "a timeout stays unknown");
  assert.equal(outcome(200).unknownCalls, 1, "an error after a 200 means the stream was interrupted");
  assert.equal(outcome(429, { content: [{ type: "text", text: "partial" }] }).unknownCalls, 1, "output present means it was not a clean rejection");
  assert.equal(outcome(429, { usageTokens: 7 }).unknownCalls, 1, "reported usage is never discarded");
});

test("a retried request is never double counted: a 429 then a success costs exactly one call", async (t) => {
  const h = harness(t, "weighted", { overrides: retryPolicy, providerSettings: boundedSettings });
  const first = h.route(request());
  rejected(h, first, 429, { "retry-after-ms": "10" });
  const second = await h.route({ ...request(), reason: "retry", previous: first });
  h.complete(second);
  h.handlers.get("agent_settled")({ aborted: false });
  const receipt = h.readTrace().at(-1);
  assert.equal(receipt.budget.unknownCalls, 0);
  assert.equal(receipt.budget.rejectedCalls, 1);
  assert.equal(receipt.budget.tokens.input + receipt.budget.tokens.output, usage.input + usage.output);
});

test("a call whose real prompt exceeds the calibrated reservation is recorded as a breach and tightens later calls", (t) => {
  const h = harness(t, "weighted", { overrides: { taskCostCeilingUsd: 1, reservation: { inputSafetyMultiplier: 1.1, maxOutputTokens: 256 } } });
  const routed = h.route(request());
  h.handlers.get("after_provider_response")({ status: 200 });
  h.handlers.get("message_end")({ message: { ...routed.model, role: "assistant", model: routed.model.id, thinkingLevel: routed.thinkingLevel,
    usage: { input: 3500, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 3700 }, stopReason: "stop", durationMs: 11 } });
  const breach = h.readTrace().find((entry) => entry.type === "reservation_breach");
  assert.ok(breach && breach.actualUsd > breach.reservedUsd);
  const next = h.route({ ...request(), reason: "continuation", previous: routed,
    messages: [...request().messages, { role: "assistant", content: [{ type: "text", text: "x" }] }] });
  h.complete(next);
  const [, second] = h.readTrace().filter((entry) => entry.type === "call");
  const modeled = second.policy.evidence.preDispatch[0].assessment.economics.proposed.modeledColdCostUsd;
  assert.ok(modeled > breach.reservedUsd, "the learned under-estimate ratio raised the next reservation");
});

test("audited ordinary scope does not bypass later sensitive checks: a denied sensitive read floors routing to Sol", async (t) => {
  const h = harness(t, "weighted", { mode: "coding", repository: true, scopeAudit: "1", manifest: {
    repository: { readRoots: [], editRoots: [] }, read: ["answer.cjs"], edit: [], tests: {}, deadlineMs: 10000, maxTurns: 8 } });
  const work = request("Read answer.cjs");
  const first = h.route(work);
  assert.equal(first.model.provider, "google");
  h.complete(first);
  await assert.rejects(h.tools.get("task_read").execute("r", { path: "payments/code.cjs" }), /denied/);
  const next = h.route({ ...work, reason: "continuation", previous: first,
    messages: [...work.messages, { role: "assistant", content: [{ type: "text", text: "x" }] }] });
  assert.equal(next.model.provider, "openai-codex");
  h.complete(next);
  // A refused read of an unlisted path is a probe: scope becomes unknown (still floored to frontier), never ordinary.
  assert.notEqual(h.readTrace().filter((entry) => entry.type === "call").at(-1).policy.evidence.scope, "ordinary");
});

test("a client failure before the adapter built any payload settles at zero; after a payload exists it stays unknown", (t) => {
  const outcome = (buildPayload) => {
    const h = harness(t, "weighted", { hosted: true, mode: "coding" });
    const routed = h.route(request());
    if (buildPayload) h.handlers.get("before_provider_request")({ payload: { input: [] } }, h.ctx);
    h.handlers.get("message_end")({ message: { ...routed.model, role: "assistant", model: routed.model.id,
      thinkingLevel: routed.thinkingLevel, stopReason: "error", errorMessage: "No API key", durationMs: 1, content: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 } } });
    return h.readTrace().find((entry) => entry.type === "call");
  };
  const before = outcome(false);
  assert.equal(before.notDispatched, "client_failure_before_payload");
  assert.equal(before.budgetAfter.unknownCalls, 0);
  const after = outcome(true);
  assert.equal(after.notDispatched, undefined);
  assert.equal(after.budgetAfter.unknownCalls, 1, "once a payload exists, a failure without a response may have been sent");
});
