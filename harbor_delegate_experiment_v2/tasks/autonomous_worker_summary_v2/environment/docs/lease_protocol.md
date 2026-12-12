# Worker Lease & Fencing Token Protocol (v2.4)

## 1. Purpose and Isolation Boundaries

The distributed worker queue coordinates background synchronization across shard partitions using `GenerationStore` (`app/store.mjs`). Every partition key executes under an exclusive monotonic lease bound to a strictly increasing fencing generation counter. During prior rolling-restart incidents, unguarded lease acknowledgements allowed slow workers from superseded generations to clear active leases owned by newly promoted workers, triggering duplicate concurrent mutations on the same partition key. This specification defines the authoritative lease state machine and error contracts that every queue client and storage adapter must uphold.

## 2. Exclusive Claim Acquisition (`ERR_DUPLICATE_ACTIVE`)

A partition key can be leased to at most one active owner at any point in wall-clock or logical scheduler time.

- Calling `claim(key)` while `key` already exists in the active lease map MUST fail synchronously without modifying existing lease metadata, generation counters, or per-key retry tracking.
- The rejected call MUST throw an `Error` instance whose `.code` property equals `"ERR_DUPLICATE_ACTIVE"`.
- Queue ingestion via `WorkQueue.submit(key, payload)` must obtain its lease from `GenerationStore.claim(key)` **before** resetting `attempts.set(key, 0)`. Resetting attempt counts ahead of lease acquisition risks clobbering retry telemetry if a duplicate active request races against an in-flight worker.
- Every successful `claim(key)` increments `generations.get(key)` by `+1`. Generation numbers are monotonically increasing positive integers (`1, 2, 3, ...`) over the lifetime of the store and MUST NOT reset after `complete()`, `ack()`, `fail()`, or dead-lettering.

## 3. Stale Acknowledgement & Completion Parity (`ERR_STALE_GENERATION`)

All completion paths—whether normal completion (`WorkQueue.ack`) or execution failure transition (`WorkQueue.fail`)—must prove they hold the exact active generation token before mutating lease state.

- `GenerationStore.complete(key, generation)` MUST inspect the active lease `current = this.active.get(key)` **first**, before removing any entry from `this.active`.
- If `!current` (no active lease exists for `key`) OR `current.generation !== generation`, `complete()` MUST leave `this.active` untouched and throw an `Error` with `err.code = "ERR_STALE_GENERATION"`.
- Silently returning `false` or deleting `this.active.delete(key)` before checking `current.generation === generation` is forbidden because a late stale callback from generation `g` would evict generation `g + 1`, violating mutual exclusion and enabling a third worker (`g + 2`) to acquire a parallel lease.
- When parity succeeds (`current.generation === generation`), `complete()` removes `key` from `this.active` atomically and returns `true`, preserving the stored `generations.get(key)` high-water mark so future submissions advance to `generation + 1`.

## 4. Operational Invariants for Code Auditors

1. Mutual exclusion: `store.isActive(key)` remains `true` whenever a stale generation (`g < currentGeneration(key)`) calls `complete`, `ack`, or `fail`.
2. Monotonicity: Re-submitting after `ack` strictly advances `currentGeneration(key)` and preserves historical ordering across failover transitions.
3. No side effects on rejection: Both `ERR_DUPLICATE_ACTIVE` and `ERR_STALE_GENERATION` leave active leases, ready queues, and dead-letter buffers unchanged.
