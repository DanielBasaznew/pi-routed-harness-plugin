import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { CodingTask, installCodingTools, installTaskTestTool, summarizeTestFailure } from "../src/coding-task.ts";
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
      env: { CODING_FIXTURE_SECRET: "SECRET_SENTINEL", ROUTED_HARNESS_SCOPE_AUDIT: "0" },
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
    # A private, empty home: tools that expand "~" work, and nothing of the host's home is visible.
    assert Path.home() == Path("/tmp")
    assert not [entry for entry in Path.home().iterdir() if not entry.name.startswith("pytest")]
    assert not Path(${JSON.stringify(process.env.HOME)}).exists()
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

  // Overlapping edits on the same path are a validation_error observing valid paths, not an opaque scope failure.
  const overlapPatch = await registered.get("task_patch").execute("3", {
    changes: [
      { path: "src/mod.cjs", oldText: "exports.value", newText: "exports.a" },
      { path: "src/mod.cjs", oldText: "value = 1", newText: "value = 2" },
    ],
  });
  assert.equal(overlapPatch.isError, true);
  assert.deepEqual(overlapPatch.details.outcome, { category: "validation_error", tool: "task_patch", executed: false });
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
    category: "passed", tool: "task_test", executed: true, testName: "suite", exitCode: 0, workspaceRevision: 0,
  });
  const failed = await registered.get("task_test").execute("6", { name: "fail_case" });
  assert.equal(failed.isError, true);
  assert.equal(failed.details.outcome.category, "execution_failed");
  assert.equal(failed.details.outcome.executed, true);
  assert.equal(failed.details.outcome.testName, "fail_case");
  assert.equal(failed.details.outcome.failureId, "test-1");
});

test("task_read_many enforces per-path security, batch size limits and scope propagation", async (t) => {
  const { root, dir } = setup(t);
  writeFileSync(join(dir, "secret2.txt"), "OUTSIDE");
  const src = join(root, "src");
  mkdirSync(src);
  mkdirSync(join(src, "payments"));
  writeFileSync(join(src, "a.js"), "a1\na2\na3\n");
  writeFileSync(join(src, "b.js"), "b1\nb2\nb3\n");
  writeFileSync(join(src, "payments/key.js"), "pay\n");
  writeFileSync(join(src, "big.js"), "x".repeat(40000));
  writeFileSync(join(src, "big2.js"), "y".repeat(40000));
  writeFileSync(join(src, "secret_file.js"), "nope");
  symlinkSync(join(dir, "secret2.txt"), join(src, "link.js"));

  const observations = [];
  const task = new CodingTask(root, {
    verifiedScope: "ordinary",
    read: [], edit: [],
    repository: { readRoots: ["src"], editRoots: ["src"] },
    tests: {},
    deadlineMs: 6000, maxTurns: 6,
  }, false, (paths) => observations.push(paths));
  t.after(() => task.close());

  const registered = new Map();
  installCodingTools({ registerTool: (tool) => registered.set(tool.name, tool) }, () => task);
  const readMany = registered.get("task_read_many");

  // Happy path reads multiple files and inclusive line slices while updating scope.
  const ok = await readMany.execute("1", {
    requests: [
      { path: "src/a.js", start: 2, end: 3 },
      { path: "src/b.js", start: 1, end: 2 },
    ],
  });
  assert.equal(ok.isError, undefined);
  const parsed = JSON.parse(ok.content[0].text);
  assert.deepEqual(parsed.map((item) => [item.path, item.text, item.start, item.end, item.totalLines]), [
    ["src/a.js", "a2\na3", 2, 3, 4],
    ["src/b.js", "b1\nb2", 1, 2, 4],
  ]);
  assert.deepEqual(observations.at(-1), ["src/a.js", "src/b.js"]);

  // Oversized valid batch fails cleanly as validation_error without poisoning scope to null.
  const tooBig = await readMany.execute("2", {
    requests: [{ path: "src/big.js" }, { path: "src/big2.js" }],
  });
  assert.equal(tooBig.isError, true);
  assert.equal(tooBig.details.outcome.category, "validation_error");
  assert.deepEqual(observations.at(-1), ["src/big.js", "src/big2.js"]);

  // Sensitive file inside batch propagates into observed paths so ScopeTracker marks sensitive.
  const withSensitive = await readMany.execute("3", {
    requests: [{ path: "src/a.js" }, { path: "src/payments/key.js" }],
  });
  assert.equal(withSensitive.isError, undefined);
  assert.ok(observations.at(-1).includes("src/payments/key.js"));

  // Any traversal, symlink, or protected path rejects the whole batch and marks scope null (unknown).
  for (const badPath of ["../outside.txt", "src/link.js", "src/secret_file.js", "unlisted.js"]) {
    const blocked = await readMany.execute("4", {
      requests: [{ path: "src/a.js" }, { path: badPath }],
    });
    assert.equal(blocked.isError, true);
    assert.equal(blocked.details.outcome.category, "policy_rejected");
    assert.equal(observations.at(-1), null);
    assert.equal(blocked.content[0].text.includes("a1"), false);
  }
});

test("task_test returns compact structured failure summaries and task_test_output retrieves slices on demand", async (t) => {
  const { root } = setup(t);
  const src = join(root, "src");
  mkdirSync(src);
  const noisyLines = Array.from({ length: 60 }, (_, i) => `console.log("line-${i + 1}");`).join("\n");
  writeFileSync(join(src, "verbose_fail.cjs"), `${noisyLines}\nconsole.error("AssertionError: expected 42 got 0");\nprocess.exit(1);\n`);
  const task = new CodingTask(root, {
    read: [], edit: [],
    repository: { readRoots: ["src"], editRoots: [] },
    tests: { verbose: "src/verbose_fail.cjs" },
    deadlineMs: 6000, maxTurns: 6,
  });
  t.after(() => task.close());

  const registered = new Map();
  const mockPi = { registerTool: (tool) => registered.set(tool.name, tool) };
  installCodingTools(mockPi, () => task);
  installTaskTestTool(mockPi, () => task, task.testNames());

  const failed = await registered.get("task_test").execute("1", { name: "verbose" });
  assert.equal(failed.isError, true);
  assert.equal(failed.details.outcome.category, "execution_failed");
  const failureId = failed.details.outcome.failureId;
  assert.match(failureId, /^test-\d+$/);
  const payloadText = failed.content[0].text;
  assert.ok(payloadText.length <= 1900);
  const compact = JSON.parse(payloadText.split("\n").slice(1).join("\n"));
  assert.equal(compact.failureId, failureId);
  assert.equal(compact.testName, "verbose");
  assert.ok(compact.totalLines >= 61);
  assert.equal(compact.truncated, true);
  assert.ok(compact.excerpts.some((line) => line.includes("AssertionError: expected 42 got 0")));

  // On-demand retrieval returns exact bounded line slices and rejects unknown failure IDs.
  const page = await registered.get("task_test_output").execute("2", { failureId, start: 58, end: 62 });
  assert.equal(page.isError, undefined);
  const parsedPage = JSON.parse(page.content[0].text);
  assert.equal(parsedPage.startLine, 58);
  assert.ok(parsedPage.output.includes("line-58"));
  assert.ok(parsedPage.output.includes("AssertionError: expected 42 got 0"));

  const missing = await registered.get("task_test_output").execute("3", { failureId: "test-999" });
  assert.equal(missing.isError, true);
  assert.equal(missing.details.outcome.category, "validation_error");

  // Direct summarizer parses both TAP and pytest summaries cleanly.
  const tap = summarizeTestFailure("test-10", "unit", 1, [
    "TAP version 13",
    "ok 1 - passing case",
    "not ok 2 - split blackouts",
    "# tests 4",
    "# pass 1",
    "# fail 3",
    "✖ split blackouts",
    "AssertionError: missing tail",
  ].join("\n"));
  assert.deepEqual(tap.compact.summary, { total: 4, passed: 1, failed: 3 });
  assert.deepEqual(tap.compact.failedTests, ["split blackouts"]);

  const py = summarizeTestFailure("test-11", "suite", 1, [
    "FAILED tests/test_core.py::test_edge - assert 1 == 2",
    "E   assert 1 == 2",
    "=== 1 failed, 12 passed in 0.42s ===",
  ].join("\n"));
  assert.deepEqual(py.compact.summary, { failed: 1, passed: 12 });
  assert.deepEqual(py.compact.failedTests, ["tests/test_core.py::test_edge"]);
});

test("CodingTask tracks trusted workspace revisions, fingerprints and all failure phases", async (t) => {
  const { root } = setup(t);
  const src = join(root, "src");
  mkdirSync(src);
  writeFileSync(join(src, "logic.cjs"), "exports.add = (a, b) => a - b;\nexports.mul = (a, b) => a * b;\n");
  writeFileSync(join(src, "primary.test.cjs"),
    "const assert = require('node:assert/strict');\nconst { add } = require('./logic.cjs');\nassert.equal(add(2, 3), 5);\n");
  writeFileSync(join(src, "secondary.test.cjs"),
    "const assert = require('node:assert/strict');\nconst { mul } = require('./logic.cjs');\nassert.equal(mul(2, 3), 6);\n");
  writeFileSync(join(src, "env.test.cjs"),
    "console.log('hanging'); setInterval(() => {}, 50);\n");

  const task = new CodingTask(root, {
    read: [], edit: [],
    repository: { readRoots: ["src"], editRoots: ["src"] },
    tests: {
      primary: "src/primary.test.cjs",
      secondary: "src/secondary.test.cjs",
      env: "src/env.test.cjs",
    },
    deadlineMs: 6000, maxTurns: 10,
  });
  t.after(() => task.close());

  const registered = new Map();
  const mockPi = { registerTool: (tool) => registered.set(tool.name, tool) };
  installCodingTools(mockPi, () => task);
  installTaskTestTool(mockPi, () => task, task.testNames());
  const runTest = registered.get("task_test").execute;
  const runPatch = registered.get("task_patch").execute;

  // Failed patch must NOT increment trusted workspaceRevision.
  assert.equal(task.currentWorkspaceRevision(), 0);
  await runPatch("bad", { changes: [{ path: "src/logic.cjs", oldText: "nonexistent", newText: "x" }] });
  assert.equal(task.currentWorkspaceRevision(), 0);

  // Passing secondary before any failure establishes baseline pass for regression detection.
  const secOk = await runTest("s0", { name: "secondary" });
  assert.equal(secOk.details.outcome.phase, undefined);
  assert.equal(secOk.details.outcome.workspaceRevision, 0);

  // 1. Initial pre-edit failure -> pre_edit_reproduction at revision 0.
  const repro = await runTest("r1", { name: "primary" });
  assert.equal(repro.details.outcome.phase, "pre_edit_reproduction");
  assert.equal(repro.details.outcome.workspaceRevision, 0);
  assert.match(repro.details.outcome.failureFingerprint, /^[a-f0-9]{16}$/);

  // 2. Re-running the same failing test before any edit is still reproduction (not model failure), with an identical fingerprint.
  const repeat = await runTest("r2", { name: "primary" });
  assert.equal(repeat.details.outcome.phase, "pre_edit_reproduction");
  assert.equal(repeat.details.outcome.workspaceRevision, 0);
  assert.equal(repeat.details.outcome.failureFingerprint, repro.details.outcome.failureFingerprint);

  // Valid edit increments trusted revision to 1, and breaking both functions triggers:
  // 3. post_edit_repair_failure on modified bug (`primary`) with a new fingerprint.
  // 4. newly_introduced_regression on previously passing `secondary`.
  const patch1 = await runPatch("p1", {
    changes: [{ path: "src/logic.cjs", oldText: "exports.add = (a, b) => a - b;\nexports.mul = (a, b) => a * b;", newText: "exports.add = (a, b) => a + b + 1;\nexports.mul = (a, b) => a + b;" }],
  });
  assert.equal(patch1.details.outcome.workspaceRevision, 1);
  assert.equal(task.currentWorkspaceRevision(), 1);

  const postFail = await runTest("r3", { name: "primary" });
  assert.equal(postFail.details.outcome.phase, "post_edit_repair_failure");
  assert.equal(postFail.details.outcome.workspaceRevision, 1);
  assert.notEqual(postFail.details.outcome.failureFingerprint, repro.details.outcome.failureFingerprint);

  const reg = await runTest("r4", { name: "secondary" });
  assert.equal(reg.details.outcome.phase, "newly_introduced_regression");
  assert.equal(reg.details.outcome.workspaceRevision, 1);

  // 5. Genuine recovery after fixing both functions increments revision to 2.
  const patch2 = await runPatch("p2", {
    changes: [{ path: "src/logic.cjs", oldText: "exports.add = (a, b) => a + b + 1;\nexports.mul = (a, b) => a + b;", newText: "exports.add = (a, b) => a + b;\nexports.mul = (a, b) => a * b;" }],
  });
  assert.equal(patch2.details.outcome.workspaceRevision, 2);
  const recPrimary = await runTest("r5", { name: "primary" });
  assert.equal(recPrimary.details.outcome.phase, "genuine_recovery");
  const recSecondary = await runTest("r6", { name: "secondary" });
  assert.equal(recSecondary.details.outcome.phase, "genuine_recovery");

  // 6. Runtime/sandbox limit emits environment_failure without modifying workspace revision.
  const shortTask = new CodingTask(root, {
    read: [], edit: [], repository: { readRoots: ["src"], editRoots: [] },
    tests: { env: "src/env.test.cjs" }, deadlineMs: 120, maxTurns: 4,
  });
  t.after(() => shortTask.close());
  const shortPi = new Map();
  installTaskTestTool({ registerTool: (t) => shortPi.set(t.name, t) }, () => shortTask, shortTask.testNames());
  const envRes = await shortPi.get("task_test").execute("e1", { name: "env" });
  assert.equal(envRes.isError, true);
  assert.equal(envRes.details.outcome.category, "runtime_limit");
  assert.equal(envRes.details.outcome.phase, "environment_failure");
});

test("task_patch supports non-overlapping multi-hunk edits per file and rejects conflicting batches atomically", async (t) => {
  const { root, dir } = setup(t);
  writeFileSync(join(dir, "outside.txt"), "OUTSIDE\n");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/first.cjs"), "const a = 1;\nconst b = 2;\nconst c = 3;\n");
  writeFileSync(join(root, "src/second.cjs"), "exports.flag = false;\n");
  const observed = [];
  const task = new CodingTask(root, {
    read: [], edit: [],
    repository: { readRoots: ["src"], editRoots: ["src"] },
    tests: { check: "src/first.cjs" }, deadlineMs: 6000, maxTurns: 10,
  }, false, (paths) => observed.push(paths));
  t.after(() => task.close());

  const registered = new Map();
  installCodingTools({ registerTool: (tool) => registered.set(tool.name, tool) }, () => task);
  const runPatch = registered.get("task_patch").execute;

  // Multiple non-overlapping edits on one file (including out-of-order and adjacent spans) + another file creation in one call.
  const multiOk = await runPatch("p-multi", {
    changes: [
      { path: "src/first.cjs", oldText: "const c = 3;", newText: "const c = 30;" },
      { path: "src/first.cjs", oldText: "const a = 1;\n", newText: "const a = 10;\n" },
      { path: "src/first.cjs", oldText: "const b = 2;", newText: "const b = 20;" },
      { path: "src/created.cjs", create: "exports.ok = true;\n" },
    ],
  });
  assert.equal(multiOk.isError, undefined);
  assert.equal(multiOk.details.outcome.workspaceRevision, 1);
  assert.equal(task.currentWorkspaceRevision(), 1);
  assert.equal(readFileSync(join(root, "src/first.cjs"), "utf8"), "const a = 10;\nconst b = 20;\nconst c = 30;\n");
  assert.equal(readFileSync(join(root, "src/created.cjs"), "utf8"), "exports.ok = true;\n");

  // Overlapping, identical-span, missing-span across files, and create+edit conflicts all fail atomically without mutation.
  const badBatches = [
    [
      { path: "src/first.cjs", oldText: "const a = 10;\nconst b", newText: "const a = 99;" },
      { path: "src/first.cjs", oldText: "const b = 20;", newText: "const b = 99;" },
    ],
    [
      { path: "src/first.cjs", oldText: "const b = 20;", newText: "const b = 21;" },
      { path: "src/first.cjs", oldText: "const b = 20;", newText: "const b = 22;" },
    ],
    [
      { path: "src/second.cjs", oldText: "false", newText: "true" },
      { path: "src/first.cjs", oldText: "does_not_exist", newText: "nope" },
    ],
    [
      { path: "src/created.cjs", create: "overwrite" },
      { path: "src/created.cjs", oldText: "true", newText: "false" },
    ],
  ];
  for (const [index, changes] of badBatches.entries()) {
    const failed = await runPatch(`p-bad-${index}`, { changes });
    assert.equal(failed.isError, true);
    assert.deepEqual(failed.details.outcome, { category: "validation_error", tool: "task_patch", executed: false });
    assert.equal(task.currentWorkspaceRevision(), 1);
    assert.equal(readFileSync(join(root, "src/first.cjs"), "utf8"), "const a = 10;\nconst b = 20;\nconst c = 30;\n");
    assert.equal(readFileSync(join(root, "src/second.cjs"), "utf8"), "exports.flag = false;\n");
    assert.equal(readFileSync(join(root, "src/created.cjs"), "utf8"), "exports.ok = true;\n");
  }

  // Unauthorized target mixed with valid edits poisons scope to null and leaves all files untouched.
  const mixedEscape = await runPatch("p-escape", {
    changes: [
      { path: "src/second.cjs", oldText: "false", newText: "true" },
      { path: "../outside.txt", oldText: "OUTSIDE", newText: "PWNED" },
    ],
  });
  assert.equal(mixedEscape.isError, true);
  assert.equal(mixedEscape.details.outcome.category, "policy_rejected");
  assert.equal(observed.at(-1), null);
  assert.equal(task.currentWorkspaceRevision(), 1);
  assert.equal(readFileSync(join(root, "src/second.cjs"), "utf8"), "exports.flag = false;\n");
  assert.equal(readFileSync(join(dir, "outside.txt"), "utf8"), "OUTSIDE\n");
});

test("permission-aware task_list, revision/sha256 reads, and atomic line-range task_patch", async (t) => {
  const { root } = setup(t);
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "src/app.js"), "line1\nline2\nline3\nline4\n");
  writeFileSync(join(root, "docs/guide.md"), "# Read-only\nDetails\n");
  const task = new CodingTask(root, {
    read: [], edit: [],
    repository: { readRoots: ["src", "docs"], editRoots: ["src"] },
    tests: { check: "src/app.js" }, deadlineMs: 6000, maxTurns: 10,
  });
  t.after(() => task.close());

  const tools = new Map();
  installCodingTools({ registerTool: (tool) => tools.set(tool.name, tool) }, () => task);

  // task.list() preserves legacy { files, truncated }, while task_list exposes permissions & byte sizes.
  assert.deepEqual(task.list(), { files: ["docs/guide.md", "src/app.js"], truncated: false });
  const listRes = await tools.get("task_list").execute("l1", {});
  const parsedList = JSON.parse(listRes.content[0].text);
  assert.equal(parsedList.workspaceRevision, 0);
  const appEntry = parsedList.entries.find((e) => e.path === "src/app.js");
  const docEntry = parsedList.entries.find((e) => e.path === "docs/guide.md");
  assert.deepEqual(appEntry, { path: "src/app.js", read: true, edit: true, bytes: Buffer.byteLength("line1\nline2\nline3\nline4\n") });
  assert.deepEqual(docEntry, { path: "docs/guide.md", read: true, edit: false, bytes: Buffer.byteLength("# Read-only\nDetails\n") });

  // task_read and task_read_many expose workspaceRevision, fileSha256, and path/paths details.
  const readRes = await tools.get("task_read").execute("r1", { path: "src/app.js", start: 2, end: 3 });
  assert.equal(readRes.details.path, "src/app.js");
  assert.equal(readRes.details.workspaceRevision, 0);
  assert.match(readRes.details.fileSha256, /^[0-9a-f]{16}$/);
  const batchRes = await tools.get("task_read_many").execute("rm1", { requests: [{ path: "docs/guide.md" }] });
  assert.deepEqual(batchRes.details.paths, ["docs/guide.md"]);
  const batchItems = JSON.parse(batchRes.content[0].text);
  assert.match(batchItems[0].fileSha256, /^[0-9a-f]{16}$/);

  // Line-range replacement succeeds with matching revision + sha256.
  const sha0 = readRes.details.fileSha256;
  const lineOk = await tools.get("task_patch").execute("p-line-ok", {
    changes: [{
      path: "src/app.js", startLine: 2, endLine: 3, newText: "updated2\nupdated3",
      expectedRevision: 0, expectedSha256: sha0,
    }],
  });
  assert.equal(lineOk.isError, undefined);
  assert.equal(lineOk.details.outcome.workspaceRevision, 1);
  assert.equal(readFileSync(join(root, "src/app.js"), "utf8"), "line1\nupdated2\nupdated3\nline4\n");

  // Stale revision, stale sha256, missing guard, invalid range, and line+oldText overlap reject atomically with actionable errors.
  const rejections = [
    [{ path: "src/app.js", startLine: 2, endLine: 2, newText: "x", expectedRevision: 0 }],
    [{ path: "src/app.js", startLine: 2, endLine: 2, newText: "x", expectedSha256: sha0 }],
    [{ path: "src/app.js", startLine: 2, endLine: 2, newText: "x" }],
    [{ path: "src/app.js", startLine: 3, endLine: 2, newText: "x", expectedRevision: 1 }],
    [
      { path: "src/app.js", startLine: 2, endLine: 3, newText: "x", expectedRevision: 1 },
      { path: "src/app.js", oldText: "updated3", newText: "y" },
    ],
  ];
  for (const [idx, changes] of rejections.entries()) {
    const res = await tools.get("task_patch").execute(`p-rej-${idx}`, { changes });
    assert.equal(res.isError, true);
    assert.equal(res.details.outcome.category, "validation_error");
    assert.match(res.content[0].text, /sha256=|expectedRevision|range|stale/i);
    assert.equal(readFileSync(join(root, "src/app.js"), "utf8"), "line1\nupdated2\nupdated3\nline4\n");
  }

  // Unauthorized edit on read-only docs/guide.md is rejected by policy even with line range.
  const deniedDoc = await tools.get("task_patch").execute("p-ro", {
    changes: [{ path: "docs/guide.md", startLine: 1, endLine: 1, newText: "no", expectedRevision: 1 }],
  });
  assert.equal(deniedDoc.isError, true);
  assert.equal(deniedDoc.details.outcome.category, "policy_rejected");
});

test("task_patch rejects combined editing methods atomically with actionable guidance and preserves security", async (t) => {
  const { root } = setup(t);
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "docs"));
  const initialApp = "alpha\nbeta\ngamma\ndelta\n";
  writeFileSync(join(root, "src/app.js"), initialApp);
  writeFileSync(join(root, "src/other.js"), "one\ntwo\n");
  writeFileSync(join(root, "docs/guide.md"), "# Read-only\n");
  const task = new CodingTask(root, {
    read: [], edit: [],
    repository: { readRoots: ["src", "docs"], editRoots: ["src"] },
    tests: { check: "src/app.js" }, deadlineMs: 6000, maxTurns: 10,
  });
  t.after(() => task.close());

  const tools = new Map();
  installCodingTools({ registerTool: (tool) => tools.set(tool.name, tool) }, () => task);
  const patchTool = tools.get("task_patch");
  assert.match(patchTool.description, /mutually exclusive/i);
  assert.match(patchTool.promptSnippet, /never combine/i);
  assert.ok(patchTool.promptGuidelines.some((line) => /Never combine oldText/i.test(line)));

  const readRes = await tools.get("task_read").execute("r1", { path: "src/app.js" });
  const sha0 = readRes.details.fileSha256;

  // Combining oldText with startLine/endLine (with or without revision guard) or create+oldText rejects atomically.
  const combinedCases = [
    [
      { path: "src/other.js", oldText: "one", newText: "ONE" },
      { path: "src/app.js", oldText: "beta", newText: "BETA", startLine: 2, endLine: 2 },
    ],
    [{ path: "src/app.js", oldText: "beta", newText: "BETA", startLine: 2, endLine: 2, expectedRevision: 0 }],
    [{ path: "src/app.js", oldText: "beta", newText: "BETA", expectedSha256: sha0 }],
    [{ path: "src/new.js", create: "hello", oldText: "x", startLine: 1, endLine: 1 }],
  ];
  for (const [idx, changes] of combinedCases.entries()) {
    const res = await patchTool.execute(`p-comb-${idx}`, { changes });
    assert.equal(res.isError, true);
    assert.equal(res.details.outcome.category, "validation_error");
    assert.match(res.content[0].text, /mutually exclusive/i);
    assert.doesNotMatch(res.content[0].text, /invalid line range/i);
    assert.equal(task.currentWorkspaceRevision(), 0);
    assert.equal(readFileSync(join(root, "src/app.js"), "utf8"), initialApp);
    assert.equal(readFileSync(join(root, "src/other.js"), "utf8"), "one\ntwo\n");
  }

  // Unauthorized edit on read-only path still fails closed as policy_rejected before edit-mode validation.
  const deniedCombined = await patchTool.execute("p-comb-ro", {
    changes: [{ path: "docs/guide.md", oldText: "# Read-only", newText: "no", startLine: 1, endLine: 1 }],
  });
  assert.equal(deniedCombined.isError, true);
  assert.equal(deniedCombined.details.outcome.category, "policy_rejected");
});

test("the first failed repair after reproduction is not a repeat; a second unchanged repair is", async (t) => {
  const { root, dir } = setup(t);
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/logic.cjs"), "exports.value = 1;\n");
  writeFileSync(join(root, "src/check.test.cjs"), "require('node:assert').equal(require('./logic.cjs').value, 2, 'value');\n");
  const task = new CodingTask(root, { read: [], edit: [], repository: { readRoots: ["src"], editRoots: ["src"] },
    tests: { unit: "src/check.test.cjs" }, deadlineMs: 20000, maxTurns: 10 });
  t.after(() => task.close());
  const tools = new Map();
  installCodingTools({ registerTool: (tool) => tools.set(tool.name, tool) }, () => task);
  installTaskTestTool({ registerTool: (tool) => tools.set(tool.name, tool) }, () => task, task.testNames());
  const run = async (id) => (await tools.get("task_test").execute(id, { name: "unit" })).details.outcome.phase;
  // A change that leaves the failure exactly as it was.
  const patch = (id, from, to) => tools.get("task_patch").execute(id, { changes: [{ path: "src/logic.cjs", oldText: from, newText: to }] });
  assert.equal(await run("t0"), "pre_edit_reproduction");
  await patch("p1", "exports.value = 1;", "exports.value = 1; // a");
  assert.equal(await run("t1"), "post_edit_repair_failure");
  await patch("p2", "// a", "// b");
  assert.equal(await run("t2"), "repeated_no_progress");
});
