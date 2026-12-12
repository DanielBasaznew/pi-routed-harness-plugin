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
  // v2: the facts themselves, not only the error-code names. Formatting is free; the numbers and formula are not.
  const plain = summary.replace(/[`*_\\$]/g, "").replace(/\s+/g, " ");
  assert.ok(!/TODO/.test(summary), "SUMMARY.md still contains the placeholder");
  assert.match(plain, /baseBackoffMs\s*[×x·]?\s*\(?\s*(?:2\s*(?:\^|\{|\()*\s*\(?|2\s*\(?)\s*\(?(?:attempt|k)\s*[-−]\s*1/i, "wrong or missing backoff formula");
  assert.match(plain, /\b(?:3|three)\b[^.]{0,40}\bprobes?\b/i, "missing the three-probe quorum rule");
  assert.match(plain, /\b15[, ]?000\s*ms\b|\b15\s*(?:s|seconds)\b/i, "missing the drain limit");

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
  // v2: delegation stays optional, but whatever happened must be recorded and consistent.
  const life = receipt.delegationLifecycle;
  assert.ok(life, "Expected delegationLifecycle in the receipt");
  const subtasks = traceLines.filter((row) => row.type === "subtask" && row.delegationReason === "autonomous_tool");
  assert.equal(subtasks.length, life.requested, "every delegation request leaves one final record");
  assert.equal(life.requested, life.dispatched + life.rejected);
  assert.equal(life.dispatched, life.completed + life.failed);
  assert.equal(subtasks.filter((row) => row.status === "completed").length, life.completed);
  if (receipt.benchmarkMode !== "Best") assert.equal(life.dispatched, 0, "pinned baselines never delegate");
  console.log("VERIFIER_OK delegation", JSON.stringify(life));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
