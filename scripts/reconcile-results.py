"""Derive every token and cost aggregate in RESULTS.md from the committed evidence.

Sources: the surviving log of the original evaluation (step-3333), runs/ and traces/. Amounts use exact decimals.
Run it to rewrite the generated table; `--check` compares instead.
"""

import argparse
import ast
from decimal import Decimal
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from benchmark_results import PINNED, add_buckets, bucket_costs, money  # noqa: E402

IDS = re.findall(r"\w[\w.-]*__[\w.-]+", (ROOT / "HELDOUT.md").read_text())
MODELS = {"sol": "openai-codex/gpt-6.2-sol", "gemini": "google/gemini-3.5-flash-lite"}
START, END = "<!-- reconciled:start -->", "<!-- reconciled:end -->"


def entry(used, recorded, usd, complete, reward):
    """`used` is a list of (model, usage). Its sums must equal what the run itself recorded."""
    tokens = add_buckets({"uncachedInput": u["input"], "cachedInput": u["cacheRead"], "cacheWrites": u["cacheWrite"], "output": u["output"]}
                         for _, u in used)
    costs = add_buckets(bucket_costs(model, usage) for model, usage in used)
    if list(tokens.values()) != recorded or abs(sum(costs.values()) - Decimal(str(usd))) > Decimal("1e-9"):
        raise ValueError(f"Evidence does not reconcile: {tokens} {sum(costs.values())} against {recorded} {usd}")
    return {"tokens": tokens, "costs": costs, "usd": sum(costs.values()), "complete": complete, "passed": reward == 1}


def usage(values, writes=0):
    return dict(zip(("input", "cacheRead", "output"), values), cacheWrite=writes)


def load():
    """{(evaluation, configuration): {task: entry}}"""
    sets, mode = {}, None
    for line in (ROOT / "evidence/official-76a1475/recovered/step-3333-summary-and-provenance.txt").read_text().splitlines():
        if found := re.search(r"= MODE (\w+) =", line):
            mode = found[1]
        elif found := re.match(r"\s*TASK (\S+) .*?reward= (\S+) .*?tokens= (\{.*?\}) .*?refUsd= (\S+) .*?acctOk= (\w+)", line):
            t = ast.literal_eval(found[3])
            model = PINNED["A" if mode == "Best" else mode][0]  # every original Best call used Sol
            sets.setdefault(("Original", mode), {})[found[1]] = entry(
                [(model, usage((t["uncachedInput"], t["cachedInput"], t["output"]), t["cacheWrites"]))],
                [t["uncachedInput"], t["cachedInput"], t["cacheWrites"], t["output"]], found[4], found[5] == "True", float(found[2]))
    for label in ("A", "B", "Best", "best-after-fix"):
        key = ("Best, after fix", "Best") if label == "best-after-fix" else ("Reproduction", label)
        for task in IDS:
            run = json.loads((ROOT / f"runs/{label}/{task}.json").read_text())
            if label in PINNED:
                used = [(PINNED[label][0], usage(call[:3])) for call in run["calls"] if call[0] is not None]
            else:
                folder = "traces" if label == "Best" else "traces/best-after-fix"
                rows = map(json.loads, (ROOT / folder / f"{task}.jsonl").read_text().splitlines())
                used = [(MODELS[row["selected"].split("@")[0]], usage(row["actual"]["tokens"])) for row in rows if row["type"] == "call"]
            receipt = run["receipt"]
            uncached, cached, output = receipt["tokens"]
            sets.setdefault(key, {})[task] = entry(used, [uncached, cached, receipt["cacheWrites"], output], receipt["referenceUsd"],
                                                   receipt["accountingComplete"], run["reward"])
    if any(list(tasks) != IDS for tasks in sets.values()) or len(sets) != 7:
        raise ValueError("An evaluation is missing a held-out task.")
    return sets


def total(tasks):
    rows = list(tasks.values())
    costs = add_buckets(row["costs"] for row in rows)
    return {"tokens": add_buckets(row["tokens"] for row in rows), "costs": costs, "usd": sum(costs.values()),
            "complete": sum(row["complete"] for row in rows), "passed": sum(row["passed"] for row in rows)}


def table(sets):
    lines = ["| Evaluation | Config | Uncached input | Cached input | Cache writes | Output | Total | Cost per passed task | Complete |",
             "|---|---|---:|---:|---:|---:|---:|---:|---:|"]
    for (evaluation, config), tasks in sets.items():
        t = total(tasks)
        cells = [f"{t['tokens'][name]:,}<br>${money(t['costs'][name])}" for name in ("uncachedInput", "cachedInput", "cacheWrites", "output")]
        whole = t["complete"] == len(tasks)
        per = f"${t['usd'] / t['passed']:.8f}" if t["passed"] and whole else "undefined"
        lines.append(f"| {evaluation} | {config} | " + " | ".join(cells) + f" | ${money(t['usd'])}{'' if whole else ' (lower bound)'} | {per} | {t['complete']}/{len(tasks)} |")
    return "\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    path = ROOT / "RESULTS.md"
    text = path.read_text()
    fresh = re.sub(f"(?s){START}.*{END}", lambda _: f"{START}\n{table(load())}\n{END}", text)
    if parser.parse_args().check:
        if START not in text or fresh != text:
            raise SystemExit("RESULTS.md does not match the evidence.")
        print("RESULTS.md matches the evidence.")
    else:
        path.write_text(fresh)
        print("Written.")
