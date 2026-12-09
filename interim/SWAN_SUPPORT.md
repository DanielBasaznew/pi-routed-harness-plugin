# Week 1 Interim support request

**Subject** — Week 1 Interim observability and Admission for a composed software world

Our project recognizes all 12 components and compiles `software/basaznewdaniel-copperline` in the software domain. The observability checklist reports “no dashboard, traces, logs, metrics, alerts or CI component.” The original draft is version `1.0.0`, hash `sha256:a17a238b927c1b238a6b2683a848b0446688219b966918a1b5fb76abf6f5163d`.

1. Open the existing world in Week 1 Interim and run the project checklist. Compare the observability failure with the two `software/usage-meter@1.0.0` instances and the `software/deploy-controller@1.0.0` instance. The registry graph reports all three as `kind: component`. Their published interfaces and simulation expose spend and rollout dashboards, metrics and logs. Does the checklist inspect composed observables or match only certain graph kinds? The same item now has draft `1.1.0` (hash `sha256:64cb88d8ce9018701784bd79d71078e2ba519bc87371aada7392c31229fd61dc`). Its graph shows the new unit as `kind: audit_log`. Will it qualify, and which composed runtime operations are visible through `audit.log`?
2. Through the assignment's author MCP, call `world_validate` with published pins on the one-component world below. It compiles. Pass the same YAML alone as `world.yaml` to `scenario_check`. The checker returns `compiles: false` with eight issues, including `schema.string_pattern_mismatch` at `world.yaml:id` and `schema.missing` (“Field required”) at `world.yaml:components[0].kind` and `world.yaml:components[0].ports`.

   ```yaml
   id: software/authoring-probe
   version: 1.0.0
   domain: software
   title: Authoring probe
   components:
     - id: router
       title: Router
       use: software/model-router@1.0.0
       props: {}
   connectors: []
   ```

3. In a three-file scenario check, reference the existing Copperline draft as `world: {id: software/basaznewdaniel-copperline, version: 1.0.0}`. The Copperline bundles return `compiles: false`, issue `world_compile` at `world`, message “1 world issue(s),” and a null Admission report. `content_versions` and `world_graph` can read the same saved draft. The official Loafline teaching bundle passes all six Admission checks on engine `0.38.7+ga596e3ed0d0e`.

4. Using a local copy of the official teaching bundle, add one action with `effect.type: component.action`. The bundled checker reports `effect_unknown: component.action` at that action’s effect type. In a separate copy, clear `answer_key.fix_checks`. The bundled checker reports `no_symptom_checks: admission needs fix checks that fail while broken`. These isolate the two authoring questions without sharing Copperline’s sealed files.

Which read-only assignment intake supports a scenario that pins this existing composed v2 draft? Please provide the supported scenario binding for a published composed action and the supported Admission recovery or containment checks for composed state. If this requires another tool or assignment setting, please specify it.
