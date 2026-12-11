# Routed Harness handover

## Objective

Build a Pi extension that selects the model and thinking effort per call and for fresh-context subtasks. The two interchangeable engines advise. A shared policy enforces allowed models, sensitive-work floors, escalation, recovery, switching rules, task budgets, and latency. Compare the cost of staying and switching, account for cache loss and compaction, and emit per-call traces and task receipts. Provide `/route` and `/route off`.

Assignment sources are the brief, Interim handout, and Final rubric under `Technical Challenge/`. Interim requires the repository link and commit, the admitted world and complete scenario bundles including sealed halves, admission evidence, sources, and the original predictions. Final requires the repository link and final commit, plus reproducible Pi and Harbor commands and evidence-backed results.

## Completed through Step 8

| Step | Work and entry points |
|---|---|
| 1 | Inspected Pi 1.8.0 and its virtual-model API, Harbor 0.28.0, the assignment, and benchmark constraints. |
| 2 | Fixed A-to-B tool-follow-up probe in `src/index.ts`, reproduced with `scripts/live-probe.sh`. |
| 3–4 | Rule-based and weighted engines in `src/engines.ts`, signals in `src/routing-context.ts`, shared enforcement in `src/policy.ts` and `policy.json`. |
| 5 | Cache economics, task budget and latency in `src/cost.ts`, scope tracking in `src/scope.ts`. |
| 6 | Bounded fresh-context delegation in `src/subtask.ts` using Pi's model registry. The child sees explicit snapshots, zero parent messages, and zero tools. The parent ledger handles reservations and reconciliation. Hosted child dispatch remains disabled. |
| 7 | Durable journal in `src/ledger-journal.ts`, opt-in `routed-harness/auto`, route controls and receipts, and a bounded reference-only hosted probe. Kept fixed and shadow modes. The shared launcher prompt lives in `src/probe-task.ts`. |
| 8A–8B | Inspected Harbor, then added `harbor_adapter.py` and the repository-owned `harbor_smoke/` fixture. The adapter stages locked Pi and local extensions through Harbor's preinstalled-agent lifecycle and `build_cli_flags()`, with MCP disabled. Harbor retains its native session logging and trajectory conversion. |
| 8C–8D | Added manifest-confined coding tools, Bubblewrap isolation inside Harbor Docker, and tmpfs credential provisioning. Verified the repository-owned hosted practice task with the weighted engine and settled reference accounting. |

## Checkpoint and verified evidence

- Latest pushed `main` and `origin/main` checkpoint is `08357a92dfd1e2f588085fbe1524f570136267c3` at [GitHub](https://github.com/DanielBasaznew/pi-routed-harness-plugin). Step 8 changes remain uncommitted.
- Step 7C hosted weighted probe dispatched `google/gemini-3.5-flash-lite` at low, denied a protected sentinel read, then dispatched `openai-codex/gpt-6.2-sol` at medium after the policy override. The receipt reconciled 2,181 input and 73 output tokens, zero cache reads/writes, and a $0.0035078 reference estimate. Actual billing was unknown. See `evidence/integration-probe/step-7c-live.jsonl` and `step-7c.md`.
- Step 8B ran one no-network Docker trial with local providers, reward 1.0 and zero exceptions. It verified extension loading, protected-read denial, policy-approved switching, a settled receipt, and host export of the trace and ledger. Harbor generated its native trajectory. See `evidence/integration-probe/step-8b-harbor-smoke.jsonl`, `step-8b-harbor-result.json`, and the command in `harbor_smoke/README.md`. Usage and rates are synthetic.
- Step 8D earned reward 1.0 with zero exceptions. The host verifier confirmed sandbox success and the exported trace, ledger, and trajectory. Three GPT-6.2 Sol dispatches at medium reconciled 1,843 uncached input and 74 output tokens, zero cache reads and writes, and $0.004426 in reference cost. Actual billing is unknown. [Sanitized evidence and per-call results](evidence/integration-probe/README.md#step-8d-hosted-harbor-practice)

## Before Step 9

- **Benchmark-capable confinement.** The hosted adapter is tied to the repository-owned practice workspace and prompt. The tools expose exact allowlisted UTF-8 file reads and replacements, plus named Node tests over a bounded snapshot. The official brief calls for real repository repair evaluated with each repository's own tests in a clean container. Add bounded repository discovery, patch operations and isolated project-native test execution while preserving workspace confinement, network isolation, and credential and verifier protection. Qualify the workflow on a representative non-held-out SWE-rebench task.
- **Comparable A, B and Best entry points.** Provide a reproducible Harbor command for each configuration on an official task-ID list. Use the same task environment and tool permissions for A at default effort on the strongest model, B pinned to the cheapest, and Best using the selected router. Preserve the official list unchanged and keep practice runs outside `RESULTS.md`.
- **Paid-price evidence.** Document the required two-provider, 3× per-token spread on a defensible basis and establish a way to reconcile the prices actually paid by token category for all three configurations. Step 8D verifies reference estimates only. Confirm the runs produce the required pass counts, cost per passed task, cache hit rate, median call latency, wall time, and switch counts.

Preserve `PREDICTIONS.md`, the supplied held-out list, sealed assessment files, and unrelated Delivery Challenge work. Keep held-out tasks out of tuning and preserve the pinned Pi and Harbor versions.
