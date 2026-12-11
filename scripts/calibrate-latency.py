"""Measure missing model/effort latency baselines in an isolated container."""

import argparse
import json
import os
from pathlib import Path
import re
from shutil import which
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from benchmark_config import read_policy
from harbor_credentials import auth_document, staged_private_auth


TARGETS = (
    ("openai-codex", "gpt-6.2-sol", "high"),
    ("google", "gemini-3.5-flash-lite", "medium"),
)
THINKING_LEVELS = ("off", "minimal", "low", "medium", "high", "xhigh", "max")
_IDENT = re.compile(r"^[A-Za-z0-9_.-]+$")


def parse_target_spec(spec: str, policy: dict) -> tuple[str, str, str]:
    """Validate a provider/model:thinking calibration target against the policy allowlist."""
    if "/" not in spec or ":" not in spec:
        raise ValueError(f"Target must use provider/model:thinking format: {spec}")
    provider, rest = spec.split("/", 1)
    model_id, level = rest.rsplit(":", 1)
    if not (_IDENT.fullmatch(provider) and _IDENT.fullmatch(model_id) and level in THINKING_LEVELS):
        raise ValueError(f"Invalid calibration target or thinking level: {spec}")
    allowed = {(entry["provider"], entry["id"]) for entry in policy.get("models") or []}
    if (provider, model_id) not in allowed:
        raise ValueError(f"Calibration target is not in policy allowlist: {provider}/{model_id}")
    return (provider, model_id, level)


def parse_pi_duration(jsonl_text: str, provider: str, model_id: str) -> int:
    """Extract positive observed response durationMs from Pi JSONL output."""
    assistant = None
    for raw in jsonl_text.splitlines():
        raw = raw.strip()
        if not raw:
            continue
        try:
            event = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if event.get("type") == "message_end" and (event.get("message") or {}).get("role") == "assistant":
            assistant = event["message"]
    if not assistant:
        raise ValueError(f"Pi emitted no assistant message_end event for {provider}/{model_id}.")
    if assistant.get("provider") != provider or assistant.get("model") != model_id:
        raise ValueError(f"Unexpected dispatched model for {provider}/{model_id}.")
    if assistant.get("stopReason") in ("error", "aborted"):
        raise ValueError(f"Calibration call failed for {provider}/{model_id}: {assistant.get('stopReason')}.")
    duration = assistant.get("durationMs")
    if type(duration) not in (int, float) or duration <= 0:
        raise ValueError(f"Missing positive durationMs for {provider}/{model_id}.")
    return int(round(duration))


def merge_latency_baselines(policy: dict, measurements: list[dict]) -> dict:
    """Update or append measured baselines while preserving unrelated entries and targets."""
    updated = json.loads(json.dumps(policy))
    entries = list(updated.get("latencyBaselines") or [])
    by_key = {
        (entry["provider"], entry["id"], entry["thinkingLevel"]): index
        for index, entry in enumerate(entries)
    }
    for item in measurements:
        key = (item["provider"], item["id"], item["thinkingLevel"])
        record = {
            "provider": item["provider"],
            "id": item["id"],
            "thinkingLevel": item["thinkingLevel"],
            "estimatedMs": item["estimatedMs"],
            "samples": item["samples"],
        }
        if key in by_key:
            entries[by_key[key]] = record
        else:
            by_key[key] = len(entries)
            entries.append(record)
    updated["latencyBaselines"] = entries
    return updated


def measure_in_container(
    auth_path: Path,
    targets: tuple[tuple[str, str, str], ...] = TARGETS,
) -> list[dict]:
    """Run minimal zero-tool Pi calls inside an ephemeral container."""
    node_bin = which("node")
    if not node_bin or not (ROOT / "node_modules").is_dir():
        raise ValueError("Install Node and run npm ci in the checkout first.")
    node_real = str(Path(node_bin).resolve())
    auth_payload = json.dumps(auth_document(auth_path))
    container_script = (
        "umask 077 && mkdir -p /tmp/pi-agent && cat > /tmp/pi-agent/auth.json && "
        'printf \'%s\\n\' \'{"transport":"sse","retry":{"enabled":false,"provider":{"maxRetries":0}}}\' '
        "> /tmp/pi-agent/settings.json && "
        'for target in "$@"; do '
        'provider="${target%%/*}"; rest="${target#*/}"; model="${rest%:*}"; level="${rest##*:}"; '
        'out="/tmp/pi-$provider-$level.jsonl"; '
        "node /work/node_modules/.bin/pi --agent-dir /tmp/pi-agent "
        "--no-extensions --no-skills --no-prompt-templates --no-context-files --no-themes "
        "--no-tools --no-mcp --no-session --print --mode json "
        '--provider "$provider" --model "$model" --thinking "$level" '
        '"Reply with exactly: OK" </dev/null > "$out"; '
        'printf "__CALIBRATION_START__ %s %s %s\\n" "$provider" "$model" "$level"; '
        'cat "$out"; '
        'printf "\\n__CALIBRATION_END__\\n"; '
        "done"
    )
    proc = subprocess.run(
        [
            "docker", "run", "--rm", "-i", "--pull", "never", "--read-only",
            "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "--tmpfs", "/tmp:rw,mode=1777",
            "--user", f"{os.getuid()}:{os.getgid()}", "-e", "HOME=/tmp",
            "--mount", f"type=bind,src={node_real},dst=/usr/local/bin/node,readonly",
            "--mount", f"type=bind,src={ROOT / 'node_modules'},dst=/work/node_modules,readonly",
            "--workdir", "/work",
            "ubuntu:latest", "bash", "-euc", container_script, "_",
            *[f"{provider}/{model_id}:{level}" for provider, model_id, level in targets],
        ],
        input=auth_payload,
        text=True,
        capture_output=True,
    )
    if proc.returncode != 0:
        raise ValueError(f"Calibration container failed (exit {proc.returncode}): {proc.stderr.strip()}")
    sections: dict[tuple[str, str, str], str] = {}
    current_key = None
    buffer: list[str] = []
    for line in proc.stdout.splitlines():
        if line.startswith("__CALIBRATION_START__ "):
            _, provider, model_id, level = line.split()
            current_key = (provider, model_id, level)
            buffer = []
        elif line == "__CALIBRATION_END__" and current_key is not None:
            sections[current_key] = "\n".join(buffer)
            current_key = None
        elif current_key is not None:
            buffer.append(line)
    results = []
    for provider, model_id, level in targets:
        if (provider, model_id, level) not in sections:
            raise ValueError(f"Missing calibration output for {provider}/{model_id} at {level}.")
        duration_ms = parse_pi_duration(sections[(provider, model_id, level)], provider, model_id)
        results.append({
            "provider": provider,
            "id": model_id,
            "thinkingLevel": level,
            "estimatedMs": duration_ms,
            "samples": 1,
        })
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--policy", required=True, type=Path, help="Operator policy JSON to update with real measurements")
    parser.add_argument("--target", action="append", dest="targets",
                        help="Repeatable provider/model:thinking calibration target (defaults to missing high/medium targets)")
    parser.add_argument("--credential-file", type=Path, help="Optional private 0600 Pi auth file outside the checkout")
    parser.add_argument("--execute", action="store_true", help="Explicitly authorize minimal hosted calibration calls")
    args = parser.parse_args()
    policy_path = args.policy.resolve()
    policy = read_policy(policy_path)
    if args.targets:
        parsed = [parse_target_spec(spec, policy) for spec in args.targets]
        targets = tuple(dict.fromkeys(parsed))
    else:
        targets = TARGETS
    if not args.execute:
        if args.credential_file:
            parser.error("Credential files are used only with --execute.")
        print(json.dumps({"policy": str(policy_path), "targets": [list(t) for t in targets], "hosted": False}))
        return 0
    with staged_private_auth(args.credential_file, root=ROOT, prefix="routed-calibrate-auth-") as auth_path:
        measurements = measure_in_container(auth_path, targets=targets)
    updated = merge_latency_baselines(policy, measurements)
    policy_path.write_text(json.dumps(updated, indent=2) + "\n")
    read_policy(policy_path)
    print(json.dumps({"policy": str(policy_path), "measured": measurements}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        raise SystemExit(str(error)) from None
