# Audit remediation (branch `fix/audit-remediation`)

Frozen files are untouched: `RESULTS.md`, `runs/`, `traces/`, `evidence/`, `harbor_heldout/manifests/*`, `benchmark-tuning-policy.json`, `benchmark-jev-policy.json`.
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
