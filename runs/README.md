# Run files

One file per Harbor trial: `runs/<configuration>/<task>.json`.

| Folder | Evaluation | Commit |
|---|---|---|
| `A/`, `B/`, `Best/` | Reproduction of the frozen commit, all five held-out tasks | `76a147565ab256bbd15021b68b71b6c1a77cfda3` |
| `best-after-fix/` | Separate "Best, after fix" evaluation, Best only | `cf3859d78dd954e17fd5f91e03c7194d18af2e85` |

The raw files of the original evaluation were lost; what survives is in [evidence/official-76a1475](../evidence/official-76a1475/README.md).

**Fields.** `reward` and `verifier` are the test result. `harborUsage` is Harbor's token count (`n_input_tokens` includes cached tokens). `receipt` is the plugin's task receipt. Token lists are `[uncached input, cached input, output]`; `cacheWrites` is the fourth bucket, zero in every run. In A and B, `calls` has one `[uncached, cached, output, latency ms]` per model call, with `null` where the provider failed and reported no usage. For Best, the calls are the decision records in [traces/](../traces/README.md). `pinnedA` is a forecast on observed turns, not a measured A run. No provider bill was observed (`actualBillingUsd: null`).

## These are compact copies
The full Harbor results, traces, ledgers and verifier logs came to about 3.2 million tokens, mostly repeated text, which is more than a reader or grader can load. They are unchanged in [commit `80c0806`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/tree/80c0806a3301aa628f87e4b599c6995cf07012e5/runs). `python3 scripts/compact-evidence.py --check` rebuilds these files from that commit and compares them. `tests/evidence_test.py` recomputes the totals in [RESULTS.md](../RESULTS.md) from them.
