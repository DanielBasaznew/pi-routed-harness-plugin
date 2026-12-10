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
