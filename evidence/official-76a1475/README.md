# First official evaluation (2026-12-12, commit `76a1475`)

All 15 held-out trials ran between 03:13 and about 04:05 EAT with the frozen policy `benchmark-tuning-policy.json`.

**The raw evidence is lost.** The trials were written to `/tmp/heldout-run-{A,B,Best}`. `/tmp` is in memory on this machine, and WSL started again at 07:45 EAT before the files were copied. No Harbor output, trace or receipt survives.

What survives is a read-only analysis made at 04:08–04:12 EAT, while the files existed. [step-3333](recovered/step-3333-summary-and-provenance.txt) holds its per-task figures, and [MANIFEST.md](recovered/MANIFEST.md) lists the rest.

| Configuration | Passed | Reference cost | Calls | Model switches | Effort changes | Accounting |
|---|---:|---:|---:|---:|---:|---|
| A | 1/5 | $0.7803796 | 106 | 0 | 0 | complete |
| B | 0/5 | $0.1545638 (partial) | 88 | 0 | 0 | incomplete in all five |
| Best | 1/5 | $0.6827736 | 109 | 0 | 8 | complete |

## What was checked again later
- Tokens times published prices reproduce every per-task cost and all three totals.
- The recorded hashes of 18 code files, 5 manifests and the policy match commit `76a1475`.

This shows that the record is consistent. It does not replace the run files: the pass results, latencies and token counts cannot be traced to source.

## What it showed
- All five B trials stopped on Gemini's free-tier limit (HTTP 429), so B was not a fair test of the model.
- Best never changed model. Its first call went to Sol because the scope was unknown, and Pi could not pass Sol's tool calls to Gemini afterwards. The 12.5% lower cost came from changing effort only.
- Two tasks, `fusesoc` and `ytmusicapi`, failed in the verifier on network access, so they may not be passable here by any configuration.
- The in-session test tool did not work properly in any of the five repositories.

## Changes made after these results
Commits from `ebca5c0` onward came later, and the results were known to the project. Request pacing, retries, scope handling and sandbox limits address problems that also appeared in these trials. A new run on that code is therefore a **revised evaluation**, not a first result on unseen tasks.
