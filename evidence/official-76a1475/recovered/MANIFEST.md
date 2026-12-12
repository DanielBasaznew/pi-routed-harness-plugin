# Recovered Original Official Evaluation Artifacts (`76a1475`)

This directory preserves every artifact from `/tmp/heldout-run-{A,B,Best}/` (`2026-12-12T03:13Z–04:05+03:00`, frozen commit `76a147565ab256bbd15021b68b71b6c1a77cfda3`, policy `benchmark-tuning-policy.json`) that survived the WSL restart / `/tmp` tmpfs loss via Antigravity's persisted conversation logs (`transcript_full.jsonl` and `.system_generated/steps/3333..3371/output.txt`, captured live at `2026-12-12T04:08–04:12+03:00`).

**Nothing in this directory is reconstructed or estimated.** Every file below is an exact verbatim extraction from the original read-only inspection session before `/tmp` cleared.

## Evidence Classification & Provenance Distinction

| Category | What Survived | Status |
|---|---|---|
| **1. Original verbatim config plans** | `benchmark-plan-A.json` (`4,696 B`), `benchmark-plan-B.json` (`4,696 B`), `benchmark-plan-Best.json` (`4,699 B`) extracted verbatim from `transcript_full.jsonl` lines `3342–3344` | Exact original JSON files (`policySha256`, `manifests`, `taskConfigs`, `codeRevision.files`, `runtimeSha256`) |
| **2. Live-captured raw inspection outputs** | `15` verbatim `.txt` files (`steps/3330..3371/output.txt`) printed while `/tmp/heldout-run-{A,B,Best}/` was live on disk | Verbatim partial/summary extracts: original `/tmp` directory listing & byte sizes, all `15` per-task summaries, `15` `task_receipt` JSONs, `109` `Best` call decision rows, sampled `requestId` transitions with `stayUsd`/`proposedUsd`/`horizon`, all `5` `Mode B` `HTTP 429` error payloads + `pi.txt` error tail JSON snippets, verifier stdout excerpts, `task_test` sandbox failure excerpts across `A`/`B`/`Best`, message-count check, and `0`-mismatch raw-vs-trace usage verification |
| **3. Derived record** | [../metrics.json](../metrics.json) and [../README.md](../README.md) | Derived report committed on `fix/audit-remediation` (`774c104`) from the `04:12+03:00` summary report |
| **4. Permanently unavailable / lost raw files** | Full `/tmp/heldout-run-{A,B,Best}/benchmark-summary.json`, full `result.json` (15 trials), full `agent/trajectory.json` and `agent/pi.txt` (15 trials), full `trace.jsonl` (especially `A` and `B` per-call records and complete unclipped `Best` `probeEstimate` fields), and `ledger/*.jsonl` | **Lost** on WSL restart (`tmpfs` `/tmp` wipe); **not** fabricated |

## File Inventory & SHA-256 Checksums

| File | SHA-256 | Source |
|---|---|---|
| [benchmark-plan-A.json](benchmark-plan-A.json) | `a104134a8f93ff98645a14b6b5c133ce10a823d374a3e5ca2001acd33ef96f38` | `transcript_full.jsonl` line `3343` (step `3335`) |
| [benchmark-plan-B.json](benchmark-plan-B.json) | `daf4d8b5f481817825f05184bd3fe2316fdea15dd5ecc3adf616f948e78cd94a` | `transcript_full.jsonl` line `3344` (step `3336`) |
| [benchmark-plan-Best.json](benchmark-plan-Best.json) | `aa2fdfa649f7cec687312d2086873bf65547c32f027ab00dc0ac8e47d6a8cfef` | `transcript_full.jsonl` line `3342` (step `3334`) |
| [step-3330-tmp-dir-listing.txt](step-3330-tmp-dir-listing.txt) | `34ec4b7b72553177d147874d4e33d7c89f59a425e0e867723eaa84036ebcd10d` | `steps/3330/output.txt` (`04:08+03:00`) |
| [step-3333-summary-and-provenance.txt](step-3333-summary-and-provenance.txt) | `63b415be68a9a95910cf5940bde98a65cfa377b8d955e9bbbc2d6c3301880435` | `steps/3333/output.txt` (`04:08+03:00`) |
| [step-3340-receipts-and-trace-counts.txt](step-3340-receipts-and-trace-counts.txt) | `4c960444a7ea43537252a42c0d4eed387ee61e56b0e645972e95002c114ca3b7` | `steps/3340/output.txt` (`04:09+03:00`) |
| [step-3345-best-routing-and-trajectories.txt](step-3345-best-routing-and-trajectories.txt) | `6141909c38451e710e10f480e827889688ed3e9cd4279cf3b280db3990cc42cb` | `steps/3345/output.txt` (`04:09+03:00`) |
| [step-3348-task-test-all-modes.txt](step-3348-task-test-all-modes.txt) | `6625ae4403bb4c8b1a1d7896d5be07786b0c9a807ec6cbf5eb55d9f7c7ea030a` | `steps/3348/output.txt` (`04:10+03:00`) |
| [step-3350-mode-b-http429-errors.txt](step-3350-mode-b-http429-errors.txt) | `7411f825d60f080c2bdba82a0153b1364a3cf70859ae1479cea0af811ce512d8` | `steps/3350/output.txt` (`04:10+03:00`) |
| [step-3351-verifier-failures-A-Best.txt](step-3351-verifier-failures-A-Best.txt) | `2d3a67127f2309afce0548e36f67e5aad439322f10fcae6668e1ee8cc56bf478` | `steps/3351/output.txt` (`04:10+03:00`) |
| [step-3356-aggregate-and-predictions-check.txt](step-3356-aggregate-and-predictions-check.txt) | `400eef092db944a834da8854d38d559fae7f65696e27a3220ad60fcea0cebbd0` | `steps/3356/output.txt` (`04:11+03:00`) |
| [step-3357-verifier-tails-B-ytmusicapi-A-fusesoc.txt](step-3357-verifier-tails-B-ytmusicapi-A-fusesoc.txt) | `fc80860882705c78d318fbacd36d4c92fad73852ad3cd52ea93701f41dda2b1a` | `steps/3357/output.txt` (`04:11+03:00`) |
| [step-3359-message-count-check.txt](step-3359-message-count-check.txt) | `2a41263866204e89af169af841a600b6139aed2080ec7f38bc63d64608b1153d` | `steps/3359/output.txt` (`04:11+03:00`) |
| [step-3361-usage-reconciliation-check.txt](step-3361-usage-reconciliation-check.txt) | `77a385dff8c9dbd9c8e74709baca6e52bf1870e2f2310ec1afcd560b5b7847a4` | `steps/3361/output.txt` (`04:11+03:00`) |
| [step-3364-sandbox-task-test-failures.txt](step-3364-sandbox-task-test-failures.txt) | `1ca5ac3a3980bfc6755884acb57932d9ce65257a86fa333aed3b33955b1d538a` | `steps/3364/output.txt` (`04:12+03:00`) |
| [step-3368-best-decision-transitions-and-errors.txt](step-3368-best-decision-transitions-and-errors.txt) | `e623bf286bd574372d9c61057491e0bc1f069447b060d6a7c8be4532d6f56565` | `steps/3368/output.txt` (`04:12+03:00`) |
| [step-3370-reasoning-tokens-and-cost-deltas.txt](step-3370-reasoning-tokens-and-cost-deltas.txt) | `a91a6e9b6ab0b9af0b95c459e9e65a7718b3625a19e1b4a4ceaa49e316b376b8` | `steps/3370/output.txt` (`04:12+03:00`) |
| [step-3371-fusesoc-copier-routing-triggers.txt](step-3371-fusesoc-copier-routing-triggers.txt) | `dd8eb5666ebbf200d151a8807bbb97c91ff1a9e2f350a71138fea308fd80b646` | `steps/3371/output.txt` (`04:12+03:00`) |
