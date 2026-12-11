"""Launch exactly one repository-owned hosted practice trial from a private terminal."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from harbor_credentials import staged_private_auth


def main():
    harbor = ROOT / ".venv/bin/harbor"
    if not harbor.is_file() or not (ROOT / "node_modules").is_dir():
        raise ValueError("Install the locked Pi dependencies and Harbor 0.28.0 first.")
    with staged_private_auth(root=ROOT, prefix="routed-practice-auth-") as private_auth:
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
