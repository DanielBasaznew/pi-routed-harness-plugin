#!/usr/bin/env python3
"""Build runs/, traces/ and RESULTS.md from monitored trials (scripts/monitored-smoke.py output directories).

Every figure is recomputed from the copied trace files and checked against the receipt. The script refuses to write when
an id or mode is missing or duplicated, evidence fails its checksums, or the trials used different code or policies.
A repeated attempt must be named with --superseded and is listed in the results, never silently dropped.
"""

import argparse
import hashlib
import json
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODES = ("A", "B", "Best")
LABELS = {"A": "A: GPT-6.2 Sol, medium", "B": "B: Gemini 3.5 Flash-Lite, low", "Best": "Best: weighted router"}


def verify_checksums(directory: Path) -> None:
    for line in (directory / "SHA256SUMS").read_text().splitlines():
        digest, name = line.split("  ", 1)
        if hashlib.sha256((directory / name).read_bytes()).hexdigest() != digest:
            raise ValueError(f"Checksum mismatch: {directory.name}/{name}")


def priced_usage(rows, cards):
    """(model, usage, reported reference USD) for every parent call and delegated child with usage."""
    for row in rows:
        if row["type"] == "call":
            model = f'{row["dispatched"]["provider"]}/{row["dispatched"]["id"]}'
        elif row["type"] == "subtask" and row.get("usage") and row.get("reconciliation"):
            model = f'{row["selected"]["model"]["provider"]}/{row["selected"]["model"]["id"]}'
        else:
            continue
        if row.get("usage"):
            yield cards[model], row["usage"]


def load_trial(directory: Path) -> dict:
    verify_checksums(directory)
    summary = json.loads((directory / "jobs/benchmark-summary.json").read_text())
    if len(summary["tasks"]) != 1:
        raise ValueError(f"Expected one task in {directory.name}")
    task = summary["tasks"][0]
    traces = list(directory.glob("jobs/*/*/artifacts/logs/artifacts/routed-harness/trace.jsonl"))
    rows = [json.loads(line) for line in traces[0].read_text().splitlines()] if len(traces) == 1 else []
    policy_path = directory / "jobs/provenance/policy.json"
    policy = json.loads(policy_path.read_text())
    cards = {card["model"]: card for card in policy["rateCards"]}
    cost = {"uncached": 0.0, "cached": 0.0, "output": 0.0}
    tokens = {"uncached": 0, "cached": 0, "output": 0}
    for card, usage in priced_usage(rows, cards):
        for key, field, rate in (("uncached", "input", "input"), ("cached", "cacheRead", "cacheRead"), ("output", "output", "output")):
            tokens[key] += usage[field]
            cost[key] += usage[field] * card[rate] / 1e6
        if usage.get("cacheWrite"):
            raise ValueError(f"Unpriced cache writes in {directory.name}")
    total, recorded = sum(cost.values()), task.get("referenceUsd")
    if recorded is not None and abs(total - recorded) > 1e-9:
        raise ValueError(f"{directory.name}: traces price to {total}, receipt says {recorded}")
    calls = [row for row in rows if row["type"] == "call"]
    estimated = [(row["probeEstimate"]["proposed"]["cost"]["totalUsd"], row["reconciliation"]["costUsd"]) for row in calls
                 if (row.get("probeEstimate") or {}).get("proposed") and row["reconciliation"].get("costUsd") is not None]
    monitor = json.loads((directory / "monitor.json").read_text())
    return {
        "dir": directory, "id": task["taskId"], "mode": task["mode"], "outcome": task["outcome"], "reward": task.get("reward"),
        "cost": cost, "tokens": tokens, "recorded": recorded, "complete": bool(task.get("accountingComplete")),
        "latencies": [row["latencyMs"] for row in calls if row.get("latencyMs") is not None], "calls": len(calls),
        "agentMs": task.get("agentWallMs"), "trialMs": task.get("trialWallMs"), "switches": task.get("switches"),
        "aborted": monitor["aborted"] + monitor["postRunViolations"], "estimated": estimated,
        "head": (directory / "head.txt").read_text().strip(), "dirty": (directory / "worktree.patch").stat().st_size > 0,
        "policy": hashlib.sha256(policy_path.read_bytes()).hexdigest(), "policyVersion": policy["version"],
        "trace": traces[0] if len(traces) == 1 else None,
    }


def select(trials, ids, superseded):
    chosen = {}
    for trial in trials:
        if trial["dir"].name in superseded:
            continue
        key = (trial["id"], trial["mode"])
        if trial["id"] not in ids:
            raise ValueError(f'{trial["dir"].name} is not a listed task.')
        if key in chosen:
            raise ValueError(f"Two attempts for {key}: name the replaced one with --superseded NAME=REASON.")
        chosen[key] = trial
    missing = [f"{task} {mode}" for task in ids for mode in MODES if (task, mode) not in chosen]
    if missing:
        raise ValueError("Missing trials: " + ", ".join(missing))
    if len({(trial["head"], trial["policy"], trial["dirty"]) for trial in chosen.values()}) != 1:
        raise ValueError("The trials used different commits, policies or uncommitted changes.")
    return chosen


def aggregate(trials) -> dict:
    cost = {key: sum(t["cost"][key] for t in trials) for key in ("uncached", "cached", "output")}
    tokens = {key: sum(t["tokens"][key] for t in trials) for key in cost}
    passed = sum(t["outcome"] == "passed" for t in trials)
    prompt = tokens["uncached"] + tokens["cached"]
    latencies = [value for t in trials for value in t["latencies"]]
    times = [t["agentMs"] for t in trials if t["agentMs"] is not None]
    return {"passed": passed, "tasks": len(trials), "cost": cost, "total": sum(cost.values()), "tokens": tokens,
            "perPass": {key: value / passed for key, value in cost.items()} if passed else None,
            "hitRate": tokens["cached"] / prompt if prompt else None,
            "latencyMs": statistics.median(latencies) if latencies else None,
            "taskMs": statistics.mean(times) if times else None,
            "switches": sum(t["switches"] or 0 for t in trials), "complete": all(t["complete"] for t in trials)}


def shown(value, pattern="{}", none="n/a"):
    return none if value is None else pattern.format(value)


def compare(a, best) -> list[str]:
    lines = []
    for name, left, right, worse in (
        ("tasks passed", best["passed"], a["passed"], lambda x, y: x < y),
        ("total reference cost", best["total"], a["total"], lambda x, y: x > y),
        ("median latency per call", best["latencyMs"], a["latencyMs"], lambda x, y: x > y),
        ("mean agent time per task", best["taskMs"], a["taskMs"], lambda x, y: x > y),
    ):
        if left is None or right is None:
            continue
        verdict = "equal to" if left == right else "**worse than**" if worse(left, right) else "better than"
        change = f" ({(left / right - 1) * 100:+.1f}%)" if right else ""
        lines.append(f"- {name.capitalize()}: Best was {verdict} A{change}.")
    return lines


def render(chosen, ids, excluded) -> str:
    first = next(iter(chosen.values()))
    totals = {mode: aggregate([chosen[(task, mode)] for task in ids]) for mode in MODES}
    out = ["# Results", "", f'{len(ids)} tasks, one attempt each per configuration. Code `{first["head"][:12]}`, '
           f'policy {first["policyVersion"]} (`{first["policy"][:12]}`).',
           "Costs are **reference estimates** (reported tokens x published prices), not money billed. Generated by "
           "`scripts/collect-official.py` from `runs/` and `traces/`.", "",
           "| Configuration | Passed | Cost per passed task | of which uncached input | cached input | output | Cache hit rate "
           "| Median latency per call | Mean agent time per task | Model switches |",
           "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for mode in MODES:
        t, per = totals[mode], totals[mode]["perPass"]
        out.append(f'| {LABELS[mode]} | {t["passed"]}/{t["tasks"]} | {shown(per and sum(per.values()), "${:.5f}", "no passes")} | '
                   + " | ".join(shown(per and per[key], "${:.5f}") for key in ("uncached", "cached", "output"))
                   + f' | {shown(t["hitRate"], "{:.1%}")} | {shown(t["latencyMs"] and t["latencyMs"] / 1000, "{:.2f} s")} | '
                   f'{shown(t["taskMs"] and t["taskMs"] / 1000, "{:.1f} s")} | {t["switches"]} |')
    out += ["", "Cost per passed task divides the cost of every attempt, failed ones included, by the number of passes.",
            "", "An earlier official evaluation exists: see `evidence/official-76a1475/README.md`. Its raw files were lost.",
            "", "## Best against A", "", *compare(totals["A"], totals["Best"]), "",
            f"With {len(ids)} tasks and one attempt each, these differences are too few to separate from run-to-run variation.",
            "", "## Per task", "", "| Task | Configuration | Outcome | Reference cost | Calls | Agent time | Switches | Accounting |",
            "|---|---|---|---:|---:|---:|---:|---|"]
    for task in ids:
        for mode in MODES:
            t = chosen[(task, mode)]
            stop = f' (stopped: {", ".join(t["aborted"])})' if t["aborted"] else ""
            out.append(f'| {task} | {mode} | {t["outcome"]}{stop} | ${sum(t["cost"].values()):.5f} | {t["calls"]} | '
                       f'{shown(t["agentMs"] and t["agentMs"] / 1000, "{:.1f} s")} | {shown(t["switches"])} | '
                       f'{"complete" if t["complete"] else "**incomplete**"} |')
    pairs = [pair for t in chosen.values() for pair in t["estimated"]]
    if pairs:
        estimate, actual = sum(p[0] for p in pairs), sum(p[1] for p in pairs)
        out += ["", "## Estimates against reported usage", "",
                f"Before-call estimates totalled ${estimate:.5f} against ${actual:.5f} priced from reported usage "
                f"({(estimate / actual - 1) * 100:+.1f}%) over {len(pairs)} calls." if actual else "No priced calls."]
    if excluded:
        out += ["", "## Replaced attempts", ""] + [f"- `{name}`: {outcome}. {reason}" for name, outcome, reason in excluded]
    return "\n".join(out) + "\n"


def export(trial, runs: Path, traces: Path) -> None:
    """Copy the sanitized evidence. Session transcripts and Harbor configs stay in the private archive."""
    home = str(Path.home())
    target = runs / trial["mode"] / trial["id"]
    target.mkdir(parents=True)
    source = trial["dir"]
    wanted = [source / name for name in ("head.txt", "command.txt", "monitor.json", "jobs/benchmark-summary.json", "jobs/benchmark-plan.json")]
    for pattern in ("result.json", "verifier/reward.txt", "verifier/test-stdout.txt"):
        wanted += source.glob(f"jobs/*/*/{pattern}")
    for path in wanted:
        if path.is_file():
            (target / path.name).write_text(path.read_text(errors="replace").replace(home, "~"))
    if trial["trace"]:
        outcome = {"type": "task_outcome", "addedBy": "scripts/collect-official.py", "task": trial["id"], "mode": trial["mode"],
                   "outcome": trial["outcome"], "reward": trial["reward"]}
        text = trial["trace"].read_text().rstrip("\n") + "\n" + json.dumps(outcome) + "\n"
        (target / "trace.jsonl").write_text(text)
        if trial["mode"] == "Best":
            traces.mkdir(parents=True, exist_ok=True)
            (traces / f'{trial["id"]}.jsonl').write_text(text)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", type=Path, required=True, help="Directory holding one monitored output per trial")
    parser.add_argument("--ids", type=Path, default=ROOT / "HELDOUT.md")
    parser.add_argument("--output", type=Path, default=ROOT, help="Where runs/, traces/ and RESULTS.md go")
    parser.add_argument("--superseded", action="append", default=[], metavar="NAME=REASON")
    parser.add_argument("--write", action="store_true", help="Write files; otherwise print RESULTS.md")
    args = parser.parse_args(argv)
    superseded = dict(item.split("=", 1) for item in args.superseded)
    ids = args.ids.read_text().split()
    trials = [load_trial(path.parent) for path in sorted(args.input.glob("*/monitor.json"))
              if (path.parent / "jobs/benchmark-summary.json").is_file() or path.parent.name not in superseded]
    chosen = select(trials, ids, superseded)
    known = {trial["dir"].name: trial["outcome"] for trial in trials}
    text = render(chosen, ids, [(name, known.get(name, "no summary"), reason) for name, reason in superseded.items()])
    if not args.write:
        print(text)
        return 0
    runs, traces, results = args.output / "runs", args.output / "traces", args.output / "RESULTS.md"
    if any(path.name != ".gitkeep" for folder in (runs, traces) if folder.is_dir() for path in folder.iterdir()) \
            or (results.is_file() and results.stat().st_size):
        raise ValueError("runs/, traces/ or RESULTS.md already has content; it is never overwritten.")
    for trial in chosen.values():
        export(trial, runs, traces)
    results.write_text(text)
    print(f"Wrote {len(chosen)} trials, {len(ids)} Best traces and RESULTS.md.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError) as error:
        sys.exit(f"Not written: {error}")
