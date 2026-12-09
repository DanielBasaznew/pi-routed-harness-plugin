# Verification & Readiness Report (`interim/alternative/`)

## 1. Verified Results

### World Validation & Healthy Simulation (Read-Only MCP Tools)
- `world_validate` (`draft: true`, `require_published: true`) on `interim/alternative/world.yaml` (`software/basaznewdaniel-copperline-alt@1.0.0`):
  - `ok: true`, `storable: true`, `issues: []`
  - `world_hash: sha256:0b0ef572f0fc581a57f1c3dbc9787d9cc219629c00730247747ddac832c2895f`
  - Composition: 9 composed `software/*@1.0.0` nodes + 17 `builtin/*@1` units (26 total nodes, 20 wired connectors).
- `world_simulate` (`minutes: 30`, `seed: 1`, `faults: []`) on `interim/alternative/world.yaml`:
  - `errors: []`, `digest: sha256:2d0cf65b7e34798093e565d11965f07a1844292fee9ae03348d9c54da275b298`
  - Confirmed zero healthy-baseline drift on all composed nodes:
    - `router-review`: `below_floor: 0`, `provider_429: 0`, `fallbacks: 0`
    - `router-summary`: `below_floor: 0`, `provider_429: 0`, `fallbacks: 0`
    - `meter-gemini.today_micro == google.billed_micro` (`99373620`, `cached: 2035800`)
    - `ci-rollout`: `status: stable`, `rollbacks: 0`, `errors_5xx: 0`

### Official `check.py` (v1 World Projection) + Strict Substring Leak Scan
Run via `/home/daniel/10academy/Week-1/.venv/bin/python /tmp/verify_alt.py`:
- `routing-policy-drift`: `check.py` exit `0` (`0 error(s), 0 warning(s)`), `0` substring leaks (world + scenario + composed `fault_hooks`), `oracle_max: 100`.
- `shared-quota-exhaustion`: `check.py` exit `0` (`0 error(s), 0 warning(s)`), `0` substring leaks (world + scenario + composed `fault_hooks`), `oracle_max: 100`.
- `compaction-payload-deadletter`: `check.py` exit `0` (`0 error(s), 0 warning(s)`), `0` substring leaks (world + scenario + composed `fault_hooks`), `oracle_max: 100`.
- `usage-accounting-drift`: `check.py` exit `0` (`0 error(s), 0 warning(s)`), `0` substring leaks (world + scenario + composed `fault_hooks`), `oracle_max: 100`.

### MCP Request Payload Size Check
- `world.yaml`: `19833` bytes
- Total JSON payload (`world.yaml` + scenario bundle) per `scenario_check` call:
  - `routing-policy-drift`: `42632` bytes (`41.6 KB`)
  - `shared-quota-exhaustion`: `43076` bytes (`42.1 KB`)
  - `compaction-payload-deadletter`: `41144` bytes (`40.2 KB`)
  - `usage-accounting-drift`: `40572` bytes (`39.6 KB`)
  - All payloads are well below the `64 KB` (`65536` bytes) `mcp.author.max_request_kb` limit.

## 2. Live `scenario_check` Test & Supported Browser Admission Path

- **Stateless `scenario_check` on v2 `world.yaml` (Reproduced & Halted per Priority 3):**
  - Calling MCP `scenario_check` with a minimal valid v2 `world.yaml` (`domain: software`, `id: software/probe-v2-check`, `use: software/model-router@1.0.0`) returned `compiles: false` with 10 issues: `world_v1_not_v2` plus `schema.missing` (`kind`, `title`, `ports`, `params`, `fidelity`) and `schema.extra_forbidden` (`use`, `props`, `domain`).
  - Combined with `interim/ADMISSION.md` and `interim/SWAN_ADMISSION_FOLLOWUP.md` (where 3-file MCP `scenario_check` against saved v2 drafts returned `world_compile`), MCP `scenario_check` is confirmed incompatible with v2 worlds; further `scenario_check` retries were stopped.
- **What `basaznewdaniel-routing-policy-drift` `1.0.4` proved on Browser Admission:**
  - Inspected via read-only `scenario_editable` and `content_versions`: `1.0.4` resolved `world: software/basaznewdaniel-copperline@1.2.0` (`sha256:b1d2daf642ef6ef95ebd49b66af2f030317ca75f39896a300bb466c1ae4bc5ac`) and passed oracle/baseline/parity checks in browser Admission, failing **only** `sealed_string_in_tool_result` because it still kept `policy_field_renamed` on composed `router-review` (`software/model-router@1.0.0`).
- **Supported Browser Admission Paths (Verified from `docs/help/scenarios-to-write.md` and Project UI):**
  1. **Stateless ZIP Pre-Check:** On the Project card (`Play → Week 1 Interim: A World Where Routing Fails → Upload package (zip)`), upload a ZIP of `world.yaml` + `scenarios/<id>/{scenario.yaml, sealed.yaml, rubric.yaml}` (or a `scripts/pack.py` scenario ZIP targeting an already-saved world version) and click **Check** ("Check compiles everything and keeps nothing") before clicking **Save drafts**.
  2. **Saved-Draft Browser Admission:** Save `world` `1.3.0` (`world_save_draft` or ZIP **Save drafts**) and save scenarios (`scenario_save_draft` or scenario UI / ZIP **Save drafts**), then click **Check** inside the browser Scenario Editor / Project scenario view to run full 6-check Admission.

## 3. Verified `software/basaznewdaniel-copperline` `1.3.0` Integration Blueprint

- File: `interim/alternative/copperline-v1.3.0-integration.yaml` (`21869 bytes`, `28 components`, `20 connectors`).
- **Non-destructive versioning:** Sim Hours world versions are immutable hash-addressed snapshots (`content_versions` confirms `1.0.0`, `1.1.0`, `1.2.0` all coexist). Saving `version: 1.3.0` preserves `1.0.0`–`1.2.0` and leaves `1.0.4` scenarios pinned to `1.2.0` untouched.
- **Integration strategy:** Retains all 17 `1.2.0` component IDs (`pi-*`, `router-*`, `openai`, `google`, `meter-*`, `ci-rollout`, `routing-policy`, `decision-engines`, `routing-records`, `routing-audit-log`, `review-policy-contract`, `review-queue`, `review-dispatch`, `review-gateway`), adds `worker.log` / `api.calls` / `api.field_values` `normal_views`, and appends the 11 built-in causal pipeline & telemetry units (`summary-*`, `gemini-gateway`, `subtask-*`, `handoff-gateway`, `usage-*`, `finops-spend-tile`, `ops-stats`).
- **Read-only engine validation on `1.3.0`:**
  - `world_validate` (`draft: true, require_published: true`): `ok: true`, `storable: true`, `issues: []`, `world_hash: sha256:4933a1aeee4647cf8099bfa2eb1c24732b0da9a37f304c5a3acfbc40612f04eb`.
  - `world_simulate` (`minutes: 30, seed: 1, faults: []`): `errors: []`, `digest: sha256:b4525912a35bfa26f09bb9af19effdbeed0cf3add4d8a0ac7d7997c99da689f1`, `router-review.below_floor: 0`, `router-summary.below_floor: 0`, `meter-gemini.today_micro == google.billed_micro (31320000)`.
- **Note when adapting scenarios from `copperline-alt` to `copperline@1.3.0`:** Update `world: {id: software/basaznewdaniel-copperline, version: 1.3.0}`, map `routing-policy-writer` → `review-policy-contract` (in `routing-policy-drift`), and map `routing-audit` → `routing-audit-log` (in `ev-*-audit-decoy`).

## 4. Assumptions & Actual Admission Status (Important Distinction)

- **Locally & Read-Only Engine Verified:** `world_validate` + `world_simulate` + `check.py` (using a `/tmp` v1 world projection) + case-insensitive leak scan passed with zero issues on all 4 alternative scenarios and the `1.3.0` world.
- **NOT Yet Verified by Server 6-Check Admission:** Full `SimState` scenario execution (`oracle 5x`, `without_faults` no-op, trivial baselines, REST/MCP parity, and live tool-output leak scan) has **not** run yet on any of the 4 alternative scenarios because MCP `scenario_check` cannot compile v2 worlds and no remote drafts/ZIPs were uploaded without explicit approval.

## 5. Packaged Copperline `1.3.0` Bundle (`copperline-v1.3.0-package.zip`)

- **Unpacked directory:** `interim/alternative/package-v1.3.0/`
- **Final upload ZIP:** `interim/alternative/copperline-v1.3.0-package.zip` (`24,018` bytes, `13` files, CRC verified via `unzip -t`)
- **Structure (matches Project `Upload package (zip)` spec):**
  - `world.yaml` (`software/basaznewdaniel-copperline@1.3.0`, byte-identical to `interim/alternative/copperline-v1.3.0-integration.yaml`, `21,869` bytes, `28` components, `20` connectors, `0` planted faults on composed `software/*` components)
  - `scenarios/alt-routing-policy-drift/{scenario.yaml, sealed.yaml, rubric.yaml}`
  - `scenarios/alt-shared-quota-exhaustion/{scenario.yaml, sealed.yaml, rubric.yaml}`
  - `scenarios/alt-compaction-payload-deadletter/{scenario.yaml, sealed.yaml, rubric.yaml}`
  - `scenarios/alt-usage-accounting-drift/{scenario.yaml, sealed.yaml, rubric.yaml}`
- **Applied mappings & preservation:** All 4 scenarios pinned to `software/basaznewdaniel-copperline` `1.3.0`; `routing-audit` mapped to `routing-audit-log` across all 4; `routing-policy-writer` mapped to `review-policy-contract` in `alt-routing-policy-drift`; scenario IDs kept as `alt-*` (`1.0.0`) so existing remote `basaznewdaniel-routing-policy-drift` (`1.0.0`–`1.0.4`) and `1.0.0`–`1.2.0` world drafts remain untouched.
- **Post-ZIP extracted verification:** All 4 scenarios extracted from the final `.zip` pass `scripts/check.py` (`0 error(s), 0 warning(s)` via `/tmp` v1 world projection), resolve 100% of component refs against `1.3.0` `world.yaml`, pass `0`-leak case-insensitive substring checks, align `sealed.oracle.actions` with `rubric.oracle_trajectory`, and score `oracle_max: 100`.

