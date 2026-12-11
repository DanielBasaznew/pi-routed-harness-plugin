"""Compare GPT-only (mode A) and adaptive (mode Best) Harbor benchmark summaries."""

import argparse
import json
from pathlib import Path


def _mode_report(row: dict, include_models: bool = False) -> dict:
    dispatches = row.get("dispatches", [])
    thinking_changes = row.get("thinkingChanges")
    if thinking_changes is None:
        thinking_changes = sum(
            1 for idx, d in enumerate(dispatches)
            if idx > 0 and not d.get("switched") and d.get("thinking") != dispatches[idx - 1].get("thinking")
        )
    predicted = row.get("predictedCacheLoss")
    if predicted is None:
        switch_lost, switch_usd = 0, 0.0
        think_lost, think_usd = 0, 0.0
        for idx, d in enumerate(dispatches):
            lost = d.get("lostReadTokens")
            usd = d.get("cacheLossUsd")
            if d.get("switched"):
                if isinstance(lost, (int, float)):
                    switch_lost += int(lost)
                if isinstance(usd, (int, float)):
                    switch_usd += float(usd)
            elif idx > 0 and d.get("thinking") != dispatches[idx - 1].get("thinking"):
                if isinstance(lost, (int, float)):
                    think_lost += int(lost)
                if isinstance(usd, (int, float)):
                    think_usd += float(usd)
        if not dispatches:
            switch_lost = row.get("lostReadTokens") or 0
            switch_usd = row.get("cacheLossUsd") or 0.0
        predicted = {
            "confirmedMonetaryLoss": False,
            "basis": "legacy_summary_pre_dispatch_estimate_unconfirmed",
            "modelSwitches": {
                "count": row.get("switches") or 0,
                "lostReadTokens": switch_lost,
                "estimatedUsd": round(switch_usd, 12),
            },
            "thinkingChanges": {
                "count": thinking_changes,
                "lostReadTokens": think_lost,
                "estimatedUsd": round(think_usd, 12),
            },
            "totalLostReadTokens": switch_lost + think_lost,
            "totalEstimatedUsd": round(switch_usd + think_usd, 12),
        }
    observed = row.get("observedCache")
    if observed is None and isinstance(row.get("tokens"), dict):
        toks = row["tokens"]
        cached = toks.get("cachedInput") or 0
        uncached = toks.get("uncachedInput") or 0
        writes = toks.get("cacheWrites") or 0
        prompt = cached + uncached + writes
        observed = {
            "confirmedActualUsage": True,
            "cachedInputTokens": cached,
            "uncachedInputTokens": uncached,
            "cacheWriteTokens": writes,
            "cacheHitRate": round(cached / prompt, 12) if prompt > 0 else None,
        }
    report = {
        "outcome": row.get("outcome"),
        "reward": row.get("reward"),
        "calls": len(dispatches),
        "switches": row.get("switches"),
        "thinkingChanges": thinking_changes,
        "referenceUsd": row.get("referenceUsd"),
        "predictedCacheLoss": predicted,
        "observedCache": observed,
        "medianCallLatencyMs": row.get("medianCallLatencyMs"),
        "agentWallMs": row.get("agentWallMs"),
        "accountingComplete": row.get("accountingComplete"),
    }
    if include_models:
        report["models"] = [f"{d['model']}@{d['thinking']}" for d in dispatches]
        report["switchReasons"] = [d.get("switchReason") for d in dispatches if d.get("switched")]
    return report


def compare_summaries(a_summary: dict, best_summary: dict) -> dict:
    """Compare one-task A and Best benchmark-summary.json outputs across all rubric metrics."""
    a_tasks = {row["taskId"]: row for row in a_summary.get("tasks", [])}
    best_tasks = {row["taskId"]: row for row in best_summary.get("tasks", [])}
    task_ids = sorted(set(a_tasks) | set(best_tasks))
    rows = []
    for task_id in task_ids:
        a = a_tasks.get(task_id, {})
        b = best_tasks.get(task_id, {})
        a_cost = a.get("referenceUsd")
        b_cost = b.get("referenceUsd")
        delta_usd = (b_cost - a_cost) if isinstance(a_cost, (int, float)) and isinstance(b_cost, (int, float)) else None
        pct_change = (delta_usd / a_cost * 100.0) if delta_usd is not None and a_cost > 0 else None
        rows.append({
            "taskId": task_id,
            "gptOnly": _mode_report(a),
            "adaptive": _mode_report(b, include_models=True),
            "referenceDeltaUsd": round(delta_usd, 12) if delta_usd is not None else None,
            "referenceDeltaPct": round(pct_change, 2) if pct_change is not None else None,
        })
    return {"tasks": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gpt-only", required=True, type=Path, help="Path to Mode A benchmark-summary.json")
    parser.add_argument("--adaptive", required=True, type=Path, help="Path to Mode Best benchmark-summary.json")
    args = parser.parse_args()
    report = compare_summaries(json.loads(args.gpt_only.read_text()), json.loads(args.adaptive.read_text()))
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
