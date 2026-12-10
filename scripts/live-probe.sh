#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

export ROUTED_HARNESS_MODEL_A="${ROUTED_HARNESS_MODEL_A:-openai-codex/gpt-6.2-sol}"
export ROUTED_HARNESS_MODEL_B="${ROUTED_HARNESS_MODEL_B:-openai-codex/gpt-6.1-sol}"
auth_file="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/auth.json"
node_bin=$(readlink -f "$(command -v node)")
out=$(mktemp -d /tmp/routed-harness-codex.XXXXXX)

# Only the Codex OAuth record enters the disposable container via stdin.
"$node_bin" -e '
  const fs = require("node:fs");
  try {
    const auth = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))["openai-codex"];
    if (auth?.type !== "oauth") throw new Error();
    process.stdout.write(JSON.stringify({"openai-codex": auth}));
  } catch {
    console.error("Could not load a Pi OpenAI Codex OAuth entry.");
    process.exitCode = 1;
  }
' "$auth_file" |
docker run --rm -i --pull never --read-only --cap-drop ALL \
  --security-opt no-new-privileges --tmpfs /tmp:rw,mode=1777 \
  --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -e ROUTED_HARNESS_MODEL_A -e ROUTED_HARNESS_MODEL_B -e ROUTED_HARNESS_ENGINE \
  -e ROUTED_HARNESS_TRACE=/evidence/trace.jsonl \
  --mount "type=bind,src=$node_bin,dst=/usr/local/bin/node,readonly" \
  --mount "type=bind,src=$PWD/node_modules,dst=/work/node_modules,readonly" \
  --mount "type=bind,src=$PWD/src,dst=/work/src,readonly" \
  --mount "type=bind,src=$PWD/policy.json,dst=/work/policy.json,readonly" \
  --mount "type=bind,src=$PWD/README.md,dst=/work/README.md,readonly" \
  --mount "type=bind,src=$out,dst=/evidence" --workdir /work ubuntu:latest \
  bash -euc '
    umask 077
    mkdir /tmp/pi-agent
    cat > /tmp/pi-agent/auth.json
    pi() {
      node node_modules/.bin/pi --agent-dir /tmp/pi-agent \
        --no-extensions --no-skills --no-prompt-templates --no-context-files \
        --no-themes --extension /work/src/index.ts "$@"
    }
    pi --version
    if ! pi --list-models >/tmp/models.txt 2>/tmp/pi.stderr; then
      echo "Pi model listing failed." >&2
      exit 1
    fi
    for model in "$ROUTED_HARNESS_MODEL_A" "$ROUTED_HARNESS_MODEL_B"; do
      awk -v ref="$model" "(\$1 \"/\" \$2) == ref {found=1} END {exit !found}" /tmp/models.txt ||
        { echo "A configured model is unavailable in this container." >&2; exit 1; }
    done
    if ! pi --model routed-harness/probe --thinking low --tools read --no-session --print --mode json \
      "First call the read tool exactly once on README.md. After the tool result, reply with only the first Markdown heading. Do not call another tool." \
      >/tmp/pi.jsonl 2>/tmp/pi.stderr; then
      echo "Pi failed to complete the live probe." >&2
      exit 1
    fi
    node --input-type=commonjs -e '\''
      const fs = require("node:fs");
      const assert = require("node:assert/strict");
      const read = path => fs.readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
      const evidence = read("/evidence/trace.jsonl");
      let events;
      try {
        events = read("/tmp/pi.jsonl");
      } catch {
        throw new Error("Pi did not emit valid JSON events.");
      }
      const toolEnds = events.filter(event => event.type === "tool_execution_end");
      const assistants = events.filter(event => event.type === "message_end" && event.message.role === "assistant");
      const [marker, first, second] = evidence;
      assert.equal(evidence.length, 3);
      assert.equal(marker.type, "extension_loaded");
      assert.equal(first.type, "call");
      assert.equal(second.type, "call");
      assert.equal(toolEnds.length, 1);
      assert.equal(toolEnds[0].toolName, "read");
      assert.equal(toolEnds[0].isError, false);
      assert.equal(assistants.length, 2);
      assert.equal(marker.runId, first.runId);
      assert.equal(first.runId, second.runId);
      assert.equal(first.taskId, second.taskId);
      assert.notEqual(first.requestId, second.requestId);
      assert.equal(first.reason, "user");
      assert.equal(second.reason, "continuation");
      assert.equal(first.switched, false);
      assert.equal(second.switched, true);
      assert.deepEqual(second.previous, first.dispatched);
      assert.equal(second.scope.observedActions, 1);
      assert.deepEqual(first.budgetAfter.tokens, second.budgetBefore.tokens);
      for (const [index, call] of [first, second].entries()) {
        const model = process.env[index === 0 ? "ROUTED_HARNESS_MODEL_A" : "ROUTED_HARNESS_MODEL_B"];
        assert.equal(call.dispatched.provider + "/" + call.dispatched.id, model);
        assert.equal(call.matched, true);
        assert.ok(call.latencyMs > 0);
        assert.ok(call.usage.totalTokens > 0);
        for (const key of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) {
          assert.equal(call.usage[key], assistants[index].message.usage[key]);
        }
        assert.equal(call.recommendation?.engine, process.env.ROUTED_HARNESS_ENGINE);
        if (process.env.ROUTED_HARNESS_ENGINE) {
          assert.equal(call.policy.mode, "shadow");
          assert.equal(call.policy.dispatchReady, false);
          assert.equal(call.policy.recommendation.engine, process.env.ROUTED_HARNESS_ENGINE);
          assert.ok(call.policy.policyVersion);
        }
      }
    '\''
  '
printf 'Probe passed. Sanitized trace: %s/trace.jsonl\n' "$out"
