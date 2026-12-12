# Jev Practice Evaluation Evidence (`adaptive_interval_merge`)

Sanitized artifacts preserved from two hosted practice runs of `--engine jev --classifier-provider opencode` (`opencode/jev-1.13-free`) under [benchmark-jev-policy.json](../../benchmark-jev-policy.json) on December 12, 2026:

- **v1 (`2026-12-12__02-05-35`):** [v1-summary.json](v1-summary.json), [v1-plan.json](v1-plan.json), [v1-trace.jsonl](v1-trace.jsonl), [v1-ledger.jsonl](v1-ledger.jsonl), [v1-verifier-stdout.txt](v1-verifier-stdout.txt), [v1-provenance/](v1-provenance/) (`src/coding-task.ts` pre-mutual-exclusion fix).
- **v2 (`2026-12-12__02-25-15`):** [v2-summary.json](v2-summary.json), [v2-plan.json](v2-plan.json), [v2-trace.jsonl](v2-trace.jsonl), [v2-ledger.jsonl](v2-ledger.jsonl), [v2-verifier-stdout.txt](v2-verifier-stdout.txt), [v2-provenance/](v2-provenance/) (`src/coding-task.ts` after adding mutual-exclusion `task_patch` guidance and validation).

## Comparison Summary

| Metric | Jev `v1` | Jev `v2` (post-`task_patch` fix) | Weighted `Best v4` (earlier revision, `benchmark-tuning-policy.json`) |
|---|---:|---:|---:|
| Reward / Outcome | `0.0` (`failed`) | `0.0` (`failed`) | `1.0` (`passed`) |
| Dispatches | `12` (`gemini@low` × 3, `@medium` × 9) | `9` (`gemini@low` × 3, `@medium` × 3, `gpt@high` × 3) | `11` (`gemini@low` × 11) |
| Model switches / thinking changes | `0` / `1` | `1` (`failure_escalation` on Call 7) / `1` | `0` / `0` |
| Classifier attempts (`jevCalls` / `fallbacks`) | `12` (`12` / `0`) | `10` (`9` / `1` timeout fallback) | `0` (not used) |
| Classifier `medianLatencyMs` / total | `571.735 ms` / `7,515.24 ms` | `550.76 ms` / `7,144.37 ms` | `0 ms` |
| `unknownUsageCalls` / `accountingComplete` | `0` / `true` | `1` / `false` (`budget_unknown` after timeout) | `0` / `true` |
| Uncached / cached / output tokens | `51,749` / `81,740` / `10,756` | `34,231` / `22,586` / `4,401` | `33,451` / `42,470` / `5,150` |
| Cache hit rate | `61.23%` | `39.75%` | `55.94%` |
| Reference USD (`actualBillingUsd: null`) | `$0.0355438` | `$0.03194324` | `$0.0241844` |

## Findings & Engine Selection Caveats

1. **`task_patch` fix verified in `v2`:** Zero `task_patch` validation errors occurred in `v2`. Gemini cleanly patched `app/intervals.mjs` (`workspaceRevision: 1`, unit tests `1/4` -> `3/4`), escalated after the post-edit test failure (`gpt-6.2-sol@high`), and GPT patched `app/planner.mjs` (`workspaceRevision: 2`), passing `4/4` unit tests in step 10.
2. **Exact `v2` failure cause (`reward = 0.0`, `accountingComplete = false`):** After step 10's passing test run, turn 10's `opencode/jev-1.13-free` call timed out at `1,504.13 ms` (`timeoutMs: 1500`). Although `recommendWithJev()` fell back deterministically to `weighted`, `payloadSent` with missing HTTP response caused `src/jev.ts` to mark `potentiallyBillable: true` even for the `$0` classifier rate card, incrementing `budget.unknownCalls = 1`. Because `gemini-3.5-flash-lite` was blocked by `provider_history_incompatible` and `gpt-6.2-sol@low` was blocked by `budget_unknown`, `policy.ts` emitted `route_blocked` (`task_receipt.status: "blocked"`), failing `verifyAccounting` in `/tests/verify.cjs:64:10` (`actual: 'blocked'` vs `expected: 'settled'`).
3. **Methodology caveat (non-identical revisions):** These runs are **not** a strictly controlled side-by-side comparison across identical code and policy states: `Weighted Best v4` ran on an earlier revision with `benchmark-tuning-policy.json` (before the `task_patch` mutual-exclusion edit), `rules` and updated `weighted` were not executed under `benchmark-jev-policy.json`, and `v1` vs `v2` differ by the `src/coding-task.ts` patch fix.
4. **Final `Best` engine selection:** **`weighted`** is selected as the official `Best` engine (retaining all three engines — `rules`, `weighted`, `jev` — behind `ROUTED_HARNESS_ENGINE`), because `weighted` introduces zero external network classifier latency/timeout failure risk (`jev` timed out at `1,504.13 ms` in `v2` and blocked a solved task via `unknownCalls = 1`) and demonstrated clean `reward = 1.0` completions on both `adaptive_interval_merge` (`$0.0241844`) and `autonomous-delegate-v2-Best`.
