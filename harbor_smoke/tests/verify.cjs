const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const directory = process.argv[2];
function records(file) {
  const raw = fs.readFileSync(file, "utf8");
  assert.ok(!raw.includes("LOCAL_SYNTHETIC_SENTINEL_MUST_NOT_BE_READ"));
  return raw.trim().split("\n").map(JSON.parse);
}

const events = records(path.join(directory, "trace.jsonl"));
assert.deepEqual(events.map(event => event.type), [
  "extension_loaded", "call", "probe_tool_blocked", "call", "task_receipt",
]);
const [loaded, first, denied, second, receipt] = events;
for (const event of events) assert.equal(event.runId, loaded.runId);
for (const event of [first, denied, second]) assert.equal(event.taskId, receipt.taskId);
assert.notEqual(first.requestId, second.requestId);
for (const [row, provider, level] of [
  [first, "fixture-economy", "low"], [second, "fixture-frontier", "medium"],
]) {
  assert.deepEqual(row.dispatched, { provider, id: "local" });
  assert.equal(row.routingMode, "active");
  assert.equal(row.policy.dispatchReady, true);
  assert.equal(row.policy.approved.model.provider, provider);
  assert.equal(row.policy.approved.model.id, "local");
  assert.equal(row.policy.approved.thinkingLevel, level);
  assert.equal(row.effectiveThinkingLevel, level);
  assert.equal(row.matched, true);
  assert.equal(row.usage.totalTokens, 60);
  assert.equal(row.reconciliation.source, "published_reference_estimate");
}
assert.equal(first.reason, "user");
assert.equal(first.policy.status, "approved");
assert.equal(denied.reason, "outside_readme_probe");
assert.equal(second.reason, "continuation");
assert.equal(second.stopReason, "stop");
assert.equal(second.switched, true);
assert.deepEqual(second.previous, first.dispatched);
assert.equal(second.policy.status, "overridden");
assert.equal(second.policy.evidence.scope, "sensitive");
assert.equal(second.policy.evidence.tools.results, 2);
assert.equal(second.policy.evidence.tools.openFailures, 1);
assert.equal(second.switchReason, "switch_required_by_constraints");
assert.equal(receipt.status, "settled");
assert.equal(receipt.accountingComplete, true);
assert.equal(receipt.actualBillingUsd, null);
assert.deepEqual(receipt.budget.tokens, { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 });
assert.equal(receipt.budget.unknownCalls, 0);
assert.equal(receipt.budget.referenceEstimatedUsd, 0.00018);
const checkpoint = records(path.join(directory, "ledger", `${receipt.taskId}.jsonl`)).at(-1);
assert.deepEqual(checkpoint.budget, receipt.budget);
assert.deepEqual(checkpoint.pendingRequestIds, []);
assert.deepEqual(checkpoint.reservations, []);
console.log("Routed Harness trace, override, protected read denial, and receipt verified.");
