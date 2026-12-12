"""Private, two-provider Pi auth provisioning for offline Harbor preparation."""

from contextlib import contextmanager
import getpass
import json
import os
import re
import stat
import sys
import tempfile
import time
import warnings
from pathlib import Path
from subprocess import check_output


_AUTH_ERROR = "Provide a private Pi auth file with Google API key and unexpired OpenAI Codex OAuth credentials."
_CLASSIFIER_AUTH_ERROR = "Provide a private Pi auth entry or environment variable for the requested Jev classifier provider."
_LITERAL = re.compile(r"[A-Za-z0-9_.=+/-]+")
SYNTHETIC_PREFIX = "routed_harbor_fake_"
CLASSIFIER_PROVIDERS = {
    "opencode": ("OPENCODE_API_KEY", "Existing OpenCode API key (hidden): "),
    "typesafe": ("TYPESAFE_API_KEY", "Existing TypeSafe API key (hidden): "),
    "openrouter": ("OPENROUTER_API_KEY", "Existing OpenRouter API key (hidden): "),
}


def read_private_auth(source: Path) -> dict:
    try:
        fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as file:
            info = os.fstat(file.fileno())
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600):
                raise ValueError
            data = json.loads(file.read(32_769))
            if info.st_size > 32_768:
                raise ValueError

        if not isinstance(data, dict):
            raise ValueError
        return data
    except (OSError, ValueError, TypeError):
        raise ValueError(_AUTH_ERROR) from None


def _min_validity_ms() -> int:
    try:
        configured = int(os.environ.get("ROUTED_HARNESS_MIN_TOKEN_VALIDITY_MS", ""))
    except ValueError:
        return 120_000
    return min(max(configured, 120_000), 4 * 3_600_000)


def auth_document(source: Path | None, classifier_provider: str | None = None) -> dict:
    if classifier_provider is not None and classifier_provider not in CLASSIFIER_PROVIDERS:
        raise ValueError(_CLASSIFIER_AUTH_ERROR)
    if source is None:
        doc = {
            "google": {"type": "api_key", "key": SYNTHETIC_PREFIX + "google"},
            "openai-codex": {
                "type": "oauth",
                "access": SYNTHETIC_PREFIX + "access",
                "refresh": SYNTHETIC_PREFIX + "refresh",
                "accountId": SYNTHETIC_PREFIX + "account",
                "expires": int(time.time() * 1000) + 3_600_000,
            },
        }
        if classifier_provider is not None:
            doc[classifier_provider] = {"type": "api_key", "key": SYNTHETIC_PREFIX + classifier_provider}
        return doc
    try:
        data = read_private_auth(source)

        google = data["google"]
        codex = data["openai-codex"]
        if google["type"] != "api_key" or codex["type"] != "oauth":
            raise ValueError
        for value in (google["key"], codex["access"], codex["refresh"], codex["accountId"]):
            if not isinstance(value, str) or not _LITERAL.fullmatch(value):
                raise ValueError
        expires = codex["expires"]
        # The Codex refresh endpoint (auth.openai.com) is outside the network allowlist, so the staged token must
        # outlive the whole task. Raise the floor with ROUTED_HARNESS_MIN_TOKEN_VALIDITY_MS for long practice runs.
        if type(expires) is not int or expires <= time.time() * 1000 + _min_validity_ms():
            raise ValueError
        result = {
            "google": {"type": "api_key", "key": google["key"]},
            "openai-codex": {key: codex[key] for key in ("type", "access", "refresh", "accountId", "expires")},
        }
        if classifier_provider is not None:
            entry = data.get(classifier_provider)
            if not isinstance(entry, dict) or entry.get("type") != "api_key":
                raise ValueError(_CLASSIFIER_AUTH_ERROR)
            key = entry.get("key")
            if not isinstance(key, str) or not _LITERAL.fullmatch(key):
                raise ValueError(_CLASSIFIER_AUTH_ERROR)
            result[classifier_provider] = {"type": "api_key", "key": key}
        return result
    except (OSError, KeyError, ValueError, TypeError) as error:
        if str(error) == _CLASSIFIER_AUTH_ERROR:
            raise
        raise ValueError(_AUTH_ERROR) from None


@contextmanager
def staged_private_auth(credential_file: Path | None = None, *, root: Path | None = None,
                        prefix: str = "routed-auth-", classifier_provider: str | None = None):
    if classifier_provider is not None and classifier_provider not in CLASSIFIER_PROVIDERS:
        raise ValueError(_CLASSIFIER_AUTH_ERROR)
    if credential_file is not None:
        resolved = credential_file.resolve()
        if root is not None and resolved.is_relative_to(root.resolve()):
            raise ValueError("Supply a private credential file outside the checkout.")
        auth_document(resolved, classifier_provider=classifier_provider)
        yield resolved
        return
    if not sys.stdin.isatty():
        raise ValueError("Run this command from a private interactive terminal.")
    if check_output(["stat", "-f", "-c", "%T", "/dev/shm"], text=True).strip() != "tmpfs":
        raise ValueError("Private credential staging requires /dev/shm on tmpfs.")
    pi_dir = Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi/agent")
    existing = read_private_auth(pi_dir / "auth.json")
    google = existing.get("google") or {}
    key = os.environ.get("GEMINI_API_KEY")
    if not key and google.get("type") == "api_key":
        literal = google.get("key")
        if isinstance(literal, str) and not literal.startswith(("!", "$")):
            key = literal
    if not key:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            try:
                key = getpass.getpass("Existing Gemini API key (hidden): ")
            except getpass.GetPassWarning:
                raise ValueError("A private terminal is required for hidden credential entry.") from None
    classifier_entry = None
    if classifier_provider is not None:
        env_var, prompt_text = CLASSIFIER_PROVIDERS[classifier_provider]
        classifier_key = os.environ.get(env_var)
        existing_cls = existing.get(classifier_provider) or {}
        if not classifier_key and existing_cls.get("type") == "api_key":
            literal = existing_cls.get("key")
            if isinstance(literal, str) and not literal.startswith(("!", "$")):
                classifier_key = literal
        if not classifier_key:
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                try:
                    classifier_key = getpass.getpass(prompt_text)
                except getpass.GetPassWarning:
                    raise ValueError("A private terminal is required for hidden credential entry.") from None
        classifier_entry = {"type": "api_key", "key": classifier_key}
    with tempfile.TemporaryDirectory(prefix=prefix, dir="/dev/shm") as directory:
        private_auth = Path(directory) / "auth.json"
        fd = os.open(private_auth, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            payload = {"google": {"type": "api_key", "key": key},
                       "openai-codex": existing.get("openai-codex")}
            if classifier_provider is not None and classifier_entry is not None:
                payload[classifier_provider] = classifier_entry
            json.dump(payload, file)
        auth_document(private_auth, classifier_provider=classifier_provider)
        yield private_auth


async def upload_auth(environment, source: Path | None, target: str, classifier_provider: str | None = None):
    # Docker receives the file via its upload channel, never argv, env, or command output.
    if check_output(["stat", "-f", "-c", "%T", "/dev/shm"], text=True).strip() != "tmpfs":
        raise RuntimeError("Credential staging requires host tmpfs.")
    with tempfile.TemporaryDirectory(prefix="routed-auth-", dir="/dev/shm") as temp:
        path = Path(temp) / "auth.json"
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(auth_document(source, classifier_provider=classifier_provider), file)
        await environment.upload_file(path, target)
