# SPDX-License-Identifier: GPL-3.0-or-later
"""A room rendered for a room bundle: `npm run rooms -- render` (tools/rooms/src/render.ts) runs this.

    blender -b -P render_room.py -- --out <work dir> --params <json>

params: {input: "blend" | "bsp", source, camera, size: [w, h], far, doorSteps, floorHeight?, grid: {step, columns, rows}}.
A .blend's source is the scene file, and camera names its camera object. A .bsp's source is the scene.json that
tools/rooms/src/bspScene.ts wrote (beside its geometry.bin and lightmaps), whose camera this renders from.

Writes the raw render into the work directory, as render.ts lays it out: camera.json, plate.png (every door shut),
depth.u16 (every door open), floor.json, doors/<id>/<k>.png, and warnings.json where the render leaves something out.
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # so `lib` imports under blender -P

import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402

from lib.args import parse_args  # noqa: E402

# A camera may be rolled this much (degrees) and still be taken as level across.
MAX_ROLL = 0.5
# A face is floor when its normal's z is above this.
FLOOR_NORMAL_Z = 0.7
# A floor cell's floor-plane point is looked for this far above it, and down this far.
FLOOR_PROBE_ABOVE = 0.3
FLOOR_PROBE_DOWN = 0.6
# How far (metres) the floor found under a cell may be from the floor's height.
FLOOR_HEIGHT_TOLERANCE = 0.1
# How short of the floor point the line of sight stops, so that the floor itself doesn't block it.
SIGHT_MARGIN = 0.01
# A map's anti-aliasing samples.
TAA_SAMPLES = 16
# Where a map's camera starts seeing, metres.
CLIP_START = 0.05


class RenderError(Exception):
    """A scene this can't render, said in words for the author."""


def say(line):
    """A line for the user (render.ts passes lines with this prefix on)."""
    print(f"render_room: {line}", flush=True)


# What the render leaves out, each with why: written to warnings.json, which the build passes on as warnings.
NOTES = []


def note(line):
    """Something the render leaves out, for the bundle's warnings."""
    NOTES.append(line)


ARGS = parse_args()
P = ARGS.params
WORK = ARGS.out
WIDTH, HEIGHT = (int(v) for v in P["size"])
FAR = float(P["far"])
STEPS = int(P["doorSteps"])
GRID = P["grid"]
NAME = P["camera"]


# ---- the scene ----

def set_eevee(scene):
    for engine in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
        try:
            scene.render.engine = engine
            return
        except TypeError:
            pass
    raise RenderError("this Blender has no EEVEE")


def flat_world(name, rgb):
    """A world of one flat colour."""
    w = bpy.data.worlds.new(name)
    try:
        w.use_nodes = True
    except AttributeError:
        pass
    nt = w.node_tree
    bg = next((n for n in nt.nodes if n.type == "BACKGROUND"), None)
    if bg is None:
        nt.nodes.clear()
        bg = nt.nodes.new("ShaderNodeBackground")
        out = nt.nodes.new("ShaderNodeOutputWorld")
        nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    bg.inputs["Color"].default_value = (*rgb, 1.0)
    bg.inputs["Strength"].default_value = 1.0
    w.color = rgb
    return w


def new_material(name):
    m = bpy.data.materials.new(name)
    try:
        m.use_nodes = True
    except AttributeError:
        pass
    m.node_tree.nodes.clear()
    return m


def set_blended(m):
    for attr, value in (("surface_render_method", "BLENDED"), ("blend_method", "BLEND")):
        try:
            setattr(m, attr, value)
        except (AttributeError, TypeError):
            pass


def set_clipped(m):
    """An alpha-tested material: legacy EEVEE needs its blend method to say so (EEVEE Next dithers it as it is)."""
    try:
        m.blend_method = "CLIP"
    except (AttributeError, TypeError):
        pass


def is_blended(m):
    return getattr(m, "surface_render_method", "") == "BLENDED" or getattr(m, "blend_method", "") == "BLEND"


class MapDoor:
    """A map's door: its models' objects, each model moved by its own move times how far open the door is."""

    def __init__(self, door_id, parts):
        self.id = door_id
        self.parts = parts  # [(objects, move)]

    def set_open(self, t):
        for objects, move in self.parts:
            for ob in objects:
                ob.location = Vector(move) * t


def build_map(scene, path):
    """The map from bspScene.ts's files: meshes, emission materials, the camera and the doors."""
    with open(path) as f:
        data = json.load(f)
    root = os.path.dirname(path)
    with open(os.path.join(root, "geometry.bin"), "rb") as f:
        geometry = f.read()

    def buffer(name, dtype, width):
        offset, count = data["buffers"][name]
        return np.frombuffer(geometry, dtype=dtype, count=count, offset=offset).reshape(-1, width)

    positions = buffer("position", "<f4", 3)
    uvs = buffer("uv", "<f4", 2)
    lightmap_uvs = buffer("lightmapUv", "<f4", 2)
    colours = buffer("colour", "<f4", 4)
    indexes = buffer("index", "<u4", 3)

    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    set_eevee(scene)
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.world = flat_world("black", (0.0, 0.0, 0.0))
    try:
        scene.eevee.taa_render_samples = TAA_SAMPLES
    except AttributeError:
        pass

    # (written to PNG files by bspScene.ts: a picture made in memory doesn't reach the renderer in background mode)
    lightmaps = []
    for rel in data["lightmaps"]:
        im = bpy.data.images.load(os.path.join(root, rel))
        im.colorspace_settings.name = "sRGB"
        lightmaps.append(im)
    materials = [map_material(k, info, lightmaps, float(data["overbright"])) for k, info in enumerate(data["materials"])]

    by_model = {}
    for k, mesh in enumerate(data["meshes"]):
        info = data["materials"][mesh["material"]]
        v0, vn = mesh["vertexOffset"], mesh["vertexCount"]
        i0, i_n = mesh["indexOffset"], mesh["indexCount"]
        triangles = indexes[i0 // 3:(i0 + i_n) // 3]
        me = bpy.data.meshes.new(f"model{mesh['model']}_{k}")
        me.vertices.add(vn)
        me.vertices.foreach_set("co", np.ascontiguousarray(positions[v0:v0 + vn]).ravel())
        me.loops.add(len(triangles) * 3)
        me.loops.foreach_set("vertex_index", triangles.astype(np.int32).ravel())
        me.polygons.add(len(triangles))
        me.polygons.foreach_set("loop_start", np.arange(0, len(triangles) * 3, 3, dtype=np.int32))
        try:
            me.polygons.foreach_set("loop_total", np.full(len(triangles), 3, dtype=np.int32))
        except (AttributeError, TypeError, RuntimeError):
            pass  # (read-only in newer Blenders, which take it from loop_start)
        me.update(calc_edges=True)
        me.validate(clean_customdata=False)
        if not me.polygons:
            bpy.data.meshes.remove(me)
            continue
        corner = np.empty(len(me.loops), dtype=np.int32)
        me.loops.foreach_get("vertex_index", corner)
        for layer_name, values in (("UV", uvs), ("LM", lightmap_uvs)):
            layer = me.uv_layers.new(name=layer_name)
            layer.data.foreach_set("uv", np.ascontiguousarray(values[v0:v0 + vn][corner]).ravel())
        col = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
        col.data.foreach_set("color", srgb_to_linear(colours[v0:v0 + vn]).ravel())
        me.materials.append(materials[mesh["material"]])
        ob = bpy.data.objects.new(me.name, me)
        ob["mode"] = info["mode"]
        scene.collection.objects.link(ob)
        by_model.setdefault(mesh["model"], []).append(ob)

    cam = data["camera"]
    camera_data = bpy.data.cameras.new(cam["name"])
    camera_data.sensor_fit = "VERTICAL"
    camera_data.angle_y = math.radians(cam["yfov"])
    camera_data.clip_start = CLIP_START
    camera_data.clip_end = max(1000.0, 2 * FAR)
    camera = bpy.data.objects.new(cam["name"], camera_data)
    scene.collection.objects.link(camera)
    yaw, pitch = math.radians(cam["yaw"]), math.radians(cam["pitch"])
    forward = Vector((math.cos(yaw) * math.cos(pitch), math.sin(yaw) * math.cos(pitch), -math.sin(pitch)))
    camera.location = Vector(cam["position"])
    camera.rotation_euler = forward.to_track_quat("-Z", "Y").to_euler()

    doors = [MapDoor(d["id"], [(by_model.get(m, []), move) for m, move in zip(d["models"], d["moves"])]) for d in data["doors"]]
    hidden = [ob for ob in scene.objects if ob.get("mode") in ("blend", "add")]
    return camera, doors, hidden


def srgb_to_linear(rgba):
    """Colours as the map stores them (sRGB, 0..1) made linear, as Blender makes an sRGB picture's; alpha is kept."""
    out = np.array(rgba, dtype=np.float32)
    c = out[:, :3]
    out[:, :3] = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return out


def map_material(k, info, lightmaps, overbright):
    """
    A map's material as emission, lit as the game lights it: the picture times its light (its lightmap, or its vertex
    colours when it has none) times overbright, then its glows added. An added material is unlit, whatever it says.
    Pictures, lightmaps and vertex colours are all sRGB, made linear before they are multiplied.
    """
    m = new_material(f"material{k}")
    nt = m.node_tree
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    uv = nt.nodes.new("ShaderNodeUVMap")
    uv.uv_map = "UV"

    def picture(path):
        im = bpy.data.images.load(path, check_existing=True)
        im.colorspace_settings.name = "sRGB"
        im.alpha_mode = "CHANNEL_PACKED"
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = im
        nt.links.new(uv.outputs["UV"], node.inputs["Vector"])
        return node

    def vector_math(operation, a, b=None, scale=None):
        node = nt.nodes.new("ShaderNodeVectorMath")
        node.operation = operation
        nt.links.new(a, node.inputs[0])
        if b is not None:
            nt.links.new(b, node.inputs[1])
        if scale is not None:
            node.inputs["Scale"].default_value = scale
        return node.outputs["Vector"]

    base = picture(info["base"])
    colour = base.outputs["Color"]
    mode = info["mode"]
    if mode != "add" and info["lit"]:
        if info["lightmap"] is not None:
            lm = nt.nodes.new("ShaderNodeTexImage")
            lm.image = lightmaps[info["lightmap"]]
            lm.interpolation = "Linear"
            lm.extension = "EXTEND"
            lm_uv = nt.nodes.new("ShaderNodeUVMap")
            lm_uv.uv_map = "LM"
            nt.links.new(lm_uv.outputs["UV"], lm.inputs["Vector"])
            light = lm.outputs["Color"]
        else:
            vertex = nt.nodes.new("ShaderNodeVertexColor")
            vertex.layer_name = "Col"
            light = vertex.outputs["Color"]
        colour = vector_math("SCALE", vector_math("MULTIPLY", colour, light), scale=overbright)
    for glow in info["glows"]:
        colour = vector_math("ADD", colour, picture(glow).outputs["Color"])

    emit = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(colour, emit.inputs["Color"])
    emit.inputs["Strength"].default_value = 1.0
    surface = emit.outputs["Emission"]
    if mode != "opaque":
        clear = nt.nodes.new("ShaderNodeBsdfTransparent")
        if mode == "add":
            add = nt.nodes.new("ShaderNodeAddShader")
            nt.links.new(clear.outputs["BSDF"], add.inputs[0])
            nt.links.new(surface, add.inputs[1])
            surface = add.outputs["Shader"]
        else:
            mix = nt.nodes.new("ShaderNodeMixShader")
            alpha = base.outputs["Alpha"]
            if mode == "clip":
                above = nt.nodes.new("ShaderNodeMath")
                above.operation = "GREATER_THAN"
                above.inputs[1].default_value = 0.5
                nt.links.new(alpha, above.inputs[0])
                alpha = above.outputs["Value"]
            nt.links.new(alpha, mix.inputs["Fac"])
            nt.links.new(clear.outputs["BSDF"], mix.inputs[1])
            nt.links.new(surface, mix.inputs[2])
            surface = mix.outputs["Shader"]
        if mode in ("blend", "add"):
            set_blended(m)
        else:
            set_clipped(m)
    nt.links.new(surface, out.inputs["Surface"])
    return m


class SceneDoor:
    """A .blend's door: an object in the `doors` collection, opened by its action from its first frame to its last."""

    def __init__(self, ob, door_id):
        self.ob = ob
        self.id = door_id
        ad = ob.animation_data
        self.action = ad.action
        self.slot = getattr(ad, "action_slot", None)
        self.start, self.end = (float(v) for v in self.action.frame_range)

    def detach(self):
        self.ob.animation_data.action = None

    def attach(self):
        ad = self.ob.animation_data
        ad.action = self.action
        if self.slot is not None:
            try:
                ad.action_slot = self.slot
            except (AttributeError, TypeError):
                pass

    def frame(self, t):
        return self.start + (self.end - self.start) * t


def door_id(name):
    """An object's name as a bundle's door id: lower case, a-z 0-9 and '_', starting with a letter."""
    s = "".join(ch if ch in "abcdefghijklmnopqrstuvwxyz0123456789_" else "_" for ch in name.lower())
    return s if s[:1].isalpha() else f"door_{s}"


def ancestors(ob):
    """The object's parent, its parent's parent, and so on."""
    parent = ob.parent
    while parent is not None:
        yield parent
        parent = parent.parent


def open_scene(path):
    """The .blend: its camera named NAME, its doors, and its see-through objects (left out of the depth)."""
    bpy.ops.wm.open_mainfile(filepath=path)
    scene = bpy.context.scene
    camera = scene.objects.get(NAME)
    if camera is None or camera.type != "CAMERA":
        names = sorted(ob.name for ob in scene.objects if ob.type == "CAMERA")
        raise RenderError(f"no camera named {NAME} in {os.path.basename(path)} (cameras: {', '.join(names) or 'none'})")
    data = camera.data
    if data.type != "PERSP":
        kind = {"ORTHO": "orthographic", "PANO": "panoramic"}.get(data.type, data.type.lower())
        raise RenderError(f"camera {NAME} is {kind}: render from a perspective camera, as a scene's is")
    if abs(data.shift_x) > 1e-6 or abs(data.shift_y) > 1e-6:
        raise RenderError(f"camera {NAME} has a lens shift ({data.shift_x:g}, {data.shift_y:g}): the plate's middle must be on the camera's axis")

    doors = []
    collection = bpy.data.collections.get("doors")
    members = set(collection.objects) if collection else set()

    def opens(ob):
        """Whether the object is a door that opens: in the collection, with an action."""
        return ob in members and ob.animation_data is not None and ob.animation_data.action is not None

    for ob in sorted(members, key=lambda o: o.name):
        if any(opens(parent) for parent in ancestors(ob)):
            continue  # (a child of another door in the collection: it moves with it)
        if not opens(ob):
            note(f"door {ob.name} has no action to open it: left out")
            continue
        doors.append(SceneDoor(ob, door_id(ob.name)))
    ids = [d.id for d in doors]
    twice = sorted(set(i for i in ids if ids.count(i) > 1))
    if twice:
        raise RenderError(f"two doors in the doors collection both make the door id {twice[0]}: rename one")
    hidden = [ob for ob in scene.objects if ob.type == "MESH" and any(s.material and is_blended(s.material) for s in ob.material_slots)]
    return scene, camera, doors, hidden


# ---- what is rendered ----

def camera_axes(camera):
    rotation = camera.matrix_world.to_3x3().normalized()
    return rotation.col[0].copy(), rotation.col[1].copy(), rotation.col[2].copy()


def check_level(right, up):
    roll = math.degrees(math.atan2(right.z, up.z))
    if abs(roll) > MAX_ROLL:
        raise RenderError(f"camera {NAME} is rolled ({roll:.1f}°): render from a camera with no roll")


def vertical_fov(scene, camera):
    """The camera's vertical field of view at the plate's size, degrees."""
    frame = camera.data.view_frame(scene=scene)
    top = max(v.y for v in frame)
    return math.degrees(2 * math.atan2(top, -frame[0].z))


def pixel_ray(camera_json, x, y):
    """bundle.ts's pixelRay: the world direction through plate point (x, y), its component along −back 1."""
    w, h = camera_json["size"]
    f = h / 2 / math.tan(math.radians(camera_json["yfov"]) / 2)
    u, v = (x - w / 2) / f, (y - h / 2) / f
    right, up, back = (Vector(camera_json[k]) for k in ("right", "up", "back"))
    return -back + u * right - v * up


def ray_cast(scene, origin, direction, distance):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    hit, location, normal, _index, _ob, _matrix = scene.ray_cast(depsgraph, origin, direction, distance=distance)
    return (location, normal) if hit else None


def floor_height(scene, position):
    """The first floor straight down from the camera."""
    origin = Vector(position)
    down = Vector((0.0, 0.0, -1.0))
    for _ in range(256):
        found = ray_cast(scene, origin, down, 1e5)
        if found is None:
            break
        location, normal = found
        if normal.z > FLOOR_NORMAL_Z:
            return location.z
        origin = location + down * 1e-4
    raise RenderError(f"no floor below camera {NAME}: give the floor's height with --floor-height")


class RenderVisibility:
    """
    The viewport shows what the render shows while this is open: scene.ray_cast sees what the viewport shows, so each
    object's and collection's viewport switch, and each object's and collection's eye in the view layer, is set to its
    render switch, and all are set back after. A collection excluded from the view layer stays excluded: the render
    leaves it out too.
    """

    def __init__(self, scene):
        self.objects = list(scene.objects)
        self.items = self.objects + list(bpy.data.collections)
        self.layers = list(layer_collections(bpy.context.view_layer.layer_collection))

    def __enter__(self):
        self.saved = [(item, item.hide_viewport) for item in self.items + self.layers]
        self.eyes = [(ob, eye(ob)) for ob in self.objects]
        for item in self.items:
            item.hide_viewport = item.hide_render
        for layer in self.layers:
            layer.hide_viewport = layer.collection.hide_render
        for ob in self.objects:
            set_eye(ob, ob.hide_render)
        bpy.context.view_layer.update()

    def __exit__(self, *_):
        for item, hidden in self.saved:
            item.hide_viewport = hidden
        for ob, hidden in self.eyes:
            set_eye(ob, hidden)
        bpy.context.view_layer.update()


def layer_collections(root):
    """The view layer's collections under `root` (the scene's own, which has no eye, left out), at every depth."""
    for child in root.children:
        yield child
        yield from layer_collections(child)


def eye(ob):
    """Whether the object is hidden in the view layer (the outliner's eye); False for one not in the view layer."""
    try:
        return ob.hide_get()
    except RuntimeError:
        return False


def set_eye(ob, hidden):
    """Hides or shows the object in the view layer (the outliner's eye); one not in the view layer is left as it is."""
    try:
        ob.hide_set(hidden)
    except RuntimeError:
        pass


def floor_grid(scene, camera_json, height):
    """
    floor.json's cells: a cell is under (1) where its centre ray meets the floor's plane over a floor face near that
    height, and the camera's line of sight to that floor is clear (no geometry, a shut door or a crate, in the way).
    """
    step, columns, rows = GRID["step"], int(GRID["columns"]), int(GRID["rows"])
    position = Vector(camera_json["position"])
    down = Vector((0.0, 0.0, -1.0))
    cells = []
    for r in range(rows):
        for c in range(columns):
            ray = pixel_ray(camera_json, (c + 0.5) * step, (r + 0.5) * step)
            cell = "0"
            if ray.z < 0:
                point = position + ray * ((height - position.z) / ray.z)
                found = ray_cast(scene, point + Vector((0.0, 0.0, FLOOR_PROBE_ABOVE)), down, FLOOR_PROBE_DOWN)
                if found and found[1].z > FLOOR_NORMAL_Z and abs(found[0].z - height) < FLOOR_HEIGHT_TOLERANCE:
                    floor = found[0]
                    sight = floor - position
                    if ray_cast(scene, position, sight.normalized(), sight.length - SIGHT_MARGIN) is None:
                        cell = "1"
            cells.append(cell)
    return {"height": height, "step": step, "columns": columns, "rows": rows, "under": "".join(cells)}


def render_png(scene, path):
    """The camera's view as an 8-bit RGB PNG."""
    settings = scene.render.image_settings
    settings.file_format = "PNG"
    settings.color_mode = "RGB"
    settings.color_depth = "8"
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def render_depth(scene, hidden, path):
    """
    depth.u16: every material swapped for one that shows its camera depth / FAR, see-through surfaces hidden, a white
    world, rendered by EEVEE to a float EXR with no filter, then written as little-endian uint16, rows from the top.
    """
    m = new_material("depth")
    nt = m.node_tree
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    camera_data = nt.nodes.new("ShaderNodeCameraData")
    divide = nt.nodes.new("ShaderNodeMath")
    divide.operation = "DIVIDE"
    divide.inputs[1].default_value = FAR
    nt.links.new(camera_data.outputs["View Z Depth"], divide.inputs[0])
    nt.links.new(divide.outputs["Value"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])

    set_eevee(scene)
    try:
        scene.eevee.taa_render_samples = 1  # (one sample at each pixel's centre: no depths blended at an edge)
    except AttributeError:
        pass
    # (no effect a scene's own render may use may touch the depth: depth of field, Freestyle lines, legacy EEVEE's bloom
    # and motion blur, or another view layer without the override)
    scene.camera.data.dof.use_dof = False
    scene.render.use_freestyle = False
    for attr in ("use_bloom", "use_motion_blur"):
        if hasattr(scene.eevee, attr):
            setattr(scene.eevee, attr, False)
    scene.render.use_single_layer = True
    bpy.context.view_layer.material_override = m
    for ob in hidden:
        ob.hide_render = True
    for ob in scene.objects:
        if ob.type == "VOLUME":
            ob.hide_render = True
    scene.world = flat_world("white", (1.0, 1.0, 1.0))
    transforms = [i.identifier for i in scene.view_settings.bl_rna.properties["view_transform"].enum_items]
    scene.view_settings.view_transform = "Raw" if "Raw" in transforms else "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0
    scene.render.filter_size = 0.0
    scene.render.film_transparent = False
    scene.render.use_motion_blur = False
    scene.render.use_compositing = False
    scene.render.use_sequencer = False

    exr = os.path.join(WORK, "depth.exr")
    settings = scene.render.image_settings
    settings.file_format = "OPEN_EXR"
    settings.color_mode = "RGB"
    settings.color_depth = "32"
    scene.render.filepath = exr
    bpy.ops.render.render(write_still=True)

    im = bpy.data.images.load(exr)
    im.colorspace_settings.is_data = True
    if tuple(im.size) != (WIDTH, HEIGHT):
        raise RenderError(f"the depth came out {im.size[0]}×{im.size[1]}, not {WIDTH}×{HEIGHT}")
    channels = im.channels
    pixels = np.empty(WIDTH * HEIGHT * channels, dtype=np.float32)
    im.pixels.foreach_get(pixels)
    # (Blender's rows run from the bottom)
    fraction = np.nan_to_num(pixels.reshape(HEIGHT, WIDTH, channels)[::-1, :, 0], nan=1.0)
    np.rint(np.clip(fraction, 0.0, 1.0) * 65535).astype("<u2").tofile(path)
    bpy.data.images.remove(im)
    os.remove(exr)


def main():
    if P["input"] == "bsp":
        scene = bpy.context.scene
        camera, doors, hidden = build_map(scene, P["source"])
    else:
        scene, camera, doors, hidden = open_scene(P["source"])
    scene.camera = camera
    scene.render.resolution_x, scene.render.resolution_y = WIDTH, HEIGHT
    scene.render.resolution_percentage = 100
    scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1.0
    scene.render.use_border = False

    def all_shut():
        """Every door shut: a map's moved back, a scene's actions all set again and the scene at its first frame."""
        for d in doors:
            if P["input"] == "bsp":
                d.set_open(0.0)
            else:
                d.attach()
        scene.frame_set(scene.frame_start)
        bpy.context.view_layer.update()

    def pose(door, t):
        """
        The door `t` of its way open. A scene's door is posed by its action at that frame, with every other door's action
        unset, so they stay where the first frame put them (until all_shut sets them again).
        """
        if P["input"] == "bsp":
            door.set_open(t)
        else:
            door.attach()
            for d in doors:
                if d is not door:
                    d.detach()
            f = door.frame(t)
            scene.frame_set(int(math.floor(f)), subframe=f - math.floor(f))
        bpy.context.view_layer.update()

    def open_door(door, t):
        """The door `t` of the way open, every other door shut."""
        all_shut()
        pose(door, t)

    def all_open():
        """Every door fully open (a scene's actions left unset, each door where its last frame put it)."""
        all_shut()
        for d in doors:
            pose(d, 1.0)
            if P["input"] != "bsp":
                d.detach()

    all_shut()
    right, up, back = camera_axes(camera)
    check_level(right, up)
    camera_json = {
        "position": list(camera.matrix_world.translation),
        "right": list(right),
        "up": list(up),
        "back": list(back),
        "yfov": vertical_fov(scene, camera),
        "size": [WIDTH, HEIGHT],
        "depth": {"far": FAR},
    }
    with open(os.path.join(WORK, "camera.json"), "w") as f:
        json.dump(camera_json, f, indent=1)
    if NOTES:
        with open(os.path.join(WORK, "warnings.json"), "w") as f:
            json.dump(NOTES, f, indent=1)

    with RenderVisibility(scene):
        height = float(P["floorHeight"]) if P.get("floorHeight") is not None else floor_height(scene, camera_json["position"])
        say(f"floor at {height:.3f} m")
        grid = floor_grid(scene, camera_json, height)
    with open(os.path.join(WORK, "floor.json"), "w") as f:
        json.dump(grid, f)

    say("plate")
    render_png(scene, os.path.join(WORK, "plate.png"))
    for door in doors:
        os.makedirs(os.path.join(WORK, "doors", door.id), exist_ok=True)
        for k in range(1, STEPS + 1):
            say(f"door {door.id}: frame {k} of {STEPS}")
            open_door(door, k / STEPS)
            render_png(scene, os.path.join(WORK, "doors", door.id, f"{k}.png"))

    say("depth")
    all_open()
    render_depth(scene, hidden, os.path.join(WORK, "depth.u16"))


try:
    main()
except RenderError as e:
    # (the author's words alone on stderr, which runBlender's error shows, not a traceback)
    print(f"render_room: {e}", file=sys.stderr, flush=True)
    sys.exit(1)
