# Current submission world

The active file is [world.yaml](world.yaml), Copperline **1.3.0** in the software domain, with 28 components. It matches the stored world pinned by all five bundles in the [current Admission record](../ADMISSION.md). The composed Pi, router, provider, meter and CI components model the platform. Built-in review, summary, handoff and FinOps lanes supply causal evidence and recovery actions for scenario checks. The project recognizes the FinOps tile, routing audit log and usage event stream for observability.

The world notes below describe earlier versions.

# Copperline engineering agent platform

Copperline is a Toronto payments company with 220 engineers. Payments and Identity engineers review changes, debug tests and delegate bounded summaries through Pi. The existing fleet pins a strong model. This world depicts a healthy routing pilot before any incident. The two endpoints are candidates for the real plugin and no live provider requests were made to build this world.

## Components and ownership

| Component IDs | Owner | Normal role and where to look |
|---|---|---|
| `pi-review`, `pi-summary` | Developer Experience operates Pi. Payments and Identity supply review tasks; engineering teams supply summary jobs. | Published task runners generate protected review/plan work and low-risk summary work. Their `runners` dashboards and `read_results` show completed work. A fresh context is represented by the summary workload, with a smaller prompt and its own cache-share assumption. |
| `router-review`, `router-summary` | AI Platform | Instances of the same published router represent enforcement in the Pi plugin. `read_policy`, `routing`, `below_floor`, `router_log` and `provider_429s` show policy and routing state. Review/plan must take tier 3. Summary traffic uses tier 1. Cross-provider fallback is disabled. |
| `routing-policy` | AI Platform with AppSec approval for protected paths | The versioned policy and ownership map are readable through the knowledge-base unit. The published router enforces the configured tier floor and shared request quota. The documented task budget, latency target and stepping rules describe the pilot design. |
| `decision-engines` | AI Platform | Two separately documented inputs to policy. Rules use trusted scope and run signals, including test failures and repeated edits. The alternative hosted classifier uses a bounded feature summary. Both advise model, effort, confidence and reason. |
| `openai`, `google` | The providers operate the endpoints and caches. AI Platform owns endpoint configuration. | The two simulated endpoints receive and bill requests independently. Check `status`, `requests_ok`, `rate_limited`, `provider_log` and `read_usage`. |
| `meter-openai`, `meter-gemini` | FinOps | Per-provider usage streams feed native `spend` dashboards. `read_meter` and usage records support reconciliation by provider. |
| `routing-records` | Developer Experience for the command, AI Platform for traces, Release Engineering for CI records | The knowledge base documents `/route`, disabling to the pinned model, JSONL decision records and receipts, and the CI and Harbor artifact lookup. These docs and native observations are the available surfaces. |
| `ci-rollout` | Release Engineering | A published deployment controller shows the candidate canary and rollout health. Normal CI would exercise build, policy fixtures and floor regressions. The simulator models release status, and the runbook describes where test evidence would be found. |

Both lanes have the same direction of traffic. Runner task → router → provider → corresponding router → runner result. Provider usage → corresponding meter is a separate stream. Policy, engine and trace documents and the CI controller are independently inspectable. The registry provides no matching runtime wires from those surfaces to these router ports, so they have no fabricated connections. The pilot uses direct endpoints and assumes no gateway.

## Provider economics and boundaries

Standard text prices in USD per million tokens checked 2026-12-08. The names “strong” and “economy” describe proposed roles. The candidate pair has a 10× published input and output price spread. Actual access, latency and accuracy on Copperline tasks require testing.

| Candidate | Input | Cached input | Output |
|---|---:|---:|---:|
| OpenAI GPT-5.4, the strong coding candidate | $2.50 | $0.25 | $15.00 |
| Google Gemini 3.1 Flash-Lite, the economy candidate | $0.25 | $0.025 | $1.50 |

[OpenAI GPT-5.4 model pricing](https://developers.openai.com/api/docs/models/gpt-5.4) · [Google Gemini 3.1 Flash-Lite pricing](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite)

OpenAI cache reuse depends on an eligible matching prefix and the selected model, API and retention settings. The guide describes an in-memory cache that typically lasts 5–10 minutes of inactivity on earlier models and separate supported extended-retention options. Confirm settings and usage for the eventual Pi endpoint. Gemini documents opportunistic implicit caching and separately managed explicit caches. The Gemini model price sheet quotes $1.00 per million token-hours for storage where incurred. The baseline assumes a cached share without measuring retention or incurring explicit cache storage. [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) · [Gemini context caching](https://aistudio.google.com/docs/caching)

At these rates, a 60,000-token warm OpenAI read costs $0.015, the same input charge as a cold Gemini request of the same length. With 500 output tokens, estimated totals are $0.02250 and $0.01575 respectively, before fees or classifier calls. Losing the warm OpenAI prefix while remaining on OpenAI instead raises that input charge to $0.15. Price both choices before each switch. A real estimate would use the serialized prefix, cache eligibility and age, destination endpoint, compaction epoch, output and any explicit caching charges. Paid rates and usage must be reconciled from real runs.

Swan uses integer cents per million raw input tokens (250 and 25), a 1,000 basis-point read rate and a 6× output multiplier. Cached counts are fixed workload inputs (16,000 of 20,000 review tokens and 3,000 of 6,000 summary tokens). Quotas, latencies, initial shares, task/latency budgets and alert thresholds are fictional pilot configuration. The adapters' `v1` and `v2` usage fields are simulated formats. Default unused model slots in each simulated provider are registry fixtures outside the candidate pool.

The published components do not execute Pi, hosted classifiers, the real policy file, Git/CI tests, context compaction, reasoning effort or the `/route` command. The world describes those through supported `builtin/knowledge_base@1` documents, with native observables used for live simulated routing, billing and rollout. The router's shared RPM quota and the simulated cost dashboard's daily alert do not enforce the proposed per-task money ceiling. Engineers are described via ownership and workload here. Their interviewable personas belong to the eventual scenario layer.

## Verification

**Current world.** `swan-interim` validated `software/copperline` 1.0.0 with `require_published: true`, returning `ok: true`, `storable: true` and zero issues across 12 component instances and 10 connectors. Both `world_validate` and `world_compose` returned `sha256:a17a238b927c1b238a6b2683a848b0446688219b966918a1b5fb76abf6f5163d`.

The earlier package validation recorded `sha256:e6eca5ced5113c797024865c270357894ae07a8323fe56dc3c5b35b211575439`. The current ZIP still matches the archive SHA-256 recorded in [`research/SCENARIO_DESIGN.md`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/cd1751b6bea7c8ea27bed8077ab948116ea19cab/research/SCENARIO_DESIGN.md) (`c4bb38d50452e278e177f3420d176fad178964894763635bc79e791e34bd7f25`), and its embedded `world.yaml` is byte-for-byte identical to the local file (SHA-256 `c175ede01976f6607d0b2338392bdcbf7f7c1bef3e1290d607dd24bb79255fcf`). The same source therefore has different hashes in the historical and current Swan results. The available evidence does not identify the server-side cause.

**Draft save (2026-12-08 19:14 UTC).** Before the save, `content_versions` returned no versions or conflicts for `software/copperline`. Through the Week 1 Interim-authenticated `swan-interim` connection, `world_save_draft` created a new `world.v2` item with no warnings or possible duplicates. Swan added the author handle to the stored ID, `software/basaznewdaniel-copperline`. A follow-up `content_versions` read confirmed one draft at version `1.0.0` with hash `sha256:a17a238b927c1b238a6b2683a848b0446688219b966918a1b5fb76abf6f5163d` and no parent version. The connection exposes no assignment-link verification tool, and the responses include no assignment ID.

The initial authoring checks covered component props and connector directions, kinds and schemas against `component_interface`. Offline, the official skill's strict YAML loader and local ID, layout and endpoint checks passed. The bundled standalone checker is a v1 linter and reported 142 errors and 22 warnings when tested on this v2 file. Its required `kind`, `ports`, `params` and `fidelity` fields and v1 endpoint syntax do not apply to these published references. [Official `simhours-world-author/SKILL.md`, “SwanScript components”; Swan `component_interface`, `world_validate`.]

| Healthy run | Review OpenAI successes / meter records | Summary Gemini successes / meter records | Other checks |
|---|---:|---:|---|
| Seed 1, 30 minutes | 174 / 168 | 232 / 232 | Zero below-floor routes, 404s, throttles, provider errors or simulation errors. All 168 review results observed by Pi used tier 3. |
| Seed 7, 90 minutes | 534 / 528 | 712 / 712 | Same zero-error checks. All 528 review results observed by Pi used tier 3. CI reached stable r2 with no rollback and zero 5xx. |

The 30-minute seed-1 replay reproduced digest `sha256:bf67c13565cc052c29f5221832c489bdccf307aa6b8aed797f237d0aa0caa630`; the seed-7 digest was `sha256:c2e95a567b5b83ea441ba92f453ddb75283329bc899fc6c07bca6d29a8744b9f`. Counters reflect tick cutoffs. The provider can finish requests whose next hop has yet to be observed by the meter or runner. At seed 1 each OpenAI request costs 2.15 simulated cents under the configured buckets, so 174 provider records and 168 meter records explain the 12.90-cent gap. Gemini had equal bill and meter totals at the cutoff. An incident should compare matching records or settle the window before concluding there is billing drift. [Swan `world_simulate`, 30 and 90 virtual minutes.]

**Multi-provider probe.** An in-memory variant wired the review router's request port to both providers and returned Gemini responses to that router. `world_validate` accepted the graph, yet at seed 1 for 30 minutes Gemini saw 145 unknown-model responses and 29 throttles, and the review router counted 406 completions for 180 routed tasks. The graph broadcasts and responses are not isolated by router on this wiring. The delivered world uses two independent lane pairs with one provider per router. That proves both lanes and billing work in the same world. Dynamic provider selection within one session requires dispatch and response correlation outside these primitives. The real plugin will select endpoints in Pi. [Swan read-only `world_validate` and `world_simulate`, ephemeral cross-wired variant.]

## Scenario authoring handoff

Three read-only 30-minute probes with seed 1 independently applied real published hooks at minute 10. They confirmed a computed surface for each mechanism. The later scenario bundles and their check status are recorded in `interim/ADMISSION.md`.

| Hook and target | Simulated difference from healthy | Scope for future evidence |
|---|---|---|
| `router-review.policy_field_renamed` | Effective floor 3 → 0 and 120 below-floor routes. OpenAI rejected 114 requests for an unknown model by cutoff. | Plugin/policy contract drift. The attempted weak model is paired to the wrong endpoint in this abstraction, so no successful live downgrade is demonstrated. Inspect the policy readout and router/provider observations. |
| `pi-review.prompt_prefix_changed` | Runner cached input per request 16,000 → 0. Provider cumulative billed spend moved from $3.741 to $7.845 at the same count of completed requests. | Use as a compaction or prefix-change proxy. Supply separate real Pi evidence of which prefix changed, and distinguish cache reset from increased volume. |
| `google.usage_fields_renamed` | Provider switched to v2 and its simulated bill stayed $0.3132. Meter recorded 216,000 cached tokens instead of 696,000 and spend rose to $0.4212. | Use as an adapter-contract incident. These are fictional usage shapes and do not establish a real Google API field migration. |

Use `component.observations` for changing component evidence and `kb.doc` for the runbook or policy. When authoring the scenario, verify how component actions and grading checks bind in the actual project workflow. These probes do not establish reachability, remediation or Admission. [Official scenario guide §§3.1 and 8; Swan published interfaces and `world_simulate`.]

**Intake blocker:** The generic, read-only Swan `scenario_check` applied the v1 world schema to this v2 file both as raw `world.yaml` and inside a world-only ZIP. The ZIP returned 106 schema issues including the domain-qualified ID and missing v1 component fields. This confirms the generic check path's limitation. The project-specific **Upload package (zip)** path is distinct and was not tested in this phase. Confirm that it accepts v2 and can admit scenarios against the world pin, or confirm the supported assignment-bound v2 draft and scenario workflow before investing time in complete scenarios. Keep the validated software-domain world intact.

## Observability candidate

The saved world and its original package are preserved. The local [1.1.0 candidate](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/interim/world/next/world.yaml) uses the stored world ID and adds one `builtin/audit_log@1` unit with the documented `audit.log` evidence view. It gives AI Platform a place to inspect recorded simulator operations alongside the existing cost and rollout telemetry. The audit unit has no invented ports, does not consume provider usage streams, and produced no headless observation rows in these runs. The original telemetry continues to come from the composed components.

The live registry graph classifies both usage meters and the deployment controller as `kind: component` even though their interfaces expose dashboards, logs and metrics. The project reported an observability checklist failure on that graph. Its matching implementation is not exposed by this connection. Whether the project accepts the native audit kind requires an assignment-side check.

The exact candidate validated as storable with 13 components, 10 connectors and zero issues. Its compiler hash is `sha256:64cb88d8ce9018701784bd79d71078e2ba519bc87371aada7392c31229fd61dc`. A 20-minute seed-1 healthy simulation and three individually faulted simulations returned zero errors. In each run, the original 12 components' final states and observation sequence matched the corresponding 1.0.0 run exactly.

Swan saved the candidate as a new draft version of `software/basaznewdaniel-copperline` without warnings. Registry and graph readback confirmed draft `1.1.0`, the validation hash above, 13 components, 10 connectors and `routing-audit-log` with `kind: audit_log`. Version `1.0.0` remains a draft. All three scenarios retain their `1.0.0` pins pending confirmation that the project observability checklist passes on `1.1.0`.
