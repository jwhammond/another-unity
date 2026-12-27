# SPDX-License-Identifier: GPL-3.0-or-later
"""A crew member's card frames (tools/characters): a MakeHuman body, posed frame by frame and rendered from the game's view, one PNG
per frame.

Needs Blender's MPFB extension and MakeHuman's CC0 system assets (art/characters/README.md says how to install them). The script
runs without --factory-startup, so the extension loads; it clears the scene itself.

Input (--params, from tools/characters/src/render.ts):
  character: the character's look (art/characters/*.yaml, as tools/characters/src/spec.ts reads it): its `human` block is MakeHuman's
             phenotype, skin, hair and eyebrows; its `uniform` block is the outfit's style and colours
  render: {cell: [w, h], viewHeight: metres the cell's height spans, feet: the feet's row as a fraction of the cell from the top,
           pitch: degrees the camera looks down, pixel: how many times smaller than the cell to draw, samples: Cycles' samples}
  jobs: [{anim, action: walk | stand | idle | talk | fire | ..., clock: 0-11 (0 up the screen, 3 right, 6 toward the camera), frames}]
  motion (optional): {dir: where the BVH clips are, walk | idle | talk: {clip, start, length}} (art/blender/character/motion.yaml): the walk,
          stand, idle and talk are then an actor's motion capture (lib/mocap.py), and the other actions are hand-made turns on top of
          the actor's stand; without it every pose is hand-made. A shot figure's collapse (fall, down) is always hand-made (FALL_BACK, FALL_FRONT)
The character's `look` (lit, toon, comic or afu) picks LOOK's drawing: toon and comic render with EEVEE, in flat bands with an ink
outline; afu is lit as A Final Unity's crew are, soft from the front and above, matte (tools/characters finishes its pixels).
Environment (optional): FIGURE_LOOK, a JSON object overriding LOOK's numbers (the materials and the lights), for trial renders
Output: <out>/<anim>_<frame>.png for every job's frames (transparent), and <out>/done.json when all are written ({frames, muzzles,
        walkStride: the metres a walk loop covers}).

The uniform is in the style of the Starfleet of Voyager's day (the `duty` jumpsuit or the away team's `hazard` suit), made here:
MakeHuman's long-sleeved top and trousers recoloured zone by zone, with a combadge, rank pips or shoulder pads and a belt buckle added
as small pieces of the project's own.
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # art/blender, so `lib` imports under blender -P

import bpy  # noqa: E402
import bmesh  # noqa: E402
from mathutils import Euler, Matrix, Vector  # noqa: E402
from lib.args import parse_args  # noqa: E402

try:
    from bl_ext.user_default.mpfb.services import HumanService  # noqa: E402
except ImportError:
    sys.exit("figure.py: Blender's MPFB extension is not installed or not enabled (art/characters/README.md)")

args = parse_args()
P = args.params
C = P["character"]
R = P["render"]
OUT = args.out
HUMAN = C.get("human", {})


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgba(hex_colour):
    h = hex_colour.lstrip("#")
    return tuple(srgb_to_linear(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)) + (1.0,)


# (the look's numbers in one place; FIGURE_LOOK, a JSON object in the environment, overrides them for a trial render)
LOOK = {"sheen": 0.05, "cloth_spec": 0.08, "rough_duty": 0.95, "rough_hazard": 0.92, "folds": 0.5, "sss": 0.15, "sss_scale": 0.01,
        "key": 5.0, "key_angle": 4, "fill": 0.5, "rim": 1.5, "bounce": 0.25, "world": 0.35,
        "key_rot": [50, 0, -55], "fill_rot": [70, 0, 55], "fill_angle": 45, "fill_colour": [0.82, 0.88, 1.0], "pad_rough": 0.58, "pad_sheen": 0.3,
        "pad_sink": 0.015, "pad_height": 0.019, "look": "AgX - Medium High Contrast", "exposure": 0.35,
        # (the drawing: "lit", as photographed; "toon", flat bands of light and shadow with an ink outline)
        "style": "lit", "bands": [0.42, 0.72, 1.0], "steps": [0.0, 0.4, 1.2], "ink": 0.0045, "ink_colour": "#141018"}
# (a character's `look`: as photographed, or drawn: toon's three flat tones and a thin ink line, comic's two and a heavy one)
# (afu: A Final Unity's pre-rendered crew, a soft key from the front and above, a broad neutral fill, no rim, matte cloth, a flatter curve)
LOOKS = {"lit": {}, "toon": {"style": "toon"}, "comic": {"style": "toon", "bands": [0.5, 1.0], "steps": [0.0, 0.55], "ink": 0.008},
         "afu": {"key": 3.4, "key_angle": 25, "key_rot": [38, 0, -22], "fill": 1.4, "fill_rot": [75, 0, 35], "fill_angle": 60,
                 "fill_colour": [1.0, 1.0, 1.0], "rim": 0.0, "bounce": 0.12, "world": 0.5, "sheen": 0.0, "cloth_spec": 0.0,
                 "rough_duty": 1.0, "rough_hazard": 1.0, "pad_sheen": 0.0}}
LOOK.update(LOOKS[C.get("look", "lit")])
LOOK.update(json.loads(os.environ.get("FIGURE_LOOK", "{}")))


def cloth(bsdf, weight=None):
    """A woven surface's soft glow at grazing angles (Cycles' microfibre sheen), rather than a plastic's highlight."""
    if "Sheen Weight" in bsdf.inputs:
        bsdf.inputs["Sheen Weight"].default_value = LOOK["sheen"] if weight is None else weight
        bsdf.inputs["Sheen Roughness"].default_value = 0.3


def mat(name, hex_colour, rough=0.85, grain=0.45, sheen=0.25):
    """A matte material in the colour, with a fine grain through it (the weave of the cloth at the sprite's pixels)."""
    m = bpy.data.materials.new(name)
    m.diffuse_color = rgba(hex_colour)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = rough
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = sheen
    if rough >= 0.6:
        cloth(bsdf)
    base = rgba(hex_colour)
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 160.0
    noise.inputs["Detail"].default_value = 1.0
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs[6].default_value = tuple(c * (1 - grain) for c in base[:3]) + (1.0,)
    mix.inputs[7].default_value = tuple(min(1.0, c * (1 + grain * 0.5)) for c in base[:3]) + (1.0,)
    nt.links.new(noise.outputs["Fac"], mix.inputs[0])
    nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    return m


# ---- the scene ----
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = int(R.get("samples", 48))
scene.cycles.use_denoising = False
scene.cycles.pixel_filter_type = "BLACKMAN_HARRIS"
scene.cycles.filter_width = 1.0
scene.cycles.max_bounces = 4
scene.render.film_transparent = True
PIXEL = int(R.get("pixel", 1))
scene.render.resolution_x, scene.render.resolution_y = R["cell"][0] // PIXEL, R["cell"][1] // PIXEL
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
# (a filmic tone curve, which rolls highlights off as film does, not the plain sRGB clip that makes cloth look like plastic)
scene.view_settings.view_transform = R.get("view", "AgX")
if scene.view_settings.view_transform == "AgX":
    scene.view_settings.look = R.get("look", LOOK["look"])
scene.view_settings.exposure = float(R.get("exposure", LOOK["exposure"]))
world = bpy.data.worlds.new("world")
world.use_nodes = True
# (the ambient: a cool sky above, a dim warm floor below, by the direction a ray leaves in)
wn, wl = world.node_tree.nodes, world.node_tree.links
bg = wn["Background"]
coord = wn.new("ShaderNodeTexCoord")
sep = wn.new("ShaderNodeSeparateXYZ")
wl.new(coord.outputs["Generated"], sep.inputs[0])
ramp = wn.new("ShaderNodeValToRGB")
ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[1].position = 0.35, 0.65
ramp.color_ramp.elements[0].color = (0.16, 0.14, 0.12, 1)
ramp.color_ramp.elements[1].color = (0.46, 0.5, 0.56, 1)
half = wn.new("ShaderNodeMapRange")
half.inputs["From Min"].default_value, half.inputs["From Max"].default_value = -1.0, 1.0
wl.new(sep.outputs["Z"], half.inputs["Value"])
wl.new(half.outputs["Result"], ramp.inputs["Fac"])
wl.new(ramp.outputs["Color"], bg.inputs["Color"])
bg.inputs["Strength"].default_value = LOOK["world"]
scene.world = world
# (lit as a pre-rendered adventure sprite is: a broad key high on the left, a cool fill on the right, a rim from behind, and the floor's
# warm bounce from below)
for name, energy, rot, colour, spread in (("key", LOOK["key"], LOOK["key_rot"], (1.0, 0.96, 0.9), LOOK["key_angle"]),
                                          ("fill", LOOK["fill"], LOOK["fill_rot"], tuple(LOOK["fill_colour"]), LOOK["fill_angle"]),
                                          ("rim", LOOK["rim"], (100, 0, 160), (1, 1, 1), 15),
                                          ("bounce", LOOK["bounce"], (165, 0, -20), (1.0, 0.88, 0.75), 60)):
    ld = bpy.data.lights.new(name, "SUN")
    ld.energy = energy
    ld.color = colour
    ld.angle = math.radians(spread)
    lo = bpy.data.objects.new(name, ld)
    lo.rotation_euler = tuple(math.radians(a) for a in rot)
    bpy.context.collection.objects.link(lo)

# ---- the human ----
info = HumanService._create_default_human_info_dict()
ph = info["phenotype"]
for k in ("gender", "age", "muscle", "weight", "proportions", "height", "cupsize", "firmness"):
    if k in HUMAN:
        ph[k] = float(HUMAN[k])
if "race" in HUMAN:
    ph["race"] = {k: float(v) for k, v in HUMAN["race"].items()}
crest = C.get("crest")
# (a crest or a drone: the whole skin is one flat colour, no eyebrows)
PALE = bool(crest) or C["uniform"].get("style") == "borg"
hair = HUMAN.get("hair", "none")
info.update({
    "rig": "game_engine",
    "eyes": "high-poly/high-poly.mhclo",
    "eyebrows": "" if PALE else f"{HUMAN.get('eyebrows', 'eyebrow001')}/{HUMAN.get('eyebrows', 'eyebrow001')}.mhclo",
    "eyelashes": "eyelashes01/eyelashes01.mhclo",
    "hair": "" if hair == "none" else f"{hair}/{hair}.mhclo",
    "clothes": ["male_casualsuit02/male_casualsuit02.mhclo", "shoes03/shoes03.mhclo"],
    "skin_mhmat": "" if PALE else f"{HUMAN.get('skin', 'young_caucasian_male')}/{HUMAN.get('skin', 'young_caucasian_male')}.mhmat",
    "skin_material_type": "NONE" if PALE else "ENHANCED",
})
settings = HumanService.get_default_deserialization_settings()
body = HumanService.deserialize_from_dict(info, settings)
rig = next(o for o in bpy.data.objects if o.type == "ARMATURE")
bones = rig.data.bones


def skin_sss(bsdf, weight=None):
    """Light under the skin: red scatters furthest (the soft, warm edge of real skin's shadows, not a plastic's)."""
    bsdf.inputs["Subsurface Weight"].default_value = LOOK["sss"] if weight is None else weight
    bsdf.inputs["Subsurface Radius"].default_value = (1.0, 0.35, 0.2)
    bsdf.inputs["Subsurface Scale"].default_value = LOOK["sss_scale"]
    bsdf.inputs["Specular IOR Level"].default_value = 0.4


# (MakeHuman's skin: scattering on, and no clear coat, which shines like wax)
for m_ in [s_.material for s_ in body.material_slots if s_.material]:
    for n_ in m_.node_tree.nodes:
        if n_.type == "GROUP" and n_.node_tree and "Clearcoat" in n_.inputs:
            n_.inputs["Clearcoat"].default_value = 0.0
            n_.inputs["Roughness"].default_value = 0.5
            for inner in n_.node_tree.nodes:
                if inner.type == "BSDF_PRINCIPLED":
                    skin_sss(inner)


def rest_coords(obj):
    """The mesh's vertices with its shape keys (MakeHuman's body targets) but no modifiers, in its own space: indices match its data."""
    saved = [(m, m.show_viewport) for m in obj.modifiers]
    for m, _ in saved:
        m.show_viewport = False
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg)
    me = ev.to_mesh()
    co = [v.co.copy() for v in me.vertices]
    ev.to_mesh_clear()
    for m, v in saved:
        m.show_viewport = v
    return co


co = rest_coords(body)
height_now = max(v.z for v in co)
scale = float(C["height"]) / height_now
rig.scale = (scale, scale, scale)


def bone_head(name):
    return bones[name].head_local


# ---- the base turns: MakeHuman stands in an A pose; the uniform's colours are placed on the figure as it stands in the game ----
def direction(name):
    return (bones[name].tail_local - bones[name].head_local).normalized()


# (the base turns bring the upper arm down beside the body, a few degrees out, and the forearm straight down from it; a pose's turns
# come after)
BASE = {}
for side, sfx in ((1, "_l"), (-1, "_r")):
    down = Vector((side * math.sin(math.radians(4)), 0, -math.cos(math.radians(4))))
    up_base = direction("upperarm" + sfx).rotation_difference(down).to_matrix()
    BASE["upperarm" + sfx] = up_base
    BASE["lowerarm" + sfx] = direction("lowerarm" + sfx).rotation_difference(up_base.inverted() @ Vector((side * 0.02, -0.03, -1)).normalized()).to_matrix()
    # (and the legs a little closer together than MakeHuman's stance)
    BASE["thigh" + sfx] = direction("thigh" + sfx).rotation_difference(Vector((side * math.sin(math.radians(2.5)), 0, -math.cos(math.radians(2.5))))).to_matrix()


def set_rot(name, euler_deg, base=None, order="XYZ"):
    """
    Turns a bone as a pivot with world-aligned axes would turn (x then y then z, degrees; with order ZYX, z first: a twist of a
    hanging limb about itself before it swings), after its base turn if it has one.
    """
    b = bones[name]
    m = Euler(tuple(math.radians(a) for a in euler_deg), order).to_matrix()
    if base is not None:
        m = m @ base
    B = b.matrix_local.to_3x3()
    pbn = rig.pose.bones[name]
    pbn.rotation_mode = "QUATERNION"
    pbn.rotation_quaternion = (B.inverted() @ m @ B).to_quaternion()


def set_rot_carried(name, euler_deg, carried, base=None, order="XYZ"):
    """set_rot's turn as it would be with every bone above at rest, whatever the parent's pose now (`carried`: turns set so far)."""
    b = bones[name]
    m = Euler(tuple(math.radians(a) for a in euler_deg), order).to_matrix()
    if base is not None:
        m = m @ base
    B = b.matrix_local.to_3x3()
    want = m @ B
    p = b.parent
    P = carried[p.name] if p.name in carried else rig.pose.bones[p.name].matrix.to_3x3()
    basis = (P @ (p.matrix_local.to_3x3().inverted() @ B)).inverted() @ want
    pbn = rig.pose.bones[name]
    pbn.rotation_mode = "QUATERNION"
    pbn.rotation_quaternion = basis.to_quaternion()
    carried[name] = want


def stand_coords(obj):
    """The mesh's vertices as the figure stands (the base turns: arms down), in its own space: only its armature deforms it."""
    saved = [(m, m.show_viewport) for m in obj.modifiers]
    for m, _ in saved:
        m.show_viewport = m.type == "ARMATURE"
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg)
    me_ = ev.to_mesh()
    out = [v.co.copy() for v in me_.vertices]
    ev.to_mesh_clear()
    for m, v in saved:
        m.show_viewport = v
    if len(out) != len(obj.data.vertices):
        return rest_coords(obj)
    return out


# ---- the uniform ----
# (MakeHuman's long-sleeved top and trousers, and the body under them, recoloured: a shader picks each point's colour from where it is
# as the figure stands, so the edges between the colours are straight lines across the body however coarse its faces are, and the
# cloth keeps its own folds.
#  duty: the black jumpsuit, the department's colour in a shallow yoke over the shoulders and the tops of the sleeves, the grey
#        undershirt at the collar and in a V at the throat, a combadge below the yoke and rank pips on the collar's front;
#  hazard: the away team's suit: black with panel seams and a black collar, the department's colour over the whole upper chest with
#        chevron ribs and in domed shoulder pads, a grey harness straight down the front and in an H across the back, a belt and
#        buckle, dark gloves and gauntlets, a holster and a pouch on the thighs, knee pads, shin guards and tall boots;
#  pulp: a serial's space tyrant: the suit's colour all over, the department's (gold) at the cuffs, belt and collar and in a lozenge
#        on the chest, black gloves, a tall collar flaring up behind the head, a cape and a finned skullcap)
U = C["uniform"]
STYLE = U.get("style", "duty")
DEPT = U["department"]
SUIT = U.get("suit", "#1c1c1f")
GREY = U.get("undershirt", "#6f737a")
HARNESS = U.get("harness", "#5c6066")
GLOVE = "#2c2e33"
me = body.data
bone_names = set(b.name for b in bones)


def vertex_bones(obj):
    """Each vertex's most-weighted bone, by the object's vertex groups (MPFB gives clothes the body's weights)."""
    groups = {g.index: g.name for g in obj.vertex_groups}
    out = []
    for v in obj.data.vertices:
        best, bw = None, 0.0
        for g in v.groups:
            n = groups.get(g.group)
            if n in bone_names and g.weight > bw:
                best, bw = n, g.weight
        out.append(best or "")
    return out


vert_bone = vertex_bones(body)
H = height_now
neck = bone_head("neck_01")
neck_z, neck_y = neck.z, neck.y
head_z = bone_head("head").z
collar_z = neck_z + 0.45 * (head_z - neck_z)
waist_z = bone_head("pelvis").z + 0.02 * H
HANDS = ("hand_", "index_", "middle_", "pinky_", "ring_", "thumb_")
ARMS = ("upperarm", "lowerarm")
# (the neck's radius at rest, round its bone: the undershirt's collar stands a little proud of it)
ring = [math.hypot(co[i].x, co[i].y - neck_y) for i, b in enumerate(vert_bone) if b == "neck_01" and neck_z < co[i].z < collar_z]
neck_r = sorted(ring)[len(ring) // 2] if ring else 0.035 * H
# (the lines across the figure as it stands)
YOKE = neck_z - (0.065 if STYLE == "duty" else 0.095) * H
# (the hazard suit's colour is shallower over the back)
YOKE_BACK = neck_z - (0.065 if STYLE == "duty" else 0.05) * H
STRAP = (neck_r + 0.02 * H, neck_r + 0.032 * H)
BOOT_TOP = 0.2 * H

# the figure as it stands, for the colours' places
for name, base in BASE.items():
    set_rot(name, (0, 0, 0), base)
bpy.context.view_layer.update()
CLOTHES = [o for o in bpy.data.objects if o.type == "MESH" and "casualsuit" in o.name]
# (the knee and the ankle as it stands: the shin plates follow the line between them)
KNEE, ANKLE = rig.pose.bones["calf_l"].head.copy(), rig.pose.bones["foot_l"].head.copy()
standing = {o.name: stand_coords(o) for o in [body] + CLOTHES}
for name in BASE:
    rig.pose.bones[name].rotation_quaternion = (1, 0, 0, 0)
bpy.context.view_layer.update()
wrists = {}
for sfx in ("_l", "_r"):
    hv = [standing[body.name][i] for i, b in enumerate(vert_bone) if b == "hand" + sfx]
    wrists[sfx] = max(hv, key=lambda v: v.z) if hv else bone_head("hand" + sfx)


def tag(obj, coords, vb):
    """Writes each vertex's place as the figure stands (x, y, height), whether it is on an arm or a hand, and how far from the wrist."""
    m = obj.data
    layers = {n: m.attributes.new(n, "FLOAT", "POINT") for n in ("rest_x", "rest_y", "rest_z", "arm", "hand", "wrist")}
    for i, b in enumerate(vb):
        c = coords[i]
        is_arm = b.startswith(ARMS) or b.startswith(HANDS)
        layers["rest_x"].data[i].value = c.x
        layers["rest_y"].data[i].value = c.y
        layers["rest_z"].data[i].value = c.z
        layers["arm"].data[i].value = 1.0 if is_arm else 0.0
        layers["hand"].data[i].value = 1.0 if b.startswith(HANDS) else 0.0
        layers["wrist"].data[i].value = (c - wrists["_l" if c.x > 0 else "_r"]).length if is_arm else 9.0


CLOTH_ROUGH = LOOK["rough_duty"] if STYLE == "duty" else LOOK["rough_hazard"]


def paint(m, neck_skin=False):
    """
    Colours a material as the uniform, wired into its Principled BSDF's base colour so its own normal map and folds stay. With
    `neck_skin`, the neck above the collar is skin (the body's material).
    """
    m.use_nodes = True
    nt = m.node_tree
    N, L = nt.nodes, nt.links
    bsdf = next(n for n in N if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Roughness"].default_value = CLOTH_ROUGH
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = LOOK["cloth_spec"]
    cloth(bsdf)
    # (the clothes' own ambient occlusion, which shades the folds, goes back over the new colours)
    ao = next((n for n in N if n.type == "TEX_IMAGE" and n.image and "_ao" in n.image.name), None)
    for link in list(bsdf.inputs["Base Color"].links):
        L.remove(link)

    def attr(name):
        a = N.new("ShaderNodeAttribute")
        a.attribute_type = "GEOMETRY"
        a.attribute_name = name
        return a.outputs["Fac"]

    def op(kind, a, b=0.0):
        n = N.new("ShaderNodeMath")
        n.operation = kind
        for k, x in enumerate((a, b)):
            if isinstance(x, (int, float)):
                n.inputs[k].default_value = x
            else:
                L.new(x, n.inputs[k])
        return n.outputs[0]

    def both(*fs):
        out = fs[0]
        for f in fs[1:]:
            out = op("MULTIPLY", out, f)
        return out

    def either(*fs):
        out = fs[0]
        for f in fs[1:]:
            out = op("MAXIMUM", out, f)
        return out

    def above(v, t):
        return op("GREATER_THAN", v, t)

    def below(v, t):
        return op("LESS_THAN", v, t)

    def between(v, lo, hi):
        return both(above(v, lo), below(v, hi))

    def mix(fac, a, b):
        n = N.new("ShaderNodeMix")
        n.data_type = "RGBA"
        for k, x in ((6, a), (7, b)):
            if isinstance(x, tuple):
                n.inputs[k].default_value = x
            else:
                L.new(x, n.inputs[k])
        L.new(fac, n.inputs[0])
        return n.outputs[2]

    x, y, z, arm, hand, wrist = (attr(n) for n in ("rest_x", "rest_y", "rest_z", "arm", "hand", "wrist"))
    ax = op("ABSOLUTE", x)
    torso = below(arm, 0.5)
    not_hand = below(hand, 0.5)
    front = below(y, neck_y)
    back = op("SUBTRACT", 1.0, front)
    dy = op("SUBTRACT", y, neck_y)
    near_neck = below(op("SQRT", op("ADD", op("MULTIPLY", x, x), op("MULTIPLY", dy, dy))), neck_r + 0.009 * H)
    col = rgba(SUIT)
    # (the yoke's line runs from YOKE in front to YOKE_BACK behind, blended across the sides)
    t = N.new("ShaderNodeMapRange")
    t.clamp = True
    L.new(y, t.inputs["Value"])
    t.inputs["From Min"].default_value = neck_y - 0.05 * H
    t.inputs["From Max"].default_value = neck_y + 0.05 * H
    t.inputs["To Min"].default_value = YOKE
    t.inputs["To Max"].default_value = YOKE_BACK
    if STYLE not in ("borg", "pulp"):
        col = mix(both(above(z, t.outputs["Result"]), not_hand), col, rgba(DEPT))
    if STYLE == "borg":
        # a drone's armour: grooves round the body and the limbs, plates over the chest and thighs, black gloves and collar
        groove = below(op("FRACT", op("DIVIDE", z, 0.031 * H)), 0.13)
        col = mix(groove, col, rgba("#08080a"))
        conduit = both(torso, either(between(ax, 0.028 * H, 0.034 * H), between(ax, 0.075 * H, 0.081 * H)), between(z, waist_z, YOKE + 0.02 * H))
        panel = both(torso, front, below(ax, 0.07 * H), between(z, YOKE - 0.06 * H, YOKE - 0.01 * H))
        col = mix(panel, col, rgba("#2c2e33"))
        col = mix(conduit, col, rgba("#55585e"))
        knee_band = both(torso, between(z, BOOT_TOP + 0.05 * H, BOOT_TOP + 0.075 * H))
        col = mix(knee_band, col, rgba("#3b3d42"))
        col = mix(op("SUBTRACT", 1.0, not_hand), col, rgba("#121214"))
        col = mix(both(near_neck, above(z, neck_z - 0.01 * H)), col, rgba("#0d0d0f"))
        ribs = N.new("ShaderNodeBump")
        ribs.inputs["Strength"].default_value = 0.3
        ribs.inputs["Distance"].default_value = 0.004
        L.new(op("ABSOLUTE", op("SINE", op("MULTIPLY", z, 2 * math.pi / (0.031 * H)))), ribs.inputs["Height"])
        normal = bsdf.inputs["Normal"]
        if normal.links:
            L.new(normal.links[0].from_socket, ribs.inputs["Normal"])
        L.new(ribs.outputs["Normal"], normal)
        bsdf.inputs["Roughness"].default_value = 0.68
    elif STYLE == "pulp":
        # a serial's tyrant: the suit's colour all over, the department's (gold) at the cuffs, the belt, the collar's foot and in a
        # lozenge on the chest; black gloves
        trim = rgba(DEPT)
        cuff = both(arm, not_hand, below(wrist, 0.05 * H))
        belt = both(torso, between(z, waist_z - 0.03 * H, waist_z))
        band = both(near_neck, above(z, neck_z - 0.012 * H))
        zc = YOKE - 0.05 * H
        lozenge = both(torso, front, below(op("ADD", op("DIVIDE", ax, 0.045 * H), op("DIVIDE", op("ABSOLUTE", op("SUBTRACT", z, zc)), 0.06 * H)), 1.0))
        inner = both(torso, front, below(op("ADD", op("DIVIDE", ax, 0.03 * H), op("DIVIDE", op("ABSOLUTE", op("SUBTRACT", z, zc)), 0.042 * H)), 1.0))
        col = mix(either(cuff, belt, band, lozenge), col, trim)
        col = mix(inner, col, rgba(U.get("emblem", "#1a0c22")))
        col = mix(op("SUBTRACT", 1.0, not_hand), col, rgba("#0e0c10"))
    elif STYLE == "duty":
        # the undershirt: round the neck, and in a V at the throat
        v_foot = neck_z - 0.05 * H
        vee = both(front, above(z, v_foot), below(ax, op("MULTIPLY", op("SUBTRACT", z, v_foot), 0.55)), below(ax, neck_r))
        col = mix(either(both(near_neck, above(z, neck_z - 0.006 * H)), vee), col, rgba(GREY))
    else:
        # chevron ribs across the yoke's front, dipping to the middle
        rib = below(op("FRACT", op("DIVIDE", op("SUBTRACT", z, op("MULTIPLY", ax, 0.7)), 0.014 * H)), 0.22)
        dark = tuple(c * 0.45 for c in rgba(DEPT)[:3]) + (1.0,)
        col = mix(both(rib, front, torso, above(z, YOKE), below(z, neck_z - 0.012 * H)), col, dark)
        # the collar is the suit's black
        col = mix(both(near_neck, above(z, neck_z - 0.01 * H)), col, rgba(SUIT))
        # panel seams on the black: a chest plate's outline between the straps, and round the arms at the elbow
        seam = rgba("#34373c")
        plate = both(torso, front, below(ax, STRAP[0]), between(z, waist_z, YOKE))
        inner = both(below(ax, STRAP[0] - 0.006 * H), between(z, waist_z + 0.006 * H, YOKE - 0.006 * H))
        elbow = both(arm, not_hand, between(wrist, 0.13 * H, 0.137 * H))
        col = mix(either(both(plate, op("SUBTRACT", 1.0, inner)), elbow), col, seam)
        straps = both(torso, between(ax, *STRAP), above(z, waist_z))
        h_band = both(torso, back, below(ax, STRAP[1]), between(z, YOKE_BACK - 0.03 * H, YOKE_BACK - 0.016 * H))
        col = mix(either(straps, h_band), col, rgba(HARNESS))
        belt = both(torso, between(z, waist_z - 0.028 * H, waist_z))
        cuff = both(arm, not_hand, below(wrist, 0.06 * H))
        col = mix(either(belt, cuff), col, rgba("#3c3f44"))
        col = mix(op("SUBTRACT", 1.0, not_hand), col, rgba(GLOVE))
        # tall boots, glossier than the suit; plates over the shins
        boots = both(torso, below(z, BOOT_TOP))
        col = mix(boots, col, rgba("#111113"))
        L.new(op("SUBTRACT", CLOTH_ROUGH, op("MULTIPLY", boots, 0.3)), bsdf.inputs["Roughness"])
        f = op("DIVIDE", op("SUBTRACT", z, KNEE.z), ANKLE.z - KNEE.z)
        axis_x = op("ADD", KNEE.x, op("MULTIPLY", f, ANKLE.x - KNEE.x))
        axis_y = op("ADD", KNEE.y, op("MULTIPLY", f, ANKLE.y - KNEE.y))
        shin = both(torso, below(y, op("SUBTRACT", axis_y, 0.004 * H)), between(z, BOOT_TOP - 0.06 * H, KNEE.z - 0.03 * H), below(op("ABSOLUTE", op("SUBTRACT", ax, axis_x)), 0.02 * H))
        col = mix(shin, col, rgba("#3a3d42"))
    noise = N.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 160.0
    noise.inputs["Detail"].default_value = 1.0
    grain = op("ADD", 0.82, op("MULTIPLY", noise.outputs["Fac"], 0.32))
    shade = N.new("ShaderNodeMix")
    shade.data_type = "RGBA"
    shade.blend_type = "MULTIPLY"
    shade.inputs[0].default_value = 1.0
    L.new(col, shade.inputs[6])
    comb = N.new("ShaderNodeCombineColor")
    for k in range(3):
        L.new(grain, comb.inputs[k])
    L.new(comb.outputs[0], shade.inputs[7])
    out_col = shade.outputs[2]
    if ao is not None:
        occl = N.new("ShaderNodeMix")
        occl.data_type = "RGBA"
        occl.blend_type = "MULTIPLY"
        occl.inputs[0].default_value = 0.85
        L.new(out_col, occl.inputs[6])
        L.new(ao.outputs["Color"], occl.inputs[7])
        out_col = occl.outputs[2]
    L.new(out_col, bsdf.inputs["Base Color"])
    if LOOK["folds"] > 0 and STYLE != "borg":
        # soft creases in the cloth, fixed to it as it stood (they ride along as it moves): ridges round the limbs and the body,
        # wandering, a few centimetres apart, so a sleeve's shading breaks up as cloth's does instead of shading like a smooth tube
        rest = N.new("ShaderNodeCombineXYZ")
        for k, a in enumerate((x, y, z)):
            L.new(a, rest.inputs[k])
        stretch = N.new("ShaderNodeVectorMath")
        stretch.operation = "MULTIPLY"
        stretch.inputs[1].default_value = (1.0, 1.0, 3.5)
        L.new(rest.outputs[0], stretch.inputs[0])
        folds = N.new("ShaderNodeTexNoise")
        folds.inputs["Scale"].default_value = 9.0
        folds.inputs["Detail"].default_value = 3.0
        folds.inputs["Roughness"].default_value = 0.55
        folds.inputs["Distortion"].default_value = 0.6
        L.new(stretch.outputs[0], folds.inputs["Vector"])
        bump = N.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = LOOK["folds"]
        bump.inputs["Distance"].default_value = 0.02
        L.new(folds.outputs["Fac"], bump.inputs["Height"])
        normal = bsdf.inputs["Normal"]
        if normal.links:
            L.new(normal.links[0].from_socket, bump.inputs["Normal"])
        L.new(bump.outputs["Normal"], normal)
    if neck_skin:
        skin = N.new("ShaderNodeBsdfPrincipled")
        skin.inputs["Base Color"].default_value = rgba(C["skin"])
        skin.inputs["Roughness"].default_value = 0.55
        skin_sss(skin)
        out = next(n for n in N if n.type == "OUTPUT_MATERIAL")
        ms = N.new("ShaderNodeMixShader")
        L.new(above(z, collar_z), ms.inputs[0])
        L.new(bsdf.outputs[0], ms.inputs[1])
        L.new(skin.outputs[0], ms.inputs[2])
        L.new(ms.outputs[0], out.inputs["Surface"])
    return m


# the hair, darkened by `hairTint` if the character has one
if HUMAN.get("hairTint") and hair != "none":
    for o in [o for o in bpy.data.objects if o.type == "MESH" and hair in o.name]:
        for slot in o.material_slots:
            nt = slot.material.node_tree
            bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf and bsdf.inputs["Base Color"].links:
                src = bsdf.inputs["Base Color"].links[0].from_socket
                tint = nt.nodes.new("ShaderNodeMix")
                tint.data_type = "RGBA"
                tint.blend_type = "MULTIPLY"
                tint.inputs[0].default_value = 1.0
                nt.links.new(src, tint.inputs[6])
                tint.inputs[7].default_value = rgba(HUMAN["hairTint"])
                nt.links.new(tint.outputs[2], bsdf.inputs["Base Color"])

# the body under the clothes: the uniform's colours too, so a gap at a seam shows cloth, never skin; the neck above the collar is skin,
# and the hands are too unless the suit has gloves
GLOVES = STYLE in ("hazard", "borg", "pulp")
tag(body, standing[body.name], vert_bone)
if PALE:
    me.materials.clear()
    me.materials.append(mat("skin", C["skin"], rough=0.55, grain=0.08))
    skin_sss(next(n for n in me.materials[0].node_tree.nodes if n.type == "BSDF_PRINCIPLED"))
UNIFORM = len(me.materials)
me.materials.append(paint(bpy.data.materials.new("uniform"), neck_skin=True))
CAP = None
if STYLE == "pulp":
    CAP = len(me.materials)
    me.materials.append(mat("skullcap", U.get("cap", "#17121c"), rough=0.35, grain=0.05, sheen=0.6))
top_z = max(c_.z for c_ in standing[body.name])
for poly in me.polygons:
    names = [vert_bone[i] for i in poly.vertices]
    dominant = max(set(names), key=names.count)
    if CAP is not None and dominant == "head":
        # (a skullcap: the crown down to the brow in front, lower behind)
        mid = sum((standing[body.name][i] for i in poly.vertices), Vector()) / len(poly.vertices)
        if mid.z > top_z - (0.055 if mid.y < neck_y - 0.02 * H else 0.1) * H:
            poly.material_index = CAP
            continue
    if dominant == "head" or (dominant.startswith(HANDS) and not GLOVES):
        if PALE:
            poly.material_index = 0
        continue
    poly.material_index = UNIFORM

# the clothes, recoloured as the uniform; black boots
for o in CLOTHES:
    tag(o, standing[o.name], vertex_bones(o))
    for slot in o.material_slots:
        paint(slot.material)
for o in [o for o in bpy.data.objects if o.type == "MESH" and "shoes" in o.name]:
    for slot in o.material_slots:
        bsdf = next((n for n in slot.material.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf:
            for link in list(bsdf.inputs["Base Color"].links):
                slot.material.node_tree.links.remove(link)
            bsdf.inputs["Base Color"].default_value = rgba(U.get("boots", "#111113"))


def bone_child(obj, bone, local_matrix):
    """Puts `obj` (made in the body's own space at `local_matrix`) on a bone of the rig, where it is now."""
    bpy.context.view_layer.update()
    world_m = body.matrix_world @ local_matrix
    obj.parent = rig
    obj.parent_type = "BONE"
    obj.parent_bone = bone
    bpy.context.view_layer.update()
    obj.matrix_world = world_m


def piece(name, material, verts=None, faces=None, sphere=False, box=False):
    """A small mesh in the body's space: a polygon, a unit uv sphere or a unit cube."""
    bm = bmesh.new()
    if sphere:
        bmesh.ops.create_uvsphere(bm, u_segments=16, v_segments=10, radius=1.0)
    elif box:
        bmesh.ops.create_cube(bm, size=2.0)
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.25, segments=2, affect="EDGES")
    else:
        vs = [bm.verts.new(Vector(d)) for d in verts]
        for f in faces:
            bm.faces.new([vs[i] for i in f])
    pm = bpy.data.meshes.new(name)
    bm.to_mesh(pm)
    bm.free()
    for p_ in pm.polygons:
        p_.use_smooth = sphere or box
    pm.materials.append(material)
    ob = bpy.data.objects.new(name, pm)
    bpy.context.collection.objects.link(ob)
    return ob


def surface(origin, direction):
    """
    Where a ray from `origin` (in the body's space) meets the clothed figure at rest (the clothes or the body), in the body's space,
    and the surface's normal there.
    """
    dg = bpy.context.evaluated_depsgraph_get()
    origin = body.matrix_world @ Vector(origin)
    direction = body.matrix_world.to_3x3() @ Vector(direction)
    best = None
    for o in [body] + CLOTHES:
        inv = o.matrix_world.inverted()
        hit, loc, normal, _ = o.ray_cast(inv @ origin, (inv.to_3x3() @ direction).normalized(), depsgraph=dg)
        if hit:
            w = o.matrix_world @ loc
            d = (w - origin).length
            if best is None or d < best[0]:
                best = (d, body.matrix_world.inverted() @ w, (body.matrix_world.to_3x3().inverted() @ o.matrix_world.to_3x3() @ normal).normalized())
    return (best[1], best[2]) if best else (None, None)


def facing(normal):
    """A rotation turning a piece's -y (its front) to `normal`."""
    return Vector((0, -1, 0)).rotation_difference(normal).to_matrix().to_4x4()


# the combadge: a gold delta on a silver oval, on the wearer's left breast
GOLD = mat("gold", U.get("badge", "#d8b04a"), rough=0.3, grain=0.0, sheen=0.8)
SILVER = mat("silver", "#b9bcc0", rough=0.35, grain=0.0, sheen=0.8)
if STYLE == "duty":
    loc, normal = surface((0.062 * H, -1.0, YOKE - 0.026 * H), (0, 1, 0))
elif STYLE == "hazard":
    loc, normal = surface((0.04 * H, -1.0, YOKE - 0.016 * H), (0, 1, 0))
else:
    loc = None
if loc is not None:
    s_ = 0.011 * H
    delta = piece("badge", GOLD, [(0, -0.003, 1.1 * s_), (0.62 * s_, -0.003, -1.0 * s_), (0, -0.004, -0.5 * s_), (-0.62 * s_, -0.003, -1.0 * s_)], [(3, 2, 1, 0)])
    oval = piece("badge_oval", SILVER, sphere=True)
    bone_child(delta, "spine_03", Matrix.Translation(loc + normal * 0.003))
    bone_child(oval, "spine_03", Matrix.Translation(loc + normal * 0.001) @ Matrix.Diagonal((1.05 * s_, 0.25 * s_, 0.55 * s_, 1)))

if STYLE == "duty":
    # rank pips on the collar's front, the wearer's right, in a row out from the throat: gold, and a half pip dark
    pips = float(U.get("pips", 0))
    for i in range(math.ceil(pips)):
        hollow = i + 1 > pips
        loc, normal = surface((-(neck_r * 0.8 + i * 0.0085 * H), -1.0, neck_z - 0.012 * H - i * 0.002 * H), (0, 1, 0))
        if loc is not None:
            pip = piece(f"pip{i}", mat("pip_dark", "#202022", grain=0.0) if hollow else GOLD, sphere=True)
            bone_child(pip, "spine_03", Matrix.Translation(loc + normal * 0.002) @ Matrix.Diagonal((0.003 * H, 0.0022 * H, 0.003 * H, 1)))
elif STYLE == "hazard":
    # domed shoulder pads in the department's colour, on the upper arms
    PAD = mat("pad", DEPT, rough=LOOK["pad_rough"], grain=0.25, sheen=LOOK["pad_sheen"])
    PLATE = mat("plate", "#3a3d42", rough=0.55, grain=0.2, sheen=0.35)
    POUCH = mat("pouch", "#26282c", rough=0.7, grain=0.3)
    for sfx, side in (("_l", 1), ("_r", -1)):
        b = bones["upperarm" + sfx]
        along = (b.tail_local - b.head_local).normalized()
        fwd = Vector((0, -1, 0))
        out = along.cross(fwd).normalized()
        if out.z < 0:
            out = -out
        fwd = out.cross(along).normalized()
        basis = Matrix((along, fwd, out)).transposed().to_4x4()
        # (a shallow moulded shell sunk into the sleeve, its edge a crease where it meets the arm, rather than a ball sat on top)
        centre = b.head_local + along * 0.014 * H + out * LOOK["pad_sink"] * H
        pad = piece("pad" + sfx, PAD, sphere=True)
        bone_child(pad, "upperarm" + sfx, Matrix.Translation(centre) @ basis @ Matrix.Diagonal((0.047 * H, 0.042 * H, LOOK["pad_height"] * H, 1)))
        # a knee pad on the calf, from the front
        knee = bone_head("calf" + sfx)
        loc, normal = surface((knee.x, -1.0, knee.z), (0, 1, 0))
        if loc is not None:
            kp = piece("knee" + sfx, PLATE, sphere=True)
            bone_child(kp, "calf" + sfx, Matrix.Translation(loc + normal * 0.004 * H) @ facing(normal) @ Matrix.Diagonal((0.028 * H, 0.011 * H, 0.032 * H, 1)))
        # a pouch on the outside of the thigh
        hip = bone_head("thigh" + sfx)
        tz = hip.z - 0.42 * (hip.z - knee.z)
        loc, normal = surface((side * 1.0, hip.y + 0.006 * H, tz), (-side, 0, 0))
        if loc is not None:
            pouch = piece("pouch" + sfx, POUCH, box=True)
            big = 1.0 if side < 0 else 0.7  # (a holster on the right, a smaller pouch on the left)
            bone_child(pouch, "thigh" + sfx, Matrix.Translation(loc + normal * 0.01 * H * big) @ Matrix.Diagonal((0.01 * H * big, 0.026 * H * big, 0.05 * H * big, 1)))
    loc, normal = surface((0, -1.0, waist_z - 0.014 * H), (0, 1, 0))
    if loc is not None:
        buckle = piece("buckle", SILVER, box=True)
        bone_child(buckle, "pelvis", Matrix.Translation(loc + normal * 0.004) @ Matrix.Diagonal((0.022 * H, 0.006 * H, 0.015 * H, 1)))
elif STYLE == "borg":
    # a drone's implants: an eyepiece over the left eye with a lens in the department's colour (its laser), a plate over the skull,
    # tubes from the chest to the neck, an armoured left shoulder and a weapon over the right forearm
    METAL = mat("metal", "#2e3034", rough=0.35, grain=0.15, sheen=0.7)
    DARK = mat("tube", "#141416", rough=0.4, grain=0.1, sheen=0.6)
    lens = bpy.data.materials.new("lens")
    lens.use_nodes = True
    lb = lens.node_tree.nodes["Principled BSDF"]
    lb.inputs["Base Color"].default_value = rgba(DEPT)
    lb.inputs["Emission Color"].default_value = rgba(DEPT)
    lb.inputs["Emission Strength"].default_value = 6.0
    head_vs = [co[i] for i, b in enumerate(vert_bone) if b == "head"]
    eyes = [o for o in bpy.data.objects if o.type == "MESH" and "eye" in o.name.lower() and "lash" not in o.name.lower() and "brow" not in o.name.lower()]
    if eyes:
        ev = [v for v in rest_coords(eyes[0]) if v.x > 0]
        eye = sum(ev, Vector()) / len(ev) if ev else Vector((0.03 * H, -0.05 * H, head_z + 0.05 * H))
    else:
        eye = Vector((0.03 * H, min(v.y for v in head_vs) + 0.02 * H, head_z + 0.05 * H))
    front_y = min(v.y for v in head_vs if abs(v.z - eye.z) < 0.01 * H) if head_vs else eye.y - 0.01 * H
    housing = piece("eyepiece", METAL, box=True)
    bone_child(housing, "head", Matrix.Translation((eye.x + 0.004 * H, front_y - 0.004 * H, eye.z + 0.002 * H)) @ Matrix.Diagonal((0.012 * H, 0.008 * H, 0.01 * H, 1)))
    stalk = piece("eyestalk", METAL, sphere=True)
    bone_child(stalk, "head", Matrix.Translation((eye.x + 0.006 * H, front_y - 0.014 * H, eye.z)) @ Matrix.Diagonal((0.0045 * H, 0.011 * H, 0.0045 * H, 1)))
    glow = piece("eyelens", lens, sphere=True)
    bone_child(glow, "head", Matrix.Translation((eye.x + 0.006 * H, front_y - 0.025 * H, eye.z)) @ Matrix.Diagonal((0.0032 * H, 0.0025 * H, 0.0032 * H, 1)))
    top = max(v.z for v in head_vs)
    skull = piece("skullplate", METAL, sphere=True)
    bone_child(skull, "head", Matrix.Translation((-0.022 * H, neck_y + 0.012 * H, top - 0.03 * H)) @ Matrix.Rotation(math.radians(-25), 4, "Y") @ Matrix.Diagonal((0.03 * H, 0.04 * H, 0.016 * H, 1)))
    # tubes: a bevelled curve from the chest to the side of the neck, on the neck
    for side in (1, -1):
        a_loc, a_n = surface((side * 0.05 * H, -1.0, YOKE - 0.07 * H), (0, 1, 0))
        b_loc, b_n = surface((side * 1.0, neck_y, neck_z + 0.01 * H), (-side, 0, 0))
        if a_loc is None or b_loc is None:
            continue
        cu = bpy.data.curves.new(f"tube{side}", "CURVE")
        cu.dimensions = "3D"
        cu.bevel_depth = 0.0055 * H
        cu.bevel_resolution = 3
        sp = cu.splines.new("BEZIER")
        sp.bezier_points.add(1)
        p0, p1 = sp.bezier_points
        p0.co = a_loc + a_n * 0.006 * H
        p1.co = b_loc + b_n * 0.004 * H
        p0.handle_left_type = p0.handle_right_type = p1.handle_left_type = p1.handle_right_type = "FREE"
        p0.handle_right = p0.co + a_n * 0.05 * H + Vector((side * 0.02 * H, 0, 0.03 * H))
        p0.handle_left = p0.co - (p0.handle_right - p0.co)
        p1.handle_left = p1.co + Vector((side * 0.03 * H, -0.04 * H, -0.02 * H))
        p1.handle_right = p1.co - (p1.handle_left - p1.co)
        cu.materials.append(DARK)
        tube = bpy.data.objects.new(f"tube{side}", cu)
        bpy.context.collection.objects.link(tube)
        bone_child(tube, "neck_01", Matrix.Identity(4))
    # the armoured left shoulder
    b = bones["upperarm_l"]
    along = (b.tail_local - b.head_local).normalized()
    out = along.cross(Vector((0, -1, 0))).normalized()
    if out.z < 0:
        out = -out
    fwd = out.cross(along).normalized()
    basis = Matrix((along, fwd, out)).transposed().to_4x4()
    sh = piece("shoulderplate", METAL, box=True)
    bone_child(sh, "upperarm_l", Matrix.Translation(b.head_local + along * 0.012 * H + out * 0.02 * H) @ basis @ Matrix.Diagonal((0.04 * H, 0.036 * H, 0.012 * H, 1)))
    # the forearm weapon: a sleeve over the right forearm, a lens at the wrist
    b = bones["lowerarm_r"]
    along = (b.tail_local - b.head_local)
    length = along.length
    along = along.normalized()
    basis = Vector((0, 0, 1)).rotation_difference(along).to_matrix().to_4x4()
    sleeve = piece("armsleeve", METAL, sphere=True)
    bone_child(sleeve, "lowerarm_r", Matrix.Translation(b.head_local + along * length * 0.62) @ basis @ Matrix.Diagonal((0.024 * H, 0.024 * H, length * 0.36, 1)))
    muzzle_glow = piece("armlens", lens, sphere=True)
    bone_child(muzzle_glow, "lowerarm_r", Matrix.Translation(b.head_local + along * length * 0.98 + Vector((0, -0.012 * H, 0))) @ Matrix.Diagonal((0.006 * H, 0.006 * H, 0.006 * H, 1)))

# a drone's adaptive shield: a shell of green light round the figure, shown in its `shield` animation
if STYLE == "pulp":
    # a tall collar flaring up behind the head, a cape from the shoulders, and a fin along the skullcap
    COLLAR = mat("collar", SUIT, rough=0.5, grain=0.15, sheen=0.5)
    CAPE = mat("cape", U.get("cape", "#4a0f1c"), rough=0.7, grain=0.25)
    FIN = mat("fin", DEPT, rough=0.3, grain=0.0, sheen=0.8)
    verts, faces, A, Z = [], [], 9, 4
    for j in range(Z + 1):
        v = j / Z
        r = neck_r * (1.5 + 1.9 * v ** 1.4)
        zz = neck_z - 0.012 * H + 0.15 * H * v
        for i in range(A + 1):
            a = math.radians(-115 + 230 * i / A)
            verts.append((r * math.sin(a), neck_y + r * math.cos(a), zz))
    for j in range(Z):
        for i in range(A):
            k = j * (A + 1) + i
            faces.append((k, k + 1, k + A + 2, k + A + 1))
    bone_child(piece("collar", COLLAR, verts, faces), "spine_03", Matrix())
    back, _ = surface((0, 1.0, YOKE - 0.05 * H), (0, -1, 0))
    back_y = back.y if back is not None else neck_y + 0.06 * H
    sh = bone_head("upperarm_l").x + 0.03 * H
    verts, faces, Uc, V = [], [], 8, 6
    for j in range(V + 1):
        v = j / V
        zz = YOKE + 0.012 * H - v * (YOKE + 0.012 * H - 0.16 * H)
        half = sh * (1.0 + 0.75 * v)
        for i in range(Uc + 1):
            u = i / Uc
            x = -half + 2 * half * u
            yy = back_y + 0.012 * H + 0.1 * H * v + 0.035 * H * math.cos(math.pi * (u - 0.5)) * (0.4 + v)
            verts.append((x, yy, zz))
    for j in range(V):
        for i in range(Uc):
            k = j * (Uc + 1) + i
            faces.append((k, k + Uc + 1, k + Uc + 2, k + 1))
    cape = piece("cape", CAPE, verts, faces)
    for p_ in cape.data.polygons:
        p_.use_smooth = True
    bone_child(cape, "spine_03", Matrix())
    fin = piece("fin", FIN, box=True)
    hb = bone_head("head")
    bone_child(fin, "head", Matrix.Translation((0, hb.y + 0.005 * H, top_z - 0.004 * H)) @ Matrix.Diagonal((0.004 * H, 0.05 * H, 0.012 * H, 1)))

SHIELD = None
if STYLE == "borg":
    sm = bpy.data.materials.new("shield")
    sm.use_nodes = True
    nt = sm.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    vor = nt.nodes.new("ShaderNodeTexVoronoi")
    vor.feature = "DISTANCE_TO_EDGE"
    vor.inputs["Scale"].default_value = 7.0
    edge = nt.nodes.new("ShaderNodeMapRange")
    edge.inputs["From Min"].default_value = 0.0
    edge.inputs["From Max"].default_value = 0.025
    edge.inputs["To Min"].default_value = 0.5
    edge.inputs["To Max"].default_value = 0.0
    nt.links.new(vor.outputs["Distance"], edge.inputs["Value"])
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (0.25, 1.0, 0.35, 1)
    SHIELD_STRENGTH = em.inputs["Strength"]
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mx = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(edge.outputs["Result"], mx.inputs[0])
    nt.links.new(tr.outputs[0], mx.inputs[1])
    nt.links.new(em.outputs[0], mx.inputs[2])
    nt.links.new(mx.outputs[0], out_n.inputs["Surface"])
    SHIELD_W = vor.inputs["W"] if "W" in vor.inputs else None
    if SHIELD_W is not None:
        vor.voronoi_dimensions = "4D"
    SHIELD = piece("shield", sm, sphere=True)
    SHIELD.matrix_world = body.matrix_world @ Matrix.Translation((0, neck_y, 0.5 * H)) @ Matrix.Diagonal((0.36 * H, 0.26 * H, 0.56 * H, 1))
    SHIELD.parent = rig
    SHIELD.matrix_parent_inverse = rig.matrix_world.inverted()
    SHIELD.hide_render = True

# ---- the props from art/blender/lib/props.py, held as hands hold them ----
from lib.props import PROPS as PROP_BUILDERS  # noqa: E402

FINGERS_CLOSED = (("01", 54), ("02", 84), ("03", 60))


def hand_frame(bone):
    """A hand's own axes at rest: along it from the wrist to the knuckles, across it toward the index finger, and out of the palm (the
    way the fingers close, found by closing them and seeing where the middle finger's tip goes); and the hand's length."""
    sfx, side = bone[-2:], (1 if bone.endswith("_l") else -1)
    wrist = bones[bone].head_local
    knuckle = bones["middle_01" + sfx].head_local
    along = (knuckle - wrist).normalized()
    across = bones["index_01" + sfx].head_local - bones["pinky_01" + sfx].head_local
    across = (across - along * across.dot(along)).normalized()
    names = [f"middle_{j}{sfx}" for j, _ in FINGERS_CLOSED]
    bpy.context.view_layer.update()
    open_tip = rig.pose.bones[names[-1]].tail.copy()
    for (j, amount), name in zip(FINGERS_CLOSED, names):
        set_rot(name, (0, side * amount, 0))
    bpy.context.view_layer.update()
    shut = rig.pose.bones[names[-1]].tail - open_tip
    for name in names:
        rig.pose.bones[name].rotation_quaternion = (1, 0, 0, 0)
    bpy.context.view_layer.update()
    palm = (shut - along * shut.dot(along) - across * shut.dot(across)).normalized()
    return wrist, knuckle, along, across, palm, (knuckle - wrist).length


def hand_prop(name, bone="hand_r", hold="pistol"):
    """A prop (lib/props.py) in a hand, hidden: `pistol`, its grip down through the closed fist and its barrel on along the hand;
    `rod`, through the fist with its tip out by the thumb; `palm`, lying in the open hand, its top out of the palm. Returns its parts
    and an empty at each of its named points (muzzle, support, tip), which move with it."""
    parts, points = PROP_BUILDERS[name]()
    wrist, knuckle, along, across, palm, hl = hand_frame(bone)
    if hold == "pistol":
        # (the grip where the closed fingers ring it: just short of the knuckles, a quarter of the hand's length out of the palm)
        fwd, up, at_ = along, across, knuckle + palm * 0.26 * hl - along * 0.08 * hl
    elif hold == "rod":
        fwd, up, at_ = across, along, knuckle + palm * 0.26 * hl - along * 0.08 * hl
    else:
        fwd, up, at_ = along, palm, wrist + along * 0.62 * hl + palm * 0.12 * hl
    basis = Matrix((fwd.cross(up), fwd, up)).transposed().to_4x4()
    k = H / float(C["height"])
    place = Matrix.Translation(at_) @ basis @ Matrix.Diagonal((k, k, k, 1))
    for p in parts:
        bone_child(p, bone, place @ p.matrix_basis)
        p.hide_render = True
    marks = {}
    # (where the other hand closes on a rifle: under the barrel at its support)
    if "support" in points:
        points = {**points, "under": (points["support"][0], points["support"][1], points["support"][2] - 0.035)}
    for n, at in points.items():
        e = bpy.data.objects.new(f"{name}_{n}", None)
        bpy.context.collection.objects.link(e)
        bone_child(e, bone, place @ Matrix.Translation(at))
        marks[n] = e
    return parts, marks


def floor_prop(name):
    """A prop (lib/props.py) to stand on the floor by the figure, hidden: its parts under one empty, which floor_place puts down."""
    parts, _ = PROP_BUILDERS[name]()
    root = bpy.data.objects.new(f"{name}_floor", None)
    bpy.context.collection.objects.link(root)
    for p in parts:
        p.parent = root
        p.hide_render = True
    return root, parts


# (a crew member's phaser in the right hand while it fires, its emitter where the beam leaves it; the tricorder in the left while it
# scans; the hypospray in the right while it treats a patient, the medkit on the floor beside it; an enemy's own weapon; the crew's
# rifle, grenade and baton)
PHASER_PARTS = TRICORDER_PARTS = HYPO_PARTS = ()
EMITTER = MEDKIT = None
if STYLE != "borg" and not C.get("enemy"):
    PHASER_PARTS, _marks = hand_prop("phaser")
    EMITTER = _marks["muzzle"]
    TRICORDER_PARTS, _ = hand_prop("tricorder", "hand_l", "palm")
    HYPO_PARTS, _ = hand_prop("hypospray", "hand_r", "rod")
    MEDKIT = floor_prop("medkit")
# (where the medkit stands while the figure kneels to treat: out from the right hip, on the side of the knee that is down, and a little
# forward of it, clear of the patient in front; its front turned out and forward; in the body's own space, as it stands)
_fwd = bones["foot_r"].tail_local - bones["foot_r"].head_local
_fwd = Vector((_fwd.x, _fwd.y, 0)).normalized()
_hip = bones["thigh_r"].head_local
_out = Vector((1 if _hip.x > 0 else -1, 0, 0))
MEDKIT_AT, MEDKIT_FACING = Vector((_hip.x, _hip.y, 0)) + _out * 0.3 + _fwd * 0.08, (_out + _fwd).normalized()
MEDKIT_FRAMES = range(2, 12)


def floor_place(root):
    """Stands the medkit on the floor (z 0, where a kneeling figure is set down) at its place by the figure as it faces now."""
    M = rig.matrix_world
    at, d = M @ MEDKIT_AT, M.to_3x3() @ MEDKIT_FACING
    d = Vector((d.x, d.y, 0)).normalized()
    up = Vector((0, 0, 1))
    k = H / float(C["height"])
    root.matrix_world = Matrix.Translation((at.x, at.y, 0)) @ Matrix((d.cross(up), d, up)).transposed().to_4x4() @ Matrix.Diagonal((k, k, k, 1))
ENEMY_WEAPON = (C.get("enemy") or {}).get("weapon", "arm") if C.get("enemy") else None
WEAPON_PROPS = {}
if ENEMY_WEAPON in ("pistol", "rifle", "blade"):
    WEAPON_PROPS["enemy"] = hand_prop({"pistol": "disruptor", "rifle": "disruptor_rifle", "blade": "blade"}[ENEMY_WEAPON],
                                      hold="rod" if ENEMY_WEAPON == "blade" else "pistol")
elif not C.get("enemy") and STYLE != "borg":
    for n, hold in (("rifle", "pistol"), ("grenade", "palm"), ("baton", "rod")):
        WEAPON_PROPS[n] = hand_prop(n, hold=hold)
# (a rifle in both hands: while it is held, an IK chain from the left shoulder draws the left hand to the support under its barrel)
RIFLE_IK = None
_support = next((m["under"] for _, m in WEAPON_PROPS.values() if m.get("under") is not None), None)
if _support is not None:
    RIFLE_IK = rig.pose.bones["hand_l"].constraints.new("IK")
    RIFLE_IK.target = _support
    RIFLE_IK.chain_count = 3
    RIFLE_IK.influence = 0.0
RIFLE_HELD = ("rifle_fire", "rifle_lower", "rifle_stand", "rifle_walk") if not C.get("enemy") else (("rifle_fire",) if ENEMY_WEAPON == "rifle" else ())



# ---- the drawing: as photographed, or flat bands of light and an ink outline ----
def toon_shader(nt, colour, alpha=None, normal=None):
    """A flat-banded surface: how lit it is (a white diffuse's light) cut into LOOK's bands, times the colour; emitted as it is."""
    N, L = nt.nodes, nt.links
    d = N.new("ShaderNodeBsdfDiffuse")
    d.inputs["Color"].default_value = (1, 1, 1, 1)
    if normal is not None:
        L.new(normal, d.inputs["Normal"])
    s2 = N.new("ShaderNodeShaderToRGB")
    L.new(d.outputs[0], s2.inputs[0])
    bw = N.new("ShaderNodeRGBToBW")
    L.new(s2.outputs["Color"], bw.inputs[0])
    ramp = N.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "CONSTANT"
    els = ramp.color_ramp.elements
    while len(els) < len(LOOK["bands"]):
        els.new(0.5)
    for e, at, v in zip(els, LOOK["steps"], LOOK["bands"]):
        e.position = at
        e.color = (v, v, v, 1)
    L.new(bw.outputs[0], ramp.inputs["Fac"])
    mul = N.new("ShaderNodeMix")
    mul.data_type = "RGBA"
    mul.blend_type = "MULTIPLY"
    mul.inputs[0].default_value = 1.0
    if isinstance(colour, tuple):
        mul.inputs[6].default_value = colour
    else:
        L.new(colour, mul.inputs[6])
    L.new(ramp.outputs["Color"], mul.inputs[7])
    em = N.new("ShaderNodeEmission")
    L.new(mul.outputs[2], em.inputs["Color"])
    if alpha is None:
        return em.outputs[0]
    tr = N.new("ShaderNodeBsdfTransparent")
    mx = N.new("ShaderNodeMixShader")
    if isinstance(alpha, float):
        mx.inputs[0].default_value = alpha
    else:
        L.new(alpha, mx.inputs[0])
    L.new(tr.outputs[0], mx.inputs[1])
    L.new(em.outputs[0], mx.inputs[2])
    return mx.outputs[0]


TOONED = set()


def toonify(m, fallback):
    """Every Principled BSDF in the material (and a group holding one, as MakeHuman's skin is) drawn as toon_shader instead."""
    if not m or not m.use_nodes or m.name in ("shield", "ink"):
        return
    toon_tree(m.node_tree, fallback)
    if hasattr(m, "surface_render_method"):
        m.surface_render_method = "DITHERED"
    elif hasattr(m, "blend_method"):
        m.blend_method = "HASHED"


def toon_tree(nt, fallback=None):
    if nt.as_pointer() in TOONED:
        return
    TOONED.add(nt.as_pointer())
    for n in list(nt.nodes):
        if n.type == "BSDF_PRINCIPLED":
            src = n.inputs["Base Color"]
            colour = src.links[0].from_socket if src.links else tuple(src.default_value)
            a_in = n.inputs["Alpha"]
            alpha = a_in.links[0].from_socket if a_in.links else (a_in.default_value if a_in.default_value < 0.999 else None)
            # (the bands follow the form, not the cloth's creases: no bump)
            out = toon_shader(nt, colour, alpha)
        elif n.type == "GROUP" and n.node_tree and any(x.type == "BSDF_PRINCIPLED" for x in n.node_tree.nodes):
            # (MakeHuman's skin: drawn inside its group, so its textures stay)
            toon_tree(n.node_tree)
            continue
        else:
            continue
        for link in list(n.outputs[0].links):
            nt.links.new(out, link.to_socket)


if LOOK["style"] == "toon":
    for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            scene.render.engine = eng
            break
        except TypeError:
            continue
    if hasattr(scene, "eevee"):
        scene.eevee.taa_render_samples = 16
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    INK = bpy.data.materials.new("ink")
    INK.use_nodes = True
    INK.use_backface_culling = True
    ink_em = INK.node_tree.nodes.new("ShaderNodeEmission")
    ink_em.inputs["Color"].default_value = rgba(LOOK["ink_colour"])
    # (the ink casts no shadow: to a shadow ray it is clear, or the shell would shade the whole figure inside it)
    ink_lp = INK.node_tree.nodes.new("ShaderNodeLightPath")
    ink_tr = INK.node_tree.nodes.new("ShaderNodeBsdfTransparent")
    ink_mx = INK.node_tree.nodes.new("ShaderNodeMixShader")
    INK.node_tree.links.new(ink_lp.outputs["Is Shadow Ray"], ink_mx.inputs[0])
    INK.node_tree.links.new(ink_em.outputs[0], ink_mx.inputs[1])
    INK.node_tree.links.new(ink_tr.outputs[0], ink_mx.inputs[2])
    INK.node_tree.links.new(ink_mx.outputs[0], INK.node_tree.nodes["Material Output"].inputs["Surface"])
    if hasattr(INK, "use_transparent_shadow"):
        INK.use_transparent_shadow = True
    for o in [o for o in bpy.data.objects if o.type == "MESH"]:
        if o.name.startswith(("shield", "beam")):
            continue
        for slot in o.material_slots:
            toonify(slot.material, rgba(C["skin"]))
        low = o.name.lower()
        if low.startswith(("eye", "high-poly")) or "lash" in low or "brow" in low or (hair != "none" and hair.lower() in low):
            continue
        # (the ink: the mesh again, a little fatter and turned inside out, its front faces culled: only its rim shows round the figure)
        o.data.materials.append(INK)
        sol = o.modifiers.new("ink", "SOLIDIFY")
        sol.thickness = LOOK["ink"] * H
        sol.offset = 1.0
        sol.use_flip_normals = True
        sol.use_rim = False
        sol.material_offset = 64
    # (lights the bands, not the colours: the sun's shadow keeps its edge)
    for lo in [o for o in bpy.data.objects if o.type == "LIGHT"]:
        lo.data.angle = math.radians(2)

# ---- posing ----


FALL = {"tilt": 0.0, "face": 0.0, "anchor": None, "key": None, "back": True}
# A shot figure's collapse, a key a frame (the last is where it lies). Facing the camera, it falls back away from it: the knees give,
# it sits down hard and goes over onto its back. Facing away, it falls forward away from it: the knees give, it drops onto them and
# pitches onto its front, its hands out to catch it. Either way it turns square to the camera as it goes, so it lies inside its cell.
# Each key: P, the whole body's pitch (degrees, forward positive); per leg (left, right) the thigh's bend forward, the knee's bend and
# the thigh's swing out; the torso's bend forward; the head's bend forward and turn; per arm its swing forward (negative) and out; per
# forearm its bend; what stays put on the floor while it moves (the feet, then the seat or the knees); and how far it has turned from
# its clock toward square.
FALL_BACK = [
    dict(P=-6, legs=((10, 18, 0), (10, 18, 0)), torso=-10, head=(-10, 0), arms=((-2, 6), (0, 5)), fore=(-30, -25), anchor="feet", face=0.3),
    dict(P=-4, legs=((40, 80, 4), (45, 85, 4)), torso=25, head=(30, 5), arms=((2, 8), (0, 8)), fore=(-12, -10), anchor="feet", face=0.7),
    dict(P=-30, legs=((90, 60, 8), (85, 60, 6)), torso=25, head=(25, 8), arms=((8, 14), (5, 12)), fore=(-15, -12), anchor="feet", face=1.0),
    dict(P=-60, legs=((50, 55, 10), (48, 52, 8)), torso=12, head=(20, 10), arms=((-10, 20), (-8, 18)), fore=(-18, -15), anchor="seat", face=1.0),
    dict(P=-85, legs=((20, 40, 12), (18, 38, 10)), torso=0, head=(-6, 22), arms=((-2, 22), (0, 20)), fore=(-12, -10), anchor="seat", face=1.0),
    dict(P=-90, legs=((8, 10, 8), (24, 42, 6)), torso=0, head=(0, 35), arms=((3, 18), (4, 10)), fore=(-8, -3), anchor="seat", face=1.0),
]
FALL_FRONT = [
    dict(P=5, legs=((10, 18, 0), (12, 20, 0)), torso=-8, head=(-10, 0), arms=((-8, 6), (-6, 5)), fore=(-25, -20), anchor="feet", face=0.3),
    dict(P=6, legs=((38, 76, 4), (42, 80, 4)), torso=25, head=(28, 5), arms=((5, 6), (3, 6)), fore=(-12, -10), anchor="feet", face=0.7),
    dict(P=12, legs=((15, 93, 6), (18, 96, 6)), torso=30, head=(32, 8), arms=((-5, 8), (-8, 8)), fore=(-15, -12), anchor="knees", face=1.0),
    dict(P=42, legs=((10, 58, 6), (12, 60, 6)), torso=18, head=(10, 15), arms=((-45, 14), (-50, 12)), fore=(-20, -18), anchor="knees", face=1.0),
    dict(P=78, legs=((5, 17, 8), (6, 18, 8)), torso=5, head=(-12, 40), arms=((-70, 20), (-75, 18)), fore=(-35, -30), anchor="knees", face=1.0),
    dict(P=89, legs=((2, 10, 8), (4, 30, 10)), torso=0, head=(-8, 70), arms=((3, 14), (2, 10)), fore=(-12, -5), anchor="knees", face=1.0),
]
# (where the seat or the knees came down: kept from the key that puts them there, with the feet still where they stood)
FALL_STORE = {"seat": 2, "knees": 1}
# (a stun's slump: the knees give and hit the floor, it sinks back onto its heels, then sags back to lie as a fall onto the back does)
FALL_SLUMP = [
    dict(P=0, legs=((16, 30, 0), (14, 28, 0)), torso=10, head=(26, 0), arms=((0, 4), (0, 4)), fore=(-10, -10), anchor="feet", face=0.3),
    dict(P=0, legs=((6, 96, 2), (4, 94, 2)), torso=16, head=(36, 6), arms=((2, 6), (2, 6)), fore=(-8, -8), anchor="knees", face=0.6),
    dict(P=-4, legs=((62, 150, 4), (60, 148, 4)), torso=22, head=(40, 10), arms=((4, 10), (4, 10)), fore=(-6, -6), anchor="knees", face=0.9),
    dict(P=-40, legs=((64, 136, 6), (62, 132, 6)), torso=16, head=(28, 16), arms=((2, 14), (2, 12)), fore=(-8, -6), anchor="seat", face=1.0),
    dict(P=-76, legs=((34, 66, 8), (30, 60, 6)), torso=5, head=(6, 26), arms=((0, 18), (2, 14)), fore=(-8, -4), anchor="seat", face=1.0),
    FALL_BACK[-1],
]
# (a blast: thrown back, arched, the arms flung out, slammed down flat and bouncing a little, to lie as a fall onto the back does)
FALL_THROWN = [
    dict(P=-22, legs=((8, 14, 2), (12, 18, 2)), torso=-20, head=(-22, 0), arms=((-40, 40), (-40, 40)), fore=(-20, -20), anchor="feet", face=0.5),
    dict(P=-55, legs=((30, 40, 6), (24, 34, 6)), torso=-10, head=(-12, 0), arms=((-62, 52), (-58, 50)), fore=(-14, -14), anchor="feet", face=0.9),
    dict(P=-84, legs=((24, 30, 8), (20, 26, 8)), torso=0, head=(10, 10), arms=((-20, 42), (-18, 40)), fore=(-10, -10), anchor="seat", face=1.0),
    dict(P=-93, legs=((10, 18, 10), (14, 22, 8)), torso=4, head=(16, 26), arms=((10, 32), (8, 26)), fore=(-6, -4), anchor="seat", face=1.0),
    dict(P=-87, legs=((16, 26, 9), (22, 36, 7)), torso=2, head=(6, 30), arms=((6, 22), (6, 14)), fore=(-8, -3), anchor="seat", face=1.0),
    FALL_BACK[-1],
]
# (each collapse's tables, back and front, and the keys whose seat or knees it comes down on)
FALLS = {"fall": (FALL_BACK, FALL_FRONT, FALL_STORE), "down": (FALL_BACK, FALL_FRONT, FALL_STORE),
         "slump": (FALL_SLUMP, FALL_SLUMP, {"knees": 0, "seat": 2}), "thrown": (FALL_THROWN, FALL_THROWN, {"seat": 1})}


def fall_action(action):
    """The collapse a job's frames are posed as: getting up is the fall played backwards, and lying down is the fall's last key
    (settled as the fall settles it: its own key would ask itself where its seat came down, for ever)."""
    return "fall" if action in ("getup", "down") else action


def falls_back(clock):
    """Whether a figure facing `clock` falls back (it faces the camera's side of the screen) or forward."""
    return 3 <= clock % 12 <= 9
# (the firing arm turns about itself before it comes up, so the hand holds the phaser as a pistol is held)
FIRE_TWIST = 80.0
TWISTED = set()
# (forearms turned about themselves as they hang, before they swing, in degrees: the palm up under a tricorder)
PRE_TWIST = {}


# ---- motion capture (lib/mocap.py): the walk, the stand, the idle and the talk are an actor's, when the clips are there ----
MOTION = P.get("motion") or {}
# (frames at the clips' 120 a second: a brisk walk's two steps; a few seconds of standing about; a gesture's worth of talking)
LOOPS = {"walk": (100, 170), "idle": (300, 420), "talk": (150, 210), "run": (60, 100)}
# (each action's loop: motion.yaml's start and length; or, with `from` and `to`, found between them within these lengths)
CLIPS = {}
WALK_STRIDE = RUN_STRIDE = None
if MOTION.get("dir"):
    from lib.mocap import Clip  # noqa: E402
    for action, (lo, hi) in LOOPS.items():
        spec_ = MOTION.get(action)
        if isinstance(spec_, str):
            spec_ = {"clip": spec_}
        clip_id = spec_.get("clip") if spec_ else None
        path = os.path.join(MOTION["dir"], f"{clip_id}.bvh") if clip_id else None
        if not path or not os.path.exists(path):
            continue
        clip = Clip(path, rig)
        if "start" in spec_:
            start, length = int(spec_["start"]), int(spec_["length"])
            err = clip.distance(start, start + length)
        else:
            within = (spec_["from"], spec_["to"] - hi) if "from" in spec_ else None
            start, length, err = clip.find_loop((lo, hi), within, step=3 if action == "walk" else 6)
        h0, h1 = clip.actor(start)[1], clip.actor(start + length)[1]
        if action in ("walk", "run"):
            travel = (h1 - h0) / length
            travel.z = 0
            fwd = travel
        else:
            travel = None
            fwd = Vector()
            for k in range(8):
                fwd += (clip.actor(start + length * k / 8)[0]["Hips"] @ clip.t_rot["Hips"].inverted()) @ Vector((0, -1, 0))
        theta = math.atan2(fwd.x, -fwd.y)
        clip.level(start, length)
        CLIPS[action] = {"clip": clip, "start": start, "length": length, "travel": travel, "yaw": -theta,
                         "still": clip.upright(start, length) if action == "idle" else start}
        if action in ("walk", "run"):
            # (the ground the loop covers, in the figure's metres: the card's walk frames last as long as it takes at the engine's speed)
            stride_ = travel.length * length * clip.ratio * rig.scale[0]
            if action == "walk":
                WALK_STRIDE = stride_
            else:
                RUN_STRIDE = stride_
        print(f"figure: {action} from {clip_id}: frames {start}+{length}, mismatch {err:.1f}")
    bpy.context.scene.frame_set(1)
# (the bones kneeling and sitting turn: the legs as well as the arms, the torso and the head)
LIMBS = {f"{b}{s}" for b in ("upperarm", "lowerarm", "thigh", "calf", "foot") for s in ("_l", "_r")}
KNEEL_BONES = LIMBS | {"torso", "head", "fingers"}
SIT_BONES = LIMBS | {"torso", "head", "fingers"}
# (the actions that leave the feet's floor: the figure is set down so its lowest point is on it)
GROUNDED = {"kneel", "kneeling", "rise", "sit", "seated", "situp", "pickup", "treat"}
# (where the right hand is, as a fraction of the cell, on the frames a held thing shows: tools/characters puts it in the card, and the
# engine draws the item's icon there)
HAND_FRAMES = {"reach": range(1, 5), "pickup": range(3, 8), "throw": range(0, 3)}
# (the frames a prop is put away on: a grenade gone from the hand once thrown, a rifle once slung; the hypospray out of the medkit
# only while the hands work)
PROP_GONE = {"throw": range(3, 99), "rifle_holster": range(2, 99), "treat": (0, 1, 2, 11, 12, 13)}
# (what each procedural action turns on top of the actor's stand)
OVERRIDES = {
    "fire": {"upperarm_r", "lowerarm_r", "fingers"},
    "lower": {"upperarm_r", "lowerarm_r", "fingers"},
    "fidget": {"upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r", "torso", "head", "fingers"},
    "scan": {"upperarm_l", "lowerarm_l", "torso", "head", "fingers"},
    "reach": {"upperarm_r", "lowerarm_r", "torso", "head", "fingers"},
    "hail": {"upperarm_r", "lowerarm_r", "head", "fingers"},
    "point": {"upperarm_r", "lowerarm_r", "head", "fingers"},
    **{a: {"upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r", "torso", "head", "fingers"} for a in ("rifle_fire", "rifle_lower", "rifle_stand", "rifle_walk", "rifle_holster", "throw", "block")},
    "strike": {"upperarm_r", "lowerarm_r", "torso", "head", "fingers"},
    "stagger": {"upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r", "thigh_r", "calf_r", "torso", "head"},
    "drone_fire": {"upperarm_r", "lowerarm_r", "fingers"},
    **{a: KNEEL_BONES for a in ("kneel", "kneeling", "rise", "pickup", "treat")},
    **{a: SIT_BONES for a in ("sit", "seated", "situp")},
    "dormant": {"lowerarm_l", "lowerarm_r", "torso", "neck", "head"},
    "awaken": {"torso", "neck", "head"},
}
# (a drone stands stiller than a person: its stand and idle are eased toward a plain stand)
# (a drone stands and idles stiffly, half the actor's ease; any other enemy moves as the crew do)
STIFF = 0.45 if C.get("enemy") and STYLE == "borg" else 1.0
# (a stiff figure's arms hang nearly as the clip's do: eased as far as the body, they stand out from the sides toward the T-pose's,
# which seen from the side is a sleepwalker's)
STIFF_ARMS = 0.85 if STIFF < 1.0 else None


def mocap_pose(action, t, frame):
    """The actor's pose for the action, or None if there is no clip for it."""
    # (a run without its clip is the walk's; walking with the rifle at the ready is the walk under the arms)
    arms_over = action
    if action == "rifle_walk" or (action == "run" and "run" not in CLIPS):
        action = "walk"
    key = action if action in ("walk", "idle", "talk", "run") else "idle"
    m = CLIPS.get(key) or CLIPS.get("idle")
    if not m:
        return None
    FALL.update(tilt=0.0, face=0.0, anchor=None, key=None)
    TWISTED.clear()
    PRE_TWIST.clear()
    rig.location = (0, 0, 0)
    if action in ("walk", "run"):
        f = m["start"] + m["length"] * t
        m["clip"].pose_at(f, m["yaw"], travel=m["travel"], origin=m["start"])
    elif action in ("idle", "talk") and key in CLIPS:
        f = m["start"] + m["length"] * t
        m["clip"].pose_at(f, m["yaw"], origin=m["start"], amount=STIFF if action == "idle" else 1.0, arms=STIFF_ARMS if action == "idle" else None)
    else:
        # (a still, and what the hand-made actions turn on top of: the idle's most upright moment)
        m["clip"].pose_at(m["still"], m["yaw"], origin=m["still"], amount=STIFF, arms=STIFF_ARMS)
    if arms_over in OVERRIDES:
        procedural(arms_over, t, frame, only=OVERRIDES[arms_over])
    else:
        curl_fingers(arms_over)
    return True


def curl_fingers(action):
    # (the fingers curl a little, as a hanging hand's do; round the grip in a firing hand)
    for sfx, side in (("_l", 1), ("_r", -1)):
        holding = action in ("fire", "lower", "drone_fire", "point", "rifle_fire", "rifle_lower", "rifle_stand", "rifle_walk", "rifle_holster", "throw", "strike")
        grip_ = 3.0 if holding and sfx == "_r" else 2.2 if action in ("scan", "rifle_fire", "rifle_lower", "rifle_stand", "rifle_walk") and sfx == "_l" else 1.0
        for f in ("index", "middle", "ring", "pinky"):
            # (a pointing hand's index finger stays straight; a reaching hand opens)
            g_ = 0.1 if action == "point" and sfx == "_r" and f == "index" else 0.4 if action in ("reach", "pickup", "treat") and sfx == "_r" else grip_
            for j, amount in (("01", 18), ("02", 28), ("03", 20)):
                set_rot(f"{f}_{j}{sfx}", (0, side * min(90.0, amount * g_), 0))


def pose(action, t, frame):
    if action in FALLS:
        # (a collapse is all hand-made, from the rest pose: nothing of the actor's stand is left in it)
        for pb in rig.pose.bones:
            pb.rotation_mode = "QUATERNION"
            pb.rotation_quaternion = (1, 0, 0, 0)
            pb.location = (0, 0, 0)
        rig.location = (0, 0, 0)
        procedural(action, t, frame)
        return
    if CLIPS and mocap_pose(action, t, frame):
        return
    procedural(action, t, frame)


def lowest_point():
    """The lowest point of everything drawn, in the world."""
    import numpy as np
    dg = bpy.context.evaluated_depsgraph_get()
    low = None
    for o in bpy.data.objects:
        if o.type != "MESH" or o.hide_render:
            continue
        ev = o.evaluated_get(dg)
        me_ = ev.to_mesh()
        n = len(me_.vertices)
        if n:
            co = np.empty(n * 3)
            me_.vertices.foreach_get("co", co)
            mw = np.array(o.matrix_world)
            z = co.reshape(-1, 3) @ mw[2, :3] + mw[2, 3]
            low = z.min() if low is None else min(low, z.min())
        ev.to_mesh_clear()
    return low or 0.0


def world_point(bone):
    return rig.matrix_world @ rig.pose.bones[bone].head


def turn_rig(clock):
    """Turns the rig to its clock (MakeHuman faces the camera, clock 6; 3 faces right), and for a fall, square to the camera and over."""
    yaw = 180 - 30 * clock
    # (square: facing the camera, clock 6, to fall back; facing away, clock 0, to fall forward; the short way round)
    square = 0 if FALL["back"] else 180
    yaw = square + ((yaw - square + 180) % 360 - 180) * (1 - FALL["face"])
    rig.rotation_mode = "ZYX"
    # (z, then x about the world: tipped the negative way about x, it goes away from the camera, back or forward)
    rig.rotation_euler = (-math.radians(abs(FALL["tilt"])) if FALL["tilt"] else 0.0, 0, math.radians(yaw))


def settle(job):
    """A falling figure's place: what stays put on the floor (the feet, then the seat or the knees) stays where it was, the rest on the floor."""
    anchor = FALL["anchor"]
    if anchor is None:
        return
    if anchor != "feet" and anchor not in FALL:
        # (where it came down: the key that puts it there, placed)
        key = FALL["key"]
        act = fall_action(job["action"])
        pose(act, 0, FALLS[act][2][anchor])
        turn_rig(job["clock"])
        settle(job)
        pose(act, 0, key)
        turn_rig(job["clock"])
    bpy.context.view_layer.update()
    here = fall_point(anchor)
    there = Vector((0, 0, 0)) if anchor == "feet" else FALL[anchor]
    rig.location.x += there.x - here.x
    rig.location.y += there.y - here.y
    bpy.context.view_layer.update()
    rig.location.z -= lowest_point()
    bpy.context.view_layer.update()
    # (where the seat or the knees are at the key that hands on to them, however that key was placed: a slump reaches its seat from
    # its knees)
    for name, key in FALLS.get(fall_action(job["action"]), (None, None, {}))[2].items():
        if FALL["key"] == key and name not in FALL:
            FALL[name] = fall_point(name).copy()


def fall_point(name):
    """Where the feet, the seat or the knees are, in the world."""
    if name == "feet":
        return (world_point("foot_l") + world_point("foot_r")) / 2
    if name == "knees":
        return (world_point("calf_l") + world_point("calf_r")) / 2
    return world_point("pelvis")


def procedural(action, t, frame, only=None):
    """The hand-made pose; with `only`, just those bones (and torso, neck, head, fingers, bob) on top of the pose already set."""
    FALL.update(tilt=0.0, face=0.0, anchor=None, key=None)
    TWISTED.clear()
    PRE_TWIST.clear()
    s = {}  # bone -> euler degrees
    for sfx in ("_l", "_r"):
        side = 1 if sfx == "_l" else -1
        s["upperarm" + sfx] = (2, -side * 1.5, 0)
        s["lowerarm" + sfx] = (-8, 0, 0)
        s["thigh" + sfx] = (0, 0, 0)
        s["calf" + sfx] = (0, 0, 0)
        s["foot" + sfx] = (0, 0, 0)
    torso, neck, head = (0, 0, 0), (0, 0, 0), (0, 0, 0)
    bob = 0.0
    ph_ = 2 * math.pi * t
    if action in ("walk", "run"):
        for sfx in ("_l", "_r"):
            side = 1 if sfx == "_l" else -1
            p = ph_ if side == 1 else ph_ + math.pi
            swing = (40 if action == "run" else 26) * math.sin(p)
            s["thigh" + sfx] = (-swing, 0, 0)
            s["calf" + sfx] = (6 + 46 * max(0.0, math.cos(p)) ** 1.6, 0, 0)
            s["foot" + sfx] = (-0.5 * swing - 8 * max(0.0, math.cos(p)), 0, 0)
            s["upperarm" + sfx] = (22 * math.sin(p), -side * 3, 0)
            s["lowerarm" + sfx] = (-18 - 10 * max(0.0, -math.sin(p)), 0, 0)
        bob = -0.012 * float(C["height"]) * math.cos(2 * ph_) - 0.008 * float(C["height"])
        torso = (-4, 0, 5 * math.sin(ph_))
        neck = (3, 0, -4 * math.sin(ph_))
    elif action == "idle":
        breath = math.sin(ph_)
        torso = (-0.8 * breath, 0, 0)
        head = (2 * breath, 0, 6 * math.sin(ph_ + 1.2) if frame in (1, 2) else 0)
        for sfx in ("_l", "_r"):
            side = 1 if sfx == "_l" else -1
            s["upperarm" + sfx] = (2 + 1.5 * breath, -side * (1.5 + breath), 0)
    elif action in ("fire", "drone_fire"):
        # the right arm comes up and points the phaser (or the forearm weapon) ahead, holds while the beam is drawn, and recoils
        raise_ = (-45, -84, -84, -70)[min(frame, 3)]
        s["upperarm_r"] = (raise_, 0, FIRE_TWIST)
        TWISTED.add("upperarm_r")
        s["lowerarm_r"] = (-4 if action == "fire" else -10, 0, 0)
        s["upperarm_l"] = (8, 3, 0)
        torso = (-2, 0, -6)
        head = (4, 0, 4)
    elif action == "lower":
        # the phaser comes down from the aim to the hip, the arm untwisting as it hangs
        k = min(frame, 2) / 2
        s["upperarm_r"] = (-70 + 58 * k, 0, FIRE_TWIST * (1 - k))
        TWISTED.add("upperarm_r")
        s["lowerarm_r"] = (-4 - 12 * k, 0, 0)
    elif action == "fidget":
        # left standing: both hands come to the tunic's hem and tug it straight, the head glancing aside and back
        e = math.sin(math.pi * t) ** 2
        tug = max(0.0, math.sin(math.pi * (t - 0.35) / 0.3)) if 0.35 < t < 0.65 else 0.0
        for sfx in ("_l", "_r"):
            side = 1 if sfx == "_l" else -1
            s["upperarm" + sfx] = (2 - 12 * e + 6 * tug, side * (-1.5 + 9 * e), 0)
            s["lowerarm" + sfx] = (-8 - 45 * e, 0, -side * 15 * e)
        torso = (3 * e, 0, 0)
        head = (8 * e, 0, 10 * math.sin(ph_))
    elif action in ("kneel", "kneeling", "rise", "pickup", "treat"):
        # down on the right knee, the left foot forward, leaning in to look at the ground, the right hand reaching to it; a pick-up
        # goes down, takes the thing off the floor and comes up; a treatment goes down beside the patient, works, and comes up
        if action == "pickup":
            k = (0.35, 0.75, 1, 1, 0.85, 0.55, 0.25, 0)[min(frame, 7)]
        elif action == "treat":
            k = (0.35, 0.75, 1, 1, 1, 1, 1, 1, 1, 1, 0.75, 0.4, 0.12, 0)[min(frame, 13)]
        else:
            k = 1.0 if action == "kneeling" else min(1.0, frame / 3)
            k = k if action != "rise" else 1 - k
            k = k * k * (3 - 2 * k)
        s["thigh_l"], s["calf_l"], s["foot_l"] = (-80 * k, 0, 0), (82 * k, 0, 0), (-4 * k, 0, 0)
        s["thigh_r"], s["calf_r"], s["foot_r"] = (8 * k, 0, 0), (112 * k, 0, 0), (35 * k, 0, 0)
        s["upperarm_l"], s["lowerarm_l"] = (2 - 30 * k, 1.5 * -1 + 4 * k, 0), (-8 - 40 * k, 0, 0)
        s["upperarm_r"], s["lowerarm_r"] = (2 - 40 * k, 1.5, 0), (-8 - 8 * k, 0, 0)
        torso, head = (22 * k, 0, 0), (20 * k, 0, 0)
        if action == "pickup":
            # (the hand goes right down to the floor, and comes up holding it)
            # (bent well over, the arm down and a little forward so the hand comes to the floor before the knee: an upper arm's turn
            # is on top of the lean, which carries it back, so it turns forward by the lean as well)
            s["upperarm_r"], s["lowerarm_r"] = (2 - 74 * k, 1.5, 0), (-8 + 4 * k, 0, 0)
            torso, head = (58 * k, 0, 0), (6 * k, 0, 0)
        elif action == "treat":
            # (both hands forward over the patient, working)
            w_ = math.sin(math.pi * frame / 2) if 3 <= frame <= 10 else 0.0
            s["upperarm_r"], s["lowerarm_r"] = (2 - 68 * k, 1.5, 0), (-8 - 22 * k + 10 * w_, 0, 0)
            s["upperarm_l"], s["lowerarm_l"] = (2 - 64 * k, -1.5, 0), (-8 - 26 * k - 10 * w_, 0, 0)
            torso, head = (48 * k, 0, 0), (10 * k, 0, 0)
    elif action in ("sit", "seated", "situp"):
        # sat at a console: the thighs level, the shins down, the forearms forward over the board; seated, the hands work it
        k = 1.0 if action == "seated" else min(1.0, frame / 4)
        k = k if action != "situp" else 1 - k
        k = k * k * (3 - 2 * k)
        work = math.sin(ph_) if action == "seated" else 0.0
        for sfx in ("_l", "_r"):
            side = 1 if sfx == "_l" else -1
            s["thigh" + sfx], s["calf" + sfx], s["foot" + sfx] = (-86 * k, -side * 4 * k, 0), (86 * k, 0, 0), (0, 0, 0)
            s["upperarm" + sfx] = (2 - 22 * k, -side * 1.5 + side * 6 * k, 0)
            s["lowerarm" + sfx] = (-8 - 55 * k + side * 7 * work, 0, side * 15 * k)
        torso, head = (6 * k, 0, 0), (10 * k + 2 * work, 0, 0)
    elif action == "scan":
        # the tricorder comes up in the left hand, sweeps side to side under the eyes, and goes down
        e = (0.4, 0.8, 1, 1, 1, 1, 1, 1, 0.7, 0.3)[min(frame, 9)]
        sweep = math.sin(math.pi * (frame - 2) / 3) if 2 <= frame <= 8 else 0.0
        s["upperarm_l"] = (2 - 40 * e, -1.5, -60 * e)
        s["lowerarm_l"] = (-8 - 98 * e, 0, 30 * e + 10 * sweep)
        # (the forearm turned so the palm faces up: the tricorder lies on it, its screen to the eyes, not hanging under the hand)
        PRE_TWIST["lowerarm_l"] = 90 * e
        torso, head = (4 * e, 0, 6 * sweep), (16 * e, 0, 8 * sweep)
    elif action == "reach":
        # the right hand goes out at chest height to touch a panel or take a thing, and comes back
        e = (0.35, 0.8, 1, 1, 0.6, 0.2)[min(frame, 5)]
        s["upperarm_r"] = (2 - 72 * e, 1.5 - 4 * e, 0)
        s["lowerarm_r"] = (-8 - 6 * e, 0, 0)
        torso, head = (8 * e, 0, -4 * e), (6 * e, 0, 0)
    elif action == "hail":
        # the right hand comes to the combadge on the left breast, taps it, and goes down
        e = (0.5, 1, 1, 1, 0.4)[min(frame, 4)]
        # (a bone's own axis is its y: x swings an arm forward, z across the body, y twists it)
        s["upperarm_r"] = (2 - 34 * e, 1.5, 62 * e)
        s["lowerarm_r"] = (-8 - 130 * e, 0, 30 * e)
        head = (8 * e, 0, 6 * e)
    elif action == "point":
        # the right arm comes up and points ahead, the index finger out, holds, and goes down
        e = (0.5, 1, 1, 1, 0.45)[min(frame, 4)]
        s["upperarm_r"] = (2 - 86 * e, 0, FIRE_TWIST * e)
        TWISTED.add("upperarm_r")
        s["lowerarm_r"] = (-8 + 6 * e, 0, 0)
        head = (0, 0, 4 * e)
    elif action == "stagger":
        # hit: knocked back a step, the arms thrown out, and recovering
        e = (0.7, 1, 0.75, 0.4, 0.12)[min(frame, 4)]
        for sfx in ("_l", "_r"):
            side = 1 if sfx == "_l" else -1
            s["upperarm" + sfx] = (2 - 18 * e, -side * (1.5 + 30 * e), 0)
            s["lowerarm" + sfx] = (-8 - 30 * e, 0, 0)
        s["thigh_r"], s["calf_r"] = (18 * e, 0, 0), (24 * e, 0, 0)
        torso, head = (-14 * e, 0, 6 * e), (-14 * e, 0, 0)
    elif action in ("rifle_fire", "rifle_lower", "rifle_stand", "rifle_walk", "rifle_holster"):
        # the rifle: at the ready, both hands on it across the body at the waist; aimed, the stock at the shoulder and the left hand
        # forward on the grip under the barrel; lowered, from the aim to the ready; put away, from the ready to the hands at the sides
        ready = {"upperarm_r": (-12, 1.5, 15), "lowerarm_r": (-75, 0, 10), "upperarm_l": (-28, -1.5, -35), "lowerarm_l": (-85, 0, 0)}
        # (the right elbow down and bent, the hand at the shoulder; the left arm reaching out along the barrel)
        aim = {"upperarm_r": (-42, 0, FIRE_TWIST), "lowerarm_r": (-72, 0, 0), "upperarm_l": (-72, -1.5, -38), "lowerarm_l": (-28, 0, 0)}
        rest = {"upperarm_r": (2, 1.5, 0), "lowerarm_r": (-8, 0, 0), "upperarm_l": (2, -1.5, 0), "lowerarm_l": (-8, 0, 0)}
        def blend(a_, b_, k_):
            return {n: tuple(x + (y - x) * k_ for x, y in zip(a_[n], b_[n])) for n in a_}
        if action == "rifle_fire":
            k_ = (0.6, 1, 1, 0.85)[min(frame, 3)]
            pose_ = blend(ready, aim, k_)
            torso, head = (-2, 0, -4 * k_), (6 * k_, 0, 6 * k_)
        elif action == "rifle_lower":
            pose_ = blend(aim, ready, min(frame, 2) / 2)
        elif action == "rifle_holster":
            pose_ = blend(ready, rest, min(frame, 2) / 2)
        else:
            pose_ = ready
        s.update(pose_)
        if any(v[2] for n, v in pose_.items() if n == "upperarm_r") and action in ("rifle_fire", "rifle_lower"):
            TWISTED.add("upperarm_r")
    elif action == "throw":
        # an overhand throw: the arm winds back, comes over the shoulder, lets go at the top and follows through
        ux, lx, tz = ((45, -100, 14), (-30, -115, 6), (-120, -25, -8), (-75, -10, -14), (-25, -10, -6))[min(frame, 4)]
        s["upperarm_r"], s["lowerarm_r"] = (ux, 1.5, 0), (lx, 0, 0)
        s["upperarm_l"], s["lowerarm_l"] = (-40 + 0.2 * ux, -1.5, -10), (-30, 0, 0)
        torso, head = (6 if frame >= 2 else -4, 0, tz), (2, 0, -tz / 2)
    elif action == "strike":
        # the baton (or an enemy's weapon) raised high, brought down and across, and recovering
        ux, lx, tx = ((-150, -60, -4), (-120, -40, 2), (-70, -10, 12), (-40, -10, 8), (-15, -10, 2))[min(frame, 4)]
        s["upperarm_r"], s["lowerarm_r"] = (ux, 1.5, 0), (lx, 0, 0)
        torso, head = (tx, 0, -6 if frame >= 2 else 4), (4, 0, 0)
    elif action == "block":
        # both forearms up across the face, held, and down
        e = (0.6, 1, 1, 0.45)[min(frame, 3)]
        s["upperarm_l"], s["lowerarm_l"] = (2 - 82 * e, -1.5, -55 * e), (-8 - 100 * e, 0, 0)
        s["upperarm_r"], s["lowerarm_r"] = (2 - 82 * e, 1.5, 55 * e), (-8 - 100 * e, 0, 0)
        torso, head = (-4 * e, 0, 0), (-6 * e, 0, 0)
    elif action == "dormant":
        head, neck, torso = (24, 0, 0), (12, 0, 0), (4, 0, 0)
        for sfx in ("_l", "_r"):
            s["lowerarm" + sfx] = (-2, 0, 0)
    elif action == "awaken":
        k = 1 - frame / 3
        head, neck, torso = (24 * k, 0, 10 * math.sin(math.pi * frame / 3)), (12 * k, 0, 0), (4 * k, 0, 0)
    elif action in FALLS:
        back_keys, front_keys, _ = FALLS[action]
        keys = back_keys if FALL["back"] else front_keys
        i_ = len(keys) - 1 if action == "down" else min(frame, len(keys) - 1)
        k_ = keys[i_]
        for n, (sfx, side) in enumerate((("_l", 1), ("_r", -1))):
            bend, knee, out = k_["legs"][n]
            s["thigh" + sfx] = (-bend, -side * out, 0)
            s["calf" + sfx] = (knee, 0, 0)
            fwd_, spread = k_["arms"][n]
            s["upperarm" + sfx] = (fwd_, -side * spread, 0)
            s["lowerarm" + sfx] = (k_["fore"][n], 0, 0)
        torso = (k_["torso"], 0, 0)
        head = (k_["head"][0], 0, k_["head"][1])
        FALL.update(tilt=k_["P"], face=k_["face"], anchor=k_["anchor"], key=i_)
    elif action == "talk":
        lift = 0.5 - 0.5 * math.cos(ph_)
        s["upperarm_l"] = (-8 - 10 * lift, -12 - 14 * lift, 0)
        s["lowerarm_l"] = (-70 - 20 * lift, 0, 35 + 12 * math.sin(ph_))
        head = (-5 * math.sin(2 * ph_), 0, 4 * math.sin(ph_))
        torso = (-1.5 * lift, 0, 3 * lift)
    def wanted(k):
        return only is None or k in only
    # (on top of the actor's stand, an upper arm turns as if its collarbone stood at rest: the actor's lowered collarbone would
    # otherwise aim a raised arm at the floor; every other turn is the bone's own, after its parent's, as at rest)
    carried = {} if only is not None else None
    if carried is not None:
        bpy.context.view_layer.update()

    def turn(n, e, base=None, order="XYZ"):
        if carried is not None and n.startswith("upperarm"):
            set_rot_carried(n, e, carried, base, order)
        else:
            set_rot(n, e, base, order)
    if wanted("torso"):
        for name in ("spine_01", "spine_02", "spine_03"):
            turn(name, tuple(a / 3 for a in torso))
    if wanted("neck"):
        turn("neck_01", neck)
    if wanted("head"):
        turn("head", head)
    for name, e in s.items():
        if wanted(name):
            base = BASE.get(name)
            if name in PRE_TWIST:
                base = base if base is not None else Matrix.Identity(3)
                base = Matrix.Rotation(math.radians(PRE_TWIST[name]), 3, (base @ direction(name)).normalized()) @ base
            turn(name, e, base, "ZYX" if name in TWISTED else "XYZ")
    if wanted("fingers") or only is not None:
        curl_fingers(action)
    if wanted("bob"):
        rig.location = (0, 0, bob)


# ---- the camera: orthographic, looking down at `pitch`, the feet on the cell's `feet` row ----
pitch = math.radians(R.get("pitch", 14))
S = float(R["viewHeight"])
w_px, h_px = R["cell"]
cam_data = bpy.data.cameras.new("cam")
cam_data.type = "ORTHO"
cam_data.ortho_scale = S * max(1.0, w_px / h_px)
cam = bpy.data.objects.new("cam", cam_data)
bpy.context.collection.objects.link(cam)
scene.camera = cam
c = (R["feet"] - 0.5) * S / math.cos(pitch)
fwd = (0, math.cos(pitch), -math.sin(pitch))
cam.location = (0, -fwd[1] * 20, c - fwd[2] * 20)
cam.rotation_euler = (math.pi / 2 - pitch, 0, 0)
cam_data.clip_start, cam_data.clip_end = 0.1, 60

from bpy_extras.object_utils import world_to_camera_view  # noqa: E402


def portrait_camera(on):
    """A head-and-shoulders portrait: a long lens at the face, square; or back to the sprite camera."""
    if on:
        cam_data.type = "PERSP"
        cam_data.lens = 85
        cam_data.sensor_fit = "HORIZONTAL"
        scene.render.resolution_x = scene.render.resolution_y = 160
        bpy.context.view_layer.update()
        hw = rig.matrix_world @ rig.pose.bones["head"].head
        face = hw + Vector((0, 0, 0.035 * float(C["height"])))
        cam.location = face + Vector((0, -1.35, 0.05))
        cam.rotation_euler = (Vector((0, 0, -1)).rotation_difference(face - cam.location)).to_euler()
    else:
        cam_data.type = "ORTHO"
        scene.render.resolution_x, scene.render.resolution_y = R["cell"][0] // PIXEL, R["cell"][1] // PIXEL
        cam.location = (0, -fwd[1] * 20, c - fwd[2] * 20)
        cam.rotation_euler = (math.pi / 2 - pitch, 0, 0)


# (what each prop shows for: the phaser while it fires and comes down, the shield while it flares)
PROPS = [(("fire", "lower"), list(PHASER_PARTS)), (("scan",), list(TRICORDER_PARTS)), (("treat",), list(HYPO_PARTS)),
         (("shield",), [SHIELD] if SHIELD else [])]
if "rifle" in WEAPON_PROPS:
    PROPS += [(("rifle_fire", "rifle_lower", "rifle_stand", "rifle_walk", "rifle_holster"), WEAPON_PROPS["rifle"][0]),
              (("throw",), WEAPON_PROPS["grenade"][0]), (("strike",), WEAPON_PROPS["baton"][0])]
if "enemy" in WEAPON_PROPS:
    PROPS += [(("fire", "rifle_fire", "strike", "idle", "awaken", "shield", "dormant"), WEAPON_PROPS["enemy"][0])]
# (where a beam leaves the weapon each firing job uses: the phaser's emitter, the rifle's muzzle, an enemy's weapon's)
MUZZLE_OF = {"fire": EMITTER, "rifle_fire": WEAPON_PROPS.get("rifle", (None, {}))[1].get("muzzle")}
if "enemy" in WEAPON_PROPS:
    MUZZLE_OF = {"fire": WEAPON_PROPS["enemy"][1].get("muzzle"), "rifle_fire": WEAPON_PROPS["enemy"][1].get("muzzle")}
done = []
muzzles = {}
hands = {}
for job in P["jobs"]:
    # (MakeHuman faces the camera, clock 6; 3 faces right: the figure turns 180 - 30 x clock degrees)
    for actions, objs in PROPS:
        for o in objs:
            o.hide_render = job["action"] not in actions
    if RIFLE_IK is not None:
        RIFLE_IK.influence = 1.0 if job["action"] in RIFLE_HELD else 0.0
    portrait_camera(job["action"] == "portrait")
    n = job["frames"]
    # (a slump and a blast always end on the back)
    FALL["back"] = job["action"] in ("slump", "thrown") or falls_back(job["clock"])
    for name in ("seat", "knees"):
        FALL.pop(name, None)
    for f in range(n):
        # (a turn eases from its clock to toClock; getting up is the fall played backwards: posed forward, written last to first)
        act = {"portrait": "stand", "shield": "stand", "turn": "stand", "getup": "fall"}.get(job["action"], job["action"])
        pose(act, f / n, f)
        if "toClock" in job:
            k = f / max(1, n - 1)
            turn_rig(job["clock"] + (job["toClock"] - job["clock"]) * k * k * (3 - 2 * k))
        else:
            turn_rig(job["clock"])
        if MEDKIT is not None:
            # (hidden while the figure is set down on the floor, which would find it there)
            for o in MEDKIT[1]:
                o.hide_render = True
        if job["action"] in GROUNDED:
            bpy.context.view_layer.update()
            rig.location.z -= lowest_point()
        settle(job)
        if MEDKIT is not None and job["action"] == "treat" and f in MEDKIT_FRAMES:
            bpy.context.view_layer.update()
            floor_place(MEDKIT[0])
            for o in MEDKIT[1]:
                o.hide_render = False
        if job["action"] == "shield" and SHIELD:
            SHIELD_STRENGTH.default_value = (0.6, 1.4, 0.8, 0.25)[f % 4]
            if SHIELD_W is not None:
                SHIELD_W.default_value = f * 0.37
        bpy.context.view_layer.update()
        if job["action"] == "portrait":
            portrait_camera(True)
            bpy.context.view_layer.update()
        emitter_ = MUZZLE_OF.get(job["action"])
        if emitter_ is not None and f == job.get("muzzleFrame", 2):
            # (where the beam leaves the sprite: the emitter's pixel in the cell, the feet being the cell's centre column on the `feet` row)
            v = world_to_camera_view(scene, cam, emitter_.matrix_world.translation)
            px, py = v.x * R["cell"][0], (1 - v.y) * R["cell"][1]
            muzzles[str(job["anim"])] = [round(px - R["cell"][0] / 2, 1), round(R["feet"] * R["cell"][1] - py, 1), f]
        if job["action"] in PROP_GONE:
            for actions, objs in PROPS:
                if job["action"] in actions:
                    for o in objs:
                        o.hide_render = f in PROP_GONE[job["action"]]
        if job["action"] in HAND_FRAMES:
            # (the palm: a little along the hand from its root, as a fraction of the cell from its top left)
            hb = rig.pose.bones["hand_r"]
            v = world_to_camera_view(scene, cam, rig.matrix_world @ hb.head.lerp(hb.tail, 0.6))
            hands.setdefault(str(job["anim"]), [None] * n)[f] = [round(v.x, 4), round(1 - v.y, 4)] if f in HAND_FRAMES[job["action"]] else None
        scene.render.filepath = os.path.join(OUT, f"{job['anim']}_{n - 1 - f if job['action'] == 'getup' else f}.png")
        bpy.ops.render.render(write_still=True)
        done.append(scene.render.filepath)

with open(os.path.join(OUT, "done.json"), "w") as fh:
    json.dump({"frames": len(done), "muzzles": muzzles, **({"hands": hands} if hands else {}), **({"walkStride": round(WALK_STRIDE, 4)} if WALK_STRIDE else {}),
               **({"runStride": round(RUN_STRIDE, 4)} if RUN_STRIDE else {})}, fh)
print(f"figure: wrote {len(done)} frames to {OUT}")
