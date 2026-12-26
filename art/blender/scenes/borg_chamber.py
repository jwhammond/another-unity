# SPDX-License-Identifier: GPL-3.0-or-later
"""
The Hazard Team example's scene (games/hazard-borg): a Borg alcove chamber, rendered through the engine's camera so its floor lines up
with the screen's floor, plus the relay node's animation layers. Original art: every shape here is made by this script.

  blender -b --factory-startup -P borg_chamber.py -- --out <dir> --params '<json>'

params: {horizonY, slope, metersPerPixel, size: [w, h], samples, node: {x, d, height, radius}}
  The engine's camera is a level pinhole with a 60 degree horizontal view over 640 pixels and its horizon on row horizonY; a
  scale s (out of 256) at row y is slope * (y - horizonY), and a pixel there is metersPerPixel * 256 / s metres. So the camera
  stands metersPerPixel * 256 / slope metres above the floor.
Output: <out>/plate.png (the picture), <out>/node_<anim>_<frame>.png (the node alone, the rest held out), <out>/done.json.
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # art/blender, so `lib` imports under blender -P

import bpy  # noqa: E402
import bmesh  # noqa: E402
from mathutils import Vector  # noqa: E402
from lib.args import parse_args  # noqa: E402

args = parse_args()
P = args.params
OUT = args.out
W, H = P.get("size", [1280, 960])
HORIZON = float(P["horizonY"])
SLOPE = float(P["slope"])
M = float(P["metersPerPixel"])
CAM_Z = M * 256 / SLOPE
FOCAL_PX = 554.0  # engine/src/content/projection.ts

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = int(P.get("samples", 96))
scene.cycles.use_denoising = True
scene.render.resolution_x, scene.render.resolution_y = W, H
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - Medium High Contrast"


def srgb(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgba(h):
    h = h.lstrip("#")
    return tuple(srgb(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)) + (1.0,)


def material(name, colour, rough=0.5, metal=0.6, emission=None, strength=0.0, panels=0.0, scale=1.0):
    """A dark metal: its colour, a grid of panel seams (a brick texture's mortar) as bump and darker lines, and a fine noise."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    N, L = nt.nodes, nt.links
    b = N["Principled BSDF"]
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    base = rgba(colour)
    coord = N.new("ShaderNodeTexCoord")
    noise = N.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 18.0 * scale
    noise.inputs["Detail"].default_value = 6.0
    L.new(coord.outputs["Object"], noise.inputs["Vector"])
    tint = N.new("ShaderNodeMix")
    tint.data_type = "RGBA"
    tint.inputs[6].default_value = tuple(c * 0.55 for c in base[:3]) + (1,)
    tint.inputs[7].default_value = tuple(min(1, c * 1.25) for c in base[:3]) + (1,)
    L.new(noise.outputs["Fac"], tint.inputs[0])
    col = tint.outputs[2]
    if panels:
        brick = N.new("ShaderNodeTexBrick")
        brick.inputs["Scale"].default_value = panels
        brick.inputs["Mortar Size"].default_value = 0.018
        brick.inputs["Color1"].default_value = (1, 1, 1, 1)
        brick.inputs["Color2"].default_value = (0.85, 0.85, 0.85, 1)
        brick.inputs["Mortar"].default_value = (0.08, 0.08, 0.08, 1)
        L.new(coord.outputs["Object"], brick.inputs["Vector"])
        mul = N.new("ShaderNodeMix")
        mul.data_type = "RGBA"
        mul.blend_type = "MULTIPLY"
        mul.inputs[0].default_value = 1.0
        L.new(col, mul.inputs[6])
        L.new(brick.outputs["Color"], mul.inputs[7])
        col = mul.outputs[2]
        bump = N.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.5
        L.new(brick.outputs["Fac"], bump.inputs["Height"])
        L.new(bump.outputs["Normal"], b.inputs["Normal"])
    L.new(col, b.inputs["Base Color"])
    if emission:
        b.inputs["Emission Color"].default_value = rgba(emission)
        b.inputs["Emission Strength"].default_value = strength
    return m


def box(name, mat, centre, size, rot_z=0.0):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    o.location = centre
    o.scale = size
    o.rotation_euler = (0, 0, rot_z)
    bpy.context.collection.objects.link(o)
    return o


def cylinder(name, mat, a, b, r, verts=12):
    a, b = Vector(a), Vector(b)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=verts, radius1=r, radius2=r, depth=(b - a).length)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    o.location = (a + b) / 2
    o.rotation_euler = Vector((0, 0, 1)).rotation_difference(b - a).to_euler()
    bpy.context.collection.objects.link(o)
    return o


# ---- the chamber (metres: x right, y away from the camera, z up; the camera at x 0, y 0) ----
HULL = material("hull", "#262b28", rough=0.32, metal=0.8, panels=1.6)
FLOOR = material("deck", "#1a1d1c", rough=0.55, metal=0.6, panels=1.1)
PIPE = material("pipe", "#2a302d", rough=0.35, metal=0.85, scale=3)
DARK = material("dark", "#0d0f0e", rough=0.6, metal=0.5)
GLOW = material("glow", "#0c1a0f", rough=0.4, metal=0.2, emission="#3dff6a", strength=6.0)
ALCOVE = material("alcove", "#0c1a0f", rough=0.4, metal=0.2, emission="#38f066", strength=2.2, panels=4.0)
DIM = material("dimglow", "#0c1a0f", rough=0.4, metal=0.2, emission="#2bd655", strength=0.7)

BACK, SIDE, CEIL, NEAR = 15.0, 5.2, 6.2, 2.0
box("deck", FLOOR, (0, (NEAR + BACK) / 2, -0.05), (2 * SIDE, BACK - NEAR, 0.1))
box("ceiling", HULL, (0, (NEAR + BACK) / 2, CEIL + 0.05), (2 * SIDE, BACK - NEAR, 0.1))
box("backwall", HULL, (0, BACK + 0.05, CEIL / 2), (2 * SIDE, 0.1, CEIL))
for side in (-1, 1):
    box(f"wall{side}", HULL, (side * (SIDE + 0.05), (NEAR + BACK) / 2, CEIL / 2), (0.1, BACK - NEAR, CEIL))

# floor grates: lit strips under a grille, running away from the camera
for gx in (-2.6, 2.6):
    box(f"grate{gx}", DIM, (gx, 9.5, 0.002), (0.34, 11, 0.004))
    for k in range(40):
        box(f"bar{gx}_{k}", DARK, (gx, 4.2 + k * 0.27, 0.02), (0.4, 0.1, 0.04))

# alcoves: recesses with a lit back, a frame and a rib cage of pipes; on the back wall and down each side
def alcove(name, centre, facing):
    """An alcove standing on the floor at `centre`, opening toward `facing` (a unit vector on the floor)."""
    c = Vector(centre)
    f = Vector(facing)
    rot = math.atan2(f.x, -f.y)
    w, h, d = 1.2, 2.5, 0.6
    back = c - f * d
    box(name + "_back", ALCOVE, (back.x, back.y, h / 2 + 0.05), (w * 0.8 if f.y else 0.06, 0.06 if f.y else w * 0.8, h * 0.9), 0)
    for s in (-1, 1):
        # the frame's posts, either side of the opening
        off = Vector((f.y, -f.x, 0)) * (w / 2) * s
        p = c + off
        box(f"{name}_post{s}", PIPE, (p.x, p.y, h / 2 + 0.1), (0.16, 0.16, h + 0.2))
        for k in range(5):
            q = c + off * 0.75 - f * d * 0.5
            cylinder(f"{name}_rib{s}{k}", DARK, (q.x, q.y, 0.4 + k * 0.45), (q.x - f.x * 0.3, q.y - f.y * 0.3, 0.55 + k * 0.45), 0.035, 8)
    top = c - f * d * 0.3
    box(name + "_lintel", PIPE, (top.x, top.y, h + 0.25), (w + 0.3 if f.y else d + 0.3, d + 0.3 if f.y else w + 0.3, 0.3))
    box(name + "_sill", DARK, (back.x + f.x * 0.25, back.y + f.y * 0.25, 0.06), (w * 0.9 if f.y else d, d if f.y else w * 0.9, 0.12))


for i, x in enumerate((-3.6, -1.8, 0.0, 1.8, 3.6)):
    alcove(f"alcoveB{i}", (x, BACK - 0.05, 0), (0, -1, 0))
for side in (-1, 1):
    for i, y in enumerate((8.0, 10.0, 12.0)):
        alcove(f"alcoveS{side}{i}", (side * (SIDE - 0.05), y, 0), (-side, 0, 0))

# conduits: pipes along the walls and across the ceiling
for side in (-1, 1):
    for k, z in enumerate((3.2, 3.5, 3.8, 5.4)):
        cylinder(f"conduit{side}{k}", PIPE, (side * (SIDE - 0.25), NEAR, z), (side * (SIDE - 0.25), BACK, z), 0.08 + 0.03 * (k % 2))
for k, y in enumerate((4.5, 7.0, 9.5, 12.0, 14.5)):
    box(f"girder{k}", PIPE, (0, y, CEIL - 0.25), (2 * SIDE, 0.35, 0.5))
    cylinder(f"cable{k}", DARK, (-SIDE, y + 0.6, CEIL - 0.1), (SIDE, y + 1.1, CEIL - 0.9), 0.05)
for x in (-4.0, -2.0, 0.6, 2.4, 4.2):
    box(f"strip{x}", GLOW, (x, BACK - 0.02, 3.4), (0.06, 0.04, 2.0))

# ---- the relay node: a hexagonal column with a glowing core, cabled into the deck ----
NODE = P["node"]
nx, nd, nh, nr = float(NODE["x"]), float(NODE["d"]), float(NODE["height"]), float(NODE["radius"])
node_objs = []
CORE = material("core", "#0c1a0f", rough=0.3, metal=0.1, emission="#4dff7a", strength=10.0)
node_objs.append(cylinder("node_base", PIPE, (nx, nd, 0), (nx, nd, 0.35), nr * 1.25, 6))
node_objs.append(cylinder("node_lower", HULL, (nx, nd, 0.35), (nx, nd, nh * 0.42), nr, 6))
node_objs.append(cylinder("node_core", CORE, (nx, nd, nh * 0.42), (nx, nd, nh * 0.62), nr * 0.72, 6))
node_objs.append(cylinder("node_upper", HULL, (nx, nd, nh * 0.62), (nx, nd, nh * 0.95), nr, 6))
node_objs.append(cylinder("node_cap", PIPE, (nx, nd, nh * 0.95), (nx, nd, nh), nr * 1.15, 6))
for k in range(6):
    a = k * math.pi / 3 + math.pi / 6
    p0 = (nx + math.cos(a) * nr * 0.9, nd + math.sin(a) * nr * 0.9, nh * 0.9)
    p1 = (nx + math.cos(a) * nr * 1.6, nd + math.sin(a) * nr * 1.6, 0.02)
    node_objs.append(cylinder(f"node_cable{k}", DARK, p0, p1, 0.035, 8))
CORE_EM = CORE.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"]
node_light = bpy.data.lights.new("node_light", "POINT")
node_light.energy = 220
node_light.color = (0.35, 1.0, 0.5)
node_light.shadow_soft_size = 0.4
nl = bpy.data.objects.new("node_light", node_light)
nl.location = (nx, nd - nr * 1.6, nh * 0.52)
bpy.context.collection.objects.link(nl)

# ---- light: green from the alcoves and node, a cold fill from above the camera, haze ----
for i, (x, y, z, e) in enumerate(((-3.6, BACK - 0.8, 1.6, 90), (0.0, BACK - 0.8, 1.6, 90), (3.6, BACK - 0.8, 1.6, 90), (-SIDE + 0.8, 10.0, 1.6, 70), (SIDE - 0.8, 8.0, 1.6, 70), (SIDE - 0.8, 12.0, 1.6, 60))):
    ld = bpy.data.lights.new(f"alcove{i}", "POINT")
    ld.energy = e * 1.6
    ld.color = (0.3, 1.0, 0.42)
    ld.shadow_soft_size = 0.6
    lo = bpy.data.objects.new(f"alcove{i}", ld)
    lo.location = (x, y, z)
    bpy.context.collection.objects.link(lo)
fill = bpy.data.lights.new("fill", "AREA")
fill.energy = 260
fill.size = 6
fill.color = (0.75, 0.88, 1.0)
fo = bpy.data.objects.new("fill", fill)
fo.location = (0, 3.0, CEIL - 0.3)
fo.rotation_euler = (math.radians(-35), 0, 0)
bpy.context.collection.objects.link(fo)
world = bpy.data.worlds.new("world")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.01, 0.02, 0.015, 1)
world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.08
haze = world.node_tree.nodes.new("ShaderNodeVolumeScatter")
haze.inputs["Density"].default_value = 0.0045
haze.inputs["Color"].default_value = (0.7, 0.95, 0.8, 1)
world.node_tree.links.new(haze.outputs[0], world.node_tree.nodes["World Output"].inputs["Volume"])
scene.world = world

# ---- the engine's camera ----
cam_data = bpy.data.cameras.new("cam")
cam_data.type = "PERSP"
cam_data.sensor_fit = "HORIZONTAL"
cam_data.sensor_width = 36.0
cam_data.lens = 18.0 / math.tan(math.atan(320.0 / FOCAL_PX))
cam_data.shift_y = -(240.0 - HORIZON) / 640.0
cam_data.clip_start, cam_data.clip_end = 0.1, 100
cam = bpy.data.objects.new("cam", cam_data)
cam.location = (0, 0, CAM_Z)
cam.rotation_euler = (math.pi / 2, 0, 0)
bpy.context.collection.objects.link(cam)
scene.camera = cam

os.makedirs(OUT, exist_ok=True)
scene.render.film_transparent = False
scene.render.filepath = os.path.join(OUT, "plate.png")
bpy.ops.render.render(write_still=True)

# ---- the node's layers: the node alone over a transparent ground, the room held out, lit as in the plate ----
scene.render.film_transparent = True
scene.cycles.samples = max(32, int(P.get("samples", 96)) // 2)
holdout = bpy.data.materials.new("holdout")
holdout.use_nodes = True
hn = holdout.node_tree
for n in list(hn.nodes):
    hn.nodes.remove(n)
ho = hn.nodes.new("ShaderNodeHoldout")
hout = hn.nodes.new("ShaderNodeOutputMaterial")
hn.links.new(ho.outputs[0], hout.inputs["Surface"])
for o in bpy.data.objects:
    if o.type == "MESH" and o not in node_objs:
        o.data.materials.clear()
        o.data.materials.append(holdout)
world.node_tree.links.remove(world.node_tree.nodes["World Output"].inputs["Volume"].links[0])
frames = {}
# 0: on, a slow pulse; 1: overload, flicker and flare; 2: dead, dark
for anim, strengths in ((0, (10, 13, 16, 13)), (1, (25, 4, 40, 2, 30, 1, 12, 0.2)), (2, (0.0,))):
    for f, e in enumerate(strengths):
        CORE_EM.default_value = e
        node_light.energy = 220 * e / 10
        scene.render.filepath = os.path.join(OUT, f"node_{anim}_{f}.png")
        bpy.ops.render.render(write_still=True)
    frames[anim] = len(strengths)

with open(os.path.join(OUT, "done.json"), "w") as fh:
    json.dump({"camera_z": CAM_Z, "node_frames": frames}, fh)
print("borg_chamber: done")
