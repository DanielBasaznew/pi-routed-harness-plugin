# Known gaps

## Size of this submission
- The first submission ([commit `80c0806`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/tree/80c0806a3301aa628f87e4b599c6995cf07012e5)) was about 3.9 million tokens, over the grader's 300,000 limit. `runs/` and `traces/` are now [compact copies](runs/README.md#these-are-compact-copies). Every Best decision is kept, but full Harbor results, verifier logs, ledgers, the per-decision A and B traces and most practice evidence are only in that commit.
- The test suite was cut from 171 Node and 55 Python tests to 119 and 21. Long end-to-end cases went first. These now have no automated test here: the `jev` engine, hosted `/delegate`, the fixed two-model probe, forecasts over several calls, most `task_patch`, `task_list` and `task_test` output cases, and the one-off practice and evaluation runners, which were removed with their tests. Plugin code in `src/` was last evaluated at `cf3859d`; compaction and the coding-mode off switch were added later and have not been evaluated.
- `package-lock.json` was removed. `.npmrc` limits npm to packages published before the lock file was made. On 2026-12-12 that gave the same 121 packages, with the same versions and checksums. It relies on the npm registry keeping them; the [README](README.md#install-and-run) shows how to restore the lock file.

## Evaluation
- The original official evaluation ran once, on `76a1475`: A 1/5, B 0/5, Best 1/5 ([RESULTS.md](RESULTS.md)). **Its full raw files were lost** when memory-backed `/tmp` cleared on WSL restart; [evidence/official-76a1475/](evidence/official-76a1475/README.md) preserves the main inspection logs; the rest are listed in [recovered/MANIFEST.md](evidence/official-76a1475/recovered/MANIFEST.md).
- A faithful detached-worktree reproduction (`reproduction_76a1475`) now populates [runs/](runs/README.md) and [traces/](traces/README.md) (compact files for all 15 trials) separately from the original records.
- Mode `B` failed as an unthrottled capability baseline (`0/5` complete accounting originally on `HTTP 429`; `1/5` complete in `reproduction_76a1475` as `4` trials hit Google `HTTP 503`/`429` with `maxRetries: 0`). Two tasks (`olofk__fusesoc-776_interface`, `sigma67__ytmusicapi-909_interface`) failed in Harbor's offline `NO_NETWORK` verifier for A and Best as well.
- Prediction-evaluation limits: the `0.105` `PREDICTIONS.md` Brier score is provisional over `3` binary forecasts, relies on the surviving `303`-call verification from the lost original batch, and `0` live compactions occurred to test post-compaction cache loss in production.
- `PREDICTIONS.md` has a probability for three of the five admitted Interim scenarios. `alt-usage-commit-mode-drift` and `alt-usage-hot-key-partition` were added without one, and none was written afterwards.
- The predictions were on GitHub before the Interim deadline (Wednesday 20:00 UTC). The final Interim files, with three of the five Admission results, were completed and pushed between 23:22 UTC that day and 00:17 UTC the next.
- During that evaluation the in-session test tool failed in all five repositories: no `git`, no home directory, a blocked `auth` package, a time or output limit, and failing tests. The sandbox now has an empty private home directory, but in "Best, after fix" the test run still failed in all four repositories that reached it: no `git` (`copier`), blocked `auth` modules (`hermes-webui`, `ytmusicapi`) and collection errors (`pyinfra`).
- One attempt per task and configuration cannot separate a small quality difference from chance.
- Costs are reference estimates from published prices. No provider bill was observed, and GPT-6.2 Sol runs on a subscription.
- The evaluated policy (0.4.0, with pacing) is newer than the configuration first frozen at `76a1475`. It was written **after** the first official results were known, and its pacing and retries address the rate-limit failures seen there. Any run with it on the held-out tasks is a revised evaluation, not a first result on unseen tasks.
- **The latency rule can stop a task on one slow reply.** It uses the median of up to five calls with no minimum count. In "Best, after fix" it ended `fusesoc` after two calls. The evaluated code is frozen, so this is not fixed.
- The "Best, after fix" total ($0.60195) includes that unfinished task. On the other four tasks it cost 14.3% **more** than the original Best.
- A **Best, after fix** run is not a like-for-like comparison with the original A, B and Best. Code, policy version (0.4.0 against 0.3.0), pacing, retries, an 8,192-token output cap, scope detection, escalation rules and the sandbox all differ, A and B are not rerun with them, each task still gets one attempt, and the changes were made knowing the held-out results. It shows what the improved plugin did, not how much the routing changes saved.
- A held bound for an overloaded request (HTTP 5xx) is an upper estimate (projected input with a safety factor, requested output cap), not an observed charge and not a guaranteed maximum. That task's accounting is reported as incomplete.
- Waiting for a provider limit counts against the task deadline. This affects Gemini most (12 requests and 200,000 tokens per minute).

## Routing
- In practice Best cost 28.7% more than always using the frontier model. Gemini needed about twice as many calls, which used up its price advantage.
- The first model choice uses rules, not an estimate of the whole task's cost or chance of success.
- Suspected complexity comes from a fixed English word list. It can still be wrong in both directions.
- After Sol has called a tool, the session cannot return to Gemini: Pi 1.8.0 cannot replay the signature Gemini requires. Stepping down then means lower effort only.
- Scope is strict. A repository containing an `auth` folder, or a symbolic link in its source folders, uses the frontier model throughout. In the first evaluation Best used Sol for every call on all five tasks. In "Best, after fix" two tasks started on Gemini; one denied search then moved `hermes-webui` to Sol for good.

## Turning routing off and everyday use
- `/route off` now works in coding mode. It pins GPT-6.2 Sol at medium effort for every later call, and budget, turn and file limits still apply. **This was added after every recorded run**, so it is proven offline only: real Pi 1.8.0 with the network replaced.
- A coding session handles one task and takes the command as its first prompt (`pi ... "/route off" "<task>"`). `ROUTED_HARNESS_PIN` cannot name the economy model in coding mode, because protected work may appear at any step.
- **There is no routed mode for everyday interactive coding.** `coding` runs only in Pi's print mode or through Harbor, with a task manifest. `auto` is an integration probe that can read only `README.md`. Engineers could not use the plugin for normal work as it stands.

## Compaction
- Routed sessions now compact. **This was added after every recorded run**: until commit `5d405c3` the plugin cancelled compaction, so no run contains one. It is proven offline only: real Pi triggers it, saves it and continues the task.
- The plugin writes the summary itself by extracting requests, tool calls, failures and notes. That costs nothing and needs no model, but it is not a model-written summary. Reasoning and file contents are dropped, so the agent may have to read files again.
- Evidence from dropped messages is kept in memory only. After a restart, protected-work scope starts as unknown again, which is the cautious side.
- Branch summaries (`/tree`) are still cancelled in routed sessions.

## Estimates
- Before-call estimates were 43% above the cost priced from reported usage over 47 practice calls. Expected output and early cache misses are the main causes. In "Best, after fix" they were 82% above over 98 calls. In the reproduction (older code, policy 0.3.0) they were far worse: $4.20 estimated against $0.72, or 5.8 times the cost, and too high on all 109 calls. That version estimated prompts at about twice their real size (2.80 million tokens against 1.39 million), priced the excess as uncached input, and assumed 512 output tokens for every call (146 on average).
- The receipt's pinned-A figure prices the turns that were observed, not the turns A would have taken. In trial 03 it said $0.047; the real A run cost $0.018. Do not use it as a measured saving.
- Lower cache credit after changing effort is an assumption, not a measurement.

## Not exercised with live providers
- HTTP 429 and 503, Retry-After, retries and the refusal to send an uncapped request. A 503 retry is tested with real Pi and the real adapters with the network replaced.
- A delegated child call on this version. In "Best, after fix" the model asked once and the policy refused it as uneconomical. The full lifecycle was tested offline with real Pi and a replaced network.
- Whether either provider enforces the output cap. No response came near it.
- Parallel Gemini tool calls.

## Platform
- Sol's request limits are unknown; the configured values are assumptions. Gemini's daily limit (500) is not enforced by the plugin.
- Tests inside the sandbox have time and output limits but no separate CPU or memory limit.
- The TypeScript code is not type-checked.
- The Codex token cannot refresh during a run, so one that would expire mid-task is refused at the start.
