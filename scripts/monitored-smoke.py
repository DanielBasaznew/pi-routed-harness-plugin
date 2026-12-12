#!/usr/bin/env python3
"""Run one hosted Harbor trial under live stop conditions, preserving evidence.

Stop conditions (any one interrupts the trial): an unknown accounting call, a reservation breach, a budget_unknown
block, reference spend above --max-spend-before-test before the first task_test or above --max-spend at any time, more
than --max-failures provider failures in the whole trial (recovered ones included), a credential value in any trace or artifact, the wall-clock limit, or an operator
interrupt (Ctrl+C, terminal close or SIGTERM). Evidence is sealed in every case.

Exactly one task and one trial per output directory. Credential values are read only to detect leaks; they are never
printed or written. Without --execute the script validates inputs and runs nothing.
"""

import argparse
import hashlib
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SECRET_FIELDS = ("key", "access", "refresh", "accountId")
TRACE_IN_CONTAINER = "/logs/artifacts/routed-harness/trace.jsonl"
LOG_IN_CONTAINER = "/logs/agent/pi.txt"


def secret_values(auth: dict) -> list[bytes]:
    return [value.encode() for entry in auth.values() if isinstance(entry, dict)
            for name, value in entry.items() if name in SECRET_FIELDS and isinstance(value, str) and len(value) >= 8]


def violations(traces, logs, blobs, secrets, *, max_spend_before_test=0.5, max_failures=2,
               max_spend=None) -> list[str]:
    """Stop conditions met by the trace bytes, agent log bytes and other artifact bytes."""
    found, failures = set(), 0
    tested = any(b'"toolName":"task_test"' in log for log in logs)
    for blob in traces:
        count = 0
        for line in blob.splitlines():
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict):
                continue
            budget = row.get("budgetAfter") or row.get("budget") or {}
            # Amounts held for overloaded calls that may have been billed count towards every spend limit.
            exposure = (budget.get("referenceEstimatedUsd") or 0) + (budget.get("unverifiedBoundUsd") or 0)
            if budget.get("unknownCalls", 0) > 0 or row.get("type") == "call_unobserved":
                found.add("unknown_accounting_call")
            if row.get("type") == "reservation_breach":
                found.add("reservation_breach")
            if row.get("type") == "route_blocked" and b"budget_unknown" in line:
                found.add("budget_unknown_block")
            if not tested and exposure > max_spend_before_test:
                found.add("spend_limit_before_first_test")
            if max_spend is not None and exposure > max_spend:
                found.add("spend_limit")
            if row.get("type") == "call" and row.get("failure"):
                count += 1
        failures = max(failures, count)
    if failures > max_failures:
        found.add("too_many_provider_failures")
    if any(secret in blob for secret in secrets for blob in (*traces, *logs, *blobs)):
        found.add("credential_exposure")
    return sorted(found)


def held_calls(traces) -> dict:
    """Overloaded calls held at an estimate. Not a stop condition: the policy allows a bounded retry after them."""
    calls, held = 0, 0.0
    for blob in traces:
        for line in blob.splitlines():
            try:
                row = json.loads(line)
            except ValueError:
                continue
            budget = (row.get("budgetAfter") or row.get("budget") or {}) if isinstance(row, dict) else {}
            calls, held = max(calls, budget.get("unverifiedCalls", 0)), max(held, budget.get("unverifiedBoundUsd", 0))
    return {"calls": calls, "estimatedUpperUsd": held}


def trial_resources(names, task: str) -> list[str]:
    """Containers or networks Harbor creates for this task: `<task>__<trial>__...`, lower-cased."""
    prefix = f"{task.lower()}__"
    return [name for name in names if name.startswith(prefix)]


def docker(*args) -> str:
    try:
        return subprocess.run(["docker", *args], capture_output=True, text=True, timeout=30).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def docker_names() -> tuple[set, set]:
    return (set(docker("ps", "-a", "--format", "{{.Names}}").split()),
            set(docker("network", "ls", "--format", "{{.Name}}").split()))


def git(*args) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, check=True).stdout


def interrupt(*_):
    raise KeyboardInterrupt


def seal(out: Path) -> None:
    for path in out.rglob("*"):
        if not path.is_symlink():
            path.chmod(0o700 if path.is_dir() else 0o600)
    (out / "SHA256SUMS").write_text("".join(
        f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.relative_to(out)}\n"
        for path in sorted(out.rglob("*")) if path.is_file() and not path.is_symlink() and path.name != "SHA256SUMS"))


def artifact_bytes(out: Path) -> list[bytes]:
    return [path.read_bytes() for path in out.rglob("*") if path.is_file() and not path.is_symlink()]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mode", choices=("A", "B", "Best"), required=True)
    parser.add_argument("--engine", choices=("rules", "weighted"), default="weighted")
    for name in ("ids", "tasks", "manifests", "policy", "output", "credential-file"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    parser.add_argument("--max-spend-before-test", type=float, default=0.5)
    parser.add_argument("--max-spend", type=float, default=1.0, help="Reference USD for the whole trial")
    parser.add_argument("--task-id", help="Run this one id from a longer --ids list, for example HELDOUT.md")
    parser.add_argument("--max-failures", type=int, default=2)
    parser.add_argument("--wall-limit-seconds", type=int, default=1500)
    parser.add_argument("--observe-only", action="store_true",
                        help="Record stop conditions without interrupting; only credential exposure and the wall limit stop it")
    parser.add_argument("--execute", action="store_true", help="Authorize the hosted trial")
    args = parser.parse_args(argv)

    out, auth_path = args.output.resolve(), args.credential_file.resolve()
    ids = args.ids.read_text().split()
    if args.task_id:
        if args.task_id not in ids:
            parser.error("--task-id must be one of the ids in --ids.")
        ids = [args.task_id]
    if len(ids) != 1:
        parser.error("The monitor runs exactly one task: --ids must name one, or use --task-id.")
    if out.exists():
        parser.error("--output must not exist: earlier evidence is never overwritten.")
    if out.is_relative_to(ROOT) or auth_path.is_relative_to(ROOT):
        parser.error("--output and --credential-file must be outside the checkout.")
    secrets = secret_values(json.loads(auth_path.read_text()))
    if not secrets:
        parser.error("The credential file holds no literal secrets to guard.")
    manifest = json.loads((args.manifests / f"{ids[0]}.json").read_text())
    validity_ms = manifest["deadlineMs"] + 600_000
    command = [str(ROOT / ".venv/bin/python"), str(ROOT / "scripts/harbor-benchmark.py"), "--mode", args.mode,
               "--engine", args.engine, "--ids", str(out / "task-id.txt"), "--tasks", str(args.tasks), "--manifests",
               str(args.manifests), "--policy", str(args.policy), "--jobs-dir", str(out / "jobs"),
               "--credential-file", str(auth_path), "--execute"]
    if not args.execute:
        print(f"Inputs are valid. Add --execute to run one trial of {ids[0]}.")
        return 0

    for name in ("SIGTERM", "SIGHUP"):
        signal.signal(getattr(signal, name), interrupt)
    out.mkdir(mode=0o700, parents=True)
    (out / "task-id.txt").write_text(ids[0] + "\n")
    redacted = " ".join(command).replace(str(auth_path), "<private auth file>").replace(str(ROOT), ".")
    (out / "command.txt").write_text(f"ROUTED_HARNESS_MIN_TOKEN_VALIDITY_MS={validity_ms} {redacted}\n")
    (out / "head.txt").write_text(git("rev-parse", "HEAD"))
    (out / "worktree.patch").write_text(git("diff", "HEAD"))
    containers_before, networks_before = docker_names()

    def new_resources():
        containers, networks = docker_names()
        return (trial_resources(containers - containers_before, ids[0]),
                trial_resources(networks - networks_before, ids[0]))

    def sources():
        traces = [p.read_bytes() for p in out.rglob("trace.jsonl")]
        logs = [p.read_bytes() for p in out.rglob("pi.txt")]
        # Also read inside the trial container, in case logs are not mounted live.
        for name in new_resources()[0]:
            traces.append(docker("exec", name, "cat", TRACE_IN_CONTAINER).encode())
            logs.append(docker("exec", name, "cat", LOG_IN_CONTAINER).encode())
        return traces, logs

    def check(blobs=()):
        return violations(*sources(), blobs, secrets, max_spend_before_test=args.max_spend_before_test,
                          max_failures=args.max_failures, max_spend=args.max_spend)

    env = {**os.environ, "ROUTED_HARNESS_MIN_TOKEN_VALIDITY_MS": str(validity_ms)}
    started, aborted, removed = time.time(), [], []
    with open(out / "launcher.log", "wb") as log:
        proc = subprocess.Popen(command, cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                start_new_session=True)
        try:
            while proc.poll() is None:
                aborted = check()
                if args.observe_only:
                    aborted = [name for name in aborted if name == "credential_exposure"]
                if not aborted and time.time() - started > args.wall_limit_seconds:
                    aborted = ["wall_clock_limit"]
                if aborted:
                    break
                time.sleep(1)
        except KeyboardInterrupt:
            aborted = ["operator_interrupt"]
        finally:
            # Also reached if the monitor itself fails: the trial never runs unwatched.
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGINT)
                try:
                    proc.wait(90)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
            # Preserve what exists only inside this trial's containers, then remove only what this run created.
            containers, _ = new_resources()
            for name in containers:
                keep = out / "containers" / name
                keep.mkdir(parents=True, exist_ok=True)
                docker("cp", f"{name}:/logs/.", str(keep))
                if any(keep.iterdir()):
                    docker("rm", "-f", name)
                    removed.append(name)
            for name in new_resources()[1]:
                docker("network", "rm", name)
                removed.append(name)

    final_violations = check(artifact_bytes(out))
    left_containers, left_networks = new_resources()
    result = {"exit": proc.returncode, "wallSeconds": round(time.time() - started, 1), "aborted": aborted,
              "postRunViolations": final_violations, "heldOverloadedCalls": held_calls(sources()[0]),
              "observeOnly": args.observe_only, "removedTrialResources": removed,
              "leftoverTrialResources": left_containers + left_networks}
    (out / "monitor.json").write_text(json.dumps(result, indent=2) + "\n")
    seal(out)
    print(json.dumps(result))
    return 0 if proc.returncode == 0 and not aborted and not final_violations else 1


if __name__ == "__main__":
    sys.exit(main())
