"""Summarize Harbor verifier results and sanitized routed-harness accounting."""

import json
import statistics
from datetime import datetime
from decimal import Decimal
from pathlib import Path


PINNED = {"A": ("openai-codex/gpt-6.2-sol", "medium"), "B": ("google/gemini-3.5-flash-lite", "low")}


INFRASTRUCTURE_STATUSES = frozenset({"rate_limited", "provider_unavailable"})
SCORED_OUTCOMES = frozenset({"passed", "failed"})


# Published name of each token bucket, its name in the trace, and the rate-card field that prices it.
BUCKETS = (("uncachedInput", "input", "input"), ("cachedInput", "cacheRead", "cacheRead"),
           ("cacheWrites", "cacheWrite", "cacheWrite"), ("output", "output", "output"))
RATES = {card["model"]: {field: Decimal(str(card[field])) for _, _, field in BUCKETS}
         for card in json.loads((Path(__file__).parent / "benchmark-practice-policy.json").read_text())["rateCards"]}


def bucket_costs(model, usage):
    """Exact reference cost of each bucket. Whole tokens times published rates need no rounding, so sums always agree."""
    return {name: Decimal(int(usage.get(field) or 0)) * RATES[model][rate] / 1_000_000 for name, field, rate in BUCKETS}


def money(value):
    """Every published amount has the same eight decimals, which is exact for these rates."""
    text = f"{value:.8f}"
    if Decimal(text) != value:
        raise ValueError("A reference cost does not fit eight decimals exactly.")
    return text


def add_buckets(rows):
    rows = list(rows)
    return {name: sum((row[name] for row in rows), type(rows[0][name])(0) if rows else 0) for name, _, _ in BUCKETS}


def reconcile(dispatches, receipt, outside_usage):
    """Compare the receipt with its own calls and delegated children. Any other spending shows up as a mismatch, never as a guess."""
    observed = [(d["model"], d["usage"]) for d in dispatches if isinstance(d.get("usage"), dict)]
    used = observed + outside_usage
    tokens = {name: sum(int(usage.get(field) or 0) for _, usage in used) for name, field, _ in BUCKETS}
    problems = []
    unpriced = sorted({model for model, _ in used if model not in RATES})
    costs = None
    if unpriced:
        problems.append("no_published_rate")
    else:
        costs = add_buckets(bucket_costs(model, usage) for model, usage in used) if used else {name: Decimal(0) for name, _, _ in BUCKETS}
        for dispatch in dispatches:
            if isinstance(dispatch.get("usage"), dict) and dispatch["referenceUsd"] is not None and abs(
                    sum(bucket_costs(dispatch["model"], dispatch["usage"]).values()) - Decimal(str(dispatch["referenceUsd"]))) > Decimal("1e-9"):
                problems.append("call_cost_mismatch")
                break
    if receipt:
        recorded = receipt["budget"]["tokens"]
        if any(tokens[name] != recorded[field] for name, field, _ in BUCKETS):
            problems.append("token_mismatch")
        reference = (receipt.get("referenceBudget") or {}).get("estimatedUsd")
        if costs and reference is not None and abs(sum(costs.values()) - Decimal(str(reference))) > Decimal("1e-9"):
            problems.append("cost_mismatch")
    return {"tokens": tokens, "costs": costs, "problems": problems,
            "callsWithoutUsage": sum(not isinstance(d.get("usage"), dict) for d in dispatches), "outsideParentCalls": len(outside_usage)}


def publish_costs(costs):
    return {**{name: money(value) for name, value in costs.items()}, "total": money(sum(costs.values()))} if costs else None


def classify_outcome(receipt, error, reward):
    """A provider rate limit or outage says nothing about the router or model, so it is its own outcome.

    A verified pass always wins: if the verifier scored 1 the task passed whatever the receipt says.
    """
    if reward == 1:
        return "passed"
    status = (receipt or {}).get("status")
    if status in INFRASTRUCTURE_STATUSES:
        return "infrastructure_" + status
    if error:
        return "error"
    return "failed" if reward == 0 else "unverified"


def summarize_counts(rows):
    """Explicit denominators. Infrastructure outcomes stay visible and are never folded into pass or fail."""
    counts = {}
    for row in rows:
        counts[row["outcome"]] = counts.get(row["outcome"], 0) + 1
    scored = sum(counts.get(name, 0) for name in SCORED_OUTCOMES)
    infrastructure = sum(n for name, n in counts.items() if name.startswith("infrastructure_"))
    return {"byOutcome": counts, "tasks": len(rows), "scored": scored, "passed": counts.get("passed", 0),
            "infrastructure": infrastructure,
            "unscored": len(rows) - scored,
            "passRateScored": round(counts.get("passed", 0) / scored, 6) if scored else None,
            "passRateAllTasks": round(counts.get("passed", 0) / len(rows), 6) if rows else None,
            "note": "Infrastructure, error, unverified and missing tasks are excluded from passRateScored but remain in tasks and passRateAllTasks."}

def _sum_predicted_loss(dispatches):
    lost_tokens = [int(d["predictedLostReadTokens"]) for d in dispatches if isinstance(d["predictedLostReadTokens"], (int, float))]
    loss_usd = [float(d["predictedCacheLossUsd"]) for d in dispatches if isinstance(d["predictedCacheLossUsd"], (int, float))]
    return {
        "count": len(dispatches),
        "lostReadTokens": sum(lost_tokens),
        "estimatedUsd": round(sum(loss_usd), 12),
    }


def _observed_cache_bucket(dispatches):
    usages = [d["usage"] for d in dispatches if isinstance(d.get("usage"), dict)]
    cached = sum(int(u.get("cacheRead") or 0) for u in usages)
    uncached = sum(int(u.get("input") or 0) for u in usages)
    writes = sum(int(u.get("cacheWrite") or 0) for u in usages)
    prompt = cached + uncached + writes
    return {
        "count": len(dispatches),
        "cachedInputTokens": cached,
        "uncachedInputTokens": uncached,
        "cacheWriteTokens": writes,
        "cacheHitRate": round(cached / prompt, 12) if prompt > 0 else None,
    }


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
    prev_thinking = None
    for idx, call in enumerate(calls):
        model = f'{call["dispatched"]["provider"]}/{call["dispatched"]["id"]}'
        thinking = call["effectiveThinkingLevel"]
        if mode in PINNED and ((model, thinking) != PINNED[mode] or call["switched"]):
            raise ValueError("Pinned benchmark dispatch deviated from the configured model or effort.")
        switched = call.get("switched") is True
        previous_thinking = call["previousThinkingLevel"] if "previousThinkingLevel" in call else prev_thinking
        if "thinkingChanged" in call and call["thinkingChanged"] is not None:
            thinking_changed = bool(not switched and call["thinkingChanged"] is True)
        else:
            thinking_changed = bool(not switched and previous_thinking is not None and previous_thinking != thinking)
        transition = ("model_switch" if switched else "thinking_change" if thinking_changed
                      else "initial" if idx == 0 else "steady")
        estimate = call.get("probeEstimate") or {}
        dispatches.append({
            "model": model,
            "thinking": thinking,
            "previousThinking": previous_thinking,
            "transition": transition,
            "latencyMs": call["latencyMs"],
            "switched": switched,
            "thinkingChanged": thinking_changed,
            "switchReason": call.get("switchReason"),
            "predictedLostReadTokens": estimate.get("lostReadTokens"),
            "predictedCacheLossUsd": estimate.get("cacheLossUsd"),
            "predictedCacheLossBasis": "pre_dispatch_estimate_unconfirmed",
            "referenceUsd": call["reconciliation"]["costUsd"]
                if call["reconciliation"]["source"] == "published_reference_estimate" else None,
            "usage": call["usage"],
        })
        prev_thinking = thinking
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
    outside = [(f'{chosen["provider"]}/{chosen["id"]}', row["usage"]) for row in rows
               if row["type"] == "subtask" and isinstance(row.get("usage"), dict)
               and isinstance(chosen := (row.get("selected") or {}).get("model"), dict)]
    outside += [(row["model"], row["usage"]) for row in rows
                if row["type"] == "classifier_usage" and isinstance(row.get("usage"), dict)]
    check = reconcile(dispatches, receipt, outside)
    accounting_complete = bool(receipt and receipt["accountingComplete"] and ledger_complete
                               and not check["problems"]
                               and not any(row["type"] == "call_unobserved" for row in rows))
    error = native.get("exception_info")
    switch_dispatches = [d for d in dispatches if d["transition"] == "model_switch"]
    thinking_dispatches = [d for d in dispatches if d["transition"] == "thinking_change"]
    predicted_switches = _sum_predicted_loss(switch_dispatches)
    predicted_thinking = _sum_predicted_loss(thinking_dispatches)
    total_prompt = (tokens["input"] + tokens["cacheRead"] + tokens["cacheWrite"]) if tokens else 0
    return {
        "taskId": native["task_name"], "mode": mode, "reward": reward,
        "outcome": classify_outcome(receipt, error, reward),
        "tokens": {"uncachedInput": tokens["input"], "cachedInput": tokens["cacheRead"],
                   "output": tokens["output"], "cacheWrites": tokens["cacheWrite"]} if tokens else None,
        "referenceUsd": (receipt.get("referenceBudget") or {}).get("estimatedUsd") if receipt else None,
        "costUsd": publish_costs(check["costs"]) if receipt else None,
        "reconciliation": {"exact": bool(receipt) and not check["problems"], "problems": check["problems"],
                           "callsWithoutUsage": check["callsWithoutUsage"], "outsideParentCalls": check["outsideParentCalls"]},
        "predictedCacheLoss": {
            "confirmedMonetaryLoss": False,
            "basis": "pre_dispatch_estimate_unconfirmed",
            "modelSwitches": predicted_switches,
            "thinkingChanges": predicted_thinking,
            "totalLostReadTokens": predicted_switches["lostReadTokens"] + predicted_thinking["lostReadTokens"],
            "totalEstimatedUsd": round(predicted_switches["estimatedUsd"] + predicted_thinking["estimatedUsd"], 12),
        } if receipt else None,
        "observedCache": {
            "confirmedActualUsage": True,
            "cachedInputTokens": tokens["cacheRead"],
            "uncachedInputTokens": tokens["input"],
            "cacheWriteTokens": tokens["cacheWrite"],
            "cacheHitRate": round(tokens["cacheRead"] / total_prompt, 12) if total_prompt > 0 else None,
            "modelSwitchCalls": _observed_cache_bucket(switch_dispatches),
            "thinkingChangeCalls": _observed_cache_bucket(thinking_dispatches),
            "steadyCalls": _observed_cache_bucket([d for d in dispatches if d["transition"] in ("steady", "initial")]),
        } if receipt and tokens else None,
        "actualBillingUsd": receipt["actualBillingUsd"] if accounting_complete else None,
        "actualBillingBasis": receipt.get("actualBillingBasis") if accounting_complete else None,
        "medianCallLatencyMs": statistics.median(latencies) if latencies else None,
        "agentWallMs": elapsed(native.get("agent_execution")), "trialWallMs": elapsed(native),
        "switches": len(switch_dispatches) if receipt else None,
        "thinkingChanges": len(thinking_dispatches) if receipt else None,
        "accountingComplete": accounting_complete,
        "trajectoryExported": (trial / "agent/trajectory.json").is_file(), "dispatches": dispatches,
    }


def summarize_totals(rows):
    """Aggregates are sums of the published task rows. Missing usage is counted and makes the total a lower bound."""
    known = [row for row in rows if row.get("tokens") and row.get("costUsd")]
    tokens = add_buckets(row["tokens"] for row in known)
    costs = add_buckets({name: Decimal(row["costUsd"][name]) for name, _, _ in BUCKETS} for row in known) if known else None
    complete = bool(rows) and all(row.get("accountingComplete") for row in rows)
    passed = sum(row["outcome"] == "passed" for row in rows)
    prompt = tokens["uncachedInput"] + tokens["cachedInput"] + tokens["cacheWrites"]
    return {"tokens": tokens if known else None, "costUsd": publish_costs(costs),
            "basis": "published_reference_estimate", "accountingComplete": complete,
            "lowerBound": not complete, "tasksWithUsage": len(known),
            "tasksComplete": sum(bool(row.get("accountingComplete")) for row in rows), "tasks": len(rows),
            "cacheHitRate": round(tokens["cachedInput"] / prompt, 12) if prompt else None,
            "costPerPassedTaskUsd": f"{sum(costs.values()) / passed:.8f}" if passed and complete and costs else None}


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
    summary["counts"] = summarize_counts(summary["tasks"])
    summary["totals"] = summarize_totals(summary["tasks"])
    plan_path = jobs / "benchmark-plan.json"
    if plan_path.is_file():
        summary["provenance"] = json.loads(plan_path.read_text())
    path = jobs / "benchmark-summary.json"
    path.write_text(json.dumps(summary, indent=2) + "\n")
    return path, expected <= rows.keys()
