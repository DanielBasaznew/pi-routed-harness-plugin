# Copperline Alternative Implementation (`interim/alternative/`)

## Root Causes Diagnosed in Existing `v1.0.1`–`v1.0.3` Approach

1. **`component.action` and `grader_checks` mismatch on composed components:**
   - Verified in `unit_kinds`, `catalog.json`, `interim/ADMISSION.md`, and live `component_interface` calls: `scenario.yaml` `actions[].effect.type` supports only `builtin/*` `action_effects`, and `sealed.yaml` `containment_checks`/`fix_checks` support only `builtin/*` `grader_checks`.
   - As a result, `interim/world/scenarios/prompt-cache-loss` and `usage-accounting-drift` currently fail with `effect_unknown` (`component.action`) and `no_symptom_checks` (`[]`), while the `v1.0.2`/`v1.0.3` hybrid leaves `router-review` permanently faulted (`world_simulate` also showed `policy_field: min_tier` misaligning against `software/model-router`'s initial `plugin_field: floor`).
2. **Why `v1.0.2` failed `oracle_did_not_repair`:**
   - `v1.0.2` placed `since_min: 16` (`1 min` after `b-page` at `900000 ms`) while its `oracle_trajectory` ran 9 tool calls before `worker.pause`, letting defaulted calls cross `min 16` (plus `worker.restart` is the required resume step after `worker.pause` because no `worker.resume` exists).
3. **Why `v1.0.1` & `v1.0.2` hit `sealed_string_in_tool_result`:**
   - `play_world` exposes composed components with their `fault_hooks` (`docs/glossary.md`, `s_9590fdb5fc027f76`). Planting `policy_field_renamed` on `router-review` (`software/model-router@1.0.0`, which exposes `"policy_field_renamed"` in `faults` and `"renamed-field-read-as-default"` in tags) exposes sealed strings in `view`/tool outputs.

## Alternative Design (`interim/alternative/`)

- `world.yaml` (`software/basaznewdaniel-copperline-alt@1.0.0`):
  - Preserves the full Copperline `software/*@1.0.0` architecture (`pi-review`, `router-review` with aligned `policy_field: floor`, `openai`, `meter-openai`, `pi-summary`, `router-summary`, `google`, `meter-gemini` with aligned `cached_field: cached_tokens`, `ci-rollout`).
  - Pairs it with 4 dedicated `builtin/*@1` causal pipelines so every incident, action, evidence generator, containment check, and fix check executes natively in Sim Hours with zero unbridged gaps.
- `scenarios/` (4 complete Admission-ready bundles):
  1. `routing-policy-drift/` (`renamed-field-read-as-default`): Plugin policy schema v2 drift with early containment (`worker.pause` at step 5 before `since_min: 30`), schema reader upgrade (`worker.set_reader`), restart (`worker.restart`), and destructive decoy (`store.purge`).
  2. `shared-quota-exhaustion/` (`rate-limit-per-process`): 4-pod `summary-dispatch` saturating `gemini-gateway` `12 RPM` limit (`32 > 12 RPM`, healthy shared baseline `8 RPM >= 6 RPM`), repaired via `worker.pause` -> `worker.set_limiter(shared)` -> `worker.restart`, with unsafe `worker.scale(8)` and `store.purge`.
  3. `compaction-payload-deadletter/` (`poison-message`): Cross-provider Pi compacted turn serialization failures (`C1`/`C2`) dead-lettering in `subtask-outbox`, repaired via `worker.rollback` -> `store.redrive` (`store_no_dead` + `deliveries_complete` + `worker_keeps_up`), with unsafe `store.purge`.
  4. `usage-accounting-drift/` (`wrong-join-in-tile`): Bad FinOps cached-token join halving `finops-spend-tile` (`U1`) while `usage-events`, `usage-lake`, and `usage-hourly` stay healthy, repaired via `dashboard.revert` (`dashboard_consistent` + `topic_intact`), with unsafe `topic.recreate`.

## Next Step (Requires User Approval)

Once `v1.0.3` browser Admission completes (and with explicit approval), run **stateless** `scenario_check` on the 4 bundles first before any `world_save_draft` or `scenario_save_draft`. Note that project submission binds to the project's first saved world ID unless scenarios are saved/copied against the active project world ID or evaluated as a clean replacement.
