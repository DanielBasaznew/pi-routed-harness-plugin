# Step 2 live integration probe

This Docker experiment verified the Pi extension's single-session model switch on a read-only task. It was an integration probe outside scored SWE-rebench evaluation.

- Pi 1.8.0, Docker 29.9.3, OpenAI Codex OAuth, low thinking on both calls.
- gpt-6.2-sol handled the first request. Pi executed a successful read of the repository README. gpt-6.1-sol handled the tool continuation and returned the first heading.
- The calls share a run ID and have distinct request IDs. The second call records the previous model and the switch. Token counts are Pi-normalized provider telemetry. Both cache counters were zero on both calls. No subscription billing was measured.

The [sanitized Step 2 trace](step-2-live.jsonl) preserves the load marker and both call records. The retained fields exclude credentials, prompts, tool inputs and results, and raw provider output. The script that ran it is [live-probe.sh](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/scripts/live-probe.sh).

## Step 8D hosted Harbor practice

On December 11, 2026, the repository-owned CommonJS answer repair earned **1.0** with zero exceptions. The verifier confirmed the edit, successful isolated Node test, credential cleanup, and trace and ledger consistency. The sandbox test checked read-only workspace access, verifier and credential isolation, and denied network access. Harbor exported the trace, ledger, and native Pi trajectory. The host verifier passed against the export. The [sanitized evidence](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/evidence/integration-probe/step-8d-hosted-harbor.json) retains selected policy and accounting fields from those artifacts.

| Dispatch | Policy | Uncached input | Output | Latency | Reference USD |
|---|---|---:|---:|---:|---:|
| GPT-6.2 Sol, medium | Overrode economy recommendation at the sensitive-work floor | 574 | 30 | 2,750 ms | $0.001448 |
| GPT-6.2 Sol, medium | Approved | 618 | 18 | 1,699 ms | $0.001416 |
| GPT-6.2 Sol, medium | Approved | 651 | 26 | 2,273 ms | $0.001562 |
| **Total** | **0 switches** | **1,843** | **74** | **2,273 ms median** | **$0.004426** |

There were zero cache reads and writes. The receipt and ledger settled with no unknown calls, pending requests, or reservations. Actual billing remains unknown. Harbor's reported cost used the Pi catalog estimate in this run. This practice evidence stays outside `RESULTS.md`.

## Step 9D hosted `/delegate` verification

On December 11, 2026, containerized fresh-context delegation ([hosted-delegate-verify.py](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/scripts/hosted-delegate-verify.py) `--policy benchmark-tuning-policy.json --execute`, artifacts copied from `/tmp/routed-delegate-verify-pwzzwg3v/`) passed end-to-end with zero exceptions:

- **Parent (`routed-harness/auto`):** Dispatched 2 `openai-codex/gpt-6.2-sol` (`medium`) calls (`630` + `4,015` uncached input tokens, `29` + `5` output tokens, `2,085 ms` and `1,809 ms`, `\$0.00155` + `\$0.00808` = `\$0.00963` reference USD, `accountingComplete: true`) under `unknown_scope_sensitive_floor` and `hold_frontier_until_recovery`.
- **Child (`/delegate`):** Executed on `google/gemini-3.5-flash-lite` (`medium`) despite OpenAI `toolCall` history in the parent transcript because fresh context copied zero parent messages (`parentMessagesCopied: 0`, `tools: []`, `maxOutputTokens: 256`, `scope: "ordinary"`): `status: "completed"`, `64` input, `209` output, `1,627 ms`, `\$0.0005417` reference USD (`\$0.3152128` reservation released cleanly).
- **Reconciled total:** Combined [trace](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/evidence/integration-probe/step-9d-delegate-verify.jsonl) and [ledger](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/evidence/integration-probe/step-9d-delegate-ledger.jsonl) settled at `\$0.0101717` reference USD (`4,709` input, `243` output, `unknownCalls: 0`, `pendingCalls: 0`, `reservedUsd: 0`). Actual billing remains unknown.
