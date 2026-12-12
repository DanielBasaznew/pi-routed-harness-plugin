# Audit remediation (branch `fix/audit-remediation`)

This remediation did not change results or evidence that existed when it was made. Frozen files are untouched: `evidence/`, `harbor_heldout/manifests/*`, `benchmark-tuning-policy.json`, `benchmark-jev-policy.json`.
New optional policy fields live in `benchmark-practice-policy.json` (v0.4.0-practice) and are accepted by `parsePolicy`; without them behavior is the frozen behavior. Rate limits in that file are operator placeholders: set them to your real account quotas.

1. **History**: `src/provider-history.ts` rule registry. Gemini needs a valid signature only on the first tool call of each step.
2. **Rate limits**: `src/pacing.ts` (RPM/TPM windows, Retry-After, bounded backoff), `src/provider-errors.ts` (classification), pacing waits in `finishRoute`, bounded agent retries (`benchmark-practice-settings.json`; provider retries stay 0). An unbilled rejection settles at zero cost (`rejected_before_generation`) instead of `unknownCalls`; receipts report `rate_limited` / `provider_unavailable`, which `benchmark_results.py` reports as `infrastructure_*`.
3. **Reservations**: projected prompt x safety multiplier (or observed under-estimate) and an enforceable output cap (`src/output-cap.ts`) replace the full-context-window bound when `reservation` is configured.
4. **Scope**: sensitive prefixes match path segments anywhere; missing paths no longer poison scope; workspace audit (`ROUTED_HARNESS_SCOPE_AUDIT=0` disables) verifies ordinary scope without `verifiedScope`.
5. **Escalation**: upgrades bypass the savings gate; 3+ repeated edits floor to frontier.
6. **Cache**: per-model slots, implicit-cache reusable tokens, learned hit rate (no credit below 0.4), warm shadow baseline for pinned A, learned prompt ratio and output.
7. **Delegation**: expected (not cap) output, parent spec-writing cost, missing parent rates are not economical, upper-rate child bound, child 429 settles as rejected.
8. **Coding task**: pytest messages stripped from test labels, 64 labels, no regression inference from truncated lists, revision-0 reruns are `pre_edit_reproduction`, overflow output no longer fails the sandbox, per-run timeout cap.

Known remaining: Sol to Gemini after a Sol tool call is still incompatible (Pi 1.8.0 signature replay); 4 bwrap tests skipped; no per-call CPU/memory limits; retry behavior and the Codex token-refresh host are unverified live; Python tests need the `harbor` package (not installed here).

## Smoke trial 1 (2026-12-12) and fix
The first hosted trial failed client-side before any request: the output cap used `structuredClone` (destroying the Gemini `AbortSignal`), targeted `generationConfig` instead of `config`, and relied on a hook exception that Pi swallows. The cap now copies only the path to the limit, refuses payloads it cannot genuinely cap, and fails closed by aborting and replacing the payload. A client failure before any payload exists, or a router refusal, settles at zero (`notDispatched`); every other no-response failure stays unknown.

## Progress tracking (after smoke trial 2)
The pre-edit reproduction was counted as a first repair attempt, so the first failed repair was reported as `repeated_no_progress` even when it had fixed two of three failing tests. Now only failures after a change count; a run that fixes some failing tests without adding any restarts the count; unchanged, different or additional failures still count; post-edit failures, regressions and sensitive floors escalate as before.

## Practice A/B/Best (2026-12-12, code `e06c34c`) and fixes
Six trials, all with complete accounting. A passed 2/2 for $0.0470, B 1/2 for $0.0414, Best 2/2 for $0.0605 (28.7% more than A). These are pre-change figures; no hosted trial has run on the code below.

| Finding | Evidence | Disposition |
|---|---|---|
| Topic words sent read-only or routine requests to the frontier tier | "Summarize the architecture", "Add a regression test" reproduced offline | Fixed |
| Every first failed repair went to high effort, so progress tracking could not affect the decision | Trial 03 call 8; unknown scope alone adds 2 points | Fixed: medium first |
| Escalation timing in trial 03 | Switched on the first call after the first failed repair; the earlier failure was the reproduction | Correct |
| Best cost more than A in trial 03 | Seven Gemini calls $0.0066, then the switch re-read 6,529 uncached tokens on Sol ($0.0131 of $0.0282) | Valid behavior, real cost of switching |
| Frontier start in trial 04 | "race condition", "cross-module", "regression" in a request to fix code | Valid cautious choice |
| Delegation absent in trial 04 | The tool was registered and allowed; the model never called it and no record said so | Not a routing fault; records added |
| Delegation estimate ignored the parent repeating the child's text | Claimed a saving for files the parent had already read | Fixed |
| Delegated calls bypassed provider pacing | Code path had no pacer call | Fixed |
| Monitor lost its report on Ctrl+C and had no total spend limit | Code path | Fixed |
| Pytest sandbox runner had never been tested here | Test skipped since it was written | Verified, passes |

## Relation to the first official evaluation
The official trials ran on `76a1475` before this work began ([evidence/official-76a1475](evidence/official-76a1475/README.md)). These changes were made with those results known to the project, and some address the same failures. They must not be presented as untouched by held-out results.

## Second pass (2026-12-12, after the frozen reproduction)

| Finding | Evidence | Disposition |
|---|---|---|
| A configured retry could never run after a 503: the call became "unknown", which blocks every later call | New offline test sent one request where three were expected | Fixed: an upper estimate is held against the ceiling, accounting stays incomplete |
| The same for a delegated child, which then blocked its parent | New offline test | Fixed |
| The pytest sandbox had no home directory | `hermes-webui` in the first evaluation | Fixed: private empty `/tmp` home; host home stays invisible |
| No `git` in the sandbox | `copier` | Deferred: mounting `git` and its helpers widens the sandbox |
| `auth` packages cannot be read | `ytmusicapi` | Kept: protected-path rule |
| Sol cannot hand back to Gemini after a tool call | Pi 1.8.0 replay | Externally constrained |

The final review then made the 503 rule identical for parent and child calls (exactly one observed HTTP 5xx and no output; wording alone stays unknown), made held amounts count in the monitor's spend limits and in journal recovery, and fixed the runner's handling of in-flight calls, interrupted backups and repeated unsent attempts.

Provenance of the home-directory fix: the failure was first seen in a held-out run. Any program that looks up `~` fails without `HOME`, whatever the repository, so the repair is general; it names no task, gives no new file or network access, and points to the empty in-memory `/tmp` the sandbox already had. It may still help a held-out task, which is one reason the new run is not comparable with the first.

The sandbox and `git`/`auth` findings come from held-out runs. No routing threshold, prompt, model or price was changed in this pass.

## Best, after fix: protocol (completed 2026-12-12)

A separate evaluation, authorized by the Lead Tutor (as reported by the author). It does not replace the original or reproduction results.

Before it, one non-held-out task (`spulec__freezegun-582`) ran on the same commit and passed with complete accounting and no stop conditions. All five held-out tasks were then attempted once, none aborted by the monitor. Results: [RESULTS.md](RESULTS.md#best-after-fix).

- **Tasks and configuration:** all five ids in `HELDOUT.md`, Best only, `weighted` engine, `benchmark-practice-policy.json`, the same manifests, `maxTurns` 24 and deadline 600 s.
- **One implementation:** [`scripts/best-after-fix.py`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/scripts/best-after-fix.py) records the commit, policy and manifest hashes and checks them before every task. It refuses to run with any uncommitted or untracked file outside `interim/`.
- **One attempt:** a task that sent a request, or may have, is never run again, including a first call cut off in flight. One that provably sent nothing is kept aside, backed up, counted in `outcomes.json` and may be run.
- **No extra stop conditions:** the monitor records them, but only credential exposure, a 30-minute wall limit or the operator stops a trial. The router's own rules still apply: the $8.50 ceiling, bounded retries, and blocking after a call with unknown cost.
- **Outcomes:** `outcomes.json` lists verifier result, provider failures, accounting, aborts and unsent attempts separately. A 503 that was retried leaves accounting incomplete, so that task's cost is a lower figure than the true one may be.
- **Evidence:** a directory per task on disk, checksummed, backed up to a second directory after each task. `--export` writes `runs/best-after-fix/` and `traces/best-after-fix/` after a credential scan, with the home path replaced.

```sh
.venv/bin/python scripts/best-after-fix.py --output ~/10academy/evidence-archive/best-after-fix \
  --backup ~/10academy/evidence-archive/best-after-fix-backups --credential-file ~/.pi/agent/auth.json --execute
```
