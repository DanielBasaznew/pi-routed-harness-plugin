import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { CodingTask } from "../src/coding-task.ts";
import { readLedgerJournal } from "../src/ledger-journal.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));
const config = { read: ["answer.cjs", "check.cjs"], edit: ["answer.cjs"], tests: { check: "check.cjs" },
  maxTurns: 2, deadlineMs: 6000 };

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "coding-regression-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "task");
  mkdirSync(root);
  writeFileSync(join(root, "answer.cjs"), "module.exports = 0;\n");
  writeFileSync(join(dir, "outside.txt"), "SECRET_SENTINEL");
  writeFileSync(join(root, ".env"), "SECRET_SENTINEL");
  writeFileSync(join(root, "verifier.cjs"), "SECRET_SENTINEL");
  symlinkSync(join(dir, "outside.txt"), join(root, "linked.txt"));
  return { dir, root };
}

test("task file tools deny traversal, links, protected paths and unlisted files", (t) => {
  const { dir, root } = setup(t);
  symlinkSync(dir, join(root, "outside"));
  linkSync(join(dir, "outside.txt"), join(root, "hard.txt"));
  const paths = ["linked.txt", "outside/outside.txt", "hard.txt"];
  const task = new CodingTask(root, { ...config, read: [...config.read, ...paths], edit: [...config.edit, ...paths] });
  t.after(() => task.close());
  for (const path of [...paths, ".env", "verifier.cjs", "../outside.txt", join(root, "answer.cjs"),
    "outside/../answer.cjs", "outside\\outside.txt", "unlisted.txt"]) {
    assert.throws(() => task.read(path), /access denied/);
    assert.throws(() => task.edit(path, "changed"), /access denied/);
  }
  for (const path of [".env", "verifier.cjs", "nested/credentials.json", "../outside.txt"]) {
    assert.throws(() => new CodingTask(root, { ...config, read: [path], tests: {} }), /Invalid/);
  }
  task.edit("answer.cjs", "42");
  assert.equal(task.read("answer.cjs"), "42");
  assert.equal(readFileSync(join(dir, "outside.txt"), "utf8"), "SECRET_SENTINEL");
});

test("turn, deadline and test name limits fail closed", async (t) => {
  const { root } = setup(t);
  const task = new CodingTask(root, config);
  t.after(() => task.close());
  task.takeTurn();
  task.takeTurn();
  assert.throws(() => task.takeTurn(), /turn limit/);
  await assert.rejects(task.test("check; cat /etc/passwd"), /not allowed/);
  const short = new CodingTask(root, { ...config, deadlineMs: 15 });
  t.after(() => short.close());
  await new Promise((resolve) => {
    short.start(resolve);
    setTimeout(resolve, 30);
  });
  assert.throws(() => short.read("answer.cjs"), /deadline/);
});

test("a sandboxed test cannot write a host file and never falls back to host execution", async (t) => {
  const { dir, root } = setup(t);
  const marker = join(dir, "host-marker");
  writeFileSync(join(root, "check.cjs"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "escaped");`);
  const task = new CodingTask(root, config);
  t.after(() => task.close());
  await assert.rejects(task.test("check"));
  assert.throws(() => readFileSync(marker), { code: "ENOENT" });
});

test("local Pi coding smoke checks isolation, policy and exported accounting", {
  skip: process.env.ROUTED_HARNESS_VERIFY_SANDBOX !== "1" && "requires Bubblewrap user and network namespaces",
}, (t) => {
  const { dir, root } = setup(t);
  const outside = JSON.stringify(join(dir, "outside.txt"));
  writeFileSync(join(root, "check.cjs"), `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const cp = require("node:child_process");
    assert.equal(require("./answer.cjs"), 42);
    for (const file of [${outside}, "/etc/passwd", "/proc/self/environ", ".env", "linked.txt", "verifier.cjs"])
      assert.equal(fs.existsSync(file), false, file);
    assert.equal(process.env.CODING_FIXTURE_SECRET, undefined);
    assert.equal(cp.spawnSync("/bin/sh", ["-c", "true"]).error.code, "ENOENT");
    assert.throws(() => fs.writeFileSync("answer.cjs", "overwrite"), { code: "EROFS" });
    require("node:net").connect(80, "192.0.2.1").once("error", (error) => {
      assert.equal(error.code, "ENETUNREACH");
      console.log("ISOLATION_OK");
    });
  `);
  const stage = join(dir, "artifacts");
  mkdirSync(stage);
  const manifest = join(dir, "manifest.json");
  const policyFile = join(dir, "policy.json");
  const policy = JSON.parse(readFileSync(join(repo, "harbor_smoke/policy.json"), "utf8"));
  policy.taskCostCeilingUsd = 1;
  policy.referenceCostCeilingUsd = null;
  policy.latencyBaselines.push({ provider: "fixture-frontier", id: "local", thinkingLevel: "high", estimatedMs: 10, samples: 1 });
  for (const rate of policy.rateCards) {
    rate.billingBasis = "operator_verified_usd";
    rate.source = "Local synthetic fixture rates";
  }
  for (const scenario of ["complete", "turn_limit", "budget_limit"]) {
    const artifacts = join(stage, scenario);
    writeFileSync(manifest, JSON.stringify({ ...config, maxTurns: scenario === "turn_limit" ? 1 : 2 }));
    writeFileSync(policyFile, JSON.stringify({ ...policy, taskCostCeilingUsd: scenario === "budget_limit" ? 0.00001 : 1 }));
    const invocation = spawnSync(process.execPath, [
      join(repo, "scripts/local-coding-task.mjs"), root, manifest, policyFile, artifacts,
      join(repo, "tests/fixtures/coding-provider.ts"), "Fix the local synthetic answer and run the check.",
    ], {
      cwd: root, encoding: "utf8", timeout: 15000,
      env: { CODING_FIXTURE_SECRET: "SECRET_SENTINEL" },
    });
    assert.ifError(invocation.error);
    const output = invocation.stdout;
    const exported = join(dir, "export", scenario);
    cpSync(artifacts, exported, { recursive: true });
    const trace = readFileSync(join(exported, "trace.jsonl"), "utf8");
    assert.doesNotMatch(trace + output, /SECRET_SENTINEL/);
    const records = trace.trim().split("\n").map(JSON.parse);
    assert.ok(invocation.status === 0 || (scenario !== "complete" && invocation.status === 1),
      JSON.stringify(records.filter((record) => record.type === "route_blocked").map((record) =>
        ({ rules: record.policy?.rules, advice: record.recommendation, checks: record.policy?.evidence.preDispatch }))));
    const calls = records.filter((record) => record.type === "call");
    const receipt = records.find((record) => record.type === "task_receipt");
    for (const call of calls) {
      assert.equal(call.policy.evidence.scope, "unknown");
      assert.equal(call.policy.approved.model.provider, "fixture-frontier");
      assert.ok(["medium", "high"].includes(call.policy.approved.thinkingLevel));
    }
    if (scenario === "complete") {
      assert.match(output, /Coding smoke passed/);
      assert.equal(calls.length, 2);
      assert.equal(receipt.status, "settled");
      assert.equal(receipt.accountingComplete, true);
      assert.equal(receipt.codingLimits.turns, 2);
      const ledger = join(exported, "ledger");
      const [journal] = readdirSync(ledger);
      assert.equal(readLedgerJournal(join(ledger, journal)).incomplete, false);
      assert.equal(readFileSync(join(root, "answer.cjs"), "utf8"), "module.exports = 42;\n");
    } else {
      assert.equal(calls.length, scenario === "turn_limit" ? 1 : 0);
      const blocked = records.find((record) => record.type === "route_blocked");
      if (scenario === "turn_limit") assert.equal(blocked.rule, "coding_task_limits");
      else assert.ok(blocked.policy.evidence.preDispatch.some((entry) => entry.rejectedBy.includes("budget_exceeded")));
    }
  }
});

test("sandboxed test execution stops at the task deadline", {
  skip: process.env.ROUTED_HARNESS_VERIFY_SANDBOX !== "1" && "requires Bubblewrap user and network namespaces",
}, async (t) => {
  const { root } = setup(t);
  writeFileSync(join(root, "check.cjs"), "console.log('sandbox started'); setInterval(() => {}, 100);");
  const task = new CodingTask(root, { ...config, deadlineMs: 500 });
  t.after(() => task.close());
  await assert.rejects(task.test("check"), /exceeded its time or output limit/);
  assert.throws(() => task.read("answer.cjs"), /deadline/);
});
