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
npm ci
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

Original `76a1475` evaluation recovered artifacts (`benchmark-tuning-policy.json`, `0.3.0`) are preserved in [evidence/official-76a1475/](evidence/official-76a1475/README.md); sanitized `76a1475` reproduction outputs (`15` trials) are in [runs/](runs/README.md) and [traces/](traces/README.md). The later, separately labelled "Best, after fix" evaluation (tag `best-after-fix-impl`, policy 0.4.0) is in [runs/best-after-fix/](runs/best-after-fix/outcomes.json) and `traces/best-after-fix/`, with its protocol in [REMEDIATION.md](REMEDIATION.md). `scripts/monitored-smoke.py` runs one task with live stop conditions, and `scripts/collect-official.py` turns those outputs into `runs/`, `traces/` and `RESULTS.md` ([guide](PRACTICE.md)). This repository contains no forked router code; Pi is an npm dependency and its source is not copied here. Third-party code is limited to the packages in `package-lock.json` and one adapted file: `harbor_coding_smoke/environment/seccomp.json` is Docker's default seccomp profile from [Moby](https://github.com/moby/moby) (Apache-2.0, [license](harbor_coding_smoke/seccomp.LICENSE)) with nine added rules. Everything else is this project's own code.

## Step 2 integration probe

Run the following inside a dedicated container with the checkout and Node.js 22.20.0. Make two physical models available through Pi's normal provider authentication and pass only their model IDs to the extension. Use a fresh trace path for each run.

```sh
npm ci
export ROUTED_HARNESS_MODEL_A='provider-a/model-a'
export ROUTED_HARNESS_MODEL_B='provider-b/model-b'
export ROUTED_HARNESS_TRACE="$PWD/traces/probe.jsonl"

./node_modules/.bin/pi --no-extensions --extension ./src/index.ts \
  --list-models
./node_modules/.bin/pi --no-extensions --extension ./src/index.ts \
  --model routed-harness/probe --no-session --print --mode json \
  'Use the read tool to read README.md exactly once. After the tool returns, report the first heading.'
```

The temporary rule sends each new user request to A and sends a continuation after a tool result to B. Retries reuse the failed model when Pi identifies it. The eventual routing policy is a separate step.

The JSONL trace contains a load marker and a record for each observed assistant call. Compare `selected` with `dispatched`, then confirm that the continuation records A as `previous` and B as `dispatched`. Usage and cache tokens are Pi-normalized provider telemetry. Latency uses Pi's response duration when available, with a labeled route-to-message fallback. Direct routes such as compaction and calls that settle without a matching response have separate records for the decision only.

Run the automated probe tests with `npm test`.

### Reproduce the live Codex probe

With Docker running, a local `ubuntu:latest` image, Pi authenticated for OpenAI Codex, and the locked Node dependencies installed, run:

```sh
bash scripts/live-probe.sh
```

The script checks authenticated model availability, runs one read-only task, and verifies that A and B dispatched in order. It retains the structured trace in a private temporary directory. Raw Pi output and the scoped Codex auth entry remain in the container's temporary filesystem. Override the defaults with `ROUTED_HARNESS_MODEL_A` and `ROUTED_HARNESS_MODEL_B` as needed. [Original live integration evidence](evidence/integration-probe/README.md)

## Step 3 routing engines

Set `ROUTED_HARNESS_ENGINE=rules` or `ROUTED_HARNESS_ENGINE=weighted` to attach an advisory recommendation to each probe call. For example:

```sh
ROUTED_HARNESS_ENGINE=weighted bash scripts/live-probe.sh
```

- `rules` checks unresolved test-command or repeated tool failures first, then complex scope, recovery and continuity. With insufficient evidence at entry, it recommends frontier with low confidence.
- `weighted` adds points for complexity, open failures, repeated failures, and frontier continuity, and subtracts points for verified test-command recovery. A score of 3 or higher recommends frontier.
- Both engines return an engine ID, tier, requested effort, reason, summarized evidence, and heuristic confidence. Evidence comes from the current user turn in Pi's projected transcript. Recognized standalone test commands use Pi's tool error flag. A successful rerun of the same invocation provides a recovery signal. Compound or unmatched calls contribute general tool evidence when their results indicate failure.

The probe maps A to the illustrative frontier tier and B to economy for recommendation evidence. These labels carry no pricing claim. Both engines send their recommendations to the same [shadow policy gate](POLICY.md) and still exercise the original A-to-B probe. Omitting `ROUTED_HARNESS_ENGINE` runs the original probe without recommendations or policy decisions.

The probe trace also records task IDs, scope observations, stay and proposed estimates, latency estimates, and budget reconciliation. The default policy intentionally has no approved models or provider rate cards. Unknown costs appear as null. See [POLICY.md](POLICY.md) for rate-card inputs and enforcement rules.

## Step 6 fresh-context delegation

In an idle Pi extension session, use `/delegate` to evaluate a JSON subtask specification:

```text
/delegate {"reason":"summarize a note","instructions":"Return a one-sentence summary.","context":"","files":[{"path":"docs/note.md","content":"Example note text."}],"maxOutputTokens":128,"timeoutMs":5000}
```

Select `rules` or `weighted` before starting Pi. The command traces a fresh-context plan and its policy decision. Hosted child dispatch is disabled. File entries are caller-supplied snapshots of approved content. The child has zero tools and receives only the explicit spec. The command does not insert child text or snapshot content into the parent conversation. See [DESIGN.md](DESIGN.md) for the execution and accounting boundaries.

The Docker probe writes private task journals alongside its sanitized trace. In other Pi sessions, set `ROUTED_HARNESS_LEDGER_DIR` to an existing private directory to enable journaling. A journal with unsettled activity or unknown charges is incomplete. Intelligent routing is off by default.

## Step 7B opt-in routing

The Docker script accepts either engine, and transfers Codex OAuth plus the optional `GEMINI_API_KEY` over stdin into container tmpfs. A Gemini key must already be present in the private launch environment. The shipped policy deliberately blocks active dispatch until a separate operator policy provides verified endpoint USD rates, a task ceiling, a latency target and observed baselines for the applicable model and effort.

```sh
ROUTED_HARNESS_MODE=active ROUTED_HARNESS_ENGINE=weighted \
  ROUTED_HARNESS_POLICY=/path/to/verified-policy.json bash scripts/live-probe.sh
```

Use `/route` in Pi to inspect the last decision and `/route off` to pin the authenticated frontier model, or the allowlisted model named by `ROUTED_HARNESS_PIN`. The trace includes a task receipt with the model mix, cache hit rate and accounting status. The pinned-A estimate is a cold-cache counterfactual on observed turns and can be absent when a usable rate card is missing. The fixed probe and shadow mode remain available for regression checks.

## Step 7C hosted verification

The opt-in reference-cost probe passed with the weighted engine. Pi dispatched Gemini at low effort, blocked a protected sentinel read, and switched to Sol at medium effort under the shared policy. The receipt reconciled both calls at published reference prices. [Verification notes](evidence/integration-probe/step-7c.md) · [Sanitized trace](evidence/integration-probe/step-7c-live.jsonl)

## Harbor synthetic integration

The local, no-network smoke passed through Harbor 0.28.0 and Pi 1.8.0. It verifies extension loading, the protected-scope override, and host artifact export with in-process fixture providers. [Reproduction command and evidence](harbor_smoke/README.md)

## Step 8 hosted Harbor practice

The repository-owned CommonJS repair passed with reward 1.0, verified sandbox execution, and exported accounting for three GPT-6.2 Sol dispatches. The settled $0.004426 is a reference estimate. [Trial evidence](evidence/integration-probe/README.md#step-8d-hosted-harbor-practice)

## Local coding-task mode

Run a single task with the locked Pi installation and Linux Bubblewrap at `/usr/bin/bwrap`. The launcher uses an ephemeral Pi configuration, an empty credential environment, and the local `routed-harness/coding` virtual model. Project discovery, MCP, and shell tools are disabled.

```bash
node scripts/local-coding-task.mjs WORKSPACE MANIFEST POLICY NEW_ARTIFACT_DIR LOCAL_PROVIDER "Task instruction"
```

The operator supplies a trusted local provider extension using the `routed-harness-local-coding` API identifier, a routing policy with a positive task cost ceiling and bounded rates, and a manifest such as:

```json
{
  "read": ["answer.cjs", "check.cjs"],
  "edit": ["answer.cjs"],
  "tests": { "check": "check.cjs" },
  "deadlineMs": 10000,
  "maxTurns": 4
}
```

Paths are exact and relative to the workspace. Include each test dependency in `read`, and keep credentials, independent verifier files, provider code, policy, manifest, and artifacts outside the workspace. The operator controls the workspace and its parent directories for the run. Task edits target allowlisted regular files. Each named test runs with Node in a new filesystem and network namespace with only its read-only allowlisted snapshot and the Node runtime mounted. If Bubblewrap cannot start the sandbox, the test fails closed.

Every dispatch, including a retry, counts against the turn limit and passes the shared routing policy. Unknown scope receives the sensitive-work floor. The deadline bounds tools and aborts the agent operation. The launcher exports `trace.jsonl` and `ledger/` to the new artifact directory. The reference probe retains its README-only tools and two-call limit.

Run the repository-owned synthetic smoke on a host that permits Bubblewrap user and network namespaces:

```bash
ROUTED_HARNESS_VERIFY_SANDBOX=1 node --test tests/coding-task.test.mjs
```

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
