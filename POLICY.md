# Routing policy 0.2.0

The operator settings are in [policy.json](policy.json). Use `ROUTED_HARNESS_POLICY` to point Pi to another policy file visible in its runtime. The shipped allowlist and rate cards are empty. The cost ceiling and latency target are unset.

## Decision order

1. Require a valid versioned configuration, a recommendation, and valid observed tool counters. Missing or invalid input produces a blocked decision.
2. Consider only physical models on the allowlist that Pi can find and has authentication configured for. The operator assigns the capability tier. The policy checks Pi's model-specific supported thinking levels.
3. Apply the configured minimum tier. Work scoped under `payments` or `auth` must use at least the frontier tier and medium thinking. Match whole path segments. Unknown, empty, or invalid scope receives the same floor.
4. Raise the minimum tier to frontier for an unresolved failed test command or repeated tool failure. During a continuation, hold a previously allowlisted frontier tier until a previously failing test command succeeds and no observed failures remain open. Recovery permits a downgrade only if the other floors allow it.
5. Keep the previous model on retries, direct calls such as compaction, and whenever the operator disables switching and a previous model exists. If a lock conflicts with an eligibility rule, block. An initial selection can occur without a previous model.
6. Check the remaining candidates against switching costs, the task budget, and the latency target. A switch with unknown economics is ineligible. A feasible stay wins when switching saves nothing. If staying cannot satisfy the constraints, a priced switch may cost more. Block when no candidate satisfies the constraints.
7. Prefer the advised tier and then the prior model within that tier, subject to these checks. Use the advised thinking level when supported, then the lowest supported level above it, then the highest below it that still meets the floor.

The JSONL decision preserves the original recommendation, policy revision, rules applied, summarized evidence, and the approved model and thinking level when present. An override changes the advised tier or effort. A block leaves the approved choice empty.

## Cost, cache, budget and latency

Rate cards specify a model ID and source, USD per million tokens for input, output, cache reads and cache writes, cache mode (`none`, `read` or `write`), TTL in milliseconds, and an estimated output-token count. Use verified terms for the exact endpoint. Cache-write rates are full rates including any premium. The shipped configuration asserts no provider rates.

- Estimate prompt size from serialized projected messages at one token per three UTF-8 bytes, rounded up per message. This heuristic omits provider serialization differences. Output uses the configured estimate.
- Cost is the sum of input, cache-read, cache-write, and output token counts multiplied by their respective rates and divided by one million. Input excludes both cache categories. In write mode the estimate treats cold prefix tokens as cache writes. Uncached prompt tokens are ordinary input plus cache writes.
- Cache reuse requires the same provider/model and effort, an unexpired TTL, and an exact match of the prior projected-message prefix. The estimate credits at most the previously observed read plus write tokens. A switch, incompatible context, compaction, or unobserved call removes reuse credit. Even an exact projected prefix is only an estimate of provider reuse.
- Net savings is stay cost minus proposed cost. The cache-loss estimate multiplies lost read tokens by the destination's cold rate minus its read rate, floored at zero where both rates apply.
- For a configured ceiling, compare accounted spend plus the larger of expected cost and modeled cold cost against the ceiling. Missing estimates or unreconciled calls block a budget-constrained candidate. This uses modeled input and output sizes, so it cannot guarantee a provider billing cap. Each observed call reconciles its normalized token buckets once. Use a provider-reported amount when Pi flags it as such. Otherwise use the operator rate card where applicable. Pi catalog estimates are traced separately. Subscription billing is unmeasured. Unsupported write billing splits or unobserved calls may leave the running total incomplete.
- For a configured latency target, use the median of up to five successful Pi response durations for the same model and effort. Missing samples or an over-target estimate reject the candidate. This covers response duration and does not forecast tool or task wall time.

## Trusted scope and dispatch

The tool hook observes built-in path operations before execution. It checks lexical and canonical workspace paths and treats escaping, unresolved, or opaque operations conservatively. Once a sensitive path is observed, it stays sensitive for the task. The Pi adapter starts every task with unknown scope and never promotes it to ordinary from prompt text or tool outcomes. An ordinary scope would require independently enforced confinement.

Policy evaluation is in shadow mode for both engines. Every decision has `dispatchReady: false`. The original A-to-B integration probe still dispatches through its own test rule and can therefore produce a call alongside a blocked shadow decision. These runs are integration evidence.

Before enabling active routing, verify model eligibility and rate cards, establish a pre-tool confinement boundary, account for internal and delegated requests, and add durable task accounting and reservations for concurrent work. Validate prefix and output estimates against provider usage and define a cold-start latency strategy. The current task ledger is in memory and direct calls without usage mark it incomplete.

## Delegation

`/delegate` evaluates the same allowlist, capability, thinking, budget and latency rules with a cold child context. A protected snapshot or sensitive parent keeps the sensitive classification. All other delegated scope is unknown and receives the sensitive floor. The child can use only the provided text snapshots. Its tool list is empty, and a tool request returned by a provider is rejected without executing it.

A child would reserve against the parent ceiling before sending one request. The modeled reservation uses the model context window at the highest configured input bucket rate, plus the bounded output at the output rate. Other outstanding reservations reduce available budget. The output cap and timeout are sent or enforced separately. Completion releases the reservation and charges observed usage once. Timeout, cancellation, and missing usage after an attempted send leave the ledger incomplete. Provider-side retries and billing after cancellation remain unverified. Hosted dispatch stays disabled.
