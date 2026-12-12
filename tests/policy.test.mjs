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
