// The hosted smoke path run end to end offline: real Pi 1.8.0, real provider adapters, the shipped smoke policy and
// settings, the real task files. Only the network is replaced. It catches integration faults that a fake extension host
// cannot (payload shape, signal handling, hook semantics).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const task = join(repo, "harbor_adaptive_experiment/tasks/adaptive_interval_merge");

function rehearse(t, mode, extraEnv = {}, extensions = []) {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [work, agent] = [join(dir, "work"), join(dir, "agent")];
  cpSync(join(task, "environment/app"), join(work, "app"), { recursive: true });
  cpSync(join(task, "environment/tests"), join(work, "tests"), { recursive: true });
  mkdirSync(agent);
  mkdirSync(join(dir, "ledger")); // the Harbor adapter creates it before the run
  cpSync(join(repo, "benchmark-practice-settings.json"), join(agent, "settings.json"));
  const jwt = `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "synthetic" } })).toString("base64url")}.y`;
  writeFileSync(join(agent, "auth.json"), JSON.stringify({
    google: { type: "api_key", key: "synthetic-offline-key" },
    "openai-codex": { type: "oauth", access: jwt, refresh: "synthetic", accountId: "synthetic", expires: Date.now() + 3_600_000 },
  }), { mode: 0o600 });
  const manifest = JSON.parse(readFileSync(join(repo, "harbor_adaptive_experiment/manifests/adaptive_interval_merge.json"), "utf8"));
  delete manifest.workdir;
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  const [trace, sentLog] = [join(dir, "trace.jsonl"), join(dir, "sent.jsonl")];
  writeFileSync(sentLog, "");
  const run = spawnSync(process.execPath, [
    "--import", join(repo, "tests/fixtures/offline-provider-stub.mjs"),
    join(repo, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
    "--mode", "json", "--print", "--offline", "--agent-dir", agent, "--no-session", "--no-approve", "--no-mcp", "--no-extensions",
    "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-themes",
    "--tools", "task_read,task_read_many,task_edit,task_test,task_test_output,task_list,task_search,task_patch,task_delegate",
    "--model", "routed-harness/coding", ...extensions.flatMap((path) => ["--extension", path]), "--extension", join(repo, "src/index.ts"),
    "--", readFileSync(join(task, "instruction.md"), "utf8"),
  ], { cwd: work, encoding: "utf8", timeout: 60_000, env: {
    HOME: dir, PATH: "/usr/bin:/bin", OFFLINE_STUB_LOG: sentLog,
    ROUTED_HARNESS_MODE: "coding", ROUTED_HARNESS_ENGINE: "weighted", ROUTED_HARNESS_BENCHMARK_MODE: mode,
    ROUTED_HARNESS_HARBOR: "1", ROUTED_HARNESS_HOSTED_CODING: "1", ROUTED_HARNESS_REFERENCE_PROBE: "0",
    ROUTED_HARNESS_TASK_MANIFEST: join(dir, "manifest.json"), ROUTED_HARNESS_POLICY: join(repo, "benchmark-practice-smoke-policy.json"),
    ROUTED_HARNESS_TRACE: trace, ROUTED_HARNESS_LEDGER_DIR: join(dir, "ledger"), ...extraEnv,
  } });
  const lines = (path) => readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  return { run, sent: lines(sentLog), records: lines(trace) };
}

for (const [mode, host, limit] of [
  ["Best", "generativelanguage.googleapis.com", (body) => body.generationConfig.maxOutputTokens],
  ["A", "chatgpt.com", (body) => body.max_output_tokens],
]) {
  test(`offline rehearsal (${mode}): capped requests are sent through Pi and accounted completely`, (t) => {
    const { run, sent, records } = rehearse(t, mode);
    const detail = () => `${run.stderr}\n${JSON.stringify(records).slice(0, 3000)}`;
    assert.ok(sent.length >= 1, detail());
    for (const request of sent) {
      assert.equal(request.host, host);
      assert.equal(limit(request.body), 4096);
    }
    const calls = records.filter((record) => record.type === "call");
    assert.equal(calls.length, sent.length, detail());
    for (const call of calls) {
      assert.equal(call.failure, null, detail());
      assert.equal(call.attempts.outputCap.applied, true);
      assert.equal(call.budgetAfter.unknownCalls, 0, detail());
    }
    const receipt = records.find((record) => record.type === "task_receipt");
    assert.equal(receipt.status, "settled", detail());
    assert.equal(receipt.accountingComplete, true, detail());
    if (mode === "Best") assert.equal(sent.length, 2, "the tool call was executed and replayed to Gemini with its signature");
  });
}

test("offline rehearsal (Best escalation): a failed tool call moves the next step to GPT with its cap applied", (t) => {
  const { sent, records } = rehearse(t, "Best", { OFFLINE_STUB_READ_PATH: "app/missing.mjs" });
  assert.deepEqual(sent.map((request) => request.host), ["generativelanguage.googleapis.com", "chatgpt.com"]);
  assert.equal(sent[1].body.max_output_tokens, 4096);
  const calls = records.filter((record) => record.type === "call");
  assert.equal(calls[1].switchReason, "switch_quality_upgrade");
  assert.ok(calls.every((call) => call.budgetAfter.unknownCalls === 0));
});

test("offline rehearsal (fail closed): if the cap cannot be enforced nothing is sent and nothing is billed", (t) => {
  const { run, sent, records } = rehearse(t, "Best", {}, [join(repo, "tests/fixtures/strip-output-field.ts")]);
  assert.equal(sent.length, 0, `${run.stderr}\n${JSON.stringify(sent).slice(0, 500)}`);
  const [call] = records.filter((record) => record.type === "call");
  assert.equal(call.notDispatched, "output_cap_unenforceable");
  assert.equal(call.budgetAfter.unknownCalls, 0);
  assert.equal(records.find((record) => record.type === "task_receipt").status, "blocked");
});
