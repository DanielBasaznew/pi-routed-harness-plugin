# Known gaps

## Evaluation
- Until `RESULTS.md` is filled, A, B and Best have **not** been run on the held-out tasks. Everything else here comes from practice tasks.
- One attempt per task and configuration cannot separate a small quality difference from chance.
- Costs are reference estimates from published prices. No provider bill was observed, and GPT-6.2 Sol runs on a subscription.
- The evaluated policy (0.4.0, with pacing) is newer than the configuration first frozen at `76a1475`. It was changed on practice evidence before any held-out run, because the frozen policy had no request pacing.
- Waiting for a provider limit counts against the task deadline. This affects Gemini most (12 requests and 200,000 tokens per minute).

## Routing
- In practice Best cost 28.7% more than always using the frontier model. Gemini needed about twice as many calls, which used up its price advantage.
- The first model choice uses rules, not an estimate of the whole task's cost or chance of success.
- Suspected complexity comes from a fixed English word list. It can still be wrong in both directions.
- After Sol has called a tool, the session cannot return to Gemini: Pi 1.8.0 cannot replay the signature Gemini requires. Stepping down then means lower effort only.
- Scope is strict. A repository containing an `auth` folder, or a symbolic link in its source folders, uses the frontier model throughout. Two of the five held-out repositories are in this position, so Best should behave much like A on them.

## Estimates
- Before-call estimates were 43% above the cost priced from reported usage over 47 practice calls. Expected output and early cache misses are the main causes.
- The receipt's pinned-A figure prices the turns that were observed, not the turns A would have taken. In trial 03 it said $0.047; the real A run cost $0.018. Do not use it as a measured saving.
- Lower cache credit after changing effort is an assumption, not a measurement.

## Not exercised with live providers
- HTTP 429, Retry-After, retries, pacing waits and the refusal to send an uncapped request.
- A delegated child call on this version. The lifecycle was tested offline with real Pi and a replaced network.
- Whether either provider enforces the output cap. No response came near it.
- Parallel Gemini tool calls.

## Platform
- Sol's request limits are unknown; the configured values are assumptions. Gemini's daily limit (500) is not enforced by the plugin.
- Tests inside the sandbox have time and output limits but no separate CPU or memory limit.
- The TypeScript code is not type-checked.
- The Codex token cannot refresh during a run, so one that would expire mid-task is refused at the start.
