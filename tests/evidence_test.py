"""RESULTS.md must follow from the committed run files and decision records."""

import importlib.util
import json
from decimal import Decimal
from pathlib import Path
import re
import statistics
import unittest

ROOT = Path(__file__).resolve().parents[1]
IDS = re.findall(r"\w[\w.-]*__[\w.-]+", (ROOT / "HELDOUT.md").read_text())
PRICE = {"sol": (2, 0.1, 10), "gemini": (0.3, 0.03, 2.5)}
EXPECTED = {  # passed, calls, usd, median ms, switches, effort changes, complete accounting
    "A": (1, 110, 0.9010716, 4296.5, 0, 0, 5), "B": (0, 64, 0.0908009, 2832, 0, 0, 1),
    "Best": (1, 109, 0.7190448, 3169, 0, 9, 5), "best-after-fix": (1, 98, 0.60194738, 4434.5, 1, 4, 5),
}


def price(model, usage):
    return sum(tokens * rate for tokens, rate in zip(usage, PRICE[model])) / 1e6


class Evidence(unittest.TestCase):
    def test_published_totals_follow_from_the_files(self):
        self.assertEqual(len(IDS), 5)
        results = (ROOT / "RESULTS.md").read_text()
        for label, expected in EXPECTED.items():
            usd, latencies, calls, switches, efforts, runs = 0, [], 0, 0, 0, []
            for task in IDS:
                run = json.loads((ROOT / f"runs/{label}/{task}.json").read_text())
                runs.append(run)
                self.assertTrue(run["pluginLoaded"])
                if label in ("A", "B"):
                    model = "sol" if label == "A" else "gemini"
                    rows = [(model, call[:3] if call[0] is not None else None, call[3]) for call in run["calls"]]
                else:
                    folder = "traces" if label == "Best" else "traces/best-after-fix"
                    records = [json.loads(line) for line in (ROOT / folder / f"{task}.jsonl").read_text().splitlines()]
                    self.assertEqual(records[-1]["reward"], run["reward"])
                    decisions = [record for record in records if record["type"] == "call"]
                    rows = [(d["selected"].split("@")[0], d["actual"]["tokens"], d["actual"]["ms"]) for d in decisions]
                    for d in decisions:
                        self.assertAlmostEqual(price(d["selected"].split("@")[0], d["actual"]["tokens"]), d["actual"]["usd"], places=7)
                        switched = d["previous"] and d["previous"].split("@")[0] != d["selected"].split("@")[0]
                        switches += bool(switched)
                        efforts += bool(d["previous"]) and not switched and d["previous"] != d["selected"]
                        if d["scope"] != "ordinary":
                            self.assertRegex(d["selected"], "^sol@(medium|high)$")  # the floor held
                cost = sum(price(model, usage) for model, usage, _ in rows if usage)
                self.assertAlmostEqual(cost, run["receipt"]["referenceUsd"], places=7)
                usd, calls = usd + cost, calls + len(rows)
                latencies += [ms for _, _, ms in rows]
            self.assertEqual((sum(run["reward"] for run in runs), calls), expected[:2], label)
            self.assertAlmostEqual(usd, expected[2], places=6)
            self.assertIn(f"${usd:.8f}", results)
            self.assertEqual((statistics.median(latencies), switches, efforts), expected[3:6], label)
            self.assertEqual(sum(run["receipt"]["accountingComplete"] for run in runs), expected[6])

    def test_every_configuration_and_version_reconciles_exactly(self):
        spec = importlib.util.spec_from_file_location("reconcile_results", ROOT / "scripts/reconcile-results.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        sets, results = module.load(), (ROOT / "RESULTS.md").read_text()  # load() fails if a run disagrees with its receipt
        self.assertEqual({key: sum(task["complete"] for task in tasks.values()) for key, tasks in sets.items()}, {
            ("Original", "A"): 5, ("Original", "B"): 0, ("Original", "Best"): 5, ("Reproduction", "A"): 5, ("Reproduction", "B"): 1,
            ("Reproduction", "Best"): 5, ("Best, after fix", "Best"): 5})
        self.assertIn(f"{module.START}\n{module.table(sets)}\n{module.END}", results)
        starts = {"Original": "## Original Evaluation (`76a1475`) — Per-Task", "Reproduction": "### Per-Task Results (`reproduction",
                  "Best, after fix": "| Task | Outcome | Calls, in order"}
        for (version, config), tasks in sets.items():
            with self.subTest(version=version, config=config):
                total = module.total(tasks)
                self.assertEqual(sum(total["costs"].values()), total["usd"])
                self.assertEqual(sum(task["usd"] for task in tasks.values()), total["usd"])
                section = re.split(r"\n(?:---|- \*\*Where|### Ref)", results[results.index(starts[version]):])[0]
                printed = Decimal(0)
                for name, task in tasks.items():
                    row = next(line for line in section.splitlines() if f"`{name}`" in line
                               and (version == "Best, after fix" or f"| **{config}** |" in line))
                    tokens = task["tokens"]
                    self.assertIn(f"{tokens['uncachedInput']:,} / {tokens['cachedInput']:,} / {tokens['output']:,}", row)
                    printed += Decimal(re.search(r"\$(\d\.\d{8})", row)[1])
                self.assertEqual(printed, total["usd"], "the printed task costs add up to the printed total")

    def test_the_one_recorded_switch_put_safety_before_cost(self):
        path = ROOT / "traces/best-after-fix/nesquena__hermes-webui-330_interface.jsonl"
        call = next(row for row in map(json.loads, path.read_text().splitlines()) if row.get("id") == "e848ea5b")
        self.assertEqual((call["call"], call["previous"], call["selected"], call["scope"]), (6, "gemini@low", "sol@medium", "unknown"))
        self.assertEqual((f"{call['stay']['usd']:.5f}", f"{call['switch']['usd']:.5f}"), ("0.00190", "0.02341"))
        self.assertLess(call["netUsd"]["nextCall"], 0)
        self.assertEqual(call["rules"], ["unknown_scope_sensitive_floor", "switch_required_by_constraints"])


if __name__ == "__main__":
    unittest.main()
