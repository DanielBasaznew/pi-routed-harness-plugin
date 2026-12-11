const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const [artifacts, transcript, expected] = process.argv.slice(2);
const records = (file) => {
  const raw = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(raw, /SECRET_SENTINEL|routed_harbor_fake_/);
  return raw.trim().split("\n").map(JSON.parse);
};

const events = records(path.join(artifacts, "trace.jsonl"));
assert.equal(events[0].model, "routed-harness/coding");
const calls = events.filter((event) => event.type === "call");
const receipt = events.find((event) => event.type === "task_receipt");
assert.ok(receipt);
const hosted = receipt.referenceBudget !== null;
if (expected === "hosted") assert.equal(hosted, true);
const allowed = new Set(["google/gemini-3.5-flash-lite", "openai-codex/gpt-6.2-sol"]);
assert.equal(receipt.status, "settled");
assert.equal(receipt.accountingComplete, true);
assert.equal(receipt.actualBillingUsd, null);
assert.ok(calls.length >= 1 && calls.length <= (hosted ? 4 : 2));
assert.equal(receipt.codingLimits.turns, calls.length);
assert.equal(receipt.codingLimits.maxTurns, hosted ? 4 : 2);
assert.equal(receipt.codingLimits.deadlineMs, hosted ? 60000 : 10000);
let referenceTotal = 0;
const dispatches = [];
for (const call of calls) {
  assert.equal(call.policy.dispatchReady, true);
  assert.equal(call.policy.evidence.scope, "unknown");
  assert.equal(call.policy.evidence.minimumThinking, "medium");
  assert.equal(call.matched, true);
  const model = `${call.dispatched.provider}/${call.dispatched.id}`;
  assert.deepEqual(call.policy.approved.model, call.selected);
  assert.deepEqual(call.dispatched, { provider: call.selected.provider, id: call.selected.id });
  if (hosted) {
    assert.ok(allowed.has(model));
    assert.equal(call.recommendation.engine, "weighted");
    assert.ok(call.policy.rules.includes("reference_cost_only"));
    assert.ok(call.usage.totalTokens > 0);
    assert.ok(Number.isFinite(call.latencyMs) && call.latencyMs >= 0);
    assert.equal(call.reconciliation.source, "published_reference_estimate");
    assert.ok(Number.isFinite(call.reconciliation.costUsd) && call.reconciliation.costUsd >= 0);
    referenceTotal += call.reconciliation.costUsd;
    dispatches.push({ model, thinking: call.effectiveThinkingLevel, policy: call.policy.status,
      rules: call.policy.rules, tokens: call.usage, latencyMs: call.latencyMs,
      referenceUsd: call.reconciliation.costUsd });
  } else {
    assert.equal(call.policy.approved.model.provider, "fixture-frontier");
  }
}
if (hosted) {
  assert.equal(receipt.referenceBudget.actual, false);
  assert.equal(receipt.referenceBudget.ceilingUsd, 7.4);
  assert.equal(receipt.referenceBudget.estimatedUsd, referenceTotal);
  assert.equal(receipt.budget.referenceEstimatedUsd, referenceTotal);
  assert.ok(referenceTotal <= receipt.referenceBudget.ceilingUsd);
  assert.equal(receipt.budget.ceilingUsd, null);
} else {
  assert.equal(receipt.budget.referenceEstimatedUsd, 0);
  assert.equal(receipt.budget.ceilingUsd, 1);
}
const ledger = records(path.join(artifacts, "ledger", `${receipt.taskId}.jsonl`)).at(-1);
const accounting = ({ ceilingUsd, remainingUsd, ...totals }) => totals;
assert.deepEqual(accounting(ledger.budget), accounting(receipt.budget));
assert.deepEqual(ledger.pendingRequestIds, []);
const log = records(transcript);
const toolResult = log.find((event) => event.type === "message_end" &&
  event.message?.role === "toolResult" && event.message.toolName === "task_test");
assert.ok(toolResult);
assert.equal(toolResult.message.isError, false);
assert.ok(toolResult.message.content?.some((part) => part.type === "text" && part.text.includes("ISOLATION_OK")));
if (!hosted) assert.ok(log.some((event) => event.type === "message_end" && event.message?.role === "assistant"
  && event.message.content?.some((part) => part.type === "text" && part.text === "Coding smoke passed.")));
console.log("sandbox_test_passed");
if (hosted) console.log(JSON.stringify({ dispatches, tokens: receipt.budget.tokens,
  referenceUsd: referenceTotal, actualBillingUsd: null, accounting: receipt.status }));
