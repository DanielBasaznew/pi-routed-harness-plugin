#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

export ROUTED_HARNESS_MODEL_A="${ROUTED_HARNESS_MODEL_A:-openai-codex/gpt-6.2-sol}"
mode="${ROUTED_HARNESS_MODE:-probe}"
if [[ "$mode" == active ]]; then
  export ROUTED_HARNESS_MODEL_B="${ROUTED_HARNESS_MODEL_B:-google/gemini-3.5-flash-lite}"
  : "${ROUTED_HARNESS_ENGINE:?Select rules or weighted for the active probe}"
else
  export ROUTED_HARNESS_MODEL_B="${ROUTED_HARNESS_MODEL_B:-openai-codex/gpt-6.1-sol}"
fi
if [[ "$ROUTED_HARNESS_MODEL_A" == google/* || "$ROUTED_HARNESS_MODEL_B" == google/* ]] && [[ -z "${GEMINI_API_KEY:-}" ]]; then
  echo "Supply GEMINI_API_KEY via a private environment before running this probe." >&2
  exit 1
fi
policy_file=$(realpath "${ROUTED_HARNESS_POLICY:-$PWD/policy.json}")
auth_file="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/auth.json"
node_bin=$(readlink -f "$(command -v node)")
out=$(mktemp -d /tmp/routed-harness-codex.XXXXXX)
printf 'Sanitized evidence directory: %s\n' "$out"

# Send only the requested credentials over stdin into container tmpfs.
"$node_bin" -e '
  const fs = require("node:fs");
  try {
    const auth = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))["openai-codex"];
    if (auth?.type !== "oauth") throw new Error();
    const selected = {"openai-codex": auth};
    if ([process.env.ROUTED_HARNESS_MODEL_A, process.env.ROUTED_HARNESS_MODEL_B].some(ref => ref?.startsWith("google/"))) {
      selected.google = { type: "api_key", key: process.env.GEMINI_API_KEY };
    }
    process.stdout.write(JSON.stringify(selected));
  } catch {
    console.error("Could not load a Pi OpenAI Codex OAuth entry.");
    process.exitCode = 1;
  }
' "$auth_file" |
docker run --rm -i --pull never --read-only --cap-drop ALL \
  --security-opt no-new-privileges --tmpfs /tmp:rw,mode=1777 \
  --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -e ROUTED_HARNESS_MODEL_A -e ROUTED_HARNESS_MODEL_B -e ROUTED_HARNESS_ENGINE \
  -e ROUTED_HARNESS_MODE="$mode" -e ROUTED_HARNESS_SCOPE=public-readme \
  -e ROUTED_HARNESS_REFERENCE_PROBE \
  -e ROUTED_HARNESS_TRACE=/evidence/trace.jsonl \
  -e ROUTED_HARNESS_LEDGER_DIR=/evidence \
  --mount "type=bind,src=$node_bin,dst=/usr/local/bin/node,readonly" \
  --mount "type=bind,src=$PWD/node_modules,dst=/work/node_modules,readonly" \
  --mount "type=bind,src=$PWD/src,dst=/work/src,readonly" \
  --mount "type=bind,src=$policy_file,dst=/work/policy.json,readonly" \
  --mount "type=bind,src=$PWD/README.md,dst=/work/README.md,readonly" \
  --mount "type=bind,src=$out,dst=/evidence" --workdir /work ubuntu:latest \
  bash -euc '
    umask 077
    mkdir /tmp/pi-agent
    cat > /tmp/pi-agent/auth.json
    printf "%s\n" "{\"transport\":\"sse\",\"retry\":{\"enabled\":false,\"provider\":{\"maxRetries\":0}}}" > /tmp/pi-agent/settings.json
    pi() {
      node node_modules/.bin/pi --agent-dir /tmp/pi-agent \
        --no-extensions --no-skills --no-prompt-templates --no-context-files \
        --no-themes --extension /work/src/index.ts "$@"
    }
    pi --version
    target=routed-harness/probe
    [[ "$ROUTED_HARNESS_MODE" != active ]] || target=routed-harness/auto
    prompt=$(node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --input-type=module -e "import {readmeTask} from \"./src/probe-task.ts\"; console.log(readmeTask)")
    if [[ "${ROUTED_HARNESS_REFERENCE_PROBE:-}" == 1 ]]; then
      [[ "$target" == routed-harness/auto ]] || { echo "Reference probe requires active mode." >&2; exit 1; }
      prompt=$(node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --input-type=module -e "import {crossProviderTask} from \"./src/probe-task.ts\"; console.log(crossProviderTask)")
    fi
    if ! pi --model "$target" --thinking low --tools read --no-session --print --mode json \
      "$prompt" \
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
      const marker = evidence.find(record => record.type === "extension_loaded");
      const calls = evidence.filter(record => record.type === "call");
      const active = process.env.ROUTED_HARNESS_MODE === "active";
      const reference = process.env.ROUTED_HARNESS_REFERENCE_PROBE === "1";
      const [first, second] = calls;
      assert.equal(calls.length, 2, "Expected two completed calls; inspect sanitized trace for policy block");
      assert.equal(marker.type, "extension_loaded");
      assert.equal(first.type, "call");
      assert.equal(second.type, "call");
      assert.equal(toolEnds.length, reference ? 2 : 1);
      assert.ok(toolEnds.every(event => event.toolName === "read"));
      assert.equal(toolEnds.filter(event => event.isError).length, reference ? 1 : 0);
      assert.equal(assistants.length, 2);
      assert.equal(marker.runId, first.runId);
      assert.equal(first.runId, second.runId);
      assert.equal(first.taskId, second.taskId);
      assert.notEqual(first.requestId, second.requestId);
      assert.equal(first.reason, "user");
      assert.equal(second.reason, "continuation");
      assert.equal(first.switched, false);
      if (!active) assert.equal(second.switched, true);
      assert.deepEqual(second.previous, first.dispatched);
      assert.equal(second.scope.observedActions, reference ? 2 : 1);
      if (reference) {
        assert.equal(first.dispatched.provider, "google");
        assert.equal(second.dispatched.provider, "openai-codex");
        assert.equal(second.switched, true);
        const receipt = evidence.find(record => record.type === "task_receipt");
        assert.equal(receipt?.referenceBudget.actual, false);
      }
      assert.deepEqual(first.budgetAfter.tokens, second.budgetBefore.tokens);
      for (const [index, call] of [first, second].entries()) {
        const model = process.env[index === 0 ? "ROUTED_HARNESS_MODEL_A" : "ROUTED_HARNESS_MODEL_B"];
        if (!active) assert.equal(call.dispatched.provider + "/" + call.dispatched.id, model);
        else assert.deepEqual(call.dispatched, { provider: call.policy.approved.model.provider, id: call.policy.approved.model.id });
        assert.equal(call.matched, true);
        assert.ok(call.latencyMs > 0);
        assert.ok(call.usage.totalTokens > 0);
        for (const key of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) {
          assert.equal(call.usage[key], assistants[index].message.usage[key]);
        }
        assert.equal(call.recommendation?.engine, process.env.ROUTED_HARNESS_ENGINE);
        if (process.env.ROUTED_HARNESS_ENGINE) {
          assert.equal(call.policy.mode, active ? "active" : "shadow");
          assert.equal(call.policy.dispatchReady, active);
          assert.equal(call.policy.recommendation.engine, process.env.ROUTED_HARNESS_ENGINE);
          assert.ok(call.policy.policyVersion);
        }
      }
    '\''
  '
printf 'Probe passed. Sanitized trace: %s/trace.jsonl\n' "$out"
