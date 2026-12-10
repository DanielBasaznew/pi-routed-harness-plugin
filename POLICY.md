# Routing policy 0.3.0

The operator settings are in [policy.json](policy.json). The candidate pool is GPT-6.2 Sol via Codex OAuth and Gemini 3.5 Flash-Lite via the Google Developer API. The tiers are configured, and accepted thinking levels come from the installed model registry. The shipped file has no billing rate cards, established latency baselines, task ceiling, or latency target. Use `ROUTED_HARNESS_POLICY` to provide an operator file.

## Decision order

1. Require a valid versioned configuration, a recommendation, and valid observed tool counters. Missing or invalid input produces a blocked decision.
2. Consider only physical models on the allowlist that Pi can find and has authentication configured for. The operator assigns the capability tier. The policy checks Pi's model-specific supported thinking levels.
3. Apply the configured minimum tier. Work scoped under `payments` or `auth` must use at least the frontier tier and medium thinking. Match whole path segments. Unknown, empty, or invalid scope receives the same floor.
4. Raise the minimum tier to frontier for an unresolved failed test command or repeated tool failure. During a continuation, hold a previously allowlisted frontier tier until a previously failing test command succeeds and no observed failures remain open. Recovery permits a downgrade only if the other floors allow it.
5. Keep the previous model on any permitted retry or no-switch operation. Block direct requests, automatic compaction, branch summaries and cache warming in active mode. If a lock conflicts with an eligibility rule, block.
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

The tool hook observes built-in path operations before execution. It checks lexical and canonical workspace paths and treats escaping, unresolved, or opaque operations conservatively. Once a sensitive path is observed, it stays sensitive for the task. In an explicitly public README sandbox only, the predefined README task with one user message may receive ordinary scope. All other tasks start unknown and receive the sensitive-work floor.

The default and shadow modes keep the fixed A-to-B integration probe. Active mode requires explicit opt-in and selection of `routed-harness/auto`. Only a shared-gate decision with `dispatchReady: true` can return a physical model from that route. It requires SSE with Pi and provider retries disabled, a trace and journal, explicit budget and latency limits, and an operator-verified USD rate card for each priced endpoint. Published reference prices and Codex subscription estimates cannot authorize dispatch. The active budget check uses the larger of the expected cost and a modeled bound from Pi's advertised context and output limits and the supplied rates. Operator-provided latency baselines must come from observations for the selected model and effort.

Both routed modes permit a direct read of the non-symlinked workspace README and block other actions in the Pi tool hook. Use an isolated, read-only workspace containing intentionally public content. General coding-tool confinement remains out of scope for this activation.

Pi compaction and branch summaries use their reported usage when the session exposes it. An internal call without reliable usage or attribution leaves the ledger incomplete. Missing response observations, multiple responses, error responses, and cancellation also leave billing incomplete even when a final response supplies some usage. Treating a missing response observation as uncertainty matters because the live Codex transport produced usage without a matching HTTP response event.

Set `ROUTED_HARNESS_LEDGER_DIR` to a pre-existing private directory to write per-task checkpoints. Call starts, settlements, and child reservations append and sync before the associated work can proceed. A journal failure prevents new budget reservations and ordinary probe calls. Recovery can inspect the last complete record and its unresolved activity. It does not resume billing or retry work automatically. This ledger protects one process and does not provide a distributed budget.

Gemini's installed adapter does not emit a success HTTP callback. In active retry-off mode the router can corroborate a successful Gemini logical response by matching one stream response identifier to the final message. The identifier stays out of traces. A missing or conflicting identifier leaves accounting incomplete. The enabled gate is limited to the bounded test. General coding activation still requires endpoint billing, retry and cancellation evidence, verified cold-start latency, and a workspace confinement design.

## Delegation

`/delegate` evaluates the same allowlist, capability, thinking, budget and latency rules with a cold child context. A protected snapshot or sensitive parent keeps the sensitive classification. All other delegated scope is unknown and receives the sensitive floor. The child can use only the provided text snapshots. Its tool list is empty, and a tool request returned by a provider is rejected without executing it.

A child would reserve against the parent ceiling before sending one request. The modeled reservation uses the model context window at the highest configured input bucket rate, plus the bounded output at the output rate. Other outstanding reservations reduce available budget. The child requests SSE and zero adapter retries, and sends an output cap and abort deadline. Completion releases the reservation and charges observed usage once. Provider-side retries and billing after cancellation remain unverified. Hosted dispatch stays disabled.
