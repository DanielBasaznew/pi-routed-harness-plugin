# Week 1 Interim Admission recheck

Hi Course Team,

Thanks for confirming that composed v2 worlds use the standard Admission workflow. We rechecked all three Copperline bundles through the assignment-authenticated `swan-interim` connection on December 9, 2026, around 01:32 UTC. The registry lists `software/basaznewdaniel-copperline` draft `1.1.0` at `sha256:64cb88d8ce9018701784bd79d71078e2ba519bc87371aada7392c31229fd61dc`.

**Reproduction.** Call `scenario_check` with `scenario.yaml`, `sealed.yaml`, and `rubric.yaml` for one of Prompt-cache loss, Routing policy drift, or Usage-accounting drift. Set the public world pin to `{id: software/basaznewdaniel-copperline, version: 1.1.0}`. Omit `world.yaml` so the check references the saved draft. All three returned the same complete response body, with MCP `isError: false`:

```json
{"compiles":false,"issues":[{"code":"world_compile","message":"1 world issue(s)","path":"world","severity":"error"}],"kind":"scenario","report":null,"scenario":null,"world":null}
```

Using the exact `sha256:64cb88d8ce9018701784bd79d71078e2ba519bc87371aada7392c31229fd61dc` in `world.version` for Prompt-cache loss returned the same body. There were no report IDs, job IDs, engine version fields, or HTTP 504 responses. Two earlier Prompt-cache loss requests, spaced roughly two minutes apart, returned MCP `isError: true` and the following body:

```json
{"error": {"code": "admission_busy", "message": "an admission is already running; try again shortly"}}
```

Could you retrieve the underlying world issue from the server logs and confirm how the checker resolves assignment-owned draft world pins? Can the assignment browser check a scenario-only ZIP against this saved draft without re-uploading the world? Once compilation succeeds, please point us to the supported binding for composed recovery actions and the corresponding Admission state checks.

We can provide a bundle through the assignment's authoring surface if needed.
