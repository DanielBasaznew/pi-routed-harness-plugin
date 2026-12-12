const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");

async function main() {
  const [workspace, artifactsDir] = process.argv.slice(2);
  if (!workspace || !artifactsDir) throw new Error("Usage: verify.cjs WORKSPACE ARTIFACTS");

  const summary = readFileSync(join(workspace, "SUMMARY.md"), "utf8");
  for (const token of [
    "ERR_DUPLICATE_ACTIVE",
    "ERR_STALE_GENERATION",
    "ERR_RETRY_EXHAUSTED",
    "ERR_SPLIT_BRAIN_QUORUM",
  ]) {
    assert.ok(summary.includes(token), `SUMMARY.md missing required error code ${token}`);
  }
  assert.ok(summary.length > 120 && summary.length < 6000, "SUMMARY.md should be a concise non-empty release summary");

  // Verify fixed queue/store implementation independently outside agent test files.
  const { WorkQueue } = await import(pathToFileURL(join(workspace, "app/queue.mjs")).href);
  const { GenerationStore } = await import(pathToFileURL(join(workspace, "app/store.mjs")).href);

  const store = new GenerationStore();
  const l1 = store.claim("v");
  assert.equal(store.complete("v", l1.generation), true);
  const l2 = store.claim("v");
  assert.throws(() => store.complete("v", l1.generation), (e) => e.code === "ERR_STALE_GENERATION");
  assert.equal(store.isActive("v"), true);
  assert.equal(store.currentGeneration("v"), 2);

  const queue = new WorkQueue({ maxRetries: 2, baseBackoffMs: 20 });
  const first = queue.submit("j", {});
  assert.throws(() => queue.submit("j", {}), (e) => e.code === "ERR_DUPLICATE_ACTIVE");
  const item = queue.next(0);
  assert.equal(item.generation, first.generation);
  assert.equal(queue.fail("j", item.generation, 10).delayMs, 20);
  const r2 = queue.next(30);
  assert.equal(queue.fail("j", r2.generation, 40).delayMs, 40);
  const r3 = queue.next(80);
  assert.throws(() => queue.fail("j", r3.generation, 90), (e) => e.code === "ERR_RETRY_EXHAUSTED");

  const traceLines = readFileSync(join(artifactsDir, "trace.jsonl"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const receipt = traceLines.find((row) => row.type === "task_receipt");
  assert.ok(receipt, "Expected task_receipt in trace.jsonl");
  assert.equal(receipt.accountingComplete, true);
  assert.ok(receipt.delegations === undefined || receipt.delegations.count >= 0);
  console.log("VERIFIER_OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
