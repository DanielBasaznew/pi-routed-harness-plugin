import importlib.util
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("best_after_fix", ROOT / "scripts/best-after-fix.py")
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
SECRET = "synthetic-secret-value"
IDS = (ROOT / "HELDOUT.md").read_text().split()


class BestAfterFix(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.auth = self.dir / "auth.json"
        self.auth.write_text(json.dumps({"google": {"key": SECRET}}))
        for task in IDS:
            (self.dir / "tasks" / task).mkdir(parents=True)
            (self.dir / "tasks" / task / "task.toml").write_text("")
        self.started = []

    def fake_trial(self, argv, call=True, pending=False, sealed=True, aborted=()):
        out, task = Path(argv[argv.index("--output") + 1]), argv[argv.index("--task-id") + 1]
        self.assertIn("--observe-only", argv)
        self.assertEqual(argv[argv.index("--mode") + 1], "Best")
        self.started.append(task)
        trial = out / "jobs/date" / task
        logs = trial / "artifacts/logs/artifacts/routed-harness"
        (logs / "ledger").mkdir(parents=True)
        (trial / "result.json").write_text("{}")  # Harbor also writes one when the environment fails to start
        row = {"pendingRequestIds": ["first"] if pending else []}
        (logs / "ledger/id.jsonl").write_text(json.dumps(row) + "\n")
        if call:
            failure = {"kind": "overloaded", "status": 503}
            (logs / "trace.jsonl").write_text(json.dumps({"type": "call", "home": str(Path.home()), "failure": failure,
                                                          "selected": {"id": "model"}}) + "\n")
        if sealed:
            (out / "monitor.json").write_text(json.dumps({"aborted": list(aborted), "postRunViolations": []}))

    def run_main(self, *extra, trial=None, head="abc123", status=""):
        args = ["--output", str(self.dir / "out"), "--backup", str(self.dir / "backup"), "--tasks",
                str(self.dir / "tasks"), "--credential-file", str(self.auth), *extra]
        clean = lambda *a: status if a[0] == "status" else head + "\n"
        with patch.object(runner.monitor, "main", trial or self.fake_trial), \
                patch.object(runner.monitor, "git", clean), patch.object(runner, "memory_backed", lambda *a: False), \
                redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            return runner.main(args)

    def test_dry_run_starts_nothing(self):
        self.assertEqual(self.run_main(), 0)
        self.assertEqual(self.started, [])
        self.assertFalse((self.dir / "out").exists())

    def test_each_task_runs_once_with_a_verified_backup(self):
        self.assertEqual(self.run_main("--execute"), 0)
        self.assertEqual(self.run_main("--execute"), 0)
        self.assertEqual(self.started, IDS)
        self.assertEqual(len(list((self.dir / "backup").glob("*.tar.gz"))), 5)

    def test_a_task_that_sent_nothing_is_kept_backed_up_and_can_run(self):
        self.assertEqual(self.run_main("--execute", trial=lambda argv: self.fake_trial(argv, call=False)), 1)
        self.assertEqual(self.run_main("--execute"), 0)
        self.assertTrue((self.dir / "out" / f"{IDS[0]}.not-dispatched-1").is_dir())
        self.assertEqual(self.started, [IDS[0], *IDS])
        self.assertEqual(len(list((self.dir / "backup").glob("*.tar.gz"))), 6)

    def test_a_first_call_cut_off_in_flight_is_never_repeated(self):
        cut = lambda argv: self.fake_trial(argv, call=False, pending=True, aborted=["operator_interrupt"])
        self.assertEqual(self.run_main("--execute", trial=cut), 1)
        self.assertEqual(self.run_main("--execute"), 0)
        self.assertEqual(self.started, IDS)

    def test_a_killed_runner_leaves_an_attempt_that_is_not_repeated(self):
        def killed(argv):
            self.fake_trial(argv, call=False, sealed=False)
            raise KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            self.run_main("--execute", trial=killed)
        self.assertEqual(self.run_main("--execute"), 0)
        self.assertEqual(self.started, IDS)
        self.assertEqual(runner.describe(self.dir / "out", IDS[0])["outcome"], "aborted")

    def test_a_failed_or_aborted_task_does_not_stop_the_others_and_is_not_repeated(self):
        limit = lambda argv: self.fake_trial(argv, aborted=["wall_clock_limit"])
        self.assertEqual(self.run_main("--execute", trial=limit), 0)
        self.assertEqual(self.run_main("--execute"), 0)
        self.assertEqual(self.started, IDS)

    def test_a_commit_change_stops_the_evaluation(self):
        self.run_main("--execute", trial=lambda argv: self.fake_trial(argv, aborted=["operator_interrupt"]))
        with self.assertRaises(SystemExit):
            self.run_main("--execute", head="other")
        with self.assertRaises(SystemExit):
            self.run_main("--execute", status="?? src/new.ts")
        self.assertEqual(self.started, IDS[:1])

    def test_a_partial_backup_is_redone_and_a_damaged_one_is_reported(self):
        (self.dir / "backup").mkdir()
        (self.dir / "backup" / f"{IDS[0]}.tar.gz.partial").write_text("cut off")
        self.assertEqual(self.run_main("--execute"), 0)
        self.assertFalse(list((self.dir / "backup").glob("*.partial")))
        (self.dir / "backup" / f"{IDS[0]}.tar.gz").write_text("damaged")
        with self.assertRaises(ValueError):
            self.run_main("--execute")

    def test_memory_backed_directories_are_recognised(self):
        mounts = "/dev/sdd / ext4 rw 0 0\nnone /tmp tmpfs rw 0 0\n"
        self.assertTrue(runner.memory_backed(Path("/tmp/x/y"), mounts))
        self.assertFalse(runner.memory_backed(Path("/srv/x"), mounts))

    def test_export_redacts_home_and_refuses_credentials_and_overwrites(self):
        self.run_main("--execute")
        destination = self.dir / "checkout"
        secrets = runner.monitor.secret_values(json.loads(self.auth.read_text()))
        leak = self.dir / "out" / IDS[0] / "jobs/date" / IDS[0] / "result.json"
        leak.write_text(SECRET)
        with self.assertRaises(ValueError):
            runner.export(self.dir / "out", destination, secrets, IDS)
        self.assertFalse(destination.exists())
        leak.write_text("{}")
        runner.export(self.dir / "out", destination, secrets, IDS)
        exported = (destination / "traces/best-after-fix" / f"{IDS[0]}.jsonl").read_text()
        self.assertNotIn(str(Path.home()), exported)
        outcomes = json.loads((destination / "runs/best-after-fix/outcomes.json").read_text())
        self.assertEqual([row["taskId"] for row in outcomes], IDS)
        self.assertEqual(outcomes[0]["providerFailures"][0]["status"], 503)
        with self.assertRaises(ValueError):
            runner.export(self.dir / "out", destination, secrets, IDS)


if __name__ == "__main__":
    unittest.main()
