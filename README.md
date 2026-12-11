# Repaint

Generative fill for UI, on OUI-1.

Repaint turns a click on a live OpenUI component into a choice of working replacements, without giving the model permission to rewrite the rest of the app.

Entry for Burn The Chat (OpenUI Buildathon), Wildcard track.

- **Video:** one unedited take, live on OUI-1, with voiceover: [youtu.be/iU9VEKj8pqI](https://youtu.be/iU9VEKj8pqI) (silent original: [media/repaint-demo.mp4](media/repaint-demo.mp4))
- **Try it without a GPU:** [repaint-oui.pages.dev](https://repaint-oui.pages.dev) plays back real recorded OUI-1 runs, labelled as replays.

![Repaint: the holdings table repainted into a bar chart by OUI-1](media/repaint.gif)

## What it does

1. A treasury dashboard is rendered from an OpenUI Lang program. Every value on it comes from two Query tools (`get_treasury`, `get_flows`).
2. Click any component. Tap a chip ("Make this a donut chart") or type a change.
3. OUI-1, OpenUI's diffusion model, repaints only that component. Every token outside the selection is pinned while it denoises, so the text outside the selection cannot change (what that does and does not cover is under "How a repaint works"). The canvas panel shows the hole being denoised, step by step.
4. Four candidates come back from one batch. Each one is checked before it may replace the screen. The first that passes is shown; the others sit in a filmstrip you can tap through. If none passes, the screen stays as it was.
5. Edit a value in the App data panel and the screen updates with no model call, because the new component reads the same Query.
6. The Compare panel runs the same edit through OpenUI's own editMode on a chat model, judged by the same checks.

## How a repaint works

- **The hole.** Selecting `holdingsTable` selects its statement plus the statements only it uses (`web/src/lib/program.ts`). Query statements and anything shared stay outside.
- **Pinning.** The server (`server/app.py`) builds the whole program as one canvas: prefix, a re-noised hole with some slack tokens, suffix. A LogitsProcessor forces every prefix and suffix token at every denoising step, so the text outside the hole is byte-identical by construction.
- **Tidy.** OUI-1 often spends the slack writing a modified copy of a statement the locked program already owns (`data = Query(...)`, a sibling card): 47 of the 100 benchmark candidates did. The pinned original is never touched, but a copy could shadow it, so copies are dropped before judging and the app says which ones (`tidyRegion` in `web/src/lib/checks.ts`).
- **Checks.** A candidate passes when the merged program parses cleanly in lang-core with no orphans; it redefines no name the locked program owns and defines none twice; every name it reads exists, and every Query field it reads is in that tool's output schema; every line is a statement; it contains no JavaScript (`.map`, `=>`); it writes no data as literals (asset or chain names, tickers, numbers that were not on screen or in the request); and it differs from the original. Numbers in layout slots such as a chart's `height` are allowed.
- **Inference settings.** OUI-1 in bf16 with transformers 5.x on one A100 80GB, the checkpoint's own sampler from its `generation_config` (48 denoising steps, entropy-bound sampler), 4 candidates per batch with a shared KV cache of the system prompt, 16 slack tokens after the hole. The system prompt is `openuiLibrary.prompt()` from `@openuidev/react-ui/genui-lib` with the two Query tools; the user turn is the edit brief (`repaintBrief` in `web/src/lib/prompt.ts`).

What the checks guarantee: scope and validity. The text of every statement outside the selection is unchanged, including Query statements and their bindings, and nothing invalid reaches the screen. What they do not guarantee: that a valid candidate does what was asked. A ranked list that forgets to sort passes the checks and is shown. They also do not cover rendered behavior: a component outside the selection that reads the selected one shows whatever the new version produces.

## Results

Five benchmark edits on the dashboard, 5 seeded batches of 4 candidates per edit for OUI-1, 24 patches per edit for chat models (GPT 6.2 Sol, GLM 5.4, Gemini 4 Neon) in OpenUI editMode. "Passes" = every check above. "Does the edit" = we read each passing output and marked whether it does what was asked.

| Edit | OUI-1 passes | OUI-1 does the edit | Chat editMode passes | Chat does the edit |
|---|---|---|---|---|
| Net-flow line to bar chart | 20/20 | 20/20 | 24/24 | 24/24 |
| Holdings table to donut | 17/20 | 17/20 | 24/24 | 24/24 |
| Holdings table to bar chart | 18/20 | 18/20 | 24/24 | 24/24 |
| Holdings card to ranked list | 6/20 | 0/20 | 23/24 | 17/24 |
| KPI cards to compact cards | 0/20 | 0/20 | 24/24 | 24/24 |
| **Total** | **61/100** | **55/100** | **119/120** | **113/120** |

| | OUI-1 inpaint | Chat editMode |
|---|---|---|
| Wrote a modified copy of a locked statement | 47 of 100 candidates, inside the hole (dropped by tidy; the pinned text never changed) | 1 of 120 patches (dropped by the guard) |
| Time | 5 to 10 s for a batch of 4, so 1.3 to 2.5 s per candidate (A100, transformers, bf16) | about 2 s per candidate (Gemini 4 to 11 s) |

- OUI-1 handles "turn this into a chart" well. It fails edits that regroup or restyle: none of the 6 ranked lists that pass the checks sorts its rows (4 other candidates do call `@Sort`, but fail the checks on stray lines or undefined names), and all 20 KPI candidates fail the checks. Two failures dominate the KPI edit: 12 of 20 redefine a locked name such as `kpiIcon`, and 13 of 20 pass wrong arguments to `IconText`, whose signature is `IconText(icon, iconVariant?, iconSize?, title, ...)`: candidates skip the optional `iconVariant`, so `"m"` lands in the variant slot. A required parameter after two optional ones may be worth a look in the component spec; the raw candidates are in `catalog/oui1-inpaint.jsonl` (filter `"target": "kpis"`), and we are happy to file an issue with them.
- Showing OUI-1 the hole's current code lifts chart edits (table to bar chart 18/20 vs 6/20) but makes it copy the original on other edits, so the app uses it for chart edits only.
- OUI-1's model card reports about a second for a light screen and three to six seconds for a dense one on vLLM with FP8; our times are transformers in bf16, and a repaint decodes the whole program canvas, not one screen.
- We did not test full-screen generation for the failing edits, only inpainting a hole.
- Passing the checks is not the same as doing the edit: one live run passed a bar chart with two series, "Spot" and "Staked", both reading the same value field.

What this means today: on these edits a strong chat model in editMode is more accurate and faster. OUI-1 is open-weight, runs on your own GPU, sees the code on both sides of the hole, and returns several candidates from one pass. The checks make its candidates safe to show in scope and validity; they do not make them right.

Raw outputs and verdicts: `catalog/oui1-inpaint.jsonl`, `catalog/chat-editmode.jsonl`. Per-run details: `RESULTS.md`.

## guardPatch: the same checks for any editMode patch

`web/src/lib/guard.ts` exports `guardPatch(prev, patch, { owns, instruction?, mode? })`. Give it the previous program, a patch written for `mergeStatements`, and the names the edit owns. Locked statements restated word for word are dropped; locked statements the patch rewrites are dropped and reported (`mode: "strip"`, the default) or reject the patch (`mode: "reject"`). The result carries the guarded merge, what an unguarded merge would have changed, and the same checks as above. Fixture tests built from real model outputs: `npx tsx ../tools/guard_fixtures.mts` (from `web/`).

## Run it

Requirements: Node 20+, and for live repaints a GPU with about 80 GB of memory (an A100 80GB works).

```bash
cd web
npm install
npm run dev        # http://localhost:5173
```

Without a GPU the app plays back recorded OUI-1 runs from `web/public/replays/` (16 real runs from the eval, failures included) at their original speed and labels them as replays. Only edits with a recording are enabled; repeated taps cycle through the recordings.

**Live OUI-1.** On the GPU machine:

```bash
bash server/onstart.sh                      # installs deps (incl. fastapi, uvicorn), downloads thesysdev/OUI-1 (52 GB)
cd server && uvicorn app:app --host 127.0.0.1 --port 8000
```

Then forward the port to your machine (`ssh -N -L 8000:127.0.0.1:8000 <gpu host>`). The dev server proxies `/oui` to `localhost:8000`, and the header turns green with the GPU name.

**Compare panel (dev server only).** It calls chat models through Orbio (`https://api.orbio.so/api/v1`, OpenAI-compatible): put the key in `.env` at the repo root as `ORBIO_API_KEY=...`. The dev server makes the call, so the key never reaches the browser. The hosted replay build has no Compare panel.

## Tools

Run from `web/`:

| Command | What it does |
|---|---|
| `npx tsx ../tools/repaint_cli.mts <target> "<change>" [n] [slack] [seed]` | One repaint with the app's checks; saves candidates and the recording to `out-cli/` |
| `npx tsx ../tools/eval_matrix.mts [runs] [plain,ref]` | Every edit, each run with its own seed; pass rate, batches with at least one pass, distinct passing choices, batch time |
| `npx tsx ../tools/recheck.mts` | Re-judges every saved OUI-1 candidate with the current checks, no GPU |
| `npx tsx ../tools/editmode_eval.mts [n]` | The same edits through chat models in editMode, judged by guardPatch |
| `npx tsx ../tools/make_replays.mts` | Copies recorded runs into `web/public/replays/` |
| `npx tsx ../tools/catalog.mts` | Writes the JSONL catalogs |
| `npx tsx ../tools/record_demo.mts [out.mp4]` | Records the demo video: drives the live app with real mouse and keyboard input and captures every repaint over the CDP screencast |

## About the video

`media/repaint-demo.mp4` is one unedited take recorded by `tools/record_demo.mts` against the live app and an A100 80GB running OUI-1. The script draws the caption strip, the take clock and the cursor; everything else is the app as it ran, including the real waits and the GPU utilization read from `nvidia-smi` in the header. The edits are the five benchmark edits' best and worst cases, chosen before recording. The YouTube cut adds a voiceover (ElevenLabs), a quiet music bed and English subtitles over the same take; the picture is not cut or retimed.

## Limitations

- Live repaints need a rented GPU; the hosted app runs on recordings.
- One dashboard, five edits. Breadth beyond them is untested.
- The checks test validity and scope, not intent.
- Some edits fail every candidate today, and the screen then stays unchanged.

## License

MIT, see `LICENSE`. OUI-1 is Apache 2.0 (base model: Gemma 4 license).
