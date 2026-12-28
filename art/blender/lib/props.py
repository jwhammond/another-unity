# SPDX-License-Identifier: GPL-3.0-or-later
"""
The kit and the weapons, as small meshes both the characters (art/blender/character/figure.py) and the inventory icons
(art/blender/props/item_icons.py) are made from, so a held thing and its icon are the same thing.

Each builder makes its parts in metres with the grip at the origin, where the right palm closes on it: +Y is forward (a barrel's
or a blade's way), +Z up, +X to the holder's left. It returns (parts, points): `points` names places on it in the same space:
`muzzle`, where a beam leaves it; `support`, where a second hand holds it.
"""
import math

import bmesh
import bpy
from mathutils import Matrix, Vector

try:
    from .silhouettes import PARTS
except ImportError:
    # (the measured pieces are kept out of the public repository, being traced from Elite Force's models: without them each weapon is a
    # plain stand-in, stand_in())
    PARTS = {}


def _srgb(hex_colour):
    h = hex_colour.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple((v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4) for v in c) + (1.0,)


_MATS = {}


def mat(name, colour, rough=0.5, metal=0.0, emit=None, glow=1.5):
    """A plain surface (shared by name): `emit`, a colour it glows faintly in, `glow` strong."""
    key = (name, colour, rough, metal, emit, glow)
    if key in _MATS:
        return _MATS[key]
    m = bpy.data.materials.new(f"prop_{name}")
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = _srgb(colour)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit:
        b.inputs["Emission Color"].default_value = _srgb(emit)
        b.inputs["Emission Strength"].default_value = glow
    else:
        _wear(m, b, colour, rough)
    _MATS[key] = m
    return m


def _wear(m, b, colour, rough):
    """Use, as Elite Force's painted metal shows it: grime in the creases (ambient occlusion), edges rubbed brighter (pointiness), a
    mottle of dirt, and fine scratches that roughen it unevenly. All procedural, in the object's own space, so a prop needs no UVs."""
    nt, L = m.node_tree, m.node_tree.links
    co = nt.nodes.new("ShaderNodeTexCoord")
    base = nt.nodes.new("ShaderNodeRGB")
    base.outputs[0].default_value = _srgb(colour)
    # (a mottle: the colour a shade darker or lighter in soft patches)
    mottle = nt.nodes.new("ShaderNodeTexNoise")
    mottle.inputs["Scale"].default_value = 60.0
    mottle.inputs["Detail"].default_value = 6.0
    L.new(co.outputs["Object"], mottle.inputs["Vector"])
    mramp = nt.nodes.new("ShaderNodeMapRange")
    mramp.inputs["To Min"].default_value, mramp.inputs["To Max"].default_value = 0.82, 1.08
    L.new(mottle.outputs["Fac"], mramp.inputs["Value"])
    dirty = nt.nodes.new("ShaderNodeMix")
    dirty.data_type, dirty.blend_type = "RGBA", "MULTIPLY"
    dirty.inputs["Factor"].default_value = 1.0
    L.new(base.outputs[0], dirty.inputs["A"])
    L.new(mramp.outputs["Result"], dirty.inputs["B"])
    # (grime in the creases: darker where little light reaches)
    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.inputs["Distance"].default_value = 0.008
    aor = nt.nodes.new("ShaderNodeMapRange")
    aor.inputs["To Min"].default_value, aor.inputs["To Max"].default_value = 0.45, 1.0
    L.new(ao.outputs["AO"], aor.inputs["Value"])
    grime = nt.nodes.new("ShaderNodeMix")
    grime.data_type, grime.blend_type = "RGBA", "MULTIPLY"
    grime.inputs["Factor"].default_value = 1.0
    L.new(dirty.outputs["Result"], grime.inputs["A"])
    L.new(aor.outputs["Result"], grime.inputs["B"])
    # (panel seams, as Elite Force's paint has them: a grid of thin dark lines projected from all three sides, each weighted by how
    # squarely a face looks that way, so they wrap every face without stretching)
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep_n = nt.nodes.new("ShaderNodeSeparateXYZ")
    L.new(geo.outputs["Normal"], sep_n.inputs[0])
    sep_p = nt.nodes.new("ShaderNodeSeparateXYZ")
    L.new(co.outputs["Object"], sep_p.inputs[0])
    seams = None
    for axis, (u, v) in (("X", ("Y", "Z")), ("Y", ("X", "Z")), ("Z", ("X", "Y"))):
        uv = nt.nodes.new("ShaderNodeCombineXYZ")
        L.new(sep_p.outputs[u], uv.inputs["X"])
        L.new(sep_p.outputs[v], uv.inputs["Y"])
        brick = nt.nodes.new("ShaderNodeTexBrick")
        brick.inputs["Scale"].default_value = 22.0
        brick.inputs["Mortar Size"].default_value = 0.012
        brick.inputs["Brick Width"].default_value = 1.6
        brick.inputs["Row Height"].default_value = 0.6
        brick.inputs["Color1"].default_value = brick.inputs["Color2"].default_value = (1, 1, 1, 1)
        brick.inputs["Mortar"].default_value = (0.55, 0.55, 0.55, 1)
        L.new(uv.outputs[0], brick.inputs["Vector"])
        w = nt.nodes.new("ShaderNodeMath")
        w.operation = "ABSOLUTE"
        L.new(sep_n.outputs[axis], w.inputs[0])
        part = nt.nodes.new("ShaderNodeMixRGB")
        part.blend_type = "MIX"
        part.inputs["Color1"].default_value = (0, 0, 0, 1)
        L.new(w.outputs[0], part.inputs["Fac"])
        L.new(brick.outputs["Color"], part.inputs["Color2"])
        if seams is None:
            seams = part
        else:
            add = nt.nodes.new("ShaderNodeMixRGB")
            add.blend_type = "ADD"
            add.inputs["Fac"].default_value = 1.0
            L.new(seams.outputs[0], add.inputs["Color1"])
            L.new(part.outputs[0], add.inputs["Color2"])
            seams = add
    # (the three weights sum to between 1 and 1.7: brought back to 1 where there is no seam)
    norm = nt.nodes.new("ShaderNodeMapRange")
    norm.inputs["From Min"].default_value, norm.inputs["From Max"].default_value = 0.9, 1.6
    norm.inputs["To Min"].default_value, norm.inputs["To Max"].default_value = 0.6, 1.0
    L.new(seams.outputs[0], norm.inputs["Value"])
    seamed = nt.nodes.new("ShaderNodeMix")
    seamed.data_type, seamed.blend_type = "RGBA", "MULTIPLY"
    seamed.inputs["Factor"].default_value = 1.0
    L.new(grime.outputs["Result"], seamed.inputs["A"])
    L.new(norm.outputs["Result"], seamed.inputs["B"])
    grime = seamed
    # (the edges rubbed bright, where the paint has worn)
    edge = nt.nodes.new("ShaderNodeMapRange")
    edge.inputs["From Min"].default_value, edge.inputs["From Max"].default_value = 0.58, 0.7
    edge.inputs["To Min"].default_value, edge.inputs["To Max"].default_value = 0.0, 0.35
    L.new(geo.outputs["Pointiness"], edge.inputs["Value"])
    worn = nt.nodes.new("ShaderNodeMix")
    worn.data_type, worn.blend_type = "RGBA", "MIX"
    L.new(edge.outputs["Result"], worn.inputs["Factor"])
    L.new(grime.outputs["Result"], worn.inputs["A"])
    # (worn toward a brighter shade of its own colour, not toward grey, so a dark gun stays dark and a red stays red)
    worn.inputs["B"].default_value = tuple(min(1.0, c * 1.9 + 0.04) for c in _srgb(colour)[:3]) + (1.0,)
    L.new(worn.outputs["Result"], b.inputs["Base Color"])
    # (fine scratches: the roughness uneven in thin streaks)
    scratch = nt.nodes.new("ShaderNodeTexNoise")
    scratch.inputs["Scale"].default_value = 400.0
    scratch.inputs["Detail"].default_value = 2.0
    L.new(co.outputs["Object"], scratch.inputs["Vector"])
    sr = nt.nodes.new("ShaderNodeMapRange")
    sr.inputs["To Min"].default_value, sr.inputs["To Max"].default_value = max(0.05, rough - 0.12), min(1.0, rough + 0.15)
    L.new(scratch.outputs["Fac"], sr.inputs["Value"])
    L.new(sr.outputs["Result"], b.inputs["Roughness"])


def box(name, material, size, at=(0, 0, 0), bevel=0.2, rot=(0, 0, 0)):
    """A bevelled box `size` metres across (x, y, z), its centre at `at`, turned by `rot` degrees."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel * min(size), segments=2, affect="EDGES")
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(material)
    ob = bpy.data.objects.new(name, me)
    ob.location = at
    ob.rotation_euler = tuple(math.radians(r) for r in rot)
    bpy.context.collection.objects.link(ob)
    return ob


def rod(name, material, radius, length, at, axis="y", vertices=16):
    """A cylinder `length` long along `axis`, its centre at `at`."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=vertices, radius1=radius, radius2=radius, depth=length)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(material)
    ob = bpy.data.objects.new(name, me)
    ob.location = at
    ob.rotation_euler = {"x": (0, math.radians(90), 0), "y": (math.radians(90), 0, 0), "z": (0, 0, 0)}[axis]
    bpy.context.collection.objects.link(ob)
    return ob


def slab(name, material, x, y0, y1, z_near, z_far, bevel=0.0025):
    """A block `x` wide, from y0 to y1, its bottom at z 0 and its top sloping from z_near (at y0) up to z_far (at y1)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= x
        y = y0 if v.co.y < 0 else y1
        top = v.co.z > 0
        v.co.y = y
        v.co.z = (z_near if y == y0 else z_far) if top else 0.0
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=2, affect="EDGES")
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(material)
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    return ob


def placed(ob, frame, local, rot=Matrix.Identity(3)):
    """Puts `ob` at `local` in a frame (a 4x4: a face's own axes), turned as the frame is."""
    ob.matrix_basis = frame @ Matrix.Translation(local) @ rot.to_4x4()
    return ob


def octahedron(name, material, radius, height):
    """A double point (two four-sided pyramids base to base), `radius` across its middle and `height` tall, centred on the origin."""
    bm = bmesh.new()
    mid = [bm.verts.new((radius * math.cos(a), radius * math.sin(a), 0)) for a in (0, math.pi / 2, math.pi, 3 * math.pi / 2)]
    top, bottom = bm.verts.new((0, 0, height / 2)), bm.verts.new((0, 0, -height / 2))
    for i in range(4):
        bm.faces.new((mid[i], mid[(i + 1) % 4], top))
        bm.faces.new((mid[(i + 1) % 4], mid[i], bottom))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(material)
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    return ob


def _place(px, pz, length, origin, angle):
    """A point in the measurements' frame (forward, up, in lengths) in metres from the grip, the whole turned up by `angle` degrees about it."""
    y, z = (px - origin[0]) * length, (pz - origin[1]) * length
    a = math.radians(-angle)
    return y * math.cos(a) - z * math.sin(a), y * math.sin(a) + z * math.cos(a)


def at(px, pz, length, origin=(0.0, 0.0), angle=0.0, x=0.0):
    """A point in the measurements' frame as a location (x across, forward, up) in metres from the grip."""
    y, z = _place(px, pz, length, origin, angle)
    return (x, y, z)


R2 = 1 / math.sqrt(2)
# (each view's plane: a point on it in the model's frame (forward, across, up), and the way its prism runs through the model)
_VIEW_PLANES = {
    "side": (lambda u, v: Vector((u, 0, v)), Vector((0, 1, 0))),
    "top": (lambda u, v: Vector((u, v, 0)), Vector((0, 0, 1))),
    "front": (lambda u, v: Vector((0, u, v)), Vector((1, 0, 0))),
    "diag_a": (lambda u, v: Vector((u, v * R2, v * R2)), Vector((0, -R2, R2))),
    "diag_b": (lambda u, v: Vector((u, -v * R2, v * R2)), Vector((0, R2, R2))),
}


def _prism(poly, on_plane, along):
    """A silhouette run right through the model: its outline on its plane, pushed out two lengths either way along `along`."""
    bm = bmesh.new()
    vs = [bm.verts.new(on_plane(u, v) - along * 2) for u, v in poly]
    face = bm.faces.new(vs)
    ext = bmesh.ops.extrude_face_region(bm, geom=[face])
    bmesh.ops.translate(bm, verts=[e for e in ext["geom"] if isinstance(e, bmesh.types.BMVert)], vec=along * 4)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4], quad_method="BEAUTY", ngon_method="EAR_CLIP")
    me = bpy.data.meshes.new("prism")
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new("prism", me)
    bpy.context.collection.objects.link(ob)
    return ob


def _boolean(target, tool, operation):
    """`target` cut by `tool` (INTERSECT or DIFFERENCE), applied; the tool removed."""
    mod = target.modifiers.new("cut", "BOOLEAN")
    mod.operation, mod.solver, mod.object = operation, "EXACT", tool
    # (steadier with pieces that aren't quite closed)
    mod.use_hole_tolerant = True
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(target.evaluated_get(dg))
    target.modifiers.clear()
    old = target.data
    target.data = me
    bpy.data.meshes.remove(old)
    bpy.data.meshes.remove(tool.data)


def _cube(lo, hi):
    """A box from corner `lo` to corner `hi`, as an object."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector(tuple(lo[i] + (hi[i] - lo[i]) * (v.co[i] + 0.5) for i in range(3)))
    me = bpy.data.meshes.new("box")
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new("box", me)
    bpy.context.collection.objects.link(ob)
    return ob


def _to_prop(ob, length, origin):
    """A mesh made in the measurements' frame (forward, across to the left, up, in lengths) moved into the prop's own: across, forward
    and up in metres from the grip at `origin` (forward, up). The measurements' left is the prop's -X, so it is turned, not mirrored."""
    me = ob.data
    for v in me.vertices:
        fx, fy, fz = v.co
        v.co = Vector((-fy * length, (fx - origin[0]) * length, (fz - origin[1]) * length))
    me.update()


# (each side a piece may be seen from: the axis its viewer is along, and which way)
_CLEAR = {"top": (2, 1), "bottom": (2, -1), "left": (1, -1), "right": (1, 1), "front": (0, 1), "back": (0, -1)}


def _bounds(me):
    return [min(v.co[i] for v in me.vertices) for i in range(3)], [max(v.co[i] for v in me.vertices) for i in range(3)]


def _volume(me):
    bm = bmesh.new()
    bm.from_mesh(me)
    v = abs(bm.calc_volume())
    bm.free()
    return v


def _cut_away(target, tool):
    """`tool` cut out of `target`, unless that leaves nothing or goes wrong. The exact solver now and then adds the tool instead, or
    throws away most of the target; but a cut never makes a thing bigger, nor takes away more than the tool holds. The tool goes
    either way."""
    keep = target.data.copy()
    (lo, hi) = _bounds(keep)
    before, most = _volume(keep), _volume(tool.data)
    _boolean(target, tool, "DIFFERENCE")
    me = target.data
    grew = len(me.vertices) and (any(a < b - 1e-5 for a, b in zip(_bounds(me)[0], lo)) or any(a > b + 1e-5 for a, b in zip(_bounds(me)[1], hi)))
    # (a tool not quite closed measures small: so only a loss past it that is also most of the thing counts)
    gone = before - _volume(me)
    lost = gone > most * 1.02 + 1e-9 and gone > before * 0.4
    if len(me.polygons) < 4 or grew or lost:
        target.data = keep
        bpy.data.meshes.remove(me)
    else:
        bpy.data.meshes.remove(keep)


def _sweep(ob, axis, toward, scale=1.0):
    """`ob` swept three lengths along `axis` (`toward` +1 or -1): the convex hull of it and of it moved, as an object; `scale` draws
    it in about its middle first (a plate's recess keeps its rim)."""
    d = Vector((0, 0, 0))
    d[axis] = 3.0 * toward
    vs = [v.co.copy() for v in ob.data.vertices]
    mid = sum(vs, Vector()) / len(vs)
    bm = bmesh.new()
    for c in vs:
        c = mid + (c - mid) * scale
        bm.verts.new(c)
        bm.verts.new(c + d)
    bmesh.ops.convex_hull(bm, input=list(bm.verts))
    # (convex_hull leaves the points inside it behind, loose)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    me = bpy.data.meshes.new("sweep")
    bm.to_mesh(me)
    bm.free()
    sw = bpy.data.objects.new("sweep", me)
    bpy.context.collection.objects.link(sw)
    return sw


def stand_in(prop, length, origin, rough=0.35, metal=0.5):
    """A weapon without its measured pieces (lib/silhouettes.py is local only): a plain body along its length and a grip under the
    grip's place, the right size, so it is held and fired from where the real one is."""
    m = mat(f"{prop}_stand_in", GUNMETAL, rough, metal)
    body = box(f"{prop}_body", m, (0.16 * length, length, 0.22 * length), at(0.5, 0.33, length, origin), 0.15)
    grip = box(f"{prop}_grip", m, (0.12 * length, 0.12 * length, 0.3 * length), at(origin[0], 0.15, length, origin), 0.2)
    return [body, grip]


def parts(prop, length, origin, rough=0.35, metal=0.5, skip=lambda part: False):
    """A weapon built from its measured pieces (silhouettes.py PARTS), each its own object: its box carved down to what all its
    silhouettes share; where a smaller piece sits in a bigger one, the bigger one cut away round it (carving fills hollows, and the
    keys sunk in a recess would be buried); its faces coloured by the stretch of it they sit in, a piece lit from within glowing."""
    if prop not in PARTS:
        return stand_in(prop, length, origin, rough, metal)
    carved = []
    for k, part in enumerate(PARTS[prop]):
        if skip(part):
            continue
        # (a box at least a little thick each way, so a flat piece still has a body)
        lo, hi = [list(c) for c in part["box"]]
        for i in range(3):
            if hi[i] - lo[i] < 0.006:
                mid = (hi[i] + lo[i]) / 2
                lo[i], hi[i] = mid - 0.003, mid + 0.003
        pad = 0.002
        body = _cube([c - pad for c in lo], [c + pad for c in hi])
        for view, poly in part["views"].items():
            on_plane, along = _VIEW_PLANES[view]
            keep = body.data.copy()
            _boolean(body, _prism(poly, on_plane, along), "INTERSECT")
            # (a cut that leaves nothing, a sliver lost between pixels: that view passed over)
            if len(body.data.polygons) < 4:
                old = body.data
                body.data = keep
                bpy.data.meshes.remove(old)
            else:
                bpy.data.meshes.remove(keep)
        volume = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2])
        carved.append((volume, k, part, body, (lo, hi)))
    # (and where Elite Force shows a piece from a side, nothing in front of it there: carving fills hollows, so the piece swept out to
    # that side is cleared from every other piece not itself seen from there; only along its thinnest way, which is the way what it
    # lies on faces, so a slanted plate seen edge-on from the others clears nothing). Before the overlaps are cut, so a piece cleared
    # away leaves no hole where it was)
    for _, k, part, body, (lo, hi) in carved:
        thin = min(range(3), key=lambda i: hi[i] - lo[i])
        for side in part.get("seen", ()):
            axis, toward = _CLEAR[side]
            if axis != thin:
                continue
            for _, j, opart, other, (olo, ohi) in carved:
                # (a piece itself seen from that side is truly in front and stays; but nothing lies over a plate that shows)
                if j == k or opart.get("flat") or (side in opart.get("seen", ()) and not part.get("flat")) or not all(olo[i] < hi[i] or (i == axis and toward > 0) for i in range(3)) \
                        or not all(lo[i] < ohi[i] or (i == axis and toward < 0) for i in range(3)):
                    continue
                _cut_away(other, _sweep(body, axis, toward, 0.9 if part.get("flat") else 1.0))
    carved.sort(key=lambda c: c[0])
    for i, (_, _, spart, small, (slo, shi)) in enumerate(carved):
        # (a flat plate is painted on: carved from a slanted plate's views it is a wedge, which would gouge what it lies on)
        if spart.get("flat"):
            continue
        for _, _, _, big, (blo, bhi) in carved[i + 1:]:
            if all(slo[a] < bhi[a] and blo[a] < shi[a] for a in range(3)):
                tool = bpy.data.objects.new("tool", small.data.copy())
                bpy.context.collection.objects.link(tool)
                _cut_away(big, tool)
    obs = []
    for _, k, part, body, _ in sorted(carved, key=lambda c: c[1]):
        me = body.data
        me.materials.clear()
        cols = part["colours"]
        for start, colour in cols:
            if part["glow"]:
                # (matte, so it glows its own colour rather than catching white highlights)
                me.materials.append(mat(f"{prop}_glow{k}", colour, 0.7, emit=colour, glow=1.2))
            else:
                me.materials.append(mat(f"{prop}_{colour[1:]}", colour, rough, metal))
        for f in me.polygons:
            fx = f.center.x
            f.material_index = max(i for i, (start, _) in enumerate(cols) if start <= fx + 1e-6) if fx >= cols[0][0] else 0
        # (a plate whose picture is an oval on a bigger card: kept to that middle)
        if part.get("inset", 1.0) < 1.0:
            lo, hi = part["box"]
            mid = Vector(tuple((a + b) / 2 for a, b in zip(lo, hi)))
            for v in me.vertices:
                v.co = mid + (v.co - mid) * part["inset"]
        _to_prop(body, length, origin)
        body.name = f"{prop}_part{k}"
        obs.append(body)
    return obs


# (the look, after Elite Force's: dark gunmetal and pale grey metal, small glowing lights)
GUNMETAL, DARK, PALE = "#5c6066", "#2e3035", "#a8acb2"


# ---- the kit ----
def phaser():
    """A type-2 phaser, built piece by piece to Elite Force's: the long handle sweeping down and back into the head, the head's raised
    top with its glowing red pad between white side plates, two yellow keys on a step behind it, and the dark emitter at its nose."""
    L, o = 0.22, (0.2, 0.15)
    # (satin, not polished: Elite Force's is a matt dark grey)
    return parts("phaser", L, o, 0.6, 0.2), {"muzzle": at(1.0, 0.285, L, o)}


def tricorder():
    """A tricorder as the show's is, and A Final Unity's: open, its white lower half lying in the palm with a keypad of coloured keys and
    an amber readout on its sloping face, the grey hinge across its far end, and the lid standing up past upright with a green scan
    screen and a red one facing the holder, a dark sensor grille on its back."""
    white, grey, dark = mat("tri_white", "#d9dbd7", 0.45), mat("tri_grey", "#8a8e94", 0.4, 0.3), mat("tri_dark", "#2c2f34", 0.5)
    tray = mat("tri_tray", "#1c1e22", 0.6)
    keys = {
        "red": mat("tri_key_red", "#c8321f", 0.35, emit="#ff3a1a", glow=0.8),
        "yellow": mat("tri_key_yellow", "#e2b52a", 0.35, emit="#ffc22a", glow=0.8),
        "green": mat("tri_key_green", "#3aa84e", 0.35, emit="#3aff6a", glow=0.6),
        "blue": mat("tri_key_blue", "#3a6ec8", 0.35, emit="#3a8aff", glow=0.6),
        "grey": mat("tri_key_grey", "#9a9ea4", 0.4),
    }
    green_screen = mat("tri_screen_green", "#0f3a20", 0.3, emit="#1f8a48", glow=0.8)
    red_screen = mat("tri_screen_red", "#3a100c", 0.3, emit="#a02a1c", glow=0.8)
    green_trace = mat("tri_trace_green", "#5aff9a", 0.3, emit="#6affa8", glow=2.5)
    red_trace = mat("tri_trace_red", "#ff7a5a", 0.3, emit="#ff8a6a", glow=2.5)
    amber = mat("tri_amber", "#a86a10", 0.3, emit="#ffa02a", glow=1.2)

    W, Y0, Y1 = 0.070, -0.050, 0.052  # the lower half: its width and its near and far ends
    ZN, ZF = 0.019, 0.028  # its top, sloping up toward the hinge
    obs = []
    # (the lower half: a grey shell under a white top, so its sides show two tones as A Final Unity's do)
    obs.append(slab("tri_shell", grey, W + 0.002, Y0 - 0.001, Y1 + 0.001, 0.009, 0.011, 0.002))
    obs.append(slab("tri_body", white, W, Y0, Y1, ZN, ZF, 0.003))
    # (the keypad face: its own frame on the slope, x across, y up the slope, z out of it)
    slope = math.atan2(ZF - ZN, Y1 - Y0)
    face = Matrix.Translation((0, Y0, ZN)) @ Matrix.Rotation(slope, 4, "X")
    run = (Y1 - Y0) / math.cos(slope)
    obs.append(placed(box("tri_keypad", tray, (W - 0.012, run * 0.66, 0.002), (0, 0, 0), 0.3), face, (0, run * 0.40, 0.0006)))
    rows = (("red", "red", "grey", "grey"), ("yellow", "yellow", "grey", "grey"), ("green", "green", "blue", "grey"))
    for r, colours in enumerate(rows):
        for c, colour in enumerate(colours):
            x = -0.021 + c * 0.014
            obs.append(placed(box(f"tri_key{r}{c}", keys[colour], (0.011, 0.0075, 0.0028), (0, 0, 0), 0.35), face,
                              (x, run * 0.16 + r * 0.0125, 0.0018)))
    # (a long bar key across the bottom, and a small amber readout above the keys)
    obs.append(placed(box("tri_bar", keys["grey"], (0.050, 0.006, 0.0025), (0, 0, 0), 0.35), face, (0, run * 0.085, 0.0016)))
    obs.append(placed(box("tri_readout", amber, (0.040, 0.007, 0.0015), (0, 0, 0), 0.3), face, (-0.006, run * 0.66, 0.0012)))
    obs.append(placed(box("tri_lamp", keys["green"], (0.006, 0.006, 0.002), (0, 0, 0), 0.4), face, (0.024, run * 0.66, 0.0014)))
    # (the hinge across the far end: a grey barrel, dark at its ends)
    hinge = Vector((0, Y1 - 0.002, ZF + 0.002))
    obs.append(rod("tri_hinge", grey, 0.0065, W - 0.010, tuple(hinge), "x"))
    for s in (-1, 1):
        obs.append(rod(f"tri_hinge_cap{s}", dark, 0.0068, 0.005, tuple(hinge + Vector((s * (W / 2 - 0.0025), 0, 0))), "x"))
    # (the lid, opened past upright: its inner face, toward the holder, frames a green screen and a red one)
    LID, open_ = 0.056, math.radians(-108)
    lid = Matrix.Translation(hinge) @ Matrix.Rotation(open_, 4, "X") @ Matrix.Translation((0, -LID / 2 - 0.004, 0))
    obs.append(placed(box("tri_lid", white, (W, LID, 0.010), (0, 0, 0), 0.25), lid, (0, 0, 0)))
    # (inside the lid, local -z faces the holder)
    obs.append(placed(box("tri_bezel", tray, (W - 0.010, LID - 0.014, 0.002), (0, 0, 0), 0.3), lid, (0, 0.001, -0.0050)))
    obs.append(placed(box("tri_screen_g", green_screen, (0.034, 0.030, 0.0012), (0, 0, 0), 0.15), lid, (0.009, 0.006, -0.0062)))
    obs.append(placed(box("tri_screen_r", red_screen, (0.018, 0.030, 0.0012), (0, 0, 0), 0.15), lid, (-0.019, 0.006, -0.0062)))
    # (the readouts on them: a scan's bars on the green, lines of figures on the red)
    for k, h in enumerate((0.009, 0.016, 0.024, 0.013, 0.019, 0.007)):
        obs.append(placed(box(f"tri_bar{k}", green_trace, (0.0032, h, 0.0006), (0, 0, 0), 0.1), lid,
                          (0.0175 - k * 0.0052, 0.006 + 0.0125 - h / 2, -0.0069)))
    for k, w in enumerate((0.013, 0.009, 0.012, 0.007, 0.011)):
        obs.append(placed(box(f"tri_line{k}", red_trace, (w, 0.0022, 0.0006), (0, 0, 0), 0.1), lid,
                          (-0.019 + (0.013 - w) / 2, 0.006 + 0.011 - k * 0.0055, -0.0069)))
    for k in range(4):
        obs.append(placed(box(f"tri_led{k}", keys[("red", "yellow", "green", "green")[k]], (0.005, 0.004, 0.0015), (0, 0, 0), 0.4), lid,
                          (0.015 - k * 0.010, -0.0155, -0.0062)))
    # (outside, at the lid's top end, the sensor window's dark grille)
    for k in range(3):
        obs.append(placed(box(f"tri_grille{k}", dark, (W - 0.020, 0.0025, 0.0015), (0, 0, 0), 0.3), lid,
                          (0, -LID / 2 + 0.008 + k * 0.0045, 0.0052)))
    return obs, {}


def medkit():
    """A medkit as A Final Unity's is: an upright grey case standing on its dark foot, its front in tapering facets with a blue light low
    in the middle, a dark seam under the narrower top, and the handle's slot through the top. Stood on the floor by its bottom, its
    front toward +Y."""
    grey, pale = mat("medkit", "#9a9ea4", 0.45, 0.35), mat("medkit_face", "#b4b8bd", 0.4, 0.3)
    dark, blue = mat("medkit_dark", "#2c2f34", 0.55), mat("medkit_light", "#3a6ec8", 0.3, emit="#3a8aff", glow=2.0)
    obs = [box("medkit_foot", dark, (0.200, 0.090, 0.010), (0, 0, 0.005), 0.3),
           box("medkit_case", grey, (0.200, 0.090, 0.150), (0, 0, 0.085), 0.12),
           box("medkit_face", pale, (0.172, 0.008, 0.128), (0, 0.046, 0.085), 0.2),
           box("medkit_seam", dark, (0.204, 0.094, 0.008), (0, 0, 0.162), 0.3),
           box("medkit_top", grey, (0.176, 0.080, 0.064), (0, 0, 0.198), 0.15),
           box("medkit_slot", dark, (0.100, 0.084, 0.032), (-0.022, 0, 0.202), 0.25),
           box("medkit_lamp", blue, (0.020, 0.006, 0.012), (0, 0.051, 0.034), 0.3)]
    # (the facets: creases running up the front, leaning in toward the top, and one across under the light)
    for side in (-1, 1):
        obs.append(box(f"medkit_crease{side}", dark, (0.004, 0.004, 0.124), (side * 0.046, 0.0505, 0.085), 0.3, (0, side * 9, 0)))
    obs.append(box("medkit_crease_low", dark, (0.150, 0.004, 0.004), (0, 0.0505, 0.052), 0.3))
    return obs, {}


def hypospray():
    """A hypospray: a short silver body held in the fist, a pale head and a dark nozzle out by the thumb, a blue vial in its side."""
    silver, pale = mat("hypo", "#c4c8cd", 0.25, 0.8), mat("hypo_head", "#e2e4e6", 0.3, 0.5)
    dark, blue = mat("hypo_dark", "#2c2f34", 0.5), mat("hypo_vial", "#3a6ec8", 0.2, emit="#3a8aff", glow=1.2)
    return [rod("hypo_body", silver, 0.011, 0.085, (0, -0.005, 0)), rod("hypo_head", pale, 0.009, 0.026, (0, 0.050, 0)),
            rod("hypo_nozzle", dark, 0.004, 0.016, (0, 0.070, 0)), box("hypo_vial", blue, (0.008, 0.030, 0.006), (0, -0.012, 0.010), 0.3)], \
        {"tip": (0, 0.078, 0)}


# ---- the crew's weapons ----
def rifle():
    """A compression rifle, built piece by piece to Elite Force's: the open frame stock and grip, the long body and its upper housing
    narrowing to the muzzle, the slotted top at the front, and the sight with its blue light."""
    L, o = 0.62, (0.33, 0.1)
    return parts("rifle", L, o, 0.3, 0.65), {"muzzle": at(1.0, 0.34, L, o), "support": at(0.62, 0.25, L, o)}


def grenade():
    """A photon grenade: a glowing amber crystal, a double point, as the launcher's rounds are."""
    # (a deep orange lit from within, softly: brighter, and a filmic curve washes it out to peach)
    amber = mat("grenade", "#a83800", 0.75, 0.0, emit="#ff5a00", glow=0.6)
    body = octahedron("grenade_body", amber, 0.034, 0.08)
    body.location = (0, 0, 0.04)
    return [body], {}


def baton():
    """A stun baton: a ribbed dark grip, a gunmetal shaft and a glowing blue tip."""
    dark, gun, blue = mat("grip", DARK, 0.5, 0.2), mat("baton", GUNMETAL, 0.3, 0.6), mat("baton_tip", "#5aa0ff", 0.2, emit="#5aa0ff")
    parts = [rod("baton_grip", dark, 0.016, 0.12, (0, 0.0, 0), "y"), rod("baton_shaft", gun, 0.011, 0.24, (0, 0.18, 0), "y"),
             rod("baton_tip", blue, 0.014, 0.03, (0, 0.315, 0), "y")]
    for i in range(3):
        parts.append(rod(f"baton_rib{i}", gun, 0.018, 0.006, (0, -0.04 + 0.04 * i, 0), "y"))
    return parts, {"tip": (0, 0.33, 0)}


# ---- the enemies' weapons ----
def disruptor():
    """A disruptor pistol, built piece by piece to Elite Force's scavenger weapon, cut short: the hanging grip at the back, the body in
    its plates and clips with the red tubes along it, and the thin barrel on top at the front, a green light at its tip."""
    L, o = 0.36, (0.17, 0.07)
    green = mat("disruptor_tip", "#7cff9a", 0.2, emit="#5ae07a")
    return parts("disruptor", L, o, 0.35, 0.55) + [box("disruptor_tip", green, (0.008, 0.008, 0.008), at(1.0, 0.395, L, o), 0.3)], \
        {"muzzle": at(1.0, 0.395, L, o)}


def disruptor_rifle():
    """A disruptor rifle, built piece by piece to Elite Force's Hirogen tetryon weapon: the silver body and grip and green glow down its
    sides; and at the front, built as it is because no silhouette sees inside it, where Elite Force's head is (off to one side), an
    eight-sided open cage of bars between end rings round a ribbed core."""
    L, o = 0.62, (0.08, 0.06)
    silver, dark, pale = mat("drifle", "#b8bcc2", 0.22, 0.85), mat("drifle_dark", DARK, 0.35, 0.5), mat("drifle_pale", "#dfe2e6", 0.2, 0.8)
    obs = parts("disruptor_rifle", L, o, 0.22, 0.85)
    # (the head as Elite Force's measures: an eight-sided frame, its corners up, down and to the sides, about a quarter of the length
    # across and centred off to one side; broad bars along its corners leave long windows in its faces onto a dark ribbed core, and
    # its front end narrows to a smaller ring)
    cx, cz, corner = 0.05 * L, 0.29, 0.122 * L
    side = 2 * corner * math.sin(math.radians(22.5))

    def ring(name, m, radius, length, px, radius2=None):
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=8, radius1=radius, radius2=radius2 or radius, depth=length)
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(m)
        ob = bpy.data.objects.new(name, me)
        ob.location = at(px, cz, L, o, x=cx)
        # (its axis forward, its far end the narrow one)
        ob.rotation_euler = (math.radians(-90), 0, 0)
        bpy.context.collection.objects.link(ob)
        return ob
    obs.append(ring("drifle_core", dark, corner * 0.62, (0.95 - 0.64) * L, 0.795))
    for k in range(4):
        obs.append(ring(f"drifle_rib{k}", silver, corner * 0.8, 0.01, 0.7 + 0.075 * k))
    obs.append(ring("drifle_collar0", pale, corner * 1.02, 0.018, 0.64))
    obs.append(ring("drifle_collar1", pale, corner * 1.02, 0.014, 0.95))
    obs.append(ring("drifle_nose", silver, corner, 0.035 * L, 0.968, radius2=corner * 0.72))
    obs.append(ring("drifle_tip", pale, corner * 0.72, 0.012, 0.99))
    centre = Vector(at(0.795, cz, L, o, x=cx))
    for k in range(8):
        a = math.radians(45 * k)
        bar = box(f"drifle_bar{k}", pale, (side * 0.42, (0.95 - 0.64) * L, 0.007), tuple(centre + Vector((corner * 0.97 * math.cos(a), 0, corner * 0.97 * math.sin(a)))), 0.2)
        # (lying flat across its corner)
        bar.rotation_euler = (0, -a + math.radians(90), 0)
        obs.append(bar)
    return obs, {"muzzle": at(1.0, cz, L, o, x=cx), "support": at(0.5, 0.16, L, o)}


def blade():
    """A Klingon-style blade, built piece by piece to Elite Force's Klingon knife, made longer: the pommel, the red grip, the swept
    guard and the long steel blade to its point."""
    L, o = 0.48, (0.27, 0.14)
    return parts("blade", L, o, 0.2, 0.9), {"tip": at(1.0, 0.138, L, o)}


# ---- painted textures: each prop wears six repainted views of itself (art/blender/props/texture_views.py, README.md) ----
import json as _json  # noqa: E402
import os as _os  # noqa: E402

TEXTURES = _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), "..", "..", "props", "textures")
# (each view straight on: its picture's right and up in the prop's space (across, forward, up), and the way it looks)
VIEWS = {
    "left": ((0, -1, 0), (0, 0, 1), (1, 0, 0)),
    "right": ((0, 1, 0), (0, 0, 1), (-1, 0, 0)),
    "top": ((1, 0, 0), (0, 1, 0), (0, 0, -1)),
    "bottom": ((-1, 0, 0), (0, 1, 0), (0, 0, 1)),
    "front": ((-1, 0, 0), (0, 0, 1), (0, -1, 0)),
    "back": ((1, 0, 0), (0, 0, 1), (0, 1, 0)),
}
# (what ComfyUI is asked to paint over each prop's views)
_STYLE = ("detailed painted texture of a sci-fi prop, Star Trek Voyager era, as in the game Elite Force: worn painted metal, fine panel lines, "
          "small rivets and screws, scuffs and grime in the seams, crisp highlights, same shapes and colours as the input, plain grey background")
PROMPTS = {
    "phaser": f"a Starfleet type-2 hand phaser, dark grey with white trim, a glowing red emitter pad and yellow buttons; {_STYLE}",
    "tricorder": f"an open Starfleet tricorder, a white plastic clamshell, its lid standing up on a grey hinge with a green screen and a red screen in a dark bezel, a keypad of small red, yellow, green and blue keys on the lower half; {_STYLE}",
    "medkit": f"a Starfleet field medkit, an upright grey metal case with faceted front panels, a handle slot through its top and a small blue light; {_STYLE}",
    "rifle": f"a Starfleet compression phaser rifle, dark gunmetal with vents, a blue indicator light and an open frame stock; {_STYLE}",
    "grenade": f"a glowing amber photon grenade crystal; {_STYLE}",
    "baton": f"a security stun baton with a ribbed grip and a glowing blue tip; {_STYLE}",
    "disruptor": f"a cobbled-together alien pistol, dark metal with red tubes, white bands and brass clips; {_STYLE}",
    "disruptor_rifle": f"a Hirogen tetryon rifle, polished silver with green energy windows and a caged emitter; {_STYLE}",
    "blade": f"a Klingon blade, polished steel with a red wrapped grip and a spiked pommel; {_STYLE}",
}


def _stamp(parts):
    """Each mesh remembers where its points are and which way its faces look in the prop's own space (`prop_pos`, `prop_nrm`), as built:
    the projected texture reads those, so it stays put wherever the prop is later carried."""
    bpy.context.view_layer.update()
    for o in parts:
        if o.type != "MESH":
            continue
        m = o.matrix_world
        n = m.to_3x3().inverted().transposed()
        me = o.data
        pos = me.attributes.get("prop_pos") or me.attributes.new("prop_pos", "FLOAT_VECTOR", "POINT")
        for i, v in enumerate(me.vertices):
            pos.data[i].vector = m @ v.co
        nrm = me.attributes.get("prop_nrm") or me.attributes.new("prop_nrm", "FLOAT_VECTOR", "FACE")
        for i, f in enumerate(me.polygons):
            nrm.data[i].vector = (n @ f.normal).normalized()


def _projection(item, meta):
    """A node group: the paint the prop's six views add, each by how squarely a face looks its way: `Color`, the painted view over the
    plain render it was painted from (the detail, without the light both carry), to multiply its own colour by; `Weight`, how much of
    it the views cover (0 where none does)."""
    g = bpy.data.node_groups.new(f"projection_{item}", "ShaderNodeTree")
    g.interface.new_socket("Color", in_out="OUTPUT", socket_type="NodeSocketColor")
    g.interface.new_socket("Weight", in_out="OUTPUT", socket_type="NodeSocketFloat")
    N, L = g.nodes, g.links
    out = N.new("NodeGroupOutput")
    pos, nrm = N.new("ShaderNodeAttribute"), N.new("ShaderNodeAttribute")
    pos.attribute_name, nrm.attribute_name = "prop_pos", "prop_nrm"
    acc_c = acc_w = None
    for name, v in meta["views"].items():
        img_path = _os.path.join(TEXTURES, item, f"{name}.png")
        tex = N.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(img_path, check_existing=True)
        tex.extension = "CLIP"
        uv = N.new("ShaderNodeCombineXYZ")
        for axis, key, start, span in (("X", "u", "u0", "su"), ("Y", "v", "v0", "sv")):
            dot = N.new("ShaderNodeVectorMath")
            dot.operation = "DOT_PRODUCT"
            L.new(pos.outputs["Vector"], dot.inputs[0])
            dot.inputs[1].default_value = v[key]
            norm = N.new("ShaderNodeMapRange")
            norm.clamp = False
            norm.inputs["From Min"].default_value, norm.inputs["From Max"].default_value = v[start], v[start] + v[span]
            L.new(dot.outputs["Value"], norm.inputs["Value"])
            L.new(norm.outputs["Result"], uv.inputs[axis])
        L.new(uv.outputs[0], tex.inputs["Vector"])
        plain = N.new("ShaderNodeTexImage")
        plain.image = bpy.data.images.load(_os.path.join(TEXTURES, item, f"{name}.render.png"), check_existing=True)
        plain.extension = "CLIP"
        L.new(uv.outputs[0], plain.inputs["Vector"])
        floor = N.new("ShaderNodeVectorMath")
        floor.operation = "MAXIMUM"
        L.new(plain.outputs["Color"], floor.inputs[0])
        floor.inputs[1].default_value = (0.03, 0.03, 0.03)
        ratio = N.new("ShaderNodeVectorMath")
        ratio.operation = "DIVIDE"
        L.new(tex.outputs["Color"], ratio.inputs[0])
        L.new(floor.outputs[0], ratio.inputs[1])
        cap = N.new("ShaderNodeVectorMath")
        cap.operation = "MINIMUM"
        L.new(ratio.outputs[0], cap.inputs[0])
        cap.inputs[1].default_value = (3.0, 3.0, 3.0)
        # (the weight: a face looking straight back at the view counts fully, one edge-on not at all, sharpened, and only where the
        # picture has the prop)
        face = N.new("ShaderNodeVectorMath")
        face.operation = "DOT_PRODUCT"
        L.new(nrm.outputs["Vector"], face.inputs[0])
        face.inputs[1].default_value = tuple(-c for c in v["look"])
        sharp = N.new("ShaderNodeMath")
        sharp.operation = "POWER"
        clampw = N.new("ShaderNodeMath")
        clampw.operation = "MAXIMUM"
        L.new(face.outputs["Value"], clampw.inputs[0])
        clampw.inputs[1].default_value = 0.0
        L.new(clampw.outputs[0], sharp.inputs[0])
        sharp.inputs[1].default_value = 4.0
        w = N.new("ShaderNodeMath")
        w.operation = "MULTIPLY"
        L.new(sharp.outputs[0], w.inputs[0])
        L.new(tex.outputs["Alpha"], w.inputs[1])
        cw = N.new("ShaderNodeVectorMath")
        cw.operation = "SCALE"
        L.new(cap.outputs[0], cw.inputs[0])
        L.new(w.outputs[0], cw.inputs["Scale"])
        if acc_c is None:
            acc_c, acc_w = cw, w
        else:
            ac = N.new("ShaderNodeVectorMath")
            ac.operation = "ADD"
            L.new(acc_c.outputs[0], ac.inputs[0])
            L.new(cw.outputs[0], ac.inputs[1])
            aw = N.new("ShaderNodeMath")
            aw.operation = "ADD"
            L.new(acc_w.outputs[0], aw.inputs[0])
            L.new(w.outputs[0], aw.inputs[1])
            acc_c, acc_w = ac, aw
    safe = N.new("ShaderNodeMath")
    safe.operation = "MAXIMUM"
    L.new(acc_w.outputs[0], safe.inputs[0])
    safe.inputs[1].default_value = 1e-4
    inv = N.new("ShaderNodeMath")
    inv.operation = "DIVIDE"
    inv.inputs[0].default_value = 1.0
    L.new(safe.outputs[0], inv.inputs[1])
    col = N.new("ShaderNodeVectorMath")
    col.operation = "SCALE"
    L.new(acc_c.outputs[0], col.inputs[0])
    L.new(inv.outputs[0], col.inputs["Scale"])
    cover = N.new("ShaderNodeMath")
    cover.operation = "MINIMUM"
    cover.inputs[1].default_value = 1.0
    L.new(acc_w.outputs[0], cover.inputs[0])
    L.new(col.outputs[0], out.inputs["Color"])
    L.new(cover.outputs[0], out.inputs["Weight"])
    return g


def _wear_textures(item, parts):
    """Puts the prop's painted views on it, where it has them (art/props/textures/<item>/: views.json and a picture per view): each part
    not lit from within takes a copy of its material whose colour is the views' (its own where they don't reach)."""
    folder = _os.path.join(TEXTURES, item)
    meta_path = _os.path.join(folder, "views.json")
    if not _os.path.exists(meta_path):
        return False
    meta = _json.load(open(meta_path))
    if not all(_os.path.exists(_os.path.join(folder, f"{n}.png")) for n in meta["views"]):
        return False
    group = _projection(item, meta)
    copies = {}
    for o in parts:
        if o.type != "MESH":
            continue
        for slot in o.material_slots:
            m = slot.material
            if m is None or m.name.startswith("painted_"):
                continue
            b = m.node_tree.nodes.get("Principled BSDF")
            if b is None or b.inputs["Emission Strength"].default_value > 0 and any(c > 0 for c in b.inputs["Emission Color"].default_value[:3]):
                continue
            if m.name not in copies:
                c = m.copy()
                c.name = f"painted_{item}_{m.name}"
                nt = c.node_tree
                bc = nt.nodes["Principled BSDF"].inputs["Base Color"]
                own = bc.links[0].from_socket if bc.links else None
                node = nt.nodes.new("ShaderNodeGroup")
                node.node_tree = group
                L = nt.links
                # (its own colour times the paint's detail, where the views reach; untouched where they don't)
                mix = nt.nodes.new("ShaderNodeMix")
                mix.data_type = "RGBA"
                L.new(node.outputs["Weight"], mix.inputs["Factor"])
                mix.inputs["A"].default_value = (1, 1, 1, 1)
                L.new(node.outputs["Color"], mix.inputs["B"])
                times = nt.nodes.new("ShaderNodeVectorMath")
                times.operation = "MULTIPLY"
                if own is not None:
                    L.new(own, times.inputs[0])
                else:
                    times.inputs[0].default_value = bc.default_value[:3]
                L.new(mix.outputs["Result"], times.inputs[1])
                L.new(times.outputs[0], bc)
                copies[m.name] = c
            slot.material = copies[m.name]
    return True


def _with_paint(item, builder):
    """A prop as its builder makes it, its parts stamped with where they are, and wearing its painted views if it has them."""
    def build(textured=True):
        parts, points = builder()
        _stamp(parts)
        # (PROPS_PLAIN=1 in the environment leaves them plain, to compare)
        if textured and not _os.environ.get("PROPS_PLAIN"):
            _wear_textures(item, parts)
        return parts, points
    return build


_BUILDERS = {"phaser": phaser, "tricorder": tricorder, "medkit": medkit, "hypospray": hypospray, "rifle": rifle, "grenade": grenade, "baton": baton,
         "disruptor": disruptor, "disruptor_rifle": disruptor_rifle, "blade": blade}
# (what callers build from: each prop stamped, and painted where its textures are)
PROPS = {name: _with_paint(name, builder) for name, builder in _BUILDERS.items()}
