"""Trusted operator configuration for the three confined Harbor benchmark modes."""

from hashlib import sha256
import json
import math
import re
import subprocess
from pathlib import Path

import yaml
from harbor.models.task.config import NetworkMode, TaskConfig


ROOT = Path(__file__).resolve().parent
PROFILE = ROOT / "harbor_coding_smoke/environment/seccomp.json"
MODES = ("A", "B", "Best")
ENGINES = ("rules", "weighted", "jev")
TASK_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
PROVIDER_HOSTS = ("chatgpt.com", "generativelanguage.googleapis.com")
CLASSIFIER_HOSTS = {
    "opencode": "opencode.ai",
    "typesafe": "api.typesafe.ai",
    "openrouter": "openrouter.ai",
}


def allowed_hosts(engine="weighted", classifier_provider=None):
    if engine == "jev" and classifier_provider:
        host = CLASSIFIER_HOSTS.get(classifier_provider)
        if not host:
            raise ValueError(f"Unsupported classifier provider: {classifier_provider}")
        if host not in PROVIDER_HOSTS:
            return (*PROVIDER_HOSTS, host)
    return PROVIDER_HOSTS
BLOCKED_WORKDIR_PREFIXES = (
    "/tests", "/logs", "/installed-agent", "/dev", "/proc", "/sys", "/tmp", "/run", "/root", "/etc", "/solution"
)


def benchmark_overlay():
    return {"services": {"main": {
        "cap_drop": ["ALL"],
        "cap_add": ["SETFCAP"],
        "security_opt": ["no-new-privileges:true", f"seccomp:{PROFILE}"],
    }}}


def validate_overlay(environment):
    paths = environment.extra_docker_compose_paths
    if len(paths) != 1 or yaml.safe_load(paths[0].read_text()) != benchmark_overlay():
        raise ValueError("Benchmark requires the verified Docker security overlay.")
    if any((environment.environment_dir / name).exists() or (environment.environment_dir / name).is_symlink()
           for name in ("docker-compose.yaml", "docker-compose.yml", "compose.yaml", "compose.yml")):
        raise ValueError("Benchmark tasks must use a single Docker image without a task-authored Compose file.")


def read_policy(path):
    policy = json.loads(path.read_text())
    expected = {("openai-codex", "gpt-6.2-sol", "frontier"),
                ("google", "gemini-3.5-flash-lite", "economy")}
    try:
        models = [(entry["provider"], entry["id"], entry["tier"]) for entry in policy["models"]]
        cards = {entry["model"] for entry in policy["rateCards"]
                 if entry["billingBasis"] == "published_reference_usd"}
        bounds = [policy["referenceCostCeilingUsd"], policy["latencyTargetMs"]]
        classifier = policy.get("classifier")
        if classifier is not None:
            if not isinstance(classifier, dict):
                raise ValueError
            timeout = classifier.get("timeoutMs")
            if timeout is not None and (type(timeout) is not int or not 50 <= timeout <= 10_000):
                raise ValueError
            for flag in ("allowUnknownScope", "allowSensitiveScope", "strict"):
                if flag in classifier and type(classifier[flag]) is not bool:
                    raise ValueError
            rate_card = classifier.get("rateCard")
            if rate_card is not None:
                if (not isinstance(rate_card, dict)
                        or rate_card.get("billingBasis") != "published_reference_usd"
                        or not all(type(rate_card.get(k)) in (int, float) and math.isfinite(rate_card[k]) and rate_card[k] >= 0
                                   for k in ("input", "output", "cacheRead", "cacheWrite"))):
                    raise ValueError
        if (len(models) == 2 and set(models) == expected and
                cards == {f"{provider}/{model}" for provider, model, _ in expected}
                and all(type(value) in (int, float) and math.isfinite(value) and value > 0 for value in bounds)
                and policy.get("taskCostCeilingUsd") is None and policy.get("latencyBaselines")):
            return policy
    except (KeyError, TypeError):
        pass
    raise ValueError("Benchmark policy requires the two fixed providers, reference rates, and explicit budget and latency bounds.")


def read_manifest(path):
    manifest = json.loads(path.read_text())
    if not isinstance(manifest, dict) or not isinstance(manifest.get("repository"), dict) or not manifest.get("tests"):
        raise ValueError("Supply a repository-mode manifest with named native tests for every task.")
    workdir = manifest.get("workdir")
    if workdir is not None:
        if (not isinstance(workdir, str) or not workdir.startswith("/") or workdir == "/"
                or "//" in workdir or "/../" in f"{workdir}/" or workdir.endswith("/..")
                or any(workdir == prefix or workdir.startswith(f"{prefix}/") for prefix in BLOCKED_WORKDIR_PREFIXES)):
            raise ValueError("Manifest workdir must be a safe absolute repository path.")
    if type(manifest.get("maxTurns")) is not int or not 1 <= manifest["maxTurns"] <= 128:
        raise ValueError("Set an explicit benchmark turn limit between 1 and 128.")
    if type(manifest.get("deadlineMs")) is not int or not 1 <= manifest["deadlineMs"] <= 1_800_000:
        raise ValueError("Set an explicit benchmark deadline of at most 30 minutes.")
    return manifest


def normalize_task_config(config_path, manifest):
    config = TaskConfig.model_validate_toml(config_path.read_text())
    if config.steps or config.verifier.environment is not None:
        raise ValueError("Benchmark preparation supports single-step tasks with a shared verifier environment.")
    if config.environment.os.value != "linux" or config.environment.mcp_servers:
        raise ValueError("Benchmark preparation requires a Linux task without MCP servers.")
    if manifest.get("workdir"):
        config.environment.workdir = manifest["workdir"]
    config.environment.network_mode = NetworkMode.NO_NETWORK
    config.environment.allowed_hosts = None
    config.agent.user = "root"
    config.agent.network_mode = NetworkMode.NO_NETWORK
    config.agent.allowed_hosts = None
    config.verifier.network_mode = NetworkMode.NO_NETWORK
    config.verifier.allowed_hosts = None
    if config.agent.timeout_sec is None:
        config.agent.timeout_sec = manifest["deadlineMs"] / 1000 + 30
    elif config.agent.timeout_sec < manifest["deadlineMs"] / 1000:
        raise ValueError("The manifest deadline must fit within Harbor's task agent timeout.")
    return config.model_dump_toml()


def code_revision_snapshot(root: Path | None = None) -> dict:
    """Record recoverable Git HEAD/dirty status and SHA-256 hashes of harness runtime files."""
    repo = (root or ROOT).resolve()
    git_head = "unavailable"
    git_dirty: bool | None = None
    try:
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, capture_output=True, text=True, timeout=5)
        if head.returncode == 0 and head.stdout.strip():
            git_head = head.stdout.strip()
        dirty = subprocess.run(["git", "status", "--porcelain"], cwd=repo, capture_output=True, text=True, timeout=5)
        if dirty.returncode == 0:
            git_dirty = bool(dirty.stdout.strip())
    except (OSError, subprocess.SubprocessError):
        pass

    tracked = [
        repo / "benchmark_config.py",
        repo / "benchmark_results.py",
        repo / "harbor_adapter.py",
        repo / "harbor_credentials.py",
        repo / "scripts/harbor-benchmark.py",
        *sorted((repo / "src").glob("*.ts")),
    ]
    files = {}
    summary_hash = sha256()
    for path in tracked:
        if path.is_file():
            rel = path.relative_to(repo).as_posix()
            digest = sha256(path.read_bytes()).hexdigest()
            files[rel] = digest
            summary_hash.update(f"{rel}:{digest}\n".encode("utf-8"))
    return {
        "gitHead": git_head,
        "gitDirty": git_dirty,
        "runtimeSha256": summary_hash.hexdigest() if files else "unavailable",
        "files": files,
    }
