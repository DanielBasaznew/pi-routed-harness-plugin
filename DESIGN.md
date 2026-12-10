# Routed Harness design

## Request routing

Pi 1.8.0 registers a single virtual model. The two deterministic engines recommend a capability tier and thinking effort from the same typed context. The shared gate applies the operator's allowlist and capability, scope, effort, switching, cost and latency constraints. It records its decision in shadow mode. The fixed A-to-B read probe exercises Pi dispatch independently. Its load marker, model switch and normalized usage were verified in Docker.

Normal calls keep Pi's projected conversation and tools. Switching can drop prior model-specific reasoning blocks and loses the warm-prefix assumption. A switch estimate compares eligible staying and destination calls with separate cache read, write and output buckets. A compaction clears the reuse assumption. The estimator uses projected message size and observed reuse and does not rewrite Pi's transcript. See [POLICY.md](POLICY.md) for precedence, formulas and limitations.

## Fresh-context subtasks

`/delegate` is an operator command. It accepts a bounded written spec, explicit context and at most eight text snapshots. Each snapshot label must be a workspace-relative path. The labels are used for scope classification. The command never resolves or opens them as files. The child context contains a fixed system instruction and one user message. It contains zero parent messages, zero tool definitions and no delegation capability. This implementation targets one bounded request using Pi 1.8.0's public `ModelRegistry.streamSimple()`. It does not create a general-purpose child agent loop.

The selected engine and shared gate run on the child scope. The plan has no previous model and assumes a cold cache. Parent-sensitive work or a protected snapshot invokes the sensitive floor. The rest remains unknown. Hosted child execution cannot proceed while the gate reports `dispatchReady: false`. When execution is authorized, it uses only the approved physical model and effort, an explicit output cap, disabled tool choice, and an abort deadline bounded by the policy latency target. A returned tool call is rejected without execution. There are no child retries, compaction or recursive delegation in the harness.

The command captures the parent task ID and ledger and assigns a child ID. Before transport, the bounded runner reserves the modeled maximum amount synchronously. One reservation can settle once. Completion releases it and charges the parent ledger from the single response. Failure can still charge partial reported usage. If an attempted request has no usable telemetry, the ledger records unknown spend and rejects further budget-constrained work. JSONL contains the parent and child IDs, request ID for attempted calls, policy, fresh-context counts, reservation, token usage, latency and outcome. It omits snapshot text, model output and provider errors.

The local synthetic-provider tests exercise the Pi registry and stream interfaces, context shape and parent reconciliation. The credential-free Pi RPC smoke test exercises the blocked command. An optional per-task append-only journal records outstanding calls and reservations for recovery audits. Pi exposes usage for some internal calls. Missing or ambiguous attempt telemetry keeps the task budget incomplete. Provider billing, endpoint cost ranges, tool exposure and retry behavior still need validation before live child execution.

## Endpoint verification

The configured candidates are GPT-6.2 Sol on Pi's Codex OAuth adapter at `chatgpt.com/backend-api/codex/responses`, and Gemini 3.5 Flash-Lite on the Google Developer API. Pi's catalog supports minimal through max for Sol and minimal through high for Flash-Lite. Those are catalog capabilities. The operator reported native file-reading success on both models. Neither that report nor a catalog tier verifies sensitive-work capability or the actual charge.

OpenAI publishes separate Codex credit rates and standard API prices. Google publishes standard paid rates of $0.30 input, $2.50 output and $0.03 cached input per million tokens, with a separate cache storage charge. These are reference prices outside the runnable policy. The Google endpoint requires `GEMINI_API_KEY` from the private launch environment. [Codex pricing](https://learn.chatgpt.com/docs/pricing) · [OpenAI API pricing](https://developers.openai.com/api/docs/pricing?context-length=short) · [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite)

The opt-in `routed-harness/auto` path returns only a shared-policy-approved dispatch. It disables internal summarization and warming in the isolated probe, verifies retry-off settings and journals each active call. `/route off` exits routing by selecting an authenticated allowlisted physical model. Started tasks produce a sanitized accounting receipt at settlement.

The Step 7C hosted Docker probe verified Gemini at low effort followed by Sol at medium effort on the same task. The protected sentinel was denied before reading, and the shared policy overrode the weighted engine's economy recommendation for the continuation. The task receipt reconciled normalized usage at published reference rates. Actual charges, warm-cache behavior, hosted child execution, and Harbor artifact export remain unverified. [Step 7C evidence](evidence/integration-probe/step-7c.md)
