"""Pinned Harbor adapter for offline reference and coding preparation."""

from importlib.metadata import version
from pathlib import Path
from shutil import which
from shlex import quote

from harbor.agents.agent_auth_resolution import ResolvedModelConnection
from harbor.agents.installed.pi import Pi, PiOptions
from harbor.environments.docker.docker import DockerEnvironment
from harbor.models.task.config import NetworkMode
from pydantic import StrictBool

from harbor_credentials import upload_auth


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


class RoutedHarnessPi(Pi):
    """Reuse Pi's native Harbor runner with a staged, no-network installation."""

    options_model = RoutedHarnessPiOptions

    def __init__(self, *args, version=PI_VERSION, skip_install=True, credential_file=None, hosted_practice=False, **kwargs):
        if version != PI_VERSION or not skip_install:
            raise ValueError("The offline smoke requires Pi 1.8.0 and skip_install=true")
        self.coding = kwargs.get("model_name") == CODING_MODEL
        self.hosted = hosted_practice is True
        if type(hosted_practice) is not bool or (self.hosted and (not self.coding or not credential_file)):
            raise ValueError("Hosted practice requires routed-harness/coding and an explicit private credential file.")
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
            "ROUTED_HARNESS_ENGINE": "weighted",
            "ROUTED_HARNESS_TRACE": f"{ARTIFACTS}/trace.jsonl",
            "ROUTED_HARNESS_LEDGER_DIR": f"{ARTIFACTS}/ledger",
        }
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
        super().__init__(*args, version=version, skip_install=skip_install, **kwargs)

    @property
    def model_connection(self):
        if self.coding:
            # The virtual model needs no Harbor/LiteLLM endpoint or exported provider key.
            return ResolvedModelConnection(provider="routed-harness", model_id="coding", env=self._extra_env)
        return super().model_connection

    async def configure(self, environment):
        await super().configure(environment)
        if version("harbor") != HARBOR_VERSION:
            raise RuntimeError("The smoke adapter requires Harbor 0.28.0")
        if self.coding:
            if (not isinstance(environment, DockerEnvironment)
                or environment.network_policy.network_mode != NetworkMode.NO_NETWORK
                or environment.environment_dir.resolve() != (CODING / "environment").resolve()):
                raise ValueError("Coding preparation requires the repository-owned no-network Docker task.")
        node = which("node")
        if node is None:
            raise RuntimeError("Install Node and run npm ci in the checkout")
        await self.exec_as_agent(
            environment,
            command=f"mkdir -p {STAGE}/bin {STAGE}/agent {ARTIFACTS}/ledger {STAGE}/tests/fixtures ~/.nvm",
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
            target = f"{STAGE}/agent/{name}" if name == "settings.json" else f"{STAGE}/{name}"
            await environment.upload_file(source, target)
        await self.exec_as_agent(
            environment,
            command=(
                f"ln -s {STAGE}/node_modules/.bin/pi {STAGE}/bin/pi && "
                f"printf '%s\\n' 'export PATH={STAGE}/bin:\"$PATH\"' > ~/.nvm/nvm.sh && "
                f'. ~/.nvm/nvm.sh && test "$(pi --version)" = {PI_VERSION}'
            ),
        )

        if self.coding:
            await environment.upload_file(CODING / (HOSTED_FILES["manifest.json"] if self.hosted else "manifest.json"),
                                          f"{STAGE}/manifest.json")
            if not self.hosted:
                await environment.upload_file(ROOT / "tests/fixtures/coding-provider.ts", f"{STAGE}/tests/fixtures/coding-provider.ts")
            # The cached Ubuntu smoke image lacks Bubblewrap and libcap. Stage the matching
            # x86-64 host runtime into the disposable container without package downloads.
            bwrap = which("bwrap")
            libcap = Path("/usr/lib/x86_64-linux-gnu/libcap.so.2")
            if bwrap is None or not libcap.is_file():
                raise RuntimeError("The offline Docker smoke requires x86-64 Linux Bubblewrap and libcap.")
            await environment.upload_file(Path(bwrap).resolve(), f"{STAGE}/bin/bwrap")
            await environment.upload_file(libcap.resolve(), f"{STAGE}/libcap.so.2")
            await self.exec_as_root(environment, command=(
                f"test -e /usr/bin/bwrap || install -m 0755 {STAGE}/bin/bwrap /usr/bin/bwrap; "
                f"test -e /usr/lib/x86_64-linux-gnu/libcap.so.2 || "
                f"install -m 0644 {STAGE}/libcap.so.2 /usr/lib/x86_64-linux-gnu/libcap.so.2; "
                'test "$(/usr/bin/bwrap --version)" = "bubblewrap 0.11.1" && '
                "awk '/^CapEff:/ { cap=($2 == \"0000000080000000\") } "
                "/^NoNewPrivs:/ { nnp=($2 == 1) } /^Seccomp:/ { sec=($2 == 2) } "
                "END { exit !(cap && nnp && sec) }' /proc/self/status"
            ))

    def build_cli_flags(self):
        return " ".join(filter(None, [
            super().build_cli_flags(),
            f"--agent-dir {self.agent_dir} --no-extensions --no-skills "
            "--no-prompt-templates --no-context-files --no-themes",
            "--tools task_read,task_edit,task_test --no-approve --no-mcp" if self.coding else "--tools read",
            "--offline" if self.coding and not self.hosted else "",
            f"--extension {STAGE}/src/index.ts",
            f"--extension {STAGE}/fixture.ts" if not self.hosted else "",
        ]))

    async def run(self, instruction, environment, context):
        if instruction.strip() != (self.fixture / "instruction.md").read_text().strip():
            raise ValueError("This adapter is limited to the repository-owned practice instructions.")
        if not self.coding:
            await super().run(instruction.strip(), environment, context)
            return
        network = environment.network_policy
        if self.hosted:
            if network.network_mode != NetworkMode.ALLOWLIST or set(network.allowed_hosts) != HOSTED_HOSTS:
                raise ValueError("Hosted practice requires the exact two-provider agent-phase allowlist.")
        elif network.network_mode != NetworkMode.NO_NETWORK:
            raise ValueError("Synthetic coding practice requires no network.")
        auth = f"{AUTH_DIR}/auth.json"
        await self.exec_as_root(environment, command=(
            f'test "$(stat -f -c %T /dev/shm)" = tmpfs && mkdir -m 0700 {AUTH_DIR}'
        ))
        try:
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
