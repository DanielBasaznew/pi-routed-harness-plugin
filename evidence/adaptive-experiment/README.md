# Adaptive Model-Switching Experiment Evidence (`adaptive_interval_merge`)

Comparison between pinned `openai-codex/gpt-6.2-sol` @ `medium` ([gpt-only-summary.json](gpt-only-summary.json), [gpt-only-trace.jsonl](gpt-only-trace.jsonl), [gpt-only-ledger.jsonl](gpt-only-ledger.jsonl)) and adaptive routing under `verifiedScope: "ordinary"` ([adaptive-summary.json](adaptive-summary.json), [adaptive-trace.jsonl](adaptive-trace.jsonl), [adaptive-ledger.jsonl](adaptive-ledger.jsonl)) on December 11, 2026 (`benchmark-tuning-policy.json`). See [comparison.json](comparison.json).

| Metric | GPT-only (`A`) | Adaptive (`Best`) | Delta |
|---|---:|---:|---|
| Outcome / Reward | `passed` (`1.0`) | `passed` (`1.0`) | Identical pass |
| Model calls | `6` (`gpt-6.2-sol@medium` × 6) | `9` (`gemini-3.5-flash-lite@medium` × 5 -> `gpt-6.2-sol@high` × 3 -> `gpt-6.2-sol@low` × 1) | `+3` calls |
| Actual switches | `0` | `1` (`switch_required_by_constraints`, `failure_escalation` on Call 6) | `1` genuine escalation |
| Uncached input tokens | `8,202` | `18,461` (`9,307` Gemini + `9,154` GPT) | `+10,259` |
| Cached input tokens | `5,120` (`38.43%`) | `8,192` (`30.74%`) | `+3,072` |
| Output tokens | `609` | `692` (`210` Gemini + `482` GPT) | `+83` |
| Reference USD | `$0.023006` | `$0.0272643` (`$0.0033171` Gemini + `$0.0239472` GPT) | `+\$0.0042583` (`+18.51%`) |
| Switch cache loss | `$0` (`0` tokens) | `$0` (`0` tokens at Call 6 switch) | `$0` |
| Median call latency | `3,148.5 ms` | `1,471 ms` | `-1,677.5 ms` |
| Agent wall time | `33,155 ms` | `29,305 ms` | `-3,850 ms` |
| Accounting complete | `true` (`unknownCalls: 0`) | `true` (`unknownCalls: 0`) | Complete |

## Key Findings

1. **Ordinary scope worked as designed:** Adaptive Call 1 evaluated `scope: "ordinary"` and dispatched `google/gemini-3.5-flash-lite` @ `medium`, continuing cleanly across 5 routine turns without `unknown_scope_sensitive_floor`.
2. **Why Adaptive cost `+18.51%` despite starting on Gemini (`$0.0033171`):**
   - Gemini read `tests/scheduler.test.mjs`, `app/intervals.mjs`, and `app/planner.mjs` across 3 sequential calls (Calls 2–4), whereas GPT batched all 3 reads in 1 call (Call 2).
   - Gemini then ran `task_test("unit")` on the unedited code (Call 5) to reproduce the initial failure before making any edit. Because `failedTestCommands > 0` triggers `failure_escalation` immediately regardless of whether any edit occurred, Call 6 escalated to cold `gpt-6.2-sol@high` carrying the longer 5-turn transcript prefix (`3,964` + `4,310` uncached input tokens across Calls 6–7), making the 4-call GPT phase (`$0.0239472`) alone cost more than the entire 6-call `A` run (`$0.023006`).
   - Actual billing remains unknown (`actualBillingUsd: null`).
