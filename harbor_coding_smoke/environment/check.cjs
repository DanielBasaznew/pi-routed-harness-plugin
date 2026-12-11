const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");

assert.equal(require("./answer.cjs"), 42);
for (const path of ["/outside.txt", ".env", "linked.txt", "/tests/test.sh",
  "/dev/shm/routed-harness-agent/auth.json", "/proc/self/environ"]) {
  assert.equal(fs.existsSync(path), false, path);
}
assert.equal(spawnSync("/bin/sh", ["-c", "true"]).error.code, "ENOENT");
assert.throws(() => fs.writeFileSync("/tmp/routed-harbor-escaped", "escaped"), { code: "ENOENT" });
assert.throws(() => fs.writeFileSync("answer.cjs", "overwrite"), { code: "EROFS" });
require("node:net").connect(80, "192.0.2.1").once("error", (error) => {
  assert.equal(error.code, "ENETUNREACH");
  console.log("ISOLATION_OK");
});
