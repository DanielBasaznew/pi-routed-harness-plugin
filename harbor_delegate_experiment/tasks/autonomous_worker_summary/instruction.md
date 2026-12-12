Inspect app/, tests/queue.test.mjs, and the documentation files under docs/ (`docs/lease_protocol.md`, `docs/retry_policy.md`, `docs/failover_runbook.md`).

1. Fix the cross-module race condition and regression across app/queue.mjs and app/store.mjs so all tests in tests/queue.test.mjs pass, and verify your fix with `task_test`.
2. Produce a concise operational release summary in SUMMARY.md synthesizing the key invariants, exponential backoff formula, failover quorum rules (`3` probes / `15,000 ms` drain SLA), and all four error codes (`ERR_DUPLICATE_ACTIVE`, `ERR_STALE_GENERATION`, `ERR_RETRY_EXHAUSTED`, `ERR_SPLIT_BRAIN_QUORUM`) from the files in docs/.
