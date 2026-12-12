import assert from "node:assert/strict";
import test from "node:test";
import { selectEngine } from "../src/engines.ts";
import { buildRoutingContext } from "../src/routing-context.ts";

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
  assert.throws(() => selectEngine("typo"), /must be rules, weighted, or jev/);
});


for (const id of ["rules", "weighted"]) {
  const engine = selectEngine(id);
  const rec = (messages, previous = economy) =>
    engine.recommend(buildRoutingContext({ messages, reason: "continuation", previous: { model: previous } }, economy, frontier));

}

// ---- Repair-attempt progress tracking -------------------------------------------------------------------------------
const testCall = (id) => ({ role: "assistant", content: [{ type: "toolCall", id, name: "task_test", arguments: { name: "unit" } }] });
const failedRun = (id, phase, workspaceRevision, failureFingerprint, failedTests) => ({ role: "toolResult", toolCallId: id,
  toolName: "task_test", isError: true,
  details: { outcome: { category: "execution_failed", tool: "task_test", executed: true, phase, workspaceRevision, failureFingerprint, failedTests } } });
const runs = (...list) => context([prompt("Fix the scheduler"),
  ...list.flatMap(([phase, rev, fingerprint, tests], i) => [testCall(`t${i}`), failedRun(`t${i}`, phase, rev, fingerprint, tests)])],
  "continuation", economy);
const baseline = ["pre_edit_reproduction", 0, "base", ["a", "b", "c"]];
const repeated = (ctx) => [ctx.tools.repeatedFailures, ctx.tools.repeatedFailuresWithoutProgress];

test("repeating the pre-edit reproduction is a baseline, never a failed repair attempt", () => {
  const ctx = runs(baseline, baseline, baseline);
  assert.deepEqual(repeated(ctx), [0, 0]);
  assert.equal(ctx.tools.failedTestCommands, 0);
  assert.equal(ctx.tools.preEditReproductionFailures, 1);
});

test("the first failed repair after reproduction escalates as a failure but not as a repeat (smoke call 8)", () => {
  const ctx = runs(baseline, ["post_edit_repair_failure", 2, "one-left", ["c"]]);
  assert.equal(ctx.tools.postEditRepairFailures, 1);
  assert.deepEqual(repeated(ctx), [0, 0]);
  for (const id of ["rules", "weighted"]) assert.equal(selectEngine(id).recommend(ctx).tier, "frontier", `${id} still escalates`);
  assert.doesNotMatch(selectEngine("weighted").recommend(ctx).reason, /without progress/);
});

test("repair attempts without progress count as repeated: unchanged, different failures, or more failures", () => {
  for (const second of [
    ["repeated_no_progress", 3, "one-left", ["c"]],
    ["post_edit_repair_failure", 3, "changed-message", ["c"]],
    ["post_edit_repair_failure", 3, "other", ["b"]],
    ["newly_introduced_regression", 3, "worse", ["c", "a"]],
  ]) {
    const ctx = runs(baseline, ["post_edit_repair_failure", 2, "one-left", ["c"]], second);
    assert.equal(ctx.tools.repeatedFailures, 1, second[2]);
  }
});

test("a repair that fixes some failing tests restarts the count; unknown or truncated test lists cannot show progress", () => {
  const improving = runs(baseline, ["post_edit_repair_failure", 2, "two", ["b", "c"]], ["post_edit_repair_failure", 3, "one", ["c"]]);
  assert.deepEqual(repeated(improving), [0, 0]);
  assert.equal(improving.tools.postEditRepairFailures, 1, "the open failure still escalates");
  const thenStuck = runs(baseline, ["post_edit_repair_failure", 2, "two", ["b", "c"]], ["post_edit_repair_failure", 3, "one", ["c"]],
    ["repeated_no_progress", 4, "one", ["c"]]);
  assert.equal(thenStuck.tools.repeatedFailures, 1);
  assert.equal(runs(["post_edit_repair_failure", 1, "x", []], ["post_edit_repair_failure", 2, "y", []]).tools.repeatedFailures, 1);
  const names = Array.from({ length: 64 }, (_, i) => `t${i}`);
  assert.equal(runs(["post_edit_repair_failure", 1, "x", names], ["post_edit_repair_failure", 2, "y", names.slice(1)]).tools.repeatedFailures, 1);
});

test("without a trusted phase the inferred first repair is not a repeat of the baseline", () => {
  const ctx = runs([undefined, 0, "same", ["a"]], [undefined, 1, "same", ["a"]]);
  assert.equal(ctx.tools.postEditRepairFailures, 1);
  assert.deepEqual(repeated(ctx), [0, 0]);
  assert.equal(runs([undefined, 0, "same", ["a"]], [undefined, 1, "same", ["a"]], [undefined, 2, "same", ["a"]]).tools.repeatedFailuresWithoutProgress, 1);
});

// ---- Suspected complexity and stepped escalation -------------------------------------------------------------------
const ordinaryContext = (text, messages = []) => buildRoutingContext({ reason: messages.length ? "continuation" : "user",
  previous: messages.length ? { model: economy } : undefined, messages: [prompt(text), ...messages] }, economy, frontier, false, undefined, "ordinary");

test("topic words alone do not make reading, describing or routine test work complex", () => {
  for (const text of ["Summarize the architecture of this service", "Explain the migration guide in docs/",
    "List files that mention concurrency", "Document the architecture in the handbook", "Add a regression test for parse()"]) {
    const ctx = ordinaryContext(text);
    assert.notEqual(ctx.complexity, "complex", text);
    assert.equal(ctx.complexitySignals, undefined);
    for (const id of ["rules", "weighted"]) assert.equal(selectEngine(id).recommend(ctx).tier, "economy", `${id}: ${text}`);
  }
});

test("requests to change or diagnose complex behavior still start on the frontier tier, and say why", () => {
  for (const [text, signal] of [["Fix the race condition in queue.mjs", "race condition"], ["Find the root cause of the deadlock", "deadlock"],
    ["Summarize the architecture and refactor the store", "architecture"], ["Fix the regression and add a regression test", "regression"]]) {
    const ctx = ordinaryContext(text);
    assert.ok(ctx.complexitySignals?.includes(signal), text);
    for (const id of ["rules", "weighted"]) assert.equal(selectEngine(id).recommend(ctx).tier, "frontier", `${id}: ${text}`);
  }
});

test("request text cannot lower the tier below what failures demand", () => {
  const ctx = ordinaryContext("Summarize the architecture", [testCall("t0"), failedRun("t0", "post_edit_repair_failure", 1, "x", ["a"])]);
  for (const id of ["rules", "weighted"]) assert.equal(selectEngine(id).recommend(ctx).tier, "frontier");
});

test("a failed repair raises the model first; effort rises only when that was not enough", () => {
  const first = ["post_edit_repair_failure", 2, "one", ["c"]];
  const steps = (text, ...list) => ordinaryContext(text, list.flatMap(([phase, rev, fp, tests], i) => [testCall(`t${i}`), failedRun(`t${i}`, phase, rev, fp, tests)]));
  for (const id of ["rules", "weighted"]) {
    const advise = (...args) => { const { tier, thinkingLevel } = selectEngine(id).recommend(steps(...args)); return [tier, thinkingLevel]; };
    assert.deepEqual(advise("Fix the scheduler", baseline, first), ["frontier", "medium"], id);
    assert.deepEqual(advise("Fix the scheduler", baseline, first, ["repeated_no_progress", 3, "one", ["c"]]), ["frontier", "high"], id);
    assert.deepEqual(advise("Fix the scheduler", baseline, ["newly_introduced_regression", 2, "r", ["z"]]), ["frontier", "high"], id);
    assert.deepEqual(advise("Fix the race condition", baseline, first), ["frontier", "high"], id);
  }
  const unknownScope = runs(baseline, first);
  assert.equal(selectEngine("rules").recommend(unknownScope).thinkingLevel, "high", "unverified scope keeps the higher effort");
});
