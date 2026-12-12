# Failures

Failures of this plugin seen in its own runs. Held-out failures and the Brier score are added after the official runs.

## Seen in practice runs

| Failure | Where | Cause | Matches a prediction? |
|---|---|---|---|
| Run stopped after its first call with unknown accounting | Smoke trial 1 (2026-12-12) | The output cap copied the request in a way that destroyed Gemini's cancel signal, and wrote the limit to an unused field | No |
| First failed repair reported as repeated failure | Smoke trial 2, call 8 | The reproduction run was counted as a repair attempt | No |
| Classifier timed out and the run was blocked | Jev practice (`evidence/jev-experiment/README.md`) | The timeout left one call with unknown cost, which blocks further spending | No: usage was missing, not misread |
| Routing cost more than the pinned frontier model | Practice trials 03 and 04 | Extra economy calls, then a cold re-read of the conversation after switching | No: the loss was priced before the switch and no compaction occurred |

## Predictions so far

| Scenario | Forecast | Seen in practice? |
|---|---:|---|
| Routing policy drift | 0.15 | No |
| Prompt-cache loss after compaction | 0.45 | No compaction occurred |
| Usage-accounting drift | 0.30 | No: every receipt matches the cost recomputed from its trace |
