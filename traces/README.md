# Reproduction Call Traces (`76a1475`, Label: `reproduction_76a1475`)

Sanitized `trace.jsonl` files exported from the isolated `76a1475` held-out reproduction (`2026-12-12 12:01–13:00+03:00`):

- Top-level `traces/<taskId>.jsonl`: `Best` (`weighted` + `benchmark-tuning-policy.json`) call-by-call traces for all `5` tasks in [HELDOUT.md](../HELDOUT.md), matching the repo layout expected for `Best` traces.
- Mode subdirectories `traces/A/<taskId>.jsonl`, `traces/B/<taskId>.jsonl`, `traces/Best/<taskId>.jsonl`: complete sanitized `trace.jsonl` files across all `15` reproduction trials.
- Original pre-restart trace excerpts remain separately preserved in [evidence/official-76a1475/recovered/](../evidence/official-76a1475/recovered/MANIFEST.md).
