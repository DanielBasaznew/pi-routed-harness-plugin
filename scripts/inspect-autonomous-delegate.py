"""Inspect completed autonomous delegation Harbor trial artifacts without fabricating metrics."""

import argparse
import json
from pathlib import Path


def inspect_job(jobs_dir: Path) -> dict:
    summary_path = jobs_dir / "benchmark-summary.json"
    summary = json.loads(summary_path.read_text()) if summary_path.is_file() else None
    traces = list(jobs_dir.glob("*/*/artifacts/logs/artifacts/routed-harness/trace.jsonl"))
    if len(traces) != 1:
        raise ValueError(f"Expected 1 trace.jsonl under {jobs_dir}, found {len(traces)}")
    trace_path = traces[0]
    trial_dir = trace_path.parents[4]
    rows = [json.loads(line) for line in trace_path.read_text().splitlines() if line.strip()]
    calls = [row for row in rows if row.get("type") == "call"]
    subtasks = [row for row in rows if row.get("type") == "subtask"]
    receipt = next((row for row in rows if row.get("type") == "task_receipt"), None)

    ledger_complete = False
    ledger_files = list((trace_path.parent / "ledger").glob("*.jsonl"))
    if receipt and len(ledger_files) == 1:
        last_cp = json.loads(ledger_files[0].read_text().splitlines()[-1])
        ledger_complete = (
            not last_cp.get("pendingRequestIds")
            and not last_cp.get("reservations")
            and last_cp.get("budget", {}).get("tokens") == receipt.get("budget", {}).get("tokens")
            and last_cp.get("budget", {}).get("referenceEstimatedUsd")
            == (receipt.get("referenceBudget") or {}).get("estimatedUsd")
        )

    reward_path = trial_dir / "verifier/reward.txt"
    reward = float(reward_path.read_text().strip()) if reward_path.is_file() else None
    total_cache = receipt["budget"]["tokens"] if receipt else {}
    total_prompt = (total_cache.get("input", 0) + total_cache.get("cacheRead", 0) + total_cache.get("cacheWrite", 0))

    return {
        "trialDir": str(trial_dir),
        "reward": reward,
        "parentCalls": [
            {
                "model": f"{c['dispatched']['provider']}/{c['dispatched']['id']}",
                "thinking": c.get("effectiveThinkingLevel"),
                "reason": c.get("reason"),
                "switched": c.get("switched"),
                "usage": c.get("usage"),
                "referenceUsd": c.get("reconciliation", {}).get("costUsd"),
            }
            for c in calls
        ],
        "autonomousSubtasks": [
            {
                "subtaskId": s.get("subtaskId"),
                "delegationReason": s.get("delegationReason"),
                "status": s.get("status"),
                "selectedChild": (
                    f"{s['selected']['model']['provider']}/{s['selected']['model']['id']}@{s['selected']['thinkingLevel']}"
                    if s.get("selected") else None
                ),
                "fresh": s.get("fresh"),
                "comparison": s.get("comparison"),
                "reservedUsd": s.get("reservedUsd"),
                "reconciliation": s.get("reconciliation"),
                "usage": s.get("usage"),
            }
            for s in subtasks
        ],
        "cache": {
            "cachedInputTokens": total_cache.get("cacheRead"),
            "uncachedInputTokens": total_cache.get("input"),
            "cacheWriteTokens": total_cache.get("cacheWrite"),
            "outputTokens": total_cache.get("output"),
            "cacheHitRate": round(total_cache.get("cacheRead", 0) / total_prompt, 6) if total_prompt > 0 else None,
        },
        "delegationsSummary": receipt.get("delegations") if receipt else None,
        "referenceUsd": (receipt.get("referenceBudget") or {}).get("estimatedUsd") if receipt else None,
        "actualBillingUsd": receipt.get("actualBillingUsd") if receipt else None,
        "accountingComplete": bool(receipt and receipt.get("accountingComplete") and ledger_complete),
        "benchmarkSummaryTasks": summary.get("tasks") if summary else None,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs-dir", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(inspect_job(args.jobs_dir.resolve()), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
