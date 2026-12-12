import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from benchmark_results import classify_outcome, summarize_counts, write_summary  # noqa: E402


class OutcomeClassification(unittest.TestCase):
    def test_verified_pass_wins_even_after_a_transient_failure(self):
        self.assertEqual(classify_outcome({"status": "rate_limited"}, None, 1), "passed")

    def test_rate_limit_and_outage_are_infrastructure(self):
        self.assertEqual(classify_outcome({"status": "rate_limited"}, None, 0), "infrastructure_rate_limited")
        self.assertEqual(classify_outcome({"status": "provider_unavailable"}, "boom", None), "infrastructure_provider_unavailable")

    def test_task_failures_stay_task_failures(self):
        self.assertEqual(classify_outcome({"status": "settled"}, None, 0), "failed")
        self.assertEqual(classify_outcome({"status": "blocked"}, None, 0), "failed")
        self.assertEqual(classify_outcome(None, None, 0), "failed")
        self.assertEqual(classify_outcome({"status": "error"}, "agent crashed", None), "error")
        self.assertEqual(classify_outcome({"status": "settled"}, None, None), "unverified")


class Denominators(unittest.TestCase):
    rows = [{"outcome": "passed"}, {"outcome": "failed"}, {"outcome": "infrastructure_rate_limited"},
            {"outcome": "infrastructure_provider_unavailable"}, {"outcome": "missing"}, {"outcome": "error"}]

    def test_infrastructure_is_reported_not_hidden(self):
        counts = summarize_counts(self.rows)
        self.assertEqual(counts["tasks"], 6)
        self.assertEqual(counts["scored"], 2)
        self.assertEqual(counts["infrastructure"], 2)
        self.assertEqual(counts["unscored"], 4)
        self.assertEqual(counts["passRateScored"], 0.5)
        self.assertAlmostEqual(counts["passRateAllTasks"], 1 / 6, places=5)

    def test_no_scored_tasks_gives_no_rate(self):
        self.assertIsNone(summarize_counts([{"outcome": "infrastructure_rate_limited"}])["passRateScored"])

    def test_summary_keeps_every_planned_task(self):
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            path, complete = write_summary(Path(directory), ["a", "b"], "best")
            summary = json.loads(path.read_text())
            self.assertFalse(complete)
            self.assertEqual([row["outcome"] for row in summary["tasks"]], ["missing", "missing"])
            self.assertEqual(summary["counts"]["tasks"], 2)
            self.assertEqual(summary["counts"]["scored"], 0)


if __name__ == "__main__":
    unittest.main()
