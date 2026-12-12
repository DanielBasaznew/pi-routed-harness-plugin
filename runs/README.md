# Reproduction Runs (`76a1475`, Label: `reproduction_76a1475`)

These directories contain the **sanitized post-loss reproduction** of the `15` official held-out trials (`HELDOUT.md`, `5` tasks × `A`, `B`, `Best`) executed on **2026-12-12 (`12:01–13:00+03:00`)** from an isolated detached Git worktree at exact frozen commit `76a147565ab256bbd15021b68b71b6c1a77cfda3`.

- **Why this exists separately:** Raw `/tmp/heldout-run-{A,B,Best}/` directories from the original evaluation (`03:13–04:05+03:00`) were cleared when WSL restarted before export. Surviving original verbatim files and derived metrics remain preserved separately in [evidence/official-76a1475/](../evidence/official-76a1475/README.md) and [RESULTS.md](../RESULTS.md); this directory **never overwrites** original records.
- **Provenance:** All `15` reproduction trials share `gitHead: 76a147565ab256bbd15021b68b71b6c1a77cfda3`, `gitDirty: false`, `runtimeSha256: 06571172d968f4dcf08347b74b6d743ae65f46a205a7f47da87a5234a04adaec`, `policySha256: 314e3ef2cffd7955bf58b2ce4b67553403211c52529e702dd5289a01c7249bd8`, `sourcePolicySha256: 32257e7881f657a033a409a2c293d12a417c6d66c4299f9977ce46511098734c`, and `dockerSeccompSha256: 0ea29991ecf82375006a1ff508e3dab2fe55e4fd2cb8977baed7f860efe8e986`.
- **Credential safety:** Private raw `agent/pi/`, `agent/pi.txt`, `agent/trajectory.json`, and Harbor build files stay in `~/10academy/evidence-archive/official-76a1475-reproduction/` (backed up in two verified tar/incremental locations). Home directory prefixes in exported JSON/logs are replaced with `~`.
- **Cost basis:** `actualBillingUsd` is `null` across all `15` trials; USD values are published reference estimates.

## `best-after-fix/`

Exported outputs of the separate "Best, after fix" evaluation: five held-out tasks, Best only, one attempt each, commit `cf3859d78dd954e17fd5f91e03c7194d18af2e85`. It is not part of the reproduction above. `outcomes.json` lists the outcomes, `plan.json` and `policy.json` the configuration, and `raw-SHA256SUMS.txt` the checksums of the private originals.
