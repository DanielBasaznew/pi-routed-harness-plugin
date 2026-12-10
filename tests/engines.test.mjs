import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { selectEngine } from "../src/engines.ts";
import { buildRoutingContext } from "../src/routing-context.ts";
import extension from "../src/index.ts";

const economy = { provider: "fixture", id: "economy", api: "fixture" };
const frontier = { provider: "fixture", id: "frontier", api: "fixture", reasoning: true };
const prompt = (content) => ({ role: "user", content });
const operation = (id, command) => ({
  role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command } }],
});
const result = (id, isError) => ({ role: "toolResult", toolCallId: id, isError });
const context = (messages, reason = "user", previous) => buildRoutingContext({
  messages, reason, previous: previous ? { model: previous } : undefined,
}, economy, frontier);

for (const id of ["rules", "weighted"]) {
  const engine = selectEngine(id);
  const recommend = (messages, reason, previous) => engine.recommend(context(messages, reason, previous));

  test(`${id} handles simple requests, complex requests, and successful tool continuations`, () => {
    const simple = prompt("Read README.md");
    const compactPrompt = prompt([{ type: "text", text: "Refactor several modules to fix a race condition" }]);
    assert.equal(recommend([simple]).tier, "economy");
    assert.equal(recommend([compactPrompt]).tier, "frontier");
    const afterTool = recommend([simple, operation("a", "cat README.md"), result("a", false)], "continuation", economy);
    assert.equal(afterTool.tier, "economy");
    assert.equal(afterTool.evidence.tools.results, 1);
    assert.equal(afterTool.evidence.previousModel.tier, "economy");
    assert.equal(afterTool.evidence.reason, "continuation");
  });

  test(`${id} escalates test and repeated operation failures, and steps down after recovery`, () => {
    const simple = prompt("Read the test report");
    const failure = [simple, operation("a", "npm test"), result("a", true)];
    const escalated = recommend(failure, "continuation", economy);
    assert.equal(escalated.tier, "frontier");
    assert.equal(escalated.thinkingLevel, id === "rules" ? "high" : "medium");
    assert.equal(escalated.evidence.tools.failedTestCommands, 1);
    const unrelated = [...failure, operation("b", "npm test -- other"), result("b", false)];
    assert.equal(recommend(unrelated, "continuation", frontier).tier, "frontier");
    const repeated = [simple, operation("a", "cat task.txt"), result("a", true),
      operation("b", "cat task.txt"), result("b", true)];
    const repeatedAdvice = recommend(repeated, "continuation", economy);
    assert.equal(repeatedAdvice.evidence.tools.repeatedFailures, 1);
    assert.equal(repeatedAdvice.tier, "frontier");
    const recovery = recommend([...failure, operation("b", "npm test"), result("b", false)], "continuation", frontier);
    assert.equal(recovery.evidence.tools.recoveredTestCommands, 1);
    assert.equal(recovery.evidence.tools.openFailures, 0);
    assert.equal(recovery.tier, "economy");
    assert.equal(recommend([...failure, simple]).evidence.tools.openFailures, 0);
  });

  test(`${id} is deterministic with missing and ambiguous signals`, () => {
    const missing = recommend([]);
    assert.equal(missing.evidence.complexity, "unknown");
    assert.equal(missing.evidence.previousModel, null);
    assert.equal(missing.engine, id);
    assert.ok(missing.reason && missing.confidence >= 0 && missing.confidence <= 1);
    assert.deepEqual(missing, recommend([]));
    const ambiguous = [prompt("Handle this"), operation("x", "npm test | tee outcome"), result("x", true), result("orphan", true)];
    const advice = recommend(ambiguous, "continuation");
    assert.equal(advice.evidence.tools.failedTestCommands, 0);
    assert.equal(advice.evidence.tools.openFailures, 2);
    assert.deepEqual(advice, recommend(ambiguous, "continuation"));
  });
}

test("the engines can give different advice from the same input", () => {
  const input = context([prompt("Handle this")]);
  assert.equal(selectEngine("rules").recommend(input).tier, "frontier");
  assert.equal(selectEngine("weighted").recommend(input).tier, "economy");
  assert.equal(selectEngine(undefined), undefined);
  assert.throws(() => selectEngine("typo"), /must be rules or weighted/);
});

test("config swaps shadow recommendations through the same Pi extension without changing dispatch", (t) => {
  const variables = ["ROUTED_HARNESS_ENGINE", "ROUTED_HARNESS_MODEL_A", "ROUTED_HARNESS_MODEL_B",
    "ROUTED_HARNESS_TRACE", "ROUTED_HARNESS_POLICY"];
  const original = Object.fromEntries(variables.map((name) => [name, process.env[name]]));
  const directory = mkdtempSync(join(tmpdir(), "routed-engines-test-"));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
    for (const name of variables) {
      if (original[name] === undefined) delete process.env[name];
      else process.env[name] = original[name];
    }
  });
  process.env.ROUTED_HARNESS_MODEL_A = "fixture/frontier";
  process.env.ROUTED_HARNESS_MODEL_B = "fixture/economy";
  process.env.ROUTED_HARNESS_POLICY = join(directory, "policy.json");
  writeFileSync(process.env.ROUTED_HARNESS_POLICY, JSON.stringify({
    version: "0.1.0",
    models: [
      { provider: "fixture", id: "frontier", tier: "frontier" },
      { provider: "fixture", id: "economy", tier: "economy" },
    ],
    minimumTier: "economy",
    sensitive: { pathPrefixes: ["auth"], minimumTier: "frontier", minimumThinking: "medium" },
    allowModelSwitches: true,
    taskCostCeilingUsd: null,
    latencyTargetMs: null,
  }));
  for (const id of ["rules", "weighted"]) {
    const trace = join(directory, id + ".jsonl");
    process.env.ROUTED_HARNESS_ENGINE = id;
    process.env.ROUTED_HARNESS_TRACE = trace;
    const handlers = new Map();
    let probe;
    extension({
      registerCommand: () => {},
      on: (name, handler) => handlers.set(name, handler),
      registerVirtualModel: (definition) => { probe = definition; },
    });
    const registry = {
      find: (_, name) => [economy, frontier].find((model) => model.id === name),
      hasConfiguredAuth: () => true,
    };
    const routed = probe.route({ reason: "user", messages: [prompt("Read README.md")], thinkingLevel: "off" }, { modelRegistry: registry });
    assert.equal(routed.model, frontier);
    assert.equal(routed.thinkingLevel, "off");
    handlers.get("message_end")({ message: {
      role: "assistant", provider: frontier.provider, model: frontier.id,
      usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0 },
      thinkingLevel: "off", stopReason: "stop", durationMs: 1,
    } });
    const record = JSON.parse(readFileSync(trace, "utf8"));
    assert.equal(record.recommendation.engine, id);
    assert.equal(record.recommendation.tier, "economy");
    assert.equal(record.policy.recommendation.engine, id);
    assert.equal(record.policy.status, "overridden");
    assert.equal(record.policy.mode, "shadow");
    assert.equal(record.policy.dispatchReady, false);
    assert.equal(record.policy.approved.model.id, "frontier");
    assert.equal(record.policy.approved.thinkingLevel, "medium");
    assert.equal(record.effectiveThinkingLevel, "off");
    assert.deepEqual(record.dispatched, { provider: frontier.provider, id: frontier.id });
  }
});
