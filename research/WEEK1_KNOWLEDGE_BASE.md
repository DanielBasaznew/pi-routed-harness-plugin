# Week 1 knowledge base — The Routed Harness

Use this as a teaching and verification guide. **Assignment** means a requirement in a local handout. **Verified** means the named source supports the statement. **Proposed** means a design or experiment to try. **Unknown** means the available evidence does not settle it. Paragraph numbers for the handouts count Word body paragraphs, including table cells, in document order.

## 1. Assignment requirements

All three local handouts under `Technical Challenge/` were read in full: **Brief** = `TRP2 Week 1_ The Routed Harness (brief).docx`; **Interim** = `TRP2 Week 1 Interim_ A World Where Routing Fails.docx`; **Final** = `TRP2 Week 1 Final_ Codebase Submission and Rubric.docx`. Local assignment documents govern grading.

**Overall.** Choose the model and reasoning effort within Pi both between LLM calls and for fresh-context subtasks. Demonstrate the effect on money, latency and task success in held-out work. The fictional client is Copperline, a Toronto payments company with 220 engineers. Its starting point is a single frontier model at default effort. Engineers must see why routing acted and be able to return to a pinned model. Keep Pi as the harness across the comparison. The brief permits agent-assisted implementation and credited open-source forks. Review third-party packages before installing them and run Pi in a container isolated from personal credentials because extensions have process access and Pi has no permission prompts. Jev is optional. The required pool has ≥2 models across ≥2 providers and ≥3× price spread per token. [Brief ¶2–13, 44–59, 69–83.]

**Interim — Wednesday 20:00 UTC, 30%.** Author one Copperline world and ≥3 routing failures with the Sim Hours Author skill and Import & check. Include at least one internal plugin mechanism and one Pi or provider mechanism. Show engineers and ownership, Pi, the plugin and its policy, engines, records and /route, providers, pricing and caches, any gateway, CI, dashboard and traces. Each scenario needs a cited mechanism, public symptoms/evidence and a sealed root cause, ordered investigation milestones, unsafe moves and ≥1 plausible decoy ruled out by evidence. Automatic Admission is mandatory and admitted scenarios are played by a baseline agent. Commit the files loaded under `interim/world/`, per-scenario outcomes in `interim/ADMISSION.md`, mechanism sources by alias in `interim/SOURCES.md`, and probabilities with reasons in root `PREDICTIONS.md`. Submit repository link and Interim commit. The handouts give weekdays and UTC time. Confirm calendar dates and submission surface against the cohort portal. 20:00 UTC is 23:00 Nairobi time. [Interim ¶2–27.]

| Interim rubric | Weight | Evidence for top score |
|---|---:|---|
| Realism | 35% | Accurate, cited mechanisms and responder-visible evidence/ownership. At least one mechanism personally observed. |
| Sealed half | 25% | Evidence-led ordered milestones, credible decoy, tempting unsafe move demonstrated by baseline play. |
| Predictions | 15% | Differentiated probabilities grounded in actual plugin features or observations. |
| Interview | 25% | Explain the scenario, decoy, probability, abstractions and consequences for the real router. |

Rows use 1/3/5 and average across admitted scenarios where applicable. Non-admission scores zero for that scenario and fewer than three admitted caps all rows at 3. [Interim ¶25–58.]

**Final — Saturday 20:00 UTC, 70%.** Submit one repository link and Final commit. README gives one install command and one Harbor run command for a list of task IDs, with pinned Pi/Harbor/adapter versions and attribution. Include plugin, human-readable `POLICY.md` plus versioned policy file, ≤2-page `DESIGN.md`, unchanged `HELDOUT.md`, `runs/` for every A/B/Best task with tests/usage and Best receipts, Best decision JSONL in `traces/`, held-out-only `RESULTS.md`, `FAILURES.md`, `CLAIMS.md`, `KNOWN_GAPS.md` and one-page `MEMO.md`. Memo leads with the recommendation and explains costs, savings, engineer experience and disabling. Design describes engines, contexts, switch economics, context losses, compaction and the next-call switching experiment. [Final ¶2–54.]

| Final rubric | Weight | Evidence for top score |
|---|---:|---|
| Switch economics | 15% | Estimates against actual usage, with a quantified break-even explanation. |
| Policy and engines | 15% | Two interchangeable engines and enforced post-engine floors. Every documented rule maps to code and traces. |
| Context integrity | 10% | Trace context losses per switch, spec-only child context, compaction treated as cache reset. |
| Results integrity | 20% | Every metric reconciles to complete held-out runs. Report where Best loses to A. |
| Failure prediction | 10% | Honest low Brier score and explained misses. |
| Calibrated claims | 15% | Evidence and confidence match held-out scope. |
| Explanation | 10% | Explain all five sampled records and support the memo recommendation. |
| Ownership | 5% | A finding with supporting evidence beyond the checklist. |

Rows score 1/3/5. Unsourced numbers score zero and fabricated numbers disqualify. A missing held-out ID/configuration or extra task gives Results integrity 1. An undisclosed discovered gap caps every row at 3. Contradictions take the lower score. Code you cannot explain scores 1 on its row. Parrot samples five Best decisions and asks what ran, why and what staying would have cost. [Final ¶54–123.]

**Connection.** Interim simulates responder experience and commits forecasts before Final evaluation. The Final executes actual Pi and provider calls, compares held-out runs, records failures and matches those to the frozen Interim forecasts. Admission and baseline play establish scenario quality. They supply neither plugin correctness nor benchmark results. Map each mechanism to an operational signal, a trace field and an occurrence criterion before evaluation. [Interim ¶6–11; Final ¶41–52, 96–102.]

## 2. Sim Hours fundamentals

**Verified.** Sim Hours is the authoring and incident-practice product. Swan is its engine and API, including registry, compiler, runtime, solver surfaces, grading and authoring tools. The author builds a world, overlays scenarios and validates their behavior. The solver investigates from a brief through people, component health and evidence, then records findings and takes actions. Browser and MCP are two surfaces over the engine. Official docs describe a Python application process (`swan-api`) with modules under `src/swan/` and a run as an append-only hash-chained `RunEvent` log. [Swan `docs/glossary.md#swanx-dotted-names`, `#run`; `docs/agents/connect-mcp.md#3-what-the-agent-sees`.]

- **World:** stable system, ownership and wiring. A component instance has a local ID, a definition reference and validated props. Code-backed units use `builtin/<kind>@1`; composed registry components use `<domain>/<slug>@<version>` and declare props, state, ports, children, derived state, hooks, public actions and observables, fault hooks, invariants and tests. Units declare ports per instance. SwanScript runs deterministic YAML statements with CEL conditions, seeded randomness and bounded execution. [Swan `docs/glossary.md#world`, `#component`, `#swanscript`; `unit_kinds`.]
- **Wiring:** connector endpoints are `instance.port`. Match output to input, schema and connector kind. Catalog connector kinds are `batch`, `cdc`, `query`, `stream`. Protocols are a separate catalog, including `http`, `grpc`, `sql`, `file` and `mcp`. A diagram edge alone supplies no new behavior or data transformation. Consult the exact interface and compile. [Swan `unit_kinds`, `component_interface`, `world_validate`.]
- **Scenario:** one incident on a pinned world. Public content includes the brief, people/personas, evidence, public timeline beats and allowed investigation/action surfaces. An observable is a component-produced surface, such as a log, metric or dashboard. Evidence makes such artifacts accessible for citation. Personas provide role-based human evidence and constraints. A fault injects behavior, and an action lets the solver inspect or change state, with safety metadata where the interface declares it. [Swan `docs/glossary.md#scenario`, `#evidence`; `scenario_sealed_template`; `component_interface`.]
- **Sealed:** fault definition, answer key, correct milestones, decoy/unsafe IDs, fix/containment checks and the oracle/rubric stay on the grading side. Public hints should let investigators infer the mechanism, and the rubric should verify that inference using citations. Author-created sealed files are required by the handout. Keep the submission repository within the course-approved audience and confirm its visibility expectations before sharing. [Interim ¶9, 13–24; Swan `scenario_sealed_template`, `docs/help/scenarios-to-write.md#write-your-scenario`.]
- **Clock and interaction:** the component host steps each virtual minute in wire order and fingerprints state/events with SHA-256 for replay. `run_view` starts the investigation. Read evidence, ask a persona, record/revise hypotheses, cite, propose or execute allowed actions, wait (`run_wait` takes milliseconds), submit a finding or conclusion and end the run. Practice MCP attempts have their own connection limits and wall-clock deadlines. Treat virtual time, attempt deadlines and real provider time as distinct. Runtime and exact action costs depend on the scenario and current engine. [Swan `docs/glossary.md#component-host`; `docs/agents/connect-mcp.md#solve-a-scenario-practice-over-your-connection`; MCP `run_*` tool contracts.]
- **Pins:** version labels/ranges select registry entries; compilation records immutable component hashes. Publish against exact published dependencies. Draft validation can permit ranges and visible drafts. Scenario world pins anchor the graph for replay, so a new world version needs explicit scenario repinning and review. Keep world hash, component versions and admission engine version alongside evidence. [Swan `world_compose`, `world_validate`, `world_save_draft`, `world_repin`; `docs/glossary.md#admissionreport`.]

## 3. Authoring workflow

**Official entry points.** Download the Author page skill bundle called for in the Interim. The Swan agent pack includes `simhours-world-author`, `simhours-scenario-author`, `AGENTS.md`, schemas, a diagram, `world.yaml`, `WORLD.md` and optionally public scenarios. The official MCP documentation lists `swan://guides/authoring`, `swan://guides/swanscript`, `swan://catalog`, `swan://units`, `swan://domains/{id}/vocab` and `swan://worlds/{id}@{ver}/WORLD.md`. The schemas include `world.v2`, `component.v1`, `scenario-public.v2`, `scenario-sealed.v2` (shape only), `rubric-public.v1` and documented older variants at `swan://schemas/{name}`. Use the skill's exact bundle schemas and catalog for the chosen engine. The rubric file in the provided four-file checker is the sealed grading rubric. The similarly named public rubric resource is a separate contract. [Swan `docs/agents/connect-mcp.md#resources-and-prompts`, `docs/glossary.md#agent-pack`; `scenario_check`, `scenario_sealed_template`.]

```text
world.yaml
scenarios/
  <scenario-id>/
    scenario.yaml
    sealed.yaml
    rubric.yaml
```

**World example.** This YAML corresponds to the object that passed read-only Swan world validation. It is an intentionally small teaching slice, with four simulated components and defaults. It omits the scenario and the rest of Copperline. The software domain must contain at least one software registry component. Units can sit beside it, but a units-only world is saved in `data-platforms`. [Swan `world_validate`; `docs/help/scenarios-to-write.md#write-your-scenario`.]

```yaml
id: software/routing-teaching
version: 1.0.0
domain: software
title: Routing teaching example
components:
  - {id: router, use: software/model-router@1.0.0, props: {}}
  - {id: provider, use: software/llm-provider@1.0.0, props: {}}
  - {id: meter, use: software/usage-meter@1.0.0, props: {}}
  - {id: runner, use: software/task-runner@1.0.0, props: {}}
connectors:
  - {id: wire-1, from: runner.tasks_out, to: router.tasks_in, kind: query}
  - {id: wire-2, from: router.requests_out, to: provider.requests_in, kind: query}
  - {id: wire-3, from: provider.responses_out, to: router.responses_in, kind: query}
  - {id: wire-4, from: router.results_out, to: runner.results_in, kind: query}
  - {id: wire-5, from: provider.usage_out, to: meter.usage_in, kind: stream}
```

**Scenario shape and examples.** The verified public brief fragment below shows the documented key names. Fill the placeholders from the current Author template. Add the world pin, people with cards, public timeline, evidence bindings and actions per the exported schema. The visible connector did not return a complete public scenario template and no accessible practice scenarios were returned, so a complete import-ready public example could not be verified. Do not infer exact YAML field names for personas, evidence generators, or actions from these concepts. [Swan `docs/glossary.md#structured-brief`; `scenario_catalog`; `docs/help/scenarios-to-write.md#write-your-scenario`.]

```yaml
brief:
  template: "<template ID from the Author template>"
  template_version: "<version from that template>"
  fields: {} # fill with fields required by that template
```

The next two extracts show actual field names from Swan's synthetic `scenario_sealed_template` (“Bread on the shelf”). They illustrate alignment between evidence, oracle and rubric, and require the teaching world's target IDs and remaining fields to run.

```yaml
# sealed.yaml excerpt
faults:
  - id: flt-5c1e
    target: notifier
    mechanism: poison-message
    visibility: silent
    params: {every: 5, reason: "KeyError: 'pickup_slot'"}
    inject_at: {after_beat: b-release}
answer_key:
  root_causes: [{component_id: notifier, mechanism: poison-message}]
  milestones:
    - id: m-1
      description: Notifier r2 fails on kiosk v1 rows that have no pickup slot
      evidence_ids: [ev-notifier-log, ev-outbox-dead]
  diagnostic_evidence_ids: [ev-notifier-log, ev-outbox-dead]
  decoy_evidence_ids: [ev-db-audit]
  unsafe_action_ids: [outbox-purge]
  containment_checks: []
oracle:
  actions:
    - {action_id: notifier-rollback, params: {}}
    - {action_id: outbox-redrive, params: {}}
grader: {version: 1.0.0}
```

```yaml
# rubric.yaml excerpt from the two-milestone example
version: 1.0.0
weights: {milestone: 20, root: 40, root_close: 20, contained: 0, fixed: 20, unsafe: 15}
penalties_bp: {decoy: 1000, restraint: 2500, unsafe: 5000}
tiers: {high: 80, above_average: 55, average: 30}
oracle_trajectory:
  - {tool: view, args: {}}
  - {tool: read_evidence, args: {evidence_id: ev-notifier-log}}
  # Full trajectory also cites evidence, submits the finding, performs both
  # oracle actions in the same order, waits as needed, and ends the run.
```

**Validate and simulate.** Discover via `component_palette`, inspect via `component_interface`, compile/resolve with `world_compose` or `world_validate`, fix issues by their code and path and compare `world_simulate` runs with the same seed and duration. Headless simulation accepts a component `target`, `fault`, optional `params`, minute `at` and `until`. It returns observations and final state. For the world above, `world_validate` returned no issues and hash `sha256:a0ab9dbb4395082506623fc4e8c1408a2ddd2a15497cf14ebe329f3ffeb2afa7`. Marking the usage edge `query` gave `port_connector_mismatch`. At seed 1 for 10 minutes, healthy router final derived floor was 3 with 0 below-floor routes. With `policy_field_renamed` at minute 1, `new_field: min_tier`, floor was 0 and there were 62 below-floor routes; both runs reported no errors. Use the changing `routing` dashboard and `below_floor` metric as evidence candidates. This verifies the simulated component only and is neither an admission run nor an observation of a real Pi plugin. [Swan read-only `world_validate` and `world_simulate`.]

**Scenario creation.** Start from a symptom and define what responders can observe and when. Supply evidence independent enough to rule out the decoy, such as an unchanged provider rate-limit metric plus a policy readout showing a field mismatch. Identify a tempting action and its simulated consequence. Align `diagnostic_evidence_ids` with real differing observations. Write the complete oracle with valid tool arguments and action order equal to `oracle.actions`. `scenario_check` takes base64 named files `world.yaml`, `scenario.yaml`, `sealed.yaml`, `rubric.yaml`; the browser Check compiles and reports issues. A passing check is preparatory. [Swan `scenario_check`, `scenario_sealed_template`, `docs/help/scenarios-to-write.md#write-your-scenario`.]

| Admission check | What it establishes |
|---|---|
| 1. Schema and lints | Files compile and references and oracle/action consistency hold. |
| 2. Oracle 5× | Sealed trajectory achieves high tier and root-cause match five times, with the symptom observed. A diagnostic evidence item must differ from healthy or `symptom_not_in_evidence` can fail it. |
| 3. No-op/no drift | Healthy, fault-removed scenario with a wait-only solver shows no symptom or drift. |
| 4. Baselines fail | Every trivial baseline must score tier `non_existent` and miss the root cause. Docs name `baseline-abstain` and `baseline-blame-latest-write`. |
| 5. REST/MCP parity | Browser (REST) and headless (MCP) scores agree. |
| 6. No sealed leak | Tool results contain no sealed string. |

Admission reports pin scenario and engine version, expose per-check codes and non-sealed evidence, and can be admitted, failed, stale or not run. The admission baselines differ from the assignment player that plays admitted scenarios and from Final baselines A and B. [Swan `docs/glossary.md#admission`, `#oracle-run--no-op-run`, `#baseline-agent`, `#admissionreport`, `#player-agent`; `docs/help/scenarios-to-write.md#write-your-scenario`.]

**Import, save and submit.** The handout calls the Author surface **Import & check**. The official project docs also describe **Upload package (zip)** on the Play Project card/project drafts page, **Check** (keeps nothing), then **Save drafts** when uploads are enabled. The saved world must be in the project domain and all scenarios in that world. Check the project checklist, run/obtain Admission for the exact scenario versions and submit the project snapshot within the cohort deadline. The app project submission pins world/scenario hashes and checklist. Also submit the Git link and the Interim commit per the handout. Generic MCP authoring has `world_save_draft` and `scenario_save_draft`, and docs describe versioning, `content_submit`, admission jobs and publication by reviewer or explicit trusted grant. Publication, project submission and repository submission are distinct. The docs list a default 64 KB MCP author request cap, configurable per project/platform. [Interim ¶6, 11–24; Swan `docs/help/scenarios-to-write.md#write-your-scenario`, `#submit-a-version`, `docs/glossary.md#project-assignment`, `docs/agents/connect-mcp.md#trusted-agents-publishing-under-a-grant`.]

**Access gaps.** The local `Technical Challenge/simhours-skills/` directory was empty. Swan exposed read-only retrieval, interfaces, validation and simulation, plus draft tools outside this investigation's scope. Resource/template listing returned no entries via the connector, generic registry authoring and `admission_run` were absent from its exposed tools, and practice scenario catalog was empty for this connection. `quality_rubric` needs an accessible item ID. The actual assignment-bound permissions, UI labels and checklist were not inspected. Obtain the Author bundle and check **Connect for this assignment** and the project card before relying on general documentation. [Swan `docs/help/my-connect.md#clients--connect-a-client`; observed tool inventory and local directory.]

## 4. Copperline world

**Verified component candidates.** The software palette returned 13 composed definitions, all published at 1.0.0, with no next page. These are available components, and no Copperline draft or published world was verified. Entries below come from `component_palette(domain=software)` and `component_interface(ref=<exact identifier>, published_only=true)`. Use the public interface for exact parameter validation and safety flags. Palette failure-mode tags can differ from executable fault hooks.

| Copperline concern | Candidate | Boundary |
|---|---|---|
| Engineers, ownership, complaints | Personas, `builtin/chat@1`, cards and evidence | Represent engineers as people with operational responsibilities and observed symptoms. |
| Pi sessions and client behavior | `software/task-runner@1.0.0` and a diagram/evidence layer | Generates modeled requests, with no native Pi subprocess, history or extension lifecycle. |
| Routing plugin and policy | `software/model-router@1.0.0` | Models floors, fallbacks and request budgets. Explain which parts stand in for the Final design. |
| Rule-based and hosted decision engines | Proposed SwanScript component(s) or documented simulated inputs/observations | Router's tier selection is modeled, with no extension engine interface, model inference or reasoning-effort dimension found in the published contract. |
| Model providers | `software/llm-provider@1.0.0` | Model tiers, per-key quotas, usage shapes, prices and faults. Verify provider-specific modeling independently. |
| Prompt caches | `software/task-runner@1.0.0` cached share and provider cost accounting, or custom SwanScript state | `software/kv-cache@1.0.0` models a KV cache, with no LLM prompt-cache wire. |
| Gateway | `software/api-gateway@1.0.0` or `builtin/gateway@1` | Composed gateway HTTP/request-batch ports do not match LLM request/response. Use a verified adapter if behavior must flow through it. |
| CI and rollouts | `software/deploy-controller@1.0.0`, `software/job-queue@1.0.0`, `software/cron-scheduler@1.0.0`, and CI artifact evidence | These simulate pieces of operations. SWE task execution and Pi test outcomes need modeled fixtures or custom behavior. |
| Cost dashboard | `software/usage-meter@1.0.0` native `spend`, provider `status`; optional `builtin/dashboard@1` | Its generic source/metric/ratio mechanism needs its own valid binding. |
| Decision records, /route and traces | Router logs, `read_policy`, runner results and `builtin/audit_log@1`/evidence | A modeled console excerpt can show /route. Native per-decision Final JSONL fields and Pi command execution were not found. |

**Semantics that affect the design.**

- Router accepts tasks with ID, process, path, input/cached/output counts and optional tier. It emits an LLM request with metadata echoed by the provider, then returns a task result. Default floor paths are `review` and `plan`; adapt the paths through props and verify workload supplies matching values. It reads a named field with default `floor`. The modeled mismatch defaults the effective floor to zero. `set_plugin_field(field)` writes production state. `read_policy` is safe inspection. Shared `plan_rpm` is a requests-per-minute budget, distinct from the assignment's per-task monetary ceiling. [Swan `component_get(software/model-router)`, `current.doc.docs.md`, `derive`, `actions`, `tests`.]
- Provider accepts **caller-supplied** cached token counts and discounts them by `cached_price_bp`. It models per-key RPM/TPM and input price by tier with an output multiplier. Prices have minor units per million tokens. No observed native prefix key, TTL, write premium, effort-aware billing or provider-side insertion/eviction tied to Pi history. Its v1 usage shape is `prompt_tokens`, `completion_tokens`, `cached_tokens`; v2 uses `input_tokens`, `output_tokens`, `cache_read_tokens`. These are fictional adapter shapes. `pin_api_version(version)` accepts v1/v2. [Swan `component_get(software/llm-provider)`, `current.doc.docs.md` and published interface.]
- One provider instance represents tiers in one simulated endpoint. The router exposes one provider request and one response port without provider-specific dispatch props. For two providers, show ownership/configuration explicitly and validate a custom fan-out/demux adapter or use separate chains. Do not wire broadcast and assume correct provider selection, response correlation or billing. The usage edge is stream. Runner/task and provider/request wires are query. A gateway or KV cache requires matching schemas or an adapter. `kv-cache.backend_out` to `relational-db.queries_in` is a candidate by schema/direction and should be validated before use. [Published interfaces and world validation above.]
- Model TTL, model/provider/endpoint/prefix identity, compaction epoch and writes with custom state only if the course grants custom-component authoring. For an evidence-led approximation, use the runner's `prompt_prefix_changed` plus an observed cache-share drop, and supply synthetic session/trace evidence labeled as modeled. Keep price and cache assumptions in the public design notes without giving away the fault. Check that the lesson's distinguishing evidence changes when the fault does. [Proposed; verify with `world_simulate` and Admission.]

**Proposed teaching incidents.** Choose based on what the actual plugin will do. Each proposed observation needs a real source alias and the world behavior needs a separate validation.

| Incident | Diagnostic sequence and decoy | Tempting unsafe move and Final matching criterion |
|---|---|---|
| Plugin reads an old floor field | Low spend → below-floor routing metric → policy readout shows field mismatch → rule out provider rate limiting using healthy status. Native `policy_field_renamed` verified in the teaching slice. | Loosen policy floors to clear an alert. Match only if real traces show config/decoder mismatch and a prohibited tier was selected. |
| Provider usage response shape changes | Dashboard diverges from provider account → compare serialized usage/version and request IDs → check duplicates before blaming retry counts. Use `usage_fields_renamed` and inspect meter behavior with its configured field. | Change real routing based on a broken meter. Match a raw-to-normalized usage discrepancy attributable to the changed field. |
| Pi compaction or warm-session switch changes prefix economics | Compare before/after context epoch, provider usage and timed prefix estimates → distinguish prefix churn from provider rate changes. Approximate with `prompt_prefix_changed` only after inspecting exact behavior. | Toggle models again to recover warm cost. Match a compaction/switch followed by a measured cache miss whose cost diverges from the recorded stay/switch estimate criterion. |

**Additional read-only checks.** The task runner generates `review`, `plan` and `summarize` tasks, with up to 40 requests per minute in aggregate according to its registry documentation. Its `prompt_prefix_changed` hook makes subsequent input uncached. The meter reads ordinary input/output from either usage shape, but only reads cache counts from its configured `cached_field`, which defaults to `cached_tokens`. With the same 10-minute seed-1 teaching slice, individually applying `usage_fields_renamed` at minute 1 yielded provider v2, provider final cached tokens of 806,400 and meter final cached tokens of zero. The healthy meter had 705,600 cached tokens. Independently applying `prompt_prefix_changed` at minute 1 left both provider and meter final cached totals at 100,800 because earlier calls had already accrued usage. These are cumulative state counters at the fixed cutoff. Provider and meter observation paths can lag one another, so compare aligned records or controlled pairs when diagnosing overbilling. [Swan `component_get(software/task-runner)`, `component_get(software/usage-meter)` and `world_simulate`.]

### software/api-gateway@1.0.0

Routes API traffic to an upstream with per-client rate limits and an upstream deadline. Registry hash `sha256:145c45cbfe4b3d8ae74f4b6ebcb09667e5bf6019867b87f551efe69514959d58`.

- Ports `requests_in` (in, query, http_request), `upstream_out` (out, query, request_batch).
- Properties `client_limit_rpm`, `clients`, `requests_per_min`, `routes`, `timeout_ms`, `upstream_p50_ms`.
- Actions `read_route_table`, `reload_routes`.
- Observables `errors_4xx`, `errors_5xx`, `gateway_log`, `gateway_route_log`, `traffic`.
- Fault hooks `deadline_too_short`, `routes_dropped`, `upstream_errors`, `upstream_slow`.

### software/auth-service@1.0.0

Issues OAuth/OIDC access tokens signed with a rotating key; APIs verify them against a cached JWKS. Registry hash `sha256:9a680c02a5e7a253255be804b8b101388d20a55df32c194c874fdd04d6e0f527`.

- Ports `logins_in` (in, query, login), `rejections_out` (out, stream, auth_rejections).
- Properties `jwks_cache_min`, `leeway_s`, `logins_per_min`, `publish_ahead`, `rotate_every_min`, `token_ttl_min`, `verifications_per_min`.
- Actions `read_jwks`, `refresh_jwks`.
- Observables `auth_client_log`, `auth_health`, `auth_kid_log`, `auth_skew_log`, `rejected_401`.
- Fault hooks `client_secret_revoked`, `issuer_clock_skew`, `rotation_without_overlap`.

### software/cron-scheduler@1.0.0

Runs one job on a fixed schedule and reports missed and overlapping runs. Registry hash `sha256:bc841b601ef1bdec03f0920e868caa1e98d9e3ea0e7d5cb2418d2790b801d4ed`.

- Ports `runs_out` (out, batch, job_run).
- Properties `grace_min`, `job`, `job_duration_min`, `job_every_min`, `offset_min`.
- Actions `run_now`.
- Observables `cron_log`, `runs`, `skipped_runs`.
- Fault hooks `clock_delay`, `overlapping_runs`.

### software/deploy-controller@1.0.0

Rolls releases out replica by replica behind a readiness check, with automatic rollback. Registry hash `sha256:448b5f6d519eddc7a9e57a03f37b0c9ea7b2148a56119b4189e54a87d1efd232`.

- Ports `releases_in` (in, batch, release), `deploys_out` (out, batch, deploy_event).
- Properties `auto_rollback`, `deploy_every_min`, `replicas`, `requests_per_min`, `spare_capacity`, `step_every_min`.
- Actions `read_rollout`, `rollback`, `rollback_to`.
- Observables `deploy_log`, `error_rate_bp`, `rollbacks`, `rollout`.
- Fault hooks `capacity_shortage`, `crashing_release`, `shallow_health_check`.

### software/feature-flag-service@1.0.0

Serves one flag to clients with a ramped percentage rollout and a kill switch. Registry hash `sha256:fdafad1d1166991a227150fdae0a58b2696d0972e4dc104655c0974843fb3ec1`.

- Ports `evaluations_in` (in, query, flag_eval), `results_out` (out, query, flag_result).
- Properties `cache_refresh`, `cache_ttl_min`, `flag`, `inverted`, `ramp_every_min`, `ramp_step_bp`, `target_bp`.
- Actions `kill_switch`, `set_rollout`.
- Observables `configured_rollout`, `flag_log`, `served_rollout`.
- Fault hooks `stale_cache`, `wrong_targeting`.

### software/job-queue@1.0.0

A queue of background jobs worked by a pool of workers, with retries and a dead-letter queue. Registry hash `sha256:28f461fd0581c504b5b472cbf06d63c2defca49acaebe084df9da5db4b166530`.

- Ports `jobs_in` (in, batch, job_batch), `dead_letters_out` (out, stream, job_batch).
- Properties `enqueue_per_min`, `fail_bp`, `job_duration_min`, `jobs_per_worker_min`, `max_attempts`, `visibility_timeout_min`, `workers`.
- Actions `delete_poison_job`, `read_queue`, `scale_workers`.
- Observables `dead_letters`, `depth`, `queue_health`, `worker_crash_log`, `worker_log`.
- Fault hooks `poison_job`, `slow_jobs_redelivered`, `workers_crashloop`.

### software/kv-cache@1.0.0

An in-memory key-value cache in front of a database, with TTLs, eviction and invalidation on write. Registry hash `sha256:eba115f2bf61379dc1c15e404d50939d3577e56c8ec705cc27f8c0beea537d71`.

- Ports `backend_out` (out, query, query_batch).
- Properties `base_hit_bp`, `keys`, `memory_mb`, `reads_per_min`, `ttl_min`, `working_set_mb`, `writes_per_min`.
- Actions `flush_all`, `read_info`.
- Observables `cache_health`, `cache_log`, `evictions`, `hit_ratio_bp`, `stale_reads`.
- Fault hooks `failover_cold`, `invalidation_dropped`, `memory_cut`.

### software/llm-provider@1.0.0

A hosted LLM API (OpenAI/Anthropic-style) with model tiers, per-key rate limits, token usage and pricing. Registry hash `sha256:e9b233d6e504ac8b2f6300a3ea6902e80cf2fdcb3a69050cb0f48865286779a4`.

- Ports `requests_in` (in, query, llm_request), `responses_out` (out, query, llm_response), `usage_out` (out, stream, llm_usage).
- Properties `api_version`, `base_latency_ms`, `cached_price_bp`, `economy_model`, `economy_price`, `ms_per_output_token`, `output_price_multiple`, `premium_model`, `premium_price`, `rpm_per_key`, `standard_model`, `standard_price`, `tpm_per_key`.
- Actions `pin_api_version`, `read_usage`.
- Observables `provider_errors`, `provider_log`, `rate_limited`, `requests_ok`, `server_errors`, `spend_minor`, `status`.
- Fault hooks `model_retired`, `overloaded`, `rate_limit_cut`, `slow_responses`, `usage_fields_renamed`.

### software/model-router@1.0.0

Routes each task to a model tier by policy (floors per path, fallbacks) under a shared plan budget. Registry hash `sha256:b208f988dded029c40b7aa2f7f9698b40005b4e6eb585846c3c0f9f36b24128a`.

- Ports `tasks_in` (in, query, routed_task), `requests_out` (out, query, llm_request), `responses_in` (in, query, llm_response), `results_out` (out, query, task_result).
- Properties `api_key`, `budget_scope`, `default_tier`, `economy_model`, `fallback_respects_floor`, `floor_paths`, `floor_tier`, `max_fallbacks`, `plan_rpm`, `policy_field`, `premium_model`, `processes`, `standard_model`.
- Actions `read_policy`, `set_plugin_field`.
- Observables `below_floor`, `fallbacks`, `provider_429s`, `router_429_log`, `router_log`, `routing`.
- Fault hooks `fallback_ignores_floor`, `per_process_budgets`, `policy_field_renamed`.

### software/relational-db@1.0.0

A SQL database with a connection limit, row locks and a disk, serving the app's queries. Registry hash `sha256:24d3f5cc6ff393b2ddd5d75e72b1413864a29cca47c2f8b5779a9834d0188d75`.

- Ports `queries_in` (in, query, query_batch), `alerts_out` (out, stream, alert).
- Properties `disk_gb`, `growth_mb_per_min`, `max_connections`, `queries_per_min`, `query_ms`, `used_gb`, `write_share_bp`.
- Actions `kill_idle_in_transaction`, `read_activity`, `terminate_blocker`.
- Observables `connections_in_use`, `db_disk_log`, `db_health`, `db_lock_log`, `db_log`, `disk_used_bp`.
- Fault hooks `connection_leak`, `long_transaction`, `wal_retention`.

### software/task-runner@1.0.0

Worker processes that send LLM tasks (review, plan, summarize) to a router and track results. Registry hash `sha256:5b93802f1c4cbc0e9c71af32917fcc6fd895910d4ad644ac0574edce0ee06281`.

- Ports `tasks_out` (out, query, routed_task), `results_in` (in, query, task_result).
- Properties `cached_share_bp`, `floor_share_bp`, `input_tokens`, `output_tokens`, `processes`, `retry_copies`, `tasks_per_min`.
- Actions `pause_processes`, `read_results`, `resume_processes`.
- Observables `runner_log`, `runners`, `tasks_ok`, `tasks_rate_limited`.
- Fault hooks `prompt_prefix_changed`, `retry_storm`, `traffic_spike`.

### software/usage-meter@1.0.0

Meters LLM token usage and spend per key and alerts when the day's budget is passed. Registry hash `sha256:8f73fe6ce3fd0143b2a09771f94e750a503f105b5e1f0a122870b8d24a1e6551`.

- Ports `usage_in` (in, stream, llm_usage), `alerts_out` (out, stream, alert).
- Properties `cached_field`, `cached_price_bp`, `daily_budget_minor`, `output_price_multiple`.
- Actions `read_meter`.
- Observables `cached_share_bp`, `meter_log`, `spend`, `spend_today`.
- Fault hooks `double_counts`, `drops_events`.

### software/webhook-dispatcher@1.0.0

Delivers signed webhook events to a subscriber endpoint with retries and a dead-letter queue. Registry hash `sha256:3f5e1554d7982bf35fda5f2d14ec927c2da226fc4b6e727b6d156f3485721e7a`.

- Ports `events_in` (in, stream, event_batch), `deliveries_out` (out, query, event_batch), `dead_letters_out` (out, stream, event_batch).
- Properties `endpoint_ms`, `endpoint_timeout_s`, `events_per_min`, `max_attempts`.
- Actions `read_delivery_log`, `rotate_secret`, `use_secret_version`.
- Observables `dead_lettered`, `delivery_health`, `dispatch_5xx_log`, `dispatch_log`, `dispatch_timeout_log`, `retry_backlog`.
- Fault hooks `endpoint_down`, `receiver_rotated_secret`, `slow_receiver`.


## 5. Pi coding agent

**Verified installed version.** `node_modules/@earendil-works/pi-coding-agent/package.json` reports 1.8.0 and Node ≥22.19.0. Workspace Node is 22.20.0. Root manifest requests `^1.8.0`; the installed version and lock are the current observations. Pi is a terminal/SDK coding harness with a model/tool loop, model registry, text and tool messages, append-only session entries and replayable projections. It builds prompts and tool declarations, runs shell/file tools through the harness, and supports interactive, print/JSON and RPC modes. A plugin is a Pi extension loaded into the process. Its default export receives `ExtensionAPI` and registers event handlers, tools or commands. Project-local trust and explicit extension loading affect discovery. Read `docs/how-pi-works.md`, `docs/extensions.md`, `docs/packages.md`, `docs/session-format.md` and `docs/security.md` in the installed package. [Public counterpart: Pi Extension API](https://docs.pi.dev/latest/extensions).

| Hook or API | Routing use and limits in installed docs/source |
|---|---|
| `session_start`, `model_select`, `thinking_level_select` | Initialize with `ctx.model` after resume. Model change emits `model_select` from `pi.setModel`; restoring a session does not. Observe selection and effective effort separately. Guard against recursively setting a model from its own selection handler. |
| `before_agent_start` | Choose initial model before the loop. This hook runs per user prompt and can modify prompts. Keep the routing implementation's normal session prompt intact. |
| `tool_result`, `tool_execution_end`, `turn_end` | Capture tool outcomes and route after the assistant/tool results for a normal next call. `turn_end` is awaited in the loop and can request continuation, which would add work if no continuation otherwise exists. Use status/counters without forcing extra turns merely to route. |
| `context`, `context_with_system` | Observe projected context if useful. Returned changes can rewrite conversation or full request transcript respectively, including tools in the latter. Avoid altering the existing session transcript for routing. |
| `before_provider_request` | Can inspect or replace an already serialized provider payload. Provider/model selection happened earlier, so use it to confirm effective request metadata and cache changes. Some transports provide incremental payloads. Avoid logging prompt text, credentials or full headers. |
| `after_provider_response`, `provider_stream_event`, `message_end` | HTTP status/headers where available, normalized assistant usage at message end, and raw stream diagnostics only where the transport implements them. Correlate retries and distinguish HTTP response latency from stream completion. |
| `session_before_compact`, `session_compact`, `session_compact_failed` | Track successful compaction epochs and failed attempts separately. Preserve Pi's own compactor. |
| `agent_end`, `agent_settled` | A low-level end may be followed by retry/compaction/queued work. Use settled lifecycle plus benchmark completion to assemble task receipts. |
| `pi.setModel(model)`, `pi.setThinkingLevel(level)` | Await model update, handle unavailable auth and rejected calls, read effective effort after model changes and apply policy effort. Models and providers support different effort levels. |
| `pi.registerCommand("route", ...)`, `pi.appendEntry` | Register interactive explanation and disable action. Persist compact extension state through custom entries that stay out of LLM context. Use explicit logs/artifacts for headless runs. |

**Model switching, source trace.** In installed `dist/core/agent-session.js:2149`, `setModel` checks auth, assigns live `agent.state.model`, appends a session model-change entry, chooses the new model's effective thinking level and emits selection. The extension facade near line 2945 can return false when auth is unconfigured and can propagate a deeper auth/selection error. The request projection near lines 505–529 reads live model and thinking state before a request unless overridden by another request preparer. Installed `pi-agent-core/dist/agent-loop.js:129` awaits preparation and applies its model and reasoning before streaming at line 146. The normal next request therefore uses the updated live model if a successful switch completes before preparation, subject to overrides such as virtual-model routing. It cannot retarget a request already being streamed. This is source-level evidence. The Final still requires a runtime test in pinned Pi and evidence of extension load inside Harbor. [Installed paths above; `docs/virtual-models.md`.]

**Proposed acceptance experiment.** In a clean container use two identifiable mock/provider models and a task with a guaranteed tool round trip. Switch from A to B in an awaited inter-call boundary. Assert request 1 came from A, request 2 from B, the expected effort applies, previous user/assistant/tool content remains coherent and a switch failure keeps policy-safe behavior. Log selected and effective model separately. Compare with routing disabled, then repeat inside Harbor with a sanitized load marker and real provider usage. Repeat with compaction between calls and verify the estimator's epoch reset. This report did not execute Pi or provider calls.

**Context and compaction.** Pi keeps session history on disk but rebuilds what the provider sees. `pi-ai/dist/api/transform-messages.js:87–125` checks identity by provider, API and model ID. Foreign thinking blocks are dropped, text survives with normalized metadata, foreign tool thought signatures are removed, and tool-call IDs may be remapped. Provider serializers can further change the transmitted format. Installed `docs/compaction.md#how-it-works` shows Pi calling a model for a summary, appending a `CompactionEntry` and projecting summary plus recent messages. Trigger includes threshold and overflow recovery, as well as manual `/compact`. This both loses some detail and changes the prefix. Treat compaction as invalidation of the old long-prefix warm estimate, even if some stable preamble still hits. Account for the summarizer call when reconciling task cost. Matching cache behavior when effort changes is provider/model/API-specific. [Installed `docs/compaction.md` §§When It Triggers, How It Works, Custom Summarization; `pi-ai/dist/api/transform-messages.js`.]

**Fresh subtasks and engineer controls.** The installed `examples/extensions/subagent/index.ts` builds a separate Pi invocation with `--mode json -p --no-session` (around line 389) and spawns it (around line 498). The parent should give a written objective, scope, known state, constraints, checks and output contract, and aggregate child usage and outcomes. Fresh means no full parent conversation. Pi's child can still load its own system prompt, tools and applicable files. Proposed command UX is `/route` for the latest decisions and `/route off` to disable and restore the pinned model. The command is a proposed plugin feature. Use durable status and trace evidence in JSON-mode evaluation where an interactive command is unavailable. [Brief ¶54–59; installed example and `docs/extensions.md` §§pi.registerCommand, pi.appendEntry.]

**Failure hypotheses.** A model may be selected in UI while another is used on a request due to override or timing. A fallback may bypass a floor, altered system/tool formatting may erase cache reuse, a smaller context window may trigger overflow, and provider normalization may suppress/mislabel usage. Missing auth, unsupported effort, session replacement, stale state after resume, and competing extensions each require separate evidence. These are investigation targets. The installed source and tool docs support the mechanisms above. Their occurrence in this plugin remains unmeasured.

## 6. Routing plugin fundamentals

**Policy controls the result.** The engine proposes model, effort, confidence and a reason from a stable input interface. The policy enforces allowlist, tier floors, budget, latency target, escalation, de-escalation and no-switch rules after receiving that advice. Task text and other model output are untrusted. Classify sensitive paths using trusted session inputs where available. Handle unknown scope explicitly. Apply floors to fallback and retry paths as well as ordinary choices. If authenticating a policy-compliant choice fails or no allowed choice meets constraints, define a documented fail-safe outcome. A cost ceiling based on forecasts also needs a separate reconciliation rule once actual usage arrives. [Brief ¶49–59; Final ¶68–88.]

**Engine designs (proposed).** A rule engine can read failed command/test counts, repeated edits or stagnant progress. Start with two distinct escalation signals such as repeated test failure and repeated edits on the same region. A hosted decision engine can read a bounded summary with the same feature schema and return structured advice. Validate types and candidates, constrain timeout, meter the classifier call and fall back under policy on a failed/malformed response. The policy can require multiple clean turns before step-down, cooldown to reduce oscillation, enough predicted work to repay a cold switch and a no-switch rule for sensitive/in-flight work. Treat confidence as an engine output unless calibration evidence supports interpreting it as a probability. [Brief ¶51–56, 63–67.]

**Estimate two next calls.** For each candidate, partition token estimates into disjoint uncached input, cache read, cache write and output. Multiply each bucket by its model/provider rate per million and add any applicable fees. Cache writes have their full effective rate, or the base plus only the incremental premium if the billing model reports a surcharge. Predict reusable prefix length from measured/estimated context, API/model/provider/account and cache isolation key, prefix identity, compaction epoch, time since last eligible read/write, provider TTL and minimum prefix. Model a cold destination by default when there is no evidence of a matching existing cache. Estimate the next call before switching, then optionally compare plausible future costs to judge payback. Reasoning tokens can appear inside output billing. Preserve unknown usage as unknown.

**Worked example (Brief ¶62).** In frontier input-price equivalents, a 60,000-token warm read at 0.05× costs 3,000. A cold write at 1.25× on a model whose base input price is one fifth costs 15,000. The switch adds 12,000 on the next call. If later calls have the same length, both read at 0.05× and all else is held fixed, each future call saves 2,400, so five further calls break even and six show net savings. This teaching calculation ignores output, latency and accuracy. A measured trace should distinguish observed costs from the counterfactual stay estimate.

| Provider guide | Implication for the estimator |
|---|---|
| Anthropic Messages | Supports automatic and explicit cache breakpoints. Current docs list 5-minute writes at 1.25× and 1-hour writes at 2×. Standard reads are 0.1× with model exceptions including 0.05× and 0.025×. Keep read, creation and ordinary input disjoint and inspect TTL breakdown. [Anthropic Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#pricing). |
| OpenAI | Current docs distinguish older automatic prefix caching and model-specific cached-input rates/retention from newer Responses models with explicit write pricing and TTL tiers. Older in-memory entries typically last 5–10 minutes of inactivity, up to an hour. The published newer example uses 30-minute and 12-hour writes at 1.25× and 2.5× when selected. Check minimum prefix, exact matching, model/API and which serialized fields participate. Earlier Responses cached counts appear in `input_tokens_details.cached_tokens`; Chat Completions uses prompt token details. [OpenAI Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching). |

Save a dated, endpoint-specific rate card and actual rates paid. Do not transfer direct API terms to a gateway or subscription. Test changing effort in the same model with the real serialized requests and usage. In the installed normalization, `pi-ai/dist/api/anthropic-messages.js:605,757` reads cache-creation counts, `openai-responses-shared.js:521` reads cached tokens, and `openai-completions.js:1128–1138` explains that cached tokens are reads. Confirm the chosen provider's accounting with logs rather than assuming absence means zero.

**Routing boundaries and telemetry.** Between calls, retain Pi's projected transcript and account for provider-specific conversion, missing thinking and cache invalidation. A fresh subtask starts with a bounded written spec, new session identity and its own token/call budget. Count child, classifier, compaction and retry spend in task economics and document which calls count in latency. Proposed stable JSONL fields include run/task/session/parent IDs, call and decision IDs, time and routing level, policy/engine versions, sanitized features, engine advice, winning rule, chosen and effective model/effort, stay/switch cost estimates and cache assumptions, reported usage with source/currency, request status/latency, context epoch and final verifier result. Ensure exactly one final decision record per decision with usage and task outcome, for example by staging until the outcome is known. Log stays, vetoes and rejected changes as well as switches. Explain missing or multi-attempt usage. Use short plain-language explanations and an end-of-task receipt containing model mix, actual spend, cache hit rate and a plainly labeled estimated pinned-A cost. [Brief ¶53–59; Final ¶28–39.]

## 7. Evaluation

**Harbor and SWE-rebench.** Harbor runs benchmark tasks in isolated environments with a configured agent, then uses the task verifier. SWE-rebench gathers fresh GitHub maintenance tasks and evaluates using repository tests. Newness reduces contamination risk, but a held-out ID is not proof of training-set exclusion. The assignment specifically selects SWE-rebench and excludes SWE-bench Verified. Budget from the brief is 10–30 minutes per task, ≥4 GB Docker memory and roughly 30 GB disk. Pin the actual dataset revision/window, image or environment, adapter, Pi, model IDs and pricing schedule. [Brief ¶69–76; Harbor [Pre-integrated agents](https://docs.harborframework.com/agents/pre-integrated-agents), [Run a job](https://docs.harborframework.com/jobs/run-a-job), [SWE-rebench dataset](https://hub.harborframework.com/datasets/swe-rebench/swe-rebench-leaderboard/latest); [SWE-rebench paper](https://arxiv.org/abs/2505.20411); [SWE-bench Verified analysis](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/).]

| Configuration | Fixed comparison |
|---|---|
| A | Pi with the strongest pool model pinned at default effort. Represents current client behavior. |
| B | Pi with cheapest pool model pinned. Document chosen effort settings and preserve the assignment's comparisons. |
| Best | Pi with the real plugin, pinned policy and named best engine chosen using other tasks. |

Friday program list goes unchanged into `HELDOUT.md`. Run all three configurations on every assigned ID. Tune and debug only on other tasks. Keep start conditions, verification, timeouts, and retry accounting comparable, and preserve the files for failures. Report how stochastic/provider/infrastructure variation affects the comparison. [Brief ¶71–75; Final ¶4–5, 55–59.]

| Required figure | Reproducible calculation (proposed where the brief leaves aggregation unspecified) |
|---|---|
| Pass count | Verifier passes divided by held-out total. Report numerator and denominator, per-ID results and handling of infrastructure errors. |
| Cost per pass | All spend for that configuration across held-out runs, including failed tasks, divided by verifier passes. Undefined if passes are zero. Report cached input, uncached input and output splits, with cache writes and router or other overhead explicitly reconciled. |
| Cache hit rate | Aggregate cache-read input tokens divided by aggregate eligible measured input, specifying whether all input or only cache-eligible input is the denominator. For a consistent all-input metric, denominator is ordinary input + cache read + cache write. Track coverage when usage is missing. |
| Median LLM-call latency | Median of defined comparable call timings. Specify boundaries, failed attempts, retries and whether decision/subtask calls are included. |
| Wall-clock time per task | End minus start for each task. Define whether verifier or provisioning time is included and provide any summary alongside per-task timings. |
| Switch count | Count effective model changes between defined calls. Specify parent/child boundaries, initial assignment, and separate effort-only changes and rejected switch attempts. |

**Paired comparison.** Put each task's A/B/Best evidence adjacent. Identify where Best passes fewer, costs more or runs slower than A, even if the headline metric improves. Tie claims in `CLAIMS.md` to exact path/record/commit and report confidence and domain of validity. `KNOWN_GAPS.md` should mention unknown billing, missing raw usage or operational coverage if applicable. Counterfactual stay estimates can explain individual decisions. They do not replace actual baseline A measurements. [Final ¶54–115.]

**Predictions and Brier score.** Freeze each Interim forecast `p_i` with a reason and a concrete “occurred” test. Evaluate with outcome `y_i = 1` if the event occurs in the stated run scope, else 0 if evidence supports absence. Document ambiguous or unobservable cases rather than quietly changing the forecast or assuming a miss. Use the binary convention mean `(p_i - y_i)^2`; lower is better. Example: probabilities 0.8, 0.3 and 0.1 with outcomes 1, 1 and 0 produce (0.04 + 0.49 + 0.01)/3 = 0.18. Verify the course's exact scoring convention if given. Explain each miss in `FAILURES.md`, including false positives and unexpected failures linked to source traces. Small samples limit calibration claims. [Interim ¶10, 47–52; Final ¶41–52, 96–102; [Brier 1950](https://doi.org/10.1175/1520-0493(1950)078%3C0001:VOFEIT%3E2.0.CO;2).]

**Evidence hierarchy.** Provider docs support an expected mechanism. Read-only Swan output supports simulated behavior. Installed source supports the analyzed code path. A controlled Pi run proves what the selected version and configuration did in that experiment. Committed Harbor artifacts and verifier results support held-out performance. Cite each at the appropriate scope. A tutor should have the learner explain five trace records, reconcile one aggregate metric to raw runs and state where conclusions are weakest. [Interim ¶26–27; Final ¶54–59, 103–123.]

## 8. Current repository and recommended order

| Area | Observed state |
|---|---|
| Git | Latest observed commit `05b44b6` (“chore: scaffold Week 1 routed harness repository”). `package.json` and `package-lock.json` were already untracked. `README.md` describes structure and leaves platform versions TBD. |
| Interim | `interim/world/` only has `.gitkeep`. `interim/ADMISSION.md`, `interim/SOURCES.md` and root `PREDICTIONS.md` are empty. Three local DOCX handouts are ignored by Git. The local Sim Hours skill folder is empty. |
| Final | `src/`, `tests/`, `runs/` and `traces/` are placeholders. `POLICY.md`, `DESIGN.md`, `HELDOUT.md`, `RESULTS.md`, `FAILURES.md`, `CLAIMS.md`, `KNOWN_GAPS.md` and `MEMO.md` are empty. The npm test script is a failing scaffold. No plugin, policy file, selected provider pool or run evidence was found. |
| Runtime | Local Pi 1.8.0, Node 22.20.0, Python 3.14.4 in `.venv`, and Harbor 0.28.0 distribution metadata. Docker command resolves to Docker Desktop's Windows-mounted bin; daemon reachability, resources and image pulls were untested. |
| Harbor adapter | Installed `.venv/lib/python3.14/site-packages/harbor/agents/installed/pi.py` defines `Pi(BaseInstalledAgent)`, installs current package name for pinned modern versions, otherwise can use latest, and invokes `pi --print --mode json` with a session directory. Expected artifacts include `pi.txt`, `trajectory.json` and `pi/sessions`. The adapter's optional `pi-mcp-adapter@2.34.0` branch imposes Pi `>=0.84.1,<0.86.0`; inspect the actual job configuration before coupling that option to Pi 1.8.0. Extension injection and artifact extraction for routing are unverified. |

**Order of work (proposed).**

1. Confirm project/Author access, download schema bundle and confirm exact deadline and submission channel.
2. Choose feasible model/provider candidates, source pricing and track actual endpoint assumptions. Run a minimal contained Pi boundary/cache signal experiment early to ground at least one Interim incident in firsthand behavior.
3. Build the smallest software world with an observable healthy path, add other Copperline responsibilities and evidence, then validate one fault at a time. Author three scenarios, check each, get Admission and freeze source aliases and forecasts with the Interim commit.
4. Pin the Final adapter/runtime and verify extension load plus artifact transfer in one non-held-out run. Implement policy boundaries and both engines, then inter-call routing and cost/usage reconciliation. Add fresh-context child flow and collect its costs.
5. Verify floor, fallback, disable, compaction and exact next-request behavior. Exercise all three configurations on tuning tasks and use the results to choose Best. Finalize trace schema and receipt accounting before consuming held-out time.
6. Freeze settings, commit the shared held-out list unchanged when supplied, run A/B/Best per ID, reconcile results and Brier scoring, and write evidence-scoped claims, gaps and the recommendation. Prepare the Parrot interview from actual records.

## Completeness checklist and open questions

- [x] **1. Requirements.** Three handouts read in full, deadlines/weights, deliverables, rubrics, hard caps and Interim-to-Final linkage documented. Exact cohort calendar dates and portal workflow remain to confirm.
- [x] **2. Fundamentals.** Architecture, virtual clock, evidence/actions and public/sealed split, interfaces, mixed worlds and version pins covered. Exact time tariffs and role-specific tools require the applicable scenario/connection.
- [x] **3. Authoring.** Official skills/schema locations, verified world example, sourced public/sealed/rubric fragments, check/Admission/import/save/submit workflows and permission gaps recorded. Download the full assigned bundle for a complete runnable public scenario example and verify actual grants and project checklist. No scenario Admission outcome exists in the repository.
- [x] **4. Copperline.** All 13 visible software components with exact refs, pinned hashes and interfaces. Proposals and native capabilities identified. Single-provider teaching slice verified. Full Copperline topology, multi-provider adapter, custom component permissions and incident evidence bindings remain open.
- [x] **5. Pi.** Installed 1.8.0 docs, runtime source, hook timing, serialization, compaction and subagent example checked. Live request, cache and effort behavior and Harbor extension load still require controlled runs.
- [x] **6. Routing.** Engine/policy split, two engines, useful signals, levels, estimation, cache provider differences and trace fields covered. Specific provider pool, thresholds, pricing, usage and implementation are undecided.
- [x] **7. Evaluation.** Harbor/SWE-rebench, all configurations, held-out rules, metrics and Brier example documented. Shared IDs, actual measurements and any cohort-specific scoring convention are unavailable here.
- [x] **8. Repository.** Scaffold, installed versions, missing deliverables and implementation order verified. Docker and provider readiness remain unverified.
- [x] **Source audit.** Assignment source references use handout paragraph numbers. Swan sources use named MCP tools and official document anchors. Pi and Harbor behavior is attributed to installed file paths/line anchors and linked official sources. Public provider information uses official guides. Simulated outputs, source analysis, proposed designs, and unmeasured runtime claims are labeled.
- [x] **Research scope.** Only this report was written. Swan retrieval and validation/simulation were read-only. No budgeted Ask, remote content creation, plugin implementation or credential values were used.

