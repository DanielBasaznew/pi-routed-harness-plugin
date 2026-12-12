# Memo to Copperline VP of Engineering

**To:** VP of Engineering, Copperline | **From:** Internal Agent Tooling Team | **Date:** 2026-12-12

## Recommendation

**Do not enable cross-model routing in production yet.** Keep engineers pinned on `gpt-6.2-sol@medium` by default, or restrict opt-in trials to same-model thinking-effort adaptation after pacing/retry controls are verified. On original held-out tasks, the router showed lower published reference cost (`-12.51%`, `actualBillingUsd: null`) only alongside same-model thinking-effort changes—with zero physical model switches—and higher reference cost than pinned frontier execution on three of five repositories.

## What Routing Saved and Cost (Original `76a1475`, [HELDOUT.md](HELDOUT.md))

| Configuration | Passed | Cost / Pass (`Ref USD`) | Cache Hit | Med Latency | Mean Wall | Sw / Effort | Accounting |
|---|---:|---:|---:|---:|---:|---:|---|
| **A** (`gpt-6.2-sol@medium`) | `1/5` (`20%`) | `$0.78038` | `89.80%` | `2,773.5 ms` | `247.2 s` | `0 / 0` | `5/5` |
| **B** (`gemini-3.5-flash-lite@low`) | `0/5` (`0%`) | **Undefined** (`$0.15456` partial) | `73.86%` | `993.5 ms` | `102.7 s` | `0 / 0` | `0/5` (`HTTP 429`) |
| **Best** (`weighted`, policy `0.3.0`) | `1/5` (`20%`) | `$0.68277` (`-12.51%` vs `A`) | `85.56%` | `2,523.0 ms` | `225.9 s` | `0 / 8` | `5/5` |

- **Zero model switches:** Unknown Turn-1 scope forced `gpt-6.2-sol@medium`. Because Pi `1.8.0` cannot replay Gemini's `thoughtSignature` across providers, `provider_history_incompatible` blocked all switches to Gemini; the observed `-12.51%` reference-cost difference occurred alongside effort changes (`low`/`medium`/`high`), though `5` single-attempt tasks cannot separate effort effects from run-to-run variation.
- **Task variance:** `Best` saved on `copier` (`-42.60%`) and `hermes-webui` (`-50.35%`) but cost **more** than `A` on `pyinfra` (`+32.80%`), `fusesoc` (`+33.31%`), and `ytmusicapi` (`+15.69%`). Separate practice runs (`REMEDIATION.md`) cost `+28.7%` more with switching due to cold prefix re-reads.
- **Disclosures:** All USD values are published reference estimates (`actualBillingUsd: null`; no actual provider charges observed under Codex OAuth and Gemini Free Tier). Mode `B` stalled on `HTTP 429` (`maxRetries: 0`). Verifier `NO_NETWORK` failed `fusesoc` and `ytmusicapi`, and sandbox `task_test` failed across repos. Original `/tmp` raw files were lost on restart ([evidence/official-76a1475](evidence/official-76a1475/README.md), [recovered](evidence/official-76a1475/recovered/MANIFEST.md)); a faithful `76a1475` reproduction ([runs/](runs/README.md), [traces/](traces/README.md)) matched `1/5` passes and `0` switches (`-20.20%` reference cost).

## What Engineers See & How to Turn It Off

- **Visibility:** Plain-word rules ([POLICY.md](POLICY.md)) enforced outside engines (`src/policy.ts`), per-decision JSONL records, `/route` showing the active choice, rule fired, and stay-vs-switch estimate, plus an end-of-task receipt with model mix, cost, cache hit rate, and counterfactual pinned-`A` estimate.
- **Off switch:** Routing is opt-in. **`/route off`** stops routing and pins one model, in `auto` and coding mode. Long sessions can now compact. Both were fixed after the evaluations and are tested offline only. Everyday interactive coding is still not supported ([KNOWN_GAPS.md](KNOWN_GAPS.md)).
