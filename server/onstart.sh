#!/bin/bash
# Vast.ai onstart for the Repaint server (pytorch/pytorch:2.7.1-cuda12.6 image).
# Fixes learned in the probe: newer torch for transformers 5.x MoE, newer zstandard for hf downloads.
cd /workspace
pip install -q -U "transformers>=5.11" accelerate "huggingface_hub[hf_xet]" hf_transfer zstandard brotli fastapi "uvicorn[standard]" > pip.log 2>&1
pip install -q -U torch torchvision --index-url https://download.pytorch.org/whl/cu126 >> pip.log 2>&1
pip uninstall -y -q torchaudio kernels >> pip.log 2>&1
touch DEPS_READY
HF_HUB_ENABLE_HF_TRANSFER=1 hf download thesysdev/OUI-1 --exclude "adapter/*" > dl.log 2>&1 && touch MODEL_READY
