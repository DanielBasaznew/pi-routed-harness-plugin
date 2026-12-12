# Failures

Failures of this plugin seen in its own runs. The official section comes from a surviving analysis, because the raw files were lost ([evidence/official-76a1475](evidence/official-76a1475/README.md)).

## Seen in practice runs

| Failure | Where | Cause | Matches a prediction? |
|---|---|---|---|
| Run stopped after its first call with unknown accounting | Smoke trial 1 (2026-12-12) | The output cap copied the request in a way that destroyed Gemini's cancel signal, and wrote the limit to an unused field | No |
| First failed repair reported as repeated failure | Smoke trial 2, call 8 | The reproduction run was counted as a repair attempt | No |
| Classifier timed out and the run was blocked | Jev practice (`evidence/jev-experiment/README.md`) | The timeout left one call with unknown cost, which blocks further spending | No: usage was missing, not misread |
| Routing cost more than the pinned frontier model | Practice trials 03 and 04 | Extra economy calls, then a cold re-read of the conversation after switching | No: the loss was priced before the switch and no compaction occurred |

## Seen in the first official evaluation (`76a1475`)

| Failure | Where | Cause | Matches a prediction? |
|---|---|---|---|
| Run stopped with unknown accounting | All five B trials | Gemini HTTP 429 with no pacing or retries | No: usage was missing, not misread |
| Best never used the economy model | All five Best trials | Unknown scope sent the first call to Sol; its tool history then blocked Gemini | No: the floor worked as written |
| The in-session test tool could not run the suite | `copier`, `hermes-webui`, `fusesoc`, `ytmusicapi` | Missing `git`, home directory or `auth` package; time or output limit | No |
| Best cost more than A | `fusesoc` +33%, `pyinfra` +33%, `ytmusicapi` +16% | High effort and extra calls on the last two; more uncached input on `fusesoc` | No compaction occurred |

## Predictions so far

| Scenario | Forecast | Seen in practice or the first evaluation? |
|---|---:|---|
| Routing policy drift | 0.15 | No |
| Prompt-cache loss after compaction | 0.45 | No compaction occurred |
| Usage-accounting drift | 0.30 | No: every practice receipt matches its trace, and the analysis found no mismatch in 303 official calls |

With all three outcomes at 0, the Brier score is (0.0225 + 0.2025 + 0.0900) / 3 = **0.105**.

**Prediction-evaluation limitations:** This `0.105` score is provisional because the original full `trace.jsonl` files were lost (`step-3361` raw-vs-trace check survives in [recovered/](evidence/official-76a1475/recovered/step-3361-usage-reconciliation-check.txt)), only `3` binary predictions are scored (`0` compactions occurred live, leaving compaction cache reset unexercised outside synthetic tests), and no real billing invoices exist (`actualBillingUsd: null`). In the separate `reproduction_76a1475` batch ([runs/](runs/README.md), [traces/](traces/README.md)), `Best` again had `0` physical switches (`39` `provider_history_incompatible` rejections) and `B` hit `HTTP 503`/`429` (`4/5` incomplete accounting, `pyinfra` completed `24` turns).
