# TRP2 Week 1: The Routed Harness

Model routing plugin for the Pi coding agent (`@earendil-works/pi-coding-agent`) targeting SWE-rebench evaluation through Harbor.

## Repository Structure

### Interim Submission (Due Wednesday 20:00 UTC)
- `interim/world/` — Copperline platform world and routing failure scenarios
- `interim/ADMISSION.md` — Automatic Admission check results for each scenario
- `interim/SOURCES.md` — Citations and observed evidence for each failure mechanism
- `PREDICTIONS.md` — Probability (0–1) and reasoning for each scenario happening in this week's runs

### Final Submission (Due Saturday 20:00 UTC)
- `src/`, `tests/` — Pi routing plugin, decision engines, policy enforcement, and tests
- `POLICY.md` — Non-engineer-readable routing policy (and corresponding policy config file)
- `DESIGN.md` — Architecture, routing levels, switch-cost model, compaction/cache handling
- `HELDOUT.md` — Shared list of SWE-rebench held-out task IDs (committed unchanged)
- `runs/` — Harbor outputs for configurations A, B, and Best on every held-out task
- `traces/` — JSONL decision records for Best runs (top level: reproduction of the frozen commit; `best-after-fix/`: improved code)
- `RESULTS.md` — Comparison table for A, B, and Best on held-out tasks
- `FAILURES.md` — Observed plugin failures matched to `PREDICTIONS.md` scenarios
- `CLAIMS.md` & `KNOWN_GAPS.md` — Calibrated claims and known limitations
- `MEMO.md` — One-page recommendation memo to Copperline's VP of Engineering

## Setup & Versions
- Pi (`@earendil-works/pi-coding-agent`): 1.8.0
- Harbor: 0.28.0
- Agent adapter: `harbor_adapter:RoutedHarnessPi`

## Install and run

Install the plugin with the pinned Pi version (Node.js 22.20.0):

```sh
npm install
```

`package.json` pins exact versions and `.npmrc` limits npm to packages published by 2026-12-09, which reproduces the original locked tree. To use the lock file itself, run this first and then `npm ci`:

```sh
git show 80c0806a3301aa628f87e4b599c6995cf07012e5:package-lock.json > package-lock.json
```

Evaluations also need Linux, Docker, Bubblewrap and the pinned Harbor version:

```sh
python3 -m venv .venv && .venv/bin/pip install harbor==0.28.0
```

Pi loads it with `--extension src/index.ts`. Run one configuration (`A`, `B` or `Best`) through Harbor on a list of task ids (`--credential-file` is optional when `staged_private_auth` reads `~/.pi/agent/auth.json` + `GEMINI_API_KEY` from an interactive terminal):

```sh
.venv/bin/python scripts/harbor-benchmark.py --mode Best --engine weighted --ids HELDOUT.md \
  --tasks <materialized task directories> --manifests harbor_heldout/manifests --policy benchmark-practice-policy.json \
  --jobs-dir <new directory> --execute
```

Evidence:
- [evidence/official-76a1475/](evidence/official-76a1475/README.md): what survives of the original evaluation
- [runs/](runs/README.md) and [traces/](traces/README.md): the reproduction (15 trials) and the separate "Best, after fix" evaluation (tag `best-after-fix-impl`, policy 0.4.0, [protocol](REMEDIATION.md)), as compact copies
- [Commit `80c0806`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/tree/80c0806a3301aa628f87e4b599c6995cf07012e5): the full originals, longer tests and one-off runners. `python3 scripts/compact-evidence.py --check` compares the copies with it

Run the tests with `npm test` and `.venv/bin/python -m unittest discover -s tests -p "*_test.py"`.

This repository contains no forked router code; Pi is an npm dependency and its source is not copied here. Third-party code is limited to the npm packages in `package.json` and one adapted file: `harbor_coding_smoke/environment/seccomp.json` is Docker's default seccomp profile from [Moby](https://github.com/moby/moby) (Apache-2.0, [license](harbor_coding_smoke/seccomp.LICENSE)) with nine added rules. Everything else is this project's own code.

## Commands and modes

- `/route` explains the last decision. `/route off` stops routing and pins the authenticated frontier model, or the allowlisted model named by `ROUTED_HARNESS_PIN`. In `auto` mode Pi switches to that model. In coding mode every further call uses it at medium effort, while the budget, turn, journal and file limits stay in force; pass it before the task: `pi ... "/route off" "<task>"`. An economy pin is refused in coding mode. The receipt at the end of a task gives the model mix, cost, cache hit rate and the pinned-A estimate.
- `/delegate {...}` plans one fresh-context subtask from a JSON specification. The child gets no tools and no parent messages. See [DESIGN.md](DESIGN.md).
- `ROUTED_HARNESS_ENGINE` selects `rules`, `weighted` or `jev`. `ROUTED_HARNESS_POLICY`, `ROUTED_HARNESS_TRACE` and `ROUTED_HARNESS_LEDGER_DIR` name the policy file, the trace and the journal directory.
- Routing is off by default. The shipped [policy.json](policy.json) has no prices, so it never dispatches actively.

Step-by-step guides for the live two-model probe, the hosted checks and the local launcher, with their scripts, are in the [full README](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/README.md#step-2-integration-probe). Their results are in [evidence/integration-probe](evidence/integration-probe/README.md) and [harbor_smoke](harbor_smoke/README.md).

## Task manifests

Each coding task has an operator-written manifest. Paths are exact and relative to the workspace:

```json
{
  "read": ["answer.cjs", "check.cjs"],
  "edit": ["answer.cjs"],
  "tests": { "check": "check.cjs" },
  "deadlineMs": 10000,
  "maxTurns": 4
}
```

Keep credentials, verifier files, policy and artifacts outside the workspace. Named tests run in Bubblewrap with a read-only snapshot and no network; if the sandbox cannot start, the test fails. Every dispatch, including a retry, counts against the turn limit.

### Repository tools and test runtimes

Add `"repository": {"readRoots": ["src", "tests"], "editRoots": ["src"]}` to opt into repository mode, and optional `"verifiedScope": "ordinary"` when the operator manifest verifies non-sensitive roots. Keep root-level files in the manifest's exact `read` and `edit` lists. Roots name approved directories relative to the workspace. Use `task_list` and `task_search` for discovery and literal search. `task_read` accepts inclusive one-based `start` and `end` lines, and `task_read_many` reads bounded batches of paths in one call. `task_patch` accepts a batch of file creations or non-overlapping exact replacements across one or more files (multiple non-overlapping edits per file allowed). Each replacement must match once, and the entire batch is validated atomically before any file is modified. `task_test` emits compact failure summaries with SHA-256 fingerprints and failure phases, while `task_test_output` retrieves paginated slices by `failureId`. `task_delegate` allows an active coding session to delegate bounded fresh-context summarization, documentation, or extraction subtasks without copying parent history when shared policy, workspace confinement, and direct-vs-delegation economics approve; autonomous delegation is disabled when the benchmark model is pinned (`A`/`B`).

Named tests accept a Node script path or an object with `runner`, `path`, and an optional `include` list of readable files or directories for the snapshot. Runners are `node`, `python`, and `pytest`. A pytest target can be a Python file or a test directory. Configure `pythonRuntime` with absolute paths to an operator-provisioned Python executable, its versioned `stdlib` directory, a curated `site-packages` directory as `packages` for pytest, and the individual system shared libraries in `libraries`. Put these trusted runtime files outside the workspace in the execution environment. Dependencies are provisioned before the run. Test snapshots are read-only, and Python receives a bounded private scratch directory and access to the null device.

Repository scope starts unknown. Verified operations can establish ordinary scope. Sensitive observations are sticky, and unresolved or denied accesses retain the protective floor. The routing engines track named test failures until the same test succeeds. Legacy practice manifests without `repository` retain their existing scope behavior.

## Step 9C benchmark launcher

Use Harbor 0.28.0 on the verified x86-64 Docker 29.9.3 and Bubblewrap 0.11.1 setup. A pins GPT-6.2 Sol at Pi 1.8.0's default **medium** effort. B pins Gemini 3.5 Flash-Lite at **low**, the effort verified in Step 7C. Best uses the weighted engine and the shared quality and dispatch policy. A and B keep their fixed model and effort even when the router would recommend an escalation. All modes share the same confinement, credential handling, and dispatch bounds.

Prepare local, trusted Harbor SWE-rebench task directories named by task ID, a text list with one ID per line, and one operator-controlled repository manifest per task named `TASK_ID.json`. Each manifest specifies approved source roots, a task deadline, a turn limit and named tests. Provision project-native dependencies in the task image outside the workspace before the trial. Point `pythonRuntime` at the image's interpreter, standard library, curated packages and individual shared libraries. For a source-layout project, a Python test can set `"pythonPath": ["src"]` and include that directory in its snapshot. Node tests can use a trusted external `nodePackages` directory mounted read-only. Keep credential material and verifier files outside those dependency directories.

Use one common policy for the three modes with published reference rates, a reference ceiling and measured latency baselines for the model and effort combinations the modes may use. Benchmark staging uses a temporary copy of each local task, keeps its original verifier, and sets no-network setup and verification. Only the agent phase receives the exact provider host allowlist. Single-image Linux tasks are supported. Multi-step tasks and task-authored Compose are rejected.

From the repository root, validate an authorized non-held-out plan offline:

```bash
LITELLM_LOCAL_MODEL_COST_MAP=True .venv/bin/python -B scripts/harbor-benchmark.py \
  --mode A --ids task-ids.txt --tasks /path/to/local-harbor-tasks \
  --manifests /path/to/manifests --policy /path/to/common-policy.json \
  --jobs-dir /path/to/new-a-jobs
```

Select `B` or `Best` and a separate jobs directory for the other plans. Once Step 9D authorizes a hosted trial, add `--execute --credential-file /private/pi-auth.json` in a private terminal. The file must be owned by the operator, mode `0600`, outside the checkout, and contain the existing Google key and unexpired OpenAI Codex OAuth entry. Harbor stages the selected credentials in tmpfs and removes them after execution. Each invocation runs one attempt per task with provider and job retries disabled.

Harbor preserves the native trial outcome and trajectory alongside the trace and journal. The launcher writes `benchmark-plan.json` with configuration hashes and `benchmark-summary.json` with task outcomes, token categories, reference estimates, provider-reported charges when complete, dispatch and wall-clock latency, switches, and accounting completeness. Actual billing stays null without complete provider-reported billing evidence.
