import assert from "node:assert/strict";
import test from "node:test";
import { selectEngine } from "../src/engines.ts";
import { evaluatePolicy, parsePolicy } from "../src/policy.ts";
import { compareCalls, estimateCall, projectPrefix, TaskBudget } from "../src/cost.ts";

const economy = { provider: "test", id: "economy", tier: "economy" };
const frontier = { provider: "test", id: "frontier", tier: "frontier" };
const config = {
  version: "0.1.0",
  models: [economy, frontier],
  minimumTier: "economy",
  sensitive: { pathPrefixes: ["payments", "auth"], minimumTier: "frontier", minimumThinking: "medium" },
  allowModelSwitches: true,
  taskCostCeilingUsd: null,
  latencyTargetMs: null,
};
const tools = { results: 0, openFailures: 0, failedTestCommands: 0, repeatedFailures: 0, recoveredTestCommands: 0 };
const context = { reason: "user", complexity: "simple", previousModel: null, tools };
const advice = selectEngine("rules").recommend(context);
const availableModels = [
  { ...economy, thinkingLevels: ["off", "low"] },
  { ...frontier, thinkingLevels: ["off", "medium", "high"] },
];
const prefix = projectPrefix([{ content: "Synthetic fixture" }]);
function quote(model) {
  const rate = model.id === "economy" ? 1 : 4;
  const key = `test/${model.id}`;
  const rates = { model: key, source: "synthetic unit test", input: rate, output: rate,
    cacheRead: 0, cacheWrite: 0, cacheMode: "none", ttlMs: 0, outputTokens: 10 };
  return estimateCall({ model: key, thinking: "low" }, prefix, null, rates, 0);
}
const decide = (overrides = {}) => evaluatePolicy({
  configState: parsePolicy(config), recommendation: advice, reason: "user",
  previousModel: null, trustedPaths: ["docs/auth-notes.md"], tools, availableModels,
  assess: (model) => ({ economics: compareCalls(overrides.previousModel ? quote(overrides.previousModel) : null, quote(model)),
    budget: new TaskBudget().snapshot(null), latency: null }),
  ...overrides,
});

test("approves a supported pair from the allowlist and always disables active dispatch", () => {
  const decision = decide();
  assert.equal(decision.status, "approved");
  assert.deepEqual(decision.approved, { model: economy, thinkingLevel: "low" });
  assert.equal(decision.recommendation, advice);
  assert.equal(decision.dispatchReady, false);
  assert.equal(decision.evidence.preDispatch[0].assessment.budget.unknownCalls, 0);
});

test("enforces the same sensitive floors for both engines and ignores engine-supplied scope", () => {
  for (const id of ["rules", "weighted"]) {
    const recommendation = selectEngine(id).recommend(context);
    for (const trustedPaths of [["docs/readme.md", "AUTH/session.ts"], null, ["docs/../payments/card.ts"], []]) {
      const decision = decide({ recommendation, trustedPaths });
      assert.equal(decision.status, "overridden");
      assert.deepEqual(decision.approved, { model: frontier, thinkingLevel: "medium" });
      assert.equal(decision.recommendation, recommendation);
      assert.equal(decision.evidence.minimumTier, "frontier");
    }
  }
  assert.equal(decide({ trustedPaths: ["payments-guide/index.md"] }).evidence.scope, "ordinary");
});

test("applies global floors and does not accept virtual or unlisted capability through availability", () => {
  const stranger = { ...frontier, id: "outside-allowlist", thinkingLevels: ["high"] };
  const global = parsePolicy({ ...config, minimumTier: "frontier" });
  assert.equal(decide({ configState: global }).approved.model.id, "frontier");
  const blocked = decide({ configState: global, availableModels: [availableModels[0], stranger] });
  assert.equal(blocked.status, "blocked");
  assert.ok(blocked.rules.includes("no_eligible_model"));
  assert.equal(blocked.approved, null);
});

test("uses supported effort and blocks when no allowed model can meet the effort floor", () => {
  const unsupported = decide({ recommendation: { ...advice, thinkingLevel: "high" } });
  assert.equal(unsupported.status, "overridden");
  assert.equal(unsupported.approved.thinkingLevel, "low");
  const blocked = decide({ trustedPaths: ["auth/index.ts"],
    availableModels: [availableModels[0], { ...frontier, thinkingLevels: ["off", "low"] }] });
  assert.equal(blocked.status, "blocked");
  assert.ok(blocked.rules.includes("no_eligible_model"));
});

test("forces escalation after failing tests or repeated failures and requires observed recovery for a downgrade", () => {
  for (const signal of ["failedTestCommands", "repeatedFailures"]) {
    const escalation = decide({ reason: "continuation", previousModel: economy,
      tools: { ...tools, results: 2, openFailures: 1, [signal]: 1 } });
    assert.equal(escalation.approved.model.id, "frontier");
    assert.ok(escalation.rules.includes("failure_escalation"));
  }
  const continuation = { reason: "continuation", previousModel: frontier };
  assert.equal(decide(continuation).approved.model.id, "frontier");
  const recovery = { ...continuation, tools: { ...tools, results: 2, recoveredTestCommands: 1 } };
  assert.equal(decide(recovery).approved.model.id, "economy");
  assert.equal(decide({ ...recovery, trustedPaths: ["payments/card.ts"] }).approved.model.id, "frontier");
});

test("locks retries, direct calls and configured no-switch operations without relaxing floors", () => {
  for (const reason of ["retry", "direct", "continuation"]) {
    const configState = parsePolicy({ ...config, allowModelSwitches: reason !== "continuation" });
    const input = { reason, configState, previousModel: economy };
    assert.equal(decide(input).approved.model.id, "economy");
    const conflict = decide({ ...input, trustedPaths: ["payments"] });
    assert.equal(conflict.status, "blocked");
    assert.ok(conflict.rules.includes("conflicting_constraints"));
  }
  assert.equal(decide({ reason: "retry" }).status, "blocked");
});

test("blocks missing or invalid configuration and missing input without leaking config contents", () => {
  for (const value of [null, { ...config, version: "" }, { ...config, models: [economy, economy] },
    { ...config, latencyTargetMs: -1 }, { ...config, sensitive: { ...config.sensitive, pathPrefixes: ["../auth"] } },
    { ...config, sensitive: { pathPrefixes: ["auth"], minimumThinking: "medium" } }]) {
    const invalid = decide({ configState: parsePolicy(value) });
    assert.equal(invalid.status, "blocked");
    assert.deepEqual(invalid.rules, ["policy_invalid"]);
  }
  assert.deepEqual(decide({ configState: { error: "policy_missing" } }).rules, ["policy_missing"]);
  assert.deepEqual(decide({ recommendation: null }).rules, ["invalid_input"]);
  assert.deepEqual(decide({ tools: { ...tools, results: -1 } }).rules, ["invalid_input"]);
  assert.deepEqual(decide({ availableModels: [] }).rules.slice(-1), ["no_eligible_model"]);
});

test("policy defers initial pre-edit reproduction on ordinary scope, keeps sensitive floor, and escalates post-edit/regression", () => {
  const preEdit = decide({
    reason: "continuation",
    previousModel: economy,
    tools: { ...tools, results: 1, preEditReproductionFailures: 1, workspaceRevision: 0 },
  });
  assert.equal(preEdit.approved.model.id, "economy");
  assert.ok(preEdit.rules.includes("pre_edit_reproduction_deferred"));
  assert.ok(!preEdit.rules.includes("failure_escalation"));

  // Sensitive floor must override even an initial pre-edit reproduction failure.
  const sensitivePreEdit = decide({
    reason: "continuation",
    previousModel: economy,
    trustedPaths: ["payments/card.ts"],
    tools: { ...tools, results: 1, preEditReproductionFailures: 1, workspaceRevision: 0 },
  });
  assert.equal(sensitivePreEdit.approved.model.id, "frontier");
  assert.ok(sensitivePreEdit.rules.includes("sensitive_floor"));

  // Environment failures do not escalate to frontier.
  const envOnly = decide({
    reason: "continuation",
    previousModel: economy,
    tools: { ...tools, results: 1, environmentFailures: 1 },
  });
  assert.equal(envOnly.approved.model.id, "economy");
  assert.ok(envOnly.rules.includes("environment_failure_observed"));

  // Unresolved pre-edit failure prevents premature recovery downgrade on frontier.
  const partialFrontier = decide({
    reason: "continuation",
    previousModel: frontier,
    tools: { ...tools, results: 2, recoveredTestCommands: 1, preEditReproductionFailures: 1 },
  });
  assert.equal(partialFrontier.approved.model.id, "frontier");
  assert.ok(partialFrontier.rules.includes("hold_frontier_until_recovery"));

  // Regression detected escalates to frontier with failure_escalation + regression_detected rules.
  const regressed = decide({
    reason: "continuation",
    previousModel: economy,
    tools: { ...tools, results: 3, openFailures: 1, failedTestCommands: 1, regressionFailures: 1 },
  });
  assert.equal(regressed.approved.model.id, "frontier");
  assert.ok(regressed.rules.includes("failure_escalation"));
  assert.ok(regressed.rules.includes("regression_detected"));
});

test("Stage 3A: retains eligible warm effort on non-positive savings, allows positive/cold/ineligible effort reductions, and preserves escalation", () => {
  const rateCards = [
    {
      model: "test/economy", source: "synthetic test rate", billingBasis: "operator_verified_usd",
      input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0, cacheMode: "read", ttlMs: 300000,
      outputTokens: 512, upperInput: 0.3, upperOutput: 2.5,
    },
    {
      model: "test/frontier", source: "synthetic test rate", billingBasis: "operator_verified_usd",
      input: 2, output: 10, cacheRead: 0.1, cacheWrite: 5, cacheMode: "read", ttlMs: 300000,
      outputTokens: 512, upperInput: 10, upperOutput: 15,
    },
  ];
  const basePolicy = parsePolicy({
    ...config,
    taskCostCeilingUsd: 1,
    latencyTargetMs: 100,
    rateCards,
  });
  const models = [
    { ...economy, thinkingLevels: ["off", "low", "medium"] },
    { ...frontier, thinkingLevels: ["off", "low", "medium", "high"] },
  ];
  const econPrefix = projectPrefix([{ content: "w".repeat(12000) }]);
  const econRates = rateCards[0];
  const buildAssess = ({
    reusableTokens = 900,
    positiveSavingsOnLow = false,
    latencyByEffort = { low: 20, medium: 15, high: 30 },
    budgetByEffort = {},
  } = {}) => (model, thinking) => {
    const stayCache = reusableTokens > 0
      ? { target: { model: "test/economy", thinking: "medium" }, prefix: econPrefix, observedAt: 10, reusableTokens }
      : { target: { model: "test/economy", thinking: "medium" }, prefix: econPrefix, observedAt: 10, reusableTokens: 0 };
    const stay = estimateCall({ model: "test/economy", thinking: "medium" }, econPrefix, stayCache, econRates, 20);
    const targetKey = `test/${model.id}`;
    const targetRates = rateCards.find((card) => card.model === targetKey);
    const proposed = positiveSavingsOnLow && model.id === "economy" && thinking === "low"
      ? { ...estimateCall({ model: targetKey, thinking }, econPrefix, stayCache, targetRates, 20),
          cost: { input: 0.0001, output: 0.0001, cacheRead: 0, cacheWrite: 0, totalUsd: 0.0002 } }
      : estimateCall({ model: targetKey, thinking }, econPrefix, stayCache, targetRates, 20);
    const ms = Object.hasOwn(latencyByEffort, thinking) ? latencyByEffort[thinking] : 20;
    const spent = budgetByEffort[thinking] ?? 0;
    return {
      economics: compareCalls(stay, proposed, targetRates),
      budget: { ...new TaskBudget().snapshot(1), rateCardEstimatedUsd: spent, knownAccountingUsd: spent, remainingUsd: 1 - spent },
      latency: ms === null ? null : { estimatedMs: ms, samples: 1, method: "median_same_model_and_effort" },
    };
  };
  const lowRec = selectEngine("weighted").recommend({ reason: "continuation", complexity: "simple", previousModel: { ...economy }, tools });
  assert.equal(lowRec.tier, "economy");
  assert.equal(lowRec.thinkingLevel, "low");

  // 1. Warm cache + negative net savings -> retain warm (economy, medium).
  const warmNegative = evaluatePolicy({
    configState: basePolicy, recommendation: lowRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools, availableModels: models,
    assess: buildAssess({ reusableTokens: 900 }),
  });
  assert.equal(warmNegative.status, "overridden");
  assert.deepEqual(warmNegative.approved, { model: economy, thinkingLevel: "medium" });
  assert.ok(warmNegative.rules.includes("stay_cheaper_or_equal"));
  assert.ok(warmNegative.rules.includes("thinking_override"));

  // 2. Warm cache + zero net savings (netSavingsUsd === 0) -> retain warm (economy, medium).
  const zeroCard = { ...econRates, input: 0.3, cacheRead: 0.3 };
  const warmZeroPolicy = parsePolicy({ ...config, taskCostCeilingUsd: 1, latencyTargetMs: 100, rateCards: [zeroCard, rateCards[1]] });
  const warmZero = evaluatePolicy({
    configState: warmZeroPolicy, recommendation: lowRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools, availableModels: models,
    assess: (model, thinking) => {
      const stay = estimateCall({ model: "test/economy", thinking: "medium" }, econPrefix,
        { target: { model: "test/economy", thinking: "medium" }, prefix: econPrefix, observedAt: 10, reusableTokens: 900 }, zeroCard, 20);
      const proposed = estimateCall({ model: `test/${model.id}`, thinking }, econPrefix,
        { target: { model: "test/economy", thinking: "medium" }, prefix: econPrefix, observedAt: 10, reusableTokens: 900 },
        model.id === "economy" ? zeroCard : rateCards[1], 20);
      return {
        economics: compareCalls(stay, proposed, model.id === "economy" ? zeroCard : rateCards[1]),
        budget: new TaskBudget().snapshot(1),
        latency: { estimatedMs: 20, samples: 1, method: "median_same_model_and_effort" },
      };
    },
  });
  assert.equal(warmZero.approved.thinkingLevel, "medium");
  assert.ok(warmZero.rules.includes("stay_cheaper_or_equal"));

  // 3. Warm cache + positive net savings -> allow effort reduction to low.
  const warmPositive = evaluatePolicy({
    configState: basePolicy, recommendation: lowRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools, availableModels: models,
    assess: buildAssess({ reusableTokens: 900, positiveSavingsOnLow: true }),
  });
  assert.equal(warmPositive.status, "approved");
  assert.deepEqual(warmPositive.approved, { model: economy, thinkingLevel: "low" });
  assert.ok(!warmPositive.rules.includes("stay_cheaper_or_equal"));

  // 4. Cold cache (reusableTokens = 0, netSavingsUsd === 0) -> allow effort reduction to low.
  const cold = evaluatePolicy({
    configState: basePolicy, recommendation: lowRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools, availableModels: models,
    assess: buildAssess({ reusableTokens: 0 }),
  });
  assert.equal(cold.status, "approved");
  assert.deepEqual(cold.approved, { model: economy, thinkingLevel: "low" });
  assert.ok(!cold.rules.includes("stay_cheaper_or_equal"));

  // 5. Unavailable latency on warm stay (medium latency = null) -> stay ineligible, select low.
  const unavailStayLatency = evaluatePolicy({
    configState: basePolicy, recommendation: lowRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools, availableModels: models,
    assess: buildAssess({ reusableTokens: 900, latencyByEffort: { low: 20, medium: null } }),
  });
  assert.equal(unavailStayLatency.status, "approved");
  assert.deepEqual(unavailStayLatency.approved, { model: economy, thinkingLevel: "low" });
  assert.ok(!unavailStayLatency.rules.includes("stay_cheaper_or_equal"));

  // 6. Unavailable latency on proposed reduced effort when only economy candidate passes -> blocks pre_dispatch_conflict.
  const unavailTargetLatency = evaluatePolicy({
    configState: basePolicy, recommendation: lowRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools, availableModels: [models[0]],
    assess: buildAssess({ reusableTokens: 0, latencyByEffort: { low: null, medium: 15 } }),
  });
  assert.equal(unavailTargetLatency.status, "blocked");
  assert.ok(unavailTargetLatency.rules.includes("pre_dispatch_conflict"));

  // 7. Budget exceeded on warm stay effort -> stay ineligible, allow eligible low.
  const budgetIneligibleStay = evaluatePolicy({
    configState: basePolicy, recommendation: lowRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools, availableModels: models,
    assess: buildAssess({ reusableTokens: 900, budgetByEffort: { low: 0.1, medium: 0.99999 } }),
  });
  assert.deepEqual(budgetIneligibleStay.approved, { model: economy, thinkingLevel: "low" });
  assert.ok(!budgetIneligibleStay.rules.includes("stay_cheaper_or_equal"));

  // 8. Mandatory quality escalation + sensitive floor override warm economy stay.
  const postEditTools = { ...tools, results: 3, openFailures: 1, postEditRepairFailures: 1, workspaceRevision: 1 };
  const escRec = selectEngine("weighted").recommend({ reason: "continuation", complexity: "simple", previousModel: { ...economy }, tools: postEditTools });
  const escalated = evaluatePolicy({
    configState: basePolicy, recommendation: escRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools: postEditTools, availableModels: models,
    assess: buildAssess({ reusableTokens: 900 }),
  });
  assert.equal(escalated.approved.model.id, "frontier");
  assert.ok(escalated.rules.includes("failure_escalation"));

  const sensitiveEsc = evaluatePolicy({
    configState: basePolicy, recommendation: lowRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["payments/card.ts"], tools, availableModels: models,
    assess: buildAssess({ reusableTokens: 900 }),
  });
  assert.equal(sensitiveEsc.approved.model.id, "frontier");
  assert.equal(sensitiveEsc.approved.thinkingLevel, "medium");
  assert.ok(sensitiveEsc.rules.includes("sensitive_floor"));
});

test("Stage 3B: effort-specific output estimates refine savings comparisons without weakening conservative budget admission", () => {
  const rateCards = [
    {
      model: "test/economy", source: "synthetic calibrated test rate", billingBasis: "operator_verified_usd",
      input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0, cacheMode: "read", ttlMs: 300000,
      outputTokens: 512, outputTokensByThinking: { low: 200, medium: 2000 }, upperInput: 0.3, upperOutput: 10,
    },
    {
      model: "test/frontier", source: "synthetic calibrated test rate", billingBasis: "operator_verified_usd",
      input: 2, output: 10, cacheRead: 0.1, cacheWrite: 5, cacheMode: "read", ttlMs: 300000,
      outputTokens: 512, upperInput: 10, upperOutput: 15,
    },
  ];
  const parsed = parsePolicy({ ...config, taskCostCeilingUsd: 0.01, latencyTargetMs: 100, rateCards });
  assert.ok(parsed.config);
  const econPrefix = projectPrefix([{ content: "p".repeat(6000) }]); // ~2000 input tokens
  const cache = { target: { model: "test/economy", thinking: "medium" }, prefix: econPrefix, observedAt: 10, reusableTokens: 900 };
  const models = [
    { ...economy, thinkingLevels: ["off", "low", "medium"] },
    { ...frontier, thinkingLevels: ["off", "low", "medium", "high"] },
  ];
  const lowRec = selectEngine("weighted").recommend({
    reason: "continuation", complexity: "simple", scope: "ordinary", previousModel: { ...economy }, tools,
  });

  // Output savings (1800 * $2.50/1M = $0.0045) exceed cache loss (900 * $0.27/1M = $0.000243) -> allows low cleanly.
  const positiveDecision = evaluatePolicy({
    configState: parsed, recommendation: lowRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools, availableModels: models,
    assess(model, thinking) {
      const target = { model: `test/${model.id}`, thinking };
      const card = rateCards.find((c) => c.model === target.model);
      const stay = estimateCall({ model: "test/economy", thinking: "medium" }, econPrefix, cache, rateCards[0], 20);
      const proposed = estimateCall(target, econPrefix, cache, card, 20);
      return {
        economics: compareCalls(stay, proposed, card),
        budget: new TaskBudget().snapshot(0.01),
        latency: { estimatedMs: 20, samples: 1, method: "median_same_model_and_effort" },
      };
    },
  });
  assert.equal(positiveDecision.approved.thinkingLevel, "low");
  assert.ok(!positiveDecision.rules.includes("stay_cheaper_or_equal"));
  const econEval = positiveDecision.evidence.preDispatch.find((p) => p.model === "test/economy");
  assert.equal(econEval.assessment.economics.proposed.outputTokenBasis, "rate_card_thinking_level_estimate");
  assert.equal(econEval.assessment.economics.proposed.tokens.output, 200);
  assert.equal(econEval.assessment.economics.stay.tokens.output, 2000);

  // Conservative budget admission still rejects if modeled cold upper bound exceeds remaining ceiling, even with small low outputTokens.
  const tightPolicy = parsePolicy({ ...config, taskCostCeilingUsd: 0.004, latencyTargetMs: 100, rateCards });
  const tightBlocked = evaluatePolicy({
    configState: tightPolicy, recommendation: lowRec, reason: "continuation",
    previousModel: economy, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools, availableModels: [models[0]],
    assess(model, thinking) {
      const target = { model: `test/${model.id}`, thinking };
      const stay = estimateCall({ model: "test/economy", thinking: "medium" }, econPrefix, cache, rateCards[0], 20);
      const proposed = estimateCall(target, econPrefix, cache, rateCards[0], 20);
      // Expected low total cost is < $0.004, while modeledColdCostUsd uses conservative 512 * $10/1M > $0.004!
      assert.ok(proposed.cost.totalUsd < 0.004);
      assert.ok(proposed.modeledColdCostUsd > 0.004);
      return {
        economics: compareCalls(stay, proposed, rateCards[0]),
        budget: new TaskBudget().snapshot(0.004),
        latency: { estimatedMs: 20, samples: 1, method: "median_same_model_and_effort" },
      };
    },
  });
  assert.equal(tightBlocked.status, "blocked");
  assert.ok(tightBlocked.evidence.preDispatch[0].rejectedBy.includes("budget_exceeded"));
});

test("Stage 4 policy uses horizon payback when turns allow while keeping conservative budget and escalation separate", () => {
  const frontierCard = {
    model: "test/frontier", source: "synthetic", input: 10, output: 15, cacheRead: 1, cacheWrite: 12,
    cacheMode: "read", ttlMs: 300000, outputTokens: 200,
  };
  const econCard = {
    model: "test/economy", source: "synthetic", input: 2.5, output: 1, cacheRead: 0.1, cacheWrite: 0,
    cacheMode: "read", ttlMs: 300000, outputTokens: 200,
  };
  const rateCards = [econCard, frontierCard];
  const cfg = parsePolicy({
    ...config, taskCostCeilingUsd: 0.5, latencyTargetMs: 100, rateCards,
  });
  const longPrefix = projectPrefix([{ content: "h".repeat(12_000) }]);
  const warmCache = { target: { model: "test/frontier", thinking: "medium" }, prefix: longPrefix, observedAt: 10, reusableTokens: 4000 };
  const econRec = { tier: "economy", thinkingLevel: "low", engine: "weighted", reason: "routine", factors: [] };
  const evalWithTurns = (remainingTurns) => evaluatePolicy({
    configState: cfg, recommendation: econRec, reason: "continuation",
    previousModel: frontier, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"],
    tools: { ...tools, recoveredTestCommands: 1 },
    availableModels,
    assess(model, thinking) {
      const target = { model: `test/${model.id}`, thinking };
      const card = rateCards.find((r) => r.model === target.model);
      const stay = estimateCall({ model: "test/frontier", thinking: "medium" }, longPrefix, warmCache, frontierCard, 20);
      const proposed = estimateCall(target, longPrefix, warmCache, card, 20);
      return {
        economics: compareCalls(stay, proposed, card, frontierCard, { remainingTurns }),
        budget: new TaskBudget().snapshot(0.5),
        latency: { estimatedMs: 20, samples: 1, method: "median_same_model_and_effort" },
      };
    },
  });

  // 1-step horizon: cold switch into high cold input ($2.5/M) loses to warm frontier ($1/M cacheRead) -> stay.
  const oneLeft = evalWithTurns(1);
  assert.equal(oneLeft.approved.model.id, "frontier");
  assert.ok(oneLeft.rules.includes("stay_cheaper_or_equal"));

  // 4-step horizon: amortizes cold prefix over warm economy follow-ups -> switches to economy.
  const fourLeft = evalWithTurns(4);
  assert.equal(fourLeft.approved.model.id, "economy");
  assert.ok(fourLeft.rules.includes("switch_expected_savings"));

  // Hard conservative 1-step budget still blocks even when horizon net savings is positive.
  const lowBudgetCfg = parsePolicy({ ...config, taskCostCeilingUsd: 0.008, latencyTargetMs: 100, rateCards });
  const budgetBlocked = evaluatePolicy({
    configState: lowBudgetCfg, recommendation: econRec, reason: "continuation",
    previousModel: frontier, previousThinkingLevel: "medium",
    trustedPaths: ["app/index.js"], tools, availableModels,
    assess(model, thinking) {
      const target = { model: `test/${model.id}`, thinking };
      const card = rateCards.find((r) => r.model === target.model);
      const stay = estimateCall({ model: "test/frontier", thinking: "medium" }, longPrefix, warmCache, frontierCard, 20);
      const proposed = estimateCall(target, longPrefix, warmCache, card, 20);
      return {
        economics: compareCalls(stay, proposed, card, frontierCard, { remainingTurns: 4 }),
        budget: new TaskBudget().snapshot(0.008),
        latency: { estimatedMs: 20, samples: 1, method: "median_same_model_and_effort" },
      };
    },
  });
  assert.equal(budgetBlocked.status, "blocked");
  assert.ok(budgetBlocked.evidence.preDispatch.every((p) => p.rejectedBy.includes("budget_exceeded")));
});
