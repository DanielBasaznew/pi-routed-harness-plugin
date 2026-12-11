# Routed Harness Handover

## Objective & Constraints

Pi extension (`routed-harness/auto` and `routed-harness/coding`) selecting provider/model, thinking effort, and fresh-context `/delegate` subtasks per turn. `src/engines.ts` (`rules` / `weighted`) advises; `src/policy.ts` enforces allowlists, sensitive floors, failure escalation, recovery, switching, budgets, reference accounting, and latency targets while emitting sanitized traces and task receipts.

Preservation constraints: keep pinned Pi `1.8.0` and Harbor `0.28.0`; leave `PREDICTIONS.md`, `HELDOUT.md`, sealed assessments, held-out tasks, `interim/` Delivery Challenge deliverables, and preserved `/tmp/` / `~/.cache/harbor/` evidence untouched; keep real credentials solely in `/dev/shm` tmpfs.

## Completed Work & Important Technical Decisions

- **Prior checkpoint (`ddacfb3` on `main` / `origin/main`):** Steps 1–8D (`src/` core, `harbor_adapter.py`, `harbor_credentials.py`, `harbor_smoke/`, `harbor_coding_smoke/`).
- **Step 9B & 9C coding/benchmark infrastructure:** Bounded workspace tools (`task_list`, `task_search`, `task_read`, `task_patch`) and Bubblewrap + seccomp `task_test`, plus Harbor `A`/`B`/`Best` orchestration (`benchmark_config.py`, `benchmark_results.py`, `scripts/harbor-benchmark.py`, `harbor_adapter.py`).
- **Step 9D qualification & routing fixes:** Preserved custom non-held-out `spulec__freezegun-582` practice runs (`A-3`: `1.0`, `$0.0574268` ref; `B`: `0.0`, `$0.01744156` ref; `Best`: `1.0`, `$0.0512476` ref, `0` switches; `Best-v4`: `1.0`, `11` calls, `$0.0422368` ref, `-26.45%` vs `A-3`; all actual billing `null`/unknown). Decoupled `unknown_scope_sensitive_floor` overrides from `frontierEscalated`, structured `CodingToolOutcome`, added `benchmark-tuning-policy.json` (`cacheMode: "read"`, `ttlMs: 300000`, `gpt-6.2-sol:low` at `3155 ms`), added `src/provider-history.ts` (`provider_history_incompatible`), and added Pi `1.8.0` preflight checks.
- **Hosted `/delegate` verification passed:** Preserved sanitized evidence in [evidence/integration-probe/step-9d-delegate-verify.jsonl](evidence/integration-probe/step-9d-delegate-verify.jsonl) and [step-9d-delegate-ledger.jsonl](evidence/integration-probe/step-9d-delegate-ledger.jsonl) (`2` GPT parent calls `$0.00963` ref + `1` fresh Gemini child call `$0.0005417` ref, `parentMessagesCopied: 0`, `$0.0101717` ref total, `unknownCalls: 0`, actual billing `null`).
- **Adaptive model-switching practice experiment (`adaptive_interval_merge`, completed & preserved):**
  - Added structurally verified opt-in `verifiedScope?: "ordinary"` (`classifyConfinedScope` in `src/scope.ts`, `src/coding-task.ts`, `src/index.ts`), `harbor_adaptive_experiment/` (custom practice task outside official held-out evaluation), cache-loss telemetry in `benchmark_results.py`, and `scripts/compare-adaptive-experiment.py`.
  - Executed hosted practice comparison under `benchmark-tuning-policy.json` ([evidence/adaptive-experiment/](evidence/adaptive-experiment/README.md)): `A` (`GPT-only`: `reward 1.0`, `6` calls, `0` switches, `$0.023006` ref, `accountingComplete: true`, `actualBillingUsd: null`) and `Best` (`adaptive`: `reward 1.0`, `9` calls, `1` genuine Gemini->GPT switch at Call 6, `$0.0272643` ref, `accountingComplete: true`, `actualBillingUsd: null`) both passed.
  - *Key finding (`+18.51%` reference cost in `Best`):* `Best` spent `$0.0033171` ref across 5 Gemini calls, but Gemini read 3 files sequentially (Calls 2–4 vs GPT's batched Call 2) and ran `task_test("unit")` on unedited buggy code (Call 5). Immediate `failure_escalation` on that pre-edit baseline reproduction test switched Call 6 to cold `gpt-6.2-sol@high` carrying the longer 5-turn prefix (`$0.0239472` GPT ref spend alone, exceeding `A`'s 6 calls).

## Verified Evidence

- **Offline regression checks:** Node `78` tests (`74` passed, `0` failed, `4` skipped for Bubblewrap/curated-pytest namespaces), Python `13` tests passed, Pi `1.8.0` `coding` `--list-models` exited `0`, `harbor-benchmark.py` `A`/`Best` dry-runs exited `0`.
- **Custom practice runs (distinct from official held-out evaluation; all costs are published reference estimates, actual billing unknown):** `evidence/integration-probe/` (Step 7C, 8B, 8D, 9D `/delegate`) and `evidence/adaptive-experiment/` (`adaptive_interval_merge` A vs Best). Prior failures preserved in `~/.cache/harbor/step9d-run-{A,A-2,Best-v2,Best-v3}` and `/tmp/routed-delegate-verify-t96gy_92/`.

## Included Checkpoint Files & Remaining Workspace State

- **Updated tracked files (`23`):** `DESIGN.md`, `HANDOVER.md`, `POLICY.md`, `README.md`, `evidence/integration-probe/README.md`, `harbor_adapter.py`, `harbor_credentials.py`, `scripts/hosted-coding-practice.py`, `scripts/local-coding-task.mjs`, `src/coding-task.ts`, `src/cost.ts`, `src/engines.ts`, `src/index.ts`, `src/policy.ts`, `src/probe-task.ts`, `src/routing-context.ts`, `src/scope.ts`, `src/subtask.ts`, `tests/active-routing.test.mjs`, `tests/coding-task.test.mjs`, `tests/cost-scope.test.mjs`, `tests/harbor_credentials_test.py`, `tests/subtask.test.mjs`.
- **Added Technical Challenge entries (`13`):** `benchmark-tuning-policy.json`, `benchmark_config.py`, `benchmark_results.py`, `evidence/adaptive-experiment/`, `evidence/integration-probe/step-9d-delegate-ledger.jsonl`, `evidence/integration-probe/step-9d-delegate-verify.jsonl`, `harbor_adaptive_experiment/`, `scripts/calibrate-latency.py`, `scripts/compare-adaptive-experiment.py`, `scripts/harbor-benchmark.py`, `scripts/hosted-delegate-verify.py`, `src/provider-history.ts`, `tests/benchmark_config_test.py`.
- **Remaining uncommitted unrelated files:** `interim/alternative/` (left untouched).

## Unresolved Blockers & Open Items

1. **Routing policy refinement:** Distinguish pre-edit baseline reproduction test failures from post-edit repair failures in the routing policy before official held-out runs.
2. **Held-out exclusion confirmation:** Confirm `spulec__freezegun-582` is absent once official held-out tasks are released.
3. **Final rubric deliverables:** Document paid-price billing evidence for the two-provider `>= 3x` per-token spread and complete `RESULTS.md`, `CLAIMS.md`, `FAILURES.md`, `KNOWN_GAPS.md`, and `MEMO.md` after official held-out evaluation runs.

## Exact Next Action

Distinguish pre-edit baseline reproduction test failures from post-edit repair failures in the routing policy before official held-out evaluation.
