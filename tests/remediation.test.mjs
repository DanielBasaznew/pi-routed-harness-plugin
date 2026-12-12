import assert from "node:assert/strict";
import test from "node:test";
import { CallCalibration, TaskBudget, estimateCall } from "../src/cost.ts";
import { ProviderPacer } from "../src/pacing.ts";
import { applyOutputCap, canCapOutput } from "../src/output-cap.ts";
import { checkProviderHistoryCompatibility } from "../src/provider-history.ts";
import { classifyFailure, isUnbilledRejection, parseRetryAfter, parseRetryDelayFromText } from "../src/provider-errors.ts";
import { containsSegments, classifyScope } from "../src/scope.ts";
import { summarizeTestFailure } from "../src/coding-task.ts";
import { compareDelegationEconomics } from "../src/subtask.ts";

const gemini = { provider: "google", id: "gemini-3.5-flash-lite", api: "google-generative-ai" };
const call = (id, signature) => ({ type: "toolCall", id, name: "read", arguments: {}, ...(signature ? { thoughtSignature: signature } : {}) });
const step = (...calls) => ({ role: "assistant", provider: "google", model: gemini.id, api: gemini.api, stopReason: "toolUse", content: calls });
const signature = "c2lnbmF0dXJlLWZvci10ZXN0cw==";

test("Gemini parallel tool calls: only the first call of a step needs a signature", () => {
  assert.equal(checkProviderHistoryCompatibility([step(call("a", signature), call("b"), call("c"))], gemini).compatible, true);
  assert.equal(checkProviderHistoryCompatibility([step(call("a"), call("b", signature))], gemini).compatible, false);
  assert.equal(checkProviderHistoryCompatibility([step(call("a"))], gemini).compatible, false);
});

test("a foreign model's tool calls are still incompatible with Gemini, a text-only foreign history is fine", () => {
  const sol = { role: "assistant", provider: "openai-codex", model: "gpt-6.2-sol", api: "openai-codex-responses", stopReason: "toolUse", content: [call("a")] };
  assert.equal(checkProviderHistoryCompatibility([sol], gemini).compatible, false);
  assert.equal(checkProviderHistoryCompatibility([{ ...sol, content: [{ type: "text", text: "hi" }] }], gemini).compatible, true);
});

test("Retry-After parsing: milliseconds header, seconds, HTTP date, text hints and garbage", () => {
  assert.equal(parseRetryAfter({ "retry-after-ms": "250" }), 250);
  assert.equal(parseRetryAfter({ "retry-after": "3" }), 3000);
  assert.equal(parseRetryAfter({ "Retry-After": "Wed, 21 Oct 2026 07:28:05 GMT" }, Date.parse("Wed, 21 Oct 2026 07:28:00 GMT")), 5000);
  assert.equal(parseRetryAfter({ "retry-after": "-4" }), null);
  assert.equal(parseRetryAfter({ "retry-after": "soon" }), null);
  assert.equal(parseRetryDelayFromText("Please retry in 12s."), 12_000);
});

test("failure classification separates unbilled rejections from uncertain failures", () => {
  const limited = classifyFailure({ status: 429, headers: { "retry-after": "2" }, producedOutput: false });
  assert.equal(limited.kind, "rate_limited");
  assert.equal(limited.retryAfterMs, 2000);
  assert.equal(isUnbilledRejection(limited, { producedOutput: false }), true);
  assert.equal(isUnbilledRejection(limited, { producedOutput: true }), false, "a call that streamed output may have been billed");
  const timeout = classifyFailure({ status: null, errorMessage: "socket hang up", producedOutput: false });
  assert.equal(isUnbilledRejection(timeout, { producedOutput: false }), false, "no HTTP response is not evidence of a rejection");
  assert.equal(classifyFailure({ status: 503, producedOutput: false }).kind, "overloaded");
});

test("the pacer enforces RPM and TPM windows, is bounded by the request size, and honors Retry-After", () => {
  let now = 0;
  const pacer = new ProviderPacer([{ provider: "p", requestsPerMinute: 2, tokensPerMinute: 1000 }],
    { maxAttempts: 2, maxWaitMs: 10_000, baseBackoffMs: 1000 }, () => now);
  assert.equal(pacer.assess("p", 100).waitMs, 0);
  pacer.reserve("p", 400);
  now = 1000;
  pacer.reserve("p", 400);
  now = 2000;
  const rpm = pacer.assess("p", 100);
  assert.equal(rpm.reason, "rpm");
  assert.equal(rpm.waitMs, 58_000, "released when the oldest request leaves the window");
  assert.equal(pacer.assess("other", 5000).waitMs, 0, "providers are independent");
  assert.equal(pacer.assess("p", 5000).impossible, true, "a single request above TPM can never be sent");
  now = 61_000;
  assert.equal(pacer.assess("p", 100).waitMs, 0);
  pacer.noteRateLimited("p", 7000);
  assert.equal(pacer.assess("p", 1).waitMs, 7000);
  assert.equal(pacer.assess("p", 1).reason, "retry_after");
  pacer.noteRateLimited("p", null);
  assert.equal(pacer.assess("p", 1).reason, "backoff");
});

test("a request that was never sent releases its pacing reservation", () => {
  let now = 0;
  const pacer = new ProviderPacer([{ provider: "p", requestsPerMinute: 1 }], undefined, () => now);
  const id = pacer.reserve("p", 10);
  assert.ok(pacer.assess("p", 10).waitMs > 0);
  pacer.settle("p", id, null);
  assert.equal(pacer.assess("p", 10).waitMs, 0);
});

test("output caps use each wire API's own field and never mutate the input payload", () => {
  const gemini = { generationConfig: { maxOutputTokens: 9000 }, contents: [1] };
  const out = applyOutputCap(gemini, "google-generative-ai", 512);
  assert.equal(out.payload.generationConfig.maxOutputTokens, 512);
  assert.equal(gemini.generationConfig.maxOutputTokens, 9000);
  assert.equal(applyOutputCap({ max_output_tokens: 100 }, "openai-codex-responses", 512).payload.max_output_tokens, 100, "never raises a lower limit");
  assert.equal(canCapOutput("pi-virtual"), false);
  assert.equal(applyOutputCap({ x: 1 }, "unknown-api", 512).applied, false);
});

test("a rejected request records zero cost without an unknown call", () => {
  const budget = new TaskBudget();
  const rates = { model: "m", source: "t", billingBasis: "operator_verified_usd", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cacheMode: "none", ttlMs: 0, outputTokens: 10 };
  assert.ok(budget.beginRequest("r1"));
  assert.deepEqual(budget.settleRejected("r1"), { source: "rejected_before_generation", costUsd: 0 });
  assert.equal(budget.snapshot(1).unknownCalls, 0);
  assert.equal(budget.snapshot(1).rejectedCalls, 1);
  assert.equal(budget.settleRejected("r1"), null, "settling twice is a no-op");
  assert.ok(rates);
});

test("sensitive prefixes match whole path segments anywhere, not substrings", () => {
  assert.equal(containsSegments("payments", "src/payments/refund.ts"), true);
  assert.equal(containsSegments("payments", "src/paymentsish/refund.ts"), false);
  assert.equal(classifyScope(["src/payments/x.ts"], ["auth", "payments"]), "sensitive");
  assert.equal(classifyScope(["src/api/x.ts"], ["auth", "payments"]), "ordinary");
});

test("calibration learns prompt under-estimation, expected output and cache hit rate from observations", () => {
  const calibration = new CallCalibration(1, 1);
  const target = { model: "m", thinking: "low" };
  assert.equal(calibration.underestimateRatio("m"), 1);
  calibration.observeInput("m", 1000, 1400);
  assert.ok(calibration.underestimateRatio("m") >= 1.4);
  assert.equal(calibration.expectedOutput(target, 512), null, "no evidence, no learned output");
  calibration.observeOutput(target, 100);
  assert.ok(calibration.expectedOutput(target, 512) < 512);
  assert.equal(calibration.reuseConfidence("m"), 1);
  calibration.observeReuse("m", 1000, 0);
  calibration.observeReuse("m", 1000, 0);
  assert.ok(calibration.reuseConfidence("m") < 0.4, "repeated misses stop crediting reuse");
});

test("test summaries ignore changed assertion messages and refuse to infer regressions from truncated lists", () => {
  const out = (message) => `FAILED tests/test_a.py::test_one - ${message}\nFAILED tests/test_a.py::test_two - ${message}`;
  const first = summarizeTestFailure("f1", "unit", 1, out("assert 1 == 2"));
  const second = summarizeTestFailure("f2", "unit", 1, out("assert 3 == 4"));
  assert.deepEqual(first.failedTests, second.failedTests);
  const many = Array.from({ length: 80 }, (_, i) => `FAILED tests/test_a.py::test_${i}`).join("\n");
  const big = summarizeTestFailure("f3", "unit", 1, many);
  assert.equal(big.failedTests.length, 64);
  assert.equal(big.failedTestsTruncated, true);
});

const decision = (tier = "economy") => ({ approved: { model: { provider: "google", id: "g", tier }, thinkingLevel: "low" },
  evidence: { preDispatch: [{ model: "google/g", thinkingLevel: "low", assessment: { economics: { proposed: { cost: { totalUsd: 0.001 } } } } }] } });
const parentRates = { model: "p/m", input: 5, output: 20, cacheRead: 0.5, cacheWrite: 0, cacheMode: "read", ttlMs: 1, outputTokens: 100 };
const parent = { provider: "p", id: "m", tier: "frontier" };

test("delegation economics: parent rates are required, spec writing is charged, and expected output replaces the cap", () => {
  const spec = { reason: "r", instructions: "Summarize the runbook.", context: "", files: [], maxOutputTokens: 1000, timeoutMs: 1000 };
  assert.equal(compareDelegationEconomics({ spec, policy: decision(), parentModel: parent, parentRates: undefined }).economical, false);
  const inline = { ...spec, files: [{ path: "a.md", content: "x".repeat(30_000) }] };
  const inlineResult = compareDelegationEconomics({ spec: inline, policy: decision(), parentModel: parent, parentRates });
  assert.equal(inlineResult.economical, false, "the parent must write inline snapshots, so they are never an avoided cost");
  const ref = { ...inline };
  const refResult = compareDelegationEconomics({ spec: ref, policy: decision(), parentModel: parent, parentRates, resolvedFileRefPaths: ["a.md"] });
  assert.equal(refResult.economical, true);
  const capped = compareDelegationEconomics({ spec: ref, policy: decision(), parentModel: parent, parentRates, resolvedFileRefPaths: ["a.md"] });
  const observed = compareDelegationEconomics({ spec: ref, policy: decision(), parentModel: parent, parentRates, resolvedFileRefPaths: ["a.md"], expectedOutputTokens: 100 });
  assert.ok(observed.directParentEstimatedUsd < capped.directParentEstimatedUsd);
  const exposed = compareDelegationEconomics({ spec: ref, policy: decision(), parentModel: parent, parentRates, resolvedFileRefPaths: ["a.md"], alreadyExposedPaths: new Set(["a.md"]) });
  assert.equal(exposed.avoidedParentInputTokens, 0, "files already in the parent context are not avoided input");
});

test("a cache prediction that missed is weighted down and a warm shadow baseline is cheaper than a cold one", () => {
  const rate = { model: "p/m", source: "t", billingBasis: "published_reference_usd", input: 5, output: 20, cacheRead: 0.5, cacheWrite: 0,
    cacheMode: "read", ttlMs: 300_000, outputTokens: 100, upperInput: 5, upperOutput: 20 };
  const target = { model: "p/m", thinking: "low" };
  const prefix = [{ hash: "p", tokens: 4000 }];
  const now = 1000;
  const warm = { target, prefix, observedAt: now - 10, reusableTokens: 4000 };
  const cold = estimateCall(target, prefix, null, rate, now);
  const hot = estimateCall(target, prefix, warm, rate, now);
  const weighted = estimateCall(target, prefix, warm, rate, now, { tokenRatio: 1, reuseConfidence: 0.5, expectedOutputTokens: null });
  assert.ok(hot.cost.totalUsd < weighted.cost.totalUsd && weighted.cost.totalUsd < cold.cost.totalUsd);
});

test("ambiguous directory names: auth/ is sensitive as a whole segment, similarly named directories are not", () => {
  const prefixes = ["auth", "payments"];
  assert.equal(classifyScope(["src/auth/login.ts"], prefixes), "sensitive");
  assert.equal(classifyScope(["auth"], prefixes), "sensitive");
  assert.equal(classifyScope(["src/authors/list.ts"], prefixes), "ordinary");
  assert.equal(classifyScope(["src/author.ts", "docs/payment-notes.md"], prefixes), "ordinary");
  assert.equal(classifyScope(["src/auth/x.ts", "src/ok.ts"], prefixes), "sensitive", "one sensitive path decides the scope");
  assert.equal(classifyScope(null, prefixes), "unknown");
});
