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
_LITERAL = re.compile(r"[A-Za-z0-9_.=+/-]+")
SYNTHETIC_PREFIX = "routed_harbor_fake_"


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


def auth_document(source: Path | None) -> dict:
    if source is None:
        return {
            "google": {"type": "api_key", "key": SYNTHETIC_PREFIX + "google"},
            "openai-codex": {
                "type": "oauth",
                "access": SYNTHETIC_PREFIX + "access",
                "refresh": SYNTHETIC_PREFIX + "refresh",
                "accountId": SYNTHETIC_PREFIX + "account",
                "expires": int(time.time() * 1000) + 3_600_000,
            },
        }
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
        if type(expires) is not int or expires <= time.time() * 1000 + 120_000:
            raise ValueError
        return {
            "google": {"type": "api_key", "key": google["key"]},
            "openai-codex": {key: codex[key] for key in ("type", "access", "refresh", "accountId", "expires")},
        }
    except (OSError, KeyError, ValueError, TypeError):
        raise ValueError(_AUTH_ERROR) from None


@contextmanager
def staged_private_auth(credential_file: Path | None = None, *, root: Path | None = None, prefix: str = "routed-auth-"):
    if credential_file is not None:
        resolved = credential_file.resolve()
        if root is not None and resolved.is_relative_to(root.resolve()):
            raise ValueError("Supply a private credential file outside the checkout.")
        auth_document(resolved)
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
    with tempfile.TemporaryDirectory(prefix=prefix, dir="/dev/shm") as directory:
        private_auth = Path(directory) / "auth.json"
        fd = os.open(private_auth, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump({"google": {"type": "api_key", "key": key},
                       "openai-codex": existing.get("openai-codex")}, file)
        auth_document(private_auth)
        yield private_auth


async def upload_auth(environment, source: Path | None, target: str):
    # Docker receives the file via its upload channel, never argv, env, or command output.
    if check_output(["stat", "-f", "-c", "%T", "/dev/shm"], text=True).strip() != "tmpfs":
        raise RuntimeError("Credential staging requires host tmpfs.")
    with tempfile.TemporaryDirectory(prefix="routed-auth-", dir="/dev/shm") as temp:
        path = Path(temp) / "auth.json"
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(auth_document(source), file)
        await environment.upload_file(path, target)
