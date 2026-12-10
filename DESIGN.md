# Routed Harness design

## Request routing

Pi 1.8.0 registers a single virtual model. The two deterministic engines recommend a capability tier and thinking effort from the same typed context. The shared gate applies the operator's allowlist and capability, scope, effort, switching, cost and latency constraints. It records its decision in shadow mode. The fixed A-to-B read probe exercises Pi dispatch independently. Its load marker, model switch and normalized usage were verified in Docker.

Normal calls keep Pi's projected conversation and tools. Switching can drop prior model-specific reasoning blocks and loses the warm-prefix assumption. A switch estimate compares eligible staying and destination calls with separate cache read, write and output buckets. A compaction clears the reuse assumption. The estimator uses projected message size and observed reuse and does not rewrite Pi's transcript. See [POLICY.md](POLICY.md) for precedence, formulas and limitations.

## Fresh-context subtasks

`/delegate` is an operator command. It accepts a bounded written spec, explicit context and at most eight text snapshots. Each snapshot label must be a workspace-relative path. The labels are used for scope classification. The command never resolves or opens them as files. The child context contains a fixed system instruction and one user message. It contains zero parent messages, zero tool definitions and no delegation capability. This implementation targets one bounded request using Pi 1.8.0's public `ModelRegistry.streamSimple()`. It does not create a general-purpose child agent loop.

The selected engine and shared gate run on the child scope. The plan has no previous model and assumes a cold cache. Parent-sensitive work or a protected snapshot invokes the sensitive floor. The rest remains unknown. Hosted child execution cannot proceed while the gate reports `dispatchReady: false`. When execution is authorized, it uses only the approved physical model and effort, an explicit output cap, disabled tool choice, and an abort deadline bounded by the policy latency target. A returned tool call is rejected without execution. There are no child retries, compaction or recursive delegation in the harness.

The command captures the parent task ID and ledger and assigns a child ID. Before transport, the bounded runner reserves the modeled maximum amount synchronously. One reservation can settle once. Completion releases it and charges the parent ledger from the single response. Failure can still charge partial reported usage. If an attempted request has no usable telemetry, the ledger records unknown spend and rejects further budget-constrained work. JSONL contains the parent and child IDs, request ID for attempted calls, policy, fresh-context counts, reservation, token usage, latency and outcome. It omits snapshot text, model output and provider errors.

The local synthetic-provider tests exercise the Pi registry and stream interfaces, context shape and parent reconciliation. The credential-free Pi RPC smoke test exercises the blocked command. Provider billing, endpoint cost ranges, tool exposure and retry behavior still need validation before proof of live child execution. The parent ledger is in memory, and charges from Pi internal calls that lack stream telemetry remain unresolved.
