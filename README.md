# TRP2 Week 1: The Routed Harness

Model routing plugin for the Pi coding agent (`@earendil-works/pi-coding-agent`) evaluated via Harbor on SWE-rebench.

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
- Harbor: TBD
- Agent Adapter: TBD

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
