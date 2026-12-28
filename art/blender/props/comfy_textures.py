#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""
Repaints the props' sheets on a ComfyUI server, as art/workflows/prop-texture-i2i.json does by hand: each prop's sheet
(art/props/textures/_comfy/<item>_sheet.png, from texture_views.py render) uploaded, repainted with its prompt, and the result saved
as art/props/textures/<item>/<item>_restyled.png, ready for texture_views.py cut.

  python3 art/blender/props/comfy_textures.py [--url http://<gpu-host>:8188] [--denoise 0.35] [--seed 7] art/props/textures [items]

The server is COMFY_URL unless --url says otherwise (docs/unity-local.md: the PC's RTX 4080). Its requests go through curl, which
macOS lets reach the local network where it may not let this Python.
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.parse
import uuid

ap = argparse.ArgumentParser()
ap.add_argument("dir")
ap.add_argument("items", nargs="?", default="")
ap.add_argument("--url", default=os.environ.get("COMFY_URL", ""))
ap.add_argument("--denoise", type=float, default=0.35)
ap.add_argument("--seed", type=int, default=7)
ap.add_argument("--steps", type=int, default=14)
a = ap.parse_args()
if not a.url:
    sys.exit("comfy_textures: no server: set COMFY_URL or pass --url")
URL = a.url.rstrip("/")
COMFY = os.path.join(a.dir, "_comfy")
PROMPTS = dict(line.split(": ", 1) for line in open(os.path.join(COMFY, "prompts.txt")).read().splitlines() if ": " in line)


def graph(image, prompt, prefix):
    """prop-texture-i2i.json as ComfyUI's API takes it: Krea 2 Turbo, the sheet scaled to 2 MP, repainted at `denoise` (0.35 keeps the shapes where they are; 0.5 already rounds them off)."""
    return {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "krea2_turbo_fp8.safetensors", "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3vl_4b_fp8_scaled.safetensors", "type": "krea2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": "qwen_image_vae.safetensors"}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["2", 0]}},
        "10": {"class_type": "LoadImage", "inputs": {"image": image}},
        "11": {"class_type": "ImageScaleToTotalPixels", "inputs": {"image": ["10", 0], "upscale_method": "lanczos", "megapixels": 2.0, "resolution_steps": 16}},
        "6": {"class_type": "VAEEncode", "inputs": {"pixels": ["11", 0], "vae": ["3", 0]}},
        "7": {"class_type": "KSampler", "inputs": {"model": ["1", 0], "positive": ["4", 0], "negative": ["5", 0], "latent_image": ["6", 0], "seed": a.seed,
                                                    "steps": a.steps, "cfg": 1.0, "sampler_name": "er_sde", "scheduler": "simple", "denoise": a.denoise}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
        "9": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": prefix}},
    }


def curl(*args, out=None):
    """A request through curl: its body, or written to `out`."""
    cmd = ["curl", "-sS", "--fail", "-m", "120", *args] + (["-o", out] if out else [])
    r = subprocess.run(cmd, capture_output=True, check=True)
    return r.stdout


def upload(path):
    """POSTs a picture to the server's input folder; its name there."""
    return json.loads(curl("-F", f"image=@{path};type=image/png", "-F", "overwrite=true", f"{URL}/upload/image"))["name"]


def run(item):
    sheet = os.path.join(COMFY, f"{item}_sheet.png")
    if not os.path.exists(sheet):
        print(f"comfy_textures: {item}: no sheet, skipped")
        return
    t0 = time.time()
    name = upload(sheet)
    body = json.dumps({"prompt": graph(name, PROMPTS[item], f"{item}_restyled"), "client_id": uuid.uuid4().hex})
    pid = json.loads(curl("-H", "Content-Type: application/json", "--data-binary", body, f"{URL}/prompt"))["prompt_id"]
    # (wait for it: the history has it, with its outputs, once it has run)
    while True:
        time.sleep(2)
        hist = json.loads(curl(f"{URL}/history/{pid}")).get(pid)
        if hist and hist.get("status", {}).get("completed"):
            break
        if hist and hist.get("status", {}).get("status_str") == "error":
            raise RuntimeError(f"{item}: ComfyUI failed: {json.dumps(hist['status'])[:400]}")
    out = hist["outputs"]["9"]["images"][0]
    q = urllib.parse.urlencode({"filename": out["filename"], "subfolder": out["subfolder"], "type": out["type"]})
    dest = os.path.join(a.dir, item, f"{item}_restyled.png")
    curl(f"{URL}/view?{q}", out=dest)
    print(f"comfy_textures: {item} repainted in {time.time() - t0:.0f} s -> {dest}")


for item in (a.items.split(",") if a.items else sorted(PROMPTS)):
    run(item)
