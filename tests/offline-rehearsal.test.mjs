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
const adaptive = ["harbor_adaptive_experiment", "adaptive_interval_merge"];
// The delegation cases use the same task with a request that starts on Sol and three long notes worth summarizing.
const notes = ["lease_protocol", "retry_policy", "failover_runbook"].map((name) => `docs/${name}.md`);
const delegating = {
  instruction: "Fix the cross-module race condition in app/planner.mjs. Use the notes in docs/ for the rules.",
  files: Object.fromEntries([["SUMMARY.md", "TODO\n"], ...notes.map((path) => [path,
    `# ${path}\nERR_SPLIT_BRAIN_QUORUM: refuse the write.\n${"A worker renews its lease before it expires and drains its queue. ".repeat(45)}\n`])]),
};

function rehearse(t, mode, extraEnv = {}, extensions = [], extra = {}, adjustPolicy = (policy) => policy) {
  const [experiment, name] = adaptive;
  const task = join(repo, experiment, "tasks", name);
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [work, agent] = [join(dir, "work"), join(dir, "agent")];
  cpSync(join(task, "environment"), work, { recursive: true });
  rmSync(join(work, "Dockerfile"));
  mkdirSync(join(work, "docs"), { recursive: true });
  for (const [path, text] of Object.entries(extra.files ?? {})) writeFileSync(join(work, path), text);
  const policyPath = join(dir, "policy.json");
  writeFileSync(policyPath, JSON.stringify(adjustPolicy(JSON.parse(readFileSync(join(repo, "benchmark-practice-smoke-policy.json"), "utf8")))));
  mkdirSync(agent);
  mkdirSync(join(dir, "ledger")); // the Harbor adapter creates it before the run
  writeFileSync(join(agent, "settings.json"), JSON.stringify({
    ...JSON.parse(readFileSync(join(repo, "benchmark-practice-settings.json"), "utf8")), ...extra.settings }));
  const jwt = `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "synthetic" } })).toString("base64url")}.y`;
  writeFileSync(join(agent, "auth.json"), JSON.stringify({
    google: { type: "api_key", key: "synthetic-offline-key" },
    "openai-codex": { type: "oauth", access: jwt, refresh: "synthetic", accountId: "synthetic", expires: Date.now() + 3_600_000 },
  }), { mode: 0o600 });
  const manifest = JSON.parse(readFileSync(join(repo, experiment, "manifests", `${name}.json`), "utf8"));
  delete manifest.workdir;
  if (extra.files) manifest.read = [...manifest.read, ...Object.keys(extra.files)];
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
    "--", ...(extra.before ?? []), extra.instruction ?? readFileSync(join(task, "instruction.md"), "utf8"),
  ], { cwd: work, encoding: "utf8", timeout: 60_000, env: {
    HOME: dir, PATH: "/usr/bin:/bin", OFFLINE_STUB_LOG: sentLog,
    ROUTED_HARNESS_MODE: "coding", ROUTED_HARNESS_ENGINE: "weighted", ROUTED_HARNESS_BENCHMARK_MODE: mode,
    ROUTED_HARNESS_HARBOR: "1", ROUTED_HARNESS_HOSTED_CODING: "1", ROUTED_HARNESS_REFERENCE_PROBE: "0",
    ROUTED_HARNESS_TASK_MANIFEST: join(dir, "manifest.json"), ROUTED_HARNESS_POLICY: policyPath,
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

test("offline rehearsal (overload): a 503 is retried, booked at its upper bound and reported as unverified", (t) => {
  const { run, sent, records } = rehearse(t, "Best", { OFFLINE_STUB_GEMINI_503: "1" });
  const detail = () => `${run.stderr}\n${JSON.stringify(records).slice(0, 3000)}`;
  assert.equal(sent.length, 3, detail()); // the refused attempt, its retry, and the follow-up turn
  const calls = records.filter((record) => record.type === "call");
  assert.equal(calls[0].reconciliation.source, "unverified_bounded", detail());
  assert.ok(calls[0].reconciliation.costUsd === null && calls[0].reconciliation.boundUsd > 0, detail());
  assert.ok(calls.every((call) => call.budgetAfter.unknownCalls === 0));
  const receipt = records.find((record) => record.type === "task_receipt");
  assert.equal(receipt.status, "settled", detail());
  assert.equal(receipt.accountingComplete, false, "an attempt without usage is never reported as fully accounted");
  assert.equal(receipt.budget.unverifiedCalls, 1);
  assert.equal(receipt.budget.unverifiedBoundUsd, calls[0].reconciliation.boundUsd);
});

test("offline rehearsal (overload): retries stay bounded", (t) => {
  const { sent, records } = rehearse(t, "Best", { OFFLINE_STUB_GEMINI_503: "99" });
  assert.equal(sent.length, 3, "one attempt and two retries");
  const receipt = records.find((record) => record.type === "task_receipt");
  assert.equal(receipt.accountingComplete, false);
  assert.equal(receipt.budget.unverifiedCalls, 3);
  assert.equal(receipt.status, "provider_unavailable", "an outage is not reported as a routing failure");
  const held = records.filter((record) => record.type === "call").map((call) => call.reconciliation.boundUsd);
  assert.ok(Math.abs(receipt.budget.unverifiedBoundUsd - held.reduce((sum, usd) => sum + usd, 0)) < 1e-12, "held amounts accumulate");
});

test("offline rehearsal (overload): held amounts use up the ceiling, so retries stop when it would be exceeded", (t) => {
  const probe = rehearse(t, "Best", { OFFLINE_STUB_GEMINI_503: "1" }).records.find((record) => record.type === "call");
  const bound = probe.reconciliation.boundUsd;
  const { sent, records } = rehearse(t, "Best", { OFFLINE_STUB_GEMINI_503: "99" }, [], {},
    (policy) => ({ ...policy, referenceCostCeilingUsd: bound * 1.5 }));
  assert.equal(sent.length, 1, "the second attempt does not fit beside the held first one");
  assert.ok(records.some((record) => record.type === "route_blocked" && JSON.stringify(record).includes("budget_exceeded")));
});

// ---- Delegation lifecycle through real Pi: a scripted GPT parent calls task_delegate, the child goes to Gemini. ----
const delegateArgs = (over = {}) => JSON.stringify({ reason: "summarize the operational docs", instructions: "Summarize the invariants and error codes.",
  context: "", filePaths: notes, maxOutputTokens: 256, timeoutMs: 15000, ...over });
const delegation = (t, mode, env = {}, adjust) => {
  const { run, sent, records } = rehearse(t, mode, { OFFLINE_STUB_DELEGATIONS: "1", OFFLINE_STUB_DELEGATE_ARGS: delegateArgs(), ...env }, [], delegating, adjust);
  return { run, sent, records, subtasks: records.filter((record) => record.type === "subtask"),
    availability: records.find((record) => record.type === "delegation_availability"),
    receipt: records.find((record) => record.type === "task_receipt") };
};

test("offline rehearsal (delegation): admitted, sent to Gemini in a fresh context, integrated and accounted once", (t) => {
  const { run, sent, records, subtasks, availability, receipt } = delegation(t, "Best");
  assert.deepEqual(sent.map((request) => request.host), ["chatgpt.com", "generativelanguage.googleapis.com", "chatgpt.com"], run.stderr);
  const child = JSON.stringify(sent[1].body);
  assert.ok(child.includes("ERR_SPLIT_BRAIN_QUORUM") && !child.includes("Fix the cross-module race condition"), "the child sees the files, not the parent conversation");
  assert.equal(sent[1].body.generationConfig.maxOutputTokens, 256);
  assert.ok(JSON.stringify(sent[2].body.input).includes("Done."), "the child's text returned to the parent");
  assert.deepEqual([availability.available, availability.reason], [true, null]);
  assert.equal(records.filter((record) => record.type === "subtask_admitted").length, 1);
  assert.equal(subtasks[0].status, "completed");
  const { statuses, ...counts } = receipt.delegationLifecycle;
  assert.deepEqual(counts, { available: true, unavailableReason: null, requested: 1, dispatched: 1, completed: 1, failed: 0, rejected: 0 });
  assert.deepEqual(statuses, { completed: 1 });
  assert.equal(receipt.accountingComplete, true);
  assert.equal(receipt.budget.tokens.input, 900 * 3, "parent and child usage are each counted once");
});

test("offline rehearsal (delegation): a receipt separates never requested, unavailable, rejected and failed", (t) => {
  const never = rehearse(t, "Best", {}, [], delegating).records.find((record) => record.type === "task_receipt");
  assert.deepEqual([never.delegationLifecycle.available, never.delegationLifecycle.requested], [true, 0]);

  const pinned = delegation(t, "A");
  assert.deepEqual([pinned.availability.available, pinned.availability.reason], [false, "benchmark_pinned_disabled"]);
  assert.deepEqual(pinned.receipt.delegationLifecycle.statuses, { benchmark_pinned_disabled: 1 });
  assert.ok(pinned.sent.every((request) => request.host === "chatgpt.com"));

  const denied = delegation(t, "Best", { OFFLINE_STUB_DELEGATE_ARGS: delegateArgs({ filePaths: ["../outside.md"] }) });
  assert.deepEqual(denied.receipt.delegationLifecycle.statuses, { invalid_spec: 1 });
  const small = delegation(t, "Best", { OFFLINE_STUB_DELEGATE_ARGS: delegateArgs({ filePaths: ["SUMMARY.md"] }) });
  assert.deepEqual(small.receipt.delegationLifecycle.statuses, { delegation_uneconomical: 1 });
  for (const result of [denied, small]) {
    assert.ok(result.sent.every((request) => request.host === "chatgpt.com"), "a rejected delegation sends nothing");
    assert.equal(result.receipt.delegationLifecycle.rejected, 1);
  }

  const failed = delegation(t, "Best", { OFFLINE_STUB_CHILD_429: "1" });
  const life = failed.receipt.delegationLifecycle;
  assert.deepEqual([life.dispatched, life.completed, life.failed, life.rejected], [1, 0, 1, 0]);
  assert.equal(failed.receipt.status, "settled", "the parent continues after a failed child");
});

test("offline rehearsal (delegation): an overloaded child is held at its bound and the parent carries on", (t) => {
  const { sent, subtasks, receipt } = delegation(t, "Best", { OFFLINE_STUB_GEMINI_503: "1" });
  assert.deepEqual(sent.map((request) => request.host), ["chatgpt.com", "generativelanguage.googleapis.com", "chatgpt.com"]);
  assert.equal(subtasks[0].status, "provider_failure");
  assert.equal(subtasks[0].reconciliation.source, "unverified_bounded");
  assert.equal(receipt.status, "settled");
  assert.deepEqual([receipt.budget.unknownCalls, receipt.budget.unverifiedCalls, receipt.accountingComplete], [0, 1, false]);
});

test("offline rehearsal (delegation): child calls use the provider pacing window and never wait for it", (t) => {
  const limited = (policy) => ({ ...policy, rateLimits: policy.rateLimits.map((limit) =>
    limit.provider === "google" ? { ...limit, requestsPerMinute: 1 } : limit) });
  const { sent, receipt, subtasks } = delegation(t, "Best", { OFFLINE_STUB_DELEGATIONS: "2" }, limited);
  assert.equal(sent.filter((request) => request.host === "generativelanguage.googleapis.com").length, 1);
  assert.deepEqual(subtasks.map((record) => record.status), ["completed", "rate_limit_deferred"]);
  assert.equal(receipt.accountingComplete, true);
});

// ---- Compaction and /route off through real Pi. Pi decides to compact, calls the plugin, saves the entry and continues. ----
const compactAlways = { settings: { compaction: { enabled: true, reserveTokens: 1_048_000, keepRecentTokens: 1 } } };

test("offline rehearsal (compaction): Pi compacts a routed task, the next request carries the record, accounting stays complete", (t) => {
  const { run, sent, records } = rehearse(t, "Best", { OFFLINE_STUB_READS: "3" }, [], compactAlways);
  const detail = () => `${run.stderr}\n${JSON.stringify(records).slice(0, 3000)}`;
  const events = run.stdout.trim().split("\n").map(JSON.parse);
  const ended = events.filter((event) => event.type === "compaction_end");
  const compactions = records.filter((record) => record.type === "compaction");
  assert.ok(compactions.length >= 2, detail());
  assert.ok(ended.length && ended.every((event) => event.result && !event.aborted && !event.errorMessage), "Pi reports every compaction as completed");
  assert.equal(sent.length, 4, "three tool calls and the answer: compaction itself sends nothing");
  assert.ok(compactions.every((record) => record.modelCalls === 0 && record.costUsd === 0));
  const last = JSON.stringify(sent.at(-1).body);
  assert.ok(last.includes("Earlier messages were replaced by this record"), detail());
  assert.ok(last.includes("interval") && last.includes("task_read"), "the request and the completed tool calls survive");
  const calls = records.filter((record) => record.type === "call");
  assert.equal(calls[1].reconciliation.cacheInvalidatedAfterEstimate, true, "the estimate made before compaction is marked stale");
  assert.equal(calls[2].probeEstimate.proposed.cacheAssumption, "compaction", "the next decision is priced without cache reuse");
  assert.equal(calls[2].probeEstimate.proposed.tokens.cacheRead, 0);
  const receipt = records.find((record) => record.type === "task_receipt");
  assert.deepEqual([receipt.status, receipt.accountingComplete, receipt.budget.unknownCalls], ["settled", true, 0], detail());
  assert.equal(receipt.budget.tokens.input, 900 * 4);
});

test("offline rehearsal (compaction): an escalation and a compaction on the same step still reach the stronger model", (t) => {
  const { sent, records } = rehearse(t, "Best", { OFFLINE_STUB_READ_PATH: "app/missing.mjs" }, [], compactAlways);
  assert.deepEqual(sent.map((request) => request.host), ["generativelanguage.googleapis.com", "chatgpt.com"]);
  assert.ok(JSON.stringify(sent[1].body).includes("Earlier messages were replaced by this record"));
  assert.equal(records.find((record) => record.type === "task_receipt").accountingComplete, true);
});

test("offline rehearsal (/route off): the next real dispatch and every later one use the pinned model", (t) => {
  const routed = rehearse(t, "Best");
  assert.equal(routed.sent[0].host, "generativelanguage.googleapis.com", "the same task is routed to Gemini when routing is on");
  const { run, sent, records } = rehearse(t, "Best", {}, [], { before: ["/route off"] });
  const detail = () => `${run.stderr}\n${JSON.stringify(records).slice(0, 3000)}`;
  const control = records.find((record) => record.type === "routing_control");
  assert.equal(control.routingOff, true, detail());
  assert.ok(sent.length >= 1 && sent.every((request) => request.host === "chatgpt.com" && request.body.model === "gpt-6.2-sol"), detail());
  assert.ok(sent.every((request) => request.body.max_output_tokens === 4096), "the output cap still applies");
  for (const call of records.filter((record) => record.type === "call")) {
    assert.equal(call.routingOff, true);
    assert.ok(call.policy.rules.includes("operator_model_pin"));
  }
  const receipt = records.find((record) => record.type === "task_receipt");
  assert.deepEqual([receipt.status, receipt.accountingComplete, receipt.routingOff], ["settled", true, true], detail());
});
