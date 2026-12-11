# Experiment Provenance Ledger

Preserved historical evidence directories (`evidence/integration-probe/`, `evidence/adaptive-experiment/`, `/tmp/adaptive-exp-run-*`, `/tmp/routed-delegate-verify-*`, and `~/.cache/harbor/step9d-*`) are left unmodified. This ledger records all recoverable policy bytes, configuration SHA-256 digests, and code revisions, and explicitly marks what was unavailable before Stage 1 provenance persistence (`persist_provenance` in `scripts/harbor-benchmark.py`).

## Recoverable Hashes & Preserved Byte Snapshots

| Artifact | SHA-256 | Preserved / Source Location |
|---|---|---|
| Docker seccomp overlay profile (`seccomp.json`) | `0ea29991ecf82375006a1ff508e3dab2fe55e4fd2cb8977baed7f860efe8e986` | `harbor_coding_smoke/environment/seccomp.json` |
| Step 9D `common-policy.json` (compact frozen JSON) | `f740323b08f2924af039f9b1ac36cd36f4a71d34f0911a78131d31759b97305a` | `evidence/provenance/step9d-common-policy.compact.json` (recovered from `/home/daniel/.cache/harbor/step9d-config/common-policy.json`) |
| Step 9D tuning policy pre-`gpt-6.2-sol:low` calibration (compact JSON) | `6f9f6cd4274bed9679629d8f6581a3680f11cf7f0211329137fd1b9505f861be` | `evidence/provenance/step9d-tuning-pre-low.compact.json` (recovered from `benchmark-tuning-policy.json` minus the later `gpt-6.2-sol:low` entry) |
| Adaptive experiment `benchmark-tuning-policy.json` (compact JSON) | `314e3ef2cffd7955bf58b2ce4b67553403211c52529e702dd5289a01c7249bd8` | `evidence/provenance/adaptive-tuning-policy.compact.json` (`benchmark-tuning-policy.json` raw SHA-256 `32257e7881f657a033a409a2c293d12a417c6d66c4299f9977ce46511098734c`, commit `75c20b5`) |
| `adaptive_interval_merge` manifest | `4a8b6370656dfc8e9d5c481bbefab024021ecf00cf133870ca27e536da537296` | `harbor_adaptive_experiment/manifests/adaptive_interval_merge.json` (commit `2fe0c56`) |
| `adaptive_interval_merge` normalized `task.toml` | `4aae0202924ab5364355938f123b2319d51ff687f5f2c2df2be0e0ad8253d256` | `normalize_task_config(harbor_adaptive_experiment/tasks/adaptive_interval_merge/task.toml, ...)` |
| `spulec__freezegun-582` manifest | `15e76eb177ba4a66e9e5b23dabf7eceeb97d621ffb67e2e46f2206262f71a0e5` | Host cache `/home/daniel/.cache/harbor/step9d-config/manifests/spulec__freezegun-582.json` |
| `spulec__freezegun-582` normalized `task.toml` | `81f7d5d1c85636544168f7d88ba774c7e8c83af4b661449e99d36938e94702f6` | `normalize_task_config(/home/daniel/.cache/harbor/step9d-tasks/spulec__freezegun-582/task.toml, ...)` |

## Historical Runs Mapped to Code Revisions & Explicitly Unavailable Metadata

1. **Step 2, Step 7C, Step 8B, Step 8D practice runs (`evidence/integration-probe/`):**
   - **Recoverable:** Commits `ddacfb3` and earlier on `main` (Step 2 `step-2-live.jsonl`, Step 7C `step-7c-live.jsonl`, Step 8B `step-8b-harbor-smoke.jsonl`, Step 8D `step-8d-hosted-harbor.json`).
   - **Unavailable:** Container runtime per-file SHA-256 maps were not captured in `benchmark-plan.json` prior to Stage 1.
2. **Step 9D `spulec__freezegun-582` baseline (`step9d-run-A-3`, `step9d-run-B`, `step9d-run-Best`, 2026-12-11T07:11Z–07:31Z):**
   - **Recoverable:** Exact `policySha256` (`f740323...`), `dockerSeccompSha256`, manifest/taskConfig SHA-256s (`15e76eb...`, `81f7d5d...`), and exact compact policy bytes (`evidence/provenance/step9d-common-policy.compact.json`). Runs occurred on uncommitted Steps 9B–9C work above `ddacfb3`, prior to Step 9D router tuning.
   - **Unavailable:** Exact intermediate working-tree file hashes / diff snapshot prior to Step 9D edits (`scripts/harbor-benchmark.py` did not yet record `codeRevision` or copy frozen `policy.json` bytes), and exact raw source `common-policy.json` formatting if modified later (host file currently matches compact JSON hash `f740323...`).
3. **Step 9D `Best-v2`, `Best-v3`, `Best-v4` (`2026-12-11T08:29Z–09:00Z`):**
   - **Recoverable:** Exact `policySha256` (`6f9f6cd...`, matched by `evidence/provenance/step9d-tuning-pre-low.compact.json`), `dockerSeccompSha256`, and manifest/taskConfig SHA-256s. `Best-v4` (`09:00Z`) ran after adding `src/provider-history.ts` and fixing `ReadonlyArray` parsing.
   - **Unavailable:** Exact intermediate working-tree file snapshots for `Best-v2` (pre-compatibility-gate tuning) and `Best-v3` (pre-`ReadonlyArray` TypeScript parse fix), because both ran in an uncommitted tree before commit `520266d` / `66de66a`.
4. **Hosted `/delegate` verification (`/tmp/routed-delegate-verify-t96gy_92/` failed, `/tmp/routed-delegate-verify-pwzzwg3v/` passed, 2026-12-11):**
   - **Recoverable:** Policy `benchmark-tuning-policy.json` (`32257e78...`), matching runtime state later committed in `75c20b5..aa60b32..ac1d824`.
   - **Unavailable:** `scripts/hosted-delegate-verify.py` did not write a `benchmark-plan.json`; exact transient `maxOutputTokens: 64` script bytes from failed `t96gy_92` exist only implicitly in git history inference / trace fields (`maxOutputTokens: 64`).
5. **Custom ordinary-scope adaptive switching experiment (`adaptive_interval_merge` `A` at `11:40Z`, `Best` at `11:44Z`, 2026-12-11):**
   - **Recoverable:** Exact `benchmark-plan.json` files preserved in `evidence/provenance/adaptive-exp-run-{A,Best}.benchmark-plan.json`, matching `policySha256` `314e3ef...`, `manifest` `4a8b637...`, `taskConfig` `4aae020...`, `dockerSeccompSha256` `0ea2999...`, and code state matching pushed commit range `c21ca20..2be570d` (pre-Stage-1).
   - **Unavailable:** Automated `codeRevision.files` digest table (not yet written into `benchmark-plan.json` before Stage 1); actual billing USD remains `null` across all reference runs (`published_reference_usd`).
