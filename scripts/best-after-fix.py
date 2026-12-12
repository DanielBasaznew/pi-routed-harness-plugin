#!/usr/bin/env python3
"""The "Best, after fix" evaluation: every HELDOUT.md id once, Best only, kept apart from all earlier results.

Each task is one monitored trial in its own directory, followed by a checksummed backup. The monitor only observes:
the trial runs under the same limits as before (policy ceiling, deadline, turn limit), so outcomes are not changed by
extra stop conditions. A task that already sent a request is never run again. One that stopped before sending anything
is set aside and may be run.

Without --execute this checks the inputs and starts nothing. --export writes a credential-safe copy into the checkout.
"""

import argparse
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
spec = importlib.util.spec_from_file_location("monitored_smoke", ROOT / "scripts/monitored-smoke.py")
monitor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(monitor)

LABEL = "best-after-fix"
POLICY = ROOT / "benchmark-practice-policy.json"
MANIFESTS = ROOT / "harbor_heldout/manifests"
IDS = ROOT / "HELDOUT.md"
TRIAL_FILES = {"result.json": "*/*/result.json", "trace.jsonl": "*/*/artifacts/logs/artifacts/routed-harness/trace.jsonl",
               "ledger.jsonl": "*/*/artifacts/logs/artifacts/routed-harness/ledger/*.jsonl",
               "reward.txt": "*/*/verifier/reward.txt", "report.json": "*/*/verifier/report.json",
               "test-stdout.txt": "*/*/verifier/test-stdout.txt"}


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def memory_backed(path: Path, mounts: str) -> bool:
    """True when the nearest mount above `path` is held in memory and would be lost on restart."""
    target, best, kind = path.resolve(), None, ""
    for line in mounts.splitlines():
        parts = line.split()
        if len(parts) > 2 and target.is_relative_to(parts[1]) and (best is None or len(parts[1]) >= len(best)):
            best, kind = parts[1], parts[2]
    return kind in ("tmpfs", "ramfs")


def dispatched(out: Path) -> bool:
    """A trial counts as attempted once a call was recorded or Harbor wrote a trial result."""
    if any(out.glob("jobs/*/*/result.json")):
        return True
    return any(b'"type":"call"' in path.read_bytes().replace(b" ", b"") for path in out.rglob("trace.jsonl"))


def plan_for(ids: list[str]) -> dict:
    return {"label": LABEL, "mode": "Best", "engine": "weighted", "taskIds": ids,
            "gitHead": monitor.git("rev-parse", "HEAD").strip(), "policy": POLICY.name, "policySha256": digest(POLICY),
            "manifestSha256": {task: digest(MANIFESTS / f"{task}.json") for task in ids}}


def backup(out: Path, directory: Path) -> None:
    archive = directory / f"{out.name}.tar.gz"
    with open(archive, "xb") as file:  # never overwrites
        os.chmod(archive, 0o600)
        with tarfile.open(fileobj=file, mode="w:gz") as tar:
            tar.add(out, arcname=out.name)
    with tarfile.open(archive) as tar:
        members = [member for member in tar.getmembers() if member.isfile()]
        for member in members:
            original = out.parent / member.name
            if hashlib.sha256(tar.extractfile(member).read()).hexdigest() != digest(original):
                raise ValueError(f"Backup does not match its source: {member.name}")
    (directory / f"{archive.name}.sha256").write_text(f"{digest(archive)}  {archive.name}\n")


def export(output: Path, destination: Path, secrets: list[bytes], ids: list[str]) -> None:
    runs, traces = destination / "runs" / LABEL, destination / "traces" / LABEL
    if runs.exists() or traces.exists():
        raise ValueError("The export exists already; earlier evidence is never overwritten.")
    home = str(Path.home()).encode()
    files = {runs / "plan.json": output / "plan.json"}
    for task in ids:
        out = output / task
        if not out.is_dir():
            raise ValueError(f"No attempt for {task}: the export must cover every held-out id.")
        for name in ("monitor.json", "jobs/benchmark-summary.json", "jobs/benchmark-plan.json"):
            if (out / name).is_file():
                files[runs / task / Path(name).name] = out / name
        for name, pattern in TRIAL_FILES.items():
            found = sorted(out.glob(f"jobs/{pattern}"))
            if len(found) > 1:
                raise ValueError(f"{task}: more than one {name}")
            if found:
                files[runs / task / name] = found[0]
                if name == "trace.jsonl":
                    files[traces / f"{task}.jsonl"] = found[0]
    contents = {target: source.read_bytes().replace(home, b"~") for target, source in files.items()}
    if any(secret in blob for secret in secrets for blob in contents.values()):
        raise ValueError("A credential value is present in the files to export; nothing was written.")
    for target, blob in contents.items():
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(blob)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, required=True, help="Durable directory outside the checkout")
    parser.add_argument("--backup", type=Path, help="Second durable directory; required with --execute")
    parser.add_argument("--tasks", type=Path, default=Path.home() / ".cache/harbor/heldout-tasks")
    parser.add_argument("--credential-file", type=Path, required=True)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--execute", action="store_true", help="Authorize the hosted evaluation")
    action.add_argument("--export", action="store_true", help=f"Write runs/{LABEL}/ and traces/{LABEL}/")
    args = parser.parse_args(argv)
    output, auth = args.output.resolve(), args.credential_file.resolve()
    ids = IDS.read_text().split()
    secrets = monitor.secret_values(json.loads(auth.read_text()))
    if args.export:
        export(output, ROOT, secrets, ids)
        print(f"Exported to runs/{LABEL}/ and traces/{LABEL}/.")
        return 0

    directories = [output, *([args.backup.resolve()] if args.backup else [])]
    mounts = Path("/proc/mounts").read_text()
    if any(path.is_relative_to(ROOT) or memory_backed(path, mounts) for path in directories):
        parser.error("Evidence directories must be on disk and outside the checkout, not under /tmp or /dev/shm.")
    if monitor.git("status", "--porcelain", "--untracked-files=no").strip():
        parser.error("Commit or revert tracked changes first: the run must name one exact commit.")
    if len(ids) != 5 or any(not (args.tasks / task / "task.toml").is_file() for task in ids):
        parser.error("All five held-out tasks must be materialized under --tasks.")
    plan = plan_for(ids)
    if (output / "plan.json").is_file() and json.loads((output / "plan.json").read_text()) != plan:
        parser.error("This output directory belongs to a different commit or policy. Use one implementation throughout.")
    if not args.execute:
        print(json.dumps(plan, indent=2))
        print("Inputs are valid. Nothing was run. Add --execute to start.")
        return 0
    if not args.backup or directories[1] == output or directories[1].is_relative_to(output):
        parser.error("--execute needs a separate --backup directory.")
    for directory in directories:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not (output / "plan.json").is_file():
        (output / "plan.json").write_text(json.dumps(plan, indent=2) + "\n")

    for task in ids:
        out = output / task
        if out.exists():
            if dispatched(out):
                print(f"{task}: already attempted; not run again.")
                if not (directories[1] / f"{task}.tar.gz").exists():
                    backup(out, directories[1])
                continue
            number = 1
            while (output / f"{task}.not-dispatched-{number}").exists():
                number += 1
            out.rename(output / f"{task}.not-dispatched-{number}")
        print(f"{task}: starting.", flush=True)
        monitor.main(["--mode", "Best", "--engine", "weighted", "--ids", str(IDS), "--task-id", task,
                      "--tasks", str(args.tasks), "--manifests", str(MANIFESTS), "--policy", str(POLICY),
                      "--output", str(out), "--credential-file", str(auth), "--observe-only",
                      "--max-spend", "8.5", "--max-spend-before-test", "8.5", "--wall-limit-seconds", "1800",
                      "--execute"])
        backup(out, directories[1])
        result = json.loads((out / "monitor.json").read_text())
        if {"operator_interrupt", "credential_exposure"} & set(result["aborted"] + result["postRunViolations"]):
            print(f"Stopped: {result['aborted'] or result['postRunViolations']}")
            return 1
        if not dispatched(out):
            print(f"Stopped: {task} failed before sending anything. See {out / 'launcher.log'}; fix it and rerun.")
            return 1
    print("All five tasks have been attempted once.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        raise SystemExit(str(error)) from None
