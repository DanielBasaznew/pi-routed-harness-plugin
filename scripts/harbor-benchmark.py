"""Prepare or execute one comparable Harbor configuration on local task IDs."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

import yaml
from harbor.models.task.task import Task

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from benchmark_config import MODES, PROFILE, PROVIDER_HOSTS, TASK_ID, benchmark_overlay, normalize_task_config, read_manifest, read_policy
from benchmark_results import write_summary
from harbor_credentials import staged_private_auth


SAFE_SUBPROCESS_ENV_KEYS = (
    "PATH", "USER", "LOGNAME", "TMPDIR", "TEMP", "TMP",
    "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "WSL_DISTRO_NAME", "WSL_INTEROP",
    "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_TLS_VERIFY",
    "DOCKER_CERT_PATH", "DOCKER_API_VERSION",
)


def harbor_subprocess_env(source=None):
    source = os.environ if source is None else source
    env = {
        "HOME": source.get("HOME") or str(Path.home()),
        "PYTHONPATH": str(ROOT),
        "LITELLM_LOCAL_MODEL_COST_MAP": "True",
    }
    for key in SAFE_SUBPROCESS_ENV_KEYS:
        if key in source:
            env[key] = source[key]
    return env


def verify_docker_access(env):
    try:
        subprocess.run(
            ["docker", "info", "--format", "{{.ServerVersion}}"],
            env=env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=20,
            check=True,
        )
    except subprocess.TimeoutExpired as error:
        raise ValueError("Docker daemon check timed out after 20s under the Harbor launcher environment.") from error
    except (OSError, subprocess.CalledProcessError) as error:
        detail = (getattr(error, "stderr", "") or getattr(error, "stdout", "") or str(error)).strip()
        raise ValueError(f"Docker daemon is unreachable from the Harbor launcher environment: {detail}") from error


def selected_ids(path):
    ids = path.read_text().split()
    if not ids or len(set(ids)) != len(ids) or any(not TASK_ID.fullmatch(task) for task in ids):
        raise ValueError("Use a plain task-ID list with one unique ID per line.")
    return ids


def task_source(tasks, task):
    source = tasks / task
    if source.resolve().parent != tasks or source.is_symlink():
        raise ValueError(f"Task path must be a direct child of the materialized task directory: {task}")
    for entry in ("task.toml", "instruction.md"):
        if not (source / entry).is_file() or (source / entry).is_symlink():
            raise ValueError(f"Expected a regular {entry}: {task}")
    return source


def stage_tasks(ids, tasks, manifests, staged):
    staged.mkdir()
    for task in ids:
        source = task_source(tasks, task)
        manifest = read_manifest(manifests / f"{task}.json")
        normalized = normalize_task_config(source / "task.toml", manifest)
        destination = staged / task
        destination.mkdir()
        shutil.copyfile(source / "instruction.md", destination / "instruction.md")
        for name in ("environment", "tests"):
            directory = source / name
            if directory.is_symlink() or (name == "tests" and not directory.is_dir()):
                raise ValueError(f"Expected a local {name} directory: {task}")
            if directory.is_dir():
                if name == "environment" and any(
                    (directory / compose).exists() or (directory / compose).is_symlink()
                    for compose in ("compose.yml", "compose.yaml", "docker-compose.yml", "docker-compose.yaml")
                ):
                    raise ValueError(f"Task-authored Compose is outside the benchmark Docker profile: {task}")
                shutil.copytree(directory, destination / name, symlinks=True)
            else:
                (destination / name).mkdir()
        verifier = destination / "tests/test.sh"
        if not verifier.is_file() or verifier.is_symlink():
            raise ValueError(f"Expected a regular Harbor verifier entry point: {task}")
        verifier.chmod(verifier.stat().st_mode | 0o111)
        (destination / "task.toml").write_text(normalized)
        if Task(destination).short_name != task:
            raise ValueError(f"Harbor task name must match the materialized task ID: {task}")


def command_for(harbor, stages, manifests, policy, overlay, jobs, mode, credentials=None):
    command = [str(harbor), "run", "--path", str(stages), "--agent", "harbor_adapter:RoutedHarnessPi",
               "--model", "routed-harness/coding", "--extra-docker-compose", str(overlay),
               "--ak", f"benchmark_mode={mode}", "--ak", f"benchmark_manifests={manifests}",
               "--ak", f"benchmark_policy={policy}", "--n-concurrent", "1", "--n-samples", "1", "--max-retries", "0",
               "--skip-credential-checks",
               "--jobs-dir", str(jobs)]
    for host in PROVIDER_HOSTS:
        command.extend(["--allow-agent-host", host])
    if credentials:
        command.extend(["--ak", f"credential_file={credentials}"])
    return command


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", required=True, choices=MODES)
    parser.add_argument("--ids", required=True, type=Path)
    parser.add_argument("--tasks", required=True, type=Path, help="Materialized Harbor task directories")
    parser.add_argument("--manifests", required=True, type=Path, help="Operator manifests named TASK_ID.json")
    parser.add_argument("--policy", required=True, type=Path, help="Common reference-cost and latency policy")
    parser.add_argument("--jobs-dir", required=True, type=Path)
    parser.add_argument("--credential-file", type=Path, help="Optional private 0600 Pi auth file outside the checkout")
    parser.add_argument("--execute", action="store_true", help="Explicitly authorize hosted benchmark dispatch")
    args = parser.parse_args()
    if not args.execute and args.credential_file:
        parser.error("Credential files are used only with --execute.")
    ids = selected_ids(args.ids)
    manifests, policy = args.manifests.resolve(), args.policy.resolve()
    policy_data = read_policy(policy)
    jobs = args.jobs_dir.resolve()
    if not args.execute:
        for task in ids:
            manifest = read_manifest(manifests / f"{task}.json")
            normalize_task_config(task_source(args.tasks.resolve(), task) / "task.toml", manifest)
        print(json.dumps({"mode": args.mode, "tasks": len(ids), "hosted": False}))
        return 0

    harbor = ROOT / ".venv/bin/harbor"
    if not harbor.is_file() or not (ROOT / "node_modules").is_dir():
        raise ValueError("Install the locked Pi dependencies and Harbor 0.28.0 first.")
    def digest(path):
        return sha256(path.read_bytes()).hexdigest()

    harbor_env = harbor_subprocess_env()
    verify_docker_access(harbor_env)

    with staged_private_auth(args.credential_file, root=ROOT, prefix="routed-benchmark-auth-") as credentials:
        with tempfile.TemporaryDirectory(prefix="routed-benchmark-") as work:
            directory = Path(work)
            stages = directory / "tasks"
            frozen_manifests = directory / "manifests"
            frozen_manifests.mkdir()
            for task in ids:
                frozen_manifest = frozen_manifests / f"{task}.json"
                shutil.copyfile(manifests / f"{task}.json", frozen_manifest)
                os.chmod(frozen_manifest, 0o644)
            frozen_policy = directory / "policy.json"
            frozen_policy.write_text(json.dumps(policy_data))
            os.chmod(frozen_policy, 0o644)
            stage_tasks(ids, args.tasks.resolve(), frozen_manifests, stages)
            overlay = directory / "security.yaml"
            overlay.write_text(yaml.safe_dump(benchmark_overlay()))
            jobs.mkdir(mode=0o700)
            (jobs / "benchmark-plan.json").write_text(json.dumps({
                "mode": args.mode, "policySha256": digest(frozen_policy), "dockerSeccompSha256": digest(PROFILE),
                "manifests": {task: digest(frozen_manifests / f"{task}.json") for task in ids},
                "taskConfigs": {task: digest(stages / task / "task.toml") for task in ids},
            }, indent=2) + "\n")
            status = subprocess.run(command_for(harbor, stages, frozen_manifests, frozen_policy, overlay, jobs, args.mode,
                                                credentials), cwd=ROOT,
                                    env=harbor_env,
                                    stdin=subprocess.DEVNULL).returncode
    summary, complete = write_summary(jobs, ids, args.mode)
    print(f"Benchmark accounting: {summary}")
    return status or int(not complete)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        raise SystemExit(str(error)) from None
