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
*(To be pinned once Pi and Harbor are installed and tested)*
- Pi (`@earendil-works/pi-coding-agent`): TBD
- Harbor: TBD
- Agent Adapter: TBD
