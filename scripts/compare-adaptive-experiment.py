"""Compare GPT-only (mode A) and adaptive (mode Best) Harbor benchmark summaries."""

import argparse
import json
from pathlib import Path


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
            "gptOnly": {
                "outcome": a.get("outcome"),
                "reward": a.get("reward"),
                "calls": len(a.get("dispatches", [])),
                "switches": a.get("switches"),
                "referenceUsd": a_cost,
                "cacheLossUsd": a.get("cacheLossUsd"),
                "lostReadTokens": a.get("lostReadTokens"),
                "medianCallLatencyMs": a.get("medianCallLatencyMs"),
                "agentWallMs": a.get("agentWallMs"),
                "accountingComplete": a.get("accountingComplete"),
            },
            "adaptive": {
                "outcome": b.get("outcome"),
                "reward": b.get("reward"),
                "calls": len(b.get("dispatches", [])),
                "models": [f"{d['model']}@{d['thinking']}" for d in b.get("dispatches", [])],
                "switches": b.get("switches"),
                "switchReasons": [d.get("switchReason") for d in b.get("dispatches", []) if d.get("switched")],
                "referenceUsd": b_cost,
                "cacheLossUsd": b.get("cacheLossUsd"),
                "lostReadTokens": b.get("lostReadTokens"),
                "medianCallLatencyMs": b.get("medianCallLatencyMs"),
                "agentWallMs": b.get("agentWallMs"),
                "accountingComplete": b.get("accountingComplete"),
            },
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
