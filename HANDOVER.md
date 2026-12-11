# Routed Harness Handover

## Objective & Constraints

Pi `1.8.0` extension (`routed-harness/auto` and `routed-harness/coding`) selecting provider/model, thinking effort, and bounded fresh-context subtasks per turn through Harbor `0.28.0`. Two independently selectable deterministic engines (`rules` and `weighted` via `ROUTED_HARNESS_ENGINE`) advise through the shared `RoutingEngine` interface; `src/policy.ts` enforces allowlists, sensitive/unknown floors, phase-aware escalation and recovery, provider-history compatibility, cache-aware switching/effort retention, budgets, reference accounting, and latency targets while emitting sanitized traces and task receipts.

Preservation constraints: keep pinned Pi `1.8.0` and Harbor `0.28.0`; leave `PREDICTIONS.md`, `HELDOUT.md`, `RESULTS.md`, `interim/`, and preserved `/tmp/adaptive-exp-*`, `~/.cache/harbor/step9d-*`, `evidence/integration-probe/`, `evidence/adaptive-experiment/`, `evidence/adaptive-experiment-v3/`, and `evidence/provenance/` evidence untouched; keep real credentials strictly in `/dev/shm` tmpfs.

## Completed Work & Architecture Summary

- **Stages 1–3B & Live Best v3 (`evidence/adaptive-experiment-v3/`):**
  - Provenance persistence (`benchmark_config.py`, `scripts/harbor-benchmark.py`, `benchmark_results.py`, `evidence/PROVENANCE.md`, `evidence/provenance/`), `task_read_many`, and compact `task_test` / `task_test_output`.
  - Trusted `workspaceRevision` + SHA-256 `failureFingerprint` 6-phase failure escalation (`pre_edit_reproduction`, `post_edit_repair_failure`, `repeated_no_progress`, `newly_introduced_regression`, `environment_failure`, `genuine_recovery`).
  - Stage 3A warm-effort cache retention (`stay_cheaper_or_equal` for discretionary same-model thinking reductions) and `predictedCacheLoss` vs `observedCache` accounting.
  - Stage 3B separate `RoutingContext.scope` for verified-ordinary `economy@low`, `outputTokensByThinking` effort-indexed rate cards, `estimationBasis` receipts, and live `Best v3` passing (`$0.01802212` ref, `-49.63%` USD and `-94.93%` reasoning tokens vs `Best v2`).
- **Phase 1 — Atomic multi-hunk `task_patch` (`src/coding-task.ts`, `tests/coding-task.test.mjs`):**
  - `task_patch` now validates and applies multiple non-overlapping unique `oldText -> newText` replacements within the same file (in any source order) as a single atomic write alongside cross-file batches, while rejecting overlapping/identical/missing spans, `create` + edit conflicts, and unauthorized/escaping paths before mutating any file or incrementing `workspaceRevision`. Pinned A/B/Best tool schemas stay identical.
- **Phase 2 — Work-aware routing (`src/routing-context.ts`, `src/engines.ts`):**
  - Both `rules` and `weighted` remain swappable behind `RoutingEngine` and now classify observable `workType` (`routine_exploration`, `summarization_documentation`, `straightforward_implementation`, `complex_debugging`, `verification_recovery`, `sensitive`, `unknown`) and action counters (`readTools`, `editTools`, `testTools`, `editedFiles`, `repeatedFileEdits` without passing tests, `diagnostics.latestAction`) without trusting prompt security keywords or speculating on ambiguous requests. `policy.ts` continues enforcing sensitive and unknown floors *after* the engine's recommendation.
- **Phase 3 — Bounded autonomous delegation (`task_delegate` in `src/subtask.ts`, `src/index.ts`, `src/coding-task.ts`, `harbor_adapter.py`, `scripts/local-coding-task.mjs`):**
  - Exposed bounded agent-callable `task_delegate` via Pi `1.8.0` `ModelRegistry.streamSimple()` and `ExtensionToolContext`, sharing delegation planning/execution with `/delegate`.
  - Preserves parent model, transcript, and prefix cache (`parentMessagesCopied: 0`, `tools: []`), blocks recursive delegation and pinned baseline (`A`/`B`) execution (`benchmark_pinned_disabled`), checks snapshot path permissions and `ScopeTracker`, compares cold child + return-token cost against direct parent execution (`compareDelegationEconomics`, blocking `delegation_uneconomical` on same-tier/sensitive/tiny specs), and reconciles child reservations/spend into parent `TaskBudget` and `task_receipt.delegations`.
- **Phase 4 — Assignment alignment & deferred optional items:**
  - Verified both deterministic engines (`rules`, `weighted`) swap cleanly behind `RoutingEngine` / `evaluatePolicy`.
  - **Optional future investigation (not installed/integrated):** `pi-jev-router` (Jev) — noted as an optional hosted LLM router comparison candidate after core deterministic routing and held-out verification; not installed or wired in this repository.
  - **Deferred Stage 4:** Multi-turn amortized horizon forecasting (`H = min(horizonTurns, remainingTurns)`) remains intentionally deferred until Phases 1–3 are live-verified on non-held-out tasks.

## Limitations & Next Action

- Phases 1–3 (`task_patch` multi-hunk edits, `workType` routing, `task_delegate` economic gating) are offline-verified; hosted multi-task evaluation (and official `HELDOUT.md` / `RESULTS.md` once held-out task IDs are released) has not yet been run on the updated plugin.
- **Exact Next Action:** Run the hosted non-held-out `adaptive_interval_merge` practice check or wait for the official held-out SWE-rebench IDs to run `A`, `B`, and `Best` through `scripts/harbor-benchmark.py`.
