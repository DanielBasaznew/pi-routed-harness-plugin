"""Summarize Harbor verifier results and sanitized routed-harness accounting."""

import json
import statistics
from datetime import datetime
from pathlib import Path


PINNED = {"A": ("openai-codex/gpt-6.2-sol", "medium"), "B": ("google/gemini-3.5-flash-lite", "low")}


def elapsed(timing):
    if not timing or not timing.get("started_at") or not timing.get("finished_at"):
        return None
    return round((datetime.fromisoformat(timing["finished_at"]) -
                  datetime.fromisoformat(timing["started_at"])).total_seconds() * 1000)


def summarize_trial(result_path, mode):
    trial = result_path.parent
    native = json.loads(result_path.read_text())
    trace = trial / "artifacts/logs/artifacts/routed-harness/trace.jsonl"
    rows = [json.loads(line) for line in trace.read_text().splitlines()] if trace.is_file() else []
    calls = [row for row in rows if row["type"] == "call"]
    receipts = [row for row in rows if row["type"] == "task_receipt"]
    if len(receipts) > 1 or any(row.get("benchmarkMode") != mode for row in [*calls, *receipts]):
        raise ValueError("Benchmark export contains mismatched mode or duplicate receipts.")
    dispatches = []
    for call in calls:
        model = f'{call["dispatched"]["provider"]}/{call["dispatched"]["id"]}'
        thinking = call["effectiveThinkingLevel"]
        if mode in PINNED and ((model, thinking) != PINNED[mode] or call["switched"]):
            raise ValueError("Pinned benchmark dispatch deviated from the configured model or effort.")
        estimate = call.get("probeEstimate") or {}
        dispatches.append({"model": model, "thinking": thinking, "latencyMs": call["latencyMs"],
                           "switched": call["switched"], "switchReason": call.get("switchReason"),
                           "lostReadTokens": estimate.get("lostReadTokens"),
                           "cacheLossUsd": estimate.get("cacheLossUsd"),
                           "referenceUsd": call["reconciliation"]["costUsd"] if
                           call["reconciliation"]["source"] == "published_reference_estimate" else None,
                           "usage": call["usage"]})
    receipt = receipts[0] if receipts else None
    tokens = receipt["budget"]["tokens"] if receipt else None
    ledger_complete = False
    if receipt:
        ledger = trace.parent / "ledger" / f'{receipt["taskId"]}.jsonl'
        if ledger.is_file():
            checkpoint = json.loads(ledger.read_text().splitlines()[-1])
            ledger_complete = (not checkpoint["pendingRequestIds"] and not checkpoint["reservations"]
                               and checkpoint["budget"]["tokens"] == tokens
                               and checkpoint["budget"]["referenceEstimatedUsd"] ==
                               (receipt["referenceBudget"] or {}).get("estimatedUsd"))
    latencies = [call["latencyMs"] for call in dispatches if call["latencyMs"] is not None]
    reward = ((native.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    if native.get("reward_valid") is False:
        reward = None
    accounting_complete = bool(receipt and receipt["accountingComplete"] and ledger_complete
                               and not any(row["type"] == "call_unobserved" for row in rows))
    error = native.get("exception_info")
    switch_losses = [d["cacheLossUsd"] for d in dispatches if d["switched"] and isinstance(d["cacheLossUsd"], (int, float))]
    lost_tokens = [d["lostReadTokens"] for d in dispatches if d["switched"] and isinstance(d["lostReadTokens"], (int, float))]
    return {
        "taskId": native["task_name"], "mode": mode, "reward": reward,
        "outcome": "error" if error else "passed" if reward == 1 else "failed" if reward == 0 else "unverified",
        "tokens": {"uncachedInput": tokens["input"], "cachedInput": tokens["cacheRead"],
                   "output": tokens["output"], "cacheWrites": tokens["cacheWrite"]} if tokens else None,
        "referenceUsd": (receipt.get("referenceBudget") or {}).get("estimatedUsd") if receipt else None,
        "cacheLossUsd": round(sum(switch_losses), 12) if receipt else None,
        "lostReadTokens": sum(lost_tokens) if receipt else None,
        "actualBillingUsd": receipt["actualBillingUsd"] if accounting_complete else None,
        "actualBillingBasis": receipt.get("actualBillingBasis") if accounting_complete else None,
        "medianCallLatencyMs": statistics.median(latencies) if latencies else None,
        "agentWallMs": elapsed(native.get("agent_execution")), "trialWallMs": elapsed(native),
        "switches": sum(call["switched"] is True for call in calls) if receipt else None,
        "accountingComplete": accounting_complete,
        "trajectoryExported": (trial / "agent/trajectory.json").is_file(), "dispatches": dispatches,
    }


def write_summary(jobs: Path, task_ids, mode):
    expected = set(task_ids)
    rows = {}
    for result in sorted(jobs.glob("*/*/result.json")):
        row = summarize_trial(result, mode)
        task_id = row["taskId"] if row["taskId"] in expected else row["taskId"].rsplit("/", 1)[-1]
        if task_id not in expected or task_id in rows:
            raise ValueError("Unexpected or duplicate task results in benchmark job.")
        row["taskId"] = task_id
        rows[task_id] = row
    summary = {"mode": mode, "tasks": [rows.get(task_id, {"taskId": task_id, "mode": mode,
               "outcome": "missing", "accountingComplete": False}) for task_id in task_ids]}
    path = jobs / "benchmark-summary.json"
    path.write_text(json.dumps(summary, indent=2) + "\n")
    return path, expected <= rows.keys()
