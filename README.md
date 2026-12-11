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
- `traces/` — JSONL decision records for Best runs
- `RESULTS.md` — Comparison table for A, B, and Best on held-out tasks
- `FAILURES.md` — Observed plugin failures matched to `PREDICTIONS.md` scenarios
- `CLAIMS.md` & `KNOWN_GAPS.md` — Calibrated claims and known limitations
- `MEMO.md` — One-page recommendation memo to Copperline's VP of Engineering

## Setup & Versions
- Pi (`@earendil-works/pi-coding-agent`): 1.8.0
- Harbor: 0.28.0
- Agent adapter: `harbor_adapter:RoutedHarnessPi`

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

The repository-owned CommonJS repair passed with reward 1.0, verified sandbox execution, and exported accounting for three GPT-6.2 Sol dispatches. The settled $0.004426 is a reference estimate. Benchmark readiness still depends on repository-scale confined tools, comparable A/B/Best entry points, and paid-price evidence. [Trial evidence](evidence/integration-probe/README.md#step-8d-hosted-harbor-practice) · [Step 9 prerequisites](HANDOVER.md#before-step-9)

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
