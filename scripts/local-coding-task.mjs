import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const [workspace, manifestFile, policyFile, artifactDir, providerFile, prompt, ...extra] = process.argv.slice(2);
if (!workspace || !manifestFile || !policyFile || !artifactDir || !providerFile || !prompt || extra.length) {
  throw new Error("Usage: node scripts/local-coding-task.mjs WORKSPACE MANIFEST POLICY NEW_ARTIFACT_DIR LOCAL_PROVIDER PROMPT");
}

const repo = fileURLToPath(new URL("..", import.meta.url));
const root = realpathSync(workspace);
const manifest = realpathSync(manifestFile);
const policy = realpathSync(policyFile);
const provider = realpathSync(providerFile);
const target = resolve(artifactDir);
const artifacts = join(realpathSync(dirname(target)), basename(target));
for (const path of [manifest, policy, provider, artifacts]) {
  const fromRoot = relative(root, path);
  if (!isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith(".." + sep)) {
    throw new Error("Keep operator configuration, provider code and artifacts outside the task workspace.");
  }
}

mkdirSync(artifacts, { mode: 0o700 });
mkdirSync(join(artifacts, "ledger"), { mode: 0o700 });
const home = mkdtempSync(join(tmpdir(), "routed-coding-agent-"));
try {
  const agent = join(home, "agent");
  mkdirSync(agent);
  writeFileSync(join(agent, "settings.json"), JSON.stringify({
    transport: "sse", retry: { enabled: false, provider: { maxRetries: 0 } },
  }));
  const invocation = spawnSync(process.execPath, [
    join(repo, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
    "--print", "--offline", "--agent-dir", agent, "--no-session", "--no-approve", "--no-mcp",
    "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-themes", "--tools", "task_read,task_read_many,task_edit,task_test,task_test_output,task_list,task_search,task_patch,task_delegate",
    "--model", "routed-harness/coding", "--extension", join(repo, "src/index.ts"), "--extension", provider,
    "--", "Coding task\n\n" + prompt,
  ], {
    cwd: root, stdio: ["ignore", "inherit", "inherit"],
    env: {
      HOME: home, PATH: "/usr/bin:/bin",
      ROUTED_HARNESS_MODE: "coding", ROUTED_HARNESS_ENGINE: "weighted",
      ROUTED_HARNESS_SCOPE_AUDIT: process.env.ROUTED_HARNESS_SCOPE_AUDIT ?? "1",
      ROUTED_HARNESS_TASK_MANIFEST: manifest, ROUTED_HARNESS_POLICY: policy,
      ROUTED_HARNESS_TRACE: join(artifacts, "trace.jsonl"), ROUTED_HARNESS_LEDGER_DIR: join(artifacts, "ledger"),
    },
  });
  if (invocation.error) throw invocation.error;
  process.exitCode = invocation.status ?? 1;
} finally {
  rmSync(home, { recursive: true, force: true });
}
