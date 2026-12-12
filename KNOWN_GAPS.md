# Known gaps

## Evaluation
- The official evaluation ran once, on `76a1475`: A 1/5, B 0/5, Best 1/5. **Its raw output was lost** because it was kept in memory-backed `/tmp`. Only an analysis made beforehand survives ([evidence/official-76a1475](evidence/official-76a1475/README.md)), so those figures cannot be traced to run files, and `runs/`, `traces/` and `RESULTS.md` are empty.
- All five B trials stopped on Gemini's rate limit with incomplete accounting. Two tasks failed in the verifier on network access for A and Best as well.
- During that evaluation the in-session test tool failed in all five repositories: no `git`, no home directory, a blocked `auth` package, a time or output limit, and failing tests. The missing `git`, home directory and `auth` access are still not supported.
- One attempt per task and configuration cannot separate a small quality difference from chance.
- Costs are reference estimates from published prices. No provider bill was observed, and GPT-6.2 Sol runs on a subscription.
- The evaluated policy (0.4.0, with pacing) is newer than the configuration first frozen at `76a1475`. It was written **after** the first official results were known, and its pacing and retries address the rate-limit failures seen there. Any run with it on the held-out tasks is a revised evaluation, not a first result on unseen tasks.
- Waiting for a provider limit counts against the task deadline. This affects Gemini most (12 requests and 200,000 tokens per minute).

## Routing
- In practice Best cost 28.7% more than always using the frontier model. Gemini needed about twice as many calls, which used up its price advantage.
- The first model choice uses rules, not an estimate of the whole task's cost or chance of success.
- Suspected complexity comes from a fixed English word list. It can still be wrong in both directions.
- After Sol has called a tool, the session cannot return to Gemini: Pi 1.8.0 cannot replay the signature Gemini requires. Stepping down then means lower effort only.
- Scope is strict. A repository containing an `auth` folder, or a symbolic link in its source folders, uses the frontier model throughout. Two of the five held-out repositories are in this position, so Best should behave much like A on them. In the first evaluation Best used Sol for every call on all five.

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
