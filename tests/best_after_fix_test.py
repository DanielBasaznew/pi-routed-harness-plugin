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

    def fake_trial(self, argv, call=True):
        out, task = Path(argv[argv.index("--output") + 1]), argv[argv.index("--task-id") + 1]
        self.assertIn("--observe-only", argv)
        self.started.append(task)
        trial = out / "jobs/date" / task
        logs = trial / "artifacts/logs/artifacts/routed-harness"
        logs.mkdir(parents=True)
        if call:
            (logs / "trace.jsonl").write_text(json.dumps({"type": "call", "home": str(Path.home())}) + "\n")
            (trial / "result.json").write_text("{}")
        (out / "monitor.json").write_text(json.dumps({"aborted": [], "postRunViolations": []}))

    def run_main(self, *extra, trial=None):
        args = ["--output", str(self.dir / "out"), "--backup", str(self.dir / "backup"), "--tasks",
                str(self.dir / "tasks"), "--credential-file", str(self.auth), *extra]
        clean = lambda *a: "" if a[0] == "status" else "abc123\n"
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

    def test_a_task_that_sent_nothing_is_set_aside_and_can_run(self):
        self.assertEqual(self.run_main("--execute", trial=lambda argv: self.fake_trial(argv, call=False)), 1)
        (self.dir / "backup" / f"{IDS[0]}.tar.gz").unlink()
        self.assertEqual(self.run_main("--execute"), 0)
        self.assertTrue((self.dir / "out" / f"{IDS[0]}.not-dispatched-1").is_dir())
        self.assertEqual(self.started, [IDS[0], *IDS])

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
        with self.assertRaises(ValueError):
            runner.export(self.dir / "out", destination, secrets, IDS)


if __name__ == "__main__":
    unittest.main()
