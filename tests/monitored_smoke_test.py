import importlib.util
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("monitored_smoke", ROOT / "scripts/monitored-smoke.py")
monitor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(monitor)
SECRET = b"synthetic-secret-value"


def trace(*rows):
    return ["\n".join(json.dumps(row) for row in rows).encode()]


def call(spend=0.0, unknown=0, failure=None):
    return {"type": "call", "failure": failure, "budgetAfter": {"unknownCalls": unknown, "referenceEstimatedUsd": spend}}


class StopConditions(unittest.TestCase):
    def check(self, traces, logs=(), blobs=()):
        return monitor.violations(traces, list(logs), list(blobs), [SECRET])

    def test_clean_run(self):
        self.assertEqual(self.check(trace(call(0.1), call(0.2))), [])

    def test_each_condition(self):
        failed = call(failure={"kind": "uncertain"})
        for traces, expected in (
            (trace(call(unknown=1)), "unknown_accounting_call"),
            (trace({"type": "call_unobserved"}), "unknown_accounting_call"),
            (trace({"type": "reservation_breach"}), "reservation_breach"),
            (trace({"type": "route_blocked", "rejectedBy": ["budget_unknown"]}), "budget_unknown_block"),
            (trace(call(0.6)), "spend_limit_before_first_test"),
            (trace(failed, failed, failed), "too_many_provider_failures"),
        ):
            self.assertEqual(self.check(traces), [expected])
        self.assertEqual(self.check(trace(failed, failed)), [])
        self.assertEqual(self.check(trace(call(0.6)), logs=[b'{"toolName":"task_test"}']), [])

    def test_a_held_overload_is_not_a_stop_but_counts_towards_spend_limits(self):
        held = {"type": "call", "failure": {"kind": "overloaded"},
                "budgetAfter": {"unknownCalls": 0, "unverifiedCalls": 1, "unverifiedBoundUsd": 0.4, "referenceEstimatedUsd": 0.05}}
        self.assertEqual(self.check(trace(held)), [])
        self.assertEqual(monitor.held_calls(trace(held)), {"calls": 1, "estimatedUpperUsd": 0.4})
        held["budgetAfter"]["referenceEstimatedUsd"] = 0.2
        self.assertEqual(self.check(trace(held)), ["spend_limit_before_first_test"])

    def test_total_spend_limit_applies_after_the_first_test(self):
        log = [b'{"toolName":"task_test"}']
        self.assertEqual(monitor.violations(trace(call(1.2)), log, [], [SECRET], max_spend=1.0), ["spend_limit"])
        self.assertEqual(monitor.violations(trace(call(0.9)), log, [], [SECRET], max_spend=1.0), [])

    def test_credential_exposure_anywhere(self):
        for kwargs in ({"traces": [SECRET]}, {"traces": [], "logs": [SECRET]}, {"traces": [], "blobs": [b"x" + SECRET]}):
            self.assertEqual(self.check(**kwargs), ["credential_exposure"])

    def test_secret_values_cover_every_provider_and_skip_metadata(self):
        values = monitor.secret_values({"google": {"type": "api_key", "key": "k" * 12},
                                        "openai-codex": {"type": "oauth", "access": "a" * 12, "refresh": "r" * 12,
                                                         "accountId": "i" * 12, "expires": 1}})
        self.assertEqual(len(values), 4)

    def test_only_this_tasks_resources_are_candidates_for_cleanup(self):
        names = ["my_task__abc__env-main-1", "my_task__abc__env_default", "supabase_db", "other__x__env-main-1"]
        self.assertEqual(monitor.trial_resources(names, "My_Task"), names[:2])


class Inputs(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.dir = Path(directory.name)
        (self.dir / "ids.txt").write_text("task\n")
        (self.dir / "task.json").write_text(json.dumps({"deadlineMs": 1000}))
        (self.dir / "auth.json").write_text(json.dumps({"google": {"type": "api_key", "key": "synthetic-key-123"}}))

    def args(self, output, *extra):
        return ["--mode", "Best", "--ids", str(self.dir / "ids.txt"), "--tasks", str(self.dir), "--manifests", str(self.dir),
                "--policy", str(self.dir / "p.json"), "--output", str(output), "--credential-file", str(self.dir / "auth.json"), *extra]

    def test_without_execute_nothing_is_launched_or_written(self):
        out = self.dir / "evidence"
        with patch.object(monitor.subprocess, "Popen", side_effect=AssertionError("launched")), redirect_stdout(io.StringIO()):
            self.assertEqual(monitor.main(self.args(out)), 0)
        self.assertFalse(out.exists())

    def test_existing_evidence_and_checkout_paths_are_refused(self):
        for out in (self.dir, ROOT / "evidence-new"):
            with self.assertRaises(SystemExit), redirect_stderr(io.StringIO()):
                monitor.main(self.args(out, "--execute"))

    def test_abort_interrupts_the_trial_and_seals_evidence_without_leaking(self):
        out = self.dir / "evidence"

        class Trial:
            pid, returncode = 4321, None

            def __init__(self, *args, **kwargs):
                job = out / "jobs/x"
                job.mkdir(parents=True)
                (job / "trace.jsonl").write_bytes(trace(call(unknown=1))[0])

            def poll(self):
                return self.returncode

            def wait(self, timeout=None):
                self.returncode = -2

        with patch.object(monitor.subprocess, "Popen", Trial), patch.object(monitor, "docker", return_value=""), \
                patch.object(monitor, "git", return_value="abc\n"), patch.object(monitor.os, "killpg") as kill, \
                redirect_stdout(io.StringIO()) as printed:
            self.assertEqual(monitor.main(self.args(out, "--execute")), 1)
        kill.assert_called_once_with(4321, monitor.signal.SIGINT)
        self.assertEqual(json.loads((out / "monitor.json").read_text())["aborted"], ["unknown_accounting_call"])
        self.assertIn("monitor.json", (out / "SHA256SUMS").read_text())
        for path in out.rglob("*"):
            if path.is_file():
                self.assertNotIn(b"synthetic-key-123", path.read_bytes())
        self.assertNotIn("synthetic-key-123", printed.getvalue())

    def test_an_operator_interrupt_still_stops_the_trial_and_seals_evidence(self):
        out = self.dir / "evidence"

        class Trial:
            pid, returncode = 4321, None

            def __init__(self, *args, **kwargs):
                pass

            def poll(self):
                return self.returncode

            def wait(self, timeout=None):
                self.returncode = -2

        with patch.object(monitor.subprocess, "Popen", Trial), patch.object(monitor, "docker", return_value=""), \
                patch.object(monitor, "git", return_value="abc\n"), patch.object(monitor.os, "killpg") as kill, \
                patch.object(monitor.signal, "signal"), patch.object(monitor.time, "sleep", side_effect=KeyboardInterrupt), \
                redirect_stdout(io.StringIO()):
            self.assertEqual(monitor.main(self.args(out, "--execute")), 1)
        kill.assert_called_once()
        self.assertEqual(json.loads((out / "monitor.json").read_text())["aborted"], ["operator_interrupt"])
        self.assertTrue((out / "SHA256SUMS").is_file())

    def test_one_id_can_be_selected_from_a_longer_list(self):
        (self.dir / "ids.txt").write_text("other\ntask\n")
        with redirect_stdout(io.StringIO()) as printed:
            self.assertEqual(monitor.main(self.args(self.dir / "new", "--task-id", "task")), 0)
        self.assertIn("one trial of task", printed.getvalue())
        for extra in ((), ("--task-id", "absent")):
            with self.assertRaises(SystemExit), redirect_stderr(io.StringIO()):
                monitor.main(self.args(self.dir / "new", *extra))


if __name__ == "__main__":
    unittest.main()
