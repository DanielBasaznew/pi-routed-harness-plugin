"""Derive the compact runs/ and traces/ files from the full originals kept in Git history.

The originals (about 3.2M tokens) are unchanged at ORIGINAL. This only drops repeated or constant text and selects
fields; it never recomputes a recorded value. `--check` rebuilds everything and compares it with the checkout.
"""

import argparse
from datetime import datetime
import json
from pathlib import Path
import re
import subprocess

ORIGINAL = "80c0806a3301aa628f87e4b599c6995cf07012e5"
ROOT = Path(__file__).resolve().parents[1]
ALWAYS = {"allowlist", "capability_floor", "supported_thinking", "reference_cost_only"}
NAMES = {"openai-codex/gpt-6.2-sol": "sol", "google/gemini-3.5-flash-lite": "gemini"}


def original(path):
    return subprocess.run(["git", "show", f"{ORIGINAL}:{path}"], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def name(model, effort):
    key = model if isinstance(model, str) else f"{model['provider']}/{model['id']}"
    return f"{NAMES.get(key, key)}@{effort}"


def usd(value):
    return None if value is None else round(value, 8)


def usage(tokens):
    return [tokens["input"], tokens["cacheRead"], tokens["output"]] if tokens else None


def estimate(side):
    return side and {"usd": usd(side["cost"]["totalUsd"]), "tokens": usage(side["tokens"])}


def decision(record, number):
    """One routing decision. traces/README.md explains the fields."""
    advice, policy, costs = record["recommendation"], record["policy"], record["probeEstimate"]
    seen, stay, go = policy["evidence"], estimate(costs["stay"]), estimate(costs["proposed"])
    previous = record["previous"] and name(record["previous"], record["previousThinkingLevel"])
    selected = name(record["selected"], record["plannedThinkingLevel"])
    signals = {key: value for key, value in seen["tools"].items() if value and key not in ("results", "readTools")}
    row = {
        "type": "call", "call": number, "id": record["requestId"][:8], "previous": previous, "selected": selected,
        "scope": seen["scope"], "signals": signals,
        "engine": {"advice": f"{advice['tier']}@{advice['thinkingLevel']}", "confidence": advice["confidence"],
                   "score": advice["score"], "from": re.fullmatch(r"Score .*?\) from (.*)\.", advice["reason"])[1]},
        "rules": [rule for rule in policy["rules"] if rule not in ALWAYS],
    }
    rejected = {name(c["model"], c["thinkingLevel"]): c["rejectedBy"] for c in seen["preDispatch"] if c["rejectedBy"]}
    if rejected:
        row["rejected"] = rejected
    row["stay"] = stay
    if previous != selected or stay != go:
        row["switch"] = go
        if stay:
            row["lost"] = {"cachedTokens": costs["lostReadTokens"], "usd": usd(costs["cacheLossUsd"])}
            row["netUsd"] = {"nextCall": usd(costs["netSavingsUsd"]), "forecast": usd(costs["horizon"]["netSavingsUsd"])}
    row["actual"] = {"usd": usd(record["reconciliation"]["costUsd"]), "tokens": usage(record["usage"]), "ms": record["latencyMs"]}
    return row


def receipt(record):
    keep = ("status", "modelMix", "accountingComplete", "cacheHitRate", "actualBillingUsd", "pinnedA")
    out = {key: record[key] for key in keep}
    out.update(referenceUsd=record["budget"]["referenceEstimatedUsd"], tokens=usage(record["budget"]["tokens"]),
               cacheWrites=record["budget"]["tokens"]["cacheWrite"],
               unknownCalls=record["budget"]["unknownCalls"], turns=record["codingLimits"]["turns"])
    life = record.get("delegationLifecycle")
    if life:
        out["delegation"] = {key: life[key] for key in ("requested", "dispatched", "rejected")}
    return out


def other(record):
    row = {"type": record["type"]}
    for key in ("model", "rule", "reason", "result", "basis", "entries", "matched", "startingScope", "waitMs", "status", "available"):
        if key in record and not (key == "rule" and record[key].startswith("temporary")):
            row[key] = record[key]
    if record.get("comparison"):
        row["comparison"] = {k: record["comparison"][k] for k in ("childProposedCostUsd", "delegationTotalUsd", "directParentEstimatedUsd", "reason")}
    if record["type"] == "route_blocked" and record.get("policy"):
        row["rules"] = [rule for rule in record["policy"]["rules"] if rule not in ALWAYS]
        row["rejected"] = {name(c["model"], c["thinkingLevel"]): {"rules": c["rejectedBy"], "latency": c["assessment"]["latency"]}
                           for c in record["policy"]["evidence"]["preDispatch"]}
    return row


def seconds(span):
    return round((datetime.fromisoformat(span["finished_at"]) - datetime.fromisoformat(span["started_at"])).total_seconds(), 2)


def build():
    files = {}
    for label in ("A", "B", "Best", "best-after-fix"):
        for task in re.findall(r"\w[\w.-]*__[\w.-]+", original("HELDOUT.md")):
            folder = f"runs/{label}/{task}"
            records = [json.loads(line) for line in original(f"{folder}/trace.jsonl").splitlines()]
            harbor = json.loads(original(f"{folder}/result.json"))
            calls = [record for record in records if record["type"] == "call"]
            final = next(record for record in records if record["type"] == "task_receipt")
            output = re.sub(r"\x1b\[[0-9;]*m", "", original(f"{folder}/test-stdout.txt"))
            run = {
                "task": task, "configuration": label, "trial": harbor["trial_name"],
                "agent": harbor["agent_info"]["name"] + " " + harbor["agent_info"]["version"],
                "pluginLoaded": any(record["type"] == "extension_loaded" for record in records),
                "reward": harbor["verifier_result"]["rewards"]["reward"],
                "verifier": [line.strip("= ") for line in output.splitlines()
                             if re.search(r"^=+ .*(passed|failed|error).* in ", line)][-1:],
                "harborError": harbor["exception_info"] and harbor["exception_info"]["exception_type"],
                "startedAt": harbor["started_at"], "trialSeconds": seconds(harbor),
                "agentSeconds": seconds(harbor["agent_execution"]),
                "harborUsage": {k: harbor["agent_result"][k] for k in ("n_input_tokens", "n_cache_tokens", "n_output_tokens")},
                "receipt": receipt(final),
            }
            if label in ("A", "B"):
                run["calls"] = [[*(usage(call["usage"]) or [None] * 3), call["latencyMs"]] for call in calls]
            else:
                rows, number = [], 0
                for record in records:
                    if record["type"] == "task_receipt":
                        continue
                    number += record["type"] == "call"
                    rows.append(decision(record, number) if record["type"] == "call" else other(record))
                rows.append({"type": "task_outcome", "reward": run["reward"], "passed": run["reward"] == 1})
                place = "traces" if label == "Best" else "traces/best-after-fix"
                files[f"{place}/{task}.jsonl"] = "".join(json.dumps(row, separators=(",", ":")) + "\n" for row in rows)
            files[f"{folder}.json"] = json.dumps(run, separators=(",", ":")) + "\n"
    return files


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Compare with the checkout instead of writing")
    check = parser.parse_args().check
    for path, text in build().items():
        target = ROOT / path
        if check:
            if target.read_text() != text:
                raise SystemExit(f"{path} differs from the originals at {ORIGINAL}")
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text)
    print("Compact evidence matches the originals." if check else "Written.")
