# Repaint probe results (2026-12-10)

Hardware: vast.ai A100 SXM4 80GB, instance 65129519 (destroyed). OUI-1 bf16 via transformers 5.27 + torch 2.14.
Credit used: about $2.4 (6.85 -> 4.43).

## Setup pitfalls on the pytorch:2.7.1 image
- `hf download --exclude "adapter/*" "scoreboard.png"`: the second pattern is read as a filename. Use one `--exclude`.
- Old `zstandard` breaks hf downloads (httpx2 decoder TypeError): `pip install -U zstandard brotli`.
- transformers 5.27 MoE code needs a newer torch (`memory_clock_rate`): `pip install -U torch torchvision --index-url https://download.pytorch.org/whl/cu126`.
- Pass `use_kernels=False` to `from_pretrained`, or it pulls hub kernels and hits HF 429 / trust checks.
- Model download (52 GB) takes under a minute; load 14 s.

## Findings
| Test | Result |
|---|---|
| Fresh screen (A100, bf16, transformers) | 4-5 s per 256-token canvas, valid |
| Inpaint: pin every token outside the target statements with a LogitsProcessor, re-noise the region | Works. Pinned tokens 172/172 identical. Table region turned into a bar chart under an edit brief. 6 of 9 runs fully valid, 3 with orphan statements |
| Slack (extra free tokens after the region) | 0, 24, 48 all usable; more slack lets the model add a wrapper Card + Heading |
| Strength (img2img: partial random canvas, no pins) | Fails as an edit tool: at 0.8 noise the model rebuilds the original (249/256 tokens same) and ignores the edit brief |
| Variations (fresh samples of the edit brief) | Valid, follow the edit (BarChart / HorizontalBarChart) |

## Known issues to fix in the product
- Numbers inside the repainted region are re-invented (table value $118,000 became 84,000). Put the region's data into the edit brief or pin numeric literals.
- Some outputs leave orphan statements or `//` comments; run lang-core and auto-retry with a new seed (each try ~1-5 s).
- Speed on vLLM FP8 should be about 1 s per screen per the model card; transformers bf16 is slower.

Files: `probe.py`, `out/`, `out2/` (raw outputs), `tools/validate.ts`, `system-prompt.txt`.

# OUI-1 inpaint vs chat editMode (2026-12-11)

## OUI-1 inpaint, rechecked with the stricter gates (`tools/recheck.mts`, no GPU)
36 candidates from `out-cli/` (A100 bf16, 4 candidates per batch, ~5.5 s per batch). The brief had no "do not restate" line and no old code. Pass = after tidy, every gate.

| Edit | Pass |
|---|---|
| flowsChart: bar chart (5 runs) | 20/20 |
| holdingsTable: donut (1 run) | 3/4 |
| holdingsTable: bar chart (1 run) | 2/4 |
| holdingsCard: ranked list (1 run) | 2/4 |
| kpis: compact cards (1 run) | 0/4 |

Caution on 20/20: those are 6 runs with n = 4, 1, 1, 4, 4, 6, all with seed 0, and only 7 of the 20 candidate texts are distinct. Do not quote it; `tools/eval_matrix.mts` gives every run its own seed and the same n.

8 of 36 raw candidates restated locked statements in the slack (8 of the 16 non-flows ones): `data = Query(...)` with a broken default, or rewritten `flowsCard` / `flowsChart` reading an undefined `flows`. Before the stricter gates, several of these counted as passes.

## Chat models in OpenUI editMode (`tools/editmode_eval.mts`, Orbio, $0.91 total)
Same 5 edits, 4 samples per edit per model, system prompt = the library prompt with `editMode: true`, the screen as the previous assistant turn, the same edit brief. Judged with `guardPatch` (`web/src/lib/guard.ts`); `tools/editmode_recheck.mts` re-judges the saved replies.

| Brief | gpt-6.2-sol | glm-5.4 | gemini-4-neon |
|---|---|---|---|
| default (has "do not restate") | 20/20 pass, 0 rewrote locked, median 1.8-2.7 s | 20/20, 0, 1.6-2.4 s | 20/20, 0, 3.9-11 s |
| plain (as OUI-1 had) | 20/20, 0, 2.0-2.7 s | 19/20, 1 rewrote locked, 1.3-1.7 s | 20/20, 0, 3.9-11.5 s |

- The one rewrite: GLM changed the locked `holdingsHeader` subtitle while turning the table into a bar chart. guardPatch dropped it.
- The one failure: GLM's ranked list referenced `holdingsChart` without defining it.
- KPI compact cards: 24/24 for chat models, 0/4 for OUI-1.
- Pass means every gate holds; it does not check that the edit matches the request. Nobody has scored intent by hand yet.

Verdict: on these 5 edits, chat editMode is more accurate (119/120 vs 27/36), stays in scope (1/120 vs 8/36 rewrote locked code), and answers in about 2 s per candidate. OUI-1's remaining advantages are open weights, running locally, and 4 candidates in one pass. The guard mostly matters for OUI-1's slack, not for chat editMode.

## OUI-1 eval matrix (A100 80GB PCIe, Japan, 2026-12-11, $0.48 of GPU time)
`tools/eval_matrix.mts`: 5 edits x 5 runs x 2 briefs, n = 4, every run with its own seed. "plain" = the edit brief only; "ref" = plus the hole's current code. Pass = every gate in `checks.ts` as of this date (including the Query-field and stray-line gates added after reading the outputs).

| Edit | plain: pass | plain: batches with a pass | ref: pass | ref: batches with a pass | median batch |
|---|---|---|---|---|---|
| flows line to bar chart | 20/20 | 5/5 | 20/20 | 5/5 | 5-6 s |
| holdings table to donut | 16/20 | 5/5 | 17/20 | 5/5 | 8-9 s |
| holdings table to bar chart | 6/20 | 4/5 | 18/20 | 5/5 | 8 s |
| holdings card to ranked list | 6/20 | 4/5 | 2/20 | 2/5 | 8-10 s |
| KPI cards to compact cards | 0/20 | 0/5 | 0/20 | 0/5 | 7-9 s |
| holdings table: add a short summary line (1 run each) | 3/4 | | 1/4 | | 9-11 s |

- The old code helps "turn this into a chart" edits and hurts edits that add or regroup: with it the model often copies the original (8 of 20 ranked-list candidates, 6 of 20 KPI candidates were identical to the original). The app now uses the old code for chart edits only (`briefWithOldCode` in `prompt.ts`).
- KPI failures: names defined twice and `IconText` argument order (its required `title` follows two optional parameters).

## Intent review (read by hand, 2026-12-11)
Every distinct passing output was read and marked by whether it does what was asked. Brief per edit as the app uses it.

| Edit | OUI-1: passes and does the edit | Chat editMode (3 models): passes and does the edit |
|---|---|---|
| flows line to bar chart | 20/20 | 24/24 |
| holdings table to donut | 17/20 | 24/24 |
| holdings table to bar chart | 18/20 | 24/24 |
| holdings card to ranked list | 0/20 | 17/24 lists sorted with `@Sort` (3 more are sorted horizontal bar charts) |
| KPI cards to compact cards | 0/20 | 24/24 (all switch to OverviewCardBlock) |
| holdings table: add a short summary line | 0/4 (plain) | not run |
| Total on the five benchmark edits | 55/100 | 113/120 |

- No OUI-1 ranked list uses `@Sort`; three are unsorted lists that look ranked only because the sample data is already in value order. No OUI-1 "summary line" candidate adds a summary.
- Passing the gates is not intent: a live app run passed a bar chart with two series, "Spot" and "Staked", both reading `data.rows.value`, under a "USD Value (M)" axis.
- Gate holes found by reading, now closed: Query fields the tool does not return (`data.assetName` rendered an empty donut) and stray non-statement lines (`type: null, "number")`, `data.assetCount = ...`) that lang-core skips silently.

## lang-core: not a bug
A live statement reading `flows.week` with `flows` undefined IS reported (`meta.unresolved`). Our candidates passed because a name defined twice resolves to the last definition: the locked original in the suffix shadowed the broken copy in the hole, and shadowed statements are never checked. `mergeStatements` also garbage-collects statements that become unreachable: merging the OUI-1 donut candidate unguarded rewrites `flowsHeader` / `flowsChart` and drops the `flow` Query.
