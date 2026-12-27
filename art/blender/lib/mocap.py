# SPDX-License-Identifier: GPL-3.0-or-later
"""Motion capture onto a MakeHuman game-engine rig: a CMU BVH clip (the cgspeed "Motionbuilder-friendly" conversion, whose first frame
is a T pose facing +Z) retargeted bone by bone, and a seamless loop found in it.

The transfer is by world-space turns: for each mapped bone, how far the actor's bone has turned from its T pose is applied to the
rig's bone, the legs' bones first stood as the actor's T pose stands them (their rest directions swung onto the actor's), the spine,
neck, head and collarbones as they stand at rest (AXIAL). The arms take only the actor's directions (DIRECTION_ONLY), and the hands
and fingers are left to the caller. So the rig's own A pose and bone rolls do not matter. The hips' travel is scaled by the ratio of
the legs' lengths, the clip is turned to face the camera, a walk is taken out of its forward travel (the engine moves the card), the
back, the head and the shoulders are stood up out of the loop's mean stoop (Clip.level), and the lower foot is held on the floor.

Used by art/blender/character/figure.py.
"""
import math

import bpy
from mathutils import Matrix, Quaternion, Vector

# rig bone -> (the actor's bone whose turn it takes, the actor's joints its direction runs between: from, to; to None: the bone's own
# head to tail)
MAP = {
    "pelvis": ("Hips", None, None),
    "spine_01": ("LowerBack", "LowerBack", "Spine"),
    "spine_02": ("Spine", "Spine", "Spine1"),
    "spine_03": ("Spine1", "Spine1", None),  # (the chest joint sits on the neck's: its own head to tail)
    "neck_01": ("Neck", "Neck", "Head"),
    "head": ("Head", "Head", None),
}
for _s, _S in (("l", "Left"), ("r", "Right")):
    MAP.update({
        f"clavicle_{_s}": (f"{_S}Shoulder", f"{_S}Shoulder", f"{_S}Arm"),
        f"upperarm_{_s}": (f"{_S}Arm", f"{_S}Arm", f"{_S}ForeArm"),
        f"lowerarm_{_s}": (f"{_S}ForeArm", f"{_S}ForeArm", f"{_S}Hand"),
        f"thigh_{_s}": (f"{_S}UpLeg", f"{_S}UpLeg", f"{_S}Leg"),
        f"calf_{_s}": (f"{_S}Leg", f"{_S}Leg", f"{_S}Foot"),
        f"foot_{_s}": (f"{_S}Foot", f"{_S}Foot", f"{_S}ToeBase"),
        f"ball_{_s}": (f"{_S}ToeBase", f"{_S}ToeBase", None),
    })
# (the spine, neck and head take the actor's turns as they are: the actor's T pose and the rig's rest both stand straight, and the
# rig keeps its own curve of the back and set of the head; a BVH head's end is no guide to which way the face looks. The collarbones
# too: a T pose shrugs them)
AXIAL = {"pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "head", "clavicle_l", "clavicle_r"}
# (the arms take only the actor's directions, not their twist: the markers' twist of a forearm is noisy, and the rig's own roll keeps
# the palms toward the thighs; the hands follow the forearms, the markers' hands being worse still)
DIRECTION_ONLY = {f"{b}_{s}" for b in ("upperarm", "lowerarm") for s in "lr"}
# (actors hold their elbows out from the body, to keep the markers in view: the upper arms come this far back toward the sides)
TUCK = 0.55
# (how much of each bone's mean lean over a loop is taken out (Clip.level): actors stoop, round their shoulders and watch the floor
# or each other; the rig keeps its own upright curve of the back and set of the head)
LEVEL = {"Hips": 0.85, "LowerBack": 1.0, "Spine": 1.0, "Spine1": 1.0, "Neck": 1.0, "Head": 1.0, "LeftShoulder": 0.8, "RightShoulder": 0.8}
# (and then a little further, degrees back: the chest up and the chin up, as an officer on duty stands)
LIFT = {"Spine1": 5.0, "Neck": 3.0, "Head": 5.0}


def _yaw(angle):
    return Quaternion((0, 0, 1), angle)


class Clip:
    def __init__(self, path, rig):
        self.rig = rig
        before = set(bpy.data.objects)
        bpy.ops.import_anim.bvh(filepath=path, global_scale=1.0, frame_start=1, use_fps_scale=False, update_scene_fps=False,
                                update_scene_duration=False, rotate_mode="NATIVE", axis_forward="-Z", axis_up="Y")
        self.src = next(o for o in bpy.data.objects if o not in before and o.type == "ARMATURE")
        self.src.hide_render = True
        a, b = self.src.animation_data.action.frame_range
        self.first, self.last = int(a), int(b)
        self._cache = {}
        self.levels = {}
        # the T pose (frame 1)
        tq, tp, heads, tails = self._read(self.first, with_points=True)
        self.t_rot = tq
        self.t_hips = tp
        rb = rig.data.bones
        self.order = [b.name for b in rig.data.bones if not b.name.startswith(("index", "middle", "ring", "pinky", "thumb"))]
        self.order.sort(key=lambda n: len(rb[n].parent_recursive))
        self.rest = {n: rb[n].matrix_local.copy() for n in self.order}
        self.align = {}
        self.t_dir = {}
        for n, (sb, j0, j1) in MAP.items():
            if j0 is None or n in AXIAL:
                self.align[n] = Quaternion()
                continue
            d_src = (heads[j1] - heads[j0]) if j1 else (tails[j0] - heads[j0])
            d_rig = rb[n].tail_local - rb[n].head_local
            self.t_dir[n] = d_src.normalized()
            self.align[n] = d_rig.normalized().rotation_difference(d_src.normalized())
        self.rig_hips = rb["pelvis"].head_local.copy()
        # (the legs' lengths, hip to ankle, whatever height the clip's T pose stands at)
        src_leg = (heads["LeftLeg"] - heads["LeftUpLeg"]).length + (heads["LeftFoot"] - heads["LeftLeg"]).length
        self.src_leg = src_leg
        self.ratio = (rb["calf_l"].head_local - rb["thigh_l"].head_local).length + (rb["foot_l"].head_local - rb["calf_l"].head_local).length
        self.ratio /= max(1e-6, src_leg)
        self.rest_floor = {s: (rb[f"foot_{s}"].head_local.z, rb[f"ball_{s}"].head_local.z, rb[f"ball_{s}"].tail_local.z) for s in "lr"}

    # ---- the actor ----
    def _read(self, f, with_points=False):
        key = (f, with_points)
        if key in self._cache:
            return self._cache[key]
        bpy.context.scene.frame_set(int(f))
        W = self.src.matrix_world
        pb = self.src.pose.bones
        rots = {sb: (W @ pb[sb].matrix).to_quaternion() for sb, _, _ in MAP.values()}
        hips = W @ pb["Hips"].head
        out = (rots, hips)
        if with_points:
            out = (rots, hips, {b.name: W @ b.head for b in pb}, {b.name: W @ b.tail for b in pb})
        self._cache[key] = out
        return out

    def actor(self, f):
        """The actor's bones' turns and hips at a frame (fractional frames take the nearer)."""
        return self._read(max(self.first + 1, min(self.last, round(f))))

    def distance(self, f, g):
        """How different two frames' poses are, hips-relative (degrees summed over the bones, and the hips' height)."""
        (ra, ha), (rb, hb) = self.actor(f), self.actor(g)
        qa, qb = ra["Hips"].inverted(), rb["Hips"].inverted()
        d = 0.0
        for sb in ra:
            if sb == "Hips":
                continue
            a = (qa @ ra[sb]).rotation_difference(qb @ rb[sb]).angle
            d += math.degrees(min(a, 2 * math.pi - a))
        return d + 200 * abs(ha.z - hb.z) / self.src_leg

    def find_loop(self, lengths, starts=None, step=2):
        """The (start, length) in frames whose ends match best, over lengths in [lo, hi] and starts in [a, b] (default: the middle of
        the clip)."""
        lo, hi = lengths
        a, b = starts or (self.first + 1 + (self.last - self.first) // 6, self.last - hi - 1)
        best = None
        for s in range(int(a), int(max(a, b)) + 1, step):
            for L in range(int(lo), int(hi) + 1, step):
                if s + L > self.last:
                    break
                d = self.distance(s, s + L)
                if best is None or d < best[0]:
                    best = (d, s, L)
        # refine to single frames
        _, s0, L0 = best
        for s in range(s0 - step, s0 + step + 1):
            for L in range(L0 - step, L0 + step + 1):
                if self.first < s and s + L <= self.last:
                    d = self.distance(s, s + L)
                    if d < best[0]:
                        best = (d, s, L)
        return best[1], best[2], best[0]

    def level(self, start, length, amounts=None):
        """
        Stands the figure up: each of the spine's, the neck's, the head's and the collarbones' bones turned back by its mean set over
        the loop, against the way the hips head (not their tilt), so the figure stands straight and looks ahead rather than stooping
        at the floor or to one side. amounts: actor bone -> how much of the mean to take out (LEVEL by default).
        """
        self.levels = {}
        for sb, amount in (amounts or LEVEL).items():
            acc = None
            for k in range(8):
                rots, _ = self.actor(start + length * k / 8)
                h = rots["Hips"] @ self.t_rot["Hips"].inverted()
                # (the hips' heading: the turn about the vertical of their side-to-side axis)
                side = h @ Vector((1, 0, 0))
                heading = Quaternion((0, 0, 1), math.atan2(side.y, side.x))
                rel = heading.inverted() @ rots[sb] @ self.t_rot[sb].inverted()
                if acc is None:
                    acc = rel.copy()
                else:
                    if acc.dot(rel) < 0:
                        rel.negate()
                    acc = Quaternion([a + b for a, b in zip(acc, rel)])
            acc.normalize()
            # (the actor faces -y at the T pose: back is a turn about x the negative way)
            lift = Quaternion((1, 0, 0), -math.radians(LIFT.get(sb, 0.0)))
            self.levels[sb] = Quaternion().slerp(acc.inverted(), amount) @ lift

    def upright(self, start, length, step=3):
        """The frame of the loop where the figure stands most upright and looks most ahead (after level): a still's pose."""
        best = None
        for f in range(int(start), int(start + length), step):
            rots, _ = self.actor(f)
            h = rots["Hips"] @ self.t_rot["Hips"].inverted()
            side = h @ Vector((1, 0, 0))
            heading = Quaternion((0, 0, 1), math.atan2(side.y, side.x))
            d = 0.0
            for sb, corr in self.levels.items():
                a = (heading.inverted() @ rots[sb] @ self.t_rot[sb].inverted() @ corr).angle
                d += min(a, 2 * math.pi - a) * (2.0 if sb in ("Neck", "Head") else 1.0)
            if best is None or d < best[0]:
                best = (d, f)
        return best[1]

    # ---- onto the rig ----
    def pose_at(self, f, yaw, travel=None, origin=None, amount=1.0, ground=True, arms=None):
        """
        Sets the rig's bones to the actor's pose at frame f, turned by yaw. travel: the hips' movement per frame to take out (a walk's,
        so it walks on the spot), from the hips at frame `origin`; without it the hips move about where they stand at `origin`.
        amount < 1 eases the pose toward the T-pose-aligned stand (only for the rotations; for stiff figures); `arms`, the arms' own
        amount, so a stiff figure's arms can still hang rather than stand out toward the T-pose's.
        """
        rots, hips = self.actor(f)
        Y = _yaw(yaw)
        o_hips = self.actor(origin if origin is not None else f)[1]
        d = hips - o_hips
        if travel is not None:
            d = d - travel * (f - origin)
        # (the height comes right when the feet are put on the floor)
        delta = Y @ (d * self.ratio)
        M = {}
        pbs = self.rig.pose.bones
        for n in self.order:
            b = self.rig.data.bones[n]
            p = b.parent.name if b.parent else None
            rest_rel = (self.rest[p].inverted() @ self.rest[n]) if p else self.rest[n]
            frame_ = (M[p] @ rest_rel) if p else rest_rel
            pb = pbs[n]
            if n in MAP:
                sb = MAP[n][0]
                turn = rots[sb] @ self.t_rot[sb].inverted()
                a_ = arms if arms is not None and n.startswith(("upperarm", "lowerarm", "hand")) else amount
                if a_ < 1.0:
                    turn = Quaternion().slerp(turn, a_)
                if n in DIRECTION_ONLY:
                    # (swing the bone, as its parent carries it, onto the actor's direction)
                    carried = frame_.to_quaternion()
                    want_dir = Y @ turn @ self.t_dir[n]
                    if n.startswith("upperarm"):
                        chest = M["spine_03"].to_quaternion()
                        local = chest.inverted() @ want_dir
                        local.x *= TUCK
                        want_dir = (chest @ local).normalized()
                    q = (carried @ Vector((0, 1, 0))).rotation_difference(want_dir) @ carried
                else:
                    if sb in self.levels:
                        # (an eased pose's lean is eased as much)
                        lv = self.levels[sb]
                        turn = turn @ (lv if amount >= 1.0 else Quaternion().slerp(lv, amount))
                    q = Y @ turn @ self.align[n] @ self.rest[n].to_quaternion()
                if n == "pelvis":
                    # (the stand's hips turn with the clip, but the yaw correction already faces it forward)
                    pos = self.rig_hips + delta
                else:
                    pos = frame_.translation
                want = Matrix.Translation(pos) @ q.to_matrix().to_4x4()
                basis = frame_.inverted() @ want
                pb.rotation_mode = "QUATERNION"
                pb.rotation_quaternion = basis.to_quaternion()
                pb.location = basis.translation if n == "pelvis" else (0, 0, 0)
                M[n] = want
            else:
                pb.rotation_mode = "QUATERNION"
                pb.rotation_quaternion = (1, 0, 0, 0)
                pb.location = (0, 0, 0)
                M[n] = frame_
        if ground:
            # (the lower foot on the floor: the ankle, the ball or the toe, whichever is lowest against its height at rest)
            low = None
            for s in "lr":
                fa, ba, bt = self.rest_floor[s]
                foot, ball = M[f"foot_{s}"], M[f"ball_{s}"]
                tip = ball @ Vector((0, self.rig.data.bones[f"ball_{s}"].length, 0))
                for z in (foot.translation.z - fa, ball.translation.z - ba, tip.z - bt):
                    low = z if low is None else min(low, z)
            self._drop(low)
            M["pelvis"] = Matrix.Translation((0, 0, -low)) @ M["pelvis"]
        return M

    def _drop(self, dz):
        """Lowers the pelvis by dz in armature space."""
        pb = self.rig.pose.bones["pelvis"]
        # (the basis's translation is in the bone's rest frame, the Root above it standing at rest: turn the offset into it)
        pb.location = Vector(pb.location) - self.rest["pelvis"].to_3x3().inverted() @ Vector((0, 0, dz))
