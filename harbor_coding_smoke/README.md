# Harbor coding preparation

This repository-owned task fixes a small CommonJS module using one allowlisted edit and a named Node test. The independent verifier lives outside the workspace. It is the non-held-out candidate for a later hosted smoke.

Run the offline trial with Harbor 0.28.0, the locked Pi installation, Linux Node 22, and x86-64 Linux Bubblewrap 0.11.1 and libcap on the host. The Compose profile was verified with Docker 29.9.3.

```bash
jobs=$(mktemp -d /tmp/routed-harbor-coding.XXXXXX)
env -i HOME="$HOME" PATH="$PATH" PYTHONPATH="$PWD" LITELLM_LOCAL_MODEL_COST_MAP=True \
  .venv/bin/harbor run --path harbor_coding_smoke --agent harbor_adapter:RoutedHarnessPi \
  --model routed-harness/coding --skip-credential-checks --n-concurrent 1 --jobs-dir "$jobs"
```

The adapter defaults to synthetic Google API-key and OpenAI Codex OAuth entries. For offline provisioning, `--ak credential_file=/absolute/path/to/auth.json` selects an operator-owned Pi auth file outside this checkout with mode `0600`. It stages only the two required entries through private host and container tmpfs files. It removes the container copy before verification. Pass only a path to Harbor. That offline command keeps hosted dispatch disabled.

The verifier checks that Pi recognized both credentials, applied the sensitive-work floor to unknown scope, exported matching trace and journal accounting, and removed the staged credentials. Re-run it against the downloaded artifacts and native Pi log with:

```bash
node harbor_coding_smoke/tests/verify.cjs \
  "$trial/artifacts/logs/artifacts/routed-harness" "$trial/agent/pi.txt"
```

A passing verifier reports `sandbox_test_passed`. It requires a successful Node test that confirms the read-only snapshot, inaccessible verifier and credential paths, unavailable shell, and isolated network. A sandbox setup failure remains a test error. All costs are synthetic. The reference probe keeps its separate reference estimate and actual billing remains unknown.

## Docker namespace permissions

The coding Compose service drops Docker's default capabilities and retains only `SETFCAP` for the kernel's UID 0 mapping check. It sets `no-new-privileges` and keeps Harbor's no-network policy. The [Docker 29.9.3 default seccomp profile](https://github.com/moby/moby/blob/docker-v29.9.3/vendor/github.com/moby/profiles/seccomp/default.json) is preserved in `environment/seccomp.json` with nine appended x86-64 rules for Bubblewrap's exact namespace clone, root pivots, and specific mount operations. The profile is derived from Apache-2.0 Moby source.

Bubblewrap still creates the user, mount, PID, network, IPC, UTS and cgroup namespaces. Docker keeps `unshare` blocked and Bubblewrap asserts this at startup. After mounting the existing allowlisted snapshot and Node runtime, Bubblewrap installs a second seccomp filter that blocks namespace creation and the added mount operations for the test and its descendants. This avoids writing Docker's read-only `/proc/sys` to implement `--disable-userns`. The existing non-Harbor launcher continues to use that Bubblewrap option.

## Bounded hosted practice

From the repository root in a private Bash terminal, run:

```bash
python3 -B scripts/hosted-coding-practice.py
```

The launcher reads the existing OpenAI Codex OAuth login from Pi's private `auth.json` and uses the existing Gemini key from the terminal or Pi config, with a hidden prompt if needed. It stages only the two provider credentials in tmpfs and passes Harbor the file path. Use accounts already authorized for the practice run. The launcher leaves their billing settings alone.

The weighted router allows Gemini 3.5 Flash-Lite and GPT-6.2 Sol. It preserves the sensitive-work floor for unknown scope, so the trial may use GPT-6.2 Sol throughout. Only the agent phase can reach the two pinned HTTPS hosts. Bubblewrap tests and the verifier retain their network isolation. The limit is four dispatches over 60 seconds, with a $7.40 reference-estimate ceiling and a 20-second routing latency target. Rates and the same-effort latency samples come from the [Step 7C reference probe](../evidence/integration-probe/step-7c.md). The reference ceiling bounds dispatch against modeled cost and does not establish actual charges.

The command launches one trial and verifies the exported trajectory, trace, and journal before printing the dispatches, decisions, tokens, observed latency and settled reference estimate. Actual billing remains unknown.
