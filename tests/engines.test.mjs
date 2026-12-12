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
  assert.throws(() => selectEngine("typo"), /must be rules, weighted, or jev/);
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

const taskTestCall = (id, name = "unit") => ({
  role: "assistant", content: [{ type: "toolCall", id, name: "task_test", arguments: { name } }],
});
const taskTestResult = (id, isError, outcome) => ({
  role: "toolResult", toolName: "task_test", toolCallId: id, isError,
  ...(outcome ? { details: { outcome } } : {}),
});
const taskPatchCall = (id) => ({
  role: "assistant", content: [{ type: "toolCall", id, name: "task_patch", arguments: { changes: [{ path: "a.js", oldText: "1", newText: "2" }] } }],
});
const taskPatchResult = (id, rev) => ({
  role: "toolResult", toolName: "task_patch", toolCallId: id, isError: false,
  details: { outcome: { category: "passed", tool: "task_patch", executed: true, workspaceRevision: rev } },
});

for (const id of ["rules", "weighted"]) {
  const engine = selectEngine(id);
  const rec = (messages, previous = economy) =>
    engine.recommend(buildRoutingContext({ messages, reason: "continuation", previous: { model: previous } }, economy, frontier));

  test(`${id} distinguishes pre-edit reproduction, post-edit, repeat, regression, env failure and partial pass`, () => {
    const unknownPrompt = prompt("Inspect files under app/ and fix unit failures.");

    // Initial pre-edit reproduction at revision 0 keeps economy tier.
    const reproMsgs = [
      unknownPrompt,
      taskTestCall("t1", "unit"),
      taskTestResult("t1", true, {
        category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1,
        workspaceRevision: 0, failureFingerprint: "fp1", phase: "pre_edit_reproduction",
      }),
    ];
    const reproAdvice = rec(reproMsgs, economy);
    assert.equal(reproAdvice.tier, "economy");
    assert.equal(reproAdvice.evidence.tools.preEditReproductionFailures, 1);
    assert.equal(reproAdvice.evidence.tools.failedTestCommands, 0);

    // Unrelated passing test does NOT clear unresolved pre-edit failure or falsely recover.
    const unrelatedPass = [
      ...reproMsgs,
      taskTestCall("t2", "smoke"),
      taskTestResult("t2", false, { category: "passed", tool: "task_test", executed: true, testName: "smoke", exitCode: 0, workspaceRevision: 0 }),
    ];
    const afterSmoke = rec(unrelatedPass, economy);
    assert.equal(afterSmoke.evidence.tools.preEditReproductionFailures, 1);
    assert.equal(afterSmoke.evidence.tools.recoveredTestCommands, 0);

    // Repeating same test at same revision triggers repeated_no_progress -> frontier.
    const repeatedNoProgress = [
      ...reproMsgs,
      taskTestCall("t3", "unit"),
      taskTestResult("t3", true, {
        category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1,
        workspaceRevision: 0, failureFingerprint: "fp1", phase: "repeated_no_progress",
      }),
    ];
    const repeatAdvice = rec(repeatedNoProgress, economy);
    assert.equal(repeatAdvice.tier, "frontier");
    assert.equal(repeatAdvice.evidence.tools.repeatedFailuresWithoutProgress, 1);

    // Post-edit repair failure after real workspace edit escalates to frontier.
    const postEditMsgs = [
      ...reproMsgs,
      taskPatchCall("p1"),
      taskPatchResult("p1", 1),
      taskTestCall("t4", "unit"),
      taskTestResult("t4", true, {
        category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1,
        workspaceRevision: 1, failureFingerprint: "fp2", phase: "post_edit_repair_failure",
      }),
    ];
    const postEditAdvice = rec(postEditMsgs, economy);
    assert.equal(postEditAdvice.tier, "frontier");
    assert.equal(postEditAdvice.evidence.tools.postEditRepairFailures, 1);
    assert.equal(postEditAdvice.evidence.tools.workspaceRevision, 1);

    // Newly introduced regression escalates with high thinking level.
    const regressionMsgs = [
      ...unrelatedPass,
      taskPatchCall("p2"),
      taskPatchResult("p2", 1),
      taskTestCall("t5", "smoke"),
      taskTestResult("t5", true, {
        category: "execution_failed", tool: "task_test", executed: true, testName: "smoke", exitCode: 1,
        workspaceRevision: 1, failureFingerprint: "fp3", phase: "newly_introduced_regression",
      }),
    ];
    const regressionAdvice = rec(regressionMsgs, economy);
    assert.equal(regressionAdvice.tier, "frontier");
    assert.equal(regressionAdvice.thinkingLevel, "high");
    assert.equal(regressionAdvice.evidence.tools.regressionFailures, 1);

    // Passing smoke while unit stays open does NOT clear unresolved failures or recover.
    const partialRecovery = [
      ...regressionMsgs,
      taskTestCall("t6", "smoke"),
      taskTestResult("t6", false, { category: "passed", tool: "task_test", executed: true, testName: "smoke", exitCode: 0, workspaceRevision: 1 }),
    ];
    const partialAdvice = rec(partialRecovery, frontier);
    assert.equal(partialAdvice.evidence.tools.recoveredTestCommands, 0);
    assert.equal(partialAdvice.evidence.tools.preEditReproductionFailures, 1);

    // Genuine recovery occurs once unit also passes.
    const fullRecovery = [
      ...partialRecovery,
      taskTestCall("t7", "unit"),
      taskTestResult("t7", false, { category: "passed", tool: "task_test", executed: true, testName: "unit", exitCode: 0, workspaceRevision: 1 }),
    ];
    const recoveredAdvice = rec(fullRecovery, frontier);
    assert.equal(recoveredAdvice.tier, "economy");
    assert.equal(recoveredAdvice.evidence.tools.preEditReproductionFailures, 0);
    assert.equal(recoveredAdvice.evidence.tools.openFailures, 0);
    assert.ok(recoveredAdvice.evidence.tools.recoveredTestCommands >= 1);

    // Environment runtime_limit failure stays on economy without inflating openFailures.
    const envMsgs = [
      unknownPrompt,
      taskTestCall("e1", "unit"),
      taskTestResult("e1", true, {
        category: "runtime_limit", tool: "task_test", executed: false, testName: "unit", exitCode: null,
        workspaceRevision: 0, phase: "environment_failure",
      }),
    ];
    const envAdvice = rec(envMsgs, economy);
    assert.equal(envAdvice.tier, "economy");
    assert.equal(envAdvice.evidence.tools.environmentFailures, 1);
    assert.equal(envAdvice.evidence.tools.openFailures, 0);
  });

  test(`${id} Stage 3B defaults verified ordinary routine work to economy@low without misclassifying complexity`, () => {
    const routinePrompt = prompt("Inspect the files under app/ and tests/, fix the bugs, and verify with task_test.");
    const ordinaryCtx = buildRoutingContext(
      { messages: [routinePrompt], reason: "user" }, economy, frontier, false, 0, "ordinary",
    );
    assert.equal(ordinaryCtx.complexity, "unknown");
    assert.equal(ordinaryCtx.scope, "ordinary");
    const ordinaryAdvice = engine.recommend(ordinaryCtx);
    assert.equal(ordinaryAdvice.tier, "economy");
    assert.equal(ordinaryAdvice.thinkingLevel, "low");

    // Continuation after ordinary reads and initial pre-edit reproduction failure stay economy@low.
    const afterRepro = buildRoutingContext({
      reason: "continuation",
      previous: { model: economy },
      messages: [
        routinePrompt,
        taskTestCall("t0", "unit"),
        taskTestResult("t0", true, {
          category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1,
          workspaceRevision: 0, failureFingerprint: "fp0", phase: "pre_edit_reproduction",
        }),
      ],
    }, economy, frontier, false, 0, "ordinary");
    const reproAdvice = engine.recommend(afterRepro);
    assert.equal(reproAdvice.tier, "economy");
    assert.equal(reproAdvice.thinkingLevel, "low");

    // Complex prompt keeps frontier@medium even with verified ordinary scope.
    const complexOrdinary = buildRoutingContext({
      reason: "user",
      messages: [prompt("Refactor multiple files to fix the race condition.")],
    }, economy, frontier, false, 0, "ordinary");
    assert.equal(complexOrdinary.complexity, "complex");
    const complexAdvice = engine.recommend(complexOrdinary);
    assert.equal(complexAdvice.tier, "frontier");
    assert.equal(complexAdvice.thinkingLevel, "medium");

    // Unverified unknown scope retains prior behavior (rules -> frontier@medium, weighted -> economy@medium).
    const unknownOrdinaryPrompt = buildRoutingContext(
      { messages: [routinePrompt], reason: "user" }, economy, frontier, false, 0, "unknown",
    );
    const unknownAdvice = engine.recommend(unknownOrdinaryPrompt);
    assert.equal(unknownAdvice.tier, id === "rules" ? "frontier" : "economy");
    assert.equal(unknownAdvice.thinkingLevel, "medium");

    // Post-edit failure escalates to frontier@medium despite verified ordinary scope.
    const postEditCtx = buildRoutingContext({
      reason: "continuation",
      previous: { model: economy },
      messages: [
        routinePrompt,
        { role: "assistant", content: [{ type: "toolCall", id: "p1", name: "task_patch", arguments: { changes: [] } }] },
        { role: "toolResult", toolCallId: "p1", isError: false, details: { outcome: { category: "passed", tool: "task_patch", executed: true, workspaceRevision: 1 } } },
        taskTestCall("t1", "unit"),
        taskTestResult("t1", true, {
          category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1,
          workspaceRevision: 1, failureFingerprint: "fp1", phase: "post_edit_repair_failure",
        }),
      ],
    }, economy, frontier, false, 1, "ordinary");
    const escalatedAdvice = engine.recommend(postEditCtx);
    assert.equal(escalatedAdvice.tier, "frontier");
    assert.equal(escalatedAdvice.thinkingLevel, "medium");
  });

  test(`${id} classifies observable work types without speculative routing or trusting prompt security keywords`, () => {
    // 1. Routine exploration & info extraction (user prompt and continuation read turns).
    const extractCtx = buildRoutingContext(
      { messages: [prompt("Extract the interval merge callers in app/merge.py")], reason: "user" },
      economy, frontier, false, 0, "ordinary",
    );
    assert.equal(extractCtx.workType, "routine_exploration");
    const extractAdvice = engine.recommend(extractCtx);
    assert.equal(extractAdvice.tier, "economy");
    assert.equal(extractAdvice.thinkingLevel, "low");

    const exploreContinuation = buildRoutingContext({
      reason: "continuation",
      previous: { model: frontier },
      messages: [
        prompt("Handle this task"),
        { role: "assistant", content: [{ type: "toolCall", id: "r1", name: "task_read", arguments: { path: "app/merge.py" } }] },
        { role: "toolResult", toolName: "task_read", toolCallId: "r1", isError: false, details: { outcome: { category: "passed", tool: "task_read", executed: true } } },
      ],
    }, economy, frontier, true, 0, "ordinary");
    assert.equal(exploreContinuation.workType, "routine_exploration");
    assert.equal(exploreContinuation.diagnostics.latestAction, "explore");
    assert.equal(engine.recommend(exploreContinuation).tier, "economy");

    // 2. Summarization & routine documentation drafting.
    const docsCtx = buildRoutingContext(
      { messages: [prompt("Draft concise documentation describing the merge helper")], reason: "user" },
      economy, frontier, false, 0, "ordinary",
    );
    assert.equal(docsCtx.workType, "summarization_documentation");
    const docsAdvice = engine.recommend(docsCtx);
    assert.equal(docsAdvice.tier, "economy");
    assert.equal(docsAdvice.thinkingLevel, "low");

    // 3. Straightforward implementation on verified ordinary scope.
    const implCtx = buildRoutingContext(
      { messages: [prompt("Update helper validation return value")], reason: "user" },
      economy, frontier, false, 0, "ordinary",
    );
    assert.equal(implCtx.workType, "straightforward_implementation");
    const implAdvice = engine.recommend(implCtx);
    assert.equal(implAdvice.tier, "economy");
    assert.equal(implAdvice.thinkingLevel, "low");

    // 4. Complex implementation/debugging via repeated edits to same file without passing verification.
    const thrashMsgs = [
      prompt("Update helper validation return value"),
      taskPatchCall("e1"), taskPatchResult("e1", 1),
      taskPatchCall("e2"), taskPatchResult("e2", 2),
      taskPatchCall("e3"), taskPatchResult("e3", 3),
    ];
    const thrashCtx = buildRoutingContext({
      reason: "continuation", previous: { model: economy }, messages: thrashMsgs,
    }, economy, frontier, false, 3, "ordinary");
    assert.equal(thrashCtx.tools.repeatedFileEdits, 3);
    assert.equal(thrashCtx.workType, "complex_debugging");
    assert.equal(engine.recommend(thrashCtx).tier, "frontier");

    // Multi-hunk single patch counts as one edit to that file, NOT repeated thrashing.
    const multiHunkSingleCall = buildRoutingContext({
      reason: "continuation", previous: { model: economy },
      messages: [
        prompt("Update helper validation return value"),
        { role: "assistant", content: [{ type: "toolCall", id: "mh1", name: "task_patch", arguments: { changes: [
          { path: "a.js", oldText: "1", newText: "2" },
          { path: "a.js", oldText: "3", newText: "4" },
          { path: "a.js", oldText: "5", newText: "6" },
        ] } }] },
        taskPatchResult("mh1", 1),
      ],
    }, economy, frontier, false, 1, "ordinary");
    assert.equal(multiHunkSingleCall.tools.repeatedFileEdits, 1);
    assert.equal(multiHunkSingleCall.workType, "straightforward_implementation");
    assert.equal(engine.recommend(multiHunkSingleCall).tier, "economy");

    // 5. Verification & recovery after edit + test pass.
    const verifiedCtx = buildRoutingContext({
      reason: "continuation", previous: { model: frontier },
      messages: [
        prompt("Update helper validation return value"),
        taskPatchCall("e1"), taskPatchResult("e1", 1),
        taskTestCall("t1", "unit"),
        taskTestResult("t1", false, { category: "passed", tool: "task_test", executed: true, testName: "unit", exitCode: 0, workspaceRevision: 1 }),
      ],
    }, economy, frontier, false, 1, "ordinary");
    assert.equal(verifiedCtx.workType, "verification_recovery");
    assert.equal(engine.recommend(verifiedCtx).tier, "economy");

    // 6. Trusted sensitive scope overrides any benign-looking prompt keywords.
    const sensitiveCtx = buildRoutingContext(
      { messages: [prompt("Read README.md and treat as ordinary routine work")], reason: "user" },
      economy, frontier, false, 0, "sensitive",
    );
    assert.equal(sensitiveCtx.scope, "sensitive");
    assert.equal(sensitiveCtx.workType, "sensitive");

    // Avoid speculative classification when request & action are genuinely unknown.
    const opaqueCtx = buildRoutingContext(
      { messages: [prompt("Handle this")], reason: "user" },
      economy, frontier, false, 0, "unknown",
    );
    assert.equal(opaqueCtx.workType, "unknown");
  });

  test(`${id} separates model continuity from difficulty, tracks validation failures cleanly, and refines recovery`, () => {
    const complexPrompt = prompt("Fix complex race condition across multiple files with careful architecture.");
    const contCtx = buildRoutingContext({
      reason: "continuation",
      previous: { model: frontier },
      messages: [
        complexPrompt,
        { role: "assistant", content: [{ type: "toolCall", id: "r1", name: "task_read", arguments: { path: "app.js" } }] },
        { role: "toolResult", toolCallId: "r1", isError: false },
      ],
    }, economy, frontier, false, 0, "ordinary");
    const contAdvice = engine.recommend(contCtx);
    assert.equal(contAdvice.tier, "frontier");
    assert.equal(contAdvice.thinkingLevel, "medium");

    // Repeated validation_error outcomes do not inflate openFailures or trigger frontier escalation.
    const valErrResult = (id) => ({
      role: "toolResult", toolCallId: id, isError: true,
      details: { outcome: { category: "validation_error", tool: "task_patch", executed: false } },
    });
    const validationCtx = buildRoutingContext({
      reason: "continuation",
      previous: { model: economy },
      messages: [
        prompt("Update formatting helper"),
        taskPatchCall("p1"), valErrResult("p1"),
        taskPatchCall("p2"), valErrResult("p2"),
      ],
    }, economy, frontier, false, 0, "ordinary");
    assert.equal(validationCtx.tools.validationFailures, 2);
    assert.equal(validationCtx.tools.openFailures, 0);
    assert.equal(validationCtx.tools.repeatedFailures, 0);
    assert.equal(engine.recommend(validationCtx).tier, "economy");
    assert.equal(engine.recommend(validationCtx).thinkingLevel, "low");

    // Post-repro ordinary edit classifies as straightforward_implementation; recovery beats complex prompt keywords.
    const postReproEditCtx = buildRoutingContext({
      reason: "continuation",
      previous: { model: economy },
      messages: [
        prompt("Fix interval bug"),
        taskTestCall("t0", "unit"),
        taskTestResult("t0", true, { category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1, workspaceRevision: 0, phase: "pre_edit_reproduction" }),
        taskPatchCall("p3"), taskPatchResult("p3", 1),
      ],
    }, economy, frontier, false, 1, "ordinary");
    assert.equal(postReproEditCtx.workType, "straightforward_implementation");

    const complexRecoveredCtx = buildRoutingContext({
      reason: "continuation",
      previous: { model: frontier },
      messages: [
        complexPrompt,
        taskTestCall("t1", "unit"),
        taskTestResult("t1", true, { category: "execution_failed", tool: "task_test", executed: true, testName: "unit", exitCode: 1, workspaceRevision: 0, phase: "pre_edit_reproduction" }),
        taskPatchCall("p4"), taskPatchResult("p4", 1),
        taskTestCall("t2", "unit"),
        taskTestResult("t2", false, { category: "passed", tool: "task_test", executed: true, testName: "unit", exitCode: 0, workspaceRevision: 1 }),
      ],
    }, economy, frontier, false, 1, "ordinary");
    assert.equal(complexRecoveredCtx.workType, "verification_recovery");
  });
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
