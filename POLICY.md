# Routing policy 0.4.0

## In plain words

The file for evaluation runs is [benchmark-practice-policy.json](benchmark-practice-policy.json), version 0.4.0. The same file is used for A, B and Best.

| Question | Rule |
|---|---|
| Which models may run? | GPT-6.2 Sol (frontier) and Gemini 3.5 Flash-Lite (economy). Nothing else. |
| How much may one task cost? | At most $8.50 at published reference prices. A call that could exceed it is not sent. |
| How slow may a call be? | A model and effort expected to take over 20 seconds is not chosen. |
| What is always protected? | Anything under a `payments` or `auth` folder uses the frontier model at medium effort or higher. So does work whose scope cannot be verified. |
| When does it step up? | A test fails after an edit, a test that used to pass now fails, the same failure repeats, or one file is edited three times without a passing test. |
| How far does it step up? | First the model, at medium effort. High effort needs a repeated failure without progress, a new regression, work already described as complex, or unverified scope. |
| When does it step down? | When the failing test passes and nothing else is open. Also when the frontier model was used only because the scope was unknown, and the scope is then verified as ordinary. In both cases only if the provider accepts the conversation and the cheaper choice saves money. |
| When does it never switch? | On a retry, when the policy file disallows switches, and in pinned runs. |
| What if a provider is busy? | It spaces requests below the configured limits, waits at most 60 seconds, and retries a failed request at most twice. |
| How do I turn it off? | `/route off`. In `auto` mode Pi switches to one pinned model. In coding mode every later call uses the pinned frontier model at medium effort; no engine is asked, and the budget, floors, turn and file limits still apply. |
| What happens to long sessions? | Pi compacts them. The plugin writes the summary without a model call, keeps the evidence of dropped failures and edits, and prices the next call as if nothing were cached. |

A test that fails before any edit is the bug being reproduced, so it does not step up. Text in the task can raise the tier; it can never lower it below these floors.

## Full rules

[policy.json](policy.json) (0.3.0) is the safe default that ships without prices, so it never dispatches actively. The rules below are the same code for every policy file; pacing, retries and the output cap apply only when the file contains `rateLimits`, `retry` and `reservation`. The candidate pool is GPT-6.2 Sol via Codex OAuth and Gemini 3.5 Flash-Lite via the Google Developer API. The tiers are configured, and accepted thinking levels come from the installed model registry. The shipped file has no billing rate cards, established latency baselines, task ceiling, or latency target. Use `ROUTED_HARNESS_POLICY` to provide an operator file.

## Which rule wins

| Layer | Question | Can cost change it? |
|---|---|---|
| 1. Minimum floor | Which tier and effort are allowed at all? Set by protected or unknown scope, failed tests after edits, regressions and repeated edits. | No. Models below the floor are removed before any price is compared. |
| 2. Mandatory escalation | Is the current model now below the floor? Then it must switch (`switch_required_by_constraints`). | No. The cost is recorded. If the stronger model breaks a hard limit (task ceiling, latency target, rate limit), the call is blocked, never sent to the weaker one. |
| 3. Quality upgrade | Does the engine ask for the stronger tier without a floor? (`switch_quality_upgrade`) | No, apart from the same hard limits. |
| 4. Step-down | Has the hold on the frontier model ended? Either a failing test now passes with nothing open, or a scope-only hold was verified as ordinary. | This only *permits* a cheaper model. It does not choose one. |
| 5. Cache economics | For a permitted move to an equal or cheaper choice, is it cheaper after losing the cache? If not, it stays (`stay_cheaper_or_equal`). | Yes. This is the only layer where savings decide. |

Example, decision `e848ea5b` ([trace](traces/best-after-fix/nesquena__hermes-webui-330_interface.jsonl), call 6): staying on Gemini was estimated at $0.00190 and switching to Sol at $0.02341. A denied search had made the scope unknown, so layer 1 removed Gemini and layer 2 switched. `tests/policy.test.mjs` replays it and shows that with the same prices and no floor, the cheap model stays.

## Decision order

1. Require a valid versioned configuration, a recommendation, and valid observed tool counters. Missing or invalid input produces a blocked decision.
2. Consider only physical models on the allowlist that Pi can find and has authentication configured for. The operator assigns the capability tier. The policy checks Pi's model-specific supported thinking levels.
3. Apply the configured minimum tier. Work scoped under `payments` or `auth` must use at least the frontier tier and medium thinking. Match whole path segments. Unknown, empty, or invalid scope receives the same floor.
4. Raise the minimum tier to frontier for an unresolved failed test command after edits, a newly introduced regression, repeated failures without progress, or three edits to one file since its last passing run (while allowing verified `pre_edit_reproduction` and `environment_failure` outcomes to stay on the current eligible tier unless other floors forbid it). During a continuation, hold an escalated frontier tier until a previously failing test command succeeds and no observed failures remain open. In a coding task the hold also ends when scope is verified as ordinary, no failures are open, and the frontier tier came from the scope floor rather than an escalation (`coding_scope_verified`). Either way a downgrade needs the other floors to allow it.
5. Keep the previous model on any permitted retry or no-switch operation. Block direct requests, branch summaries and cache warming in active mode. Compaction is allowed and makes no model call. If a lock conflicts with an eligibility rule, block.
6. Check the remaining candidates against provider-history compatibility, switching costs, the task budget, and the latency target. Switches into Gemini 3+ when retained assistant `toolCall` turns come from another provider/model or lack valid per-model `thoughtSignature` bytes fail pre-dispatch with `provider_history_incompatible` (without fabricating signatures or mutating history); compatible alternatives are evaluated through the same gate, valid Gemini-to-GPT upward switches remain allowed, and fresh-context `/delegate` plans carry zero parent tool-call history. A switch with unknown economics is ineligible. A feasible stay wins when switching saves nothing. If staying cannot satisfy the constraints, a priced switch may cost more. A move to a higher tier for quality is priced and logged but never cancelled because of cost. Block when no candidate satisfies the constraints.
7. Prefer the advised tier and then the prior model within that tier, subject to these checks. Use the advised thinking level when supported, then the lowest supported level above it, then the highest below it that still meets the floor.

The JSONL decision preserves the original recommendation, policy revision, rules applied, summarized evidence, and the approved model and thinking level when present. An override changes the advised tier or effort. A block leaves the approved choice empty.

## Cost, cache, budget and latency

Rate cards specify a model ID and source, USD per million tokens for input, output, cache reads and cache writes, cache mode (`none`, `read` or `write`), TTL in milliseconds, and an estimated output-token count (optionally refined per thinking level via `outputTokensByThinking`). Use verified terms for the exact endpoint. Cache-write rates are full rates including any premium. The shipped configuration asserts no provider rates.

- Estimate prompt size from serialized projected messages at one token per three UTF-8 bytes, rounded up per message. This heuristic omits provider serialization differences. Output uses the configured estimate.
- Cost is the sum of input, cache-read, cache-write, and output token counts multiplied by their respective rates and divided by one million. Input excludes both cache categories. In write mode the estimate treats cold prefix tokens as cache writes. Uncached prompt tokens are ordinary input plus cache writes.
- Cache reuse requires the same provider/model and effort, an unexpired TTL, and an exact match of the prior projected-message prefix. The estimate credits at most the previously observed read plus write tokens. A switch, incompatible context, compaction, or unobserved call removes reuse credit. Even an exact projected prefix is only an estimate of provider reuse. A separate benchmark tuning policy ([benchmark-tuning-policy.json](benchmark-tuning-policy.json)) enables `cacheMode: "read"` with an explicit assumed `ttlMs: 300000` (5 minutes) for in-session prefix cache reuse while leaving the Step 9D baseline snapshot (`common-policy.json`), cold `upperInput`/`upperOutput` budget bounds, compaction invalidation, and cross-model/effort `"unknown_compatibility"` rules unchanged.
- Net savings is stay cost minus proposed cost. Both cross-model switches and discretionary same-model thinking-effort reductions on warm prefix cache reads require positive estimated net savings (`stay_cheaper_or_equal`). The cache-loss estimate multiplies lost read tokens by the destination's cold rate minus its read rate, floored at zero where both rates apply.
- For a configured ceiling, compare accounted spend plus the larger of expected cost and modeled cold cost against the ceiling. Missing estimates or unreconciled calls block a budget-constrained candidate. This uses modeled input and output sizes, so it cannot guarantee a provider billing cap. Each observed call reconciles its normalized token buckets once. Use a provider-reported amount when Pi flags it as such. Otherwise use the operator rate card where applicable. Pi catalog estimates are traced separately. Subscription billing is unmeasured. Unsupported write billing splits or unobserved calls may leave the running total incomplete.
- For a configured latency target, use the median of up to five successful Pi response durations for the same model and effort. Missing samples or an over-target estimate reject the candidate. This covers response duration and does not forecast tool or task wall time.

## Suspected and demonstrated difficulty

Words such as "race condition" or "refactor" in a request to change or diagnose code make the engines start on the frontier tier. This is a suspicion taken from text, recorded as `complexitySignals`. The same words in a request to read, list or describe something, and phrases such as "add a regression test", do not count. Demonstrated difficulty comes only from test results and repeated edits. Starting on the frontier model for suspected complexity is a deliberate cautious choice and can cost more than starting on economy.

## Pacing, retries and the output cap (0.4.0)

`rateLimits` spaces requests per provider, counting delegated child calls. `retry` bounds repeats of a failed request and the longest wait. A provider rejection with no output (for example HTTP 429) is recorded at zero cost. An overloaded provider (HTTP 5xx) that returns no usage and no content may or may not have billed: the estimated upper cost it was admitted at is held against the ceiling for the rest of the task, never counted as spend or tokens, the receipt says accounting is incomplete, and the retry may run. The held amount is an estimate, not a limit the provider guarantees. The same rule applies to delegated calls. Any other missing usage is unknown and blocks further spending. `reservation` sizes the amount held before each call and caps its output tokens. If the cap cannot be written into the request, the request is not sent.

## Trusted scope and dispatch

The tool hook observes built-in path operations before execution. It checks lexical and canonical workspace paths and treats escaping, unresolved, or opaque operations conservatively. Once a sensitive path is observed, it stays sensitive for the task. In an explicitly public README sandbox only, the predefined README task with one user message may receive ordinary scope. In a coding task the plugin first checks the names of files and folders under the manifest's approved roots (`scope_audit`). If none is sensitive and everything could be checked, the task starts as ordinary. All other tasks start unknown and receive the sensitive-work floor.

The default and shadow modes keep the fixed A-to-B integration probe. Active mode requires explicit opt-in and selection of `routed-harness/auto`. Only a shared-gate decision with `dispatchReady: true` can return a physical model from that route. It requires SSE with Pi and provider retries disabled, a trace and journal, explicit budget and latency limits, and an operator-verified USD rate card for each priced endpoint. Published reference prices and Codex subscription estimates cannot authorize dispatch. The active budget check uses the larger of the expected cost and a modeled bound from Pi's advertised context and output limits and the supplied rates. Operator-provided latency baselines must come from observations for the selected model and effort.

Both routed modes permit a direct read of the non-symlinked workspace README and block other actions in the Pi tool hook. Use an isolated, read-only workspace containing intentionally public content. General coding-tool confinement remains out of scope for this activation.

Pi compaction and branch summaries use their reported usage when the session exposes it. An internal call without reliable usage or attribution leaves the ledger incomplete. Missing response observations, multiple responses, error responses, and cancellation also leave billing incomplete even when a final response supplies some usage. Treating a missing response observation as uncertainty matters because the live Codex transport produced usage without a matching HTTP response event.

Set `ROUTED_HARNESS_LEDGER_DIR` to a pre-existing private directory to write per-task checkpoints. Call starts, settlements, and child reservations append and sync before the associated work can proceed. A journal failure prevents new budget reservations and ordinary probe calls. Recovery can inspect the last complete record and its unresolved activity. It does not resume billing or retry work automatically. This ledger protects one process and does not provide a distributed budget.

Gemini's installed adapter does not emit a success HTTP callback. In active retry-off mode the router can corroborate a successful Gemini logical response by matching one stream response identifier to the final message. The identifier stays out of traces. A missing or conflicting identifier leaves accounting incomplete. The enabled gate is limited to the bounded test. General coding activation still requires endpoint billing, retry and cancellation evidence, verified cold-start latency, and a workspace confinement design.

## Delegation

`/delegate` and the coding tool `task_delegate` evaluate the same allowlist, capability, thinking, budget, provider-compatibility, and latency rules with a cold child context. A protected snapshot or sensitive parent keeps the sensitive classification; in coding mode, snapshots also require `CodingTask` read permission and receive `"ordinary"` scope only when both the parent workspace scope and all delegated paths are verified ordinary without opaque operations. All other delegated scope is unknown and receives the sensitive floor. The child receives zero parent messages (`parentMessagesCopied: 0`) and an empty tool list (`tools: []`), rejecting any returned tool request and prohibiting recursive delegation. Autonomous `task_delegate` is disabled under pinned benchmark baselines (`A`/`B`) and skipped (`delegation_uneconomical`) whenever cold delegation plus return-token overhead is not estimated cheaper than direct parent execution. The estimate charges the parent for writing the request, reading the answer, and repeating it when the subtask is a summary or documentation. A child never waits for a provider limit: if the window is full, the parent does the work itself.

A child reserves the modeled upper bound against the parent ceiling before sending one request (`modeledColdCostUsd`), leaving parent model/context/cache intact. The child requests SSE and zero adapter retries, and sends an output cap and abort deadline. Completion releases the reservation and charges observed usage once into the parent ledger.
