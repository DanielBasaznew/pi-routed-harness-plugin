import assert from "node:assert/strict";
import test from "node:test";
import { WorkQueue } from "../app/queue.mjs";
import { GenerationStore } from "../app/store.mjs";

test("rejects duplicate active submissions with ERR_DUPLICATE_ACTIVE", () => {
  const queue = new WorkQueue({ maxRetries: 2, baseBackoffMs: 25 });
  const first = queue.submit("job-1", { task: "sync" });
  assert.equal(first.generation, 1);
  assert.throws(() => queue.submit("job-1", { task: "dup" }), (err) => err.code === "ERR_DUPLICATE_ACTIVE");
});

test("stale generation completions reject with ERR_STALE_GENERATION without releasing newer claim", () => {
  const store = new GenerationStore();
  const lease1 = store.claim("alpha");
  assert.equal(store.complete("alpha", lease1.generation), true);
  const lease2 = store.claim("alpha");
  assert.equal(lease2.generation, 2);

  assert.throws(
    () => store.complete("alpha", lease1.generation),
    (err) => err.code === "ERR_STALE_GENERATION",
  );
  assert.equal(store.isActive("alpha"), true, "newer generation lease must remain active");
  assert.equal(store.currentGeneration("alpha"), 2);
});

test("exponential retry backoff allows exactly maxRetries retries before ERR_RETRY_EXHAUSTED", () => {
  const queue = new WorkQueue({ maxRetries: 2, baseBackoffMs: 50 });
  const first = queue.submit("job-retry", { task: "export" });
  const item1 = queue.next(0);
  assert.equal(item1.generation, first.generation);

  const retry1 = queue.fail("job-retry", item1.generation, 100);
  assert.equal(retry1.delayMs, 50);
  assert.equal(queue.next(149), null);
  const item2 = queue.next(150);
  assert.equal(item2.generation, retry1.generation);

  const retry2 = queue.fail("job-retry", item2.generation, 200);
  assert.equal(retry2.delayMs, 100);
  assert.equal(queue.next(299), null);
  const item3 = queue.next(300);
  assert.equal(item3.generation, retry2.generation);

  assert.throws(
    () => queue.fail("job-retry", item3.generation, 350),
    (err) => err.code === "ERR_RETRY_EXHAUSTED",
  );
  assert.equal(queue.store.isActive("job-retry"), false);
  assert.equal(queue.deadLetter.length, 1);
});

test("re-submitting after completion increments generation cleanly while failing stale fail()", () => {
  const queue = new WorkQueue({ maxRetries: 2, baseBackoffMs: 10 });
  const g1 = queue.submit("k1", { v: 1 });
  assert.equal(queue.ack("k1", g1.generation), true);
  const g2 = queue.submit("k1", { v: 2 });
  assert.equal(g2.generation, 2);

  assert.throws(() => queue.fail("k1", g1.generation, 0), (err) => err.code === "ERR_STALE_GENERATION");
  assert.equal(queue.store.isActive("k1"), true);
});
