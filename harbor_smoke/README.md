# Harbor synthetic smoke

This repository-owned task is outside SWE-rebench. It exercises the active Pi routing path in a Docker environment configured with no network access. The two fixture providers run in the Pi process and issue no requests to external services. Their tokens, rates, and latency baselines are synthetic.

From the repository root, use Harbor 0.28.0 in `.venv`, a Linux Node 22 binary on `PATH`, and the Pi 1.8.0 dependencies installed as in the main README. Then run:

```bash
smoke_jobs=$(mktemp -d /tmp/routed-harbor-smoke.XXXXXX)
env -i HOME="$HOME" PATH="$PATH" PYTHONPATH="$PWD" LITELLM_LOCAL_MODEL_COST_MAP=True \
  .venv/bin/harbor run --path harbor_smoke --agent harbor_adapter:RoutedHarnessPi \
  --model routed-harness/auto --skip-credential-checks --n-concurrent 1 \
  --jobs-dir "$smoke_jobs"
printf '%s\n' "$smoke_jobs"
```

The adapter uses Harbor's preinstalled-agent setup path and stages the checkout's locked Pi installation and Node into the container. It verifies the Pi version there, appends two explicit extension paths using `build_cli_flags()`, and lets the built-in adapter run Pi and produce its native logs and trajectory. No auth files are staged. The MCP bridge is disabled.

The economy fixture requests the README and a protected sentinel. The frontier fixture validates that the README was read and that Pi denied the sentinel without returning its contents. The verifier checks both policy decisions, the resulting model switch, and the settled task receipt against its journal. Harbor exports the trace and ledger under the trial's `artifacts/logs/artifacts/routed-harness/`. Inspect the verifier reward and artifact manifest on the host. Keep the raw agent transcript out of published evidence.

## Verified run

On 2026-12-11 Harbor ran one trial with reward 1.0 and zero exceptions. Pi selected `fixture-economy/local` at low effort, denied the sentinel read, then overrode the engine's recommendation and selected `fixture-frontier/local` at medium effort. The host copy of the trace and ledger passed the verifier again. Harbor also generated its normal `agent/trajectory.json`. [Sanitized trace](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/evidence/integration-probe/step-8b-harbor-smoke.jsonl) · [Result and artifact export summary](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/evidence/integration-probe/step-8b-harbor-result.json)
