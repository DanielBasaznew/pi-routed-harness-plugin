#!/bin/bash
set -eu
printf '0\n' > /logs/verifier/reward.txt
test ! -e /dev/shm/routed-harness-agent
/installed-agent/routed-harness/bin/node /tests/verify.cjs /workspace /logs/artifacts/routed-harness
printf '1\n' > /logs/verifier/reward.txt
