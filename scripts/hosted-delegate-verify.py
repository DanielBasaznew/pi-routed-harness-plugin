"""Verify minimal hosted fresh-context /delegate execution in an isolated container."""

import argparse
import json
import os
from pathlib import Path
from shutil import which
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from benchmark_config import read_policy
from harbor_credentials import auth_document, staged_private_auth


DEFAULT_POLICY = ROOT / "benchmark-tuning-policy.json"


def verification_command_spec(policy_path: Path, out_dir: Path | None = None) -> dict:
    """Return the validated non-secret dry-run summary for hosted /delegate verification."""
    policy = read_policy(policy_path)
    return {
        "policy": str(policy_path),
        "referenceCostCeilingUsd": policy["referenceCostCeilingUsd"],
        "latencyTargetMs": policy["latencyTargetMs"],
        "parent": "openai-codex/gpt-6.2-sol",
        "intendedChild": "google/gemini-3.5-flash-lite",
        "outDir": str(out_dir) if out_dir else None,
        "hosted": False,
    }


def run_in_container(auth_path: Path, policy_path: Path, out_dir: Path) -> int:
    """Execute one GPT-6.2 Sol parent + one /delegate Gemini child call inside Docker."""
    node_bin = which("node")
    if not node_bin or not (ROOT / "node_modules").is_dir():
        raise ValueError("Install Node and run npm ci in the checkout first.")
    node_real = str(Path(node_bin).resolve())
    auth_payload = json.dumps(auth_document(auth_path))

    rpc_driver = r"""
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const readline = require("node:readline");

async function main() {
  const { delegateParentTask } = await import("/work/src/probe-task.ts");
  const childSpec = {
    reason: "minimal fresh-context verification",
    instructions: "Reply with the first heading in README.md in one short sentence.",
    context: "",
    files: [{ path: "README.md", content: "# TRP2 Week 1: The Routed Harness" }],
    maxOutputTokens: 256,
    timeoutMs: 15000,
  };

  const pi = spawn("node", [
    "/work/node_modules/.bin/pi", "--agent-dir", "/tmp/pi-agent",
    "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files",
    "--no-themes", "--no-mcp", "--extension", "/work/src/index.ts",
    "--model", "routed-harness/auto", "--thinking", "low",
    "--tools", "read", "--no-session", "--mode", "rpc",
  ], { stdio: ["pipe", "pipe", "pipe"] });

  let stderr = "";
  pi.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });

  const events = [];
  const waiters = [];
  const rl = readline.createInterface({ input: pi.stdout, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; }
    events.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(msg)) {
        const w = waiters.splice(i, 1)[0];
        clearTimeout(w.timer);
        w.resolve(msg);
      }
    }
  });

  function waitFor(pred, label, ms = 45000) {
    const existing = events.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const entry = {
        pred,
        resolve,
        timer: setTimeout(() => {
          const idx = waiters.indexOf(entry);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for ${label}. stderr=${stderr}`));
        }, ms),
      };
      waiters.push(entry);
    });
  }

  pi.stdin.write(JSON.stringify({ id: "parent", type: "prompt", message: delegateParentTask }) + "\n");
  const parentResp = await waitFor((m) => m.type === "response" && m.id === "parent", "parent prompt response");
  assert.equal(parentResp.success, true, `Parent prompt failed: ${JSON.stringify(parentResp)}`);
  await waitFor((m) => m.type === "agent_end", "parent agent_end");
  pi.stdin.write(JSON.stringify({ id: "state", type: "get_state" }) + "\n");
  const stateResp = await waitFor((m) => m.type === "response" && m.id === "state", "idle get_state");
  assert.equal(stateResp.data.isStreaming, false);

  pi.stdin.write(JSON.stringify({ id: "child", type: "prompt", message: `/delegate ${JSON.stringify(childSpec)}` }) + "\n");
  const childResp = await waitFor((m) => m.type === "response" && m.id === "child", "child delegate response");
  assert.equal(childResp.success, true, `Delegate command failed: ${JSON.stringify(childResp)}`);
  pi.stdin.end();

  const exitCode = await new Promise((resolve) => pi.on("close", resolve));
  assert.equal(exitCode, 0, `Pi RPC exited with ${exitCode}: ${stderr}`);

  const rawTrace = fs.readFileSync("/evidence/trace.jsonl", "utf8");
  const trace = rawTrace.trim().split("\n").map((l) => JSON.parse(l));
  const calls = trace.filter((e) => e.type === "call");
  assert.ok(calls.length >= 1 && calls.length <= 2, `Expected 1-2 parent calls, got ${calls.length}`);
  assert.ok(calls.every((c) => c.dispatched.provider === "openai-codex" && c.dispatched.id === "gpt-6.2-sol"));
  if (calls.length === 2) {
    assert.ok(calls[1].policy.rules.includes("unknown_scope_sensitive_floor"));
    assert.ok(calls[1].policy.rules.includes("hold_frontier_until_recovery"));
    assert.equal(calls[1].policy.evidence.scope, "unknown");
  }
  const receipt = trace.find((e) => e.type === "task_receipt");
  assert.equal(receipt.accountingComplete, true);

  const subtask = trace.find((e) => e.type === "subtask");
  assert.ok(subtask, "Expected subtask trace event");
  assert.equal(subtask.status, "completed");
  assert.deepEqual(subtask.fresh, {
    parentMessagesCopied: 0, userMessages: 1, snapshots: 1, tools: [], maxOutputTokens: 256, timeoutMs: 15000,
  });
  assert.equal(subtask.selected.model.provider, "google");
  assert.equal(subtask.selected.model.id, "gemini-3.5-flash-lite");
  assert.equal(subtask.policy.dispatchReady, true);
  assert.equal(subtask.policy.rules.includes("provider_history_incompatible"), false);
  assert.equal(subtask.policy.evidence.scope, "ordinary");
  assert.equal(
    subtask.policy.evidence.preDispatch.find((p) => p.model === "google/gemini-3.5-flash-lite")?.compatibility?.compatible,
    true,
  );
  assert.equal(subtask.reservedUsd > 0, true);
  assert.equal(subtask.budgetAfter.reservedUsd, 0);
  assert.equal(subtask.budgetAfter.unknownCalls, 0);
  assert.equal(subtask.budgetAfter.pendingCalls, 0);
  assert.equal(subtask.budgetAfter.journalFailed, false);
  assert.equal(subtask.reconciliation.source, "published_reference_estimate");
  assert.ok(subtask.reconciliation.costUsd > 0);
  assert.ok(subtask.usage.totalTokens > 0);
  assert.ok(Math.abs(subtask.budgetAfter.referenceEstimatedUsd - (subtask.budgetBefore.referenceEstimatedUsd + subtask.reconciliation.costUsd)) < 1e-12);
  assert.equal(rawTrace.includes("# TRP2 Week 1: The Routed Harness"), false);

  const ledgerFiles = fs.readdirSync("/evidence").filter((name) => name.endsWith(".jsonl") && name !== "trace.jsonl");
  assert.equal(ledgerFiles.length, 1);
  const checkpoints = fs.readFileSync(`/evidence/${ledgerFiles[0]}`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const lastCheckpoint = checkpoints.at(-1);
  assert.deepEqual(lastCheckpoint.pendingRequestIds, []);
  assert.deepEqual(lastCheckpoint.reservations, []);
  assert.ok(Math.abs(lastCheckpoint.budget.referenceEstimatedUsd - subtask.budgetAfter.referenceEstimatedUsd) < 1e-12);

  console.log(JSON.stringify({
    parentCalls: calls.map((c) => `${c.dispatched.provider}/${c.dispatched.id}`),
    childModel: `${subtask.selected.model.provider}/${subtask.selected.model.id}`,
    childStatus: subtask.status,
    parentEstimatedUsd: subtask.budgetBefore.referenceEstimatedUsd,
    childEstimatedUsd: subtask.reconciliation.costUsd,
    totalEstimatedUsd: subtask.budgetAfter.referenceEstimatedUsd,
    remainingUsd: subtask.budgetAfter.remainingUsd,
    parentMessagesCopied: subtask.fresh.parentMessagesCopied,
  }, null, 2));
}
main().catch((err) => { console.error(err); process.exit(1); });
"""

    container_script = (
        "umask 077 && mkdir -p /tmp/pi-agent && cat > /tmp/pi-agent/auth.json && "
        'printf \'%s\\n\' \'{"transport":"sse","retry":{"enabled":false,"provider":{"maxRetries":0}}}\' '
        "> /tmp/pi-agent/settings.json && "
        "cat <<'EOF_DRIVER' > /tmp/verify-delegate.cjs\n"
        f"{rpc_driver}\n"
        "EOF_DRIVER\n"
        "node /tmp/verify-delegate.cjs"
    )

    proc = subprocess.run(
        [
            "docker", "run", "--rm", "-i", "--pull", "never", "--read-only",
            "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "--tmpfs", "/tmp:rw,mode=1777",
            "--user", f"{os.getuid()}:{os.getgid()}", "-e", "HOME=/tmp",
            "-e", "ROUTED_HARNESS_MODE=active",
            "-e", "ROUTED_HARNESS_ENGINE=weighted",
            "-e", "ROUTED_HARNESS_SCOPE=public-readme",
            "-e", "ROUTED_HARNESS_REFERENCE_PROBE=1",
            "-e", "ROUTED_HARNESS_REFERENCE_DELEGATE=1",
            "-e", "ROUTED_HARNESS_POLICY=/work/policy.json",
            "-e", "ROUTED_HARNESS_TRACE=/evidence/trace.jsonl",
            "-e", "ROUTED_HARNESS_LEDGER_DIR=/evidence",
            "--mount", f"type=bind,src={node_real},dst=/usr/local/bin/node,readonly",
            "--mount", f"type=bind,src={ROOT / 'node_modules'},dst=/work/node_modules,readonly",
            "--mount", f"type=bind,src={ROOT / 'src'},dst=/work/src,readonly",
            "--mount", f"type=bind,src={policy_path},dst=/work/policy.json,readonly",
            "--mount", f"type=bind,src={ROOT / 'README.md'},dst=/work/README.md,readonly",
            "--mount", f"type=bind,src={out_dir},dst=/evidence",
            "--workdir", "/work",
            "ubuntu:latest", "bash", "-euc", container_script,
        ],
        input=auth_payload,
        text=True,
    )
    return proc.returncode


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--policy", type=Path, default=DEFAULT_POLICY)
    parser.add_argument("--out-dir", type=Path, help="Optional empty directory for sanitized evidence")
    parser.add_argument("--credential-file", type=Path, help="Optional private 0600 Pi auth file outside the checkout")
    parser.add_argument("--execute", action="store_true", help="Explicitly authorize minimal hosted parent+child delegation calls")
    args = parser.parse_args()
    policy_path = args.policy.resolve()
    spec = verification_command_spec(policy_path, args.out_dir.resolve() if args.out_dir else None)
    if not args.execute:
        if args.credential_file:
            parser.error("Credential files are used only with --execute.")
        print(json.dumps(spec))
        return 0
    if args.out_dir:
        out_dir = args.out_dir.resolve()
        out_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    else:
        out_dir = Path(tempfile.mkdtemp(prefix="routed-delegate-verify-"))
        os.chmod(out_dir, 0o700)
    print(f"Sanitized delegation evidence directory: {out_dir}", flush=True)
    with staged_private_auth(args.credential_file, root=ROOT, prefix="routed-delegate-auth-") as auth_path:
        status = run_in_container(auth_path, policy_path, out_dir)
    if status == 0:
        print(f"Delegation verification passed. Sanitized trace: {out_dir / 'trace.jsonl'}")
    return status


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        raise SystemExit(str(error)) from None
