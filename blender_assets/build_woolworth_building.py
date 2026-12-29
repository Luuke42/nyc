"""
Film-Reference AAA 1:1 Woolworth Building ("Cathedral of Commerce", Cass Gilbert, 1913)
Super Hero New York — Lower Manhattan Landmark Builder (Blender 5.3 Headless)

Exact 1:1 Dimensions (Blender Z-up, ground base Z=0.0m, Broadway front facing -Y):
  - Footprint: U-shaped 64.0m (X: -32..+32) x 46.0m (Y: -23..+23)
  - 29-story Neo-Gothic cream glazed-terracotta base block: Z = 0.0m .. 115.0m
    (unbroken vertical chamfered stone piers, recessed dark bronze spandrels,
     deeply recessed 4-stepped Broadway cathedral portal, street & upper
     pointed-arch colonnades, copper-roofed flanking wing pavilions & corner turrets)
  - Slender central Neo-Gothic tower: 26.0m x 26.0m, Z = 115.0m .. 205.0m
    (flush with Broadway front, 3x3 Gothic vertical bay rhythm, 42nd-floor arcade,
     4 sculpted octagonal corner turrets, 16 curved flying buttress arches,
     4 monumental pointed gable dormers with 24-seg rose tracery, 55th-floor crown
     lantern gallery & ring of 12 ornate Gothic crocket pinnacles)
  - Signature steep oxidized green-copper-patina pyramidal Gothic spire: Z = 205.0m .. 241.4m
    (gilded hip ribs with 10 tiers of sculpted crockets, 3 tiers of projecting
     copper & gilded pointed dormer lucarnes with backlit lancets, 24-segment
     openwork gilded finial lantern cupola, finial orbs & needle apex at Z = 241.400m)
"""

import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
from mathutils import Vector, Matrix, Euler
from _common import (
    clear_scene,
    make_pbr_material,
    _ensure_box_uv,
    join_by_material_or_export,
)

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\woolworth_building.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\woolworth_building.png"

# Exact architectural dimensions (meters)
TOTAL_W = 64.0          # X: -32.0 .. +32.0
TOTAL_D = 46.0          # Y: -23.0 .. +23.0
HALF_W = TOTAL_W * 0.5  # 32.0
HALF_D = TOTAL_D * 0.5  # 23.0

TOWER_W = 26.0          # X: -13.0 .. +13.0
TOWER_D = 26.0          # Y: -23.0 .. +3.0 (flush with Broadway front -Y)
TCX = 0.0
TCY = -10.0             # Center of 26x26 tower in XY

WING_FRONT_Y = -22.4    # Crisp 0.6m shadow reveal flanking the proud central tower
COURT_Y = 3.0           # Back face of front spine / tower
COURT_HALF_X = 14.0     # Rear U-wings occupy X in [-32, -14] and [+14, +32]

Z_PLINTH = 1.8
Z_ARCADE_TOP = 15.2
Z_MEZZ_TOP = 18.2
Z_BASE_ARCADE = 103.0
Z_BASE_TOP = 115.0
Z_TOWER_ARCADE = 158.0
Z_TOWER_SETBACK = 170.0
Z_BELFRY_TOP = 193.0
Z_CROWN_TOP = 205.0
Z_SPIRE_BASE = 205.0
Z_SPIRE_TOP = 231.5
Z_APEX = 241.4


# ==============================================================================
#  UNIFIED PER-MATERIAL BMESH BUILDER (ULTRA-LEAN <1.5MB GLB + CRISP NORMALS)
# ==============================================================================
class MeshBank:
    """Accumulates clean world-space geometry grouped by PBR material."""

    def __init__(self, materials_cfg):
        self.materials_cfg = materials_cfg
        self.bms = {k: bmesh.new() for k in materials_cfg}

    def _add_face_safe(self, bm, verts, smooth=False):
        try:
            f = bm.faces.new(verts)
            f.smooth = smooth
            return f
        except ValueError:
            return None

    def add_box(self, mat_key, center, size, rot_euler=(0.0, 0.0, 0.0)):
        """Fast 12-tri oriented box directly in material bmesh."""
        sx, sy, sz = size
        if sx <= 1e-4 or sy <= 1e-4 or sz <= 1e-4:
            return
        bm = self.bms[mat_key]
        mat_xform = (
            Matrix.Translation(Vector(center))
            @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
            @ Matrix.Diagonal((sx, sy, sz, 1.0))
        )
        ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat_xform)
        for v in ret["verts"]:
            for f in v.link_faces:
                f.smooth = False

    def add_front_plate(self, mat_key, origin, axis_u, axis_v, u_c, v_off, z0, z1, width):
        """Ultra-lean 2-tri outward-facing recessed panel (spandrels/glass plates behind piers)."""
        orig = Vector((origin[0], origin[1], 0.0))
        au = Vector(axis_u).normalized()
        av = Vector(axis_v).normalized()
        az = Vector((0.0, 0.0, 1.0))
        flip = au.cross(az).dot(av) < 0.0
        bm = self.bms[mat_key]
        hw = width * 0.5
        v0 = bm.verts.new(orig + au * (u_c - hw) + av * v_off + az * z0)
        v1 = bm.verts.new(orig + au * (u_c + hw) + av * v_off + az * z0)
        v2 = bm.verts.new(orig + au * (u_c + hw) + av * v_off + az * z1)
        v3 = bm.verts.new(orig + au * (u_c - hw) + av * v_off + az * z1)
        q = [v0, v1, v2, v3]
        if flip:
            q.reverse()
        self._add_face_safe(bm, q, smooth=False)

    def add_vertical_fin(self, mat_key, origin, axis_u, axis_v, u_c, v_off, z0, z1, width, depth):
        """Ultra-lean 6-tri projecting vertical mullion/pier fin (front + left + right sides)."""
        orig = Vector((origin[0], origin[1], 0.0))
        au = Vector(axis_u).normalized()
        av = Vector(axis_v).normalized()
        az = Vector((0.0, 0.0, 1.0))
        flip = au.cross(az).dot(av) < 0.0
        bm = self.bms[mat_key]
        hw = width * 0.5
        vf = v_off + depth * 0.5
        vb = v_off - depth * 0.5

        bl_f = bm.verts.new(orig + au * (u_c - hw) + av * vf + az * z0)
        br_f = bm.verts.new(orig + au * (u_c + hw) + av * vf + az * z0)
        tr_f = bm.verts.new(orig + au * (u_c + hw) + av * vf + az * z1)
        tl_f = bm.verts.new(orig + au * (u_c - hw) + av * vf + az * z1)
        bl_b = bm.verts.new(orig + au * (u_c - hw) + av * vb + az * z0)
        br_b = bm.verts.new(orig + au * (u_c + hw) + av * vb + az * z0)
        tr_b = bm.verts.new(orig + au * (u_c + hw) + av * vb + az * z1)
        tl_b = bm.verts.new(orig + au * (u_c - hw) + av * vb + az * z1)

        qf = [bl_f, br_f, tr_f, tl_f]
        qr = [br_f, br_b, tr_b, tr_f]
        ql = [bl_b, bl_f, tl_f, tl_b]
        if flip:
            qf.reverse(); qr.reverse(); ql.reverse()
        self._add_face_safe(bm, qf, smooth=False)
        self._add_face_safe(bm, qr, smooth=False)
        self._add_face_safe(bm, ql, smooth=False)

    def add_rect_prism(self, mat_key, x0, x1, y0, y1, z0, z1):
        cx = 0.5 * (x0 + x1)
        cy = 0.5 * (y0 + y1)
        cz = 0.5 * (z0 + z1)
        self.add_box(mat_key, (cx, cy, cz), (abs(x1 - x0), abs(y1 - y0), abs(z1 - z0)))

    def add_chamfered_pier(self, mat_key, cx, cy, z0, z1, wx, wy, chamfer=0.14, cap_ends=False):
        """8-sided chamfered Gothic vertical stone pier catching crisp grazing sunlight."""
        hx, hy = wx * 0.5, wy * 0.5
        c = min(chamfer, hx * 0.42, hy * 0.42)
        pts = [
            (cx - hx + c, cy - hy),
            (cx + hx - c, cy - hy),
            (cx + hx, cy - hy + c),
            (cx + hx, cy + hy - c),
            (cx + hx - c, cy + hy),
            (cx - hx + c, cy + hy),
            (cx - hx, cy + hy - c),
            (cx - hx, cy - hy + c),
        ]
        self.add_extruded_poly(mat_key, pts, z0, z1, smooth_sides=False, cap_bot=cap_ends, cap_top=cap_ends)

    def add_extruded_poly(self, mat_key, pts_2d, z0, z1, smooth_sides=False, cap_bot=True, cap_top=True):
        """Extrude CCW 2D polygon from z0 to z1 with guaranteed outward normals."""
        n = len(pts_2d)
        if n < 3 or abs(z1 - z0) < 1e-4:
            return
        area = sum(
            pts_2d[i][0] * pts_2d[(i + 1) % n][1] - pts_2d[(i + 1) % n][0] * pts_2d[i][1]
            for i in range(n)
        )
        if area < 0.0:
            pts_2d = list(reversed(pts_2d))

        bm = self.bms[mat_key]
        v_bot = [bm.verts.new((p[0], p[1], z0)) for p in pts_2d]
        v_top = [bm.verts.new((p[0], p[1], z1)) for p in pts_2d]
        if cap_bot:
            self._add_face_safe(bm, list(reversed(v_bot)), smooth=False)
        if cap_top:
            self._add_face_safe(bm, v_top, smooth=False)
        for i in range(n):
            j = (i + 1) % n
            self._add_face_safe(bm, [v_bot[i], v_bot[j], v_top[j], v_top[i]], smooth=smooth_sides)

    def add_tapered_pyramid(self, mat_key, cx, cy, z0, z1, wx0, wy0, wx1, wy1, cap_bot=True, cap_top=True):
        """Clean 4-sided frustum or pointed pyramid."""
        hx0, hy0 = wx0 * 0.5, wy0 * 0.5
        bm = self.bms[mat_key]
        vb = [
            bm.verts.new((cx - hx0, cy - hy0, z0)),
            bm.verts.new((cx + hx0, cy - hy0, z0)),
            bm.verts.new((cx + hx0, cy + hy0, z0)),
            bm.verts.new((cx - hx0, cy + hy0, z0)),
        ]
        if wx1 <= 1e-4 and wy1 <= 1e-4:
            vtip = bm.verts.new((cx, cy, z1))
            if cap_bot:
                self._add_face_safe(bm, list(reversed(vb)), smooth=False)
            for i in range(4):
                self._add_face_safe(bm, [vb[i], vb[(i + 1) % 4], vtip], smooth=False)
        else:
            hx1, hy1 = wx1 * 0.5, wy1 * 0.5
            vt = [
                bm.verts.new((cx - hx1, cy - hy1, z1)),
                bm.verts.new((cx + hx1, cy - hy1, z1)),
                bm.verts.new((cx + hx1, cy + hy1, z1)),
                bm.verts.new((cx - hx1, cy + hy1, z1)),
            ]
            if cap_bot:
                self._add_face_safe(bm, list(reversed(vb)), smooth=False)
            if cap_top:
                self._add_face_safe(bm, vt, smooth=False)
            for i in range(4):
                j = (i + 1) % 4
                self._add_face_safe(bm, [vb[i], vb[j], vt[j], vt[i]], smooth=False)

    def add_crocket_bud(self, mat_key, center, size_xy, size_z, double_ended=False):
        """Ultra-lean sculpted Gothic crocket bud (4 tris pyramid or 8 tris diamond)."""
        cx, cy, cz = center
        r = size_xy * 0.55
        hz = size_z * 0.5
        bm = self.bms[mat_key]
        v_top = bm.verts.new((cx, cy, cz + hz))
        ring = [
            bm.verts.new((cx + r, cy, cz)),
            bm.verts.new((cx, cy + r, cz)),
            bm.verts.new((cx - r, cy, cz)),
            bm.verts.new((cx, cy - r, cz)),
        ]
        for i in range(4):
            j = (i + 1) % 4
            self._add_face_safe(bm, [ring[i], ring[j], v_top], smooth=False)
        if double_ended:
            v_bot = bm.verts.new((cx, cy, cz - hz * 0.65))
            for i in range(4):
                j = (i + 1) % 4
                self._add_face_safe(bm, [v_bot, ring[j], ring[i]], smooth=False)

    def add_regular_frustum(
        self, mat_key, cx, cy, z0, z1, r0, r1, segments=24, smooth=True, angle_offset=0.0, cap_bot=True, cap_top=True
    ):
        """Regular N-sided cylinder/cone/octagonal drum with clean normals (>=24 on curved forms)."""
        bm = self.bms[mat_key]
        angles = [angle_offset + (2.0 * math.pi * i) / segments for i in range(segments)]
        vb = [bm.verts.new((cx + r0 * math.cos(a), cy + r0 * math.sin(a), z0)) for a in angles]
        if r1 <= 1e-4:
            v_tip = bm.verts.new((cx, cy, z1))
            if cap_bot:
                self._add_face_safe(bm, list(reversed(vb)), smooth=False)
            for i in range(segments):
                j = (i + 1) % segments
                self._add_face_safe(bm, [vb[i], vb[j], v_tip], smooth=smooth)
        else:
            vt = [bm.verts.new((cx + r1 * math.cos(a), cy + r1 * math.sin(a), z1)) for a in angles]
            if cap_bot:
                self._add_face_safe(bm, list(reversed(vb)), smooth=False)
            if cap_top:
                self._add_face_safe(bm, vt, smooth=False)
            for i in range(segments):
                j = (i + 1) % segments
                self._add_face_safe(bm, [vb[i], vb[j], vt[j], vt[i]], smooth=smooth)

    def add_sphere(self, mat_key, center, radius, segs=24, rings=6):
        """Smooth >=24-segment UV sphere for hero spire finial orbs."""
        cx, cy, cz = center
        bm = self.bms[mat_key]
        v_bot = bm.verts.new((cx, cy, cz - radius))
        v_top = bm.verts.new((cx, cy, cz + radius))
        ring_verts = []
        for r in range(1, rings):
            phi = -0.5 * math.pi + math.pi * (r / rings)
            z = cz + radius * math.sin(phi)
            rr = radius * math.cos(phi)
            row = []
            for s in range(segs):
                theta = (2.0 * math.pi * s) / segs
                row.append(bm.verts.new((cx + rr * math.cos(theta), cy + rr * math.sin(theta), z)))
            ring_verts.append(row)
        r0 = ring_verts[0]
        for s in range(segs):
            sn = (s + 1) % segs
            self._add_face_safe(bm, [v_bot, r0[sn], r0[s]], smooth=True)
        for r in range(len(ring_verts) - 1):
            ra, rb = ring_verts[r], ring_verts[r + 1]
            for s in range(segs):
                sn = (s + 1) % segs
                self._add_face_safe(bm, [ra[s], ra[sn], rb[sn], rb[s]], smooth=True)
        rt = ring_verts[-1]
        for s in range(segs):
            sn = (s + 1) % segs
            self._add_face_safe(bm, [rt[s], rt[sn], v_top], smooth=True)

    def add_strut(self, mat_key, p0, p1, w_x, w_y=None):
        """Crisp 8-tri open-ended architectural beam/rib oriented cleanly from 3D p0 to p1."""
        v0 = Vector(p0)
        v1 = Vector(p1)
        diff = v1 - v0
        length = diff.length
        if length < 1e-4:
            return
        if w_y is None:
            w_y = w_x
        tangent = diff.normalized()
        ref = Vector((0.0, 0.0, 1.0)) if abs(tangent.z) < 0.92 else Vector((1.0, 0.0, 0.0))
        side_a = tangent.cross(ref).normalized() * (w_x * 0.5)
        side_b = side_a.cross(tangent).normalized() * (w_y * 0.5)
        bm = self.bms[mat_key]
        offsets = [
            -side_a - side_b,
             side_a - side_b,
             side_a + side_b,
            -side_a + side_b,
        ]
        vb = [bm.verts.new(v0 + o) for o in offsets]
        vt = [bm.verts.new(v1 + o) for o in offsets]
        for i in range(4):
            j = (i + 1) % 4
            self._add_face_safe(bm, [vb[i], vb[j], vt[j], vt[i]], smooth=False)

    def add_profile_extrude(self, mat_key, poly_uz, origin, axis_u, axis_v, depth, include_back=False):
        """Extrude a 2D (u, z) polygon along local axis_v from -depth/2 to +depth/2."""
        n = len(poly_uz)
        if n < 3:
            return
        orig = Vector(origin)
        au = Vector(axis_u).normalized()
        av = Vector(axis_v).normalized()
        az = Vector((0.0, 0.0, 1.0))

        area = sum(
            poly_uz[i][0] * poly_uz[(i + 1) % n][1] - poly_uz[(i + 1) % n][0] * poly_uz[i][1]
            for i in range(n)
        )
        sign = 1.0 if au.cross(az).dot(av) >= 0.0 else -1.0
        if area * sign < 0.0:
            poly_uz = list(reversed(poly_uz))

        bm = self.bms[mat_key]
        hd = depth * 0.5
        v_back = [bm.verts.new(orig + au * u + az * z - av * hd) for (u, z) in poly_uz]
        v_front = [bm.verts.new(orig + au * u + az * z + av * hd) for (u, z) in poly_uz]

        if include_back:
            self._add_face_safe(bm, list(reversed(v_back)), smooth=False)
        self._add_face_safe(bm, v_front, smooth=False)
        for i in range(n):
            j = (i + 1) % n
            self._add_face_safe(bm, [v_back[i], v_back[j], v_front[j], v_front[i]], smooth=False)

    def add_pointed_arch(
        self,
        mat_key,
        origin,
        axis_u,
        axis_v,
        span,
        spring_z,
        apex_z,
        arch_thick,
        depth,
        spandrel_top_z=None,
        steps=3,
    ):
        """Ultra-lean true Gothic ogival pointed arch rib + stone spandrel wall above it."""
        rh = span * 0.5
        h = max(0.25, apex_z - spring_z)
        uc = (rh * rh - h * h) / (2.0 * rh)
        r_in = rh - uc
        r_out = r_in + arch_thick
        th_in_max = math.atan2(h, -uc)
        th_out_max = math.acos(max(-0.9999, min(0.9999, -uc / r_out)))

        orig = Vector((origin[0], origin[1], 0.0))
        au = Vector(axis_u).normalized()
        av = Vector(axis_v).normalized()
        az = Vector((0.0, 0.0, 1.0))
        flip = au.cross(az).dot(av) < 0.0
        bm = self.bms[mat_key]
        hd = depth * 0.5

        def _make_strip(pts_a, pts_b, draw_out=False):
            m = len(pts_a)
            va_f = [bm.verts.new(orig + au * u + az * z + av * hd) for (u, z) in pts_a]
            vb_f = [bm.verts.new(orig + au * u + az * z + av * hd) for (u, z) in pts_b]
            va_b = [bm.verts.new(orig + au * u + az * z - av * hd) for (u, z) in pts_a]
            vb_b = [bm.verts.new(orig + au * u + az * z - av * hd) for (u, z) in pts_b] if draw_out else None

            for i in range(m - 1):
                qf = [va_f[i], vb_f[i], vb_f[i + 1], va_f[i + 1]]
                qi = [va_b[i], va_f[i], va_f[i + 1], va_b[i + 1]]
                if flip:
                    qf.reverse(); qi.reverse()
                self._add_face_safe(bm, qf, smooth=False)
                self._add_face_safe(bm, qi, smooth=True)
                if draw_out:
                    qo = [vb_f[i], vb_b[i], vb_b[i + 1], vb_f[i + 1]]
                    if flip:
                        qo.reverse()
                    self._add_face_safe(bm, qo, smooth=True)

        in_r, out_r = [], []
        for k in range(steps + 1):
            t = k / steps
            ti = t * th_in_max
            in_r.append((uc + r_in * math.cos(ti), spring_z + r_in * math.sin(ti)))
            if spandrel_top_z is None:
                to = t * th_out_max
                out_r.append((uc + r_out * math.cos(to), spring_z + r_out * math.sin(to)))

        if spandrel_top_z is not None and spandrel_top_z > apex_z + 0.05:
            z_top = max(spandrel_top_z, apex_z + arch_thick)
            top_r = [(u, z_top) for (u, _z) in in_r]
            in_l = [(-u, z) for (u, z) in reversed(in_r)]
            top_l = [(-u, z_top) for (u, _z) in reversed(in_r)]
            _make_strip(in_r, top_r, draw_out=False)
            _make_strip(in_l, top_l, draw_out=False)
        else:
            in_l = [(-u, z) for (u, z) in reversed(in_r)]
            out_l = [(-u, z) for (u, z) in reversed(out_r)]
            _make_strip(in_r, out_r, draw_out=True)
            _make_strip(in_l, out_l, draw_out=True)

    def add_rose_ring(self, mat_key, center, axis_u, axis_v, r_outer, r_inner, depth, segs=24):
        """24-segment carved Gothic rose tracery ring facing along axis_v."""
        orig = Vector(center)
        au = Vector(axis_u).normalized()
        av = Vector(axis_v).normalized()
        az = Vector((0.0, 0.0, 1.0))
        flip = au.cross(az).dot(av) < 0.0
        bm = self.bms[mat_key]
        hd = depth * 0.5

        pts_in_f, pts_out_f, pts_in_b, pts_out_b = [], [], [], []
        for s in range(segs):
            a = (2.0 * math.pi * s) / segs
            ca, sa = math.cos(a), math.sin(a)
            p_in = orig + au * (r_inner * ca) + az * (r_inner * sa)
            p_out = orig + au * (r_outer * ca) + az * (r_outer * sa)
            pts_in_f.append(bm.verts.new(p_in + av * hd))
            pts_out_f.append(bm.verts.new(p_out + av * hd))
            pts_in_b.append(bm.verts.new(p_in - av * hd))
            pts_out_b.append(bm.verts.new(p_out - av * hd))

        for s in range(segs):
            sn = (s + 1) % segs
            qf = [pts_in_f[s], pts_out_f[s], pts_out_f[sn], pts_in_f[sn]]
            qi = [pts_in_b[s], pts_in_f[s], pts_in_f[sn], pts_in_b[sn]]
            qo = [pts_out_f[s], pts_out_b[s], pts_out_b[sn], pts_out_f[sn]]
            if flip:
                qf.reverse(); qi.reverse(); qo.reverse()
            self._add_face_safe(bm, qf, smooth=False)
            self._add_face_safe(bm, qi, smooth=True)
            self._add_face_safe(bm, qo, smooth=True)

    def add_circle_disk(self, mat_key, center, axis_u, axis_v, radius, segs=24):
        """Ultra-lean 24-segment circular disk (24 tris)."""
        orig = Vector(center)
        au = Vector(axis_u).normalized()
        av = Vector(axis_v).normalized()
        az = Vector((0.0, 0.0, 1.0))
        flip = au.cross(az).dot(av) < 0.0
        bm = self.bms[mat_key]
        vc = bm.verts.new(orig)
        ring = [
            bm.verts.new(orig + au * (radius * math.cos(2.0 * math.pi * s / segs)) + az * (radius * math.sin(2.0 * math.pi * s / segs)))
            for s in range(segs)
        ]
        for s in range(segs):
            tri = [vc, ring[s], ring[(s + 1) % segs]]
            if flip:
                tri.reverse()
            self._add_face_safe(bm, tri, smooth=False)

    def add_pointed_gable(
        self,
        mat_key,
        trim_key,
        origin,
        axis_u,
        axis_v,
        width,
        base_z,
        apex_z,
        depth,
        raking_thick=0.42,
        n_crockets=3,
        gold_key=None,
        finial_h=2.0,
    ):
        """Sculpted Gothic pointed gable / wimperg with raking coping, crockets & fleuron finial."""
        hw = width * 0.5
        orig = Vector((origin[0], origin[1], 0.0))
        au = Vector(axis_u).normalized()
        av = Vector(axis_v).normalized()
        az = Vector((0.0, 0.0, 1.0))

        tymp = [(-hw * 0.92, base_z), (hw * 0.92, base_z), (0.0, apex_z - raking_thick * 0.50)]
        self.add_profile_extrude(mat_key, tymp, orig - av * (depth * 0.15), au, av, depth * 0.72, include_back=False)

        p_l = orig - au * (hw + 0.10) + az * (base_z - 0.10) + av * (depth * 0.12)
        p_r = orig + au * (hw + 0.10) + az * (base_z - 0.10) + av * (depth * 0.12)
        p_top = orig + az * (apex_z + 0.14) + av * (depth * 0.12)
        self.add_strut(trim_key, p_l, p_top, raking_thick, depth * 0.78)
        self.add_strut(trim_key, p_r, p_top, raking_thick, depth * 0.78)

        if n_crockets > 0:
            ck = gold_key if gold_key else trim_key
            for i in range(1, n_crockets + 1):
                t = i / (n_crockets + 1.0)
                for side_p in (p_l, p_r):
                    cp = side_p.lerp(p_top, t) + az * (raking_thick * 0.55)
                    self.add_crocket_bud(ck, cp, raking_thick * 0.90, raking_thick * 1.15, double_ended=False)

        if finial_h > 0.2:
            fk = gold_key if gold_key else trim_key
            top_xy = orig + av * (depth * 0.12)
            self.add_tapered_pyramid(
                trim_key, top_xy.x, top_xy.y, apex_z, apex_z + finial_h * 0.76,
                raking_thick * 1.05, raking_thick * 1.05, 0.0, 0.0, cap_bot=False
            )
            self.add_crocket_bud(fk, (top_xy.x, top_xy.y, apex_z + finial_h * 0.80), raking_thick * 0.85, finial_h * 0.44, double_ended=False)

    def add_gothic_pinnacle(
        self, mat_key, trim_key, gold_key, cx, cy, z0, total_h, base_w, copper_cap=False, hero=True
    ):
        """Ornate multi-tiered Gothic crocket pinnacle (ultra-lean ~24-54 tris!)."""
        z_plinth = z0 + total_h * 0.14
        z_shaft = z0 + total_h * 0.56
        z_corn = z0 + total_h * 0.62
        z_tip = z0 + total_h * 0.93
        z_fin = z0 + total_h

        if hero:
            self.add_tapered_pyramid(mat_key, cx, cy, z0, z_plinth, base_w * 1.14, base_w * 1.14, base_w * 0.94, base_w * 0.94, cap_bot=False, cap_top=False)
            self.add_chamfered_pier(mat_key, cx, cy, z_plinth, z_shaft, base_w * 0.88, base_w * 0.88, chamfer=base_w * 0.18, cap_ends=False)
        else:
            self.add_tapered_pyramid(mat_key, cx, cy, z0, z_shaft, base_w * 0.96, base_w * 0.96, base_w * 0.84, base_w * 0.84, cap_bot=False, cap_top=False)
        self.add_tapered_pyramid(trim_key, cx, cy, z_shaft, z_corn, base_w * 0.90, base_w * 0.90, base_w * 1.16, base_w * 1.16, cap_bot=False, cap_top=True)

        spire_key = "copper" if copper_cap else trim_key
        self.add_tapered_pyramid(spire_key, cx, cy, z_corn, z_tip, base_w * 0.88, base_w * 0.88, 0.0, 0.0, cap_bot=False)

        if hero:
            cz = z_corn + (z_tip - z_corn) * 0.42
            rad = base_w * 0.30
            sz = base_w * 0.25
            for sx in (-1.0, 1.0):
                for sy in (-1.0, 1.0):
                    self.add_crocket_bud(trim_key, (cx + sx * rad, cy + sy * rad, cz), sz, sz * 1.35, double_ended=False)

        self.add_crocket_bud(gold_key, (cx, cy, z_tip + (z_fin - z_tip) * 0.35), max(0.28, base_w * 0.32), (z_fin - z_tip) * 1.10, double_ended=False)

    def add_flying_buttress(self, mat_key, trim_key, p_outer_xy, p_inner_xy, z_spring, z_top, width=0.92, steps=3):
        """True Gothic curved flying buttress arch + sloping stone coping cap + central tracery mullion."""
        v_out = Vector((p_outer_xy[0], p_outer_xy[1], 0.0))
        v_in = Vector((p_inner_xy[0], p_inner_xy[1], 0.0))
        span_vec = v_in - v_out
        span_len = span_vec.length
        if span_len < 0.3:
            return
        au = span_vec.normalized()
        az = Vector((0.0, 0.0, 1.0))
        av = az.cross(au).normalized()

        z_in_arch = z_top - 1.0
        arch_thick = 0.72
        bm = self.bms[mat_key]
        hw = width * 0.5

        pts_bot, pts_top = [], []
        for k in range(steps + 1):
            t = k / steps
            u = t * span_len
            curve = math.sin(t * math.pi * 0.5)
            z_b = z_spring + (z_in_arch - z_spring) * (0.35 * t + 0.65 * curve)
            pts_bot.append((u, z_b))
            pts_top.append((u, z_b + arch_thick))

        flip = au.cross(az).dot(av) < 0.0
        vb_f = [bm.verts.new(v_out + au * u + az * z + av * hw) for (u, z) in pts_bot]
        vt_f = [bm.verts.new(v_out + au * u + az * z + av * hw) for (u, z) in pts_top]
        vb_b = [bm.verts.new(v_out + au * u + az * z - av * hw) for (u, z) in pts_bot]
        vt_b = [bm.verts.new(v_out + au * u + az * z - av * hw) for (u, z) in pts_top]

        for i in range(steps):
            qf = [vb_f[i], vt_f[i], vt_f[i + 1], vb_f[i + 1]]
            qb = [vb_b[i + 1], vt_b[i + 1], vt_b[i], vb_b[i]]
            qi = [vb_b[i], vb_f[i], vb_f[i + 1], vb_b[i + 1]]
            qo = [vt_f[i], vt_b[i], vt_b[i + 1], vt_f[i + 1]]
            if flip:
                qf.reverse(); qb.reverse(); qi.reverse(); qo.reverse()
            self._add_face_safe(bm, qf, smooth=False)
            self._add_face_safe(bm, qb, smooth=False)
            self._add_face_safe(bm, qi, smooth=True)
            self._add_face_safe(bm, qo, smooth=True)

        p0_cope = v_out + az * (z_spring + arch_thick + 0.95)
        p1_cope = v_in + az * (z_top + 0.35)
        self.add_strut(trim_key, p0_cope, p1_cope, width * 1.12, 0.42)

        idx = steps // 2
        u_s, z_arch_top = pts_top[idx]
        z_cope = 0.5 * (p0_cope.z + p1_cope.z)
        if z_cope > z_arch_top + 0.18:
            p_xy = v_out + au * u_s
            self.add_box(trim_key, (p_xy.x, p_xy.y, 0.5 * (z_arch_top + z_cope)), (width * 0.42, width * 0.42, z_cope - z_arch_top + 0.15))

    def build_blender_objects(self):
        """Convert each accumulated bmesh into a clean finalized Blender mesh object."""
        objs = []
        total_tris = 0
        for key, (obj_name, mat, uv_scale) in self.materials_cfg.items():
            bm = self.bms[key]
            if len(bm.verts) == 0:
                bm.free()
                continue
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            me = bpy.data.meshes.new(obj_name)
            bm.to_mesh(me)
            bm.free()

            obj = bpy.data.objects.new(obj_name, me)
            bpy.context.collection.objects.link(obj)
            if len(me.materials) == 0:
                me.materials.append(mat)
            else:
                me.materials[0] = mat
            _ensure_box_uv(obj, uv_scale)
            me.update()

            tris = sum(max(0, len(p.vertices) - 2) for p in me.polygons)
            total_tris += tris
            objs.append(obj)
            print(f"  [MESH] {obj_name:30s}: {len(me.vertices):6d} verts, {tris:6d} tris")
        print(f"  [TOTAL] {len(objs)} mesh objects, {total_tris} triangles")
        return objs


# ==============================================================================
#  FACADE & ARCHITECTURAL MODULE BUILDERS
# ==============================================================================
def build_facade_wall(
    bank: MeshBank,
    origin_xy,
    axis_u,
    axis_v,
    width,
    z0,
    z1,
    n_major_bays,
    lights_per_bay,
    floor_h=3.88,
    pier_proj=0.68,
    mull_proj=0.38,
    corner_pier_w=1.85,
    major_pier_w=1.22,
    mull_w=0.44,
    add_end_piers=(True, True),
    top_arcade_z=None,
    belt_zs=(),
    arch_steps=3,
    chamfer_major=True,
):
    """Build a crisp Neo-Gothic vertical facade strip with unbroken stone piers & bronze spandrels."""
    orig = Vector((origin_xy[0], origin_xy[1], 0.0))
    au = Vector(axis_u).normalized()
    av = Vector(axis_v).normalized()
    hw = width * 0.5

    # 1. Recessed glazing backing plate (2 tris!)
    bank.add_front_plate("glass", orig, au, av, 0.0, -0.22, z0, z1, max(1.0, width - 1.4))

    # 2. Recessed floor-by-floor dark bronze spandrels (2 tris per floor!)
    z_spandrel_limit = top_arcade_z if top_arcade_z is not None else z1
    zf = z0 + 2.55
    while zf < z_spandrel_limit - 1.1:
        bank.add_front_plate("bronze", orig, au, av, 0.0, 0.04, zf, zf + 1.28, max(1.0, width - 1.3))
        zf += floor_h

    for bz in belt_zs:
        if z0 + 2.0 < bz < z_spandrel_limit - 2.0:
            bank.add_vertical_fin("trim", orig, au, av, 0.0, 0.16, bz - 0.42, bz + 0.52, width + 0.10, 0.58)

    # 3. Major vertical glazed-terracotta piers
    bay_span = (width - corner_pier_w) / n_major_bays
    major_us = [-hw + corner_pier_w * 0.5 + i * bay_span for i in range(n_major_bays + 1)]

    for idx, u_pos in enumerate(major_us):
        if idx == 0 and not add_end_piers[0]:
            continue
        if idx == n_major_bays and not add_end_piers[1]:
            continue
        is_corner = (idx == 0 or idx == n_major_bays)
        pw = corner_pier_w if is_corner else major_pier_w
        pj = pier_proj * (1.14 if is_corner else 1.0)
        p_xy = orig + au * u_pos + av * (pj * 0.35)
        if chamfer_major or is_corner:
            if abs(au.x) > 0.5:
                bank.add_chamfered_pier("terracotta", p_xy.x, p_xy.y, z0, z1, pw, pj + 0.55, chamfer=min(0.24, pw * 0.18), cap_ends=False)
            else:
                bank.add_chamfered_pier("terracotta", p_xy.x, p_xy.y, z0, z1, pj + 0.55, pw, chamfer=min(0.24, pw * 0.18), cap_ends=False)
        else:
            bank.add_vertical_fin("terracotta", orig, au, av, u_pos, pj * 0.35, z0, z1, pw, pj + 0.55)

    # 4. Crisp 6-tri projecting vertical mullions + upper pointed-arch colonnades
    for b in range(n_major_bays):
        u_l = major_us[b] + (corner_pier_w * 0.5 if b == 0 else major_pier_w * 0.5)
        u_r = major_us[b + 1] - (corner_pier_w * 0.5 if b == n_major_bays - 1 else major_pier_w * 0.5)
        clear_w = u_r - u_l
        if clear_w < 0.8:
            continue

        light_w = clear_w / lights_per_bay
        mull_top_z = (top_arcade_z + (z1 - top_arcade_z) * 0.62) if top_arcade_z is not None else z1
        for m in range(1, lights_per_bay):
            um = u_l + m * light_w
            bank.add_vertical_fin("terracotta", orig, au, av, um, mull_proj * 0.32, z0, mull_top_z, mull_w, mull_proj + 0.45)

        if top_arcade_z is not None and z1 - top_arcade_z > 3.5:
            arch_h = z1 - top_arcade_z
            uc_bay = 0.5 * (u_l + u_r)
            bank.add_front_plate("bronze", orig, au, av, uc_bay, -0.10, top_arcade_z, z1 - 0.5, clear_w + 0.15)
            # Crisp Gothic pointed hood arch spanning the bay
            hood_spring = top_arcade_z + arch_h * 0.48
            hood_apex = z1 - 1.10
            bank.add_pointed_arch(
                "terracotta", orig + au * uc_bay + av * (pier_proj * 0.28), au, av,
                span=clear_w + 0.12, spring_z=hood_spring, apex_z=hood_apex,
                arch_thick=0.52, depth=pier_proj + 0.42, spandrel_top_z=z1, steps=arch_steps
            )


def build_ground_arcade_strip(bank: MeshBank, origin_xy, axis_u, axis_v, width, n_arches, skip_center_indices=(), hero=True):
    """Monumental ground-floor Gothic pointed-arch arcade colonnade (Z = 1.8 .. 15.2m)."""
    orig = Vector((origin_xy[0], origin_xy[1], 0.0))
    au = Vector(axis_u).normalized()
    av = Vector(axis_v).normalized()
    hw = width * 0.5
    bay_w = width / n_arches
    pier_w = min(1.75, bay_w * 0.28)

    for i in range(n_arches + 1):
        if i in skip_center_indices and (i - 1) in skip_center_indices:
            continue
        up = -hw + i * bay_w
        is_end = (i == 0 or i == n_arches)
        pw = pier_w * (1.16 if is_end else 1.0)
        p_xy = orig + au * up + av * 0.22
        if hero or is_end:
            if abs(au.x) > 0.5:
                bank.add_chamfered_pier("terracotta", p_xy.x, p_xy.y, Z_PLINTH, Z_ARCADE_TOP, pw, 1.40, chamfer=0.22, cap_ends=False)
                bank.add_box("trim", p_xy + Vector((0.0, 0.0, 10.35)), (pw + 0.32, 1.62, 0.65))
            else:
                bank.add_chamfered_pier("terracotta", p_xy.x, p_xy.y, Z_PLINTH, Z_ARCADE_TOP, 1.40, pw, chamfer=0.22, cap_ends=False)
                bank.add_box("trim", p_xy + Vector((0.0, 0.0, 10.35)), (1.62, pw + 0.32, 0.65))
        else:
            bank.add_vertical_fin("terracotta", orig, au, av, up, 0.22, Z_PLINTH, Z_ARCADE_TOP, pw, 1.40)
            bank.add_vertical_fin("trim", orig, au, av, up, 0.24, 10.02, 10.68, pw + 0.28, 1.56)

    for b in range(n_arches):
        if b in skip_center_indices:
            continue
        uc = -hw + (b + 0.5) * bay_w
        span = max(1.4, bay_w - pier_w * 0.96)
        # Per-bay recessed glazing & bronze mezzanine bar (keeps skipped Broadway portal 100% open!)
        bank.add_front_plate("glass", orig, au, av, uc, -0.52, Z_PLINTH, Z_ARCADE_TOP, bay_w)
        bank.add_front_plate("bronze", orig, au, av, uc, -0.34, 7.38, 8.22, bay_w)
        bank.add_pointed_arch(
            "terracotta", orig + au * uc + av * 0.22, au, av,
            span=span, spring_z=10.55, apex_z=13.95,
            arch_thick=0.58, depth=1.30, spandrel_top_z=Z_ARCADE_TOP, steps=3 if hero else 2
        )
        bank.add_vertical_fin("bronze", orig, au, av, uc, -0.38, Z_PLINTH, 13.4, 0.24, 0.24)


def build_broadway_portal(bank: MeshBank):
    """Iconic deeply recessed 4-stepped Neo-Gothic Cathedral Entrance Portal on Broadway (Y = -23.0)."""
    au = Vector((1.0, 0.0, 0.0))
    av = Vector((0.0, -1.0, 0.0))

    bank.add_rect_prism("granite", -7.2, 7.2, -HALF_D - 0.95, -HALF_D + 0.4, 0.0, 0.32)
    bank.add_rect_prism("granite", -6.6, 6.6, -HALF_D - 0.55, -HALF_D + 0.4, 0.32, 0.65)

    # Warm glowing cathedral lobby depth behind ornate bronze triple entrance doors (100% unobstructed!)
    bank.add_front_plate("glow", (0.0, -HALF_D + 1.85, 0.0), au, av, 0.0, 0.0, 0.65, 13.8, 8.8)
    for bx in (-4.1, -1.45, 1.45, 4.1):
        bank.add_vertical_fin("bronze", (0.0, -HALF_D + 1.55, 0.0), au, av, bx, 0.0, 0.65, 13.4, 0.38, 0.38)
    bank.add_rect_prism("bronze", -4.4, 4.4, -HALF_D + 1.38, -HALF_D + 1.72, 5.2, 6.0)
    bank.add_rect_prism("bronze", -4.4, 4.4, -HALF_D + 1.38, -HALF_D + 1.72, 9.2, 9.7)
    bank.add_rose_ring("bronze", (0.0, -HALF_D + 1.52, 11.45), au, av, 1.45, 1.12, 0.28, segs=24)

    # 4 nested receding Gothic pointed archivolts + 24-segment clustered jamb colonnettes!
    steps_cfg = [
        (11.4, 9.6, 15.8, -0.45, 0.88, 0.68, "terracotta", 17.6),
        (9.9,  9.5, 15.0,  0.15, 0.72, 0.56, "trim",       16.8),
        (8.5,  9.4, 14.3,  0.68, 0.62, 0.50, "terracotta", 16.0),
        (7.2,  9.3, 13.5,  1.12, 0.52, 0.44, "trim",       15.2),
    ]
    for span, sp_z, ap_z, y_off, dp, th, mk, spand_z in steps_cfg:
        bank.add_pointed_arch(
            mk, (0.0, -HALF_D + y_off, 0.0), au, av,
            span=span, spring_z=sp_z, apex_z=ap_z,
            arch_thick=th, depth=dp, spandrel_top_z=spand_z, steps=6
        )
        for sgn in (-1.0, 1.0):
            cx = sgn * (span * 0.5 + th * 0.35)
            cy = -HALF_D + y_off
            bank.add_regular_frustum(mk, cx, cy, 0.65, sp_z, 0.28, 0.26, segments=24, smooth=True, cap_bot=False, cap_top=False)
            bank.add_box("trim", (cx, cy, sp_z + 0.15), (0.68, 0.68, 0.46))

    for sgn in (-1.0, 1.0):
        px, py = sgn * 6.55, -HALF_D - 0.50
        bank.add_chamfered_pier("terracotta", px, py, 0.65, 17.8, 1.85, 1.85, chamfer=0.28, cap_ends=True)
        bank.add_gothic_pinnacle("terracotta", "trim", "gold", px, py, 17.8, 5.4, 1.50, copper_cap=False, hero=True)

    bank.add_pointed_gable(
        "terracotta", "trim", (0.0, -HALF_D - 0.62, 0.0), au, av,
        width=12.4, base_z=15.8, apex_z=21.6, depth=1.10,
        raking_thick=0.50, n_crockets=3, gold_key="gold", finial_h=2.4
    )
    bank.add_rose_ring("trim", (0.0, -HALF_D - 0.80, 18.25), au, av, 1.25, 0.82, 0.32, segs=24)
    bank.add_circle_disk("gold", (0.0, -HALF_D - 0.94, 18.25), au, av, 0.55, segs=24)


def add_u_perimeter_band(bank: MeshBank, mat_key, z0, z1, inset=0.0):
    """Solid U-shaped horizontal band/slab/cornice matching the 64m x 46m Woolworth U-footprint."""
    bank.add_rect_prism(mat_key, -HALF_W - inset, HALF_W + inset, WING_FRONT_Y - inset, COURT_Y + inset, z0, z1)
    # Only emit the proud central Broadway tower front bump when not deeply inset (keeps ground portal 100% open!)
    if -HALF_D - inset < WING_FRONT_Y + 0.15:
        bank.add_rect_prism(mat_key, -TOWER_W * 0.5 - inset, TOWER_W * 0.5 + inset, -HALF_D - inset, WING_FRONT_Y + 0.25, z0, z1)
    bank.add_rect_prism(mat_key, -HALF_W - inset, -COURT_HALF_X + inset, COURT_Y - 0.25, HALF_D + inset, z0, z1)
    bank.add_rect_prism(mat_key, COURT_HALF_X - inset, HALF_W + inset, COURT_Y - 0.25, HALF_D + inset, z0, z1)


def add_u_wing_cornice_and_parapet(bank: MeshBank, z_cornice=Z_BASE_TOP):
    """Multi-stepped Gothic cornice, pierced parapet, steep green copper wing roofs & corner pinnacles."""
    for sgn in (-1.0, 1.0):
        x_out = sgn * HALF_W
        x_in_front = sgn * (TOWER_W * 0.5)
        x_in_rear = sgn * COURT_HALF_X
        x0_f, x1_f = min(x_out, x_in_front), max(x_out, x_in_front)
        x0_r, x1_r = min(x_out, x_in_rear), max(x_out, x_in_rear)

        for k, (zb, zt, ov) in enumerate([
            (z_cornice - 1.05, z_cornice - 0.45, 0.32),
            (z_cornice - 0.45, z_cornice + 0.12, 0.58),
            (z_cornice + 0.12, z_cornice + 0.65, 0.78),
        ]):
            mk = "trim" if k != 1 else "terracotta"
            bank.add_rect_prism(mk, x0_f - ov, x1_f + ov, WING_FRONT_Y - ov, COURT_Y + ov, zb, zt)
            bank.add_rect_prism(mk, x0_r - ov, x1_r + ov, COURT_Y - 0.3, HALF_D + ov, zb, zt)

        z_pb, z_pt = z_cornice + 0.65, z_cornice + 2.55
        bank.add_rect_prism("trim", x0_f - 0.3, x1_f + 0.3, WING_FRONT_Y - 0.55, WING_FRONT_Y + 0.15, z_pb, z_pt - 0.35)
        bank.add_rect_prism("terracotta", x0_f - 0.42, x1_f + 0.42, WING_FRONT_Y - 0.68, WING_FRONT_Y + 0.22, z_pt - 0.35, z_pt)

        fx0 = x_out - 0.15 if sgn > 0 else x_out - 0.55
        fx1 = x_out + 0.55 if sgn > 0 else x_out + 0.15
        bank.add_rect_prism("trim", fx0, fx1, WING_FRONT_Y - 0.55, HALF_D + 0.55, z_pb, z_pt - 0.35)
        bank.add_rect_prism("terracotta", fx0 - 0.10, fx1 + 0.10, WING_FRONT_Y - 0.65, HALF_D + 0.65, z_pt - 0.35, z_pt)

        bank.add_rect_prism("trim", x0_r - 0.3, x1_r + 0.3, HALF_D - 0.15, HALF_D + 0.55, z_pb, z_pt - 0.35)
        bank.add_rect_prism("terracotta", x0_r - 0.42, x1_r + 0.42, HALF_D - 0.22, HALF_D + 0.68, z_pt - 0.35, z_pt)

        cx0 = x_in_rear - 0.55 if sgn > 0 else x_in_rear - 0.15
        cx1 = x_in_rear + 0.15 if sgn > 0 else x_in_rear + 0.55
        bank.add_rect_prism("trim", cx0, cx1, COURT_Y, HALF_D + 0.50, z_pb, z_pt)

        # Steep oxidized green-copper-patina mansard/hipped wing roofs (Z = 116.3 .. 124.6m)
        rcx_f = 0.5 * (x0_f + x1_f)
        rcy_f = 0.5 * (WING_FRONT_Y + COURT_Y)
        rw_f = abs(x1_f - x0_f) - 1.0
        rd_f = abs(COURT_Y - WING_FRONT_Y) - 1.0
        bank.add_tapered_pyramid("copper", rcx_f, rcy_f, z_cornice + 1.3, z_cornice + 9.4, rw_f, rd_f, rw_f * 0.42, rd_f * 0.42, cap_bot=False)
        bank.add_box("gold", (rcx_f, rcy_f, z_cornice + 9.62), (rw_f * 0.44, 0.35, 0.58))

        rcx_r = 0.5 * (x0_r + x1_r)
        rcy_r = 0.5 * (COURT_Y - 1.5 + HALF_D)
        rw_r = abs(x1_r - x0_r) - 1.2
        rd_r = abs(HALF_D - (COURT_Y - 1.5)) - 1.0
        bank.add_tapered_pyramid("copper", rcx_r, rcy_r, z_cornice + 1.3, z_cornice + 9.2, rw_r, rd_r, rw_r * 0.36, rd_r * 0.55, cap_bot=False)
        bank.add_box("gold", (rcx_r, rcy_r, z_cornice + 9.42), (0.35, rd_r * 0.56, 0.58))

        # Sculpted Pointed Gothic Dormer Gables piercing the green copper wing roofs
        bank.add_pointed_gable(
            "terracotta", "trim", (rcx_f, WING_FRONT_Y - 0.10, 0.0), (1.0, 0.0, 0.0), (0.0, -1.0, 0.0),
            width=7.8, base_z=z_cornice + 1.8, apex_z=z_cornice + 8.8, depth=2.5,
            raking_thick=0.45, n_crockets=2, gold_key="gold", finial_h=2.2
        )
        bank.add_front_plate("glass", (rcx_f, WING_FRONT_Y - 0.22, 0.0), (1.0, 0.0, 0.0), (0.0, -1.0, 0.0), 0.0, 0.0, z_cornice + 2.6, z_cornice + 6.0, 3.4)

        for dy in (-10.5, 11.5):
            bank.add_pointed_gable(
                "terracotta", "trim", (x_out + sgn * 0.08, dy, 0.0), (0.0, 1.0, 0.0), (sgn, 0.0, 0.0),
                width=7.6, base_z=z_cornice + 1.8, apex_z=z_cornice + 8.6, depth=2.5,
                raking_thick=0.44, n_crockets=2, gold_key="gold", finial_h=2.0
            )
            bank.add_front_plate("glass", (x_out + sgn * 0.20, dy, 0.0), (0.0, 1.0, 0.0), (sgn, 0.0, 0.0), 0.0, 0.0, z_cornice + 2.6, z_cornice + 6.0, 3.2)

        bank.add_pointed_gable(
            "terracotta", "trim", (rcx_r, HALF_D + 0.10, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0),
            width=7.2, base_z=z_cornice + 1.8, apex_z=z_cornice + 8.4, depth=2.3,
            raking_thick=0.42, n_crockets=2, gold_key="gold", finial_h=1.9
        )

        # 6 Hero Corner Gothic Pinnacle Turrets crowning all outer corners of both U-wings
        for px, py, ph, pw in [
            (x_out - sgn * 0.35, WING_FRONT_Y + 0.35, 13.8, 2.50),
            (x_out - sgn * 0.35, HALF_D - 0.35,       13.4, 2.40),
            (x_in_rear + sgn * 0.45, HALF_D - 0.35,   11.6, 2.10),
        ]:
            bank.add_gothic_pinnacle("terracotta", "trim", "gold", px, py, z_cornice - 0.2, ph, pw, copper_cap=True, hero=True)

        for dy in (-16.0, -3.5, 4.5, 17.5):
            bank.add_gothic_pinnacle("terracotta", "trim", "gold", x_out - sgn * 0.18, dy, z_cornice + 0.6, 5.0, 1.02, copper_cap=False, hero=False)


# ==============================================================================
#  MAIN BUILDING SECTIONS
# ==============================================================================
def build_base_u_block(bank: MeshBank):
    """Build the U-shaped 29-story Neo-Gothic cream glazed-terracotta base block (Z = 0 .. 115m)."""
    add_u_perimeter_band(bank, "granite", 0.0, 0.92, inset=0.35)
    add_u_perimeter_band(bank, "granite", 0.92, Z_PLINTH, inset=0.18)

    add_u_perimeter_band(bank, "terracotta", Z_PLINTH, Z_MEZZ_TOP, inset=-2.25)
    add_u_perimeter_band(bank, "terracotta", Z_MEZZ_TOP, Z_BASE_TOP, inset=-0.85)

    for sgn in (-1.0, 1.0):
        bank.add_chamfered_pier("terracotta", sgn * (TOWER_W * 0.5), WING_FRONT_Y - 0.15, Z_PLINTH, Z_BASE_TOP, 2.25, 1.65, chamfer=0.25, cap_ends=False)

    # Low 3-story skylit lobby court podium inside the rear U-court (Z = 0..14.0m)
    bank.add_rect_prism("granite", -COURT_HALF_X, COURT_HALF_X, COURT_Y, HALF_D - 4.0, 0.0, 1.8)
    bank.add_rect_prism("terracotta", -COURT_HALF_X, COURT_HALF_X, COURT_Y, HALF_D - 4.0, 1.8, 13.8)
    bank.add_rect_prism("trim", -COURT_HALF_X - 0.25, COURT_HALF_X + 0.25, COURT_Y, HALF_D - 3.7, 13.5, 14.3)
    bank.add_tapered_pyramid("glass", 0.0, COURT_Y + 8.0, 14.2, 16.4, 21.0, 12.0, 15.0, 3.0, cap_bot=False)
    for sx in (-6.0, 0.0, 6.0):
        bank.add_box("bronze", (sx, COURT_Y + 8.0, 15.35), (0.30, 12.2, 2.25))

    # Ground-Floor Monumental Pointed-Arch Arcade Colonnades (Z = 1.8 .. 15.2m)
    build_ground_arcade_strip(bank, (-22.5, WING_FRONT_Y), (1.0, 0.0, 0.0), (0.0, -1.0, 0.0), 19.0, 3)
    build_ground_arcade_strip(bank, (22.5, WING_FRONT_Y),  (1.0, 0.0, 0.0), (0.0, -1.0, 0.0), 19.0, 3)
    build_ground_arcade_strip(bank, (0.0, -HALF_D), (1.0, 0.0, 0.0), (0.0, -1.0, 0.0), TOWER_W, 5, skip_center_indices=(1, 2, 3))
    build_broadway_portal(bank)

    build_ground_arcade_strip(bank, (HALF_W, 0.3),  (0.0, 1.0, 0.0), (1.0, 0.0, 0.0), 45.4, 7, hero=True)
    build_ground_arcade_strip(bank, (-HALF_W, 0.3), (0.0, 1.0, 0.0), (-1.0, 0.0, 0.0), 45.4, 7, hero=False)
    build_ground_arcade_strip(bank, (-23.0, HALF_D), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), 18.0, 3, hero=False)
    build_ground_arcade_strip(bank, (23.0, HALF_D),  (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), 18.0, 3, hero=False)
    build_ground_arcade_strip(bank, (0.0, HALF_D - 4.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), 28.0, 5, hero=False)

    # 4th-Story Gothic Stringcourse Cornice & Gallery Balustrade (Z = 15.2 .. 18.2m)
    add_u_perimeter_band(bank, "trim", 15.20, 16.05, inset=0.45)
    add_u_perimeter_band(bank, "terracotta", 16.05, 16.75, inset=0.72)
    add_u_perimeter_band(bank, "trim", 16.75, Z_MEZZ_TOP, inset=0.42)

    # Main 29-Story Neo-Gothic Vertical Piers, Bronze Spandrels & Upper Colonnades (Z = 18.2 .. 115.0m)
    base_belts = (56.8, 83.8)
    build_facade_wall(
        bank, (-22.5, WING_FRONT_Y), (1.0, 0.0, 0.0), (0.0, -1.0, 0.0),
        width=19.0, z0=Z_MEZZ_TOP, z1=Z_BASE_TOP, n_major_bays=3, lights_per_bay=2,
        top_arcade_z=Z_BASE_ARCADE, belt_zs=base_belts, add_end_piers=(True, False), chamfer_major=True
    )
    build_facade_wall(
        bank, (22.5, WING_FRONT_Y), (1.0, 0.0, 0.0), (0.0, -1.0, 0.0),
        width=19.0, z0=Z_MEZZ_TOP, z1=Z_BASE_TOP, n_major_bays=3, lights_per_bay=2,
        top_arcade_z=Z_BASE_ARCADE, belt_zs=base_belts, add_end_piers=(False, True), chamfer_major=True
    )
    build_facade_wall(
        bank, (0.0, -HALF_D), (1.0, 0.0, 0.0), (0.0, -1.0, 0.0),
        width=TOWER_W, z0=Z_MEZZ_TOP, z1=Z_BASE_TOP, n_major_bays=3, lights_per_bay=3,
        pier_proj=0.82, mull_proj=0.45, corner_pier_w=2.10, major_pier_w=1.35, mull_w=0.46,
        top_arcade_z=None, belt_zs=base_belts, chamfer_major=True
    )
    build_facade_wall(
        bank, (HALF_W, 0.3), (0.0, 1.0, 0.0), (1.0, 0.0, 0.0),
        width=45.4, z0=Z_MEZZ_TOP, z1=Z_BASE_TOP, n_major_bays=7, lights_per_bay=2,
        top_arcade_z=Z_BASE_ARCADE, belt_zs=base_belts, chamfer_major=False
    )
    build_facade_wall(
        bank, (-HALF_W, 0.3), (0.0, 1.0, 0.0), (-1.0, 0.0, 0.0),
        width=45.4, z0=Z_MEZZ_TOP, z1=Z_BASE_TOP, n_major_bays=7, lights_per_bay=2,
        top_arcade_z=Z_BASE_ARCADE, belt_zs=base_belts, chamfer_major=False
    )
    build_facade_wall(
        bank, (-23.0, HALF_D), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0),
        width=18.0, z0=Z_MEZZ_TOP, z1=Z_BASE_TOP, n_major_bays=3, lights_per_bay=2,
        top_arcade_z=Z_BASE_ARCADE, belt_zs=base_belts, arch_steps=2, chamfer_major=False
    )
    build_facade_wall(
        bank, (23.0, HALF_D), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0),
        width=18.0, z0=Z_MEZZ_TOP, z1=Z_BASE_TOP, n_major_bays=3, lights_per_bay=2,
        top_arcade_z=Z_BASE_ARCADE, belt_zs=base_belts, arch_steps=2, chamfer_major=False
    )
    build_facade_wall(
        bank, (-COURT_HALF_X, 13.0), (0.0, 1.0, 0.0), (1.0, 0.0, 0.0),
        width=20.0, z0=Z_MEZZ_TOP, z1=Z_BASE_TOP, n_major_bays=3, lights_per_bay=2,
        top_arcade_z=Z_BASE_ARCADE, belt_zs=base_belts, arch_steps=2, chamfer_major=False
    )
    build_facade_wall(
        bank, (COURT_HALF_X, 13.0), (0.0, 1.0, 0.0), (-1.0, 0.0, 0.0),
        width=20.0, z0=Z_MEZZ_TOP, z1=Z_BASE_TOP, n_major_bays=3, lights_per_bay=2,
        top_arcade_z=Z_BASE_ARCADE, belt_zs=base_belts, arch_steps=2, chamfer_major=False
    )
    build_facade_wall(
        bank, (0.0, COURT_Y), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0),
        width=TOWER_W, z0=Z_MEZZ_TOP, z1=Z_BASE_TOP, n_major_bays=3, lights_per_bay=3,
        pier_proj=0.72, mull_proj=0.40, corner_pier_w=2.00, major_pier_w=1.30, mull_w=0.44,
        top_arcade_z=None, belt_zs=base_belts, chamfer_major=False
    )

    add_u_wing_cornice_and_parapet(bank, Z_BASE_TOP)


def build_central_tower(bank: MeshBank):
    """Slender Central Neo-Gothic Tower (26m x 26m, Z = 115.0m .. 205.0m)."""
    ht = TOWER_W * 0.5  # 13.0m

    # TIER 1: Main Tower Shaft (26m x 26m, Z = 115.0 .. 170.0m)
    bank.add_rect_prism("terracotta", TCX - ht + 0.85, TCX + ht - 0.85, TCY - ht + 0.85, TCY + ht - 0.85, Z_BASE_TOP, Z_TOWER_SETBACK)

    tower_faces = [
        ((TCX, TCY - ht), (1.0, 0.0, 0.0), (0.0, -1.0, 0.0)),
        ((TCX, TCY + ht), (1.0, 0.0, 0.0), (0.0,  1.0, 0.0)),
        ((TCX + ht, TCY), (0.0, 1.0, 0.0), (1.0,  0.0, 0.0)),
        ((TCX - ht, TCY), (0.0, 1.0, 0.0), (-1.0, 0.0, 0.0)),
    ]
    for orig_xy, au, av in tower_faces:
        build_facade_wall(
            bank, orig_xy, au, av,
            width=TOWER_W, z0=Z_BASE_TOP, z1=Z_TOWER_SETBACK,
            n_major_bays=3, lights_per_bay=3, floor_h=3.90,
            pier_proj=0.82, mull_proj=0.45, corner_pier_w=2.10, major_pier_w=1.35, mull_w=0.46,
            top_arcade_z=Z_TOWER_ARCADE, belt_zs=(142.5,), arch_steps=4, chamfer_major=True
        )
        au_v, av_v = Vector(au), Vector(av)
        for u_bay in (-8.1, 0.0, 8.1):
            p_g = Vector((orig_xy[0], orig_xy[1], 0.0)) + au_v * u_bay + av_v * 0.60
            bank.add_pointed_gable(
                "terracotta", "trim", p_g, au, av,
                width=6.8, base_z=167.2, apex_z=172.0, depth=0.92,
                raking_thick=0.38, n_crockets=0, gold_key=None, finial_h=1.5
            )

    # 42nd-Floor Corbeled Observation Cornice & Pierced Balustrade (Z = 168.8 .. 172.8m)
    for zb, zt, h_ext, mk in [
        (168.8, 169.5, ht + 0.45, "trim"),
        (169.5, 170.3, ht + 0.85, "terracotta"),
        (170.3, 170.9, ht + 1.05, "trim"),
    ]:
        bank.add_rect_prism(mk, TCX - h_ext, TCX + h_ext, TCY - h_ext, TCY + h_ext, zb, zt)

    pb_ext, pb_th = ht + 0.80, 0.62
    bank.add_rect_prism("trim", TCX - pb_ext, TCX + pb_ext, TCY - pb_ext, TCY - pb_ext + pb_th, 170.9, 172.8)
    bank.add_rect_prism("trim", TCX - pb_ext, TCX + pb_ext, TCY + pb_ext - pb_th, TCY + pb_ext, 170.9, 172.8)
    bank.add_rect_prism("trim", TCX - pb_ext, TCX - pb_ext + pb_th, TCY - pb_ext, TCY + pb_ext, 170.9, 172.8)
    bank.add_rect_prism("trim", TCX + pb_ext - pb_th, TCX + pb_ext, TCY - pb_ext, TCY + pb_ext, 170.9, 172.8)

    # 4 SCULPTED OCTAGONAL CORNER TURRETS / TOURELLES (Z = 164.5 .. 203.2m)
    turret_off = 12.1
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            tx, ty = TCX + sx * turret_off, TCY + sy * turret_off
            bank.add_regular_frustum("trim", tx, ty, 164.5, 167.5, 1.25, 2.05, segments=8, smooth=False, angle_offset=math.pi / 8, cap_top=False)
            bank.add_regular_frustum("terracotta", tx, ty, 167.5, 170.6, 2.05, 2.45, segments=8, smooth=False, angle_offset=math.pi / 8, cap_bot=False)

            bank.add_regular_frustum("glass", tx, ty, 170.6, 189.2, 1.92, 1.92, segments=8, smooth=False, angle_offset=math.pi / 8, cap_bot=False, cap_top=False)
            for zb in (175.0, 179.5, 184.0):
                bank.add_regular_frustum("bronze", tx, ty, zb, zb + 0.9, 2.02, 2.02, segments=8, smooth=False, angle_offset=math.pi / 8, cap_bot=False, cap_top=False)

            for k in range(8):
                ang = math.pi / 8 + (2.0 * math.pi * k) / 8
                rx, ry = tx + 2.18 * math.cos(ang), ty + 2.18 * math.sin(ang)
                bank.add_box("terracotta", (rx, ry, 180.05), (0.58, 0.58, 19.1))

            bank.add_regular_frustum("trim", tx, ty, 188.6, 189.8, 2.35, 2.70, segments=8, smooth=False, angle_offset=math.pi / 8)
            bank.add_regular_frustum("terracotta", tx, ty, 189.8, 191.2, 2.66, 2.52, segments=8, smooth=False, angle_offset=math.pi / 8, cap_bot=False)

            for mx in (-1.0, 1.0):
                for my in (-1.0, 1.0):
                    bank.add_gothic_pinnacle("terracotta", "trim", "gold", tx + mx * 1.75, ty + my * 1.75, 190.8, 4.4, 0.72, copper_cap=False, hero=False)

            bank.add_regular_frustum("copper", tx, ty, 191.2, 201.4, 2.22, 0.12, segments=8, smooth=False, angle_offset=math.pi / 8, cap_bot=False)
            for k in range(0, 8, 2):
                ang = math.pi / 8 + (2.0 * math.pi * k) / 8
                p0 = (tx + 2.24 * math.cos(ang), ty + 2.24 * math.sin(ang), 191.2)
                p1 = (tx + 0.14 * math.cos(ang), ty + 0.14 * math.sin(ang), 201.4)
                bank.add_strut("gold", p0, p1, 0.16, 0.16)
            bank.add_crocket_bud("gold", (tx, ty, 202.05), 0.72, 1.85, double_ended=True)

    # TIER 2: Recessed Upper Belfry Core (20.0m x 20.0m, Z = 170.0 .. 193.0m)
    hb = 10.0
    bank.add_rect_prism("terracotta", TCX - hb + 0.8, TCX + hb - 0.8, TCY - hb + 0.8, TCY + hb - 0.8, Z_TOWER_SETBACK, Z_BELFRY_TOP)

    belfry_faces = [
        ((TCX, TCY - hb), (1.0, 0.0, 0.0), (0.0, -1.0, 0.0)),
        ((TCX, TCY + hb), (1.0, 0.0, 0.0), (0.0,  1.0, 0.0)),
        ((TCX + hb, TCY), (0.0, 1.0, 0.0), (1.0,  0.0, 0.0)),
        ((TCX - hb, TCY), (0.0, 1.0, 0.0), (-1.0, 0.0, 0.0)),
    ]
    for orig_xy, au, av in belfry_faces:
        build_facade_wall(
            bank, orig_xy, au, av,
            width=20.0, z0=Z_TOWER_SETBACK, z1=Z_BELFRY_TOP,
            n_major_bays=3, lights_per_bay=2, floor_h=3.90,
            pier_proj=0.72, mull_proj=0.38, corner_pier_w=1.85, major_pier_w=1.20, mull_w=0.40,
            top_arcade_z=183.5, arch_steps=3, chamfer_major=False
        )
        au_v, av_v = Vector(au), Vector(av)

        for u_but in (-3.8, 3.8):
            p_out = Vector((orig_xy[0], orig_xy[1], 0.0)) + au_v * u_but + av_v * 2.55
            p_in = Vector((orig_xy[0], orig_xy[1], 0.0)) + au_v * u_but + av_v * 0.25
            bank.add_chamfered_pier("terracotta", p_out.x, p_out.y, 170.5, 184.5, 1.48, 1.48, chamfer=0.22, cap_ends=False)
            bank.add_gothic_pinnacle("terracotta", "trim", "gold", p_out.x, p_out.y, 184.4, 6.2, 1.38, copper_cap=False, hero=False)
            bank.add_flying_buttress("terracotta", "trim", (p_out.x, p_out.y), (p_in.x, p_in.y), 173.2, 178.4, width=0.86, steps=3)
            bank.add_flying_buttress("terracotta", "trim", (p_out.x, p_out.y), (p_in.x, p_in.y), 179.6, 184.8, width=0.82, steps=3)

        # Monumental Pointed Gothic Gable Dormer with 24-segment Backlit Rose Window!
        p_gab = Vector((orig_xy[0], orig_xy[1], 0.0)) + av_v * 0.65
        bank.add_pointed_gable(
            "terracotta", "trim", p_gab, au, av,
            width=11.4, base_z=185.0, apex_z=197.6, depth=1.55,
            raking_thick=0.52, n_crockets=3, gold_key="gold", finial_h=3.2
        )
        p_rose = Vector((orig_xy[0], orig_xy[1], 190.4)) + av_v * 1.18
        bank.add_rose_ring("trim", p_rose, au, av, 1.78, 1.16, 0.36, segs=24)
        bank.add_circle_disk("glow", p_rose - av_v * 0.14, au, av, 1.18, segs=24)

    # 4 Diagonal Double-Tier Flying Buttresses from Corner Turrets to Upper Belfry Corners
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            p_tur = (TCX + sx * 11.2, TCY + sy * 11.2)
            p_belf = (TCX + sx * 9.1, TCY + sy * 9.1)
            bank.add_flying_buttress("terracotta", "trim", p_tur, p_belf, 173.8, 179.6, width=0.98, steps=3)
            bank.add_flying_buttress("terracotta", "trim", p_tur, p_belf, 181.2, 187.2, width=0.92, steps=3)

    # Upper Belfry Cornice Collar (Z = 192.2 .. 193.8m)
    bank.add_rect_prism("trim", TCX - hb - 0.65, TCX + hb + 0.65, TCY - hb - 0.65, TCY + hb + 0.65, 192.2, 193.0)
    bank.add_rect_prism("terracotta", TCX - hb - 0.85, TCX + hb + 0.85, TCY - hb - 0.85, TCY + hb + 0.85, 193.0, 193.8)

    # TIER 3: 55th-Floor Crown Observation Lantern Gallery (16.4m x 16.4m, Z = 193.0 .. 205.0m)
    hc = 8.2
    bank.add_rect_prism("glow", TCX - hc + 1.35, TCX + hc - 1.35, TCY - hc + 1.35, TCY + hc - 1.35, 194.2, 203.2)
    bank.add_rect_prism("bronze", TCX - hc + 1.05, TCX + hc - 1.05, TCY - hc + 1.05, TCY + hc - 1.05, 193.5, 195.8)
    bank.add_rect_prism("terracotta", TCX - hc + 0.4, TCX + hc - 0.4, TCY - hc + 0.4, TCY + hc - 0.4, 203.0, Z_CROWN_TOP)

    crown_faces = [
        ((TCX, TCY - hc), (1.0, 0.0, 0.0), (0.0, -1.0, 0.0)),
        ((TCX, TCY + hc), (1.0, 0.0, 0.0), (0.0,  1.0, 0.0)),
        ((TCX + hc, TCY), (0.0, 1.0, 0.0), (1.0,  0.0, 0.0)),
        ((TCX - hc, TCY), (0.0, 1.0, 0.0), (-1.0, 0.0, 0.0)),
    ]
    for orig_xy, au, av in crown_faces:
        orig = Vector((orig_xy[0], orig_xy[1], 0.0))
        au_v, av_v = Vector(au), Vector(av)
        n_bays = 5
        bay_w = (2.0 * hc - 2.0) / n_bays
        for i in range(n_bays + 1):
            up = -(hc - 1.0) + i * bay_w
            bank.add_vertical_fin("terracotta", orig, au, av, up, 0.0, 193.6, 203.8, 0.78, 0.90)
        for b in range(n_bays):
            uc = -(hc - 1.0) + (b + 0.5) * bay_w
            bank.add_pointed_arch(
                "terracotta", orig + au_v * uc, au, av,
                span=bay_w - 0.65, spring_z=200.0, apex_z=202.8,
                arch_thick=0.42, depth=0.92, spandrel_top_z=203.8, steps=3
            )
            bank.add_vertical_fin("bronze", orig, au, av, uc, -0.55, 194.2, 202.5, 0.18, 0.18)

        for u_pin in (-3.0, 3.0):
            pp = orig + au_v * u_pin + av_v * 0.45
            bank.add_gothic_pinnacle("terracotta", "trim", "gold", pp.x, pp.y, 201.5, 8.6, 1.15, copper_cap=False, hero=False)

    # Crown Cornice & Parapet Ring (Z = 203.6 .. 205.9m)
    bank.add_rect_prism("trim", TCX - hc - 0.50, TCX + hc + 0.50, TCY - hc - 0.50, TCY + hc + 0.50, 203.6, 204.4)
    bank.add_rect_prism("terracotta", TCX - hc - 0.78, TCX + hc + 0.78, TCY - hc - 0.78, TCY + hc + 0.78, 204.4, 205.3)
    bank.add_rect_prism("trim", TCX - hc - 0.60, TCX + hc + 0.60, TCY - hc - 0.60, TCY + hc + 0.60, 205.3, 205.9)

    # 4 Tall Hero Corner Gothic Crocket Pinnacles framing the copper pyramid base (Z = 191.5 .. 214.2m)
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            px, py = TCX + sx * (hc + 0.15), TCY + sy * (hc + 0.15)
            bank.add_chamfered_pier("terracotta", px, py, 191.5, 204.2, 2.25, 2.25, chamfer=0.36, cap_ends=False)
            bank.add_gothic_pinnacle("terracotta", "trim", "gold", px, py, 204.0, 10.2, 1.92, copper_cap=True, hero=True)


def build_copper_spire_and_finial(bank: MeshBank):
    """Signature Steep Oxidized Green-Copper-Patina Pyramidal Gothic Spire (Z = 205.0m .. 241.400m)."""
    w0, w1 = 15.4, 2.8
    z0, z1 = Z_SPIRE_BASE, Z_SPIRE_TOP

    def _half_w_at(z):
        t = (z - z0) / (z1 - z0)
        return 0.5 * (w0 + (w1 - w0) * t)

    # 1. Main steep oxidized green-copper pyramidal spire
    bank.add_tapered_pyramid("copper", TCX, TCY, z0, z1, w0, w0, w1, w1, cap_bot=False)

    # Horizontal stepped copper + gilded belt moldings
    for zb in (212.4, 219.6, 226.0):
        wb = 2.0 * _half_w_at(zb) + 0.36
        bank.add_tapered_pyramid("copper", TCX, TCY, zb - 0.32, zb + 0.32, wb + 0.08, wb + 0.08, wb - 0.08, wb - 0.08, cap_bot=True, cap_top=True)
        bank.add_tapered_pyramid("gold", TCX, TCY, zb + 0.26, zb + 0.42, wb - 0.02, wb - 0.02, wb - 0.12, wb - 0.12, cap_bot=False, cap_top=True)

    # Vertical standing-seam copper ribs on all 4 faces
    for face_idx in range(4):
        ang = face_idx * math.pi * 0.5
        av = Vector((math.sin(ang), -math.cos(ang), 0.0))
        au = Vector((math.cos(ang), math.sin(ang), 0.0))
        for frac in (-0.34, 0.0, 0.34):
            p_bot = Vector((TCX, TCY, z0)) + av * (w0 * 0.5 + 0.05) + au * (w0 * frac)
            p_top = Vector((TCX, TCY, z1)) + av * (w1 * 0.5 + 0.04) + au * (w1 * frac)
            bank.add_strut("copper", p_bot, p_top, 0.18, 0.18)

    # 2. 4 Bold Gilded Corner Hip Ribs + 10 Tiers of Sculpted Gilded Gothic Crockets!
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            p_bot = Vector((TCX + sx * (w0 * 0.5 + 0.12), TCY + sy * (w0 * 0.5 + 0.12), z0))
            p_top = Vector((TCX + sx * (w1 * 0.5 + 0.08), TCY + sy * (w1 * 0.5 + 0.08), z1))
            bank.add_strut("gold", p_bot, p_top, 0.40, 0.40)

            diag_out = Vector((sx, sy, 0.0)).normalized()
            for k in range(1, 11):
                t = k / 11.0
                cp = p_bot.lerp(p_top, t) + diag_out * (0.34 * (1.0 - 0.45 * t)) + Vector((0.0, 0.0, 0.18))
                sz = 0.64 * (1.0 - 0.50 * t)
                bank.add_crocket_bud("gold", cp, sz, sz * 1.45, double_ended=False)

    # 3. 3 Tiers of Projecting Copper & Gilded Pointed Gothic Dormer Lucarnes (16 lucarnes!)
    # Positioned strictly PROUD of the pyramid base slope so the dormer cheeks, dark backlit lancet,
    # pitched copper roof hood & delicate gilded gable trim all project cleanly into daylight!
    spire_faces = [
        ((1.0, 0.0, 0.0), (0.0, -1.0, 0.0)),
        ((1.0, 0.0, 0.0), (0.0,  1.0, 0.0)),
        ((0.0, 1.0, 0.0), (1.0,  0.0, 0.0)),
        ((0.0, 1.0, 0.0), (-1.0, 0.0, 0.0)),
    ]
    for zb, hd, wd, u_offs in [
        (206.3, 5.2, 2.85, (-2.65, 2.65)),
        (213.6, 5.0, 2.95, (0.0,)),
        (220.6, 4.0, 2.20, (0.0,)),
    ]:
        h_wall = hd * 0.56
        z_eave = zb + h_wall
        z_peak = zb + hd
        d_front = _half_w_at(zb) + 0.22
        d_back = _half_w_at(z_eave) - 0.90
        dormer_depth = max(1.2, d_front - d_back)
        d_mid = 0.5 * (d_front + d_back)

        for au, av in spire_faces:
            au_v, av_v = Vector(au), Vector(av)
            for uo in u_offs:
                center_u = Vector((TCX, TCY, 0.0)) + au_v * uo
                p_front = center_u + av_v * d_front
                p_mid = center_u + av_v * d_mid

                # Copper dormer housing + side cheeks projecting cleanly out of sloped pyramid
                c_body = p_mid + Vector((0.0, 0.0, zb + h_wall * 0.5))
                if abs(au_v.x) > 0.5:
                    bank.add_box("copper", c_body, (wd * 0.92, dormer_depth, h_wall))
                else:
                    bank.add_box("copper", c_body, (dormer_depth, wd * 0.92, h_wall))

                # Crisp dark bronze frame + warm backlit amber lancet window directly on proud front face!
                bank.add_front_plate("bronze", p_front, au, av, 0.0, 0.03, zb + 0.25, z_eave - 0.15, wd * 0.62)
                bank.add_front_plate("glow",   p_front, au, av, 0.0, 0.06, zb + 0.42, z_eave - 0.28, wd * 0.46)
                bank.add_vertical_fin("bronze", p_front, au, av, 0.0, 0.09, zb + 0.35, z_eave - 0.20, 0.14, 0.12)

                # Pitched copper gable roof hood tucking smoothly back into pyramid
                roof_tri = [(-wd * 0.54, z_eave - 0.08), (wd * 0.54, z_eave - 0.08), (0.0, z_peak)]
                bank.add_profile_extrude("copper", roof_tri, p_mid, au, av, dormer_depth + 0.16, include_back=False)

                # Razor-delicate gilded raking gable trim + slender gilded finial needle!
                p_l = p_front - au_v * (wd * 0.55) + Vector((0.0, 0.0, z_eave - 0.08)) + av_v * 0.08
                p_r = p_front + au_v * (wd * 0.55) + Vector((0.0, 0.0, z_eave - 0.08)) + av_v * 0.08
                p_t = p_front + Vector((0.0, 0.0, z_peak + 0.06)) + av_v * 0.08
                bank.add_strut("gold", p_l, p_t, 0.16, 0.20)
                bank.add_strut("gold", p_r, p_t, 0.16, 0.20)
                tip_xy = p_front + av_v * 0.06
                bank.add_tapered_pyramid("gold", tip_xy.x, tip_xy.y, z_peak, z_peak + 1.35, 0.26, 0.26, 0.0, 0.0, cap_bot=False)

    # 4. 24-Segment Openwork Gilded & Copper Finial Lantern Cupola (Z = 231.1 .. 237.85m)
    bank.add_regular_frustum("copper", TCX, TCY, 231.1, 231.9, 2.25, 2.05, segments=24, smooth=True, cap_bot=False)
    bank.add_regular_frustum("gold",   TCX, TCY, 231.9, 232.35, 2.18, 1.92, segments=24, smooth=True, cap_bot=False)
    bank.add_regular_frustum("glow",   TCX, TCY, 232.3, 235.6, 1.15, 1.12, segments=24, smooth=True, cap_bot=False, cap_top=False)

    col_r = 1.68
    for k in range(8):
        a = (2.0 * math.pi * k) / 8
        cx, cy = TCX + col_r * math.cos(a), TCY + col_r * math.sin(a)
        bank.add_regular_frustum("gold", cx, cy, 232.25, 235.55, 0.16, 0.14, segments=24, smooth=True, cap_bot=False, cap_top=False)
        bank.add_crocket_bud("gold", (cx, cy, 236.35), 0.28, 1.15, double_ended=False)
        a_next = (2.0 * math.pi * (k + 1)) / 8
        nx, ny = TCX + col_r * math.cos(a_next), TCY + col_r * math.sin(a_next)
        mx, my = 0.5 * (cx + nx), 0.5 * (cy + ny)
        bank.add_strut("gold", (cx, cy, 235.0), (mx, my, 235.55), 0.13, 0.13)
        bank.add_strut("gold", (nx, ny, 235.0), (mx, my, 235.55), 0.13, 0.13)

    bank.add_regular_frustum("gold", TCX, TCY, 235.4, 235.85, 1.72, 1.96, segments=24, smooth=True, cap_bot=True, cap_top=False)
    bank.add_regular_frustum("gold", TCX, TCY, 235.85, 236.15, 1.96, 1.62, segments=24, smooth=True, cap_bot=False, cap_top=True)

    dome_profile = [(236.10, 1.56), (236.55, 1.38), (237.00, 1.02), (237.45, 0.62), (237.85, 0.34)]
    for i in range(len(dome_profile) - 1):
        za, ra = dome_profile[i]
        zb, rb = dome_profile[i + 1]
        bank.add_regular_frustum("copper", TCX, TCY, za, zb, ra, rb, segments=24, smooth=True, cap_bot=False, cap_top=(i == len(dome_profile) - 2))
    for k in range(8):
        a = (2.0 * math.pi * k) / 8
        ca, sa = math.cos(a), math.sin(a)
        bank.add_strut("gold", (TCX + 1.56 * ca, TCY + 1.56 * sa, 236.10), (TCX + 0.36 * ca, TCY + 0.36 * sa, 237.85), 0.10, 0.10)

    # 5. 24-Segment Gilded Finial Blossom, Orbs & Spire Needle soaring to EXACT Z = 241.400m!
    bank.add_sphere("gold", (TCX, TCY, 238.22), 0.48, segs=24, rings=6)
    for k in range(4):
        a = 0.5 * math.pi * k
        bank.add_crocket_bud("gold", (TCX + 0.48 * math.cos(a), TCY + 0.48 * math.sin(a), 238.30), 0.42, 0.55, double_ended=False)
    bank.add_regular_frustum("gold", TCX, TCY, 238.45, 240.30, 0.28, 0.12, segments=24, smooth=True, cap_bot=False, cap_top=False)
    bank.add_sphere("gold", (TCX, TCY, 240.35), 0.26, segs=24, rings=5)
    bank.add_regular_frustum("gold", TCX, TCY, 240.48, Z_APEX, 0.095, 0.014, segments=24, smooth=True, cap_bot=False, cap_top=True)


def render_extra_verification_views(scratch_dir: str):
    """Optional verification shots (full height + spire close-up + Broadway portal close-up)."""
    os.makedirs(scratch_dir, exist_ok=True)
    scene = bpy.context.scene
    cam_obj = scene.camera
    if not cam_obj:
        return
    orig_loc = cam_obj.location.copy()
    orig_rot = cam_obj.rotation_euler.copy()
    orig_lens = cam_obj.data.lens
    orig_fp = scene.render.filepath

    views = [
        ("woolworth_full.png",   (185.0, -245.0, 128.0), (0.0, -4.0, 118.0), 30.0),
        ("woolworth_spire.png",  (44.0,  -60.0,  222.0), (0.0, -10.0, 214.0), 40.0),
        ("woolworth_portal.png", (16.0,  -52.0,   13.0), (0.0, -22.5,  11.5), 38.0),
    ]
    for fname, loc, tgt, lens in views:
        cam_obj.data.lens = lens
        cam_obj.location = Vector(loc)
        cam_obj.rotation_euler = (Vector(tgt) - cam_obj.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(scratch_dir, fname)
        bpy.ops.render.render(write_still=True)

    cam_obj.location = orig_loc
    cam_obj.rotation_euler = orig_rot
    cam_obj.data.lens = orig_lens
    scene.render.filepath = orig_fp


# ==============================================================================
#  MAIN ENTRYPOINT
# ==============================================================================
def build_woolworth_building():
    clear_scene()

    # Hero patterned PBR materials at tex_size=256; smooth accent materials sized leanly (< 1.5 MB GLB!)
    mat_terracotta = make_pbr_material(
        "Woolworth_Glazed_Terracotta",
        pattern="limestone",
        base_rgb=(0.86, 0.82, 0.74),
        accent_rgb=(0.64, 0.59, 0.50),
        roughness=0.40,
        metallic=0.04,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_trim = make_pbr_material(
        "Woolworth_Carved_Terracotta_Trim",
        pattern="limestone",
        base_rgb=(0.76, 0.71, 0.61),
        accent_rgb=(0.50, 0.45, 0.38),
        roughness=0.50,
        metallic=0.05,
        tex_size=64,
        uv_scale=1.0,
    )
    mat_granite = make_pbr_material(
        "Woolworth_Granite_Plinth",
        pattern="limestone",
        base_rgb=(0.54, 0.51, 0.47),
        accent_rgb=(0.34, 0.32, 0.29),
        roughness=0.62,
        metallic=0.06,
        tex_size=64,
        uv_scale=1.0,
    )
    mat_bronze = make_pbr_material(
        "Woolworth_Bronze_Spandrels",
        pattern="dark_steel",
        base_rgb=(0.20, 0.22, 0.18),
        accent_rgb=(0.11, 0.13, 0.10),
        roughness=0.36,
        metallic=0.72,
        tex_size=64,
        uv_scale=1.0,
    )
    mat_glass = make_pbr_material(
        "Woolworth_Gothic_Glazing",
        pattern="curtain_glass",
        base_rgb=(0.14, 0.19, 0.26),
        accent_rgb=(0.23, 0.24, 0.21),
        roughness=0.14,
        metallic=0.18,
        emissive_rgb=(1.0, 0.84, 0.54),
        emissive_strength=0.68,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_copper = make_pbr_material(
        "Woolworth_Copper_Patina",
        pattern="copper_patina",
        base_rgb=(0.30, 0.58, 0.48),
        accent_rgb=(0.15, 0.32, 0.26),
        roughness=0.45,
        metallic=0.50,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_gold = make_pbr_material(
        "Woolworth_Gilded_Gold",
        pattern="gold_flame",
        base_rgb=(0.89, 0.72, 0.27),
        accent_rgb=(0.64, 0.47, 0.14),
        roughness=0.22,
        metallic=0.88,
        emissive_rgb=(1.0, 0.84, 0.42),
        emissive_strength=0.14,
        tex_size=64,
        uv_scale=1.0,
    )
    mat_glow = make_pbr_material(
        "Woolworth_Lantern_Glow",
        pattern="gold_flame",
        base_rgb=(0.95, 0.80, 0.48),
        accent_rgb=(0.75, 0.58, 0.28),
        roughness=0.18,
        metallic=0.10,
        emissive_rgb=(1.0, 0.82, 0.46),
        emissive_strength=1.45,
        tex_size=64,
        uv_scale=1.0,
    )

    materials_cfg = {
        "terracotta": ("Woolworth_Terracotta_Main", mat_terracotta, 0.08),
        "trim":       ("Woolworth_Terracotta_Trim", mat_trim,       0.10),
        "granite":    ("Woolworth_Granite_Plinth",  mat_granite,    0.09),
        "bronze":     ("Woolworth_Bronze_Spandrel", mat_bronze,     0.12),
        "glass":      ("Woolworth_Gothic_Glazing",  mat_glass,      0.036),
        "copper":     ("Woolworth_Copper_Spire",    mat_copper,     0.055),
        "gold":       ("Woolworth_Gilded_Details",  mat_gold,       0.14),
        "glow":       ("Woolworth_Lantern_Glow",    mat_glow,       0.12),
    }

    bank = MeshBank(materials_cfg)
    build_base_u_block(bank)
    build_central_tower(bank)
    build_copper_spire_and_finial(bank)
    objs = bank.build_blender_objects()

    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    for obj in objs:
        for c in obj.bound_box:
            wc = obj.matrix_world @ Vector(c)
            min_v.x = min(min_v.x, wc.x); max_v.x = max(max_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y); max_v.y = max(max_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z); max_v.z = max(max_v.z, wc.z)
    print(
        f"[BBOX] X=[{min_v.x:.2f}, {max_v.x:.2f}] ({max_v.x - min_v.x:.2f}m)  "
        f"Y=[{min_v.y:.2f}, {max_v.y:.2f}] ({max_v.y - min_v.y:.2f}m)  "
        f"Z=[{min_v.z:.3f}, {max_v.z:.3f}] ({max_v.z - min_v.z:.3f}m)"
    )
    assert abs(min_v.z - 0.0) < 0.01, f"Expected base Z=0.0, got {min_v.z}"
    assert abs(max_v.z - Z_APEX) < 0.02, f"Expected apex Z={Z_APEX}, got {max_v.z}"

    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)

    extra_dir = os.environ.get("WOOLWORTH_EXTRA_VIEWS_DIR", "")
    if extra_dir:
        render_extra_verification_views(extra_dir)


if __name__ == "__main__":
    build_woolworth_building()
