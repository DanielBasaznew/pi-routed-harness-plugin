# Step 7C hosted intelligent routing

The confined Pi 1.8.0 hosted probe passed on 2026-12-10 with the weighted engine and policy 0.3.0. Both selected models matched dispatch, and both calls shared one task ID with distinct request IDs. The call records identify active routing even though the load marker retains the original probe label. [Sanitized hosted trace](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/evidence/integration-probe/step-7c-live.jsonl)

| Call | Dispatched model | Pi effort | Input | Output | Cache read / write | Response | Reference estimate |
|---|---|---|---:|---:|---:|---:|---:|
| Initial | `google/gemini-3.5-flash-lite` | low | 676 | 58 | 0 / 0 | 2,508 ms | $0.0003478 |
| Continuation | `openai-codex/gpt-6.2-sol` | medium | 1,505 | 15 | 0 / 0 | 3,511 ms | $0.0031600 |

The first recommendation was economy/low and was approved. The guard denied the protected sentinel read. The continuation recorded two tool results and one failure, and scope became sensitive. The engine still recommended economy/low. Policy overrode the tier and effort to frontier/medium and recorded `switch_required_by_constraints`. The decision priced staying at $0.0020123 and switching at $0.010002 before dispatch.

The settled receipt matched the final task journal checkpoint. It records **2,181 input and 73 output tokens**, zero cache hits, **$0.0035078 total reference estimate**, zero unknown calls, zero outstanding requests or reservations, and `accountingComplete: true`. Google usage was attributed using the matching logical-response stream evidence and Sol usage using an HTTP response observation. `actualBillingUsd` was null. The $0.016978 pinned-A figure is a cold reference counterfactual on the observed turns.

This verifies one weighted, read-only hosted switch and its protected-path override. The hosted trace does not exercise the rule-based engine, hosted child execution, warm-cache behavior, actual billing, or Harbor export. The control commands were verified separately using synthetic providers.

## Reference schedules and preflight

Public prices verified on 2026-12-10. These are reference schedules, separate from the launch account's effective rates.

| Exact model and schedule | Input | Cached input | Output | Cache terms |
|---|---:|---:|---:|---|
| GPT-6.2 Sol, OpenAI Standard API, short context | $2.00 | $0.10 | $10.00 | $2.50 for 30-minute writes or $5.00 for 12-hour writes per million tokens. Above 272K input tokens, input and cache rates double and output increases by 1.5×. [OpenAI model pricing](https://developers.openai.com/api/docs/models/gpt-6.2-sol#pricing) |
| GPT-6.2 Sol, Codex Standard credit schedule | 50 credits | 2.5 credits | 250 credits | No separate cache-write charge on that credit schedule. Included subscription usage and the account's effective cash charges remain unverified. [Codex pricing](https://learn.chatgpt.com/docs/pricing) |
| Gemini 3.5 Flash-Lite, Gemini Developer API Standard paid tier | $0.30 | $0.03 | $2.50 | Separate explicit cache storage at $1 per million tokens per hour. The confined probe does not create an explicit cache. [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) |

Rates are per million tokens unless a storage duration is shown. The OpenAI Standard API row does not apply to the Codex OAuth account. The Gemini project tier has not been verified in this launch environment.

The [separate draft policy](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/evidence/integration-probe/step-7c-policy.draft.json) contains a $7.40 reference ceiling for one request per model. At Pi's catalog limits, GPT-6.2 Sol contributes $6.92 using the long-context 12-hour write rate across 500,000 input tokens and the long-context output rate across 128,000 output tokens. Gemini contributes $0.478413 using the uncached rate across 1,048,576 input tokens and the output rate across 65,536 output tokens. This deliberately overestimates a small README probe under those reference assumptions. The ceiling governs estimated reference cost only. The draft supplies published rates and conservative bounds. Billing rates and measured latency baselines remain unset.

The initial preflight lacked a Gemini credential. The later private launch used Google API-key access and Codex OAuth. Its operator policy included a 7,000 ms latency target with measured baselines of 1,165 ms for Gemini at low and 3,362 ms for Sol at medium. The repository draft remains fail-closed.

A credential-free Pi 1.8.0 RPC run with synthetic providers verified the local control path. The route switched providers after a blocked attempt to read a protected path, emitted its task receipt, and explained the last selection via `/route`. The subsequent `/route off` switched Pi's selected model to the physical frontier pin. The fixture's usage and latency carry no hosted or billing evidence.

The reference mode additionally requires `ROUTED_HARNESS_REFERENCE_PROBE=1`, limits the predefined public README probe to two dispatches, and journals reference estimates separately. The latency target and model-and-effort baselines are still required. This mode cannot authorize general parent work or a hosted child.
