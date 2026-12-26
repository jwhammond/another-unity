# SPDX-License-Identifier: GPL-3.0-or-later
"""
The props' painted textures, round trip (art/blender/props/README.md): each prop is rendered straight on from six sides, the views laid
out on one sheet for ComfyUI to repaint (art/workflows/prop-texture-i2i.json), and the repainted sheet cut back into the six views,
which the prop then wears, each face taking the view that looks at it most squarely (lib/props.py projected).

  blender -b --factory-startup -P texture_views.py -- render <dir> [items]   # <dir>/<item>/sheet.png, views.json, prompt.txt
  blender -b --factory-startup -P texture_views.py -- cut <dir> [items]      # <dir>/<item>/restyled.png -> <dir>/<item>/<view>.png

The views are orthographic and square to the prop's bounds, so a point's place in each picture is a straight line from its place in
the prop: views.json says, for each, its two axes, where they start and how far they run.
"""
import json
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from lib.props import PROPS, PROMPTS, VIEWS  # noqa: E402

args = sys.argv[sys.argv.index("--") + 1:]
MODE, DIR = args[0], args[1]
ITEMS = args[2].split(",") if len(args) > 2 else list(PROPS)
LONG_SIDE = 768
SHEET_WIDTH = 1600
GROUND = (0.5, 0.5, 0.5)

scene = bpy.context.scene


def setup():
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 96
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.7, 0.72, 0.75, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.9
    scene.world = world
    # (soft, even light from the front and above, so the repaint gets the form without hard shadows to paint in)
    for name, energy, rot in (("key", 2.5, (35, 0, -30)), ("fill", 1.2, (60, 0, 50)), ("top", 0.8, (0, 0, 0))):
        ld = bpy.data.lights.new(name, "SUN")
        ld.energy, ld.angle = energy, math.radians(30)
        lo = bpy.data.objects.new(name, ld)
        lo.rotation_euler = tuple(math.radians(v) for v in rot)
        bpy.context.collection.objects.link(lo)
    cd = bpy.data.cameras.new("cam")
    cd.type = "ORTHO"
    cam = bpy.data.objects.new("cam", cd)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam
    return cam


def bounds(objs):
    pts = [o.matrix_world @ v.co for o in objs if o.type == "MESH" for v in o.data.vertices]
    return Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts))), Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))


def render(item, cam):
    for o in [o for o in bpy.data.objects if o.type in ("MESH", "EMPTY")]:
        bpy.data.objects.remove(o, do_unlink=True)
    parts, _ = PROPS[item](textured=False)
    bpy.context.view_layer.update()
    lo, hi = bounds(parts)
    pad = (hi - lo).length * 0.02
    lo, hi = lo - Vector((pad, pad, pad)), hi + Vector((pad, pad, pad))
    out = os.path.join(DIR, item)
    os.makedirs(out, exist_ok=True)
    meta = {"item": item, "views": {}}
    pictures = []
    for name, (u_axis, v_axis, look) in VIEWS.items():
        u, v, d = Vector(u_axis), Vector(v_axis), Vector(look)
        su, sv = abs((hi - lo).dot(u)), abs((hi - lo).dot(v))
        u0, v0 = min(lo.dot(u), hi.dot(u)), min(lo.dot(v), hi.dot(v))
        scale = LONG_SIDE / max(su, sv)
        w, h = max(16, round(su * scale)), max(16, round(sv * scale))
        scene.render.resolution_x, scene.render.resolution_y = w, h
        centre = (lo + hi) / 2
        cam.location = centre - d * (hi - lo).length * 2
        # (the camera's right is the view's u, its up the view's v, and it looks along the view's look: its own -Z)
        cam.rotation_euler = Matrix((u, v, -d)).transposed().to_euler()
        cam.data.ortho_scale = max(su, sv)
        cam.data.sensor_fit = "HORIZONTAL" if su >= sv else "VERTICAL"
        path = os.path.join(out, f"{name}.render.png")
        scene.render.filepath = path
        bpy.ops.render.render(write_still=True)
        meta["views"][name] = {"u": list(u), "v": list(v), "look": list(d), "u0": u0, "v0": v0, "su": su, "sv": sv, "size": [w, h]}
        pictures.append((name, path, w, h))
    # (one sheet for ComfyUI: the views packed in rows on grey, no wider than SHEET_WIDTH, each where views.json says)
    width, x, y, row = SHEET_WIDTH, 8, 8, 0
    for name, path, w, h in pictures:
        if x + w + 8 > width and x > 8:
            x, y, row = 8, y + row + 16, 0
        meta["views"][name]["at"] = [x, y]
        x, row = x + w + 16, max(row, h)
    y += row + 8
    sheet = np.ones((y, width, 4), dtype=np.float32)
    sheet[:, :, :3] = GROUND
    for name, path, w, h in pictures:
        img = bpy.data.images.load(path, check_existing=False)
        px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
        bpy.data.images.remove(img)
        x0, y0 = meta["views"][name]["at"]
        # (Blender's pixels run bottom up: the sheet is built bottom up too and saved as it is)
        rows = slice(y - y0 - h, y - y0)
        a = px[:, :, 3:4]
        sheet[rows, x0:x0 + w, :3] = px[:, :, :3] * a + sheet[rows, x0:x0 + w, :3] * (1 - a)
    meta["sheet"] = [width, y]
    out_img = bpy.data.images.new("sheet", width, y, alpha=True)
    out_img.pixels[:] = sheet.ravel().tolist()
    out_img.filepath_raw = os.path.join(out, "sheet.png")
    out_img.file_format = "PNG"
    out_img.save()
    bpy.data.images.remove(out_img)
    json.dump(meta, open(os.path.join(out, "views.json"), "w"), indent=1)
    open(os.path.join(out, "prompt.txt"), "w").write(PROMPTS[item] + "\n")
    # (and a copy for ComfyUI's input folder, named for the prop, with every prop's prompt beside)
    comfy = os.path.join(DIR, "_comfy")
    os.makedirs(comfy, exist_ok=True)
    import shutil
    shutil.copy(os.path.join(out, "sheet.png"), os.path.join(comfy, f"{item}_sheet.png"))
    prompts = os.path.join(comfy, "prompts.txt")
    lines = [l for l in (open(prompts).read().splitlines() if os.path.exists(prompts) else []) if not l.startswith(f"{item}:")]
    open(prompts, "w").write("\n".join(sorted(lines + [f"{item}: {PROMPTS[item]}"])) + "\n")
    print(f"texture_views: {item} sheet {width}x{y}")


def cut(item):
    """The repainted sheet back into its views, each keeping its render's outline (ComfyUI repaints the grey round it too)."""
    out = os.path.join(DIR, item)
    meta = json.load(open(os.path.join(out, "views.json")))
    # (ComfyUI's output as it names it, <item>_restyled_00001_.png, or restyled.png: the newest)
    import glob
    found = sorted(glob.glob(os.path.join(out, "restyled*.png")) + glob.glob(os.path.join(out, f"{item}_restyled*.png")), key=os.path.getmtime)
    if not found:
        print(f"texture_views: {item}: no restyled picture, skipped")
        return
    src = found[-1]
    img = bpy.data.images.load(src, check_existing=False)
    W, H = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(H, W, 4)
    bpy.data.images.remove(img)
    sw, sh = meta["sheet"]
    for name, v in meta["views"].items():
        w, h = v["size"]
        x0, y0 = v["at"]
        # (ComfyUI may hand back the sheet at another size: its views are where they were, scaled)
        fx, fy = W / sw, H / sh
        rows = np.clip(((np.arange(h) + (sh - y0 - h)) * fy).astype(int), 0, H - 1)
        cols = np.clip(((np.arange(w) + x0) * fx).astype(int), 0, W - 1)
        crop = px[rows][:, cols].copy()
        ren = bpy.data.images.load(os.path.join(out, f"{name}.render.png"), check_existing=False)
        alpha = np.array(ren.pixels[:], dtype=np.float32).reshape(h, w, 4)[:, :, 3]
        bpy.data.images.remove(ren)
        crop[:, :, 3] = alpha
        res = bpy.data.images.new(name, w, h, alpha=True)
        res.pixels[:] = crop.ravel().tolist()
        res.filepath_raw = os.path.join(out, f"{name}.png")
        res.file_format = "PNG"
        res.save()
        bpy.data.images.remove(res)
    print(f"texture_views: {item} cut into {len(meta['views'])} views")


cam = setup() if MODE == "render" else None
for item in ITEMS:
    render(item, cam) if MODE == "render" else cut(item)
