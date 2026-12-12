"""RESULTS.md must follow from the committed run files and decision records."""

import json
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
            self.assertIn(f"${usd:.5f}", results)
            self.assertEqual((statistics.median(latencies), switches, efforts), expected[3:6], label)
            self.assertEqual(sum(run["receipt"]["accountingComplete"] for run in runs), expected[6])


if __name__ == "__main__":
    unittest.main()
