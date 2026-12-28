# SPDX-License-Identifier: GPL-3.0-or-later
"""
Inventory icons for the away team's kit and the weapons, rendered from the props the characters hold (art/blender/lib/props.py)
and finished as the game's own icons are drawn: pixel pictures (104x96, twice AFU's own 52x48 so the props' shapes and paint
still read, shown twice the size), a long thing running corner to corner, in a few flat tones with a hard, darkened edge.

  blender -b --factory-startup -P item_icons.py -- --out <dir> [--items phaser,tricorder,medkit,...] [--native 104x96] [--scale 2]

Writes <out>/<item>.png for each item, `scale` times the native size, its pixels square. `--style ef` renders them instead as Elite
Force's are: smooth, at the full size, dark metal under a hard key and a bright rim.
"""
import argparse
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--items", default="phaser,tricorder,medkit")
ap.add_argument("--native", default="104x96")
ap.add_argument("--scale", type=int, default=2)
ap.add_argument("--colours", type=int, default=32)
ap.add_argument("--samples", type=int, default=128)
# (the pixel finish's brightness: AFU's own high key, 0.6, bleaches the props' painted detail)
ap.add_argument("--exposure", type=float, default=0.0)
# (pixel: AFU's inventory, small flat pixel pictures; ef: Elite Force's, smooth renders of dark metal with a rim of light)
ap.add_argument("--style", choices=["pixel", "ef"], default="pixel")
a = ap.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
W, H = (int(v) for v in a.native.split("x"))
os.makedirs(a.out, exist_ok=True)


sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from lib.props import PROPS  # noqa: E402

# (the long ones run corner to corner, the bottom left to the top right, as the game's rods and phasers do)
LONG = {"phaser", "rifle", "disruptor", "disruptor_rifle", "baton", "blade"}


scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = a.samples
scene.cycles.use_denoising = False
scene.render.film_transparent = True
PIXEL = a.style == "pixel"
# (a pixel icon is drawn at its native size and blown up; an Elite Force one is rendered smooth at the size it is shown)
scene.render.resolution_x, scene.render.resolution_y = (W, H) if PIXEL else (W * a.scale, H * a.scale)
scene.render.filter_size = 1.0 if PIXEL else 1.5
world = bpy.data.worlds.new("w")
world.use_nodes = True
scene.world = world
if PIXEL:
    # (AFU's icons are high-key: a plain curve, a bright key and a strong ambient, so metal reads near white)
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = a.exposure
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.8, 0.82, 0.86, 1)
    # (less ambient than AFU's own: the props carry Elite Force's dark greys, which a strong ambient washes pale)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.45
    LIGHTS = (("key", 5.0, (40, 0, -40)), ("fill", 1.4, (70, 0, 60)), ("top", 1.0, (5, 0, 0)))
else:
    # (Elite Force's are darker and harder: a filmic curve with more contrast, a dim ambient, a strong key and a bright rim behind)
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.3
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.45, 0.48, 0.55, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.35
    LIGHTS = (("key", 5.5, (45, 0, -35)), ("fill", 0.6, (70, 0, 60)), ("rim", 3.0, (110, 0, 170)))
for name, energy, rot in LIGHTS:
    ld = bpy.data.lights.new(name, "SUN")
    ld.energy, ld.angle = energy, math.radians(12)
    lo = bpy.data.objects.new(name, ld)
    lo.rotation_euler = tuple(math.radians(v) for v in rot)
    bpy.context.collection.objects.link(lo)
cam_data = bpy.data.cameras.new("cam")
cam_data.type = "ORTHO"
cam = bpy.data.objects.new("cam", cam_data)
bpy.context.collection.objects.link(cam)
scene.camera = cam


def palette_of(rgb, n):
    """Median cut: `n` colours standing for the pixels `rgb` (k x 3, 0-1)."""
    boxes = [rgb]
    while len(boxes) < n:
        i = max(range(len(boxes)), key=lambda k: (np.ptp(boxes[k], axis=0).max() if len(boxes[k]) > 1 else -1))
        box = boxes[i]
        if len(box) < 2:
            break
        ch = int(np.argmax(np.ptp(box, axis=0)))
        box = box[np.argsort(box[:, ch])]
        boxes[i:i + 1] = [box[: len(box) // 2], box[len(box) // 2:]]
    return np.array([b.mean(axis=0) for b in boxes if len(b)])


def finish(path):
    """The game's finish: a hard edge, the outer row of pixels darkened, a few flat tones (no dither), and blown up without smoothing."""
    img = bpy.data.images.load(path, check_existing=False)
    w, h = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
    bpy.data.images.remove(img)
    solid = px[:, :, 3] >= 0.45
    rgb = px[:, :, :3] / np.maximum(px[:, :, 3:4], 1e-3)
    rgb = np.clip(rgb, 0, 1)
    # (a pixel at the edge, next to a clear one, a shade darker: the outline the game's icons have)
    clear = np.pad(~solid, 1, constant_values=True)
    edge = solid & (clear[:-2, 1:-1] | clear[2:, 1:-1] | clear[1:-1, :-2] | clear[1:-1, 2:])
    rgb[edge] *= 0.62
    pal = palette_of(rgb[solid].reshape(-1, 3), a.colours)
    d = ((rgb[:, :, None, :] - pal[None, None, :, :]) ** 2).sum(axis=3)
    rgb = pal[np.argmin(d, axis=2)]
    out = np.zeros((h, w, 4), dtype=np.float32)
    out[:, :, :3] = rgb
    out[:, :, 3] = solid.astype(np.float32)
    big = out.repeat(a.scale, axis=0).repeat(a.scale, axis=1)
    res = bpy.data.images.new("icon", w * a.scale, h * a.scale, alpha=True)
    res.pixels[:] = big.ravel().tolist()
    res.filepath_raw = path
    res.file_format = "PNG"
    res.save()
    bpy.data.images.remove(res)


for item in a.items.split(","):
    for o in [o for o in bpy.data.objects if o.type in ("MESH", "EMPTY")]:
        bpy.data.objects.remove(o, do_unlink=True)
    parts, _ = PROPS[item]()
    root = bpy.data.objects.new("root", None)
    bpy.context.collection.objects.link(root)
    for p in parts:
        if p.parent is None:
            p.parent = root
    if item in LONG:
        # (as Elite Force's icons see a weapon: pointing to the right, from in front of its left side, 35 degrees round and 30 up, so it
        # runs up to the right with its side and top both showing)
        root.matrix_world = Matrix.Rotation(math.radians(-90), 4, "Z")
        yaw, pitch = math.radians(-35), math.radians(30)
        look = -Vector((math.sin(yaw) * math.cos(pitch), -math.cos(yaw) * math.cos(pitch), math.sin(pitch)))
    else:
        # (a box seen from the front, a little to one side and from a little above; the open tricorder from its holder's side, so its
        # screens and keys show, as A Final Unity's icon has it)
        root.matrix_world = Matrix.Rotation(math.radians(25 if item == "tricorder" else -150), 4, "Z")
        pitch = math.radians(28)
        look = Vector((0, math.cos(pitch), -math.sin(pitch)))
    bpy.context.view_layer.update()
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    pts = [p.matrix_world @ v.co for p in meshes for v in p.data.vertices]
    centre = sum(pts, Vector()) / len(pts)
    cam.rotation_euler = look.to_track_quat("-Z", "Y").to_euler()
    cam.location = centre - look * 2
    bpy.context.view_layer.update()
    inv = cam.matrix_world.inverted()
    local = [inv @ p for p in pts]
    span_x = max(v.x for v in local) - min(v.x for v in local)
    span_y = max(v.y for v in local) - min(v.y for v in local)
    # (centred on its bounds, not on its vertices' mean, which a detailed grip pulls toward itself; filling the picture, as the game's do)
    mid = Vector(((max(v.x for v in local) + min(v.x for v in local)) / 2, (max(v.y for v in local) + min(v.y for v in local)) / 2, 0))
    cam.location = cam.matrix_world @ mid
    bpy.context.view_layer.update()
    cam_data.ortho_scale = max(span_x, span_y * W / H) * (1.06 if item in LONG else 1.28)
    path = os.path.join(a.out, f"{item}.png")
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    if PIXEL:
        finish(path)
    print(f"item_icons: {item}")
