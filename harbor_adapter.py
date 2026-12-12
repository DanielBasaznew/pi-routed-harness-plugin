"""Pinned Harbor adapter for offline reference and coding preparation."""

import os
from importlib.metadata import version
from pathlib import Path
from shutil import copyfile, which
from shlex import quote
from tempfile import TemporaryDirectory
from typing import Literal

from harbor.agents.agent_auth_resolution import ResolvedModelConnection
from harbor.agents.installed.pi import Pi, PiOptions
from harbor.environments.docker.docker import DockerEnvironment
from harbor.models.task.config import NetworkMode
from pydantic import StrictBool

from harbor_credentials import upload_auth
from benchmark_config import CLASSIFIER_HOSTS, ENGINES, MODES, TASK_ID, allowed_hosts, read_manifest, read_policy, settings_for_policy, validate_overlay


ROOT = Path(__file__).resolve().parent
SMOKE = ROOT / "harbor_smoke"
CODING = ROOT / "harbor_coding_smoke"
AUTH_DIR = "/dev/shm/routed-harness-agent"
CODING_MODEL = "routed-harness/coding"
HOSTED_FILES = {"policy.json": "hosted-policy.json", "manifest.json": "hosted-manifest.json"}
HOSTED_HOSTS = {"chatgpt.com", "generativelanguage.googleapis.com"}
STAGE = "/installed-agent/routed-harness"
ARTIFACTS = "/logs/artifacts/routed-harness"
MODEL = "routed-harness/auto"
HARBOR_VERSION = "0.28.0"
PI_VERSION = "1.8.0"


class RoutedHarnessPiOptions(PiOptions):
    hosted_practice: StrictBool = False
    credential_file: str | None = None
    benchmark_mode: Literal["A", "B", "Best"] | None = None
    benchmark_manifests: str | None = None
    benchmark_policy: str | None = None
    engine: Literal["rules", "weighted", "jev"] = "weighted"
    classifier_provider: Literal["opencode", "typesafe", "openrouter"] | None = None


class RoutedHarnessPi(Pi):
    """Reuse Pi's native Harbor runner with a staged, no-network installation."""

    options_model = RoutedHarnessPiOptions

    def __init__(self, *args, version=PI_VERSION, skip_install=True, credential_file=None, hosted_practice=False,
                 benchmark_mode=None, benchmark_manifests=None, benchmark_policy=None,
                 engine="weighted", classifier_provider=None, **kwargs):
        if version != PI_VERSION or not skip_install:
            raise ValueError("The offline smoke requires Pi 1.8.0 and skip_install=true")
        if engine not in ENGINES:
            raise ValueError("Select routing engine rules, weighted, or jev.")
        if classifier_provider is not None:
            if classifier_provider not in CLASSIFIER_HOSTS:
                raise ValueError("Unsupported classifier provider.")
            if engine != "jev":
                raise ValueError("A classifier provider can only be set with engine=jev.")
        self.engine = engine
        self.classifier_provider = classifier_provider
        self.coding = kwargs.get("model_name") == CODING_MODEL
        self.benchmark = benchmark_mode
        self.hosted = hosted_practice is True or self.benchmark is not None
        if self.benchmark is not None and (self.benchmark not in MODES or hosted_practice
                                          or not benchmark_manifests or not benchmark_policy):
            raise ValueError("Select A, B or Best with benchmark manifests and a benchmark policy.")
        if self.benchmark is None and (benchmark_manifests or benchmark_policy):
            raise ValueError("Benchmark files require a benchmark mode.")
        self.benchmark_manifests = Path(benchmark_manifests).resolve() if benchmark_manifests else None
        self.benchmark_policy = Path(benchmark_policy).resolve() if benchmark_policy else None
        if type(hosted_practice) is not bool or (self.hosted and (not self.coding or not credential_file)):
            raise ValueError("Hosted coding requires routed-harness/coding and an explicit private credential file.")
        self.fixture = CODING if self.coding else SMOKE
        self.agent_dir = AUTH_DIR if self.coding else f"{STAGE}/agent"
        self.credential_file = Path(credential_file) if credential_file else None
        if kwargs.get("model_name") not in (MODEL, CODING_MODEL) or kwargs.get("mcp_servers"):
            raise ValueError("Use the reference or coding virtual model with MCP disabled.")
        if self.credential_file is not None:
            if not self.coding or self.credential_file.resolve().is_relative_to(ROOT):
                raise ValueError("Supply a credential file outside the checkout for coding mode.")
        if kwargs.get("base_url") or kwargs.get("model_api"):
            raise ValueError("The smoke does not accept a hosted endpoint")
        kwargs["extra_env"] = {
            "ROUTED_HARNESS_MODE": "active",
            "ROUTED_HARNESS_REFERENCE_PROBE": "1",
            "ROUTED_HARNESS_SCOPE": "public-readme",
            "ROUTED_HARNESS_ENGINE": self.engine,
            "ROUTED_HARNESS_TRACE": f"{ARTIFACTS}/trace.jsonl",
            "ROUTED_HARNESS_LEDGER_DIR": f"{ARTIFACTS}/ledger",
        }
        if self.classifier_provider is not None:
            kwargs["extra_env"]["ROUTED_HARNESS_JEV_PROVIDER"] = self.classifier_provider
        if self.benchmark_policy and self.engine == "jev":
            cls_cfg = read_policy(self.benchmark_policy).get("classifier") or {}
            if self.classifier_provider and cls_cfg.get("provider") and cls_cfg["provider"] != self.classifier_provider:
                raise ValueError("Classifier provider must match policy.classifier.provider.")
            if isinstance(cls_cfg.get("id"), str) and cls_cfg["id"]:
                kwargs["extra_env"]["ROUTED_HARNESS_JEV_MODEL"] = cls_cfg["id"]
        if self.coding:
            kwargs["extra_env"].update({
                "ROUTED_HARNESS_MODE": "coding",
                "ROUTED_HARNESS_REFERENCE_PROBE": "0",
                "ROUTED_HARNESS_HARBOR": "1",
                "ROUTED_HARNESS_TASK_MANIFEST": f"{STAGE}/manifest.json",
            })
            kwargs["extra_env"].pop("ROUTED_HARNESS_SCOPE")
            if self.hosted:
                kwargs["extra_env"]["ROUTED_HARNESS_HOSTED_CODING"] = "1"
            if self.benchmark is not None:
                kwargs["extra_env"].update({
                    "ROUTED_HARNESS_BENCHMARK_MODE": self.benchmark,
                    "ROUTED_HARNESS_POLICY": f"{STAGE}/policy.json",
                    "BASH_ENV": "/dev/null", "ENV": "/dev/null", "NODE_OPTIONS": "", "NODE_PATH": "",
                    "LD_PRELOAD": "", "LD_LIBRARY_PATH": "",
                })
        super().__init__(*args, version=version, skip_install=skip_install, **kwargs)

    @property
    def model_connection(self):
        if self.coding:
            # The virtual model needs no Harbor/LiteLLM endpoint or exported provider key.
            return ResolvedModelConnection(provider="routed-harness", model_id="coding", env=self._extra_env)
        return super().model_connection

    async def _upload_readable_file(self, environment, source: Path, target: str):
        resolved = source.resolve()
        if (resolved.stat().st_mode & 0o444) == 0o444:
            await environment.upload_file(source, target)
            return
        # docker compose cp preserves host UID/mode; under cap_drop ALL (no CAP_DAC_OVERRIDE),
        # 0600 files owned by UID 1000 fail with EACCES even when the container runs as root.
        with TemporaryDirectory(prefix="routed-stage-") as temp:
            staged = Path(temp) / resolved.name
            copyfile(resolved, staged)
            os.chmod(staged, 0o644)
            await environment.upload_file(staged, target)

    async def configure(self, environment):
        await super().configure(environment)
        if version("harbor") != HARBOR_VERSION:
            raise RuntimeError("The smoke adapter requires Harbor 0.28.0")
        if self.coding:
            if (not isinstance(environment, DockerEnvironment)
                or environment.network_policy.network_mode != NetworkMode.NO_NETWORK
                or (self.benchmark is None and environment.environment_dir.resolve() != (CODING / "environment").resolve())):
                raise ValueError("Coding preparation requires a supported no-network Docker task.")
        benchmark_manifest = None
        if self.benchmark is not None:
            validate_overlay(environment)
            if any(mount["target"] not in {"/logs/agent", "/logs/verifier", "/logs/artifacts"}
                   for mount in environment._mounts):
                raise ValueError("Benchmark permits only Harbor's standard log mounts.")
            task = environment.environment_dir.parent.name
            if not TASK_ID.fullmatch(task):
                raise ValueError("Unexpected staged benchmark task ID.")
            benchmark_manifest = self.benchmark_manifests / f"{task}.json"
            read_manifest(benchmark_manifest)
            read_policy(self.benchmark_policy)
            await self.exec_as_agent(environment, command=(
                'case "$(pwd -P)" in /|/tests|/tests/*|/logs|/logs/*|/installed-agent|/installed-agent/*|'
                '/dev|/dev/*|/proc|/proc/*|/sys|/sys/*|/tmp|/tmp/*|/run|/run/*|/root|/root/*|'
                '/etc|/etc/*|/solution|/solution/*) exit 1;; esac'
            ))
        node = which("node")
        if node is None:
            raise RuntimeError("Install Node and run npm ci in the checkout")
        await self.exec_as_agent(
            environment,
            command=f"mkdir -p {STAGE}/bin {STAGE}/bwrap-runtime {STAGE}/agent {ARTIFACTS}/ledger {STAGE}/tests/fixtures ~/.nvm",
        )
        await environment.upload_file(Path(node).resolve(), f"{STAGE}/bin/node")
        await environment.upload_dir(ROOT / "node_modules", f"{STAGE}/node_modules")
        await environment.upload_dir(ROOT / "src", f"{STAGE}/src")
        for name in ("policy.json", "fixture.ts", "settings.json"):
            if self.hosted and name == "fixture.ts":
                continue
            source = SMOKE / name if name == "settings.json" else self.fixture / (
                HOSTED_FILES.get(name, name) if self.hosted else name
            )
            if name == "policy.json" and self.benchmark is not None:
                source = self.benchmark_policy
            if name == "settings.json" and self.benchmark is not None:
                source = settings_for_policy(read_policy(self.benchmark_policy), SMOKE / "settings.json",
                                             ROOT / "benchmark-practice-settings.json")
            target = f"{STAGE}/agent/{name}" if name == "settings.json" else f"{STAGE}/{name}"
            await self._upload_readable_file(environment, source, target)
        await self.exec_as_agent(
            environment,
            command=(
                f"ln -s {STAGE}/node_modules/.bin/pi {STAGE}/bin/pi && "
                f"printf '%s\\n' 'export PATH={STAGE}/bin:\"$PATH\"' > ~/.nvm/nvm.sh && "
                f'. ~/.nvm/nvm.sh && test "$(pi --version)" = {PI_VERSION}'
            ),
        )

        if self.coding:
            await self._upload_readable_file(
                environment,
                benchmark_manifest or CODING / (HOSTED_FILES["manifest.json"] if self.hosted else "manifest.json"),
                f"{STAGE}/manifest.json")
            if not self.hosted:
                await environment.upload_file(ROOT / "tests/fixtures/coding-provider.ts", f"{STAGE}/tests/fixtures/coding-provider.ts")
            # The cached Ubuntu smoke image lacks Bubblewrap and libcap. Stage the matching
            # x86-64 host runtime into the disposable container without package downloads.
            bwrap = which("bwrap")
            bwrap_libs = (
                Path("/lib64/ld-linux-x86-64.so.2"),
                Path("/usr/lib/x86_64-linux-gnu/libc.so.6"),
                Path("/usr/lib/x86_64-linux-gnu/libcap.so.2"),
                Path("/usr/lib/x86_64-linux-gnu/libselinux.so.1"),
                Path("/usr/lib/x86_64-linux-gnu/libpcre2-8.so.0"),
            )
            if bwrap is None or not all(path.is_file() for path in bwrap_libs):
                raise RuntimeError("The offline Docker smoke requires x86-64 Linux Bubblewrap and runtime libraries.")
            await environment.upload_file(Path(bwrap).resolve(), f"{STAGE}/bin/bwrap")
            await environment.upload_file(bwrap_libs[2].resolve(), f"{STAGE}/libcap.so.2")
            await environment.upload_file(Path(bwrap).resolve(), f"{STAGE}/bwrap-runtime/bwrap")
            for lib in bwrap_libs:
                await environment.upload_file(lib.resolve(), f"{STAGE}/bwrap-runtime/{lib.name}")
            await self.exec_as_root(environment, command=(
                f"test -e /usr/lib/x86_64-linux-gnu/libcap.so.2 || "
                f"install -m 0644 {STAGE}/libcap.so.2 /usr/lib/x86_64-linux-gnu/libcap.so.2; "
                f"if ! /usr/bin/bwrap --version >/dev/null 2>&1; then "
                f"if {STAGE}/bin/bwrap --version >/dev/null 2>&1; then "
                f"install -m 0755 {STAGE}/bin/bwrap /usr/bin/bwrap; "
                f"else "
                f"printf '#!/bin/sh\\nexec {STAGE}/bwrap-runtime/ld-linux-x86-64.so.2 "
                f"--library-path {STAGE}/bwrap-runtime {STAGE}/bwrap-runtime/bwrap \"$@\"\\n' > /usr/bin/bwrap && "
                f"chmod 0755 /usr/bin/bwrap; "
                f"fi; fi; "
                'test "$(/usr/bin/bwrap --version)" = "bubblewrap 0.11.1" && '
                "awk '/^CapEff:/ { cap=($2 == \"0000000080000000\") } "
                "/^NoNewPrivs:/ { nnp=($2 == 1) } /^Seccomp:/ { sec=($2 == 2) } "
                "END { exit !(cap && nnp && sec) }' /proc/self/status"
            ))
        pi_mode = "coding" if self.coding else "active"
        pi_model = "coding" if self.coding else "auto"
        verify_script = (
            f"test -f {STAGE}/policy.json && test ! -L {STAGE}/policy.json && "
            f"test -s {STAGE}/policy.json && test -r {STAGE}/policy.json"
        )
        if self.coding:
            verify_script += (
                f" && test -f {STAGE}/manifest.json && test ! -L {STAGE}/manifest.json && "
                f"test -s {STAGE}/manifest.json && test -r {STAGE}/manifest.json && "
                f". ~/.nvm/nvm.sh && "
                "NODE_OPTIONS= NODE_PATH= node --experimental-strip-types --input-type=module -e "
                '\'import { readFileSync } from "node:fs"; '
                f'import {{ parsePolicy }} from "{STAGE}/src/policy.ts"; '
                f'import {{ CodingTask }} from "{STAGE}/src/coding-task.ts"; '
                f'const p = parsePolicy(JSON.parse(readFileSync("{STAGE}/policy.json", "utf8"))); '
                'if (!p.config) throw new Error("Staged policy rejected: " + p.error); '
                f'const ct = new CodingTask(process.cwd(), JSON.parse(readFileSync("{STAGE}/manifest.json", "utf8")), true); '
                "ct.close();'"
            )
        verify_script += (
            " && . ~/.nvm/nvm.sh && "
            "(preflight_dir=$(mktemp -d) && trap 'rm -rf \"$preflight_dir\"' EXIT && "
            f"pi_models=$(NODE_OPTIONS= NODE_PATH= ROUTED_HARNESS_MODE={pi_mode} ROUTED_HARNESS_ENGINE={self.engine} "
            'pi --offline --agent-dir "$preflight_dir" '
            "--no-extensions --no-skills --no-prompt-templates --no-context-files --no-themes --no-mcp "
            f"--extension {STAGE}/src/index.ts --list-models) && "
            f"printf '%s\\n' \"$pi_models\" | grep -qE '^routed-harness[[:space:]]+{pi_model}([[:space:]]|$)')"
        )
        await self.exec_as_agent(environment, command=verify_script)

    def build_cli_flags(self):
        return " ".join(filter(None, [
            super().build_cli_flags(),
            f"--agent-dir {self.agent_dir} --no-extensions --no-skills "
            "--no-prompt-templates --no-context-files --no-themes",
            "--tools task_read,task_read_many,task_edit,task_test,task_test_output,task_list,task_search,task_patch,task_delegate --no-approve --no-mcp" if self.coding else "--tools read",
            "--offline" if self.coding and not self.hosted else "",
            f"--extension {STAGE}/src/index.ts",
            f"--extension {STAGE}/fixture.ts" if not self.hosted else "",
        ]))

    async def run(self, instruction, environment, context):
        if self.benchmark is None and instruction.strip() != (self.fixture / "instruction.md").read_text().strip():
            raise ValueError("This adapter is limited to the repository-owned practice instructions.")
        if not self.coding:
            await super().run(instruction.strip(), environment, context)
            return
        network = environment.network_policy
        expected_hosts = set(allowed_hosts(self.engine, self.classifier_provider))
        if self.hosted:
            if network.network_mode != NetworkMode.ALLOWLIST or set(network.allowed_hosts) != expected_hosts:
                raise ValueError("Hosted practice requires the exact configured provider agent-phase allowlist.")
        elif network.network_mode != NetworkMode.NO_NETWORK:
            raise ValueError("Synthetic coding practice requires no network.")
        auth = f"{AUTH_DIR}/auth.json"
        await self.exec_as_root(environment, command=(
            f'test "$(stat -f -c %T /dev/shm)" = tmpfs && mkdir -m 0700 {AUTH_DIR}'
        ))
        try:
            if self.classifier_provider is not None:
                await upload_auth(environment, self.credential_file, auth, classifier_provider=self.classifier_provider)
            else:
                await upload_auth(environment, self.credential_file, auth)
            owner = quote(str(environment.default_user or "root"))
            await self.exec_as_root(environment, command=(
                f"test -f {auth} && test ! -L {auth} && chmod 0600 {auth} && "
                f"install -m 0600 {STAGE}/agent/settings.json {AUTH_DIR}/settings.json && "
                f"chown {owner} {AUTH_DIR} {auth} {AUTH_DIR}/settings.json"
            ))
            await super().run(instruction.strip(), environment, context)
        finally:
            await self.exec_as_root(environment, command=f"rm -rf -- {AUTH_DIR}")
