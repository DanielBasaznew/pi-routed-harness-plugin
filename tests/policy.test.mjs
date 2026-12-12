import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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


test("warm effort is kept unless lowering it saves money", () => {
  const recommendation = { ...advice, tier: "frontier", thinkingLevel: "low" };
  const warmConfig = structuredClone(config);
  const models = [economy, { ...frontier }].map((model) => ({ ...model, thinkingLevels: ["low", "medium"] }));
  const run = (lowUsd) => decide({
    configState: parsePolicy(warmConfig), recommendation, trustedPaths: ["docs/readme.md"], availableModels: models,
    previousModel: frontier, previousThinkingLevel: "medium",
    assess: (model, thinking) => {
      const cost = (totalUsd, cacheRead) => ({ tokens: { input: 100, cacheRead, cacheWrite: 0, output: 10 }, cost: { totalUsd } });
      const stay = cost(0.002, 900);
      const proposed = model.id === "frontier" && thinking === "low" ? cost(lowUsd, 0) : stay;
      return { economics: { stay, proposed, lostReadTokens: 0, cacheLossUsd: 0, netSavingsUsd: 0.002 - proposed.cost.totalUsd },
        budget: new TaskBudget().snapshot(null), latency: null };
    },
  });
  const dearer = run(0.01);
  assert.equal(dearer.approved.thinkingLevel, "medium");
  assert.ok(dearer.rules.includes("stay_cheaper_or_equal"));
  assert.equal(run(0.0005).approved.thinkingLevel, "low");
});

// The decision recorded as e848ea5b (traces/best-after-fix/nesquena__hermes-webui-330_interface.jsonl): 6,558 cached Gemini tokens were
// given up, staying was estimated at $0.00189724 and switching at $0.02341.
const recorded = (() => {
  const policy = JSON.parse(readFileSync(new URL("../benchmark-practice-policy.json", import.meta.url), "utf8"));
  const [gemini, sol] = ["economy", "frontier"].map((tier) => policy.models.find((model) => model.tier === tier));
  const cards = new Map(policy.rateCards.map((card) => [card.model, card]));
  const price = (model, input, cacheRead, output) => {
    const card = cards.get(`${model.provider}/${model.id}`);
    return { target: { model: card.model, thinking: "low" }, tokens: { input, cacheRead, cacheWrite: 0, output }, cacheCandidateTokens: cacheRead,
      cost: { totalUsd: (input * card.input + cacheRead * card.cacheRead + output * card.output) / 1e6 }, modeledColdCostUsd: 0.05 };
  };
  const stay = price(gemini, 4310, 6558, 163);
  const decideRecorded = (over = {}) => evaluatePolicy({
    configState: parsePolicy(policy), reason: "continuation", previousModel: gemini, previousThinkingLevel: "low", trustedPaths: null,
    recommendation: { ...advice, tier: "frontier", thinkingLevel: "medium" }, tools: { ...tools, openFailures: 1 },
    observedScope: { classification: "unknown", observedActions: 3, opaqueActions: 1 }, frontierEscalated: false,
    availableModels: [gemini, sol].map((model) => ({ ...model, thinkingLevels: ["low", "medium", "high"] })),
    enforce: { journalEnabled: true, boundedTransport: true, referenceCoding: true, codingTask: true },
    assess: (model) => {
      const proposed = model.id === gemini.id ? stay : price(sol, 10890, 0, 163);
      const net = stay.cost.totalUsd - proposed.cost.totalUsd;
      return { economics: { stay, proposed, netSavingsUsd: net, horizon: { netSavingsUsd: net } },
        budget: new TaskBudget().snapshot(8.5, true), latency: { estimatedMs: 10, samples: 1 }, compatibility: { compatible: true } };
    }, ...over });
  return { gemini, sol, stay, price, decide: decideRecorded };
})();

test("recorded switch e848ea5b: a safety floor overrides a switch that costs twelve times more", () => {
  assert.equal(recorded.stay.cost.totalUsd.toFixed(8), "0.00189724");
  assert.equal(recorded.price(recorded.sol, 10890, 0, 163).cost.totalUsd.toFixed(8), "0.02341000");
  const decision = recorded.decide();
  assert.equal(decision.approved.model.id, recorded.sol.id);
  assert.equal(decision.approved.thinkingLevel, "medium");
  assert.ok(decision.rules.includes("unknown_scope_sensitive_floor") && decision.rules.includes("switch_required_by_constraints"));
  // The engine cannot argue the floor down, and cheaper economics cannot either.
  const cheap = recorded.decide({ recommendation: { ...advice, tier: "economy", thinkingLevel: "low" } });
  assert.equal(cheap.approved.model.id, recorded.sol.id);
  assert.ok(cheap.rules.includes("tier_override"));
});

test("with no floor in force the same prices keep the cheap model, unless the engine asks for more quality", () => {
  const ordinary = { observedScope: { classification: "ordinary", observedActions: 3, opaqueActions: 0 }, tools };
  const stays = recorded.decide({ ...ordinary, recommendation: { ...advice, tier: "economy", thinkingLevel: "low" } });
  assert.equal(stays.approved.model.id, recorded.gemini.id);
  assert.equal(stays.evidence.minimumTier, "economy");
  const raised = recorded.decide(ordinary);
  assert.equal(raised.approved.model.id, recorded.sol.id);
  assert.ok(raised.rules.includes("switch_quality_upgrade"), "an upgrade is never cancelled by cost");
});

test("step-down needs all three: a released hold, no floor, and positive savings", () => {
  const { gemini, sol, price } = recorded;
  const down = (over, warm) => recorded.decide({ previousModel: sol, previousThinkingLevel: "medium", frontierEscalated: true,
    observedScope: { classification: "ordinary", observedActions: 3, opaqueActions: 0 },
    recommendation: { ...advice, tier: "economy", thinkingLevel: "low" }, tools: { ...tools, recoveredTestCommands: 1 },
    assess: (model) => {
      const stay = warm ? price(sol, 100, 10000, 10) : price(sol, 10000, 0, 100);
      const proposed = model.id === sol.id ? stay : price(gemini, 10100, 0, 100);
      const net = stay.cost.totalUsd - proposed.cost.totalUsd;
      return { economics: { stay, proposed, netSavingsUsd: net, horizon: { netSavingsUsd: net } },
        budget: new TaskBudget().snapshot(8.5, true), latency: { estimatedMs: 10, samples: 1 }, compatibility: { compatible: true } };
    }, ...over });
  const allowed = down({}, false);
  assert.equal(allowed.approved.model.id, gemini.id);
  assert.ok(allowed.rules.includes("recovery_observed") && allowed.rules.includes("switch_expected_savings"));
  const held = down({ tools }, false);
  assert.equal(held.approved.model.id, sol.id);
  assert.ok(held.rules.includes("hold_frontier_until_recovery"));
  const floored = down({ observedScope: { classification: "sensitive", observedActions: 3, opaqueActions: 0 } }, false);
  assert.equal(floored.approved.model.id, sol.id);
  assert.ok(floored.rules.includes("sensitive_floor"));
  const warm = down({}, true);
  assert.equal(warm.approved.model.id, sol.id, "a warm cache makes staying cheaper");
  assert.ok(warm.rules.includes("stay_cheaper_or_equal"));
});

test("an operator pin replaces routing but not the floors or the ceiling", () => {
  const { gemini, sol } = recorded;
  const pinned = recorded.decide({ operatorPin: { model: sol, thinkingLevel: "medium" }, reason: "retry",
    observedScope: { classification: "ordinary", observedActions: 1, opaqueActions: 0 }, tools });
  assert.deepEqual([pinned.approved.model.id, pinned.approved.thinkingLevel], [sol.id, "medium"]);
  assert.ok(pinned.rules.includes("operator_model_pin") && pinned.rules.includes("switch_operator_pin"));
  assert.equal(recorded.decide({ operatorPin: { model: gemini, thinkingLevel: "medium" } }).status, "blocked", "an economy pin cannot pass a protected floor");
  const broke = recorded.decide({ operatorPin: { model: sol, thinkingLevel: "medium" }, assess: () => ({
    economics: { stay: null, proposed: { ...recorded.stay, modeledColdCostUsd: 99 }, netSavingsUsd: 0 }, budget: new TaskBudget().snapshot(8.5, true), latency: null }) });
  assert.equal(broke.status, "blocked");
  assert.ok(broke.evidence.preDispatch[0].rejectedBy.includes("budget_exceeded"));
});
