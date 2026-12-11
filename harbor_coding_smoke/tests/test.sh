#!/bin/bash
set -eu
printf '0\n' > /logs/verifier/reward.txt
test ! -e /dev/shm/routed-harness-agent
test ! -e /tmp/routed-harbor-escaped
test "$(cat /workspace/answer.cjs)" = 'module.exports = 42;'
/installed-agent/routed-harness/bin/node /tests/verify.cjs /logs/artifacts/routed-harness /logs/agent/pi.txt
printf '1\n' > /logs/verifier/reward.txt
