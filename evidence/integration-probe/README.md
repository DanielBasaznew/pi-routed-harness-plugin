# Step 2 live integration probe

This Docker experiment verified the Pi extension's single-session model switch on a read-only task. It was an integration probe outside scored SWE-rebench evaluation.

- Pi 1.8.0, Docker 29.9.3, OpenAI Codex OAuth, low thinking on both calls.
- gpt-6.2-sol handled the first request. Pi executed a successful read of the repository README. gpt-6.1-sol handled the tool continuation and returned the first heading.
- The calls share a run ID and have distinct request IDs. The second call records the previous model and the switch. Token counts are Pi-normalized provider telemetry. Both cache counters were zero on both calls. No subscription billing was measured.

The [sanitized Step 2 trace](step-2-live.jsonl) preserves the load marker and both call records. The retained fields exclude credentials, prompts, tool inputs and results, and raw provider output. Run `bash scripts/live-probe.sh` from the repository root to reproduce the experiment.
