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
- **Gemini quotas (operator-reported from AI Studio):** 15 RPM, 250k TPM, 500 requests per day; RPD is monitored, not enforced by the pacer. **GPT OAuth: none verified.**
- `rateLimits` values (Sol 30 RPM / 400k TPM, an unverified assumption; Gemini 12 RPM / 200k TPM, set below the operator-reported 15 RPM / 250k TPM / 500 RPD recorded in `providerQuotas`) are pacing limits, not quotas. They only add delay. They cannot detect a subscription usage-window limit; that arrives as a 429, which is handled by Retry-After and the bounded retry budget (2) and is reported as `infrastructure_rate_limited`.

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
The sandbox tests run with `ROUTED_HARNESS_VERIFY_SANDBOX=1`. The pytest one also needs `ROUTED_HARNESS_PYTEST_PACKAGES`, a directory named exactly `site-packages` that holds pytest; it passes here with pytest 8.4.1.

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

## Offline rehearsal (run before any hosted trial)
`unshare -rn node --test tests/offline-rehearsal.test.mjs` runs real Pi 1.8.0 and both real adapters with the shipped smoke policy, the real task files and a stubbed network: capped requests for Gemini (`generationConfig.maxOutputTokens` on the wire) and Codex (`max_output_tokens`), a tool round trip, escalation to GPT, and the fail-closed path.

## Output cap: what is and is not established
- Gemini: the cap is in the request Pi builds (`config.maxOutputTokens`) and on the wire. Server enforcement was not exercised: no response came near the cap.
- Codex OAuth: Pi itself sends `max_output_tokens` on every request and the cap lowers it. **Whether the ChatGPT Codex backend enforces it cannot be established offline.** A response above the cap is visible as `usage.output` and, if it exceeds the reservation, as `reservation_breach`.

## Monitored runs
`scripts/monitored-smoke.py` runs one trial of one task under the stop conditions above, keeps the evidence (command, commit, diff, launcher log, job files, anything left only in the trial containers, `SHA256SUMS`, mode 0600) and removes only the containers and network that run created. Without `--execute` it validates inputs and starts nothing.
```
.venv/bin/python scripts/monitored-smoke.py --mode Best \
  --ids harbor_adaptive_experiment/ids.txt --tasks harbor_adaptive_experiment/tasks \
  --manifests harbor_adaptive_experiment/manifests --policy benchmark-practice-smoke-policy.json \
  --output <new directory outside the repo> --credential-file <private 0600 auth file> --execute
```
For A/B/Best comparison use `benchmark-practice-policy.json` for all three modes, a separate `--output` per trial, and `--max-spend-before-test` if the baseline needs more headroom (the same value for all three).
The monitor also stops a trial above `--max-spend` (default $1.00 for the whole trial) and on Ctrl+C, terminal close or SIGTERM; evidence is sealed in every case. `--task-id` picks one id from a longer list.

Use `harbor_delegate_experiment_v2` for new delegation trials. It is the same task with a verifier that checks the formula, quorum rule and drain limit, and that the delegation records are consistent. The original is kept for the recorded trials.

## Building the results
`scripts/collect-official.py --input <directory of monitored outputs>` prints `RESULTS.md`; `--write` also fills `runs/` and `traces/`. It reprices every call from the traces, requires each id in A, B and Best from one commit and policy, and never overwrites. Name a repeated attempt with `--superseded NAME=REASON`; it stays listed in the results.
