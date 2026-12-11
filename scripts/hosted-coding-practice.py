"""Launch exactly one repository-owned hosted practice trial from a private terminal."""

import getpass
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import warnings

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from harbor_credentials import auth_document, read_private_auth


def main():
    if not sys.stdin.isatty():
        raise ValueError("Run this command from a private interactive terminal.")
    harbor = ROOT / ".venv/bin/harbor"
    if not harbor.is_file() or not (ROOT / "node_modules").is_dir():
        raise ValueError("Install the locked Pi dependencies and Harbor 0.28.0 first.")
    if subprocess.check_output(["stat", "-f", "-c", "%T", "/dev/shm"], text=True).strip() != "tmpfs":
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
    with tempfile.TemporaryDirectory(prefix="routed-practice-auth-", dir="/dev/shm") as directory:
        private_auth = Path(directory) / "auth.json"
        fd = os.open(private_auth, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump({"google": {"type": "api_key", "key": key},
                       "openai-codex": existing.get("openai-codex")}, file)
        auth_document(private_auth)
        jobs = tempfile.mkdtemp(prefix="routed-harbor-hosted.")
        print(f"Hosted practice artifacts: {jobs}", flush=True)
        status = subprocess.run([
            str(harbor), "run", "--path", "harbor_coding_smoke",
            "--agent", "harbor_adapter:RoutedHarnessPi", "--model", "routed-harness/coding",
            "--ak", "hosted_practice=true", "--ak", f"credential_file={private_auth}",
            "--allow-agent-host", "chatgpt.com", "--allow-agent-host", "generativelanguage.googleapis.com",
            "--skip-credential-checks", "--n-concurrent", "1", "--jobs-dir", jobs,
        ], cwd=ROOT, env={"HOME": str(Path.home()), "PATH": os.environ["PATH"],
                          "PYTHONPATH": str(ROOT), "LITELLM_LOCAL_MODEL_COST_MAP": "True"},
            stdin=subprocess.DEVNULL).returncode
    if status:
        return status
    rewards = list(Path(jobs).glob("*/*/verifier/reward.txt"))
    if len(rewards) != 1 or rewards[0].read_text().strip() != "1":
        raise ValueError(f"Harbor did not verify task success. Inspect the trial in {jobs}.")
    trial = rewards[0].parents[1]
    if not (trial / "agent/trajectory.json").is_file():
        raise ValueError(f"The Pi trajectory was not exported. Inspect the trial in {jobs}.")
    return subprocess.run([
        "node", str(ROOT / "harbor_coding_smoke/tests/verify.cjs"),
        str(trial / "artifacts/logs/artifacts/routed-harness"), str(trial / "agent/pi.txt"), "hosted",
    ], cwd=ROOT, stdin=subprocess.DEVNULL).returncode


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ValueError as error:
        raise SystemExit(str(error)) from None
