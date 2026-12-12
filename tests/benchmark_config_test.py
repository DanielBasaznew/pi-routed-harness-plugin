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

cal_spec = importlib.util.spec_from_file_location("latency_calibrator", Path(__file__).resolve().parents[1] /
                                                 "scripts/calibrate-latency.py")
calibrator = importlib.util.module_from_spec(cal_spec)
cal_spec.loader.exec_module(calibrator)

del_spec = importlib.util.spec_from_file_location("delegate_verifier", Path(__file__).resolve().parents[1] /
                                                 "scripts/hosted-delegate-verify.py")
delegate_verifier = importlib.util.module_from_spec(del_spec)
del_spec.loader.exec_module(delegate_verifier)


comp_spec = importlib.util.spec_from_file_location("compare_adaptive", Path(__file__).resolve().parents[1] /
                                                      "scripts/compare-adaptive-experiment.py")
comparer = importlib.util.module_from_spec(comp_spec)
comp_spec.loader.exec_module(comparer)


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
                "reconciliation": {"source": "published_reference_estimate", "costUsd": 0.001}}
        receipt = {"type": "task_receipt", "benchmarkMode": "A", "taskId": "fixture-journal",
                   "budget": {"tokens": tokens}, "referenceBudget": {"estimatedUsd": 0.001},
                   "actualBillingUsd": None, "accountingComplete": True}
        (trace / "ledger/fixture-journal.jsonl").write_text(json.dumps({"budget": {"tokens": tokens,
            "referenceEstimatedUsd": 0.001}, "pendingRequestIds": [], "reservations": []}))
        file = trace / "trace.jsonl"
        file.write_text("\n".join(map(json.dumps, [call, receipt])))
        row = summarize_trial(result, "A")
        self.assertEqual((row["outcome"], row["agentWallMs"], row["medianCallLatencyMs"]), ("passed", 1000, 20))
        self.assertEqual(row["tokens"], {"uncachedInput": 42, "cachedInput": 5, "output": 3, "cacheWrites": 1})
        self.assertTrue(row["accountingComplete"] and row["trajectoryExported"])
        self.assertIsNone(row["actualBillingUsd"])
        self.assertTrue(write_summary(jobs, ["fixture"], "A")[1])
        call["effectiveThinkingLevel"] = "low"
        file.write_text("\n".join(map(json.dumps, [call, receipt])))
        with self.assertRaisesRegex(ValueError, "Pinned benchmark"):
            summarize_trial(result, "A")

    def test_latency_calibration_parses_real_duration_and_preserves_existing_policy(self):
        jsonl = "\n".join([
            json.dumps({"type": "session"}),
            json.dumps({"type": "message_end", "message": {
                "role": "assistant", "provider": "openai-codex", "model": "gpt-6.2-sol",
                "stopReason": "stop", "durationMs": 4123.6,
            }}),
        ])
        self.assertEqual(calibrator.parse_pi_duration(jsonl, "openai-codex", "gpt-6.2-sol"), 4124)
        policy = json.loads(self.policy.read_text())
        merged = calibrator.merge_latency_baselines(policy, [
            {"provider": "openai-codex", "id": "gpt-6.2-sol", "thinkingLevel": "high", "estimatedMs": 4124, "samples": 1},
            {"provider": "google", "id": "gemini-3.5-flash-lite", "thinkingLevel": "medium", "estimatedMs": 1890, "samples": 1},
        ])
        self.assertEqual(merged["latencyTargetMs"], policy["latencyTargetMs"])
        self.assertEqual(len(merged["latencyBaselines"]), 4)
        self.assertEqual(
            {(e["provider"], e["id"], e["thinkingLevel"]): e["estimatedMs"] for e in merged["latencyBaselines"]},
            {
                ("google", "gemini-3.5-flash-lite", "low"): 2508,
                ("openai-codex", "gpt-6.2-sol", "medium"): 3511,
                ("openai-codex", "gpt-6.2-sol", "high"): 4124,
                ("google", "gemini-3.5-flash-lite", "medium"): 1890,
            },
        )
        with self.assertRaisesRegex(ValueError, "durationMs"):
            calibrator.parse_pi_duration(json.dumps({"type": "message_end", "message": {
                "role": "assistant", "provider": "google", "model": "gemini-3.5-flash-lite", "stopReason": "stop",
            }}), "google", "gemini-3.5-flash-lite")

    def test_harbor_subprocess_env_forwards_docker_context_and_excludes_secrets(self):
        env = launcher.harbor_subprocess_env({
            "HOME": "/home/test", "PATH": "/usr/bin",
            "DOCKER_HOST": "unix:///tmp/custom.sock", "DOCKER_CONTEXT": "desktop-linux",
            "XDG_RUNTIME_DIR": "/run/user/1000", "WSL_INTEROP": "/run/WSL/1_interop",
            "GEMINI_API_KEY": "secret", "OPENAI_API_KEY": "secret",
        })
        self.assertEqual(env["DOCKER_HOST"], "unix:///tmp/custom.sock")
        self.assertEqual(env["DOCKER_CONTEXT"], "desktop-linux")
        self.assertEqual(env["XDG_RUNTIME_DIR"], "/run/user/1000")
        self.assertEqual(env["WSL_INTEROP"], "/run/WSL/1_interop")
        self.assertNotIn("GEMINI_API_KEY", env)
        self.assertNotIn("OPENAI_API_KEY", env)

    async def test_configure_normalizes_0600_policy_and_manifest_to_0644_for_upload(self):
        staged = self.make_task()
        self.policy.chmod(0o600)
        self.manifest.chmod(0o600)
        environment = Mock(spec=DockerEnvironment)
        environment.environment_dir = staged / "environment"
        environment.extra_docker_compose_paths = [self.overlay]
        environment._mounts = [{"target": "/logs/artifacts"}]
        environment.network_policy = NetworkPolicy(network_mode=NetworkMode.NO_NETWORK)
        uploaded_modes = {}

        async def record_upload(source, target):
            uploaded_modes[target] = Path(source).stat().st_mode & 0o777

        environment.upload_file = AsyncMock(side_effect=record_upload)
        environment.upload_dir = AsyncMock()
        adapter = RoutedHarnessPi(logs_dir=self.root, model_name=CODING_MODEL, benchmark_mode="A",
                                  benchmark_manifests=str(self.manifests), benchmark_policy=str(self.policy),
                                  credential_file="/tmp/mock-auth.json")
        adapter.exec_as_agent = AsyncMock()
        adapter.exec_as_root = AsyncMock()
        await adapter.configure(environment)
        self.assertEqual(uploaded_modes[f"{STAGE}/policy.json"], 0o644)
        self.assertEqual(uploaded_modes[f"{STAGE}/manifest.json"], 0o644)

    def test_tuning_policy_passes_benchmark_validation_with_read_cache(self):
        root = Path(__file__).resolve().parents[1]
        tuned = json.loads((root / "benchmark-tuning-policy.json").read_text())
        config = __import__("benchmark_config")
        validated = config.read_policy(root / "benchmark-tuning-policy.json")
        self.assertEqual(validated["referenceCostCeilingUsd"], tuned["referenceCostCeilingUsd"])
        for card in validated["rateCards"]:
            self.assertEqual(card["cacheMode"], "read")
            self.assertEqual(card["ttlMs"], 300000)

    def test_targeted_latency_calibration_validates_and_preserves_existing_tuning_policy(self):
        root = Path(__file__).resolve().parents[1]
        tuned_path = root / "benchmark-tuning-policy.json"
        tuned = json.loads(tuned_path.read_text())
        self.assertEqual(calibrator.parse_target_spec("openai-codex/gpt-6.2-sol:low", tuned),
                         ("openai-codex", "gpt-6.2-sol", "low"))
        for bad in ("unknown/model:low", "openai-codex/gpt-6.2-sol:invalid", "openai-codex/gpt-6.2-sol",
                    "openai-codex/gpt-6.2-sol:low;id"):
            with self.assertRaises(ValueError):
                calibrator.parse_target_spec(bad, tuned)
        uncalibrated = dict(tuned)
        uncalibrated["latencyBaselines"] = [
            e for e in tuned["latencyBaselines"]
            if (e["provider"], e["id"], e["thinkingLevel"]) != ("openai-codex", "gpt-6.2-sol", "low")
        ]
        merged = calibrator.merge_latency_baselines(uncalibrated, [
            {"provider": "openai-codex", "id": "gpt-6.2-sol", "thinkingLevel": "low", "estimatedMs": 2100, "samples": 1},
        ])
        self.assertEqual(merged["latencyTargetMs"], tuned["latencyTargetMs"])
        self.assertEqual(merged["rateCards"], tuned["rateCards"])
        self.assertEqual(len(merged["latencyBaselines"]), len(uncalibrated["latencyBaselines"]) + 1)
        by_key = {(e["provider"], e["id"], e["thinkingLevel"]): e["estimatedMs"] for e in merged["latencyBaselines"]}
        for existing in uncalibrated["latencyBaselines"]:
            self.assertEqual(by_key[(existing["provider"], existing["id"], existing["thinkingLevel"])], existing["estimatedMs"])
        self.assertEqual(by_key[("openai-codex", "gpt-6.2-sol", "low")], 2100)
        updated = calibrator.merge_latency_baselines(tuned, [
            {"provider": "openai-codex", "id": "gpt-6.2-sol", "thinkingLevel": "low", "estimatedMs": 2100, "samples": 1},
        ])
        self.assertEqual(len(updated["latencyBaselines"]), len(tuned["latencyBaselines"]))
        self.assertEqual(
            {(e["provider"], e["id"], e["thinkingLevel"]): e["estimatedMs"] for e in updated["latencyBaselines"]}[
                ("openai-codex", "gpt-6.2-sol", "low")
            ],
            2100,
        )

    def test_hosted_delegate_verifier_dry_run_validates_tuning_policy(self):
        root = Path(__file__).resolve().parents[1]
        spec = delegate_verifier.verification_command_spec(root / "benchmark-tuning-policy.json")
        self.assertEqual(spec["parent"], "openai-codex/gpt-6.2-sol")
        self.assertEqual(spec["intendedChild"], "google/gemini-3.5-flash-lite")
        self.assertEqual(spec["referenceCostCeilingUsd"], 8.5)
        self.assertEqual(spec["latencyTargetMs"], 20000)
        self.assertFalse(spec["hosted"])

    def test_adaptive_experiment_staging_cache_loss_and_comparison(self):
        root = Path(__file__).resolve().parents[1]
        exp = root / "harbor_adaptive_experiment"
        policy = root / "benchmark-tuning-policy.json"
        ids = launcher.selected_ids(exp / "ids.txt")
        self.assertEqual(ids, ["adaptive_interval_merge"])
        manifest = launcher.read_manifest(exp / "manifests/adaptive_interval_merge.json")
        self.assertEqual(manifest.get("verifiedScope"), "ordinary")
        stages = self.root / "adaptive-staged"
        launcher.stage_tasks(ids, exp / "tasks", exp / "manifests", stages)
        cfg = TaskConfig.model_validate_toml((stages / "adaptive_interval_merge/task.toml").read_text())
        self.assertEqual(cfg.environment.workdir, "/workspace")
        self.assertEqual(cfg.agent.network_mode, NetworkMode.NO_NETWORK)
        self.assertTrue((stages / "adaptive_interval_merge/tests/test.sh").stat().st_mode & 0o111)

        a_summary = {
            "mode": "A",
            "tasks": [{
                "taskId": "adaptive_interval_merge", "outcome": "passed", "reward": 1.0,
                "switches": 0, "thinkingChanges": 0, "referenceUsd": 0.04,
                "predictedCacheLoss": {
                    "confirmedMonetaryLoss": False,
                    "basis": "pre_dispatch_estimate_unconfirmed",
                    "modelSwitches": {"count": 0, "lostReadTokens": 0, "estimatedUsd": 0.0},
                    "thinkingChanges": {"count": 0, "lostReadTokens": 0, "estimatedUsd": 0.0},
                    "totalLostReadTokens": 0, "totalEstimatedUsd": 0.0,
                },
                "observedCache": {
                    "confirmedActualUsage": True, "cachedInputTokens": 500, "uncachedInputTokens": 400,
                    "cacheWriteTokens": 0, "cacheHitRate": 0.555555555556,
                },
                "medianCallLatencyMs": 2200, "agentWallMs": 12000, "accountingComplete": True,
                "dispatches": [{"model": "openai-codex/gpt-6.2-sol", "thinking": "medium", "switched": False, "thinkingChanged": False}],
            }],
        }
        best_jobs = self.root / "best-jobs"
        trial = best_jobs / "job/adaptive_interval_merge__1"
        trace_dir = trial / "artifacts/logs/artifacts/routed-harness"
        (trace_dir / "ledger").mkdir(parents=True)
        (trial / "agent").mkdir()
        (trial / "agent/trajectory.json").write_text("{}")
        (trial / "result.json").write_text(json.dumps({
            "task_name": "routed-harness/adaptive_interval_merge",
            "verifier_result": {"rewards": {"reward": 1.0}},
            "agent_execution": {"started_at": "2026-01-01T00:00:00Z", "finished_at": "2026-01-01T00:00:09Z"},
        }))
        tokens = {"input": 500, "cacheRead": 900, "output": 80, "cacheWrite": 0}
        c1 = {"type": "call", "benchmarkMode": "Best", "dispatched": {"provider": "google", "id": "gemini-3.5-flash-lite"},
              "effectiveThinkingLevel": "medium", "previousThinkingLevel": None, "switched": False, "thinkingChanged": False,
              "switchReason": "no_model_switch",
              "probeEstimate": {"lostReadTokens": None, "cacheLossUsd": None}, "usage": tokens, "latencyMs": 1100,
              "reconciliation": {"source": "published_reference_estimate", "costUsd": 0.001}}
        c2 = {"type": "call", "benchmarkMode": "Best", "dispatched": {"provider": "openai-codex", "id": "gpt-6.2-sol"},
              "effectiveThinkingLevel": "high", "previousThinkingLevel": "medium", "switched": True, "thinkingChanged": False,
              "switchReason": "switch_required_by_constraints",
              "probeEstimate": {"lostReadTokens": 900, "cacheLossUsd": 0.00171}, "usage": tokens, "latencyMs": 3300,
              "reconciliation": {"source": "published_reference_estimate", "costUsd": 0.005}}
        receipt = {"type": "task_receipt", "benchmarkMode": "Best", "taskId": "j1",
                   "budget": {"tokens": tokens}, "referenceBudget": {"estimatedUsd": 0.006},
                   "actualBillingUsd": None, "accountingComplete": True}
        (trace_dir / "ledger/j1.jsonl").write_text(json.dumps({
            "budget": {"tokens": tokens, "referenceEstimatedUsd": 0.006}, "pendingRequestIds": [], "reservations": [],
        }))
        (trace_dir / "trace.jsonl").write_text("\n".join(map(json.dumps, [c1, c2, receipt])))
        summary_path, complete = write_summary(best_jobs, ["adaptive_interval_merge"], "Best")
        self.assertTrue(complete)
        best_summary = json.loads(summary_path.read_text())
        row = best_summary["tasks"][0]
        self.assertNotIn("cacheLossUsd", row)
        self.assertEqual(row["switches"], 1)
        self.assertEqual(row["thinkingChanges"], 0)
        self.assertFalse(row["predictedCacheLoss"]["confirmedMonetaryLoss"])
        self.assertEqual(row["predictedCacheLoss"]["modelSwitches"], {"count": 1, "lostReadTokens": 900, "estimatedUsd": 0.00171})
        self.assertEqual(row["predictedCacheLoss"]["thinkingChanges"], {"count": 0, "lostReadTokens": 0, "estimatedUsd": 0.0})
        self.assertEqual(row["predictedCacheLoss"]["totalLostReadTokens"], 900)
        self.assertAlmostEqual(row["predictedCacheLoss"]["totalEstimatedUsd"], 0.00171)
        self.assertTrue(row["observedCache"]["confirmedActualUsage"])
        self.assertEqual(row["observedCache"]["cachedInputTokens"], 900)
        compared = comparer.compare_summaries(a_summary, best_summary)["tasks"][0]
        self.assertEqual(compared["adaptive"]["switchReasons"], ["switch_required_by_constraints"])
        self.assertEqual(compared["adaptive"]["thinkingChanges"], 0)
        self.assertFalse(compared["adaptive"]["predictedCacheLoss"]["confirmedMonetaryLoss"])
        self.assertEqual(compared["referenceDeltaUsd"], round(0.006 - 0.04, 12))
        self.assertTrue(policy.is_file())

    def test_summary_separates_model_switches_thinking_changes_and_observed_cache(self):
        jobs = self.root / "stage3a-jobs"
        trial = jobs / "job/adaptive_interval_merge__1"
        trace_dir = trial / "artifacts/logs/artifacts/routed-harness"
        (trace_dir / "ledger").mkdir(parents=True)
        (trial / "agent").mkdir()
        (trial / "agent/trajectory.json").write_text("{}")
        (trial / "result.json").write_text(json.dumps({
            "task_name": "routed-harness/adaptive_interval_merge",
            "verifier_result": {"rewards": {"reward": 1.0}},
            "agent_execution": {"started_at": "2026-01-01T00:00:00Z", "finished_at": "2026-01-01T00:00:12Z"},
        }))
        u1 = {"input": 1000, "cacheRead": 0, "output": 50, "cacheWrite": 0}
        u2 = {"input": 200, "cacheRead": 900, "output": 40, "cacheWrite": 0}
        u3 = {"input": 1500, "cacheRead": 0, "output": 100, "cacheWrite": 0}
        total_tokens = {"input": 2700, "cacheRead": 900, "output": 190, "cacheWrite": 0}
        c1 = {"type": "call", "benchmarkMode": "Best", "dispatched": {"provider": "google", "id": "gemini-3.5-flash-lite"},
              "effectiveThinkingLevel": "medium", "previousThinkingLevel": None, "switched": False, "thinkingChanged": False,
              "switchReason": "no_model_switch", "probeEstimate": {"lostReadTokens": None, "cacheLossUsd": None},
              "usage": u1, "latencyMs": 1000, "reconciliation": {"source": "published_reference_estimate", "costUsd": 0.0005}}
        # Same-model thinking-effort change predicts 900 lost tokens, while provider actually observes cacheRead=900.
        c2 = {"type": "call", "benchmarkMode": "Best", "dispatched": {"provider": "google", "id": "gemini-3.5-flash-lite"},
              "effectiveThinkingLevel": "low", "previousThinkingLevel": "medium", "switched": False, "thinkingChanged": True,
              "switchReason": "no_model_switch", "probeEstimate": {"lostReadTokens": 900, "cacheLossUsd": 0.000243},
              "usage": u2, "latencyMs": 1200, "reconciliation": {"source": "published_reference_estimate", "costUsd": 0.0002}}
        # Physical model switch predicts 1200 lost tokens and observes cacheRead=0.
        c3 = {"type": "call", "benchmarkMode": "Best", "dispatched": {"provider": "openai-codex", "id": "gpt-6.2-sol"},
              "effectiveThinkingLevel": "high", "previousThinkingLevel": "low", "switched": True, "thinkingChanged": False,
              "switchReason": "switch_required_by_constraints", "probeEstimate": {"lostReadTokens": 1200, "cacheLossUsd": 0.00228},
              "usage": u3, "latencyMs": 3000, "reconciliation": {"source": "published_reference_estimate", "costUsd": 0.004}}
        receipt = {"type": "task_receipt", "benchmarkMode": "Best", "taskId": "j2",
                   "budget": {"tokens": total_tokens}, "referenceBudget": {"estimatedUsd": 0.0047},
                   "actualBillingUsd": None, "accountingComplete": True}
        (trace_dir / "ledger/j2.jsonl").write_text(json.dumps({
            "budget": {"tokens": total_tokens, "referenceEstimatedUsd": 0.0047}, "pendingRequestIds": [], "reservations": [],
        }))
        (trace_dir / "trace.jsonl").write_text("\n".join(map(json.dumps, [c1, c2, c3, receipt])))
        summary_path, complete = write_summary(jobs, ["adaptive_interval_merge"], "Best")
        self.assertTrue(complete)
        row = json.loads(summary_path.read_text())["tasks"][0]
        self.assertEqual(row["switches"], 1)
        self.assertEqual(row["thinkingChanges"], 1)
        self.assertFalse(row["predictedCacheLoss"]["confirmedMonetaryLoss"])
        self.assertEqual(row["predictedCacheLoss"]["basis"], "pre_dispatch_estimate_unconfirmed")
        self.assertEqual(row["predictedCacheLoss"]["modelSwitches"], {"count": 1, "lostReadTokens": 1200, "estimatedUsd": 0.00228})
        self.assertEqual(row["predictedCacheLoss"]["thinkingChanges"], {"count": 1, "lostReadTokens": 900, "estimatedUsd": 0.000243})
        self.assertEqual(row["predictedCacheLoss"]["totalLostReadTokens"], 2100)
        self.assertAlmostEqual(row["predictedCacheLoss"]["totalEstimatedUsd"], 0.002523)
        self.assertEqual(row["observedCache"]["cachedInputTokens"], 900)
        self.assertEqual(row["observedCache"]["thinkingChangeCalls"]["cachedInputTokens"], 900)
        self.assertEqual(row["observedCache"]["modelSwitchCalls"]["cachedInputTokens"], 0)
        self.assertEqual(row["dispatches"][1]["transition"], "thinking_change")
        self.assertEqual(row["dispatches"][2]["transition"], "model_switch")

    def test_provenance_capture_and_recovered_historical_digests(self):
        import hashlib
        root = Path(__file__).resolve().parents[1]
        staged = self.make_task()
        jobs = self.root / "prov-jobs"
        jobs.mkdir()
        frozen_policy = self.root / "frozen-policy.json"
        policy_obj = json.loads(self.policy.read_text())
        frozen_policy.write_text(json.dumps(policy_obj))
        frozen_manifests = self.root / "frozen-manifests"
        frozen_manifests.mkdir()
        frozen_manifests.joinpath("fixture.json").write_text(self.manifest.read_text())

        plan = launcher.persist_provenance(
            jobs, "Best", self.policy, frozen_policy, frozen_manifests, staged.parent, ["fixture"], root=root,
        )
        self.assertEqual(plan["policySha256"], hashlib.sha256((jobs / "provenance/policy.json").read_bytes()).hexdigest())
        self.assertEqual(plan["sourcePolicySha256"], hashlib.sha256((jobs / "provenance/source-policy.json").read_bytes()).hexdigest())
        self.assertEqual(plan["dockerSeccompSha256"], hashlib.sha256((jobs / "provenance/seccomp.json").read_bytes()).hexdigest())
        self.assertEqual(plan["manifests"]["fixture"], hashlib.sha256((jobs / "provenance/manifests/fixture.json").read_bytes()).hexdigest())
        self.assertEqual(plan["taskConfigs"]["fixture"], hashlib.sha256((jobs / "provenance/task-configs/fixture.toml").read_bytes()).hexdigest())
        self.assertNotEqual(plan["codeRevision"]["runtimeSha256"], "unavailable")
        self.assertIn("src/coding-task.ts", plan["codeRevision"]["files"])

        rev = code_revision_snapshot(root)
        self.assertEqual(rev["runtimeSha256"], plan["codeRevision"]["runtimeSha256"])

        summary_path, _ = write_summary(jobs, ["fixture"], "Best")
        summary = json.loads(summary_path.read_text())
        self.assertEqual(summary["provenance"]["policySha256"], plan["policySha256"])
        self.assertEqual(summary["provenance"]["codeRevision"]["runtimeSha256"], rev["runtimeSha256"])

        prov = root / "evidence/provenance"
        self.assertEqual(
            hashlib.sha256((prov / "step9d-common-policy.compact.json").read_bytes()).hexdigest(),
            "f740323b08f2924af039f9b1ac36cd36f4a71d34f0911a78131d31759b97305a",
        )
        self.assertEqual(
            hashlib.sha256((prov / "step9d-tuning-pre-low.compact.json").read_bytes()).hexdigest(),
            "6f9f6cd4274bed9679629d8f6581a3680f11cf7f0211329137fd1b9505f861be",
        )
        self.assertEqual(
            hashlib.sha256((prov / "adaptive-tuning-policy.compact.json").read_bytes()).hexdigest(),
            "314e3ef2cffd7955bf58b2ce4b67553403211c52529e702dd5289a01c7249bd8",
        )
        self.assertTrue((root / "evidence/PROVENANCE.md").is_file())

    async def test_engine_selection_and_scoped_classifier_network_controls(self):
        staged = self.make_task()
        jev_policy = Path(__file__).resolve().parents[1] / "benchmark-jev-policy.json"
        policy_obj = launcher.read_policy(jev_policy)
        self.assertEqual(policy_obj["classifier"]["provider"], "opencode")
        self.assertEqual(policy_obj["classifier"]["id"], "jev-1.13-free")
        self.assertTrue(policy_obj["classifier"]["strict"])
        self.assertEqual(policy_obj["classifier"]["rateCard"]["input"], 0)
        self.assertEqual(policy_obj["classifier"]["rateCard"]["output"], 0)

        for engine in ("rules", "weighted", "jev"):
            cmd = launcher.command_for(
                "harbor", staged.parent, self.manifests, jev_policy, self.overlay,
                self.root / "jobs", "Best", engine=engine,
            )
            hosts = [cmd[i + 1] for i, w in enumerate(cmd) if w == "--allow-agent-host"]
            self.assertEqual(hosts, list(PROVIDER_HOSTS))
            adapter = RoutedHarnessPi(
                logs_dir=self.root, model_name=CODING_MODEL,
                benchmark_mode="Best", benchmark_manifests=str(self.manifests),
                benchmark_policy=str(jev_policy), credential_file="/tmp/mock-auth.json",
                engine=engine,
            )
            self.assertEqual(adapter.model_connection.env["ROUTED_HARNESS_ENGINE"], engine)

        cmd_cls = launcher.command_for(
            "harbor", staged.parent, self.manifests, jev_policy, self.overlay,
            self.root / "jobs", "Best", engine="jev", classifier_provider="opencode",
        )
        cls_hosts = [cmd_cls[i + 1] for i, w in enumerate(cmd_cls) if w == "--allow-agent-host"]
        self.assertEqual(cls_hosts, [*PROVIDER_HOSTS, "opencode.ai"])

        for bad_kwargs in (
            {"engine": "weighted", "classifier_provider": "opencode"},
            {"engine": "jev", "classifier_provider": "typesafe"},
        ):
            with self.assertRaises(ValueError):
                RoutedHarnessPi(
                    logs_dir=self.root, model_name=CODING_MODEL,
                    benchmark_mode="Best", benchmark_manifests=str(self.manifests),
                    benchmark_policy=str(jev_policy), credential_file="/tmp/mock-auth.json",
                    **bad_kwargs,
                )

        environment = Mock(spec=DockerEnvironment)
        environment.environment_dir = staged / "environment"
        environment.extra_docker_compose_paths = [self.overlay]
        environment._mounts = [{"target": "/logs/artifacts"}]
        environment.network_policy = NetworkPolicy(network_mode=NetworkMode.ALLOWLIST, allowed_hosts=list(PROVIDER_HOSTS))
        adapter_cls = RoutedHarnessPi(
            logs_dir=self.root, model_name=CODING_MODEL,
            benchmark_mode="Best", benchmark_manifests=str(self.manifests),
            benchmark_policy=str(jev_policy), credential_file="/tmp/mock-auth.json",
            engine="jev", classifier_provider="opencode",
        )
        self.assertEqual(adapter_cls.model_connection.env["ROUTED_HARNESS_JEV_MODEL"], "jev-1.13-free")
        adapter_cls.exec_as_root = AsyncMock()
        adapter_cls._upload_readable_file = AsyncMock()
        with self.assertRaisesRegex(ValueError, "allowlist"):
            await adapter_cls.run("Synthetic benchmark repair", environment, Mock())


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

    def test_smoke_policy_is_valid_and_strictly_tighter(self):
        import benchmark_config as config
        smoke = config.read_policy(self.root / "benchmark-practice-smoke-policy.json")
        practice = config.read_policy(self.root / "benchmark-practice-policy.json")
        self.assertLess(smoke["referenceCostCeilingUsd"], practice["referenceCostCeilingUsd"])
        self.assertEqual(smoke["retry"], practice["retry"])
        self.assertEqual(smoke["rateLimits"], practice["rateLimits"])
