import { GenerationStore } from "./store.mjs";

export class WorkQueue {
  constructor({ maxRetries = 2, baseBackoffMs = 50, store = new GenerationStore() } = {}) {
    this.maxRetries = maxRetries;
    this.baseBackoffMs = baseBackoffMs;
    this.store = store;
    this.ready = [];
    this.attempts = new Map();
    this.deadLetter = [];
  }

  submit(key, payload) {
    // Bug: skips checking store active lease before resetting attempt count, causing active jobs to lose attempt state.
    this.attempts.set(key, 0);
    const lease = this.store.claim(key);
    this.ready.push({ key, payload, generation: lease.generation, readyAtMs: 0 });
    return lease;
  }

  next(nowMs = 0) {
    this.ready.sort((a, b) => a.readyAtMs - b.readyAtMs);
    const index = this.ready.findIndex((item) => item.readyAtMs <= nowMs);
    if (index < 0) return null;
    return this.ready.splice(index, 1)[0];
  }

  ack(key, generation) {
    return this.store.complete(key, generation);
  }

  fail(key, generation, nowMs = 0) {
    // Bug: releases unconditionally and miscomputes attempt count vs maxRetries / linear backoff instead of exponential.
    this.store.complete(key, generation);
    const prevAttempts = this.attempts.get(key) ?? 0;
    const attempt = prevAttempts + 1;
    this.attempts.set(key, attempt);
    if (attempt >= this.maxRetries) {
      const error = new Error(`Retries exhausted for ${key}`);
      error.code = "ERR_RETRY_EXHAUSTED";
      this.deadLetter.push({ key, attempts: attempt });
      throw error;
    }
    const lease = this.store.claim(key);
    const delayMs = this.baseBackoffMs * attempt;
    this.ready.push({ key, payload: null, generation: lease.generation, readyAtMs: nowMs + delayMs });
    return { generation: lease.generation, delayMs };
  }
}
