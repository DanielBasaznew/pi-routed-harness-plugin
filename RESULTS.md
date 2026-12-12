# Official Held-Out Evaluation Results (`HELDOUT.md`)

> [!IMPORTANT]
> **Provenance & Evidence Status (Original Evaluation at `76a1475`):**
> All `15` held-out trials (`A`, `B`, `Best` × `5` tasks in [HELDOUT.md](HELDOUT.md)) ran on **2026-12-12 (`03:13–04:05+03:00`)** against frozen commit [`76a147565ab256bbd15021b68b71b6c1a77cfda3`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/commit/76a147565ab256bbd15021b68b71b6c1a77cfda3) and frozen policy [benchmark-tuning-policy.json](benchmark-tuning-policy.json) (`policySha256`: `314e3ef2cffd7955bf58b2ce4b67553403211c52529e702dd5289a01c7249bd8`, `runtimeSha256`: `06571172d968f4dcf08347b74b6d743ae65f46a205a7f47da87a5234a04adaec`).
> The raw `/tmp/heldout-run-{A,B,Best}/` trial directories were cleared when WSL restarted before export. What survives durably in the repository is:
> - **Original verbatim files & live inspection outputs:** `benchmark-plan-{A,B,Best}.json` and `15` verbatim live inspection logs captured at `04:08–04:12+03:00` before `/tmp` loss under [evidence/official-76a1475/recovered/MANIFEST.md](evidence/official-76a1475/recovered/MANIFEST.md).
> - **Derived structured record:** [evidence/official-76a1475/metrics.json](evidence/official-76a1475/metrics.json) and [evidence/official-76a1475/README.md](evidence/official-76a1475/README.md).
> - **Permanently unavailable raw artifacts:** Full Harbor `result.json` files, full `agent/trajectory.json` / `pi.txt` transcripts, full raw `trace.jsonl` files, and `ledger/*.jsonl` journals. Nothing missing has been reconstructed or fabricated; `runs/` and `traces/` remain empty rather than containing partial files.
> - **Cost basis:** **`actualBillingUsd` is `null` across all `15` trials.** All USD figures below are **published reference estimates** (`tokens × published rate cards`), not verified provider billing. GPT-6.2 Sol ran under OpenAI Codex OAuth subscription credentials; Gemini 3.5 Flash-Lite ran on Google AI Studio Free Tier.

---

## Original Evaluation (`76a1475`) — Aggregate Results

One attempt per task (`maxTurns: 24`, `deadlineMs: 600000`, `maxRetries: 0`, `NO_NETWORK` verifier/environment, identical [harbor_heldout/manifests](harbor_heldout/manifests) and Docker overlay).

| Configuration | Passed | Total Reference Cost | Cost / Passed Task | Uncached Input Cost (`Tokens`) | Cached Input Cost (`Tokens`) | Output Cost (`Tokens`) | Cache Hit Rate | Median Call Latency | Agent Wall (`Mean / Task`) | Trial Wall (`Mean / Task`) | Switches / Effort Changes | Accounting Complete |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **A**: `openai-codex/gpt-6.2-sol@medium` (pinned) | `1/5` (`20%`) | `$0.78038` | `$0.78038` | `$0.41281` (`206,406`) | `$0.18166` (`1,816,576`) | `$0.18591` (`18,591`) | `89.80%` | `2,773.5 ms` | `728.74 s` (`145.75 s`) | `1,236.14 s` (`247.23 s`) | `0 / 0` | `5/5` |
| **B**: `google/gemini-3.5-flash-lite@low` (pinned) | `0/5` (`0%`) | `$0.15456` *(partial)* | **Undefined** (`0` passed) | `$0.08597` (`286,571`) | `$0.02430` (`809,832`) | `$0.04430` (`17,719`) | `73.86%` | `993.5 ms` | `193.35 s` (`38.67 s`) | `513.46 s` (`102.69 s`) | `0 / 0` | **`0/5`** (`unknownCalls=1` each) |
| **Best**: `weighted` + `benchmark-tuning-policy.json` | `1/5` (`20%`) | **`$0.68277`** (`-12.51%` vs `A`) | **`$0.68277`** (`-12.51%` vs `A`) | `$0.42088` (`210,438`) | `$0.12470` (`1,246,976`) | `$0.13720` (`13,720`) | `85.56%` | `2,523 ms` | `603.20 s` (`120.64 s`) | `1,129.40 s` (`225.88 s`) | `0 / 8` | `5/5` |

*Notes:*
- `cacheWrites` was `0` across all `15` trials. `output` tokens include separately reported `reasoning` tokens (`A`: `4,907`; `B`: `14,489`; `Best`: `2,198`).
- `Cost / Passed Task` divides total published reference cost across all five attempts (passed + failed) by passed tasks (`1` for `A` and `Best`; **undefined** for `B` since `0` passed; `actualBillingUsd: null` throughout). For `1` passed task, `Cost / Passed Task` splits into uncached input + cached input + output as: `A` = `$0.41281 + $0.18166 + $0.18591 = $0.78038`; `Best` = `$0.42088 + $0.12470 + $0.13720 = $0.68277`.
- **Where `Best` did worse than `A` (Original):** `Best` cost **more** than `A` on `3` of `5` tasks (`pyinfra` `+32.80%`, `fusesoc` `+33.31%`, `ytmusicapi` `+15.69%`), achieved identical `1/5` pass rate (`20%`), lowered prompt-cache hit rate (`85.56%` vs `89.80%`), and performed **`0` physical model switches**.
- Rate-card reference prices ([benchmark-tuning-policy.json](benchmark-tuning-policy.json)): `openai-codex/gpt-6.2-sol` `$2.00` input / `$0.10` cacheRead / `$10.00` output per `1M` tokens; `google/gemini-3.5-flash-lite` `$0.30` input / `$0.03` cacheRead / `$2.50` output per `1M` tokens. Every per-task and aggregate `referenceUsd` reproduces to `< 1e-9` USD from reported token buckets.

---

## Original Evaluation (`76a1475`) — Per-Task Results

| Held-Out Task (`HELDOUT.md`) | Config | Outcome (`Reward`) | Models & Efforts Dispatched (`Calls`) | Transitions (`Sw / Effort`) | Uncached / Cached / Output (`Reasoning`) | Cache Hit | Reference Cost (`Delta vs A`) | Median Call Latency | Agent / Trial Wall | Accounting & Receipt Status |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---|
| `nesquena__hermes-webui-330_interface` | **A** | Failed (`0.0`) | `gpt-6.2-sol@medium` (`24`) | `0 / 0` | `49,668 / 748,032 / 5,335` (`1,616`) | `93.77%` | `$0.227489` | `2,680.0 ms` | `175.6 s` / `214.2 s` | Complete (`settled`, rev `5`) |
| `nesquena__hermes-webui-330_interface` | **B** | Failed (`0.0`) | `gemini-3.5-flash-lite@low` (`21`: `20` + `429`) | `0 / 0` | `78,291 / 217,876 / 5,872` (`5,245`) | `73.57%` | `$0.044704` | `2,761.0 ms` | `67.7 s` / `135.1 s` | **Incomplete** (`error`, rev `1`) |
| `nesquena__hermes-webui-330_interface` | **Best** | Failed (`0.0`) | `gpt-6.2-sol` (`1`@med, `14`@low, `9`@high = `24`) | `0 / 2` | `30,116 / 310,784 / 2,163` (`357`) | `91.17%` | `$0.112940` (`-50.35%`) | `2,000.5 ms` | `103.7 s` / `142.0 s` | Complete (`blocked` @ 24t, rev `2`) |
| `pyinfra-dev__pyinfra-1679_interface` | **A** | Failed (`0.0`) | `gpt-6.2-sol@medium` (`12`) | `0 / 0` | `20,630 / 119,296 / 3,821` (`1,209`) | `85.26%` | `$0.091400` | `8,636.0 ms` | `148.6 s` / `189.5 s` | Complete (`settled`, rev `3`) |
| `pyinfra-dev__pyinfra-1679_interface` | **B** | Failed (`0.0`) | `gemini-3.5-flash-lite@low` (`16`: `15` + `429`) | `0 / 0` | `49,615 / 82,630 / 541` (`0`) | `62.48%` | `$0.018716` | `685.0 ms` | `19.1 s` / `60.1 s` | **Incomplete** (`error`, rev `0`) |
| `pyinfra-dev__pyinfra-1679_interface` | **Best** | Failed (`0.0`) | `gpt-6.2-sol` (`1`@med, `3`@low, `15`@high = `19`) | `0 / 2` | `34,599 / 189,696 / 3,321` (`851`) | `84.57%` | `$0.121378` (`+32.80%`) | `3,952.0 ms` | `121.6 s` / `167.0 s` | Complete (`settled`, rev `3`) |
| `copier-org__copier-2646` | **A** | **Passed** (`1.0`) | `gpt-6.2-sol@medium` (`24`) | `0 / 0` | `57,759 / 293,120 / 3,908` (`900`) | `83.54%` | `$0.183910` | `2,782.0 ms` | `147.5 s` / `264.9 s` | Complete (`blocked` @ 24t, rev `4`) |
| `copier-org__copier-2646` | **B** | Failed (`0.0`) | `gemini-3.5-flash-lite@low` (`17`: `16` + `429`) | `0 / 0` | `48,323 / 104,904 / 420` (`0`) | `68.46%` | `$0.018694` | `742.0 ms` | `21.6 s` / `141.0 s` | **Incomplete** (`error`, rev `0`) |
| `copier-org__copier-2646` | **Best** | **Passed** (`1.0`) | `gpt-6.2-sol` (`18`@med, `6`@low = `24`) | `0 / 2` | `30,067 / 210,432 / 2,439` (`350`) | `87.50%` | `$0.105567` (`-42.60%`) | `2,472.0 ms` | `119.4 s` / `215.7 s` | Complete (`blocked` @ 24t, rev `2`) |
| `olofk__fusesoc-776_interface` | **A** | Failed (`0.0`) | `gpt-6.2-sol@medium` (`24`) | `0 / 0` | `30,497 / 359,424 / 2,655` (`302`) | `92.18%` | `$0.123486` | `2,346.0 ms` | `127.7 s` / `162.8 s` | Complete (`blocked` @ 24t, rev `3`) |
| `olofk__fusesoc-776_interface` | **B** | Failed (`0.0`) | `gemini-3.5-flash-lite@low` (`17`: `16` + `429`) | `0 / 0` | `61,186 / 256,664 / 10,475` (`9,244`) | `80.75%` | `$0.052243` | `1,843.0 ms` | `59.8 s` / `114.0 s` | **Incomplete** (`error`, rev `1`) |
| `olofk__fusesoc-776_interface` | **Best** | Failed (`0.0`) | `gpt-6.2-sol@medium` (`24`) | `0 / 0` | `51,107 / 346,112 / 2,779` (`381`) | `87.13%` | `$0.164615` (`+33.31%`) | `2,676.0 ms` | `150.4 s` / `201.0 s` | Complete (`blocked` @ 24t, rev `3`) |
| `sigma67__ytmusicapi-909_interface` | **A** | Failed (`0.0`) | `gpt-6.2-sol@medium` (`22`) | `0 / 0` | `47,852 / 296,704 / 2,872` (`880`) | `86.11%` | `$0.154094` | `3,249.5 ms` | `129.4 s` / `404.6 s` | Complete (`settled`, rev `3`) |
| `sigma67__ytmusicapi-909_interface` | **B** | Failed (`0.0`) | `gemini-3.5-flash-lite@low` (`17`: `16` + `429`) | `0 / 0` | `49,156 / 147,758 / 411` (`0`) | `75.04%` | `$0.020207` | `929.0 ms` | `25.1 s` / `63.3 s` | **Incomplete** (`error`, rev `0`) |
| `sigma67__ytmusicapi-909_interface` | **Best** | Failed (`0.0`) | `gpt-6.2-sol` (`1`@med, `6`@low, `11`@high = `18`) | `0 / 2` | `64,549 / 189,952 / 3,018` (`259`) | `74.64%` | `$0.178273` (`+15.69%`) | `3,020.5 ms` | `108.2 s` / `403.7 s` | Complete (`settled`, rev `3`) |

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
> Executed on **2026-12-12 (`12:01–13:00+03:00`)** in an isolated detached worktree at [`76a147565ab256bbd15021b68b71b6c1a77cfda3`](https://github.com/DanielBasaznew/pi-routed-harness-plugin/commit/76a147565ab256bbd15021b68b71b6c1a77cfda3) with unchanged `benchmark-tuning-policy.json` (`policySha256: 314e3ef2...`, `runtimeSha256: 06571172...`). Sanitized artifacts reside in [runs/](runs/README.md) and [traces/](traces/README.md), reconciliation metrics in [runs/repro-vs-original-comparison.json](runs/repro-vs-original-comparison.json), and private verified archives/backups outside the repo. `actualBillingUsd` is `null` throughout.

### Aggregate Results (`reproduction_76a1475`)

| Configuration | Passed | Total Reference Cost | Cost / Passed Task (`Uncached + Cached + Output`) | Uncached Input (`Tokens`) | Cached Input (`Tokens`) | Output (`Tokens`) | Cache Hit Rate | Median Call Latency | Agent Wall (`Mean / Task`) | Trial Wall (`Mean / Task`) | Switches / Effort Changes | Accounting Complete |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **A**: `gpt-6.2-sol@medium` (pinned) | `1/5` (`20%`) | `$0.90107` | `$0.90107` (`$0.46654 + $0.20521 + $0.22932`) | `$0.46654` (`233,271`) | `$0.20521` (`2,052,096`) | `$0.22932` (`22,932`) | `89.79%` | `4,296.5 ms` | `852.43 s` (`170.49 s`) | `1,245.90 s` (`249.18 s`) | `0 / 0` | `5/5` |
| **B**: `gemini-3.5-flash-lite@low` (pinned) | `0/5` (`0%`) | `$0.09080` *(partial)* | **Undefined** (`0` passed) | `$0.06673` (`222,438`) | `$0.01901` (`633,817`) | `$0.00506` (`2,022`) | `74.02%` | `2,832.0 ms` | `262.18 s` (`52.44 s`) | `426.57 s` (`85.31 s`) | `0 / 0` | **`1/5`** (`4` hit `503`/`429`) |
| **Best**: `weighted` + `benchmark-tuning-policy.json` | `1/5` (`20%`) | **`$0.71904`** (`-20.20%` vs `A`) | **`$0.71904`** (`$0.44284 + $0.11732 + $0.15888`) | `$0.44284` (`221,420`) | `$0.11732` (`1,173,248`) | `$0.15888` (`15,888`) | `84.12%` | `3,169.0 ms` | `909.08 s` (`181.82 s`) | `1,280.84 s` (`256.17 s`) | `0 / 9` | `5/5` |

### Per-Task Results (`reproduction_76a1475`)

| Held-Out Task | Config | Outcome | Calls (`Models / Efforts`) | Sw / Eff | Uncached / Cached / Output | Cache Hit | Ref Cost (`Delta vs A`) | Med Lat | Agent / Trial Wall | Accounting & Notes |
|---|---|---:|---|---:|---|---:|---:|---:|---:|---|
| `nesquena__hermes-webui-330_interface` | **A** | Fail (`0.0`) | `24` (`24@med`) | `0 / 0` | `36,977 / 548,352 / 4,315` | `93.68%` | `$0.17194` | `4,579.0 ms` | `201.8 s` / `233.9 s` | Complete (`blocked`, `4 failed, 4 passed`) |
| `nesquena__hermes-webui-330_interface` | **B** | Fail (`0.0`) | `14` (`14@low`) | `0 / 0` | `39,043 / 68,571 / 336` | `63.72%` | `$0.01461` | `2,540.5 ms` | `50.4 s` / `75.3 s` | **Incomplete** (`error` on `HTTP 503`) |
| `nesquena__hermes-webui-330_interface` | **Best** | Fail (`0.0`) | `23` (`1@med, 14@low, 8@high`) | `0 / 2` | `39,741 / 262,912 / 3,673` | `86.87%` | `$0.14250` (`-17.12%`) | `3,917.0 ms` | `400.7 s` / `429.0 s` | Complete (`settled`, `3 failed, 5 passed`) |
| `pyinfra-dev__pyinfra-1679_interface` | **A** | Fail (`0.0`) | `14` (`14@med`) | `0 / 0` | `55,664 / 220,416 / 4,142` | `79.84%` | `$0.17479` | `7,001.0 ms` | `133.6 s` / `157.5 s` | Complete (`settled`, `1 failed, 12 passed`) |
| `pyinfra-dev__pyinfra-1679_interface` | **B** | Fail (`0.0`) | `24` (`24@low`) | `0 / 0` | `68,735 / 240,209 / 861` | `77.75%` | `$0.02998` | `2,300.0 ms` | `66.3 s` / `89.6 s` | **Complete** (`blocked` @ 24t, `3 failed, 10 passed`) |
| `pyinfra-dev__pyinfra-1679_interface` | **Best** | Fail (`0.0`) | `14` (`1@med, 9@low, 4@high`) | `0 / 2` | `32,294 / 80,128 / 2,655` | `71.27%` | `$0.09915` (`-43.27%`) | `3,350.5 ms` | `97.4 s` / `124.5 s` | Complete (`settled`, `2 failed, 11 passed`) |
| `copier-org__copier-2646` | **A** | **Pass (`1.0`)** | `24` (`24@med`) | `0 / 0` | `52,343 / 342,272 / 4,068` | `86.74%` | `$0.17959` | `3,375.0 ms` | `157.4 s` / `237.5 s` | Complete (`blocked` @ 24t, `7 passed`) |
| `copier-org__copier-2646` | **B** | Fail (`0.0`) | `2` (`2@low`) | `0 / 0` | `2,077 / 0 / 63` | `0.00%` | `$0.00078` | `7,139.0 ms` | `20.6 s` / `88.4 s` | **Incomplete** (`error` on `HTTP 503`, `1 failed, 6 passed`) |
| `copier-org__copier-2646` | **Best** | **Pass (`1.0`)** | `24` (`13@med, 10@low, 1@high`) | `0 / 3` | `73,903 / 148,736 / 2,559` | `66.81%` | `$0.18827` (`+4.83%`) | `2,665.5 ms` | `118.4 s` / `175.8 s` | Complete (`blocked` @ 24t, `7 passed`) |
| `olofk__fusesoc-776_interface` | **A** | Fail (`0.0`) | `24` (`24@med`) | `0 / 0` | `50,631 / 347,392 / 2,909` | `87.28%` | `$0.16509` | `2,888.5 ms` | `139.2 s` / `166.9 s` | Complete (`blocked` @ 24t, `test_export` `NO_NETWORK`) |
| `olofk__fusesoc-776_interface` | **B** | Fail (`0.0`) | `2` (`2@low`) | `0 / 0` | `2,276 / 0 / 11` | `0.00%` | `$0.00071` | `3,595.5 ms` | `13.3 s` / `38.5 s` | **Incomplete** (`error` on `HTTP 503`, `2 failed, 13 passed`) |
| `olofk__fusesoc-776_interface` | **Best** | Fail (`0.0`) | `24` (`24@med`) | `0 / 0` | `46,420 / 331,520 / 2,868` | `87.72%` | `$0.15467` (`-6.31%`) | `3,088.5 ms` | `133.8 s` / `164.4 s` | Complete (`settled`, `test_export` `NO_NETWORK`) |
| `sigma67__ytmusicapi-909_interface` | **A** | Fail (`0.0`) | `24` (`24@med`) | `0 / 0` | `37,656 / 593,664 / 7,498` | `94.04%` | `$0.20966` | `5,393.0 ms` | `220.5 s` / `450.1 s` | Complete (`blocked` @ 24t, `20 failed, 14 errors` `NO_NETWORK`) |
| `sigma67__ytmusicapi-909_interface` | **B** | Fail (`0.0`) | `22` (`22@low`) | `0 / 0` | `110,307 / 325,037 / 751` | `74.66%` | `$0.04472` | `4,611.5 ms` | `111.6 s` / `134.7 s` | **Incomplete** (`error` on `HTTP 429`, `1 error`) |
| `sigma67__ytmusicapi-909_interface` | **Best** | Fail (`0.0`) | `24` (`1@med, 6@low, 17@high`) | `0 / 2` | `29,062 / 349,952 / 4,133` | `92.33%` | `$0.13445` (`-35.87%`) | `4,261.0 ms` | `158.8 s` / `387.3 s` | Complete (`blocked` @ 24t, `20 failed, 14 errors` `NO_NETWORK`) |

- **Where `Best` did worse than `A` (Reproduction):** Higher reference cost on `copier-org__copier-2646` (`+4.83%`, `$0.18827` vs `$0.17959`), longer total agent wall (`909.08 s` vs `852.43 s`, driven by `hermes-webui` `400.7 s`) and trial wall (`1,280.84 s` vs `1,245.90 s`), lower cache hit rate (`84.12%` vs `89.79%`), equal pass rate (`1/5`), and `0` physical model switches (`39` `economy@low` recommendations blocked by `provider_history_incompatible`).

---

## Best, after fix

*(Not yet evaluated — reserved for a separate post-remediation rerun if executed. Per assignment rules, original `76a1475` figures above remain unchanged, and [CLAIMS.md](CLAIMS.md) / [MEMO.md](MEMO.md) remain grounded in the original evaluation.)*
