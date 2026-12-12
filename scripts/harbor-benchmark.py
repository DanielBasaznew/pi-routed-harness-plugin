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
from benchmark_config import (
    CLASSIFIER_HOSTS, ENGINES, MODES, PROFILE, TASK_ID, allowed_hosts, benchmark_overlay, code_revision_snapshot,
    normalize_task_config, read_manifest, read_policy,
)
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


def persist_provenance(jobs: Path, mode: str, source_policy: Path, frozen_policy: Path,
                       frozen_manifests: Path, stages: Path, ids, root: Path = ROOT,
                       engine: str = "weighted", classifier_provider: str | None = None) -> dict:
    """Persist exact frozen policy/config bytes, SHA-256 digests, and recoverable code revision into jobs/."""
    def digest(path: Path) -> str:
        return sha256(path.read_bytes()).hexdigest()

    prov_dir = jobs / "provenance"
    manifests_out = prov_dir / "manifests"
    configs_out = prov_dir / "task-configs"
    manifests_out.mkdir(parents=True, exist_ok=True)
    configs_out.mkdir(parents=True, exist_ok=True)

    shutil.copyfile(frozen_policy, prov_dir / "policy.json")
    os.chmod(prov_dir / "policy.json", 0o600)
    shutil.copyfile(source_policy, prov_dir / "source-policy.json")
    os.chmod(prov_dir / "source-policy.json", 0o600)
    shutil.copyfile(PROFILE, prov_dir / "seccomp.json")
    os.chmod(prov_dir / "seccomp.json", 0o600)

    manifest_files = {}
    config_files = {}
    for task in ids:
        src_manifest = frozen_manifests / f"{task}.json"
        dst_manifest = manifests_out / f"{task}.json"
        shutil.copyfile(src_manifest, dst_manifest)
        os.chmod(dst_manifest, 0o600)
        manifest_files[task] = f"provenance/manifests/{task}.json"

        src_cfg = stages / task / "task.toml"
        dst_cfg = configs_out / f"{task}.toml"
        shutil.copyfile(src_cfg, dst_cfg)
        os.chmod(dst_cfg, 0o600)
        config_files[task] = f"provenance/task-configs/{task}.toml"

    try:
        policy_ref = source_policy.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        policy_ref = str(source_policy)

    plan = {
        "mode": mode,
        "engine": engine,
        "classifierProvider": classifier_provider,
        "policySha256": digest(frozen_policy),
        "sourcePolicySha256": digest(source_policy),
        "sourcePolicyPath": policy_ref,
        "dockerSeccompSha256": digest(PROFILE),
        "manifests": {task: digest(frozen_manifests / f"{task}.json") for task in ids},
        "taskConfigs": {task: digest(stages / task / "task.toml") for task in ids},
        "codeRevision": code_revision_snapshot(root),
        "provenanceFiles": {
            "policy": "provenance/policy.json",
            "sourcePolicy": "provenance/source-policy.json",
            "seccomp": "provenance/seccomp.json",
            "manifests": manifest_files,
            "taskConfigs": config_files,
        },
    }
    plan_path = jobs / "benchmark-plan.json"
    plan_path.write_text(json.dumps(plan, indent=2) + "\n")
    os.chmod(plan_path, 0o600)
    return plan


def command_for(harbor, stages, manifests, policy, overlay, jobs, mode, credentials=None,
                engine="weighted", classifier_provider=None):
    command = [str(harbor), "run", "--path", str(stages), "--agent", "harbor_adapter:RoutedHarnessPi",
               "--model", "routed-harness/coding", "--extra-docker-compose", str(overlay),
               "--ak", f"benchmark_mode={mode}", "--ak", f"benchmark_manifests={manifests}",
               "--ak", f"benchmark_policy={policy}", "--ak", f"engine={engine}",
               "--n-concurrent", "1", "--n-samples", "1", "--max-retries", "0",
               "--skip-credential-checks",
               "--jobs-dir", str(jobs)]
    if classifier_provider:
        command.extend(["--ak", f"classifier_provider={classifier_provider}"])
    for host in allowed_hosts(engine, classifier_provider):
        command.extend(["--allow-agent-host", host])
    if credentials:
        command.extend(["--ak", f"credential_file={credentials}"])
    return command


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", required=True, choices=MODES)
    parser.add_argument("--engine", default="weighted", choices=ENGINES, help="Routing engine (rules, weighted, or jev)")
    parser.add_argument("--classifier-provider", choices=tuple(CLASSIFIER_HOSTS), default=None,
                        help="Optional classifier provider for engine=jev (stages credential and scoped host)")
    parser.add_argument("--ids", required=True, type=Path)
    parser.add_argument("--tasks", required=True, type=Path, help="Materialized Harbor task directories")
    parser.add_argument("--manifests", required=True, type=Path, help="Operator manifests named TASK_ID.json")
    parser.add_argument("--policy", required=True, type=Path, help="Common reference-cost and latency policy")
    parser.add_argument("--jobs-dir", required=True, type=Path)
    parser.add_argument("--credential-file", type=Path, help="Optional private 0600 Pi auth file outside the checkout")
    parser.add_argument("--execute", action="store_true", help="Explicitly authorize hosted benchmark dispatch")
    args = parser.parse_args()
    if args.classifier_provider and args.engine != "jev":
        parser.error("--classifier-provider requires --engine jev.")
    if not args.execute and args.credential_file:
        parser.error("Credential files are used only with --execute.")
    ids = selected_ids(args.ids)
    manifests, policy = args.manifests.resolve(), args.policy.resolve()
    policy_data = read_policy(policy)
    cls_provider = (policy_data.get("classifier") or {}).get("provider")
    if args.classifier_provider and cls_provider and cls_provider != args.classifier_provider:
        parser.error(f"--classifier-provider {args.classifier_provider} conflicts with policy classifier {cls_provider}.")
    jobs = args.jobs_dir.resolve()
    if not args.execute:
        for task in ids:
            manifest = read_manifest(manifests / f"{task}.json")
            normalize_task_config(task_source(args.tasks.resolve(), task) / "task.toml", manifest)
        print(json.dumps({
            "mode": args.mode, "engine": args.engine,
            "classifierProvider": args.classifier_provider,
            "tasks": len(ids), "hosted": False,
        }))
        return 0

    harbor = ROOT / ".venv/bin/harbor"
    if not harbor.is_file() or not (ROOT / "node_modules").is_dir():
        raise ValueError("Install the locked Pi dependencies and Harbor 0.28.0 first.")

    harbor_env = harbor_subprocess_env()
    verify_docker_access(harbor_env)

    with staged_private_auth(args.credential_file, root=ROOT, prefix="routed-benchmark-auth-",
                             classifier_provider=args.classifier_provider) as credentials:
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
            persist_provenance(jobs, args.mode, policy, frozen_policy, frozen_manifests, stages, ids, root=ROOT,
                               engine=args.engine, classifier_provider=args.classifier_provider)
            status = subprocess.run(command_for(harbor, stages, frozen_manifests, frozen_policy, overlay, jobs, args.mode,
                                                credentials, engine=args.engine,
                                                classifier_provider=args.classifier_provider), cwd=ROOT,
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
