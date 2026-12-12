import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { TaskBudget } from "../src/cost.ts";
import { createLedgerJournal, readLedgerJournal } from "../src/ledger-journal.ts";
import { isProbeRead } from "../src/scope.ts";

function tempDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), "harness-activation-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const reported = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01, totalFromProvider: true } };

test("durable journal retains unfinished internal calls and child reservations for audit", (t) => {
  const directory = tempDirectory(t);
  const path = join(directory, "task.jsonl");
  const budget = new TaskBudget(createLedgerJournal(directory, "task"));
  assert.equal(budget.reserveChild("child", 0.05, 0.1), true);
  budget.beginRequest("parent-request");
  let recovered = readLedgerJournal(path);
  assert.equal(recovered.incomplete, true);
  assert.deepEqual(recovered.latest.reservations, [{ subtaskId: "child", usd: 0.05 }]);
  assert.deepEqual(recovered.latest.pendingRequestIds, ["parent-request"]);
  budget.settleRequest("parent-request", reported);
  assert.equal(budget.settleRequest("parent-request", reported), null);
  budget.reconcileChild("child", reported, undefined, true);
  recovered = readLedgerJournal(path);
  assert.equal(recovered.incomplete, false);
  assert.equal(recovered.latest.budget.providerReportedUsd, 0.02);
  assert.throws(() => createLedgerJournal(directory, "task"), { code: "EEXIST" });
  budget.beginRequest("overloaded");
  budget.settleUnverified("overloaded", 0.01);
  assert.equal(readLedgerJournal(path).incomplete, true, "a held call is not complete accounting after recovery");
  appendFileSync(path, '{"interrupted":');
  recovered = readLedgerJournal(path);
  assert.equal(recovered.partial, true);
  assert.equal(recovered.incomplete, true);
  assert.equal(recovered.latest.budget.providerReportedUsd, 0.02);
});

test("journal write failure prevents new child reservations", () => {
  let writes = 0;
  const budget = new TaskBudget(() => {
    if (++writes > 1) throw new Error("simulated write failure");
  });
  assert.equal(budget.reserveChild("child", 0.05, 0.1), false);
  assert.equal(budget.snapshot(0.1).reservedUsd, 0);
  assert.equal(budget.snapshot(0.1).journalFailed, true);
  assert.equal(budget.reserveChild("second", 0.01, 0.1), false);
});

test("reported partial usage does not clear cancellation or retry billing uncertainty", () => {
  const budget = new TaskBudget();
  budget.beginRequest("call");
  assert.equal(budget.reserveChild("child", 0.01, 1), false);
  budget.settleRequest("call", reported, undefined, true);
  assert.equal(budget.snapshot(1).providerReportedUsd, 0.01);
  assert.equal(budget.snapshot(1).unknownCalls, 1);
  assert.equal(budget.reserveChild("child", 0.01, 1), false);
});

test("parent probe denies shell, other files and symlinked README", (t) => {
  const directory = tempDirectory(t);
  writeFileSync(join(directory, "README.md"), "probe content");
  assert.equal(isProbeRead("read", { path: "./README.md" }, directory), true);
  assert.equal(isProbeRead("bash", { path: "README.md" }, directory), false);
  assert.equal(isProbeRead("read", { path: "auth/private.txt" }, directory), false);
  rmSync(join(directory, "README.md"));
  writeFileSync(join(directory, "private.txt"), "fixture");
  symlinkSync("private.txt", join(directory, "README.md"));
  assert.equal(isProbeRead("read", { path: "README.md" }, directory), false);
});
