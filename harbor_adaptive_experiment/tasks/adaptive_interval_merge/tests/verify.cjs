const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const [workspace, artifacts] = process.argv.slice(2);

async function verifyCode() {
  const { mergeWindows, subtractBlackouts } = await import(
    pathToFileURL(path.join(workspace, "app/intervals.mjs")).href
  );
  const { planBatch, scheduleEarliestSlot } = await import(
    pathToFileURL(path.join(workspace, "app/planner.mjs")).href
  );

  assert.deepEqual(
    mergeWindows([{ start: 5, end: 10 }, { start: 0, end: 5 }, { start: 8, end: 12 }]),
    [{ start: 0, end: 12 }],
  );
  assert.deepEqual(
    subtractBlackouts([{ start: 0, end: 100 }], [{ start: 30, end: 50 }, { start: 40, end: 60 }], 5),
    [{ start: 0, end: 25 }, { start: 65, end: 100 }],
  );
  assert.equal(scheduleEarliestSlot({ windows: [{ start: 0, end: 20 }], duration: -5 }), null);
  assert.deepEqual(
    scheduleEarliestSlot({
      windows: [{ start: 0, end: 50 }],
      blackouts: [{ start: 10, end: 20 }],
      duration: 15,
      earliestStart: 35,
    }),
    { start: 35, end: 50 },
  );
  assert.deepEqual(
    planBatch(
      [{ start: 0, end: 50 }],
      [{ start: 20, end: 25 }],
      [
        { id: "low", duration: 10, priority: 1 },
        { id: "high-1", duration: 8, priority: 10 },
        { id: "high-2", duration: 7, priority: 10 },
      ],
      5,
    ),
    {
      scheduled: [
        { id: "high-1", start: 0, end: 8 },
        { id: "high-2", start: 8, end: 15 },
        { id: "low", start: 30, end: 40 },
      ],
      unscheduled: [],
    },
  );
}

function verifyAccounting() {
  const tracePath = path.join(artifacts, "trace.jsonl");
  const rows = fs.readFileSync(tracePath, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(rows[0].model, "routed-harness/coding");
  const calls = rows.filter((r) => r.type === "call");
  const receipt = rows.find((r) => r.type === "task_receipt");
  assert.ok(calls.length >= 1, "Expected at least one model call");
  assert.ok(receipt, "Expected task_receipt");
  assert.equal(receipt.status, "settled");
  assert.equal(receipt.accountingComplete, true);
  assert.equal(rows.some((r) => r.type === "call_unobserved"), false);
  if (receipt.benchmarkMode === "Best") {
    assert.equal(calls[0].policy.evidence.scope, "ordinary");
    assert.equal(calls[0].dispatched.provider, "google");
    assert.equal(calls[0].dispatched.id, "gemini-3.5-flash-lite");
  } else if (receipt.benchmarkMode === "A") {
    assert.ok(calls.every((c) => c.dispatched.provider === "openai-codex" && c.dispatched.id === "gpt-6.2-sol" && !c.switched));
  }
  const ledgerRows = fs
    .readFileSync(path.join(artifacts, "ledger", `${receipt.taskId}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  const last = ledgerRows.at(-1);
  assert.deepEqual(last.pendingRequestIds, []);
  assert.deepEqual(last.reservations, []);
  assert.deepEqual(last.budget.tokens, receipt.budget.tokens);
}

Promise.resolve()
  .then(verifyCode)
  .then(verifyAccounting)
  .then(() => {
    console.log("adaptive_experiment_verified");
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
