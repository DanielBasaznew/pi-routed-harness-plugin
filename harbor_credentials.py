"""Private, two-provider Pi auth provisioning for offline Harbor preparation."""

import json
import os
import re
import stat
import tempfile
import time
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
