# Step 2 live integration probe

This Docker experiment verified the Pi extension's single-session model switch on a read-only task. It was an integration probe outside scored SWE-rebench evaluation.

- Pi 1.8.0, Docker 29.9.3, OpenAI Codex OAuth, low thinking on both calls.
- gpt-6.2-sol handled the first request. Pi executed a successful read of the repository README. gpt-6.1-sol handled the tool continuation and returned the first heading.
- The calls share a run ID and have distinct request IDs. The second call records the previous model and the switch. Token counts are Pi-normalized provider telemetry. Both cache counters were zero on both calls. No subscription billing was measured.

The [sanitized Step 2 trace](step-2-live.jsonl) preserves the load marker and both call records. The retained fields exclude credentials, prompts, tool inputs and results, and raw provider output. Run `bash scripts/live-probe.sh` from the repository root to reproduce the experiment.

## Step 8D hosted Harbor practice

On December 11, 2026, the repository-owned CommonJS answer repair earned **1.0** with zero exceptions. The verifier confirmed the edit, successful isolated Node test, credential cleanup, and trace and ledger consistency. The sandbox test checked read-only workspace access, verifier and credential isolation, and denied network access. Harbor exported the trace, ledger, and native Pi trajectory. The host verifier passed against the export. The [sanitized evidence](step-8d-hosted-harbor.json) retains selected policy and accounting fields from those artifacts.

| Dispatch | Policy | Uncached input | Output | Latency | Reference USD |
|---|---|---:|---:|---:|---:|
| GPT-6.2 Sol, medium | Overrode economy recommendation at the sensitive-work floor | 574 | 30 | 2,750 ms | $0.001448 |
| GPT-6.2 Sol, medium | Approved | 618 | 18 | 1,699 ms | $0.001416 |
| GPT-6.2 Sol, medium | Approved | 651 | 26 | 2,273 ms | $0.001562 |
| **Total** | **0 switches** | **1,843** | **74** | **2,273 ms median** | **$0.004426** |

There were zero cache reads and writes. The receipt and ledger settled with no unknown calls, pending requests, or reservations. Actual billing remains unknown. Harbor's reported cost used the Pi catalog estimate in this run. This practice evidence stays outside `RESULTS.md`.
