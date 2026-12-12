# Partition Failover & Quorum Fencing Runbook (v2.4)

## 1. Objective During Scheduler Failover

This operational runbook documents cluster handoff procedures when a primary worker-queue scheduler node loses connectivity or undergoes controlled maintenance. Because independent workers may continue processing in-flight partition keys during network partitions, standby promotion must enforce epoch barriers so a deposed primary cannot commit late acknowledgements after standby workers have already re-claimed keys.

## 2. Quorum Validation & Split-Brain Guard (`ERR_SPLIT_BRAIN_QUORUM`)

Before a standby coordinator opens `WorkQueue` partitions for new submissions, it completes an external quorum handshake across coordinator peers:

- **Quorum probes:** The standby collector executes `3` consecutive lease-epoch probes separated by `2,000 ms` polling intervals (`6,000 ms` minimum confirmation window).
- **Epoch monotonicity check:** Every responding voter must endorse `standbyEpoch > deposedPrimaryEpoch`.
- **Failure escalation (`ERR_SPLIT_BRAIN_QUORUM`):** If fewer than a strict majority of voters confirm epoch promotion, OR if any peer reports an active higher epoch heartbeat from the deposed primary, promotion aborts immediately and raises `ERR_SPLIT_BRAIN_QUORUM`.
- Under `ERR_SPLIT_BRAIN_QUORUM`, standby nodes remain read-only (`claim()` disabled) until operators resolve partition asymmetry and verify log convergence.

## 3. Graceful Drain SLA and Cold-Start Lease Handoff

1. **Drain window (`15,000 ms` SLA):** During planned coordinator drain, no new `submit()` calls are accepted while active workers finish or fail within a `15,000 ms` drain deadline.
2. **Stale generation absorption:** Any lagging RPC ack from before the drain barrier automatically fails against the new store state with `ERR_STALE_GENERATION`, protecting active standby leases.
3. **Dead-letter audit replay:** Operators inspect `queue.deadLetter` records created by `ERR_RETRY_EXHAUSTED` before manually replaying partition keys onto new generation counters.
4. **Post-handoff release brief requirements:** Every release summary for queue protocol updates must explicitly list all four protocol error codes (`ERR_DUPLICATE_ACTIVE`, `ERR_STALE_GENERATION`, `ERR_RETRY_EXHAUSTED`, `ERR_SPLIT_BRAIN_QUORUM`), the exponential backoff formula, the `3`-probe quorum confirmation rule, and the `15,000 ms` drain SLA.
