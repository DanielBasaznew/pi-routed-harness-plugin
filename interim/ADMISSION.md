# Copperline scenario validation and Admission

The three scenario bundles are under `interim/world/scenarios/`. They pin the saved world `software/basaznewdaniel-copperline` version `1.0.0`, draft hash `sha256:a17a238b927c1b238a6b2683a848b0446688219b966918a1b5fb76abf6f5163d`. The registry version and graph were confirmed through `swan-interim`.

| Scenario | Offline checks | Headless simulation | Admission |
| --- | --- | --- | --- |
| Routing policy drift | Strict YAML, references, sealed-marker scan and oracle order passed. Bundled checker did not pass. | Diagnostic routing and floor observations changed against healthy. | No result returned |
| Prompt-cache loss | Strict YAML, references, sealed-marker scan and oracle order passed. Bundled checker did not pass. | Spend observations changed at the same request volume. | No result returned |
| Usage-accounting drift | Strict YAML, references, sealed-marker scan and oracle order passed. Bundled checker did not pass. | Provider status and metered spend changed against healthy. | No result returned |

The reference check matched native action names and parameter types, fault hooks and parameters, and every computed evidence source to the published component interfaces. All computed evidence sources produced observations by the scenario page in the headless runs. These runs used seed 1 for 20 virtual minutes on the local world payload, with one fault per run and a healthy control. All four returned zero simulation errors. They exercised the world model and the diagnostic differential.

The bundled checker reported `world_unknown` (its snapshot omits the saved draft), follow-on component errors, missing registry fault entries, `effect_unknown` for the provisional composed-action mapping, and `no_symptom_checks`. The published interfaces confirm the native actions. The local and live materials available here do not establish a supported scenario action bridge or recovery-state check for these composed components. The YAML's `component.action` mappings are provisional. The rubric awards no containment or fix points until a supported state check exists. For the cache incident, the native hold supports containment only. Restoring cache reuse requires a mechanism outside the saved world.

After initial `admission_busy` and `rate_limited` responses, the read-only checker compiled the official teaching bundle and returned a passing six-check Admission report on engine `0.38.7+ga596e3ed0d0e`. It then exposed a missing `rubric.close` field in our bundles, which was corrected with an empty list. Final three-file checks for each Copperline scenario returned `compiles: false`, one `world_compile` issue at `world`, and a null Admission report. Adding the local world returned 212 world-schema issues per scenario, including required v1 inline fields on v2 components. The registry and graph can read the existing draft by ID and hash, but the scenario checker fails before running any Copperline oracle. Recovery, official leak checks and baseline play remain unverified. No scenario draft was created remotely.

## What the assignment needs next

An assignment author or Swan support needs to confirm the supported intake for scenarios that reference the existing v2 draft, the scenario-to-component action mapping, and the recovery predicates accepted by Admission. Then use the assignment's read-only **Import & check**, if it can reference that world without uploading a replacement, or rerun the three read-only MCP checks when available. Save scenario drafts and run any version-bound Admission only with approval.

## Follow-up isolation tests

| Test | Result |
| --- | --- |
| One software v2 component, no connectors or scenario files | `world_validate` passed with zero issues. Sending the same document alone to `scenario_check` returned eight world-schema issues, including the qualified ID and missing inline `kind`, `ports`, `params` and `fidelity`. This reproduces the compiler mismatch without any Copperline scenario, fault, action or rubric. |
| Three-file teaching controls referencing the Copperline draft by version label or by exact hash | Both returned `admission_busy` on repeated live attempts. The original Copperline label-based checks still provide the recorded `world_compile` result. Hash-based scenario resolution remains unverified. |
| Official teaching bundle with one extra action using the proposed `component.action` binding | Bundled checker reported exactly one issue, `effect_unknown`, at that action. The registry still validates the native component actions independently. |
| Official teaching bundle with only `fix_checks` cleared | Bundled checker reported exactly one issue, `no_symptom_checks`. No catalogued checker for the relevant composed state was identified. |
| Official teaching bundle with a native `audit_log`, a read-only `audit.log` evidence item and a corresponding oracle read | Bundled checker passed with zero issues. This exercises the supported declaration independently of the assignment's classification rule. The live checker returned `admission_busy` for this control and the action and fix-check controls. |

The software registry continuing to resolve the saved draft and the one-component schema reproduction isolate two separate conditions. The inline authoring checker uses the v1 contract. The existing-draft route emits a generic `world_compile` error and does not say whether draft resolution, compiled artifact loading, or another v2 compatibility step failed. No grading rules or scenario action mappings were changed in these tests.

The observability update in `world/next/world.yaml` is now saved and verified as draft `1.1.0`. The scenario files retain the verified `1.0.0` pin pending confirmation that the project observability checklist passes. See [the support request](SWAN_SUPPORT.md) for reproduction steps.

## Interim artifact status

All three `scenario.yaml`, `sealed.yaml` and `rubric.yaml` triplets and the world source are present locally under `interim/world/`. The world is saved as a draft and the three scenario checks stopped at `world_compile`. No Copperline Admission reports or baseline play results exist. The repository therefore contains the authored files, [source aliases](SOURCES.md) and [Interim forecasts](../PREDICTIONS.md), with successful scenario import and Admission still pending. The handout requires submission of the repository link and the Interim commit once the submission snapshot is ready.

## December 9 recheck against draft 1.1.0

The course team confirmed standard Admission supports composed v2. The earlier inline schema rejection applies to the observed request, and does not establish a general v2 restriction. We preserved the local `1.0.0` files and substituted the verified `1.1.0` pin only in the three-file check payloads. Each bundle returned `world_compile` at `world`, message “1 world issue(s),” and a null report. One exact-hash probe returned the same response. Initial `admission_busy` responses cleared after spaced requests. No Copperline engine version, job ID or report ID was returned. The checks never reached recovery, leak detection or oracle execution. [Exact responses and reproduction](SWAN_ADMISSION_FOLLOWUP.md).

The project guide documents scenario-only ZIP intake through **Upload package (zip) → Check → Save drafts** when enabled. A browser Check against the saved draft is a viable read-only test. Whether it resolves this pin is unverified. The documented flow runs Check before Save drafts, so saving first is not an established bypass. If Check returns HTTP 504, follow the course team's guidance to wait and refresh before retrying. No remote scenarios were saved during this recheck.

## Authorized routing-policy draft save

The routing-policy bundle now pins draft world `1.1.0`. The first `scenario_save_draft` request used three separately named files and omitted `world.yaml`. It returned `saved: false` and two `schema.string_pattern_mismatch` issues at `personas[0].role` and `personas[1].role`. Both expected `^[a-z0-9][a-z0-9._-]{0,99}$`. The persona roles were changed to slugs and the request retried with the same world pin. Sealed and rubric files were preserved.

The complete retry response was:

```json
{"dry_run":false,"items":[{"id":"basaznewdaniel-routing-policy-drift","issues":[{"code":"effect_unknown","message":"hold-reviews","path":"actions[0].effect.type","severity":"error"},{"code":"effect_unknown","message":"configure-reader","path":"actions[1].effect.type","severity":"error"},{"code":"effect_unknown","message":"resume-reviews","path":"actions[2].effect.type","severity":"error"},{"code":"effect_unknown","message":"use-legacy-reader","path":"actions[3].effect.type","severity":"error"}],"kind":"scenario","outcome":"does_not_compile"}],"saved":false}
```

The save path reached scenario validation using the existing world reference. The proposed `component.action` effect is rejected by the live service. The official skill documents composed evidence and fault hooks, but provides no supported replacement for these action bindings. The assignment connection's practice catalogue returned no public scenarios for comparison. The recovery actions and oracle were retained pending a supported binding. No scenario draft was created. The other two scenario pins remain `1.0.0`.

## Routing-policy browser failures on 1.0.1

The browser reported `oracle_not_submitted` and `sealed_string_in_tool_result`. The remote scenario hash is `sha256:e2563518d449998898f7af42434c795eac13cfec531c1b191b29166cfca65fd4`. Its public data matches the local 1.0.1 staging copy after accounting for the server's namespaced ID and rendered instructions. The sealed and rubric byte hashes match the server metadata. The saved pin resolves in the editor to world 1.2.0, hash `sha256:b1d2daf642ef6ef95ebd49b66af2f030317ca75f39896a300bb466c1ae4bc5ac`.

The staged oracle contains a schema-valid `submit_finding` call in step 15, using the same cite-before-submit pattern as the passing teaching bundle. The report means no accepted finding was recorded. It does not distinguish a rejected submission from an earlier failed tool call. The local [1.0.2 candidate](diagnostics/routing-policy-drift-v1.0.2) submits immediately after reading and citing the three milestone items, at step 8. It retains the same finding, post-recovery observations, recovery actions and ordering, sealed checks, and scoring. The candidate passed strict parsing, tool argument and citation checks, oracle action parity and the bundled static leak scan.

A scan found no sealed markers in the staged public YAML, the remote public data, the saved world data, or the available headless observation and event output. The headless run exercised the composed routing metric and did not expose the browser's solver view, persona responses or unit health tool result. The browser tool trace is needed to identify the collision. No evidence was removed from the public scenario.

The existing and candidate bundles both stopped at `world_compile` in the read-only MCP check, before an Admission job was queued. The outline endpoint also returned `world_not_stored` even though the editor resolved the saved pin. No remote change was saved. To verify the candidate, run it through the project browser's read-only Check and capture the first failed oracle tool call and the tool name or field flagged by the leak check.

Routing-policy drift 1.0.2 was saved as a new draft, `sha256:03be26f8560cd5c780ef14673f4d68fcbd96fea7d12a38e9494ba784929de797`. The earlier versions remain present. The sealed file is byte-identical to 1.0.1, and the oracle trajectory from finding submission through recovery verification and `end_run` is identical. Browser Admission on 1.0.2 is pending.

## Local companion candidates

Prompt-cache loss and usage-accounting drift have separate `1.0.1` candidates in `interim/diagnostics/`, pinned to the saved Copperline `1.2.0` draft. The original three-file bundles and all routing-policy versions remain intact.

Both candidates retain the composed incident fault and computed symptom evidence. Each uses the existing dispatcher as an isolated schema-reader canary for the relevant flow. The review canary tests the current context identifier used to price the next request. The usage canary tests whether the current envelope preserves the cached-input indicator. The scenario beat publishes the corresponding v2 contract, and a silent worker fault pins the reader to the superseded version. The first oracle action updates the running reader through `worker.set_reader`. The checks require correctly decoded forward deliveries from minute 16, a current reader, and a worker that keeps up. The legacy-reader shortcut remains unsafe. The sealed faults carry no explicit parameter values.

The three-file bundles passed the bundled checker logic using the actual world component map and verified registry fault hooks in memory. This covered strict parsing, evidence and action references, effect and check parameters, the oracle action sequence and static sealed-marker separation. Fresh healthy and individually faulted headless world runs at seed 1 returned zero simulation errors and reproduced the original diagnostic differences for both incidents.

The checker did not execute the worker actions. The canary checks measure forward decoding in isolation. They do not measure provider-cache restoration, retroactive repricing, or repair of the composed meter itself. Browser timing, action effects, Admission and runtime leak checks remain pending. No draft save or Admission request was made.
