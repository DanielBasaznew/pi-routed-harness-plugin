# Practice readiness

## Configuration
| File | Purpose |
|---|---|
| `benchmark-practice-smoke-policy.json` | Smoke run: reference ceiling $1.00, output cap 4096 |
| `benchmark-practice-policy.json` | Practice A/B/Best: reference ceiling $8.50, output cap 8192 |
| `benchmark-practice-settings.json` | Pi settings; chosen automatically when the policy has `retry.maxAttempts > 0` and checked against it (`settings_for_policy`) |

Both keep the two fixed models (`openai-codex/gpt-6.2-sol`, `google/gemini-3.5-flash-lite`), `retry.maxAttempts 2`, `maxWaitMs 60000`, SSE transport, provider-level retries 0. The frozen policies are unchanged.
Set `ROUTED_HARNESS_MIN_TOKEN_VALIDITY_MS` (for example `2400000`) before long runs: the Codex refresh host `auth.openai.com` is not allowlisted, so a token that would expire mid-task is refused at staging.

## Rate limits: verified versus assumed
- **Verified quotas: none.** No quota or limit is stored locally, Pi documents none, and I made no provider calls. Codex via ChatGPT OAuth is governed by subscription usage windows that are not published as RPM/TPM. Gemini limits depend on the API-key tier shown in the Google AI Studio console.
- `rateLimits` values (Sol 30 RPM / 400k TPM, Gemini 60 RPM / 1M TPM) are **conservative pacing placeholders**, not quotas. They only add delay. They cannot detect a subscription usage-window limit; that arrives as a 429, which is handled by Retry-After and the bounded retry budget (2) and is reported as `infrastructure_rate_limited`.
- Replace the placeholders with the numbers from your Gemini console before comparing runs.

## Provider transitions (offline-verified unless noted)
| Transition | Status |
|---|---|
| Start on Gemini (Best, ordinary audited scope) | Supported, tested |
| Gemini to Sol on sensitive scope, repeated edits, failed tests | Supported, tested |
| Sol to Sol (thinking change) | Supported |
| Sol (no tool calls yet) to Gemini | Supported |
| Sol after a tool call to Gemini | **Restricted**: Pi 1.8.0 cannot replay the signature; gate rejects, policy stays on Sol |
| Gemini with parallel tool calls to Gemini | Supported (first-call signature only), live behaviour unverified |
| Fresh-context delegation to Gemini child (file refs) | Supported, tested; inline snapshots are never economical |
| Retry after 429 (Retry-After, bounded) | Tested with fault injection; **live behaviour unverified** |

## Sandbox limits
CPU and memory are bounded by the existing mechanisms: each test run has a wall-clock cap (`max(60 s, deadline/2)`, never more than the remaining task time), the sandbox tmpfs is 16 MiB, captured output is capped at 64 KiB, and the Docker container limits from the Harbor task apply. Per-process rlimits through `prlimit` were not added: `RLIMIT_AS` breaks V8, `RLIMIT_CPU` is redundant with the wall-clock kill, and `RLIMIT_NPROC` is per-user, so it is unreliable in a user namespace.
The 4 bwrap tests run with `ROUTED_HARNESS_VERIFY_SANDBOX=1` (3 pass here). The pytest-in-sandbox test still needs `ROUTED_HARNESS_PYTEST_PACKAGES` (a curated pytest site-packages) and stays skipped.

## Smoke task and acceptance criteria
Task: `adaptive_interval_merge` (non-held-out, `harbor_adaptive_experiment`), mode Best, weighted engine, `benchmark-practice-smoke-policy.json`, one trial.
```
.venv/bin/python scripts/harbor-benchmark.py --mode Best --engine weighted \
  --ids harbor_adaptive_experiment/ids.txt --tasks harbor_adaptive_experiment/tasks \
  --manifests harbor_adaptive_experiment/manifests --policy benchmark-practice-smoke-policy.json \
  --jobs-dir <private dir> --credential-file <private 0600 auth file> --execute
```
Expected: starts on Gemini, uses tool calls, escalates to Sol only after a failed test or repeated edit, the receipt has `accountingComplete true`, `unknownCalls 0`, no `reservation_breach`, reference spend under $1.00, the summary `counts` block lists the task.
Stop (abort, no retry) if: any `unknownCalls > 0`, a `reservation_breach`, spend above $0.50 before the first test, a `route_blocked` with `budget_unknown`, more than 2 provider failures, or any credential string in the trace.

Next comparison tasks (non-held-out): `autonomous_worker_summary` (delegation economics) and the Step 9D `spulec__freezegun-582` practice task (check it is not a held-out ID), then A/B/Best on the same IDs. Rate-limit paths are exercised offline only (`tests/active-routing.test.mjs` fault injection); do not trigger live 429s.
