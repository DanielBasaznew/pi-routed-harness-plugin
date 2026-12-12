# Claims

Confidence is for the statement as written. Original raw `/tmp` logs were lost, so claims below rest on code, tests, practice logs, and preserved `76a1475` artifacts ([evidence/official-76a1475](evidence/official-76a1475/README.md), [recovered](evidence/official-76a1475/recovered/MANIFEST.md)); the separate frozen reproduction is archived in [runs/](runs/README.md) and [RESULTS.md](RESULTS.md).

| Claim | Confidence | Evidence | Where it stops |
|---|---|---|---|
| A model change takes effect at the next LLM call | High | `evidence/integration-probe/README.md`, `tests/active-routing.test.mjs` | Pi 1.8.0 |
| An engine's answer cannot go below a policy floor | High | `src/policy.ts` (`evaluatePolicy`), `tests/policy.test.mjs` | Floors depend on paths the plugin can see |
| Engines can be swapped without changing the policy | High | `tests/engines.test.mjs`, `tests/active-routing.test.mjs` | Jev is optional and was not used for Best |
| Every switch is priced before the call and logged with the usage reported after it | High | `src/cost.ts`, call records in `traces/` | Logged estimates can be well off: see `KNOWN_GAPS.md` |
| A compaction clears every cache assumption and keeps safety evidence | High offline | `tests/offline-rehearsal.test.mjs` (real Pi), `tests/active-routing.test.mjs`, `src/compaction.ts` | Network replaced. Added after the evaluations; no live run contains a compaction |
| `/route off` pins the next real dispatch, in coding mode too | High offline | `tests/offline-rehearsal.test.mjs` (real Pi) | Network replaced. Added after the evaluations |
| Published token and cost totals add up exactly | High | `scripts/reconcile-results.py --check`, `tests/evidence_test.py` | Reference prices, not bills. B is a lower bound: failed calls lost their usage |
| A safety floor overrides cost | High | Decision `e848ea5b` in `traces/best-after-fix/`, replayed in `tests/policy.test.mjs` | One recorded switch |
| The output cap reaches the request that both real Pi adapters build | High | `tests/output-cap.test.mjs`, `tests/offline-rehearsal.test.mjs` | Enforcement by the provider is not shown |
| A delegated subtask gets only its specification and is accounted once | High offline | `tests/offline-rehearsal.test.mjs` | Network replaced; not repeated live on this version |
| Routing saves money compared with always using the frontier model | **Not supported** | `REMEDIATION.md`: Best cost 28.7% more in practice. In the first official evaluation it cost 12.5% less at the same 1/5 passes, with no model switch | Practice: two tasks. Official: effort changes only, and the raw files are lost |
