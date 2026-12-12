# Failures

Failures of this plugin seen in its own runs. The official section comes from a surviving analysis, because the raw files were lost ([evidence/official-76a1475](evidence/official-76a1475/README.md)).

## Seen in practice runs

| Failure | Where | Cause | Matches a prediction? |
|---|---|---|---|
| Run stopped after its first call with unknown accounting | Smoke trial 1 (2026-12-12) | The output cap copied the request in a way that destroyed Gemini's cancel signal, and wrote the limit to an unused field | No |
| First failed repair reported as repeated failure | Smoke trial 2, call 8 | The reproduction run was counted as a repair attempt | No |
| Classifier timed out and the run was blocked | [Jev practice](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/evidence/jev-experiment/README.md) | The timeout left one call with unknown cost, which blocks further spending | No: usage was missing, not misread |
| Routing cost more than the pinned frontier model | Practice trials 03 and 04 | Extra economy calls, then a cold re-read of the conversation after switching | No: the loss was priced before the switch and no compaction occurred |

## Seen in the first official evaluation (`76a1475`)

| Failure | Where | Cause | Matches a prediction? |
|---|---|---|---|
| Run stopped with unknown accounting | All five B trials | Gemini HTTP 429 with no pacing or retries | No: usage was missing, not misread |
| Best never used the economy model | All five Best trials | Unknown scope sent the first call to Sol; its tool history then blocked Gemini | No: the floor worked as written |
| The in-session test tool could not run the suite | `copier`, `hermes-webui`, `fusesoc`, `ytmusicapi` | Missing `git`, home directory or `auth` package; time or output limit | No |
| Best cost more than A | `fusesoc` +33%, `pyinfra` +33%, `ytmusicapi` +16% | High effort and extra calls on the last two; more uncached input on `fusesoc` | No compaction occurred |

## Seen in the reproduction (`76a1475`)

| Failure | Where | Cause | Matches a prediction? |
|---|---|---|---|
| Run stopped with unknown accounting | Four of five B trials | Gemini HTTP 503 (three) and 429 (`ytmusicapi`) with no pacing or retries | No: usage was missing, not misread |
| Best never used the economy model | All five Best trials | Same as the first evaluation; Gemini rejected 39 times | No: the floor worked as written |
| Best cost more than A | `copier` +4.8% | Lower cache hit rate (67% against 87%) | No compaction occurred |

## Seen in "Best, after fix" (`cf3859d`)

| Failure | Where | Cause | Matches a prediction? |
|---|---|---|---|
| The router stopped a task after two calls, before any edit | `fusesoc` | One 37.4 s reply moved the two-call median latency to 20,422 ms, over the 20,000 ms limit. Sol was the only eligible model, so nothing was left to run | No: the rule worked as written, but two samples are too few to stop a task |
| A denied search forced the frontier model for the rest of the task | `hermes-webui`, call 6 | One refused path makes the scope unknown, and it never recovered | No: the floor was applied, not bypassed |
| The in-session test run failed in all four tasks that reached it | `copier`, `hermes-webui`, `ytmusicapi`, `pyinfra` | No `git`; blocked `auth` modules (two tasks); collection errors in 31 files on `pyinfra` | No |
| Cost estimates too high overall, and cache reuse wrongly expected on the second call after the switch | All tasks; `hermes-webui` call 7 | Output estimates run high; that second call read nothing from the cache | No: no compaction occurred |

The home-directory error from the first evaluation did not come back, but `hermes-webui` then failed on a blocked `auth` module instead, so that fix did not make its tests run.

## Predictions against actual results

[PREDICTIONS.md](PREDICTIONS.md) is unchanged since commit `e2eed78`, pushed on Wednesday 2026-12-09 at 07:30 UTC, before the 20:00 UTC deadline and before any plugin run. What the system actually did is recorded here, not there.

| Scenario | Forecast | Original (303 calls, recovered logs) | Reproduction (283 calls, `runs/A`, `B`, `Best`) | Best, after fix (98 calls, `runs/best-after-fix`) | Happened? | (p - y)^2 |
|---|---:|---|---|---|---:|---:|
| Routing policy drift | 0.15 | 0 calls below a floor | 0 of 109 Best calls below a floor | 0 of 98 | 0 | 0.0225 |
| Prompt-cache loss after compaction | 0.45 | 0 compactions | 0 compactions (one cache epoch per run) | 0 compactions | 0 | 0.2025 |
| Usage-accounting drift | 0.30 | 0 token mismatches | 15 of 15 receipts equal the traced usage; 4 B calls reported no usage | 5 of 5 receipts equal the traced usage | 0 | 0.0900 |

A and B are pinned runs, so no floor applies to them. No practice run showed any of the three either.

**Why they did not happen.**
- **Policy drift:** one loader validates the policy, and floors are applied after the engine answers.
- **Cache loss:** this was the biggest miss, and the result says little about forecasting. The evaluated versions cancelled compaction in routed sessions, so this failure could not happen in any evaluated run. That limit was removed later ([KNOWN_GAPS.md](KNOWN_GAPS.md#compaction)); no run has tested the replacement. Runs also stop at 24 turns. An earlier version of this file gave only the turn limit as the reason.
- **Accounting drift:** usage for both providers arrives already normalized by Pi's adapters, whose version is pinned, and no field changed during the week.

**A check that first looked like a mismatch.** The [first summary](evidence/official-76a1475/recovered/step-3356-aggregate-and-predictions-check.txt) of the original runs printed `usageMismatches` of 2 for A and 3 for Best. These are five runs stopped at the turn limit, each with one extra message of zero tokens ([25 messages, 24 calls](evidence/official-76a1475/recovered/step-3359-message-count-check.txt)). Comparing tokens found [no difference](evidence/official-76a1475/recovered/step-3361-usage-reconciliation-check.txt).

**Two admitted scenarios have no forecast.** Five scenarios passed Admission, but the predictions cover three. `alt-usage-commit-mode-drift` and `alt-usage-hot-key-partition` were added later, without a probability. None has been added afterwards, and they are not in the score. Both describe faults in a streaming usage pipeline that this plugin does not have.

With all three outcomes at 0, the Brier score is (0.0225 + 0.2025 + 0.0900) / 3 = **0.105**.

**Prediction-evaluation limitations:** This `0.105` score is provisional because the original full `trace.jsonl` files were lost (`step-3361` raw-vs-trace check survives in [recovered/](evidence/official-76a1475/recovered/step-3361-usage-reconciliation-check.txt)), only `3` binary predictions are scored (`0` compactions occurred live, leaving compaction cache reset unexercised outside synthetic tests), and no real billing invoices exist (`actualBillingUsd: null`). In the separate `reproduction_76a1475` batch ([runs/](runs/README.md), [traces/](traces/README.md)), `Best` again had `0` physical switches (`39` `provider_history_incompatible` rejections) and `B` hit `HTTP 503`/`429` (`4/5` incomplete accounting, `pyinfra` completed `24` turns). "Best, after fix" does not change the score: across its 98 calls no call ran below its floor, every receipt matches its trace, and no compaction occurred.
