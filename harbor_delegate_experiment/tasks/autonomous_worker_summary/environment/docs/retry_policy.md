# Exponential Retry Backoff & Dead-Letter Policy (v2.4)

## 1. Execution Attempts vs. Retry Budget

Transient worker execution failures are governed by `WorkQueue` (`app/queue.mjs`) using a deterministic retry ceiling `maxRetries` (default `2`) and a base backoff window `baseBackoffMs` (default `50`).

- Initial job admission through `WorkQueue.submit(key, payload)` records `attempts = 0` after the lease claim succeeds. Thus the initial dispatch executes as attempt `0`.
- When execution fails cleanly, the worker calls `WorkQueue.fail(key, generation, nowMs)`. First, `fail()` invokes `this.store.complete(key, generation)` so any stale or retired worker immediately fails with `ERR_STALE_GENERATION` before retry state or ready queues are touched.
- After active lease validation succeeds, `attempt` advances to `prevAttempts + 1`.
- Retry scheduling is permitted whenever `attempt <= maxRetries`. Therefore, with `maxRetries = 2`, a job runs initially at attempt `0`, retries at attempt `1` (`k = 1`), and retries once more at attempt `2` (`k = 2`), yielding three total executions before terminal failure.

## 2. Deterministic Exponential Backoff Formula

Every scheduled retry `k` (`1 <= k <= maxRetries`) receives a newly claimed fencing lease generation and a ready timestamp computed solely from caller-provided `nowMs`:

- **Formula:** `delayMs = baseBackoffMs * (2 ** (attempt - 1))`
- **Schedule window:** `readyAtMs = nowMs + delayMs`
- **Progression examples (`baseBackoffMs = 50`):**
  - Retry #1 (`attempt = 1`): `50 * 2^0 = 50 ms`
  - Retry #2 (`attempt = 2`): `50 * 2^1 = 100 ms`
  - Retry #3 (`attempt = 3`): `50 * 2^2 = 200 ms`
- Linear scaling (`baseBackoffMs * attempt`) is invalid because retry #3 drops below true doubling (`150 ms` vs `200 ms`) and violates congestion backoff guarantees during downstream brownouts.

## 3. Ready Queue Dequeue Order

- `WorkQueue.next(nowMs)` inspects pending entries sorted ascending by `readyAtMs`.
- An entry is eligible only when `item.readyAtMs <= nowMs`.
- If no queued item satisfies `readyAtMs <= nowMs`, `next(nowMs)` returns `null` without mutating queue order or lease state.
- Eligible items are removed one at a time in earliest-ready order so fresh submissions (`readyAtMs = 0`) never stall behind longer exponential backoff windows.

## 4. Terminal Retry Exhaustion (`ERR_RETRY_EXHAUSTED`)

Once a failure causes `attempt > this.maxRetries`:

- `fail()` leaves the partition lease released (`store.isActive(key) === false`) rather than re-claiming a lease or pushing back onto `ready`.
- `fail()` appends an immutable audit record `{ key, attempts: attempt }` to `this.deadLetter`. For example, when `maxRetries = 2`, failing the second retry increments `attempt` to `3` and pushes `{ key, attempts: 3 }` onto `deadLetter`.
- `fail()` MUST throw an `Error` with `err.code = "ERR_RETRY_EXHAUSTED"` so orchestrators route the failure to dead-letter inspection without infinite tight-loop retries.
- Subsequent stale callbacks holding an older generation against a dead-lettered key MUST still reject with `ERR_STALE_GENERATION`.
