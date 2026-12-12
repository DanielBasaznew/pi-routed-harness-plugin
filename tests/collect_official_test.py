import hashlib
import importlib.util
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("collect_official", ROOT / "scripts/collect-official.py")
collect = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collect)
SOL, GEMINI = ("openai-codex", "gpt-6.2-sol"), ("google", "gemini-3.5-flash-lite")


def usage(uncached, cached, output):
    return {"input": uncached, "cacheRead": cached, "output": output, "cacheWrite": 0}


class Collect(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.input, self.out = self.root / "in", self.root / "out"
        self.out.mkdir()
        (self.root / "ids.txt").write_text("t1\nt2\n")

    def trial(self, name, task, mode, *, outcome="passed", recorded=None, head="abc", child=False):
        directory = self.input / name
        trace = directory / "jobs/j/t/artifacts/logs/artifacts/routed-harness/trace.jsonl"
        trace.parent.mkdir(parents=True)
        (directory / "jobs/provenance").mkdir()
        cards = [{"model": "/".join(SOL), "input": 2, "cacheRead": 0.1, "output": 10},
                 {"model": "/".join(GEMINI), "input": 0.3, "cacheRead": 0.03, "output": 2.5}]
        (directory / "jobs/provenance/policy.json").write_text(json.dumps({"version": "0.4.0", "rateCards": cards}))
        provider, model = GEMINI if mode == "B" else SOL
        rate = cards[1] if mode == "B" else cards[0]
        cost = (1000 * rate["input"] + 500 * rate["cacheRead"] + 100 * rate["output"]) / 1e6
        rows = [{"type": "call", "dispatched": {"provider": provider, "id": model}, "usage": usage(1000, 500, 100), "latencyMs": 2000,
                 "probeEstimate": {"proposed": {"cost": {"totalUsd": cost * 2}}}, "reconciliation": {"costUsd": cost}}]
        if child:
            rows.append({"type": "subtask", "status": "completed", "selected": {"model": {"provider": GEMINI[0], "id": GEMINI[1]}},
                         "usage": usage(100, 0, 10), "reconciliation": {"costUsd": 0.000055}})
            cost += 0.000055
        trace.write_text("\n".join(json.dumps(row) for row in rows) + "\n")
        (directory / "jobs/benchmark-summary.json").write_text(json.dumps({"tasks": [{
            "taskId": task, "mode": mode, "outcome": outcome, "reward": int(outcome == "passed"), "accountingComplete": True,
            "referenceUsd": cost if recorded is None else recorded, "agentWallMs": 10000, "trialWallMs": 20000, "switches": 0}]}))
        (directory / "monitor.json").write_text(json.dumps({"aborted": [], "postRunViolations": []}))
        (directory / "head.txt").write_text(head + "\n")
        (directory / "worktree.patch").write_text("")
        files = [path for path in directory.rglob("*") if path.is_file()]
        (directory / "SHA256SUMS").write_text("".join(
            f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.relative_to(directory)}\n" for path in files))
        return directory

    def all_trials(self):
        for task in ("t1", "t2"):
            for mode in ("A", "B", "Best"):
                self.trial(f"{task}-{mode}", task, mode, outcome="failed" if (task, mode) == ("t2", "B") else "passed",
                           child=(task, mode) == ("t1", "Best"))

    def run_main(self, *extra):
        printed = io.StringIO()
        with redirect_stdout(printed):
            collect.main(["--input", str(self.input), "--ids", str(self.root / "ids.txt"), "--output", str(self.out), *extra])
        return printed.getvalue()

    def test_writes_every_configuration_and_counts_failed_attempts_in_cost_per_pass(self):
        self.all_trials()
        self.run_main("--write")
        text = (self.out / "RESULTS.md").read_text()
        # B spent 2 x $0.000565 for one pass.
        self.assertIn("| B: Gemini 3.5 Flash-Lite, low | 1/2 | $0.00113 |", text)
        self.assertIn("evidence/official-76a1475/README.md", text)
        self.assertIn("Total reference cost: Best was **worse than** A", text)
        self.assertEqual(len(list((self.out / "runs").glob("*/*/benchmark-summary.json"))), 6)
        last = json.loads((self.out / "traces/t1.jsonl").read_text().splitlines()[-1])
        self.assertEqual((last["type"], last["outcome"]), ("task_outcome", "passed"))
        with self.assertRaisesRegex(ValueError, "never overwritten"):
            self.run_main("--write")

    def refuses(self, pattern, *extra):
        with self.assertRaisesRegex(ValueError, pattern):
            self.run_main("--write", *extra)
        self.assertFalse((self.out / "RESULTS.md").exists())

    def test_refuses_missing_trials(self):
        self.trial("only", "t1", "A")
        self.refuses("Missing trials: t1 B")

    def test_refuses_repeats_unless_the_replaced_attempt_is_named(self):
        self.all_trials()
        self.trial("t1-A-r2", "t1", "A")
        self.refuses("Two attempts")
        self.assertIn("`t1-A`: passed. provider outage", self.run_main("--superseded", "t1-A=provider outage"))

    def test_refuses_mixed_code(self):
        self.all_trials()
        self.trial("t1-A-r2", "t1", "A", head="other")
        self.refuses("different commits", "--superseded", "t1-A=x")

    def test_refuses_changed_evidence_and_costs_that_do_not_follow_from_usage(self):
        self.all_trials()
        self.trial("bad", "t1", "A", recorded=9.0)
        self.refuses("receipt says 9.0", "--superseded", "t1-A=x")
        (self.input / "bad/head.txt").write_text("changed\n")
        self.refuses("Checksum mismatch", "--superseded", "t1-A=x")


if __name__ == "__main__":
    unittest.main()
