# Official Held-Out Evaluation Results (`HELDOUT.md`)

> [!IMPORTANT]
> **Provenance & Evidence Status (Original Evaluation at `76a1475`):**
> All `15` held-out trials (`A`, `B`, `Best` × `5` tasks in [HELDOUT.md](HELDOUT.md)) ran on **2026-12-12 (`03:13–04:05+03:00`)** against frozen commit [`76a147565ab256bbd15021b68b71b6c1a77cfda3`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/commit/76a147565ab256bbd15021b68b71b6c1a77cfda3) and frozen policy [benchmark-tuning-policy.json](benchmark-tuning-policy.json) (`policySha256`: `314e3ef2cffd7955bf58b2ce4b67553403211c52529e702dd5289a01c7249bd8`, `runtimeSha256`: `06571172d968f4dcf08347b74b6d743ae65f46a205a7f47da87a5234a04adaec`).
> The raw `/tmp/heldout-run-{A,B,Best}/` trial directories were cleared when WSL restarted before export. What survives durably in the repository is:
> - **Original verbatim files & live inspection outputs:** `benchmark-plan-{A,B,Best}.json` and `15` verbatim live inspection logs captured at `04:08–04:12+03:00` before `/tmp` loss. [MANIFEST.md](evidence/official-76a1475/recovered/MANIFEST.md) lists them: the summary and reconciliation logs are here, the longer ones in commit `80c0806`.
> - **Per-task figures:** [step-3333](evidence/official-76a1475/recovered/step-3333-summary-and-provenance.txt), explained in [evidence/official-76a1475/README.md](evidence/official-76a1475/README.md).
> - **Permanently unavailable raw artifacts:** Full Harbor `result.json` files, full `agent/trajectory.json` / `pi.txt` transcripts, full raw `trace.jsonl` files, and `ledger/*.jsonl` journals. Nothing missing has been reconstructed or fabricated. `runs/` and `traces/` hold only the two later evaluations: the reproduction and "Best, after fix".
> - **Cost basis:** **`actualBillingUsd` is `null` across all `15` trials.** All USD figures below are **published reference estimates** (`tokens × published rate cards`), not verified provider billing. GPT-6.2 Sol ran under OpenAI Codex OAuth subscription credentials; Gemini 3.5 Flash-Lite ran on Google AI Studio Free Tier.

---

## Reconciled token and cost totals

Every run in this file predates the routed compaction and the coding-mode `/route off` added later. None of them contains either.

`python3 scripts/reconcile-results.py` generates this table from the surviving original log, `runs/` and `traces/`; `--check` compares it. Costs are tokens times published rates, shown to eight decimals everywhere in this file. That is exact at these rates, so buckets add up to totals and tasks add up to aggregates with no rounding difference. Recorded outcomes and token counts are unchanged; only the printed precision is new.

<!-- reconciled:start -->
| Evaluation | Config | Uncached input | Cached input | Cache writes | Output | Total | Cost per passed task | Complete |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Original | A | 206,406<br>$0.41281200 | 1,816,576<br>$0.18165760 | 0<br>$0.00000000 | 18,591<br>$0.18591000 | $0.78037960 | $0.78037960 | 5/5 |
| Original | B | 286,571<br>$0.08597130 | 809,832<br>$0.02429496 | 0<br>$0.00000000 | 17,719<br>$0.04429750 | $0.15456376 (lower bound) | undefined | 0/5 |
| Original | Best | 210,438<br>$0.42087600 | 1,246,976<br>$0.12469760 | 0<br>$0.00000000 | 13,720<br>$0.13720000 | $0.68277360 | $0.68277360 | 5/5 |
| Reproduction | A | 233,271<br>$0.46654200 | 2,052,096<br>$0.20520960 | 0<br>$0.00000000 | 22,932<br>$0.22932000 | $0.90107160 | $0.90107160 | 5/5 |
| Reproduction | B | 222,438<br>$0.06673140 | 633,817<br>$0.01901451 | 0<br>$0.00000000 | 2,022<br>$0.00505500 | $0.09080091 (lower bound) | undefined | 1/5 |
| Reproduction | Best | 221,420<br>$0.44284000 | 1,173,248<br>$0.11732480 | 0<br>$0.00000000 | 15,888<br>$0.15888000 | $0.71904480 | $0.71904480 | 5/5 |
| Best, after fix | Best | 246,488<br>$0.32330240 | 1,450,166<br>$0.12190498 | 0<br>$0.00000000 | 26,843<br>$0.15674000 | $0.60194738 | $0.60194738 | 5/5 |
<!-- reconciled:end -->

B is a lower bound. Nine of its ten trials lost the usage of a failed provider call (all five original, four reproduced), and that usage is not estimated.

---

## Original Evaluation (`76a1475`) — Aggregate Results

One attempt per task (`maxTurns: 24`, `deadlineMs: 600000`, `maxRetries: 0`, `NO_NETWORK` verifier/environment, identical [harbor_heldout/manifests](harbor_heldout/manifests) and Docker overlay).

| Configuration | Passed | Total Reference Cost | Cost / Passed Task | Uncached Input Cost (`Tokens`) | Cached Input Cost (`Tokens`) | Output Cost (`Tokens`) | Cache Hit Rate | Median Call Latency | Agent Wall (`Mean / Task`) | Trial Wall (`Mean / Task`) | Switches / Effort Changes | Accounting Complete |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **A**: `openai-codex/gpt-6.2-sol@medium` (pinned) | `1/5` (`20%`) | `$0.78037960` | `$0.78037960` | `$0.41281200` (`206,406`) | `$0.18165760` (`1,816,576`) | `$0.18591000` (`18,591`) | `89.80%` | `2,773.5 ms` | `728.74 s` (`145.75 s`) | `1,236.14 s` (`247.23 s`) | `0 / 0` | `5/5` |
| **B**: `google/gemini-3.5-flash-lite@low` (pinned) | `0/5` (`0%`) | `$0.15456376` *(partial)* | **Undefined** (`0` passed) | `$0.08597130` (`286,571`) | `$0.02429496` (`809,832`) | `$0.04429750` (`17,719`) | `73.86%` | `993.5 ms` | `193.35 s` (`38.67 s`) | `513.46 s` (`102.69 s`) | `0 / 0` | **`0/5`** (`unknownCalls=1` each) |
| **Best**: `weighted` + `benchmark-tuning-policy.json` | `1/5` (`20%`) | **`$0.68277360`** (`-12.51%` vs `A`) | **`$0.68277360`** (`-12.51%` vs `A`) | `$0.42087600` (`210,438`) | `$0.12469760` (`1,246,976`) | `$0.13720000` (`13,720`) | `85.56%` | `2,523 ms` | `603.20 s` (`120.64 s`) | `1,129.40 s` (`225.88 s`) | `0 / 8` | `5/5` |

*Notes:*
- `cacheWrites` was `0` across all `15` trials. `output` tokens include separately reported `reasoning` tokens (`A`: `4,907`; `B`: `14,489`; `Best`: `2,198`).
- `Cost / Passed Task` divides total published reference cost across all five attempts (passed + failed) by passed tasks (`1` for `A` and `Best`; **undefined** for `B` since `0` passed; `actualBillingUsd: null` throughout). For `1` passed task, `Cost / Passed Task` splits into uncached input + cached input + output as: `A` = `$0.41281200 + $0.18165760 + $0.18591000 = $0.78037960`; `Best` = `$0.42087600 + $0.12469760 + $0.13720000 = $0.68277360`.
- **Where `Best` did worse than `A` (Original):** `Best` cost **more** than `A` on `3` of `5` tasks (`pyinfra` `+32.80%`, `fusesoc` `+33.31%`, `ytmusicapi` `+15.69%`), achieved identical `1/5` pass rate (`20%`), lowered prompt-cache hit rate (`85.56%` vs `89.80%`), and performed **`0` physical model switches**.
- Rate-card reference prices ([benchmark-tuning-policy.json](benchmark-tuning-policy.json)): `openai-codex/gpt-6.2-sol` `$2.00` input / `$0.10` cacheRead / `$10.00` output per `1M` tokens; `google/gemini-3.5-flash-lite` `$0.30` input / `$0.03` cacheRead / `$2.50` output per `1M` tokens. Cache writes would be priced at the rate card's `cacheWrite` rate; there were none.

---

## Original Evaluation (`76a1475`) — Per-Task Results

| Held-Out Task (`HELDOUT.md`) | Config | Outcome (`Reward`) | Models & Efforts Dispatched (`Calls`) | Transitions (`Sw / Effort`) | Uncached / Cached / Output (`Reasoning`) | Cache Hit | Reference Cost (`Delta vs A`) | Median Call Latency | Agent / Trial Wall | Accounting & Receipt Status |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---|
| `nesquena__hermes-webui-330_interface` | **A** | Failed (`0.0`) | `gpt-6.2-sol@medium` (`24`) | `0 / 0` | `49,668 / 748,032 / 5,335` (`1,616`) | `93.77%` | `$0.22748920` | `2,680.0 ms` | `175.6 s` / `214.2 s` | Complete (`settled`, rev `5`) |
| `nesquena__hermes-webui-330_interface` | **B** | Failed (`0.0`) | `gemini-3.5-flash-lite@low` (`21`: `20` + `429`) | `0 / 0` | `78,291 / 217,876 / 5,872` (`5,245`) | `73.57%` | `$0.04470358` | `2,761.0 ms` | `67.7 s` / `135.1 s` | **Incomplete** (`error`, rev `1`) |
| `nesquena__hermes-webui-330_interface` | **Best** | Failed (`0.0`) | `gpt-6.2-sol` (`1`@med, `14`@low, `9`@high = `24`) | `0 / 2` | `30,116 / 310,784 / 2,163` (`357`) | `91.17%` | `$0.11294040` (`-50.35%`) | `2,000.5 ms` | `103.7 s` / `142.0 s` | Complete (`blocked` @ 24t, rev `2`) |
| `pyinfra-dev__pyinfra-1679_interface` | **A** | Failed (`0.0`) | `gpt-6.2-sol@medium` (`12`) | `0 / 0` | `20,630 / 119,296 / 3,821` (`1,209`) | `85.26%` | `$0.09139960` | `8,636.0 ms` | `148.6 s` / `189.5 s` | Complete (`settled`, rev `3`) |
| `pyinfra-dev__pyinfra-1679_interface` | **B** | Failed (`0.0`) | `gemini-3.5-flash-lite@low` (`16`: `15` + `429`) | `0 / 0` | `49,615 / 82,630 / 541` (`0`) | `62.48%` | `$0.01871590` | `685.0 ms` | `19.1 s` / `60.1 s` | **Incomplete** (`error`, rev `0`) |
| `pyinfra-dev__pyinfra-1679_interface` | **Best** | Failed (`0.0`) | `gpt-6.2-sol` (`1`@med, `3`@low, `15`@high = `19`) | `0 / 2` | `34,599 / 189,696 / 3,321` (`851`) | `84.57%` | `$0.12137760` (`+32.80%`) | `3,952.0 ms` | `121.6 s` / `167.0 s` | Complete (`settled`, rev `3`) |
| `copier-org__copier-2646` | **A** | **Passed** (`1.0`) | `gpt-6.2-sol@medium` (`24`) | `0 / 0` | `57,759 / 293,120 / 3,908` (`900`) | `83.54%` | `$0.18391000` | `2,782.0 ms` | `147.5 s` / `264.9 s` | Complete (`blocked` @ 24t, rev `4`) |
| `copier-org__copier-2646` | **B** | Failed (`0.0`) | `gemini-3.5-flash-lite@low` (`17`: `16` + `429`) | `0 / 0` | `48,323 / 104,904 / 420` (`0`) | `68.46%` | `$0.01869402` | `742.0 ms` | `21.6 s` / `141.0 s` | **Incomplete** (`error`, rev `0`) |
| `copier-org__copier-2646` | **Best** | **Passed** (`1.0`) | `gpt-6.2-sol` (`18`@med, `6`@low = `24`) | `0 / 2` | `30,067 / 210,432 / 2,439` (`350`) | `87.50%` | `$0.10556720` (`-42.60%`) | `2,472.0 ms` | `119.4 s` / `215.7 s` | Complete (`blocked` @ 24t, rev `2`) |
| `olofk__fusesoc-776_interface` | **A** | Failed (`0.0`) | `gpt-6.2-sol@medium` (`24`) | `0 / 0` | `30,497 / 359,424 / 2,655` (`302`) | `92.18%` | `$0.12348640` | `2,346.0 ms` | `127.7 s` / `162.8 s` | Complete (`blocked` @ 24t, rev `3`) |
| `olofk__fusesoc-776_interface` | **B** | Failed (`0.0`) | `gemini-3.5-flash-lite@low` (`17`: `16` + `429`) | `0 / 0` | `61,186 / 256,664 / 10,475` (`9,244`) | `80.75%` | `$0.05224322` | `1,843.0 ms` | `59.8 s` / `114.0 s` | **Incomplete** (`error`, rev `1`) |
| `olofk__fusesoc-776_interface` | **Best** | Failed (`0.0`) | `gpt-6.2-sol@medium` (`24`) | `0 / 0` | `51,107 / 346,112 / 2,779` (`381`) | `87.13%` | `$0.16461520` (`+33.31%`) | `2,676.0 ms` | `150.4 s` / `201.0 s` | Complete (`blocked` @ 24t, rev `3`) |
| `sigma67__ytmusicapi-909_interface` | **A** | Failed (`0.0`) | `gpt-6.2-sol@medium` (`22`) | `0 / 0` | `47,852 / 296,704 / 2,872` (`880`) | `86.11%` | `$0.15409440` | `3,249.5 ms` | `129.4 s` / `404.6 s` | Complete (`settled`, rev `3`) |
| `sigma67__ytmusicapi-909_interface` | **B** | Failed (`0.0`) | `gemini-3.5-flash-lite@low` (`17`: `16` + `429`) | `0 / 0` | `49,156 / 147,758 / 411` (`0`) | `75.04%` | `$0.02020704` | `929.0 ms` | `25.1 s` / `63.3 s` | **Incomplete** (`error`, rev `0`) |
| `sigma67__ytmusicapi-909_interface` | **Best** | Failed (`0.0`) | `gpt-6.2-sol` (`1`@med, `6`@low, `11`@high = `18`) | `0 / 2` | `64,549 / 189,952 / 3,018` (`259`) | `74.64%` | `$0.17827320` (`+15.69%`) | `3,020.5 ms` | `108.2 s` / `403.7 s` | Complete (`settled`, rev `3`) |

---

## Key Observations & Limitations (`76a1475`)

1. **Zero physical model switches in `Best` (`109/109` calls on `gpt-6.2-sol`):** Held-out manifests intentionally omitted `verifiedScope: "ordinary"`, so Call `1` started at `scope = "unknown"` (`unknown_scope_sensitive_floor` → `gpt-6.2-sol@medium`). Once Call `1` emitted a tool call, Pi `1.8.0` could not replay Gemini's required per-model `thoughtSignature` across providers, so `provider_history_incompatible` rejected `google/gemini-3.5-flash-lite` on all `29` subsequent `economy@low` recommendations (`tier_override` → `gpt-6.2-sol@low`). Thus every routing variation in `Best` involved **thinking-effort adaptation** (`low` vs `medium`/`high`), not cross-provider delegation or model switching (`0` `task_delegate` calls); with `5` single-attempt tasks, the `-12.51%` reference-cost difference reflects both effort selection and run-to-run variation.
2. **`Best` cost worse than `A` on 3 of 5 tasks:** While `Best` saved strongly on `copier` (`-42.60%`) and `hermes-webui` (`-50.35%`), it cost more than `A` on `pyinfra` (`+32.80%`, `19` turns with `@high` escalation vs `12` in `A`), `fusesoc` (`+33.31%`, complex prompt keyword kept `@medium` throughout with higher uncached input), and `ytmusicapi` (`+15.69%`, `@high` escalation and lower cache hit rate).
3. **`Mode B` blocked on Google AI Studio Free Tier `HTTP 429` (`0/5` accounting complete):** All `5` `B` trials terminated on `HTTP 429 RESOURCE_EXHAUSTED` with `maxRetries: 0` (`15 RPM` exceeded on `copier`, `pyinfra`, `ytmusicapi`; `250,000 TPM` exceeded on `hermes-webui`, `fusesoc`). Therefore `B` does not represent a clean model-capability baseline.
4. **In-container `task_test("suite")` failures across all 5 repos:** None of the `5` repos succeeded inside `CodingTask`'s confined Bubblewrap sandbox (`copier` lacked mounted `git` for `plumbum.cmd`; `hermes-webui` lacked `HOME` under `--clearenv`; `fusesoc` hit `runtime_limit`; `pyinfra` failed `31` `tests/test_api/` items; `ytmusicapi` hit `ModuleNotFoundError: No module named 'ytmusicapi.auth'` because `protectedPart` blocked `ytmusicapi/auth/`).
5. **Harbor `NO_NETWORK` verifier failures on `fusesoc` and `ytmusicapi`:** In official verification, `olofk__fusesoc-776_interface` passed `14/15` and failed `test_export` attempting to download from `github.com`, while `sigma67__ytmusicapi-909_interface` passed `5`, failed `20`, errored `14` in `tests/mixins/test_playlists.py` attempting HTTPS requests to `music.youtube.com` under `NO_NETWORK`. Only `copier-2646` passed (`reward = 1.0` in `A` and `Best`); `hermes-webui` (`4/8` in `A`, `6/8` in `Best`) and `pyinfra` (`12/13` in both `A` and `Best`) were genuine coding failures.
6. **`PREDICTIONS.md` Brier Score:** Across all `303` calls verified before `/tmp` loss, `0` policy floor violations (`Routing policy drift` `y = 0`), `0` compactions (`Prompt-cache loss` `y = 0`), and `0` usage normalization mismatches (`Usage-accounting drift` `y = 0`) occurred, yielding a binary Brier score of **`0.1050`** (recorded provisionally in [FAILURES.md](FAILURES.md) due to loss of the full raw files).

---

## Frozen Commit Reproduction (`76a1475`, `reproduction_76a1475`)

> [!NOTE]
> **Separate Post-Loss Reproduction of Exact Frozen Commit `76a1475`:**
> Executed on **2026-12-12 (`12:01–13:00+03:00`)** in an isolated detached worktree at [`76a147565ab256bbd15021b68b71b6c1a77cfda3`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/commit/76a147565ab256bbd15021b68b71b6c1a77cfda3) with unchanged `benchmark-tuning-policy.json` (`policySha256: 314e3ef2...`, `runtimeSha256: 06571172...`). Sanitized artifacts reside in [runs/](runs/README.md) and [traces/](traces/README.md), reconciliation metrics in [runs/repro-vs-original-comparison.json](https://github.com/DanielBasaznew/pi-routed-harness-plugin/blob/80c0806a3301aa628f87e4b599c6995cf07012e5/runs/repro-vs-original-comparison.json), and private verified archives/backups outside the repo. `actualBillingUsd` is `null` throughout.

### Aggregate Results (`reproduction_76a1475`)

| Configuration | Passed | Total Reference Cost | Cost / Passed Task (`Uncached + Cached + Output`) | Uncached Input (`Tokens`) | Cached Input (`Tokens`) | Output (`Tokens`) | Cache Hit Rate | Median Call Latency | Agent Wall (`Mean / Task`) | Trial Wall (`Mean / Task`) | Switches / Effort Changes | Accounting Complete |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **A**: `gpt-6.2-sol@medium` (pinned) | `1/5` (`20%`) | `$0.90107160` | `$0.90107160` (`$0.46654200 + $0.20520960 + $0.22932000`) | `$0.46654200` (`233,271`) | `$0.20520960` (`2,052,096`) | `$0.22932000` (`22,932`) | `89.79%` | `4,296.5 ms` | `852.43 s` (`170.49 s`) | `1,245.90 s` (`249.18 s`) | `0 / 0` | `5/5` |
| **B**: `gemini-3.5-flash-lite@low` (pinned) | `0/5` (`0%`) | `$0.09080091` *(partial)* | **Undefined** (`0` passed) | `$0.06673140` (`222,438`) | `$0.01901451` (`633,817`) | `$0.00505500` (`2,022`) | `74.02%` | `2,832.0 ms` | `262.18 s` (`52.44 s`) | `426.57 s` (`85.31 s`) | `0 / 0` | **`1/5`** (`4` hit `503`/`429`) |
| **Best**: `weighted` + `benchmark-tuning-policy.json` | `1/5` (`20%`) | **`$0.71904480`** (`-20.20%` vs `A`) | **`$0.71904480`** (`$0.44284000 + $0.11732480 + $0.15888000`) | `$0.44284000` (`221,420`) | `$0.11732480` (`1,173,248`) | `$0.15888000` (`15,888`) | `84.12%` | `3,169.0 ms` | `909.08 s` (`181.82 s`) | `1,280.84 s` (`256.17 s`) | `0 / 9` | `5/5` |

### Per-Task Results (`reproduction_76a1475`)

| Held-Out Task | Config | Outcome | Calls (`Models / Efforts`) | Sw / Eff | Uncached / Cached / Output | Cache Hit | Ref Cost (`Delta vs A`) | Med Lat | Agent / Trial Wall | Accounting & Notes |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---|
| `nesquena__hermes-webui-330_interface` | **A** | Fail (`0.0`) | `24` (`24@med`) | `0 / 0` | `36,977 / 548,352 / 4,315` | `93.68%` | `$0.17193920` | `4,579.0 ms` | `201.8 s` / `233.9 s` | Complete (`blocked`, `4 failed, 4 passed`) |
| `nesquena__hermes-webui-330_interface` | **B** | Fail (`0.0`) | `14` (`14@low`) | `0 / 0` | `39,043 / 68,571 / 336` | `63.72%` | `$0.01461003` | `2,540.5 ms` | `50.4 s` / `75.3 s` | **Incomplete** (`error` on `HTTP 503`) |
| `nesquena__hermes-webui-330_interface` | **Best** | Fail (`0.0`) | `23` (`1@med, 14@low, 8@high`) | `0 / 2` | `39,741 / 262,912 / 3,673` | `86.87%` | `$0.14250320` (`-17.12%`) | `3,917.0 ms` | `400.7 s` / `429.0 s` | Complete (`settled`, `3 failed, 5 passed`) |
| `pyinfra-dev__pyinfra-1679_interface` | **A** | Fail (`0.0`) | `14` (`14@med`) | `0 / 0` | `55,664 / 220,416 / 4,142` | `79.84%` | `$0.17478960` | `7,001.0 ms` | `133.6 s` / `157.5 s` | Complete (`settled`, `1 failed, 12 passed`) |
| `pyinfra-dev__pyinfra-1679_interface` | **B** | Fail (`0.0`) | `24` (`24@low`) | `0 / 0` | `68,735 / 240,209 / 861` | `77.75%` | `$0.02997927` | `2,300.0 ms` | `66.3 s` / `89.6 s` | **Complete** (`blocked` @ 24t, `3 failed, 10 passed`) |
| `pyinfra-dev__pyinfra-1679_interface` | **Best** | Fail (`0.0`) | `14` (`1@med, 9@low, 4@high`) | `0 / 2` | `32,294 / 80,128 / 2,655` | `71.27%` | `$0.09915080` (`-43.27%`) | `3,350.5 ms` | `97.4 s` / `124.5 s` | Complete (`settled`, `2 failed, 11 passed`) |
| `copier-org__copier-2646` | **A** | **Pass (`1.0`)** | `24` (`24@med`) | `0 / 0` | `52,343 / 342,272 / 4,068` | `86.74%` | `$0.17959320` | `3,375.0 ms` | `157.4 s` / `237.5 s` | Complete (`blocked` @ 24t, `7 passed`) |
| `copier-org__copier-2646` | **B** | Fail (`0.0`) | `2` (`2@low`) | `0 / 0` | `2,077 / 0 / 63` | `0.00%` | `$0.00078060` | `7,139.0 ms` | `20.6 s` / `88.4 s` | **Incomplete** (`error` on `HTTP 503`, `1 failed, 6 passed`) |
| `copier-org__copier-2646` | **Best** | **Pass (`1.0`)** | `24` (`13@med, 10@low, 1@high`) | `0 / 3` | `73,903 / 148,736 / 2,559` | `66.81%` | `$0.18826960` (`+4.83%`) | `2,665.5 ms` | `118.4 s` / `175.8 s` | Complete (`blocked` @ 24t, `7 passed`) |
| `olofk__fusesoc-776_interface` | **A** | Fail (`0.0`) | `24` (`24@med`) | `0 / 0` | `50,631 / 347,392 / 2,909` | `87.28%` | `$0.16509120` | `2,888.5 ms` | `139.2 s` / `166.9 s` | Complete (`blocked` @ 24t, `test_export` `NO_NETWORK`) |
| `olofk__fusesoc-776_interface` | **B** | Fail (`0.0`) | `2` (`2@low`) | `0 / 0` | `2,276 / 0 / 11` | `0.00%` | `$0.00071030` | `3,595.5 ms` | `13.3 s` / `38.5 s` | **Incomplete** (`error` on `HTTP 503`, `2 failed, 13 passed`) |
| `olofk__fusesoc-776_interface` | **Best** | Fail (`0.0`) | `24` (`24@med`) | `0 / 0` | `46,420 / 331,520 / 2,868` | `87.72%` | `$0.15467200` (`-6.31%`) | `3,088.5 ms` | `133.8 s` / `164.4 s` | Complete (`settled`, `test_export` `NO_NETWORK`) |
| `sigma67__ytmusicapi-909_interface` | **A** | Fail (`0.0`) | `24` (`24@med`) | `0 / 0` | `37,656 / 593,664 / 7,498` | `94.04%` | `$0.20965840` | `5,393.0 ms` | `220.5 s` / `450.1 s` | Complete (`blocked` @ 24t, `20 failed, 14 errors` `NO_NETWORK`) |
| `sigma67__ytmusicapi-909_interface` | **B** | Fail (`0.0`) | `22` (`22@low`) | `0 / 0` | `110,307 / 325,037 / 751` | `74.66%` | `$0.04472071` | `4,611.5 ms` | `111.6 s` / `134.7 s` | **Incomplete** (`error` on `HTTP 429`, `1 error`) |
| `sigma67__ytmusicapi-909_interface` | **Best** | Fail (`0.0`) | `24` (`1@med, 6@low, 17@high`) | `0 / 2` | `29,062 / 349,952 / 4,133` | `92.33%` | `$0.13444920` (`-35.87%`) | `4,261.0 ms` | `158.8 s` / `387.3 s` | Complete (`blocked` @ 24t, `20 failed, 14 errors` `NO_NETWORK`) |

- **Where `Best` did worse than `A` (Reproduction):** Higher reference cost on `copier-org__copier-2646` (`+4.83%`, `$0.18826960` vs `$0.17959320`), longer total agent wall (`909.08 s` vs `852.43 s`, driven by `hermes-webui` `400.7 s`) and trial wall (`1,280.84 s` vs `1,245.90 s`), lower cache hit rate (`84.12%` vs `89.79%`), equal pass rate (`1/5`), and `0` physical model switches (`39` `economy@low` recommendations blocked by `provider_history_incompatible`).

---

## Best, after fix

> [!NOTE]
> **A separate, later evaluation of improved code.** The author reports that the Lead Tutor authorized it under this label. It ran on 2026-12-12 at commit [`cf3859d`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/commit/cf3859d78dd954e17fd5f91e03c7194d18af2e85) (tag `best-after-fix-impl`) with [benchmark-practice-policy.json](benchmark-practice-policy.json) 0.4.0 (SHA-256 `688c33bd…aa076e`). Best only, one attempt per task. Evidence: [runs/best-after-fix/](runs/README.md) and `traces/best-after-fix/`.
>
> **It is not a controlled comparison.** Code, policy version, pacing, retries, output cap, scope detection and sandbox all changed, the changes were made knowing the results above, and A and B were not rerun. It does not replace the original results, on which [CLAIMS.md](CLAIMS.md) and [MEMO.md](MEMO.md) rest.

**The total is lower partly because one task was cut short.** The router's own latency rule stopped `fusesoc` after two calls, before any edit. Its $0.00964000 is unfinished work, not a saving.

**What changed since `76a1475`, and why** (details in [REMEDIATION.md](REMEDIATION.md)):

| Change | Why |
|---|---|
| Request pacing and up to two bounded retries | Every original B run stopped on a Gemini rate limit |
| Scope is checked from the workspace before the first call | Unknown scope sent every original Best task to Sol, and Gemini could not take over afterwards |
| First failed repair goes to medium effort, not high | Every first failed repair jumped to high effort, so progress made by the repair could not affect the choice |
| Cost estimates learn cache use, prompt size and output; an output cap limits each call | Estimates ran high, and budget checks assumed a full context window |
| Delegation prices the parent's own extra work and obeys the same limits | It claimed savings that were not there |
| Private empty home directory in the test sandbox | `hermes-webui` could not start its tests |

| Configuration | Passed | Reference cost | Cost / passed task (uncached + cached + output) | Uncached / cached / output tokens | Cache hit rate | Median call latency | Agent wall (mean) | Trial wall (mean) | Switches / effort changes | Accounting complete |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|
| **Best, after fix**: `weighted` + `benchmark-practice-policy.json` | 1/5 (20%) | $0.60194738 | $0.60194738 ($0.32330240 + $0.12190498 + $0.15674000) | 246,488 / 1,450,166 / 26,843 | 85.47% | 4,434.5 ms | 790.23 s (158.05 s) | 1,294.38 s (258.88 s) | 1 / 4 | 5/5 |

Trial wall is Harbor's own timing, as in the tables above. Including launcher start and stop, the five runs took 1,398.3 s. No provider bill was observed (`actualBillingUsd: null`).

| Task | Outcome | Calls, in order | Sw / Eff | Uncached / cached / output | Cache hit | Ref cost | Med latency | Agent / trial wall | What ended it |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| `nesquena__hermes-webui-330_interface` | Failed (4/8 verifier tests) | 5 Gemini@low, 19 Sol@med | 1 / 0 | 62,005 / 489,031 / 3,873 | 88.75% | $0.17682087 | 3,350.5 ms | 172.9 s / 224.4 s | 24-turn limit |
| `pyinfra-dev__pyinfra-1679_interface` | Failed (12/13) | 24 Gemini@low | 0 / 0 | 82,034 / 313,967 / 14,429 | 79.28% | $0.07010171 | 2,522.5 ms | 173.0 s / 221.9 s | 24-turn limit |
| `copier-org__copier-2646` | **Passed** (7/7) | Sol: 3@med, 3@low, 8@med, 10@high | 0 / 3 | 60,641 / 323,328 / 4,887 | 84.21% | $0.20248480 | 3,471.0 ms | 189.1 s / 296.3 s | 24-turn limit |
| `olofk__fusesoc-776_interface` | Failed (13/15, no edit made) | 2 Sol@med | 0 / 0 | 4,625 / 0 / 39 | 0.00% | $0.00964000 | 20,422.0 ms | 50.5 s / 101.6 s | **Router block: `latency_exceeded`** |
| `sigma67__ytmusicapi-909_interface` | Failed (5 passed, 20 failed, 14 errors) | Sol: 23@med, 1@high | 0 / 1 | 37,183 / 323,840 / 3,615 | 89.70% | $0.14290000 | 5,274.5 ms | 204.8 s / 450.2 s | 24-turn limit |

### Reference cost next to the earlier runs (descriptive only)

| Compared with | All five tasks | Without `fusesoc` |
|---|---:|---:|
| Original A ($0.78037960) | -22.9% | -9.8% |
| Original Best ($0.68277360) | -11.8% | **+14.3%** |
| Reproduced A ($0.90107160) | -33.2% | -19.5% |
| Reproduced Best ($0.71904480) | -16.3% | **+4.95%** |

The pass rate is the same 1/5 in every A and Best run, and it was always `copier`. With one attempt per task, and reruns of unchanged code differing by 5% (Best) and 15% (A), these differences cannot be credited to the changes.

**Where it did worse:** against original A it cost more on `copier` (+10.1%). Against original Best it cost more on `copier` (+91.8%) and `hermes-webui` (+56.6%). Median latency was higher than in all earlier A and Best runs. `fusesoc` did not get past reading.

### What the router did

- **First model choice:** Gemini on `hermes-webui` and `pyinfra`, whose workspaces were verified as ordinary. Sol on the other three: `copier` could not be verified, `ytmusicapi` contains `auth` folders, and the `fusesoc` request matched the complexity phrase "root cause".
- **One physical switch** (`hermes-webui`, call 6, Gemini@low to Sol@medium). A denied search made the scope unknown, so the safety floor required the frontier model. It was a safety move, not a saving: staying was estimated at $0.00190 and switching at $0.02341. The switched call cost $0.01627, all uncached. The next call was also fully uncached ($0.03246 against an estimated $0.01590).
- **Four effort changes:** three on `copier` (down once, up twice after failures) and one on `ytmusicapi` (up after a failed test).
- **No return to Gemini from Sol:** it was rejected 24 times because Pi cannot replay the signature Gemini needs.
- **Delegation:** requested once (`pyinfra`) and refused as uneconomical (estimated $0.01342 against $0.00257 directly). No child call ran.
- **Provider limits:** no provider errors and no retries. Pacing delayed five Gemini calls on `pyinfra` by 73.8 s in total.
- **Estimates:** before-call estimates added up to $1.097, 82% above the cost priced from reported usage. The receipts' pinned-A figures add up to $1.196. That is a forecast on observed turns, well above either measured A run, and must not be read as a saving.
