import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { TaskBudget } from "../src/cost.ts";
import { selectEngine } from "../src/engines.ts";
import { recommendWithJev } from "../src/jev.ts";
import { parsePolicy } from "../src/policy.ts";
import extension from "../src/index.ts";

const classifierModel = {
  type: "classifier",
  id: "jev-latest",
  name: "Jev",
  api: "typesafe-system-one",
  provider: "typesafe",
  baseUrl: "https://api.typesafe.ai/v1/",
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 64_000,
};

const opencodeFreeModel = {
  ...classifierModel,
  provider: "opencode",
  id: "jev-1.13-free",
  baseUrl: "https://opencode.ai/inference/systemone/v1",
};

const jevRefRate = {
  model: "typesafe/jev-latest",
  source: "TypeSafe System One list pricing",
  billingBasis: "published_reference_usd",
  input: 0.042,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheMode: "none",
  ttlMs: 0,
  outputTokens: 1,
};

function makePolicy(extra = {}) {
  return parsePolicy({
    version: "0.3.0",
    models: [
      { provider: "openai-codex", id: "gpt-6.2-sol", tier: "frontier" },
      { provider: "google", id: "gemini-3.5-flash-lite", tier: "economy" },
    ],
    minimumTier: "economy",
    sensitive: { pathPrefixes: ["payments", "auth"], minimumTier: "frontier", minimumThinking: "medium" },
    allowModelSwitches: true,
    taskCostCeilingUsd: null,
    referenceCostCeilingUsd: 8.5,
    latencyTargetMs: 20_000,
    rateCards: [
      {
        model: "openai-codex/gpt-6.2-sol", source: "ref", billingBasis: "published_reference_usd",
        input: 2, output: 10, cacheRead: 0.1, cacheWrite: 5, upperInput: 10, upperOutput: 15,
        cacheMode: "read", ttlMs: 300_000, outputTokens: 512,
      },
      {
        model: "google/gemini-3.5-flash-lite", source: "ref", billingBasis: "published_reference_usd",
        input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0, upperInput: 0.3, upperOutput: 2.5,
        cacheMode: "read", ttlMs: 300_000, outputTokens: 512,
      },
    ],
    latencyBaselines: [
      { provider: "google", id: "gemini-3.5-flash-lite", thinkingLevel: "low", estimatedMs: 1200, samples: 1 },
      { provider: "google", id: "gemini-3.5-flash-lite", thinkingLevel: "medium", estimatedMs: 1000, samples: 1 },
      { provider: "openai-codex", id: "gpt-6.2-sol", thinkingLevel: "low", estimatedMs: 2500, samples: 1 },
      { provider: "openai-codex", id: "gpt-6.2-sol", thinkingLevel: "medium", estimatedMs: 2200, samples: 1 },
      { provider: "openai-codex", id: "gpt-6.2-sol", thinkingLevel: "high", estimatedMs: 3200, samples: 1 },
    ],
    classifier: { provider: "typesafe", id: "jev-latest", timeoutMs: 300, rateCard: jevRefRate, ...extra },
  }).config;
}

function validAnswers(overrides = {}) {
  return {
    workType: { type: "choice", choice: "straightforward_implementation", probabilities: { straightforward_implementation: 0.85, complex_debugging: 0.15 }, confidence: 0.85 },
    complexity: { type: "choice", choice: "simple", probabilities: { simple: 0.8, moderate: 0.15, complex: 0.05 }, confidence: 0.8 },
    capability: { type: "choice", choice: "economy", probabilities: { economy: 0.88, frontier: 0.12 }, confidence: 0.88 },
    effort: { type: "choice", choice: "low", probabilities: { low: 0.9, medium: 0.08, high: 0.02 }, confidence: 0.9 },
    ...overrides,
  };
}

const ordinaryContext = {
  reason: "user",
  complexity: "unknown",
  scope: "ordinary",
  workType: "unknown",
  previousModel: null,
  tools: {
    results: 0, openFailures: 0, failedTestCommands: 0, repeatedFailures: 0, recoveredTestCommands: 0,
    preEditReproductionFailures: 0, postEditRepairFailures: 0, repeatedFailuresWithoutProgress: 0,
    regressionFailures: 0, validationFailures: 0, editedFiles: 0, repeatedFileEdits: 0, workspaceRevision: 0,
  },
  diagnostics: { phase: "none", workspaceRevision: 0, latestFingerprint: null, unresolvedTests: 0, latestAction: "none" },
};

test("recommendWithJev classifies ordinary work with sanitized bounded state and reconciles budget", async () => {
  const seen = [];
  const budget = new TaskBudget();
  const outcome = await recommendWithJev({
    context: ordinaryContext,
    promptText: "Summarize auth/secret.ts with token sk-supersecret123456 and Bearer abcdefghij123",
    registry: {
      findOfType: (_t, p, id) => (p === "typesafe" && id === "jev-latest" ? classifierModel : undefined),
      hasConfiguredAuth: () => true,
      classify: async (_model, ctx, opts) => {
        seen.push({ ctx, opts });
        opts.onPayload?.(ctx, classifierModel);
        opts.onResponse?.({ status: 200, headers: {} }, classifierModel);
        return {
          api: "typesafe-system-one", provider: "typesafe", model: "jev-latest", stopReason: "stop", timestamp: 1,
          answers: validAnswers(),
          usage: { input: 250, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 250, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        };
      },
    },
    policyConfig: makePolicy(),
    budget,
    ceilingUsd: 1.0,
    referenceCosts: true,
  });

  assert.equal(outcome.usedJev, true);
  assert.equal(outcome.fallback, null);
  assert.equal(outcome.recommendation.engine, "jev");
  assert.equal(outcome.recommendation.tier, "economy");
  assert.equal(outcome.recommendation.thinkingLevel, "low");
  assert.equal(seen[0].opts.maxRetries, 0);
  const serialized = JSON.stringify(seen[0].ctx.state);
  assert.equal(serialized.includes("sk-supersecret123456"), false);
  assert.equal(serialized.includes("abcdefghij123"), false);
  assert.equal(serialized.includes("auth/secret.ts"), false);
  assert.equal(budget.snapshot(1.0, true).tokens.input, 250);
  assert.equal(budget.snapshot(1.0, true).reservedUsd, 0);
  assert.ok(Math.abs(outcome.classifier.reconciliation.costUsd - (250 * 0.042) / 1e6) < 1e-12);
});

test("recommendWithJev blocks sensitive and unverified unknown scope by default without external calls", async () => {
  let called = 0;
  const registry = {
    findOfType: () => classifierModel,
    hasConfiguredAuth: () => true,
    classify: async () => { called++; return { stopReason: "stop", answers: validAnswers() }; },
  };
  for (const scope of ["sensitive", "unknown"]) {
    const res = await recommendWithJev({
      context: { ...ordinaryContext, scope },
      promptText: "Fix payments handler",
      registry,
      policyConfig: makePolicy(),
      budget: new TaskBudget(),
      ceilingUsd: 1.0,
      referenceCosts: true,
    });
    assert.equal(res.usedJev, false);
    assert.equal(res.fallback.fallbackEngine, "weighted");
    assert.equal(res.fallback.reason, scope === "sensitive" ? "sensitive_scope_blocked" : "unknown_scope_blocked");
  }
  assert.equal(called, 0);

  // Explicit policy authorization permits unknown scope while keeping state path-sanitized.
  const allowed = await recommendWithJev({
    context: { ...ordinaryContext, scope: "unknown" },
    promptText: "Read src/app.js",
    registry: {
      ...registry,
      classify: async (_m, _ctx, opts) => {
        opts.onPayload?.({}, classifierModel);
        return { api: "typesafe-system-one", provider: "typesafe", model: "jev-latest", stopReason: "stop", timestamp: 1,
          answers: validAnswers(), usage: { input: 100, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 100 } };
      },
    },
    policyConfig: makePolicy({ allowUnknownScope: true }),
    budget: new TaskBudget(),
    ceilingUsd: 1.0,
    referenceCosts: true,
  });
  assert.equal(allowed.usedJev, true);
});

test("recommendWithJev handles missing credentials, malformed responses, timeouts vs cancellation, and billing uncertainty", async () => {
  // 1. Missing credentials -> unavailable fallback, 0 uncertainty.
  const noAuthBudget = new TaskBudget();
  const missing = await recommendWithJev({
    context: ordinaryContext, promptText: "Read README",
    registry: { findOfType: () => classifierModel, hasConfiguredAuth: () => false, classify: async () => assert.fail() },
    policyConfig: makePolicy(), budget: noAuthBudget, ceilingUsd: 1.0, referenceCosts: true,
  });
  assert.equal(missing.fallback.reason, "unavailable");
  assert.equal(noAuthBudget.snapshot(1.0, true).unknownCalls, 0);

  // 2. Malformed response -> weighted fallback while billed usage is still settled.
  const malformedBudget = new TaskBudget();
  const malformed = await recommendWithJev({
    context: ordinaryContext, promptText: "Fix bug",
    registry: {
      findOfType: () => classifierModel, hasConfiguredAuth: () => true,
      classify: async (_m, _ctx, opts) => {
        opts.onPayload?.({}, classifierModel);
        opts.onResponse?.({ status: 200, headers: {} }, classifierModel);
        return {
          api: "typesafe-system-one", provider: "typesafe", model: "jev-latest", stopReason: "stop", timestamp: 1,
          answers: { workType: { type: "choice", choice: "bad_label", probabilities: {}, confidence: 0.5 } },
          usage: { input: 120, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 120 },
        };
      },
    },
    policyConfig: makePolicy(), budget: malformedBudget, ceilingUsd: 1.0, referenceCosts: true,
  });
  assert.equal(malformed.usedJev, false);
  assert.equal(malformed.fallback.reason, "invalid_response");
  assert.equal(malformedBudget.snapshot(1.0, true).tokens.input, 120);
  assert.equal(malformedBudget.snapshot(1.0, true).unknownCalls, 0);

  // 3. Classifier timeout after potentially billable dispatch -> fallback + uncertain usage (NOT treated free).
  const timeoutBudget = new TaskBudget();
  const timedOut = await recommendWithJev({
    context: ordinaryContext, promptText: "Inspect module",
    registry: {
      findOfType: () => classifierModel, hasConfiguredAuth: () => true,
      classify: (_m, _ctx, opts) => new Promise((resolve) => {
        opts.onPayload?.({}, classifierModel);
        opts.signal.addEventListener("abort", () => resolve({
          api: "typesafe-system-one", provider: "typesafe", model: "jev-latest", stopReason: "aborted", timestamp: 1, answers: {},
        }));
      }),
    },
    policyConfig: makePolicy({ timeoutMs: 60 }), budget: timeoutBudget, ceilingUsd: 1.0, referenceCosts: true,
  });
  assert.equal(timedOut.usedJev, false);
  assert.equal(timedOut.cancelled, false);
  assert.equal(timedOut.fallback.reason, "classifier_timeout");
  assert.equal(timeoutBudget.snapshot(1.0, true).unknownCalls, 1);

  // 4. Actual task cancellation -> cancelled: true and reason: task_aborted.
  const taskAbort = new AbortController();
  const cancelBudget = new TaskBudget();
  taskAbort.abort();
  const cancelledRes = await recommendWithJev({
    context: ordinaryContext, promptText: "Inspect module",
    registry: { findOfType: () => classifierModel, hasConfiguredAuth: () => true, classify: async () => assert.fail() },
    policyConfig: makePolicy(), budget: cancelBudget, ceilingUsd: 1.0, referenceCosts: true, signal: taskAbort.signal,
  });
  assert.equal(cancelledRes.usedJev, false);
  assert.equal(cancelledRes.cancelled, true);
  assert.equal(cancelledRes.fallback.reason, "task_aborted");

  // 5. Missing usage on HTTP 200 stop response marks budget uncertain.
  const missingUsageBudget = new TaskBudget();
  const noUsage = await recommendWithJev({
    context: ordinaryContext, promptText: "Inspect module",
    registry: {
      findOfType: () => opencodeFreeModel, hasConfiguredAuth: () => true,
      classify: async (_m, _ctx, opts) => {
        opts.onPayload?.({}, opencodeFreeModel);
        opts.onResponse?.({ status: 200, headers: {} }, opencodeFreeModel);
        return {
          api: "typesafe-system-one", provider: "opencode", model: "jev-1.13-free", stopReason: "stop", timestamp: 1,
          answers: validAnswers(),
        };
      },
    },
    policyConfig: parsePolicy({ ...makePolicy(), classifier: { provider: "opencode", id: "jev-1.13-free",
      rateCard: { model: "opencode/jev-1.13-free", source: "OpenCode Zen", billingBasis: "published_reference_usd",
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheMode: "none", ttlMs: 0, outputTokens: 1 } } }).config,
    budget: missingUsageBudget, ceilingUsd: 1.0, referenceCosts: true,
  });
  assert.equal(noUsage.usedJev, true);
  assert.equal(missingUsageBudget.snapshot(1.0, true).unknownCalls, 1);

  // 6. Exhausted budget blocks Jev dispatch before any classify() HTTP call.
  const tightBudget = new TaskBudget();
  let blockedCalled = 0;
  const budgetBlocked = await recommendWithJev({
    context: ordinaryContext, promptText: "Refactor queue",
    registry: {
      findOfType: () => classifierModel, hasConfiguredAuth: () => true,
      classify: async () => { blockedCalled++; return {}; },
    },
    policyConfig: makePolicy(), budget: tightBudget, ceilingUsd: 1e-9, referenceCosts: true,
  });
  assert.equal(blockedCalled, 0);
  assert.equal(budgetBlocked.fallback.reason, "budget_exceeded");

  // 7. Strict non-substitution refuses paid opencode/jev-1.14 or paid catalog entries when jev-1.13-free is pinned.
  const paidSubstitute = { ...opencodeFreeModel, id: "jev-1.14", cost: { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0 } };
  let substCalls = 0;
  const strictMissing = await recommendWithJev({
    context: ordinaryContext, promptText: "Inspect module",
    registry: {
      findOfType: (_t, p, id) => (p === "opencode" && id === "jev-1.14" ? paidSubstitute : undefined),
      hasConfiguredAuth: () => true,
      classify: async () => { substCalls++; return {}; },
    },
    policyConfig: parsePolicy({
      ...makePolicy(),
      classifier: {
        provider: "opencode", id: "jev-1.13-free", strict: true,
        rateCard: {
          model: "opencode/jev-1.13-free", source: "free", billingBasis: "published_reference_usd",
          input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheMode: "none", ttlMs: 0, outputTokens: 1,
        },
      },
    }).config,
    budget: new TaskBudget(), ceilingUsd: 1.0, referenceCosts: true,
  });
  assert.equal(substCalls, 0);
  assert.equal(strictMissing.usedJev, false);
  assert.equal(strictMissing.fallback.reason, "unavailable");

  const paidOverride = await recommendWithJev({
    context: ordinaryContext, promptText: "Inspect module",
    registry: {
      findOfType: () => ({ ...opencodeFreeModel, cost: { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0 } }),
      hasConfiguredAuth: () => true,
      classify: async () => { substCalls++; return {}; },
    },
    policyConfig: parsePolicy({
      ...makePolicy(),
      classifier: {
        provider: "opencode", id: "jev-1.13-free", strict: true,
        rateCard: {
          model: "opencode/jev-1.13-free", source: "free", billingBasis: "published_reference_usd",
          input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheMode: "none", ttlMs: 0, outputTokens: 1,
        },
      },
    }).config,
    budget: new TaskBudget(), ceilingUsd: 1.0, referenceCosts: true,
  });
  assert.equal(substCalls, 0);
  assert.equal(paidOverride.usedJev, false);
  assert.equal(paidOverride.fallback.reason, "paid_classifier_blocked");
});

test("Pi extension integrates jev cleanly with policy floors, subtask delegation, fallback, and accounting", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "routed-jev-ext-"));
  const tracePath = join(dir, "trace.jsonl");
  const ledgerDir = join(dir, "ledger");
  const policyPath = join(dir, "policy.json");
  const manifestPath = join(dir, "manifest.json");
  mkdirSync(ledgerDir);
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "auth"));
  writeFileSync(join(dir, "src/app.js"), "export const ok = true;\n");
  writeFileSync(join(dir, "src/notes.md"), "Runbook documentation ".repeat(140));
  writeFileSync(join(dir, "auth/secret.ts"), "export const token = 'top';\n");
  writeFileSync(policyPath, JSON.stringify(makePolicy()));
  writeFileSync(manifestPath, JSON.stringify({
    verifiedScope: "ordinary",
    read: [], edit: [],
    repository: { readRoots: ["src"], editRoots: ["src"] },
    tests: { unit: "src/app.js" },
    deadlineMs: 30_000, maxTurns: 12,
  }));

  const vars = {
    ROUTED_HARNESS_MODE: "coding",
    ROUTED_HARNESS_HARBOR: "1",
    ROUTED_HARNESS_HOSTED_CODING: "1",
    ROUTED_HARNESS_BENCHMARK_MODE: "Best",
    ROUTED_HARNESS_ENGINE: "jev",
    ROUTED_HARNESS_POLICY: policyPath,
    ROUTED_HARNESS_TASK_MANIFEST: manifestPath,
    ROUTED_HARNESS_TRACE: tracePath,
    ROUTED_HARNESS_LEDGER_DIR: ledgerDir,
  };
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  const originalCwd = process.cwd();
  process.chdir(dir);
  t.after(() => {
    process.chdir(originalCwd);
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const gptModel = { provider: "openai-codex", id: "gpt-6.2-sol", api: "openai-codex-responses",
    reasoning: true, baseUrl: "https://chatgpt.com/backend-api", contextWindow: 500_000, maxTokens: 128_000 };
  const gemModel = { provider: "google", id: "gemini-3.5-flash-lite", api: "google-generative-ai",
    reasoning: true, baseUrl: "https://generativelanguage.googleapis.com/v1beta", contextWindow: 128_000, maxTokens: 64_000 };

  const handlers = new Map();
  const virtuals = new Map();
  const tools = new Map();
  let classifyCount = 0;

  const ctx = {
    cwd: dir,
    mode: "json",
    hasUI: false,
    abort() {},
    model: { provider: "routed-harness", id: "coding" },
    modelRegistry: {
      find: (p, id) => (p === "openai-codex" && id === "gpt-6.2-sol" ? gptModel
        : p === "google" && id === "gemini-3.5-flash-lite" ? gemModel : undefined),
      findOfType: (_t, p, id) => (p === "typesafe" && id === "jev-latest" ? classifierModel : undefined),
      hasConfiguredAuth: () => true,
      classify: async (_m, payload, opts) => {
        classifyCount++;
        opts.onPayload?.(payload, classifierModel);
        opts.onResponse?.({ status: 200, headers: {} }, classifierModel);
        // Always advise frontier or economy based on subtask vs parent, testing policy enforcement too!
        const isSubtask = Boolean(payload.state?.subtask?.isFreshSubtask);
        const advice = isSubtask
          ? validAnswers({ capability: { type: "choice", choice: "economy", probabilities: { economy: 0.9, frontier: 0.1 }, confidence: 0.9 } })
          : validAnswers({
              workType: { type: "choice", choice: "complex_debugging", probabilities: { complex_debugging: 0.85, straightforward_implementation: 0.15 }, confidence: 0.85 },
              complexity: { type: "choice", choice: "complex", probabilities: { complex: 0.8, simple: 0.2 }, confidence: 0.8 },
              capability: { type: "choice", choice: "frontier", probabilities: { frontier: 0.9, economy: 0.1 }, confidence: 0.9 },
              effort: { type: "choice", choice: "medium", probabilities: { medium: 0.85, low: 0.1, high: 0.05 }, confidence: 0.85 },
            });
        return {
          api: "typesafe-system-one", provider: "typesafe", model: "jev-latest", stopReason: "stop", timestamp: 1,
          answers: advice, usage: { input: 200, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 200 },
        };
      },
      streamSimple: (target, _context, options) => ({
        async result() {
          if (target.provider === "google") {
            await options.onProviderStreamEvent?.({ responseId: "gem-child-1" }, target);
          } else {
            options.onResponse?.({ status: 200 });
          }
          return {
            role: "assistant", provider: "google", model: "gemini-3.5-flash-lite", thinkingLevel: "low",
            stopReason: "stop", responseId: "gem-child-1", durationMs: 30, content: [{ type: "text", text: "Subtask summary complete." }],
            usage: { input: 300, output: 25, cacheRead: 0, cacheWrite: 0, totalTokens: 325 },
          };
        },
      }),
    },
  };

  extension({
    on: (name, fn) => handlers.set(name, fn),
    registerVirtualModel: (vm) => virtuals.set(vm.id, vm.route),
    registerTool: (tool) => tools.set(tool.name, tool),
    registerCommand() {},
    setActiveTools() {},
    getSettings: () => ({ transport: "sse", retry: { enabled: false, provider: { maxRetries: 0 } } }),
  });
  handlers.get("session_start")({}, ctx);

  // Turn 1: parent routes via Jev to gpt-6.2-sol@medium.
  const r1 = await virtuals.get("coding")({
    reason: "user", messages: [{ role: "user", content: "Fix complex bug in src/app.js and summarize src/notes.md" }],
    thinkingLevel: "medium",
  }, ctx);
  assert.equal(r1.model.id, "gpt-6.2-sol");
  assert.equal(r1.thinkingLevel, "medium");
  handlers.get("after_provider_response")({ status: 200 });
  handlers.get("message_end")({
    message: {
      role: "assistant", provider: "openai-codex", model: "gpt-6.2-sol", thinkingLevel: "medium",
      stopReason: "toolUse", durationMs: 45,
      content: [{ type: "toolCall", id: "d1", name: "task_delegate", arguments: {} }],
      usage: { input: 500, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 540 },
    },
  });

  // Autonomous delegation invokes Jev for fresh subtask, routes child to Gemini@low, preserves parent cache.
  const del = await tools.get("task_delegate").execute("d1", {
    reason: "summarize notes", instructions: "Summarize src/notes.md", context: "",
    filePaths: ["src/notes.md"], maxOutputTokens: 256, timeoutMs: 5000,
  }, undefined, undefined, ctx);
  assert.equal(del.isError, undefined, del.content[0].text);
  assert.equal(del.details.model, "google/gemini-3.5-flash-lite");

  // Sensitive file read switches scope to sensitive -> next turn MUST skip external Jev and keep frontier@medium floor!
  try { await tools.get("task_read").execute("s1", { path: "auth/secret.ts" }); } catch {}
  handlers.get("tool_result")({ toolName: "task_read", isError: true, content: [{ type: "text", text: "Coding mode permits only its workspace tools." }] });
  const r2 = await virtuals.get("coding")({
    reason: "continuation", previous: { model: gptModel, thinkingLevel: "medium" },
    messages: [
      { role: "user", content: "Fix complex bug" },
      { role: "assistant", content: [{ type: "toolCall", id: "s1", name: "task_read", arguments: { path: "auth/secret.ts" } }] },
      { role: "toolResult", toolCallId: "s1", isError: true, details: { outcome: { category: "policy_rejected", tool: "task_read", executed: false } } },
    ],
    thinkingLevel: "medium",
  }, ctx);
  assert.equal(r2.model.id, "gpt-6.2-sol");
  assert.equal(classifyCount, 2); // Turn 2 sensitive/unknown scope skipped Jev completely!
  handlers.get("after_provider_response")({ status: 200 });
  handlers.get("message_end")({
    message: {
      role: "assistant", provider: "openai-codex", model: "gpt-6.2-sol", thinkingLevel: "medium",
      stopReason: "stop", durationMs: 40, content: [{ type: "text", text: "Done." }],
      usage: { input: 600, output: 20, cacheRead: 400, cacheWrite: 0, totalTokens: 1020 },
    },
  });

  handlers.get("agent_settled")({ aborted: false });
  const events = readFileSync(tracePath, "utf8").trim().split("\n").map(JSON.parse);
  const receipt = events.at(-1);
  assert.equal(receipt.type, "task_receipt");
  assert.equal(receipt.accountingComplete, true);
  assert.equal(receipt.classifier.engine, "jev");
  assert.equal(receipt.classifier.jevCalls, 2);
  assert.equal(receipt.classifier.fallbacks, 1);
  assert.ok(receipt.classifier.totalCostUsd > 0);
  // Classifier latency stayed separate from execution call latency.
  const firstExecCall = events.find((e) => e.type === "call");
  assert.equal(firstExecCall.latencyMs, 45);
  assert.equal(firstExecCall.classifier.usedJev, true);
  assert.equal(events.some((e) => e.type === "router_fallback" && e.reason === "unknown_scope_blocked"), true);
});
