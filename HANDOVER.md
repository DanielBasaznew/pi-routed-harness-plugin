# Routed Harness Handover

## Frozen Official Benchmark Configuration

- **Pinned Runtime:** Pi `1.8.0` (`@earendil-works/pi-coding-agent`, `routed-harness/coding`) inside Harbor `0.28.0` (`harbor_adapter:RoutedHarnessPi`), `--n-concurrent 1 --n-samples 1 --max-retries 0`, Docker seccomp + `cap_drop ALL` overlay, `NO_NETWORK` environment/verifier, strict two-host agent allowlist (`chatgpt.com`, `generativelanguage.googleapis.com`).
- **Frozen Configurations (identical tasks, tools, manifests, limits `deadlineMs=600000`, `maxTurns=24`):**
  - **A:** `openai-codex/gpt-6.2-sol` at default `medium` effort (`--mode A`).
  - **B:** `google/gemini-3.5-flash-lite` at calibrated lowest supported `low` effort (`--mode B`).
  - **Best:** `weighted` engine (`--mode Best --engine weighted`) with [benchmark-tuning-policy.json](benchmark-tuning-policy.json) (`src/policy.ts` authoritative over allowlist, sensitive/unknown floors, phase-aware escalation/recovery, provider-history compatibility, Stage 4 cache-aware economics, reference ceiling `$8.50`, latency limit `20,000 ms`).

Preservation constraints: keep no tracked Pi/dependency directories (`node_modules/`, `.venv/`) in Git; keep `PREDICTIONS.md`, `RESULTS.md`, `interim/`, preserved `/tmp/*` and `~/.cache/harbor/step9d-*` artifacts untouched; keep real credentials strictly in `/dev/shm` tmpfs; never expose keys or inspect held-out solutions/verifiers.

## Official Held-Out Tasks (`HELDOUT.md`) & Prepared Environments

Committed unchanged in [HELDOUT.md](HELDOUT.md):
- `nesquena__hermes-webui-330_interface`
- `pyinfra-dev__pyinfra-1679_interface`
- `copier-org__copier-2646`
- `olofk__fusesoc-776_interface`
- `sigma67__ytmusicapi-909_interface`

All five Harbor task packages are cached outside Git under `~/.cache/harbor/heldout-tasks/`, all five Docker images (`heldout-prep-*` / upstream `swerebench/...` + `uv` layers) are built/cached locally, and uniform task-independent manifests are committed in `harbor_heldout/manifests/` (`workdir: /testbed`, pytest `suite`, probed `/opt/conda/envs/testbed/bin/python3.13` runtime + 27 shared libraries, `deadlineMs: 600000`, `maxTurns: 24`). No held-out gold patches or verifier tests were inspected.

## Completed Work Summary (Through Freeze)

- **Discovery, Delegation & Editing (`src/coding-task.ts`, `src/subtask.ts`, `src/index.ts`):** Permission-aware `task_list`, `task_read`/`task_read_many` with `fileSha256`, revision/sha256-guarded line-range and atomic multi-hunk `task_patch` with explicit mutual-exclusion validation between `create`, exact `oldText`, and `startLine`/`endLine`, plus bounded `task_delegate` with `parentExposedPaths` tracking.
- **Work-Aware Routing & Stage 4 Economics (`src/routing-context.ts`, `src/engines.ts`, `src/cost.ts`, `src/policy.ts`):** Phase-aware failure escalation (`pre_edit_reproduction` vs post-edit/regression), separated `continuity` and `validationFailures`, bounded `forecastHorizon()` (`MAX_FORECAST_HORIZON = 4`) separate from conservative 1-step budget admission, and `weighted` selected as official `Best`.
- **Jev Integration & Practice Qualification (`src/jev.ts`, `benchmark-jev-policy.json`, [evidence/jev-experiment/README.md](evidence/jev-experiment/README.md)):** All three engines (`rules`, `weighted`, `jev`) remain interchangeable. Practice runs on `adaptive_interval_merge` verified the `task_patch` mutual-exclusion fix (`v2` passed `4/4` unit tests with `0` validation errors) but surfaced a `jev`-specific `1,504.13 ms` classifier-timeout -> `unknownCalls = 1` -> `budget_unknown` failure (and lack of low-confidence gating in `v1`), confirming **`weighted`** as the frozen official `Best` engine.

## Final Freeze Verification (Offline)

- **Full Node regression suite (`tests/*.test.mjs`):** `103` passed, `0` failed, `4` skipped (`bwrap` unprivileged user-namespace skips).
- **Full Python unit suite (`tests/benchmark_config_test.py`, `tests/harbor_credentials_test.py`):** `17` passed, `0` failed (`OK`).
- **Real Pi `1.8.0` coding load (`ROUTED_HARNESS_MODE=coding ROUTED_HARNESS_ENGINE=weighted`):** exited `0`.
- **Held-out manifest path validation & `A` / `B` / `Best` dry-runs (`scripts/harbor-benchmark.py --ids HELDOUT.md --tasks ~/.cache/harbor/heldout-tasks --manifests harbor_heldout/manifests --policy benchmark-tuning-policy.json --engine weighted`):** `0` invalid paths; all 3 plans exited `0` (`tasks: 5, hosted: false`).

## Genuine Operational Risks / Blockers for Execution

- **No implementation blocker** for official evaluation of `A`, `B`, and `Best` (`weighted`).
- **Runtime execution risks:** (1) Codex OAuth expiry across long multi-task batches — refresh Codex OAuth (`pi` login) immediately before launch; (2) no batch `--resume` in `scripts/harbor-benchmark.py` (`0700` fresh `--jobs-dir` required) — run `A`, `B`, `Best` cleanly per mode (or per task if desired).

> **Final status, 2026-12-12:** the frozen commit was reproduced and the separate "Best, after fix" evaluation is complete ([RESULTS.md](RESULTS.md)). No further run is planned; the action below is kept as history.
>
> **Update, 2026-12-12:** the evaluation below was completed on `76a1475`, but its `/tmp` output was lost when WSL restarted ([evidence/official-76a1475](evidence/official-76a1475/README.md)). Do not write evidence to `/tmp` again, and do not start another official run without a decision on whether it is allowed.

## Exact Next Action (Private Terminal Official Evaluation)

Verify refreshed Codex OAuth and `GEMINI_API_KEY` in the private terminal (`staged_private_auth` stages `/dev/shm` auth automatically when `--credential-file` is omitted), then execute `A`, `B`, and `Best` (`--engine weighted`) into fresh `/tmp/heldout-run-{A,B,Best}` directories using `--ids HELDOUT.md --tasks ~/.cache/harbor/heldout-tasks --manifests harbor_heldout/manifests --policy benchmark-tuning-policy.json --execute`, and record results/analysis in `runs/`, `traces/`, `RESULTS.md`, `FAILURES.md`, `CLAIMS.md`, `KNOWN_GAPS.md`, and `MEMO.md`.
