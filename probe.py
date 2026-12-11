"""Repaint probe: does OUI-1 support UI inpainting and img2img-style strength?

Runs on a rented GPU (80 GB). Writes every output to ./out/ for local validation.

Experiments
  base     : generate a screen from a brief (baseline, one 256-token canvas)
  inpaint  : keep every token of the baseline except the statement(s) for one
             variable, which are re-noised and regenerated under an edit brief.
             A LogitsProcessor pins the kept positions, so they cannot drift.
  strength : start the canvas from the baseline with a fraction s of positions
             replaced by random tokens (s = 0.2, 0.5, 0.8), edit brief as prompt.
Each run records wall time, and the kept-token match rate for inpaint.
"""

import json
import random
import sys
import time
from pathlib import Path

import torch
from transformers import AutoProcessor, DiffusionGemmaForBlockDiffusion, LogitsProcessor, LogitsProcessorList

MODEL = "thesysdev/OUI-1"
OUT = Path("out")
OUT.mkdir(exist_ok=True)
SYSTEM = Path("system-prompt.txt").read_text(encoding="utf-8")
CANVAS = 256

BRIEF = (
    "Portfolio card for a crypto trader. Build a single screen for this. It must show:\n"
    "1. total portfolio value and 24h change\n"
    "2. a table of three holdings with amount and value\n"
    "3. two action buttons: Deposit and Withdraw\n"
    "Cover every numbered item."
)
EDIT_TARGET = __import__("os").environ.get("EDIT_TARGET", "holdings")  # variable whose statement gets repainted
EDIT_BRIEF = BRIEF + "\nChange: show the holdings as a bar chart instead of a table."


def log(**kw):
    print(json.dumps(kw), flush=True)
    with open(OUT / "log.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(kw) + "\n")


class PinTokens(LogitsProcessor):
    """Forces chosen canvas positions to fixed tokens (near-zero entropy, so the
    entropy-bound sampler accepts them at once and argmax returns them)."""

    def __init__(self, prompt_len: int, pins: dict[int, int]):
        self.prompt_len = prompt_len
        self.pins = pins  # absolute output position -> token id

    def __call__(self, input_ids, scores, cur_step=None):
        canvas_idx = (input_ids.shape[1] - self.prompt_len) // CANVAS
        base = canvas_idx * CANVAS
        rows = [(p - base, t) for p, t in self.pins.items() if base <= p < base + CANVAS]
        if not rows:
            return scores
        pos = torch.tensor([r[0] for r in rows], device=scores.device)
        tok = torch.tensor([r[1] for r in rows], device=scores.device)
        scores[:, pos, :] = -1e4
        scores[:, pos, tok] = 1e4
        return scores


def main():
    t0 = time.time()
    processor = AutoProcessor.from_pretrained(MODEL)
    tok = processor.tokenizer
    model = DiffusionGemmaForBlockDiffusion.from_pretrained(MODEL, dtype=torch.bfloat16, device_map="cuda", use_kernels=False)
    model.eval()
    log(step="loaded", secs=round(time.time() - t0, 1), gpu=torch.cuda.get_device_name(0))

    def inputs_for(brief):
        msgs = [
            {"role": "system", "content": [{"type": "text", "text": SYSTEM}]},
            {"role": "user", "content": [{"type": "text", "text": brief}]},
        ]
        return processor.apply_chat_template(
            msgs, tokenize=True, return_dict=True, return_tensors="pt", add_generation_prompt=True
        ).to(model.device)

    def run(name, brief, max_new=CANVAS, **gen):
        inp = inputs_for(brief)
        plen = inp["input_ids"].shape[-1]
        torch.cuda.synchronize()
        t = time.time()
        out = model.generate(**inp, max_new_tokens=max_new, return_dict_in_generate=True, **gen)
        torch.cuda.synchronize()
        ids = out.sequences[0][plen:]
        text = tok.decode(ids, skip_special_tokens=True)
        (OUT / f"{name}.txt").write_text(text, encoding="utf-8")
        log(step=name, secs=round(time.time() - t, 2), tokens=int(ids.shape[0]))
        return plen, ids, text

    # warm-up + baseline (two seeds, keep the one that fits one canvas)
    run("warmup", "A card with a heading that says hello.")
    plen, base_ids, base_text = run("base", BRIEF)
    print(base_text)

    # locate the target statement's token span inside the baseline canvas
    lines = base_text.split("\n")
    target = [i for i, l in enumerate(lines) if l.split("=")[0].strip().lower().find(EDIT_TARGET) >= 0]
    if not target:
        log(step="inpaint", skipped=f"no variable containing '{EDIT_TARGET}'", vars=[l.split('=')[0].strip() for l in lines])
        target = [len(lines) // 2]
    # also free the statements that the target references (its children) on following lines
    t_first, t_last = target[0], target[-1]
    names_in_target = set()
    for i in target:
        rhs = lines[i].split("=", 1)[1] if "=" in lines[i] else ""
        names_in_target |= {w.strip("[](), ") for w in rhs.replace(",", " ").split()}
    for i, l in enumerate(lines):
        if l.split("=")[0].strip() in names_in_target:
            t_first, t_last = min(t_first, i), max(t_last, i)
    prefix = "\n".join(lines[:t_first]) + ("\n" if t_first else "")
    region = "\n".join(lines[t_first : t_last + 1])
    ids_list = base_ids.tolist()
    # map character offsets of the decoded baseline back to token positions
    offs = [len(tok.decode(ids_list[:i], skip_special_tokens=True)) for i in range(len(ids_list) + 1)]
    p_start = next(i for i, o in enumerate(offs) if o >= len(prefix))
    p_end = next((i for i, o in enumerate(offs) if o >= len(prefix) + len(region)), len(ids_list))
    log(step="span", lines=[t_first, t_last], tok_span=[p_start, p_end], region=region)
    vocab = model.config.text_config.vocab_size

    for slack in (0, 24, 48):
      for seed in range(3):
        torch.manual_seed(seed); random.seed(seed)
        # canvas = kept prefix + freed region (+ slack tokens of room) + kept suffix
        new_ids = ids_list[:p_end] + [tok.pad_token_id] * slack + ids_list[p_end:]
        free = set(range(p_start, p_end + slack))
        pins = {i: t for i, t in enumerate(new_ids) if i not in free}
        max_new = -(-len(new_ids) // CANVAS) * CANVAS
        first = (new_ids + [tok.pad_token_id] * CANVAS)[:CANVAS]
        start = torch.tensor([first], device=model.device)
        for i in free:
            if i < CANVAS:
                start[0, i] = random.randrange(vocab)
        lp = LogitsProcessorList([PinTokens(plen, pins)])
        _, ids, text = run(f"inpaint_slack{slack}_s{seed}", EDIT_BRIEF, max_new=max_new, decoder_input_ids=start, logits_processor=lp)
        kept = sum(1 for i, t in pins.items() if i < len(ids) and int(ids[i]) == t)
        log(step=f"inpaint_slack{slack}_s{seed}_kept", kept=kept, pinned=len(pins))
        print(text)

    if __import__("os").environ.get("ONLY_INPAINT"):
        log(step="done", total_secs=round(time.time() - t0, 1))
        return
    # strength sweep (img2img): no pins, partially noised start canvas
    vocab = model.config.text_config.vocab_size
    for s in (0.2, 0.5, 0.8):
        start = base_ids[:CANVAS].clone().unsqueeze(0).to(model.device)
        if start.shape[1] < CANVAS:
            start = torch.nn.functional.pad(start, (0, CANVAS - start.shape[1]), value=tok.pad_token_id)
        noise_pos = torch.rand(CANVAS, device=model.device) < s
        start[0, noise_pos] = torch.randint(0, vocab, (int(noise_pos.sum()),), device=model.device)
        _, ids, text = run(f"strength_{s}", EDIT_BRIEF, decoder_input_ids=start)
        same = sum(1 for a, b in zip(ids.tolist(), ids_list) if a == b)
        log(step=f"strength_{s}_overlap", same_tokens=same, of=min(len(ids), len(ids_list)))

    # variations: 4 fresh samples of the edit brief, batched
    for k in range(4):
        run(f"variation_{k}", EDIT_BRIEF)
    log(step="done", total_secs=round(time.time() - t0, 1))


if __name__ == "__main__":
    sys.exit(main())
