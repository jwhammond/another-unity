# SPDX-License-Identifier: GPL-3.0-or-later
"""The box room (tools/rooms/src/fixture.ts) as a .blend, for the live render test only.

    blender -b -P box_scene.py -- --out <box.blend> --params <BOX as json>

Builds the room from BOX's numbers, which the test passes as params: each face a flat emission colour, the hatch in
the `doors` collection sliding up by its travel over frames 1 to 25, and the camera object named as BOX's camera. The
world is black and the view transform Standard, so the plate shows BOX's colours as renderBox draws them.

Two params the live test adds to BOX's change how the scene is kept, not what it renders:
- `eyeHidden`: the room's faces are in a collection `room`, hidden in the view layer (the outliner's eye).
- `doorFrame`: the hatch is the child of an empty `frame` in the `doors` collection, which has no action.
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # so `lib` imports under blender -P

import bpy  # noqa: E402

from lib.args import parse_args  # noqa: E402

# How far the hatch stands behind the back wall, metres, so that it slides up behind the wall above the doorway.
HATCH_RECESS = 0.0254
# The hatch opens from frame 1 to this one.
HATCH_LAST_FRAME = 25

ARGS = parse_args()
BOX = ARGS.params


def linear(byte):
    """An sRGB byte as a linear value, so the Standard view transform shows the byte again."""
    c = byte / 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


MATERIALS = {}


def material(colour):
    if colour not in MATERIALS:
        m = bpy.data.materials.new(colour)
        try:
            m.use_nodes = True
        except AttributeError:
            pass
        nt = m.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        emit = nt.nodes.new("ShaderNodeEmission")
        emit.inputs["Color"].default_value = (*(linear(v) for v in BOX["colours"][colour]), 1.0)
        nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])
        MATERIALS[colour] = m
    return MATERIALS[colour]


def quad(name, axis, at, a, b, facing, colour, collection):
    """
    An axis-aligned rectangle at `at` on `axis`, spanning `a` and `b` on the other two axes in order (x, y, z), its
    normal along +axis (facing 1) or −axis (facing −1).
    """
    i, j = [k for k in range(3) if k != axis]
    corners = []
    for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
        p = [0.0, 0.0, 0.0]
        p[axis], p[i], p[j] = at, a[u], b[v]
        corners.append(tuple(p))
    # (in this order the corners face +axis when i × j = +axis, as y × z = x and x × y = z do; x × z = −y doesn't)
    right_handed = axis != 1
    if right_handed != (facing > 0):
        corners.reverse()
    me = bpy.data.meshes.new(name)
    me.from_pydata(corners, [], [(0, 1, 2, 3)])
    me.materials.append(material(colour))
    ob = bpy.data.objects.new(name, me)
    collection.objects.link(ob)
    return ob


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    room, crate, hatch, corridor = BOX["room"], BOX["crate"], BOX["hatch"], BOX["corridor"]
    (x0, x1), (y0, y1), (z0, z1) = room["x"], room["y"], room["z"]
    (hx0, hx1), (hz0, hz1) = hatch["x"], hatch["z"]
    faces = [
        # the room, facing in
        ("floor", 2, z0, room["x"], room["y"], 1, "floor"),
        ("ceiling", 2, z1, room["x"], room["y"], -1, "ceiling"),
        ("left", 0, x0, room["y"], room["z"], 1, "left"),
        ("right", 0, x1, room["y"], room["z"], -1, "right"),
        ("front", 1, y0, room["x"], room["z"], 1, "front"),
        # the back wall round the doorway
        ("back_left", 1, y1, [x0, hx0], room["z"], -1, "back"),
        ("back_right", 1, y1, [hx1, x1], room["z"], -1, "back"),
        ("back_top", 1, y1, hatch["x"], [hz1, z1], -1, "back"),
        # the crate, facing out (it has no bottom)
        ("crate_top", 2, crate["z"][1], crate["x"], crate["y"], 1, "crateTop"),
        ("crate_front", 1, crate["y"][0], crate["x"], crate["z"], -1, "crateFront"),
        ("crate_back", 1, crate["y"][1], crate["x"], crate["z"], 1, "crateFront"),
        ("crate_left", 0, crate["x"][0], crate["y"], crate["z"], -1, "crateSide"),
        ("crate_right", 0, crate["x"][1], crate["y"], crate["z"], 1, "crateSide"),
        # the corridor, facing in
        ("corridor_floor", 2, hz0, hatch["x"], corridor["y"], 1, "corridorFloor"),
        ("corridor_ceiling", 2, hz1, hatch["x"], corridor["y"], -1, "corridorCeiling"),
        ("corridor_left", 0, hx0, corridor["y"], hatch["z"], 1, "corridorWall"),
        ("corridor_right", 0, hx1, corridor["y"], hatch["z"], -1, "corridorWall"),
        ("corridor_end", 1, corridor["y"][1], hatch["x"], hatch["z"], -1, "corridorEnd"),
    ]
    faces_in = scene.collection
    if BOX.get("eyeHidden"):
        faces_in = bpy.data.collections.new("room")
        scene.collection.children.link(faces_in)
        bpy.context.view_layer.layer_collection.children["room"].hide_viewport = True
    for face in faces:
        quad(*face, faces_in)

    doors = bpy.data.collections.new("doors")
    scene.collection.children.link(doors)
    door = quad(hatch["id"], 1, y1 + HATCH_RECESS, hatch["x"], hatch["z"], -1, "hatch", doors)
    if BOX.get("doorFrame"):
        frame = bpy.data.objects.new("frame", None)
        doors.objects.link(frame)
        door.parent = frame
    bpy.context.preferences.edit.keyframe_new_interpolation_type = "LINEAR"
    door.location = (0.0, 0.0, 0.0)
    door.keyframe_insert("location", index=2, frame=1)
    door.location = (0.0, 0.0, hatch["travel"])
    door.keyframe_insert("location", index=2, frame=HATCH_LAST_FRAME)
    door.location = (0.0, 0.0, 0.0)

    cam = BOX["camera"]
    data = bpy.data.cameras.new(cam["name"])
    data.sensor_fit = "VERTICAL"
    data.angle_y = math.radians(cam["yfov"])
    data.clip_start = 0.05
    data.clip_end = 1000.0
    camera = bpy.data.objects.new(cam["name"], data)
    scene.collection.objects.link(camera)
    camera.location = cam["position"]
    # (a camera looks along its −z: turned 90° about x it looks along +y, and less by the pitch, down)
    camera.rotation_euler = (math.radians(90 - cam["pitch"]), 0.0, 0.0)
    scene.camera = camera

    for engine in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
        try:
            scene.render.engine = engine
            break
        except TypeError:
            pass
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    world = bpy.data.worlds.new("black")
    world.color = (0.0, 0.0, 0.0)
    try:
        world.use_nodes = True
    except AttributeError:
        pass
    for node in world.node_tree.nodes:
        if node.type == "BACKGROUND":
            node.inputs["Color"].default_value = (0.0, 0.0, 0.0, 1.0)
    scene.world = world
    scene.frame_start, scene.frame_end = 1, HATCH_LAST_FRAME
    scene.frame_set(1)
    bpy.ops.wm.save_as_mainfile(filepath=ARGS.out)


build()
