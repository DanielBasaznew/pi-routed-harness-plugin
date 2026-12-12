# Recovered logs of the original evaluation (`76a1475`)

The raw trial files were lost when WSL restarted. These are exact, unedited captures of commands that were run on them between 04:08 and 04:12 EAT on 2026-12-12, while they still existed. Nothing is reconstructed.

| File here | Shows |
|---|---|
| [step-3330](step-3330-tmp-dir-listing.txt) | Directory listing of the original runs |
| [step-3333](step-3333-summary-and-provenance.txt) | Result, tokens, cost, latency, wall time and accounting of all 15 trials, with configuration hashes |
| [step-3356](step-3356-aggregate-and-predictions-check.txt) | Totals and the prediction checks |
| [step-3359](step-3359-message-count-check.txt) | Message and call counts |
| [step-3361](step-3361-usage-reconciliation-check.txt) | Raw usage against traced usage |
| [step-3370](step-3370-reasoning-tokens-and-cost-deltas.txt) | Reasoning tokens and cost differences |

The other 12 files (the three `benchmark-plan-*.json` files, receipts, routing decisions of the original Best runs, verifier and HTTP 429 output), the derived `metrics.json` and all SHA-256 checksums are unchanged in [commit `80c0806`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/tree/80c0806a3301aa628f87e4b599c6995cf07012e5/evidence/official-76a1475/recovered).

**Lost for good:** the full Harbor `result.json`, `trajectory.json`, `pi.txt`, `trace.jsonl` and ledger files.
