# Reproduction Call Traces (`76a1475`, Label: `reproduction_76a1475`)

Sanitized `trace.jsonl` files exported from the isolated `76a1475` held-out reproduction (`2026-12-12 12:01–13:00+03:00`):

- Top-level `traces/<taskId>.jsonl`: `Best` (`weighted` + `benchmark-tuning-policy.json`) call-by-call traces for all `5` tasks in [HELDOUT.md](../HELDOUT.md), matching the repo layout expected for `Best` traces.
- Mode subdirectories `traces/A/<taskId>.jsonl`, `traces/B/<taskId>.jsonl`, `traces/Best/<taskId>.jsonl`: complete sanitized `trace.jsonl` files across all `15` reproduction trials.
- Original pre-restart trace excerpts remain separately preserved in [evidence/official-76a1475/recovered/](../evidence/official-76a1475/recovered/MANIFEST.md).

## `best-after-fix/`

Decision records of the separate "Best, after fix" evaluation: five held-out tasks, Best only, one attempt each, commit `cf3859d78dd954e17fd5f91e03c7194d18af2e85`. It is not part of the reproduction above. Each file is the unchanged trace in `runs/best-after-fix/<task>/trace.jsonl` plus one final `task_outcome` row.
