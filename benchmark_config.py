"""Trusted operator configuration for the three confined Harbor benchmark modes."""

import json
import math
import re
from pathlib import Path

import yaml
from harbor.models.task.config import NetworkMode, TaskConfig


ROOT = Path(__file__).resolve().parent
PROFILE = ROOT / "harbor_coding_smoke/environment/seccomp.json"
MODES = ("A", "B", "Best")
TASK_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
PROVIDER_HOSTS = ("chatgpt.com", "generativelanguage.googleapis.com")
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
