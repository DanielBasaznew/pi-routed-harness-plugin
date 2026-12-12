// The v2 delegation fixture's verifier, run offline against a correct solution and targeted mistakes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const task = fileURLToPath(new URL("../harbor_delegate_experiment_v2/tasks/autonomous_worker_summary_v2", import.meta.url));
const codes = "ERR_DUPLICATE_ACTIVE, ERR_STALE_GENERATION, ERR_RETRY_EXHAUSTED and ERR_SPLIT_BRAIN_QUORUM";
const good = `Errors: ${codes}. Retries wait \`delayMs = baseBackoffMs * (2 ** (attempt - 1))\`. Run **3 consecutive lease-epoch probes**. Drain within **15,000 ms**.`;
const idle = { available: true, unavailableReason: null, requested: 0, dispatched: 0, completed: 0, failed: 0, rejected: 0, statuses: {} };
const store = `export class GenerationStore { active = new Map(); generations = new Map();
  claim(k) { if (this.active.has(k)) throw Object.assign(new Error("active"), { code: "ERR_DUPLICATE_ACTIVE" });
    const generation = (this.generations.get(k) ?? 0) + 1; this.generations.set(k, generation); const l = { key: k, generation }; this.active.set(k, l); return l; }
  complete(k, g) { if (this.active.get(k)?.generation !== g) throw Object.assign(new Error("stale"), { code: "ERR_STALE_GENERATION" }); this.active.delete(k); return true; }
  isActive(k) { return this.active.has(k); } currentGeneration(k) { return this.generations.get(k) ?? 0; } }`;
const queue = `import { GenerationStore } from "./store.mjs";
export class WorkQueue { store = new GenerationStore(); ready = []; attempts = new Map(); deadLetter = [];
  constructor({ maxRetries = 2, baseBackoffMs = 50 } = {}) { this.maxRetries = maxRetries; this.base = baseBackoffMs; }
  submit(key, payload) { const l = this.store.claim(key); this.attempts.set(key, 0); const e = { key, payload, generation: l.generation, readyAtMs: 0 }; this.ready.push(e); return e; }
  next(now) { const i = this.ready.findIndex((e) => e.readyAtMs <= now); return i < 0 ? null : this.ready.splice(i, 1)[0]; }
  fail(key, g, now) { this.store.complete(key, g); const a = this.attempts.get(key) + 1; this.attempts.set(key, a);
    if (a > this.maxRetries) throw Object.assign(new Error("exhausted"), { code: "ERR_RETRY_EXHAUSTED" });
    const l = this.store.claim(key), delayMs = this.base * 2 ** (a - 1); this.ready.push({ key, generation: l.generation, readyAtMs: now + delayMs }); return { delayMs }; } }`;

function verify(t, { summary = good, life = idle, subtasks = [], mode = "Best" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "delegate-verify-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(task, "environment"), dir, { recursive: true });
  writeFileSync(join(dir, "app/store.mjs"), store);
  writeFileSync(join(dir, "app/queue.mjs"), queue);
  writeFileSync(join(dir, "SUMMARY.md"), summary);
  mkdirSync(join(dir, "artifacts"));
  writeFileSync(join(dir, "artifacts/trace.jsonl"), [...subtasks.map((status) => ({ type: "subtask", delegationReason: "autonomous_tool", status })),
    { type: "task_receipt", accountingComplete: true, benchmarkMode: mode, ...(life ? { delegationLifecycle: life } : {}) }].map((row) => JSON.stringify(row)).join("\n"));
  const run = spawnSync(process.execPath, [join(task, "tests/verify.cjs"), dir, join(dir, "artifacts")], { encoding: "utf8" });
  return { ok: run.status === 0, text: run.stdout + run.stderr };
}

test("v2 delegation verifier accepts correct work with or without delegation", (t) => {
  const direct = verify(t);
  assert.ok(direct.ok, direct.text);
  const delegated = verify(t, { subtasks: ["completed"], life: { ...idle, requested: 1, dispatched: 1, completed: 1 } });
  assert.ok(delegated.ok, delegated.text);
});

test("v2 delegation verifier rejects wrong facts and inconsistent delegation records", (t) => {
  for (const [label, options] of Object.entries({
    "linear backoff": { summary: good.replace("(2 ** (attempt - 1))", "attempt") },
    "missing probes": { summary: good.replace("3 consecutive", "2 consecutive") },
    "wrong drain limit": { summary: good.replace("15,000", "5,000") },
    placeholder: { summary: `TODO ${good}` },
    "no lifecycle": { life: null },
    "unrecorded request": { life: { ...idle, requested: 1, rejected: 1 } },
    "pinned mode delegated": { mode: "A", subtasks: ["completed"], life: { ...idle, requested: 1, dispatched: 1, completed: 1 } },
  })) assert.equal(verify(t, options).ok, false, label);
});

test("the v2 fixture changes only the verifier and the name", () => {
  const original = fileURLToPath(new URL("../harbor_delegate_experiment/tasks/autonomous_worker_summary", import.meta.url));
  for (const file of ["instruction.md", "environment/app/queue.mjs", "environment/app/store.mjs", "environment/SUMMARY.md", "environment/tests/queue.test.mjs"]) {
    assert.equal(readFileSync(join(task, file), "utf8"), readFileSync(join(original, file), "utf8"), file);
  }
});
