import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compareCalls, estimateCall, forecastHorizon, LatencyHistory, MAX_FORECAST_HORIZON, parseRateCard, projectPrefix, TaskBudget } from "../src/cost.ts";
import { selectEngine } from "../src/engines.ts";
import { evaluatePolicy, parsePolicy } from "../src/policy.ts";
import { ScopeTracker } from "../src/scope.ts";

const current = { model: "synthetic/frontier", thinking: "medium" };
const next = { model: "synthetic/economy", thinking: "low" };
const synthetic = {
  model: current.model, source: "synthetic test rates", input: 10, output: 2,
  cacheRead: 0.1, cacheWrite: 12, cacheMode: "write", ttlMs: 100, outputTokens: 50,
};
const cheaper = { ...synthetic, model: next.model, input: 0.1, output: 0.1, cacheRead: 0.01, cacheWrite: 0.2 };
const prefix = projectPrefix([{ content: "a".repeat(3000) }]);
const warm = { target: current, prefix, observedAt: 10, reusableTokens: 900 };

test("warm stay can beat switching, while a sufficiently cheaper destination still saves", () => {
  const stay = estimateCall(current, prefix, warm, synthetic, 20);
  const expensive = { ...synthetic, model: next.model };
  const cold = estimateCall(next, prefix, warm, expensive, 20);
  assert.equal(stay.tokens.cacheRead, 900);
  assert.equal(cold.tokens.cacheRead, 0);
  assert.equal(cold.cacheAssumption, "unknown_compatibility");
  assert.equal(cold.tokens.cacheWrite, cold.prefixTokens);
  assert.equal(cold.tokens.input, 0);
  assert.ok(compareCalls(stay, cold, expensive).netSavingsUsd < 0);
  assert.ok(compareCalls(stay, cold, expensive).cacheLossUsd > 0);
  const low = estimateCall(next, prefix, warm, cheaper, 20);
  assert.ok(compareCalls(stay, low, cheaper).netSavingsUsd > 0);
});

test("compaction, expiry, incompatible effort and edited prefixes invalidate warm assumptions", () => {
  for (const [target, context, cache, now, reason] of [
    [current, prefix, "compaction", 20, "compaction"],
    [current, prefix, warm, 110, "cache_expired"],
    [{ ...current, thinking: "high" }, prefix, warm, 20, "unknown_compatibility"],
    [current, projectPrefix([{ content: "different" }]), warm, 20, "prefix_changed"],
  ]) {
    const estimated = estimateCall(target, context, cache, synthetic, now);
    assert.equal(estimated.tokens.cacheRead, 0);
    assert.equal(estimated.cacheAssumption, reason);
  }
  assert.equal(estimateCall(current, [...prefix, ...projectPrefix(["appended"])], warm, synthetic, 20).tokens.cacheRead, 900);
});

test("missing, mismatched or invalid rate cards produce unknown estimates", () => {
  for (const rates of [undefined, cheaper, { ...synthetic, input: -1 }, { ...synthetic, ttlMs: 0 }]) {
    assert.equal(estimateCall(current, prefix, warm, rates, 20), null);
  }
  assert.equal(parseRateCard({ ...synthetic, output: Infinity }), null);
});

test("budget reconciliation separates normalized token categories, provider cost and estimates", () => {
  const ledger = new TaskBudget();
  const usage = { input: 40, output: 20, cacheRead: 30, cacheWrite: 10, reasoning: 8,
    cost: { total: 0.9, totalFromProvider: false } };
  const estimate = ledger.reconcile(usage, synthetic);
  assert.equal(estimate.source, "operator_rate_card_estimate");
  assert.equal(estimate.costUsd, (400 + 40 + 3 + 120) / 1e6);
  const reported = ledger.reconcile({ ...usage, cost: { total: 0.005, totalFromProvider: true } }, synthetic);
  assert.equal(reported.source, "provider_reported");
  assert.equal(ledger.snapshot(1).providerReportedUsd, 0.005);
  assert.deepEqual(ledger.snapshot(1).tokens, { input: 80, output: 40, cacheRead: 60, cacheWrite: 20 });
  assert.equal(ledger.reconcile({ ...usage, cacheWrite1h: 10 }, synthetic).source, "unknown");
  assert.equal(ledger.snapshot(1).remainingUsd, null);
});

test("latency uses the last five measured calls for exactly the same model and effort", () => {
  const history = new LatencyHistory();
  for (const ms of [10000, 9, 100, 21, 1, 31]) history.observe(current, ms);
  assert.deepEqual(history.estimate(current), { estimatedMs: 21, samples: 5, method: "median_same_model_and_effort" });
  assert.equal(history.estimate(next), null);
  assert.equal(history.estimate({ ...current, thinking: "low" }), null);
});

test("scope follows real tool paths, changes from ordinary to sensitive, and stays sensitive", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "router-scope-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "docs"));
  mkdirSync(join(cwd, "payments"));
  writeFileSync(join(cwd, "docs", "notes.md"), "");
  writeFileSync(join(cwd, "payments", "card.ts"), "");
  symlinkSync("../payments/card.ts", join(cwd, "docs", "alias"));
  const scope = new ScopeTracker(["payments", "auth"], ["docs"]);
  assert.equal(scope.snapshot().classification, "ordinary");
  scope.observe("read", { path: "docs/alias" }, cwd);
  assert.equal(scope.snapshot().classification, "sensitive");
  scope.observe("bash", { command: "fixture command" }, cwd);
  assert.deepEqual(scope.snapshot(), { classification: "sensitive", observedActions: 2, opaqueActions: 1 });
  const unconfined = new ScopeTracker(["payments"]);
  unconfined.observe("read", { path: "docs/notes.md" }, cwd);
  assert.deepEqual(unconfined.snapshot(), { classification: "unknown", observedActions: 1, opaqueActions: 0 });
  const unknown = new ScopeTracker(["payments"], ["docs"]);
  unknown.observe("bash", { command: "fixture command" }, cwd);
  assert.equal(unknown.snapshot().classification, "unknown");
  unknown.observe("write", { path: "payments/new.ts" }, cwd);
  assert.equal(unknown.snapshot().classification, "sensitive");
});

const economy = { provider: "synthetic", id: "economy", tier: "economy", thinkingLevels: ["low", "medium"] };
const frontier = { provider: "synthetic", id: "frontier", tier: "frontier", thinkingLevels: ["low", "medium"] };
const config = {
  version: "0.2.0", models: [economy, frontier], minimumTier: "economy", allowModelSwitches: true,
  sensitive: { pathPrefixes: ["auth"], minimumTier: "frontier", minimumThinking: "medium" },
  taskCostCeilingUsd: 1, latencyTargetMs: 100,
};
const tools = { results: 0, openFailures: 0, failedTestCommands: 0, repeatedFailures: 0, recoveredTestCommands: 0 };

function decide(engine, { configOverrides, rates = cheaper, slow = false, scope, ledger = new TaskBudget(), unknownLatency = false } = {}) {
  const recommendation = selectEngine(engine).recommend({ reason: "user", complexity: "simple", previousModel: null, tools });
  return evaluatePolicy({
    configState: parsePolicy({ ...config, ...configOverrides }), recommendation, reason: "user",
    previousModel: frontier, trustedPaths: ["docs"], observedScope: scope, tools, availableModels: [economy, frontier],
    assess(model, thinking) {
      const isEconomy = model.id === economy.id;
      const stay = estimateCall(current, prefix, warm, synthetic, 20);
      const target = { model: isEconomy ? next.model : current.model, thinking };
      const proposed = estimateCall(target, prefix, warm, isEconomy ? rates : synthetic, 20);
      return {
        economics: compareCalls(stay, proposed, isEconomy ? rates : synthetic),
        budget: ledger.snapshot(config.taskCostCeilingUsd),
        latency: unknownLatency ? null : { estimatedMs: slow && !isEconomy ? 200 : 20, samples: 1,
          method: "median_same_model_and_effort" },
      };
    },
  });
}

test("both engines use the same cost precedence and cannot bypass sensitive floors", () => {
  for (const id of ["rules", "weighted"]) {
    assert.ok(decide(id).rules.includes("switch_expected_savings"));
    assert.ok(decide(id, { rates: { ...synthetic, model: next.model } }).rules.includes("stay_cheaper_or_equal"));
    const scope = { classification: "sensitive", observedActions: 1, opaqueActions: 0 };
    assert.equal(decide(id, { scope }).approved.model.id, frontier.id);
    const conflict = decide(id, { scope, slow: true });
    assert.equal(conflict.status, "blocked");
    assert.deepEqual(conflict.evidence.preDispatch[0].rejectedBy, ["latency_exceeded"]);
    assert.equal(conflict.evidence.preDispatch.length, 1);
  }
});

test("budget exhaustion, unknown spending, latency and prices reject unsafe proposals", () => {
  assert.equal(decide("rules", { configOverrides: { taskCostCeilingUsd: 0.00001 } }).status, "blocked");
  const spent = new TaskBudget();
  spent.reconcile({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 1, totalFromProvider: true } });
  assert.equal(decide("rules", { ledger: spent }).status, "blocked");
  const ledger = new TaskBudget();
  ledger.reconcile(null);
  assert.ok(decide("rules", { ledger }).evidence.preDispatch[0].rejectedBy.includes("budget_unknown"));
  assert.ok(decide("rules", { unknownLatency: true }).evidence.preDispatch[0].rejectedBy.includes("latency_unknown"));
  assert.ok(decide("rules", { rates: null }).evidence.preDispatch[0].rejectedBy.includes("switch_cost_unknown"));
  assert.equal(decide("rules", { configOverrides: { rateCards: [{ ...synthetic, cacheRead: -1 }] } }).status, "blocked");
});

test("separate tuning policy enables read caching with explicit 300s TTL and keeps baseline snapshots intact", () => {
  const tuned = JSON.parse(readFileSync(new URL("../benchmark-tuning-policy.json", import.meta.url), "utf8"));
  const parsed = parsePolicy(tuned);
  assert.ok(parsed.config, "expected valid tuning policy");
  assert.equal(parsed.config.rateCards.length, 2);
  for (const card of parsed.config.rateCards) {
    assert.equal(card.cacheMode, "read");
    assert.equal(card.ttlMs, 300000);
    assert.match(card.source, /300000 ms/);
  }
  const gptCard = parsed.config.rateCards.find((card) => card.model === "openai-codex/gpt-6.2-sol");
  const geminiCard = parsed.config.rateCards.find((card) => card.model === "google/gemini-3.5-flash-lite");
  const gptWarm = estimateCall({ model: gptCard.model, thinking: "medium" }, prefix,
    { target: { model: gptCard.model, thinking: "medium" }, prefix, observedAt: 10, reusableTokens: 900 }, gptCard, 1000);
  const gptHigh = estimateCall({ model: gptCard.model, thinking: "high" }, prefix,
    { target: { model: gptCard.model, thinking: "medium" }, prefix, observedAt: 10, reusableTokens: 900 }, gptCard, 1000);
  const geminiCold = estimateCall({ model: geminiCard.model, thinking: "low" }, prefix,
    { target: { model: gptCard.model, thinking: "medium" }, prefix, observedAt: 10, reusableTokens: 900 }, geminiCard, 1000);
  assert.equal(gptWarm.cacheAssumption, "observed_prefix_reuse");
  assert.equal(gptHigh.cacheAssumption, "unknown_compatibility");
  assert.equal(geminiCold.cacheAssumption, "unknown_compatibility");
  const delta = compareCalls(gptWarm, geminiCold, geminiCard);
  assert.equal(delta.lostReadTokens, 900);
  assert.ok(delta.cacheLossUsd > 0);
  const draft = JSON.parse(readFileSync(new URL("../evidence/integration-probe/step-7c-policy.draft.json", import.meta.url), "utf8"));
  assert.ok(draft.rateCards.every((card) => card.cacheMode === "none"));
});

test("optional outputTokensByThinking parses safely, compares effort costs cleanly, and keeps conservative budget bounds separate", () => {
  const withEfforts = parseRateCard({
    ...synthetic,
    outputTokens: 512,
    upperOutput: 10,
    outputTokensByThinking: { low: 150, medium: 1200 },
  });
  assert.ok(withEfforts);
  for (const bad of [null, [], { low: 0 }, { low: -1 }, { low: 1.5 }, { turbo: 100 }]) {
    assert.equal(parseRateCard({ ...synthetic, outputTokensByThinking: bad }), null);
  }
  const legacyCard = parseRateCard(synthetic);
  assert.equal(legacyCard.outputTokensByThinking, undefined);
  const legacyEst = estimateCall(current, prefix, warm, legacyCard, 20);
  assert.equal(legacyEst.tokens.output, legacyCard.outputTokens);
  assert.equal(legacyEst.outputTokenBasis, "rate_card_default_output_tokens");
  assert.equal(legacyEst.budgetAdmissionBasis, "conservative_cold_upper_bound");

  const lowEst = estimateCall({ model: current.model, thinking: "low" }, prefix, warm, withEfforts, 20);
  const medEst = estimateCall({ model: current.model, thinking: "medium" }, prefix, warm, withEfforts, 20);
  const highEst = estimateCall({ model: current.model, thinking: "high" }, prefix, warm, withEfforts, 20);
  assert.equal(lowEst.tokens.output, 150);
  assert.equal(lowEst.outputTokenBasis, "rate_card_thinking_level_estimate");
  assert.equal(medEst.tokens.output, 1200);
  assert.equal(medEst.outputTokenBasis, "rate_card_thinking_level_estimate");
  // Unmapped effort falls back to rateCard.outputTokens cleanly.
  assert.equal(highEst.tokens.output, 512);
  assert.equal(highEst.outputTokenBasis, "rate_card_default_output_tokens");
  // Conservative cold bound never shrinks below default outputTokens * upperOutput even for low effort.
  assert.ok(lowEst.modeledColdCostUsd >= (lowEst.prefixTokens * 12 + 512 * 10) / 1e6 - 1e-15);
  assert.ok(compareCalls(medEst, lowEst, withEfforts).netSavingsUsd !== 0);
});

test("Stage 4 forecastHorizon bounds remaining turns, models break-even, and applies retry overhead", () => {
  const stayWarm = estimateCall(current, prefix, warm, synthetic, 20);
  const coldNextRate = { ...cheaper, cacheMode: "write", cacheWrite: 1.8, input: 1.8, cacheRead: 0.01, output: 0.2, outputTokens: 50 };
  const switchCold = estimateCall(next, prefix, warm, coldNextRate, 20);

  // High initial switch cost loses on 1 remaining turn, but pays back over bounded 4-turn horizon.
  const oneTurn = forecastHorizon(stayWarm, synthetic, switchCold, coldNextRate, { remainingTurns: 1 });
  const multiTurn = forecastHorizon(stayWarm, synthetic, switchCold, coldNextRate, { remainingTurns: 12 });
  assert.ok(oneTurn && multiTurn);
  assert.equal(oneTurn.horizonCalls, 1);
  assert.ok(oneTurn.netSavingsUsd < 0);
  assert.equal(oneTurn.breakEvenCalls, null);
  assert.equal(multiTurn.maxForecastTurns, MAX_FORECAST_HORIZON);
  assert.equal(multiTurn.horizonCalls, MAX_FORECAST_HORIZON);
  assert.equal(multiTurn.observedRemainingTurns, 12);
  assert.ok(multiTurn.netSavingsUsd > 0);
  assert.ok(multiTurn.breakEvenCalls !== null && multiTurn.breakEvenCalls > 1 && multiTurn.breakEvenCalls <= 4);
  assert.equal(multiTurn.uncertainty, "non_binding_forecast_separate_from_conservative_budget_admission");
  assert.ok(multiTurn.assumptions.includes("bounded_horizon_max_4_calls"));

  // Observed retries boundedly lift retryOverheadMultiplier up to 1.5x.
  const withRetries = forecastHorizon(stayWarm, synthetic, switchCold, coldNextRate, {
    remainingTurns: 4, observedCalls: 4, observedRetries: 1,
  });
  const cappedRetries = forecastHorizon(stayWarm, synthetic, switchCold, coldNextRate, {
    remainingTurns: 4, observedCalls: 2, observedRetries: 10,
  });
  assert.equal(withRetries.retryOverheadMultiplier, 1.25);
  assert.ok(withRetries.assumptions.includes("observed_retry_overhead_applied"));
  assert.equal(cappedRetries.retryOverheadMultiplier, 1.5);
  const compared = compareCalls(stayWarm, switchCold, coldNextRate, synthetic, { remainingTurns: 4 });
  assert.equal(compared.horizon.horizonCalls, 4);
});
