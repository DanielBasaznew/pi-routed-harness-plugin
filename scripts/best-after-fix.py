#!/usr/bin/env python3
"""The "Best, after fix" evaluation: every HELDOUT.md id once, Best only, kept apart from all earlier results.

Each task is one monitored trial in its own directory, followed by a checksummed backup. The monitor only observes:
the trial runs under the same limits as before (policy ceiling, deadline, turn limit), so outcomes are not changed by
extra stop conditions. A task that sent a request, or may have, is never run again. One whose evidence shows that
nothing was sent is set aside, kept, and may be run.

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
RESCUED = {"trace.jsonl": "artifacts/routed-harness/trace.jsonl", "ledger.jsonl": "artifacts/routed-harness/ledger/*.jsonl"}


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


def attempted(out: Path) -> bool:
    """False only when the evidence shows that no request left. Anything unclear counts as attempted."""
    if not (out / "monitor.json").is_file():  # killed without sealing: the trial may have been running
        return any(path.is_dir() for path in out.glob("jobs/*/*") if path.parent.name != "provenance")
    for path in out.rglob("trace.jsonl"):
        if any(json_row(line).get("type") in ("call", "call_unobserved") for line in path.read_bytes().splitlines()):
            return True
    # The journal is written before a request is sent, so it also shows a first call cut off in flight.
    journals = [path for path in out.rglob("*.jsonl") if path.parent.name == "ledger"]
    if any(json_row(line).get("pendingRequestIds") for path in journals for line in path.read_bytes().splitlines()):
        return True
    # Pi ran but left no journal to prove that nothing was sent.
    return not journals and any(path.stat().st_size for path in out.rglob("pi.txt"))


def json_row(line: bytes) -> dict:
    try:
        row = json.loads(line)
    except ValueError:
        return {}
    return row if isinstance(row, dict) else {}


def set_aside(out: Path) -> Path:
    number = 1
    while (target := out.with_name(f"{out.name}.not-dispatched-{number}")).exists():
        number += 1
    return out.rename(target)


def clean_checkout() -> bool:
    """No change to tracked files and no untracked file that could reach a trial. interim/ is never used by one."""
    return not monitor.git("status", "--porcelain", "--", ".", ":(exclude)interim").strip()


def plan_for(ids: list[str]) -> dict:
    return {"label": LABEL, "mode": "Best", "engine": "weighted", "taskIds": ids,
            "gitHead": monitor.git("rev-parse", "HEAD").strip(), "policy": POLICY.name, "policySha256": digest(POLICY),
            "manifestSha256": {task: digest(MANIFESTS / f"{task}.json") for task in ids}}


def backup(out: Path, directory: Path) -> None:
    """One verified archive per task directory. A finished archive is never replaced; an interrupted one leaves only .partial."""
    archive = directory / f"{out.name}.tar.gz"
    if archive.exists():
        if (directory / f"{archive.name}.sha256").read_text().split()[0] != digest(archive):
            raise ValueError(f"An existing backup does not match its checksum: {archive}")
        return
    if not (out / "SHA256SUMS").is_file():
        monitor.seal(out)
    partial = directory / f"{archive.name}.partial"
    partial.unlink(missing_ok=True)
    with tarfile.open(partial, "w:gz") as tar:
        tar.add(out, arcname=out.name)
    os.chmod(partial, 0o600)
    with tarfile.open(partial) as tar:
        copied = {member.name: hashlib.sha256(tar.extractfile(member).read()).hexdigest()
                  for member in tar.getmembers() if member.isfile()}
    source = {str(path.relative_to(out.parent)): digest(path) for path in out.rglob("*")
              if path.is_file() and not path.is_symlink()}
    if copied != source:
        raise ValueError(f"The backup of {out.name} does not match its source.")
    (directory / f"{archive.name}.sha256").write_text(f"{digest(partial)}  {archive.name}\n")
    partial.rename(archive)


def trial_files(out: Path, name: str) -> list[Path]:
    """The job's copy, or what the monitor rescued from the container when an interrupted job has none."""
    return sorted(out.glob(f"jobs/{TRIAL_FILES[name]}")) or sorted(out.glob(f"containers/*/{RESCUED[name]}") if name in RESCUED else [])


def describe(output: Path, task: str) -> dict:
    """What happened to one task, keeping verifier result, accounting, provider failures and aborts apart."""
    out = output / task
    result = json.loads((out / "monitor.json").read_text()) if (out / "monitor.json").is_file() else None
    summary = out / "jobs/benchmark-summary.json"
    row = json.loads(summary.read_text())["tasks"][0] if summary.is_file() else {}
    aborted = result["aborted"] if result else ["runner_killed"]
    calls = [call for path in trial_files(out, "trace.jsonl")
             for call in map(json_row, path.read_bytes().splitlines()) if call.get("type") == "call"]
    return {"taskId": task, "outcome": row.get("outcome", "missing") if not aborted else "aborted", "reward": row.get("reward"),
            "aborted": aborted, "accountingComplete": row.get("accountingComplete", False),
            "referenceUsd": row.get("referenceUsd"), "heldOverloadedCalls": (result or {}).get("heldOverloadedCalls"),
            "providerFailures": [{"model": call["selected"]["id"], **call["failure"]} for call in calls if call.get("failure")],
            "recordedStopConditions": (result or {}).get("postRunViolations"),
            "attemptsThatSentNothing": len(list(output.glob(f"{task}.not-dispatched-*")))}


def export(output: Path, destination: Path, secrets: list[bytes], ids: list[str]) -> None:
    runs, traces = destination / "runs" / LABEL, destination / "traces" / LABEL
    if runs.exists() or traces.exists():
        raise ValueError("The export exists already; earlier evidence is never overwritten.")
    home = str(Path.home()).encode()
    files = {runs / "plan.json": output / "plan.json", runs / "policy.json": POLICY}
    if digest(POLICY) != json.loads((output / "plan.json").read_text())["policySha256"]:
        raise ValueError("The policy file differs from the one the evaluation used.")
    for task in ids:
        out = output / task
        if not out.is_dir() or not attempted(out):
            raise ValueError(f"No attempt for {task}: the export must cover every held-out id.")
        # Every value was also scanned for during the run, against the credentials in use then.
        if (out / "monitor.json").is_file() and "credential_exposure" in (out / "monitor.json").read_text():
            raise ValueError(f"{task} recorded a credential exposure. Nothing was exported.")
        files[runs / task / "raw-SHA256SUMS.txt"] = out / "SHA256SUMS"
        for name in ("monitor.json", "jobs/benchmark-summary.json", "jobs/benchmark-plan.json"):
            if (out / name).is_file():
                files[runs / task / Path(name).name] = out / name
        for name in TRIAL_FILES:
            found = trial_files(out, name)
            if len(found) > 1:
                raise ValueError(f"{task}: more than one {name}")
            if found:
                files[runs / task / name] = found[0]
                if name == "trace.jsonl":
                    files[traces / f"{task}.jsonl"] = found[0]
    contents = {target: source.read_bytes().replace(home, b"~") for target, source in files.items()}
    contents[runs / "outcomes.json"] = (json.dumps([describe(output, task) for task in ids], indent=2) + "\n").encode()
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
    if not clean_checkout():
        parser.error("Commit, move or revert changes outside interim/ first: the run must be exactly one commit.")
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
            if attempted(out):
                print(f"{task}: already attempted; not run again.")
                backup(out, directories[1])
                continue
            backup(set_aside(out), directories[1])
        if not clean_checkout() or plan_for(ids) != plan:
            print("Stopped: the commit, policy or manifests changed during the evaluation.")
            return 1
        print(f"{task}: starting.", flush=True)
        monitor.main(["--mode", "Best", "--engine", "weighted", "--ids", str(IDS), "--task-id", task,
                      "--tasks", str(args.tasks), "--manifests", str(MANIFESTS), "--policy", str(POLICY),
                      "--output", str(out), "--credential-file", str(auth), "--observe-only",
                      "--max-spend", "8.5", "--max-spend-before-test", "8.5", "--wall-limit-seconds", "1800",
                      "--execute"])
        result = json.loads((out / "monitor.json").read_text())
        if not attempted(out):
            kept = set_aside(out)
            backup(kept, directories[1])
            print(f"Stopped: {task} ended before sending anything. See {kept / 'launcher.log'}; fix the cause and rerun.")
            return 1
        backup(out, directories[1])
        if {"operator_interrupt", "credential_exposure"} & set(result["aborted"] + result["postRunViolations"]):
            print(f"Stopped: {result['aborted'] or result['postRunViolations']}")
            return 1
    print("All five tasks have been attempted once.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        raise SystemExit(str(error)) from None
