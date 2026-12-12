import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import extension from "../src/index.ts";
import { DEFAULT_THINKING_LEVEL } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/defaults.js";
import { readmeTask } from "../src/probe-task.ts";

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

function harness(t, engine, { setup, overrides, mode = "active", providerSettings = settings, reference = false, hosted = false, repository = false, benchmarkMode, manifest, scopeAudit = "0" } = {}) {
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
    setup?.(dir);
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

test("compaction keeps failure evidence, the previous model and the budget, and prices the next call cold", (t) => {
  const h = harness(t, "weighted", { mode: "coding", repository: true, manifest: {
    read: ["answer.cjs"], edit: ["answer.cjs"], tests: {}, deadlineMs: 10000, maxTurns: 8 } });
  const work = request("Fix answer.cjs");
  const exchange = (id, name, args, isError) => [
    { role: "assistant", provider: frontier.provider, model: frontier.id, stopReason: "toolUse", content: [{ type: "toolCall", id, name, arguments: args }] },
    { role: "toolResult", toolName: name, toolCallId: id, isError, content: [{ type: "text", text: isError ? "expected 2, got 3" : "ok" }] }];
  const dropped = [...work.messages, ...exchange("e1", "task_edit", { path: "answer.cjs" }, false), ...exchange("t1", "task_test", { name: "unit" }, true)];
  const kept = exchange("r1", "task_read", { path: "answer.cjs" }, false);
  const first = h.route(work);
  h.complete(first, "toolUse");
  const preparation = { messagesToSummarize: [], turnPrefixMessages: dropped, firstKeptEntryId: "kept", tokensBefore: 900 };
  const result = h.handlers.get("session_before_compact")({ preparation, reason: "threshold" }, h.ctx);
  assert.equal(result.cancel, undefined);
  const { summary, firstKeptEntryId, details } = result.compaction;
  assert.equal(firstKeptEntryId, "kept");
  assert.match(summary, /Fix answer\.cjs[\s\S]*task_edit[\s\S]*task_test[^\n]*FAILED: expected 2, got 3/);
  h.handlers.get("session_compact")({ compactionEntry: { summary, tokensBefore: 900, details }, fromExtension: true, reason: "threshold" });
  const live = [{ role: "user", content: [{ type: "text", text: `<summary>\n${summary}\n</summary>` }] }, ...kept];
  // Pi finds no earlier response in the shortened history, so `previous` is absent here.
  const next = h.route({ reason: "continuation", thinkingLevel: "high", messages: live });
  assert.equal(next.model.provider, frontier.provider);
  h.complete(next);
  const records = h.readTrace();
  const call = records.filter((record) => record.type === "call").at(-1);
  assert.equal(call.policy.evidence.tools.openFailures, 1, "the failure dropped from the prompt still counts");
  assert.equal(call.policy.evidence.tools.editTools, 1);
  assert.ok(call.policy.rules.includes("hold_frontier_until_recovery"));
  assert.deepEqual(call.previous, { provider: frontier.provider, id: frontier.id });
  assert.equal(call.probeEstimate.proposed.tokens.cacheRead, 0);
  assert.equal(call.budgetAfter.unknownCalls, 0);
  assert.equal(records.find((record) => record.type === "compaction").modelCalls, 0);
  // A second compaction keeps what the first one recorded.
  const again = h.handlers.get("session_before_compact")({ preparation: { ...preparation, turnPrefixMessages: kept, previousSummary: summary }, reason: "threshold" }, h.ctx);
  assert.match(again.compaction.summary, /Fix answer\.cjs[\s\S]*FAILED: expected 2, got 3[\s\S]*task_read/);
});

test("a summary supplied by another extension is still treated as unknown spending", (t) => {
  const h = harness(t, "rules");
  h.complete(h.route(request()));
  const preparation = { messagesToSummarize: request().messages, turnPrefixMessages: [], firstKeptEntryId: "k", tokensBefore: 9 };
  h.handlers.get("session_before_compact")({ preparation, reason: "manual" }, h.ctx);
  h.handlers.get("session_compact")({ compactionEntry: { summary: "someone else's", tokensBefore: 9 }, fromExtension: true, reason: "manual" });
  assert.equal(h.readTrace().at(-1).type, "internal_usage");
  assert.equal(h.readTrace().at(-1).budgetAfter.unknownCalls, 1);
});

test("/route off in coding mode pins the next dispatch, keeps limits, and refuses a pin below the protected floor", async (t) => {
  const off = async (h) => { await h.commands.get("route")("off", h.ctx); return h.readTrace().at(-1); };
  const h = harness(t, "weighted", { mode: "coding", repository: true, manifest: { verifiedScope: "ordinary",
    repository: { readRoots: ["src"], editRoots: [] }, read: ["answer.cjs"], edit: [], tests: {}, deadlineMs: 10000, maxTurns: 3 },
    setup: (dir) => mkdirSync(join(dir, "src")) });
  const work = request("Read answer.cjs");
  const first = h.route(work);
  assert.equal(first.model.provider, economy.provider, "routing starts on the cheap model");
  h.complete(first, "stop", 200);
  assert.equal((await off(h)).routingOff, true);
  for (let turn = 0; turn < 2; turn++) {
    const next = h.route({ ...work, reason: turn ? "retry" : "continuation", previous: first });
    assert.deepEqual([next.model.provider, next.thinkingLevel], [frontier.provider, "medium"]);
    h.complete(next);
    const call = h.readTrace().at(-1);
    assert.ok(call.routingOff && call.policy.rules.includes("operator_model_pin"));
    assert.equal(call.budgetAfter.unknownCalls, 0);
  }
  assert.throws(() => h.route({ ...work, reason: "continuation", previous: first }), /turn limit/);

  process.env.ROUTED_HARNESS_PIN = `${economy.provider}/${economy.id}`;
  t.after(() => delete process.env.ROUTED_HARNESS_PIN);
  const refused = await off(harness(t, "weighted", { mode: "coding", repository: true }));
  assert.equal(refused.routingOff, false);
  assert.match(refused.summary, /below the tier/);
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

test("agent retries are rejected unless the policy bounds them; provider retries never are", (t) => {
  assert.throws(() => harness(t, "weighted", { providerSettings: boundedSettings }).route(request()));
  assert.throws(() => harness(t, "weighted", { overrides: retryPolicy,
    providerSettings: { ...boundedSettings, retry: { ...boundedSettings.retry, maxRetries: 3 } } }).route(request()));
  assert.throws(() => harness(t, "weighted", { overrides: retryPolicy,
    providerSettings: { ...boundedSettings, retry: { ...boundedSettings.retry, provider: { maxRetries: 1 } } } }).route(request()));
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

