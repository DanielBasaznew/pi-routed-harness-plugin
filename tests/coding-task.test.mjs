import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CodingTask, installCodingTools, installTaskTestTool } from "../src/coding-task.ts";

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
