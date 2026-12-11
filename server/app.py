"""Repaint inference server: OUI-1 generation and token-locked inpainting.

Runs on a single 80 GB GPU. Endpoints (all JSON in, Server-Sent Events out):
  GET  /health                -> model and GPU info
  POST /generate  {system, brief, seed?}
  POST /repaint   {system, brief, prefix, region, suffix, n?, slack?, seed?}

/repaint keeps every token of `prefix` and `suffix` fixed (a LogitsProcessor
forces them), re-noises the hole where `region` was, and denoises n candidates
in one batch. Events:
  start  {tokens: [...], hole: [lo, hi], n}       token strings of the whole program
  draft  {canvas, step, seeds: [[tok, ...], ...]}   hole tokens per seed, per denoise step
  done   {candidates: [{seed, region, source}], secs}
The returned `source` is prefix + new region + suffix, so bytes outside the
hole are identical by construction; the client verifies that anyway.
"""

import copy
import hashlib
import json
import os
import queue
import subprocess
import threading
import time

import torch
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from transformers import AutoProcessor, DiffusionGemmaForBlockDiffusion, DynamicCache, LogitsProcessor, LogitsProcessorList

MODEL = os.environ.get("OUI_MODEL", "thesysdev/OUI-1")
CANVAS = 256
END_OF_TURN = 106  # Gemma <end_of_turn>, one of the checkpoint's EOS ids

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

processor = AutoProcessor.from_pretrained(MODEL)
tok = processor.tokenizer
model = DiffusionGemmaForBlockDiffusion.from_pretrained(
    MODEL, dtype=torch.bfloat16, device_map="cuda", use_kernels=False
)
model.eval()
VOCAB = model.config.text_config.vocab_size
PAD = tok.pad_token_id if tok.pad_token_id is not None else 0
gpu_lock = threading.Lock()


class PinTokens(LogitsProcessor):
    """Forces fixed tokens at chosen output positions, for every batch row."""

    def __init__(self, prompt_len: int, pins: dict[int, int]):
        self.prompt_len = prompt_len
        self.pins = pins

    def __call__(self, input_ids, scores, cur_step=None):
        base = ((input_ids.shape[1] - self.prompt_len) // CANVAS) * CANVAS
        rows = [(p - base, t) for p, t in self.pins.items() if base <= p < base + CANVAS]
        if not rows:
            return scores
        pos = torch.tensor([r[0] for r in rows], device=scores.device)
        ids = torch.tensor([r[1] for r in rows], device=scores.device)
        scores[:, pos, :] = -1e4
        scores[:, pos, ids] = 1e4
        return scores


class DraftStreamer:
    """Collects per-step argmax drafts and hands them to a callback."""

    def __init__(self, on_draft):
        self.on_draft = on_draft
        self.canvas = -1  # first put() is the prompt
        self.step = 0

    def put(self, value):
        self.canvas += 1
        self.step = 0

    def put_draft(self, value=None, **_):
        if value is not None:
            self.on_draft(self.canvas, self.step, value)
        self.step += 1

    def end(self):
        pass


def prompt_ids(system: str, brief: str) -> list[int]:
    msgs = [
        {"role": "system", "content": [{"type": "text", "text": system}]},
        {"role": "user", "content": [{"type": "text", "text": brief}]},
    ]
    inp = processor.apply_chat_template(
        msgs, tokenize=True, return_dict=True, return_tensors="pt", add_generation_prompt=True
    )
    return inp["input_ids"][0].tolist()


# KV cache of the system-prompt part, shared by every request and every seed in a batch.
# Without it each seed re-encodes ~12k prompt tokens (about 2.5 s each on an A100).
_prefix: dict = {"key": None, "ids": None, "cache": None}


def system_prefix(system: str):
    key = hashlib.sha1(system.encode()).hexdigest()
    if _prefix["key"] == key:
        return _prefix["ids"], _prefix["cache"]
    a, b = prompt_ids(system, "A"), prompt_ids(system, "Zq 9")
    n = 0
    while n < min(len(a), len(b)) and a[n] == b[n]:
        n += 1
    ids = a[:n]
    cache = DynamicCache(config=model.config.get_text_config(decoder=True))
    # A one-canvas generate encodes the prompt into the cache; the decoder only reads it.
    model.generate(input_ids=torch.tensor([ids], device=model.device), cache=cache, max_new_tokens=CANVAS)
    if cache.get_seq_length() != len(ids):
        raise RuntimeError(f"prefix cache holds {cache.get_seq_length()} tokens, expected {len(ids)}")
    _prefix.update(key=key, ids=ids, cache=cache)
    return ids, cache


def expand_cache(cache, n: int):
    c = copy.deepcopy(cache)
    if n > 1:
        if hasattr(c, "batch_repeat_interleave"):
            c.batch_repeat_interleave(n)
        else:
            for layer in c.layers:
                layer.keys = layer.keys.repeat_interleave(n, dim=0)
                layer.values = layer.values.repeat_interleave(n, dim=0)
    return c


def chat_inputs(system: str, brief: str, n: int):
    """Uncached prompt tokens (batch n) plus a copy of the system-prefix cache expanded to n rows."""
    pre_ids, pre_cache = system_prefix(system)
    full = prompt_ids(system, brief)
    if full[: len(pre_ids)] != pre_ids:
        raise RuntimeError("prompt does not start with the cached system prefix")
    rest = torch.tensor([full[len(pre_ids) :]] * n, device=model.device)
    return rest, expand_cache(pre_cache, n)


def ids_of(text: str) -> list[int]:
    return tok(text, add_special_tokens=False)["input_ids"] if text else []


def sse(event: str, data) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


def run_stream(work):
    """Runs `work(emit)` in a thread under the GPU lock and streams what it emits."""
    q: queue.Queue = queue.Queue()

    def emit(event, data):
        q.put(sse(event, data))

    def target():
        try:
            with gpu_lock:
                work(emit)
        except Exception as e:  # surfaced to the client as an event
            emit("error", {"message": f"{type(e).__name__}: {e}"})
        finally:
            q.put(None)

    threading.Thread(target=target, daemon=True).start()

    def gen():
        while True:
            item = q.get()
            if item is None:
                break
            yield item

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


class GenerateReq(BaseModel):
    system: str
    brief: str
    seed: int = 0


class RepaintReq(BaseModel):
    system: str
    brief: str
    prefix: str
    region: str
    suffix: str
    n: int = 4
    slack: int = 16
    seed: int = 0


def gpu_stats() -> dict:
    """Live utilization and memory from nvidia-smi, shown in the app header while it runs."""
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=2,
        ).stdout.strip().split("\n")[0]
        util, used, total = (float(x) for x in out.split(","))
        return {"util": util, "mem_used_gb": round(used / 1024, 1), "mem_total_gb": round(total / 1024, 1)}
    except Exception:
        return {}


@app.get("/health")
def health():
    return {"ok": True, "model": MODEL, "gpu": torch.cuda.get_device_name(0), **gpu_stats()}


@app.post("/generate")
def generate(req: GenerateReq):
    def work(emit):
        torch.manual_seed(req.seed)
        t = time.time()
        rest, cache = chat_inputs(req.system, req.brief, 1)
        plen = rest.shape[-1]

        def on_draft(canvas, step, value):
            emit("draft", {"canvas": canvas, "step": step, "text": tok.decode(value[0], skip_special_tokens=True)})

        out = model.generate(
            input_ids=rest, cache=cache, max_new_tokens=CANVAS * 16, return_dict_in_generate=True,
            streamer=DraftStreamer(on_draft),
        )
        text = tok.decode(out.sequences[0][plen:], skip_special_tokens=True).strip()
        emit("done", {"source": text, "secs": round(time.time() - t, 2)})

    return run_stream(work)


@app.post("/repaint")
def repaint(req: RepaintReq):
    def work(emit):
        n = max(1, min(req.n, 8))
        torch.manual_seed(req.seed)
        pre, reg, suf = ids_of(req.prefix), ids_of(req.region), ids_of(req.suffix)
        hole = len(reg) + max(0, req.slack)
        lo, hi = len(pre), len(pre) + hole
        body = pre + [PAD] * hole + suf + [END_OF_TURN]
        total = -(-len(body) // CANVAS) * CANVAS
        seq = body + [PAD] * (total - len(body))
        pins = {i: t for i, t in enumerate(seq) if not (lo <= i < hi)}

        t = time.time()
        rest, cache = chat_inputs(req.system, req.brief, n)
        t_prefix = time.time() - t
        plen = rest.shape[-1]
        start = torch.tensor([seq[:CANVAS]] * n, device=model.device)
        for i in range(lo, min(hi, CANVAS)):
            start[:, i] = torch.randint(0, VOCAB, (n,), device=model.device)

        emit("start", {"tokens": [tok.decode([t]) for t in body[:-1]], "hole": [lo, hi], "n": n})

        def on_draft(canvas, step, value):
            c_lo, c_hi = canvas * CANVAS, canvas * CANVAS + CANVAS
            a, b = max(lo, c_lo), min(hi, c_hi)
            if a >= b:
                return
            rows = value[:, a - c_lo : b - c_lo].tolist()
            emit("draft", {"canvas": canvas, "step": step, "from": a, "seeds": [[tok.decode([t]) for t in r] for r in rows]})

        out = model.generate(
            input_ids=rest,
            cache=cache,
            max_new_tokens=total,
            decoder_input_ids=start,
            logits_processor=LogitsProcessorList([PinTokens(plen, pins)]),
            return_dict_in_generate=True,
            streamer=DraftStreamer(on_draft),
        )
        secs = round(time.time() - t, 2)
        cands = []
        for s in range(n):
            ids = out.sequences[s][plen:].tolist()
            region = tok.decode(ids[lo:hi], skip_special_tokens=True)
            region = "\n".join(l for l in region.split("\n") if l.strip())
            if region and req.suffix:
                region += "\n"
            kept = sum(1 for i, t in pins.items() if i < len(ids) and ids[i] == t)
            cands.append({"seed": s, "region": region, "source": req.prefix + region + req.suffix, "kept": kept, "pinned": len(pins)})
        emit("done", {"candidates": cands, "secs": secs, "prefix_secs": round(t_prefix, 2)})

    return run_stream(work)
