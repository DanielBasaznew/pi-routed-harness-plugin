import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import yaml
from harbor.agents.factory import AgentFactory
from harbor.agents.installed.pi import Pi
from harbor.cli.config_validation import validate_job_config
from harbor.environments.docker.docker import DockerEnvironment
from harbor.models.job.config import JobConfig
from harbor.models.task.config import NetworkMode, NetworkPolicy, TaskConfig

from benchmark_config import MODES, PROVIDER_HOSTS, benchmark_overlay, code_revision_snapshot
from benchmark_results import summarize_trial, write_summary
from harbor_adapter import AUTH_DIR, CODING_MODEL, RoutedHarnessPi, STAGE


spec = importlib.util.spec_from_file_location("benchmark_launcher", Path(__file__).resolve().parents[1] /
                                             "scripts/harbor-benchmark.py")
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class BenchmarkTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.manifests = self.root / "manifests"
        self.manifests.mkdir()
        self.policy = self.root / "policy.json"
        self.policy.write_bytes((Path(__file__).resolve().parents[1] / "harbor_coding_smoke/hosted-policy.json").read_bytes())
        self.manifest = self.manifests / "fixture.json"
        self.manifest.write_text(json.dumps({"workdir": "/testbed",
                                            "repository": {"readRoots": ["src"], "editRoots": ["src"]},
                                            "tests": {"check": {"runner": "pytest", "path": "src/test.py"}},
                                            "deadlineMs": 5000, "maxTurns": 8}))
        self.overlay = self.root / "security.yaml"
        self.overlay.write_text(yaml.safe_dump(benchmark_overlay()))

    def make_task(self):
        source = self.root / "materialized/fixture"
        (source / "tests").mkdir(parents=True)
        (source / "environment").mkdir()
        (source / "tests/test.sh").write_text("#!/bin/sh\n")
        (source / "environment/Dockerfile").write_text("FROM ubuntu:latest\n")
        (source / "instruction.md").write_text("Synthetic benchmark repair")
        (source / "task.toml").write_text('schema_version = "1.4"\n[task]\nname = "swe-rebench/fixture"\n'
                                         '[environment]\nnetwork_mode="public"\n'
                                         '[agent]\nnetwork_mode="public"\n[verifier]\nnetwork_mode="public"\n')
        stages = self.root / "staged"
        launcher.stage_tasks(["fixture"], source.parent, self.manifests, stages)
        return stages / "fixture"

    async def test_staged_config_and_identical_mode_controls(self):
        staged = self.make_task()
        task = TaskConfig.model_validate_toml((staged / "task.toml").read_text())
        self.assertTrue(all(section.network_mode == NetworkMode.NO_NETWORK
                            for section in (task.environment, task.agent, task.verifier)))
        self.assertEqual(task.environment.workdir, "/testbed")
        self.assertEqual(task.agent.user, "root")
        self.assertTrue((staged / "tests/test.sh").stat().st_mode & 0o111)
        flags = []
        for mode in MODES:
            options = {"benchmark_mode": mode, "benchmark_manifests": str(self.manifests),
                       "benchmark_policy": str(self.policy), "credential_file": "/tmp/mock-auth.json"}
            job = JobConfig.model_validate({"agents": [{"import_path": "harbor_adapter:RoutedHarnessPi",
                                                       "model_name": CODING_MODEL, "kwargs": options}]})
            self.assertEqual((await validate_job_config(job)).errors, [])
            self.assertIs(AgentFactory.get_agent_class_from_config(job.agents[0]), RoutedHarnessPi)
            adapter = RoutedHarnessPi(logs_dir=self.root, model_name=CODING_MODEL, **options)
            flags.append(adapter.build_cli_flags())
            self.assertEqual(adapter.model_connection.env["ROUTED_HARNESS_BENCHMARK_MODE"], mode)
            cmd = launcher.command_for("harbor", staged.parent, self.manifests, self.policy, self.overlay,
                                       self.root / "jobs", mode)
            self.assertEqual([cmd[i + 1] for i, word in enumerate(cmd) if word == "--allow-agent-host"],
                             list(PROVIDER_HOSTS))
        self.assertEqual(len(set(flags)), 1)
        self.assertIn("task_patch", flags[0])
        self.assertIn("task_delegate", flags[0])
        self.assertIn("--no-mcp", flags[0])
        self.assertNotIn("fixture.ts", flags[0])

    async def test_configure_stages_benchmark_artifacts_and_run_cleans_credentials_on_failure(self):
        staged = self.make_task()
        environment = Mock(spec=DockerEnvironment)
        environment.environment_dir = staged / "environment"
        environment.extra_docker_compose_paths = [self.overlay]
        environment._mounts = [{"target": "/logs/artifacts"}]
        environment.network_policy = NetworkPolicy(network_mode=NetworkMode.NO_NETWORK)
        environment.upload_file = AsyncMock()
        environment.upload_dir = AsyncMock()
        environment.default_user = "root"
        adapter = RoutedHarnessPi(logs_dir=self.root, model_name=CODING_MODEL, benchmark_mode="Best",
                                  benchmark_manifests=str(self.manifests), benchmark_policy=str(self.policy),
                                  credential_file="/tmp/mock-auth.json")
        adapter.exec_as_agent = AsyncMock()
        adapter.exec_as_root = AsyncMock()
        await adapter.configure(environment)
        environment.upload_file.assert_any_await(self.manifest, f"{STAGE}/manifest.json")
        environment.upload_file.assert_any_await(self.policy, f"{STAGE}/policy.json")
        self.assertTrue(any(
            f"test -f {STAGE}/policy.json" in call.kwargs.get("command", "")
            and f"test -f {STAGE}/manifest.json" in call.kwargs.get("command", "")
            and "parsePolicy" in call.kwargs.get("command", "")
            and "CodingTask" in call.kwargs.get("command", "")
            and f"--extension {STAGE}/src/index.ts --list-models" in call.kwargs.get("command", "")
            and "ROUTED_HARNESS_MODE=coding" in call.kwargs.get("command", "")
            for call in adapter.exec_as_agent.await_args_list
        ))
        environment.network_policy = NetworkPolicy(network_mode=NetworkMode.ALLOWLIST, allowed_hosts=list(PROVIDER_HOSTS))
        with patch("harbor_adapter.upload_auth", new_callable=AsyncMock) as upload, patch.object(
            Pi, "run", new_callable=AsyncMock, side_effect=RuntimeError("mock interruption")
        ):
            with self.assertRaisesRegex(RuntimeError, "mock interruption"):
                await adapter.run("Synthetic benchmark repair", environment, SimpleNamespace())
            upload.assert_awaited_once_with(environment, Path("/tmp/mock-auth.json"), f"{AUTH_DIR}/auth.json")
        adapter.exec_as_root.assert_awaited_with(environment, command=f"rm -rf -- {AUTH_DIR}")

    def test_export_reconciles_and_rejects_a_pinned_mismatch(self):
        jobs = self.root / "jobs"
        trial = jobs / "job/fixture__trial"
        trace = trial / "artifacts/logs/artifacts/routed-harness"
        (trace / "ledger").mkdir(parents=True)
        (trial / "agent").mkdir()
        (trial / "agent/trajectory.json").write_text("{}")
        result = trial / "result.json"
        result.write_text(json.dumps({"task_name": "swe-rebench/fixture", "verifier_result": {"rewards": {"reward": 1.0}},
                                      "agent_execution": {"started_at": "2026-01-01T00:00:00Z",
                                                          "finished_at": "2026-01-01T00:00:01Z"}}))
        tokens = {"input": 42, "cacheRead": 5, "output": 3, "cacheWrite": 1}
        call = {"type": "call", "benchmarkMode": "A", "dispatched": {"provider": "openai-codex", "id": "gpt-6.2-sol"},
                "effectiveThinkingLevel": "medium", "switched": False, "usage": tokens, "latencyMs": 20,
                "reconciliation": {"source": "published_reference_estimate", "costUsd": 0.0001195}}
        receipt = {"type": "task_receipt", "benchmarkMode": "A", "taskId": "fixture-journal",
                   "budget": {"tokens": tokens}, "referenceBudget": {"estimatedUsd": 0.0001195},
                   "actualBillingUsd": None, "accountingComplete": True}
        (trace / "ledger/fixture-journal.jsonl").write_text(json.dumps({"budget": {"tokens": tokens,
            "referenceEstimatedUsd": 0.0001195}, "pendingRequestIds": [], "reservations": []}))
        file = trace / "trace.jsonl"
        file.write_text("\n".join(map(json.dumps, [call, receipt])))
        row = summarize_trial(result, "A")
        self.assertEqual((row["outcome"], row["agentWallMs"], row["medianCallLatencyMs"]), ("passed", 1000, 20))
        self.assertEqual(row["tokens"], {"uncachedInput": 42, "cachedInput": 5, "output": 3, "cacheWrites": 1})
        self.assertTrue(row["accountingComplete"] and row["trajectoryExported"])
        self.assertIsNone(row["actualBillingUsd"])
        self.assertEqual(row["costUsd"], {"uncachedInput": "0.00008400", "cachedInput": "0.00000050", "cacheWrites": "0.00000500",
                                          "output": "0.00003000", "total": "0.00011950"})
        path, complete = write_summary(jobs, ["fixture"], "A")
        totals = json.loads(path.read_text())["totals"]
        self.assertTrue(complete and totals["accountingComplete"])
        self.assertEqual((totals["tokens"], totals["costUsd"]), (row["tokens"], row["costUsd"]))
        self.assertEqual(totals["costPerPassedTaskUsd"], "0.00011950")
        # A planned task without a result keeps the total a lower bound.
        partial = json.loads(write_summary(jobs, ["fixture", "absent"], "A")[0].read_text())["totals"]
        self.assertEqual((partial["lowerBound"], partial["tasksWithUsage"], partial["costPerPassedTaskUsd"]), (True, 1, None))
        # Delegated children are inside the receipt but are not parent calls.
        child = {"type": "subtask", "selected": {"model": {"provider": "google", "id": "gemini-3.5-flash-lite"}},
                 "usage": {"input": 10, "cacheRead": 0, "cacheWrite": 0, "output": 2}}
        file.write_text("\n".join(map(json.dumps, [call, child, receipt])))
        self.assertEqual(summarize_trial(result, "A")["reconciliation"]["problems"], ["token_mismatch", "cost_mismatch"])
        both = {**tokens, "input": 52, "output": 5}
        spent = 0.0001195 + (10 * 0.3 + 2 * 2.5) / 1e6
        merged = {**receipt, "budget": {"tokens": both}, "referenceBudget": {"estimatedUsd": spent}}
        ledger = trace / "ledger/fixture-journal.jsonl"
        saved = ledger.read_text()
        ledger.write_text(json.dumps({"budget": {"tokens": both, "referenceEstimatedUsd": spent}, "pendingRequestIds": [], "reservations": []}))
        file.write_text("\n".join(map(json.dumps, [call, child, merged])))
        row = summarize_trial(result, "A")
        self.assertTrue(row["accountingComplete"] and row["reconciliation"]["exact"])
        self.assertEqual((row["costUsd"]["total"], row["reconciliation"]["outsideParentCalls"]), ("0.00012750", 1))
        # A receipt that claims more than its calls show is never reported as complete.
        ledger.write_text(saved)
        wrong = {**call, "usage": {**tokens, "output": 4}}
        file.write_text("\n".join(map(json.dumps, [wrong, receipt])))
        row = summarize_trial(result, "A")
        self.assertFalse(row["accountingComplete"])
        self.assertEqual(row["reconciliation"]["problems"], ["call_cost_mismatch", "token_mismatch", "cost_mismatch"])
        # A failed provider call without usage stays unknown.
        lost = {**call, "usage": None, "reconciliation": {"source": "unknown", "costUsd": None}}
        file.write_text("\n".join(map(json.dumps, [call, lost, {**receipt, "accountingComplete": False}])))
        row = summarize_trial(result, "A")
        self.assertEqual((row["accountingComplete"], row["reconciliation"]["callsWithoutUsage"], row["costUsd"]["total"]), (False, 1, "0.00011950"))
        call["effectiveThinkingLevel"] = "low"
        file.write_text("\n".join(map(json.dumps, [call, receipt])))
        with self.assertRaisesRegex(ValueError, "Pinned benchmark"):
            summarize_trial(result, "A")

    def test_tuning_policy_passes_benchmark_validation_with_read_cache(self):
        root = Path(__file__).resolve().parents[1]
        tuned = json.loads((root / "benchmark-tuning-policy.json").read_text())
        config = __import__("benchmark_config")
        validated = config.read_policy(root / "benchmark-tuning-policy.json")
        self.assertEqual(validated["referenceCostCeilingUsd"], tuned["referenceCostCeilingUsd"])
        for card in validated["rateCards"]:
            self.assertEqual(card["cacheMode"], "read")
            self.assertEqual(card["ttlMs"], 300000)

class PracticeConfiguration(unittest.TestCase):
    root = Path(__file__).resolve().parents[1]

    def test_practice_policy_and_settings_agree(self):
        import benchmark_config as config
        policy = config.read_policy(self.root / "benchmark-practice-policy.json")
        chosen = config.settings_for_policy(policy, self.root / "harbor_smoke/settings.json", self.root / "benchmark-practice-settings.json")
        self.assertEqual(chosen.name, "benchmark-practice-settings.json")
        frozen = config.read_policy(self.root / "benchmark-tuning-policy.json")
        self.assertEqual(config.settings_for_policy(frozen, self.root / "harbor_smoke/settings.json", self.root / "benchmark-practice-settings.json").name, "settings.json")

    def test_mismatched_or_unsafe_settings_are_rejected(self):
        import json, tempfile
        import benchmark_config as config
        policy = config.read_policy(self.root / "benchmark-practice-policy.json")
        for bad in ({"transport": "sse", "retry": {"enabled": True, "maxRetries": 5, "provider": {"maxRetries": 0}}},
                    {"transport": "sse", "retry": {"enabled": True, "maxRetries": 2, "provider": {"maxRetries": 1}}},
                    {"transport": "websocket", "retry": {"enabled": True, "maxRetries": 2, "provider": {"maxRetries": 0}}}):
            with tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "s.json"
                path.write_text(json.dumps(bad))
                with self.assertRaises(ValueError):
                    config.settings_for_policy(policy, self.root / "harbor_smoke/settings.json", path)

    def test_invalid_practice_sections_are_rejected(self):
        import json, tempfile
        import benchmark_config as config
        base = json.loads((self.root / "benchmark-practice-policy.json").read_text())
        for patch in ({"retry": {"maxAttempts": 9, "maxWaitMs": 1000}},
                      {"rateLimits": [{"provider": "anthropic", "requestsPerMinute": 5}]},
                      {"rateLimits": [{"provider": "google"}]},
                      {"reservation": {"inputSafetyMultiplier": 0.5, "maxOutputTokens": 1024}},
                      {"reservation": {"inputSafetyMultiplier": 1.5, "maxOutputTokens": 10}}):
            with tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "p.json"
                path.write_text(json.dumps({**base, **patch}))
                with self.assertRaises(ValueError):
                    config.read_policy(path)
