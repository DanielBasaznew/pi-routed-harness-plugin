# Copperline scenario sources

| Alias | Scenario | Evidence and scope |
| --- | --- | --- |
| P1 | Routing policy drift | *The Routed Harness*, Week 1 brief, requires policy enforcement after engine advice. JSON Schema documents how a required field differs from an optional property. The failure and recovery model come from the published Swan model-router interface. Copperline plugin behavior is simulated. [JSON Schema object reference](https://json-schema.org/understanding-json-schema/reference/object#required) |
| C1 | Prompt-cache loss | Pi documents how successful compaction rebuilds context from a summary plus recent messages. OpenAI documents prompt-prefix caching and reporting of cached tokens. Provider cache reuse after compaction depends on how much of the eligible prefix remains. [Pi compaction reference](https://docs.pi.dev/latest/compaction), [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) |
| C2 | Prompt-cache loss | Firsthand local Pi 1.8.0 library exercise with synthetic session entries. Called `buildSessionContext` before and after appending a compaction entry with `firstKeptEntryId: kept`. The first projected message changed from `user` to `compactionSummary`; the final retained message and selected `openai/gpt-5.4` model were equal. This exercise measured context projection, with zero provider calls. Implementation is in `@earendil-works/pi-coding-agent/dist/core/session-manager.js`. |
| U1 | Usage-accounting drift | Gemini's GenerateContent reference defines `cachedContentTokenCount` as part of the total prompt count. The installed Pi Google adapter reads it into `cacheRead` and subtracts it from normalized uncached input. This was verified in source at `@earendil-works/pi-ai/dist/api/google-generative-ai.js`, lines 174–176. The scenario uses fictional Copperline envelopes. [Gemini GenerateContent reference](https://aistudio.google.com/api-reference/generate-content) |
| S1 | All three | The pinned Swan model-router, task-runner, llm-provider and usage-meter interfaces supplied the native hooks, actions and observable sources. Healthy and individually faulted seed-1 headless runs used the Copperline world for 20 virtual minutes. These are simulator observations. Public chat, session receipts and usage fixtures are authored examples. See [ADMISSION.md](ADMISSION.md) for check status. |

## Simulated observations (S1)

These matched-window comparisons use the saved-world-equivalent 1.0.0 payload, seed 1, a healthy control and one injected fault per run. The figures are simulator counters at virtual minute 15.

| Scenario | Healthy and faulted comparison |
| --- | --- |
| Routing policy drift | Below-floor decisions rose from 0 to 36, while the provider rate-limit counter stayed at 0. Protected review completions fell from 84 to 60. |
| Prompt-cache loss | The review usage meter rose from 180 to 267 simulated cents at 84 usage records in both runs. The provider completed 90 requests in each run. |
| Usage-accounting drift | The summary meter rose from 16 to 19 simulated cents at 120 records in both runs. The provider spend counter stayed at 16 simulated cents and completed requests stayed at 120. |

P1 and C1 document relevant contracts. C2 is the firsthand Pi observation, and U1 combines provider documentation with inspection of installed adapter source. S1 demonstrates behavior in Swan. The authored session receipts and usage envelopes are fictional, and no live provider cache, billing, or production incident was observed.
