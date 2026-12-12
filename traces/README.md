# Decision records

One JSON line per routing decision of every Best run, 207 in all.

- `<task>.jsonl`: Best in the reproduction of commit `76a1475` (policy 0.3.0, 109 decisions)
- `best-after-fix/<task>.jsonl`: "Best, after fix" at commit `cf3859d` (policy 0.4.0, 98 decisions)

`sol` is `openai-codex/gpt-6.2-sol` (frontier). `gemini` is `google/gemini-3.5-flash-lite` (economy). `@` gives the thinking effort. Token lists are `[uncached input, cached input, output]`.

| Field | Meaning |
|---|---|
| `previous`, `selected` | Model and effort of the last call and of this one. The dispatched model always matched `selected` |
| `scope`, `signals` | What the engine and policy saw: path scope and the counters above zero |
| `engine` | The engine's output: advised tier and effort, confidence, score (3 or more means frontier) and what the score came from |
| `rules` | Policy rules that fired. Four appear on every call and are left out: `allowlist`, `capability_floor`, `supported_thinking`, `reference_cost_only` |
| `rejected` | Candidates the policy refused, and why |
| `stay` | Estimated cost of staying on the previous model and effort |
| `switch` | Estimated cost of the selected choice. Left out when it is the same as `stay` |
| `lost`, `netUsd` | Cached tokens given up, and stay minus switch for the next call and for up to four calls |
| `actual` | Usage the provider reported, its cost at published prices, and latency |

Other lines: `extension_loaded` (the plugin ran inside Harbor), `scope_audit`, `pacing_wait`, `subtask` (a delegation request), `route_blocked`, and `task_outcome` (the verifier's result). Receipts are in [runs/](../runs/README.md).

Full records, with every repeated field, and the A and B traces are unchanged in [commit `80c0806`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/tree/80c0806a3301aa628f87e4b599c6995cf07012e5/traces). See [how these copies are checked](../runs/README.md#these-are-compact-copies).
