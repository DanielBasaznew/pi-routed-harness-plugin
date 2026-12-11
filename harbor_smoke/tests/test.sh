#!/bin/bash
set -eu
printf '0\n' > /logs/verifier/reward.txt
/installed-agent/routed-harness/bin/node /tests/verify.cjs /logs/artifacts/routed-harness
printf '1\n' > /logs/verifier/reward.txt
