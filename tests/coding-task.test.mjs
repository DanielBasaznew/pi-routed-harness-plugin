import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { CodingTask, installCodingTools, installTaskTestTool } from "../src/coding-task.ts";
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

test("repository tools bound discovery, literal search, line ranges and batch edits", (t) => {
  const { dir, root } = setup(t);
  const source = join(root, "src");
  mkdirSync(source);
  mkdirSync(join(source, "payments"));
  writeFileSync(join(source, "answer.py"), "first\nfind.*\nthird\n");
  writeFileSync(join(source, "payments/rates.py"), "rate = 1\n");
  writeFileSync(join(source, "credential.json"), "find.*");
  writeFileSync(join(source, "verify.py"), "find.*");
  symlinkSync(dir, join(source, "out"));
  linkSync(join(dir, "outside.txt"), join(source, "hard.txt"));
  const scope = [];
  const task = new CodingTask(root, { ...config, tests: {}, repository: { readRoots: ["src"], editRoots: ["src"] } },
    false, (paths) => scope.push(paths));
  t.after(() => task.close());
  assert.deepEqual(task.list("src"), { files: ["src/answer.py", "src/payments/rates.py"], truncated: false });
  assert.deepEqual(task.search("find.*", "src").matches, [{ path: "src/answer.py", line: 2, text: "find.*" }]);
  assert.ok(scope.at(-1).includes("src/payments/rates.py"));
  assert.equal(task.read("src/answer.py", 2, 3), "find.*\nthird");
  for (const path of ["src/out", "src/hard.txt", "src/verify.py", "src/credential.json", "src/../.env"]) {
    assert.throws(() => task.list(path), /denied/);
    assert.throws(() => task.patch([{ path, create: "changed" }]), /denied/);
  }
  assert.equal(scope.at(-1), null);
  assert.throws(() => task.patch([{ path: "src/answer.py", oldText: "first", newText: "changed" },
    { path: "src/payments/rates.py", oldText: "missing", newText: "changed" }]), /denied/);
  assert.throws(() => task.patch([{ path: "src/answer.py", oldText: "first", newText: "changed" },
    { path: "src/answer.py", create: "exists" }]), /denied/);
  assert.equal(task.read("src/answer.py", 1, 1), "first");
  task.patch([{ path: "src/answer.py", oldText: "first", newText: "updated" },
    { path: "src/new.py", create: "new = 1\n" }]);
  assert.equal(task.read("src/answer.py", 1, 1), "updated");
  assert.equal(task.read("src/new.py"), "new = 1\n");
  for (let i = 0; i < 110; i++) writeFileSync(join(source, `file${i}.py`), "match");
  assert.equal(task.list("src").files.length, 100);
  assert.equal(task.search("match", "src").matches.length, 100);
  assert.equal(task.search("match", "src").truncated, true);
  assert.equal(readFileSync(join(dir, "outside.txt"), "utf8"), "SECRET_SENTINEL");
});

test("named Python and pytest runners use a confined read-only project snapshot", {
  skip: !process.env.ROUTED_HARNESS_PYTEST_PACKAGES && "requires a curated pytest site-packages and Bubblewrap",
}, async (t) => {
  const { dir, root } = setup(t);
  const python = spawnSync("python3", ["-c", "import sys,sysconfig; print(sys.executable); print(sysconfig.get_path('stdlib'))"],
    { encoding: "utf8" });
  assert.equal(python.status, 0);
  const [executable, stdlib] = python.stdout.trim().split("\n");
  const dynamic = join(stdlib, "lib-dynload");
  const modules = readdirSync(dynamic).filter((file) => file.endsWith(".so")).map((file) => join(dynamic, file));
  const linked = spawnSync("ldd", [executable, ...modules], { encoding: "utf8" });
  assert.equal(linked.status, 0);
  const libraries = [...new Set(linked.stdout.match(/(?<!\S)\/(?:usr\/)?lib(?:64)?\/[^\s]+\.so(?:\.[\w.-]+)?(?=\s+\()/g))];
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "answer.py"), "def answer():\n    return 42\n");
  writeFileSync(join(root, "test_answer.py"), `
from pathlib import Path
import errno
import os
import socket
from answer import answer

def test_answer():
    assert answer() == 42
    for path in [${JSON.stringify(join(dir, "outside.txt"))}, ".env", "verifier.cjs", "linked.txt", "/tests/test.sh", "/dev/shm/routed-harness-agent/auth.json", "/proc/self/environ", "/bin/sh"]:
        assert not Path(path).exists(), path
    assert "HOME" not in os.environ
    try:
        Path("src/answer.py").write_text("overwrite")
    except OSError as error:
        assert error.errno == errno.EROFS
    else:
        raise AssertionError("workspace writable")
    with socket.socket() as connection:
        try:
            connection.connect(("192.0.2.1", 80))
        except OSError as error:
            assert error.errno == errno.ENETUNREACH
        else:
            raise AssertionError("network reachable")

if __name__ == "__main__":
    test_answer()
    print("PYTHON_ISOLATION_OK")
`);
  const task = new CodingTask(root, { ...config, read: ["test_answer.py"], edit: [],
    repository: { readRoots: ["src"], editRoots: [] }, tests: {
      python: { runner: "python", path: "test_answer.py", include: ["src"], pythonPath: ["src"] },
      pytest: { runner: "pytest", path: "test_answer.py", include: ["src"], pythonPath: ["src"] },
    }, pythonRuntime: { executable, stdlib, packages: process.env.ROUTED_HARNESS_PYTEST_PACKAGES, libraries } });
  t.after(() => task.close());
  assert.match(await task.test("python"), /PYTHON_ISOLATION_OK/);
  assert.match(await task.test("pytest"), /1 passed/);
});

test("named Node tests can import a curated read-only dependency layer", {
  skip: process.env.ROUTED_HARNESS_VERIFY_SANDBOX !== "1" && "requires Bubblewrap namespaces",
}, async (t) => {
  const { root, dir } = setup(t);
  const packages = join(dir, "node_modules");
  mkdirSync(join(packages, "fixture"), { recursive: true });
  writeFileSync(join(packages, "fixture/index.js"), "module.exports = 42;");
  writeFileSync(join(root, "check.cjs"), `
    const assert = require("node:assert/strict");
    assert.equal(require("fixture"), 42);
    assert.throws(() => require("node:fs").writeFileSync("/node_modules/fixture/index.js", "overwrite"), { code: "EROFS" });
    console.log("DEPENDENCIES_OK");
  `);
  const task = new CodingTask(root, { ...config, nodePackages: packages });
  t.after(() => task.close());
  assert.match(await task.test("check"), /DEPENDENCIES_OK/);
});

test("coding tools expose approved test names and structured outcomes while preserving confinement", async (t) => {
  const { root, dir } = setup(t);
  writeFileSync(join(dir, "secret.txt"), "OUTSIDE");
  const source = join(root, "src");
  mkdirSync(source);
  writeFileSync(join(source, "mod.cjs"), "exports.value = 1;\n");
  writeFileSync(join(source, "fail.cjs"), "throw new Error('boom');\n");
  writeFileSync(join(source, "pass.cjs"), "console.log('OK');\n");
  const observations = [];
  const task = new CodingTask(root, {
    read: [], edit: [],
    repository: { readRoots: ["src"], editRoots: ["src"] },
    tests: { suite: "src/pass.cjs", fail_case: "src/fail.cjs" },
    deadlineMs: 6000, maxTurns: 6,
  }, false, (paths) => observations.push(paths));
  t.after(() => task.close());

  assert.deepEqual(task.testNames(), ["suite", "fail_case"]);
  const registered = new Map();
  const mockPi = { registerTool: (tool) => registered.set(tool.name, tool) };
  installCodingTools(mockPi, () => task);
  installTaskTestTool(mockPi, () => task, task.testNames());
  assert.match(registered.get("task_test").description, /Approved test names: suite, fail_case/);
  assert.match(registered.get("task_test").parameters.properties.name.description, /suite, fail_case/);

  // Policy-rejected identifier name does not taint path scope and advertises approved names.
  const wrongName = await registered.get("task_test").execute("1", { name: "pytest" });
  assert.equal(wrongName.isError, true);
  assert.deepEqual(wrongName.details.outcome, {
    category: "policy_rejected", tool: "task_test", executed: false, testName: "pytest",
  });
  assert.match(wrongName.content[0].text, /Approved test names: suite, fail_case/);
  assert.equal(observations.length, 0);

  // Shell-like injection attempt still fails closed and marks scope unknown.
  const injected = await registered.get("task_test").execute("2", { name: "suite; cat ../secret.txt" });
  assert.equal(injected.isError, true);
  assert.equal(injected.details.outcome.category, "policy_rejected");
  assert.equal(observations.at(-1), null);

  // Duplicate path in task_patch is a validation_error observing valid paths, not an opaque scope failure.
  const dupPatch = await registered.get("task_patch").execute("3", {
    changes: [
      { path: "src/mod.cjs", oldText: "1", newText: "2" },
      { path: "src/mod.cjs", oldText: ";", newText: ";" },
    ],
  });
  assert.equal(dupPatch.isError, true);
  assert.deepEqual(dupPatch.details.outcome, { category: "validation_error", tool: "task_patch", executed: false });
  assert.deepEqual(observations.at(-1), ["src/mod.cjs", "src/mod.cjs"]);

  // Escape attempt via task_patch still fails closed and poisons scope to null.
  const escapePatch = await registered.get("task_patch").execute("4", {
    changes: [{ path: "../secret.txt", create: "pwn" }],
  });
  assert.equal(escapePatch.isError, true);
  assert.equal(escapePatch.details.outcome.category, "policy_rejected");
  assert.equal(observations.at(-1), null);

  // Executed test pass vs actual non-zero execution failure emit distinct structured outcomes.
  const ok = await registered.get("task_test").execute("5", { name: "suite" });
  assert.equal(ok.isError, undefined);
  assert.deepEqual(ok.details.outcome, {
    category: "passed", tool: "task_test", executed: true, testName: "suite", exitCode: 0,
  });
  const failed = await registered.get("task_test").execute("6", { name: "fail_case" });
  assert.equal(failed.isError, true);
  assert.equal(failed.details.outcome.category, "execution_failed");
  assert.equal(failed.details.outcome.executed, true);
  assert.equal(failed.details.outcome.testName, "fail_case");
});
