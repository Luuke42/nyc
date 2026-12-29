"""
Film-Reference AAA 1:1 One Vanderbilt Builder (Blender 5.3 headless)
Exact dimensions:
  - Base footprint: 64.0m x 64.0m Grand Central granite/terracotta podium (Z = 0.0m)
  - Four interlocking spiraling tapered volumes stepping cleanly at:
      V1 (SE): Z = 175.0m (diagonal sloped glass crown 153m..175m)
      V2 (SW): Z = 255.0m (diagonal sloped glass crown 230m..255m)
      V3 (NW): Z = 325.0m (diagonal sloped glass crown 300m..325m + SUMMIT deck)
      V4 (NE + Core Pinnacle): Z = 397.0m (illuminated diagonal glass fin lantern Z = 360..397m)
  - Slender multi-section tapering white-lit steel spire: exact Z = 427.0m

Output:
  - public/assets/landmarks/one_vanderbilt.glb (< 1.5 MB ultra-lean)
  - blender_assets/renders/one_vanderbilt.png (full 3/4 Film-Reference inspection render)
"""
import math
import os
import sys

ASSETS_DIR = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets"
if ASSETS_DIR not in sys.path:
    sys.path.insert(0, ASSETS_DIR)

import bpy
import bmesh
from mathutils import Vector, Matrix, Euler
from _common import (
    clear_scene,
    make_pbr_material,
    finalize_mesh,
    join_by_material_or_export,
)

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\one_vanderbilt.glb"
OUT_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\one_vanderbilt.png"

FLOOR_H = 4.6  # Authentic 15ft One Vanderbilt office slab-to-slab height


# ---------------------------------------------------------------------------
# Lean Material-Grouped BMesh Builder
# ---------------------------------------------------------------------------
class MeshBuckets:
    """Accumulates clean hard-surface and smooth bmeshes per material to minimize draw calls & GLB size."""

    def __init__(self):
        self.buckets = {}

    def get(self, key: str, mat, smooth: bool = False, uv_scale: float = 0.10) -> bmesh.types.BMesh:
        if key not in self.buckets:
            self.buckets[key] = {
                "bm": bmesh.new(),
                "mat": mat,
                "smooth": smooth,
                "uv_scale": uv_scale,
            }
        return self.buckets[key]["bm"]

    def build_all(self):
        objs = []
        for key, data in self.buckets.items():
            bm = data["bm"]
            if len(bm.verts) == 0:
                bm.free()
                continue
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            me = bpy.data.meshes.new(key)
            bm.to_mesh(me)
            bm.free()
            obj = bpy.data.objects.new(key, me)
            bpy.context.collection.objects.link(obj)
            finalize_mesh(obj, data["mat"], 0.0, 0, smooth=data["smooth"], uv_scale=data["uv_scale"])
            objs.append(obj)
        return objs


def _merge_tmp_bm(dst: bmesh.types.BMesh, src: bmesh.types.BMesh):
    bmesh.ops.recalc_face_normals(src, faces=src.faces)
    vmap = {}
    for v in src.verts:
        vmap[v] = dst.verts.new(v.co)
    for f in src.faces:
        try:
            dst.faces.new([vmap[v] for v in f.verts])
        except ValueError:
            pass
    src.free()


def bm_add_box(bm, center, size, rot_euler=(0.0, 0.0, 0.0)):
    sx, sy, sz = size
    if sx < 1e-4 or sy < 1e-4 or sz < 1e-4:
        return
    m = Matrix.Translation(center) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4() @ Matrix.Diagonal((sx, sy, sz, 1.0))
    bmesh.ops.create_cube(bm, size=1.0, matrix=m)


def bm_add_chamfer_box(bm, center, size, bevel=0.12, segs=1, rot_euler=(0.0, 0.0, 0.0)):
    """Architectural chamfered box (segs=1 gives crisp 45° architectural bevels with low vertex overhead)."""
    sx, sy, sz = size
    if sx < 1e-4 or sy < 1e-4 or sz < 1e-4:
        return
    tmp = bmesh.new()
    bmesh.ops.create_cube(tmp, size=1.0)
    bmesh.ops.scale(tmp, vec=Vector((sx, sy, sz)), verts=tmp.verts)
    b = min(bevel, min(sx, sy, sz) * 0.28)
    if b > 1e-4:
        bmesh.ops.bevel(
            tmp,
            geom=list(tmp.edges),
            offset=b,
            segments=segs,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    xform = Matrix.Translation(center) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    _merge_tmp_bm(bm, tmp)


def bm_add_chamfered_pier(bm, center, sx, sy, sz, chamfer=0.14):
    """Open-top/bottom 6-sided chamfered pilaster (sharp vertical architectural bevels, minimal split verts)."""
    cx, cy, cz = center
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    c = min(chamfer, hx * 0.4, hy * 0.4)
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
    vb = [bm.verts.new((px, py, cz - hz)) for px, py in pts]
    vt = [bm.verts.new((px, py, cz + hz)) for px, py in pts]
    for i in range(8):
        ni = (i + 1) % 8
        bm.faces.new([vb[i], vb[ni], vt[ni], vt[i]])


def bm_add_cylinder(bm, center, r1, r2, depth, segments=24, bevel_rim=0.0, rot_euler=(0.0, 0.0, 0.0)):
    if depth < 1e-4 or max(r1, r2) < 1e-4:
        return
    tmp = bmesh.new()
    bmesh.ops.create_cone(
        tmp,
        cap_ends=True,
        cap_tris=False,
        segments=max(24, segments),
        radius1=r1,
        radius2=r2,
        depth=depth,
    )
    if bevel_rim > 0.0:
        rim_edges = [e for e in tmp.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4]
        if rim_edges:
            bmesh.ops.bevel(
                tmp,
                geom=rim_edges,
                offset=min(bevel_rim, min(r1, r2) * 0.25 if min(r1, r2) > 0 else bevel_rim, depth * 0.25),
                segments=1,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
    xform = Matrix.Translation(center) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    _merge_tmp_bm(bm, tmp)


def bm_add_sphere(bm, center, radius, u_segs=24, v_segs=12):
    tmp = bmesh.new()
    bmesh.ops.create_uvsphere(tmp, u_segments=max(24, u_segs), v_segments=max(12, v_segs), radius=radius)
    bmesh.ops.transform(tmp, matrix=Matrix.Translation(center), verts=tmp.verts)
    _merge_tmp_bm(bm, tmp)


def bm_add_beam(bm, p0, p1, r1, r2=None, segments=24):
    if r2 is None:
        r2 = r1
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-4:
        return
    mid = (v0 + v1) * 0.5
    quat = Vector((0.0, 0.0, 1.0)).rotation_difference(diff.normalized())
    tmp = bmesh.new()
    bmesh.ops.create_cone(
        tmp,
        cap_ends=True,
        cap_tris=False,
        segments=max(24, segments),
        radius1=r1,
        radius2=r2,
        depth=length,
    )
    xform = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    _merge_tmp_bm(bm, tmp)


def bm_add_quad_beam(bm, p0, p1, width, depth, up_hint=Vector((0, 0, 1)), open_back=False):
    """Oriented rectangular structural beam/rafter/mullion from p0 to p1."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    d = v1 - v0
    L = d.length
    if L < 1e-4:
        return
    t = d / L
    u = up_hint
    if abs(t.dot(u)) > 0.96:
        u = Vector((1.0, 0.0, 0.0))
    side = t.cross(u).normalized()
    up = side.cross(t).normalized()
    hw = width * 0.5
    hd = depth * 0.5
    offs = [
        -side * hw - up * hd,
        side * hw - up * hd,
        side * hw + up * hd,
        -side * hw + up * hd,
    ]
    b0 = [bm.verts.new(v0 + o) for o in offs]
    b1 = [bm.verts.new(v1 + o) for o in offs]
    if not open_back:
        bm.faces.new([b0[3], b0[2], b0[1], b0[0]])
        bm.faces.new([b1[0], b1[1], b1[2], b1[3]])
        start_face = 0
    else:
        start_face = 1
    for i in range(start_face, 4):
        ni = (i + 1) % 4
        bm.faces.new([b0[i], b0[ni], b1[ni], b1[i]])


def bm_add_extruded_poly(bm, pts_2d, z0, z1, bevel=0.0):
    if z1 <= z0 + 1e-4 or len(pts_2d) < 3:
        return
    tmp = bmesh.new()
    vb = [tmp.verts.new((p[0], p[1], z0)) for p in pts_2d]
    tmp.verts.ensure_lookup_table()
    fb = tmp.faces.new(vb)
    ret = bmesh.ops.extrude_face_region(tmp, geom=[fb])
    top_verts = [g for g in ret["geom"] if isinstance(g, bmesh.types.BMVert)]
    bmesh.ops.translate(tmp, verts=top_verts, vec=Vector((0.0, 0.0, z1 - z0)))
    bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
    if bevel > 0.0:
        bmesh.ops.bevel(
            tmp,
            geom=list(tmp.edges),
            offset=bevel,
            segments=1,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    _merge_tmp_bm(bm, tmp)


def bm_add_angled_spandrel_strip(bm, p0: Vector, p1: Vector, normal_out: Vector, z_bot: float, z_top: float, proj_nose: float):
    """
    Ultra-lean 3-point knife-edge sculpted KPF One Vanderbilt angled glazed-terracotta spandrel fin.
    2 crisp exterior beveled planes (bright angled sunlit terracotta scoop + sharp shadowed underside soffit);
    ends tuck cleanly into vertical corner bronze mullions / adjacent shafts with zero hidden end-cap bloat!
    """
    if (p1 - p0).length < 0.35:
        return
    n = normal_out.normalized()
    z_lip = z_bot + (z_top - z_bot) * 0.24

    profile = [
        (0.0, z_bot),
        (proj_nose, z_lip),
        (0.0, z_top),
    ]
    r0 = [bm.verts.new(Vector((p0.x, p0.y, zp)) + n * dp) for (dp, zp) in profile]
    r1 = [bm.verts.new(Vector((p1.x, p1.y, zp)) + n * dp) for (dp, zp) in profile]
    # Underside shadow soffit + bright angled sunlit terracotta front face
    bm.faces.new([r0[0], r1[0], r1[1], r0[1]])
    bm.faces.new([r0[1], r1[1], r1[2], r0[2]])


def _add_lofted_prism(bm, bot_pts, top_pts, cap_top=True, cap_bot=True):
    n = len(bot_pts)
    vb = [bm.verts.new(p) for p in bot_pts]
    vt = [bm.verts.new(p) for p in top_pts]
    for i in range(n):
        ni = (i + 1) % n
        bm.faces.new([vb[i], vb[ni], vt[ni], vt[i]])
    if cap_bot:
        bm.faces.new(list(reversed(vb)))
    if cap_top:
        bm.faces.new(vt)


# ---------------------------------------------------------------------------
# Tapered Sloped-Crown Architectural Shaft Specification & Visibility Clipping
# ---------------------------------------------------------------------------
class TaperedVolumeSpec:
    """One of the four interlocking spiraling KPF tower volumes with exact planar diagonal crown cut."""

    def __init__(
        self,
        name: str,
        z_base: float,
        z_peak: float,
        x0_base: float,
        x1_base: float,
        y0_base: float,
        y1_base: float,
        taper_x0: float,
        taper_x1: float,
        taper_y0: float,
        taper_y1: float,
        slope_a: float,
        slope_b: float,
        z_low_corner: float,
        chamfer: float = 0.55,
        mech_bands=(),
        lantern_z0: float = None,
    ):
        self.name = name
        self.z_base = z_base
        self.z_peak = z_peak
        self.x0_b = x0_base
        self.x1_b = x1_base
        self.y0_b = y0_base
        self.y1_b = y1_base
        self.sx0 = taper_x0
        self.sx1 = taper_x1
        self.sy0 = taper_y0
        self.sy1 = taper_y1
        self.chamfer = chamfer
        self.mech_bands = list(mech_bands)
        self.lantern_z0 = lantern_z0

        dx0, dx1, dy0, dy1 = self.bounds_at_z(z_peak)
        corners_top = [(dx0, dy0), (dx1, dy0), (dx1, dy1), (dx0, dy1)]
        raw_vals = [slope_a * cx + slope_b * cy for (cx, cy) in corners_top]
        r_min, r_max = min(raw_vals), max(raw_vals)
        span = max(1e-4, r_max - r_min)
        scale = (z_peak - z_low_corner) / span
        self.A = slope_a * scale
        self.B = slope_b * scale
        self.C = z_peak - r_max * scale
        for _ in range(2):
            max_z = max(self.ray_crown_z(cx, cy, scx, scy) for (cx, cy, scx, scy) in self._chamfer_rays(0.0))
            self.C += (z_peak - max_z)

    def bounds_at_z(self, z: float):
        u = z - self.z_base
        return (
            self.x0_b + self.sx0 * u,
            self.x1_b + self.sx1 * u,
            self.y0_b + self.sy0 * u,
            self.y1_b + self.sy1 * u,
        )

    def crown_z_at_xy(self, x: float, y: float) -> float:
        return self.A * x + self.B * y + self.C

    def ray_crown_z(self, xb: float, yb: float, sx: float, sy: float) -> float:
        denom = 1.0 - self.A * sx - self.B * sy
        u = (self.A * xb + self.B * yb + self.C - self.z_base) / denom
        return self.z_base + u

    def _chamfer_rays(self, inset: float = 0.0):
        x0 = self.x0_b + inset
        x1 = self.x1_b - inset
        y0 = self.y0_b + inset
        y1 = self.y1_b - inset
        c = max(0.15, self.chamfer - inset * 0.2)
        return [
            (x0 + c, y0, self.sx0, self.sy0),  # 0: S-left
            (x1 - c, y0, self.sx1, self.sy0),  # 1: S-right
            (x1, y0 + c, self.sx1, self.sy0),  # 2: E-bottom
            (x1, y1 - c, self.sx1, self.sy1),  # 3: E-top
            (x1 - c, y1, self.sx1, self.sy1),  # 4: N-right
            (x0 + c, y1, self.sx0, self.sy1),  # 5: N-left
            (x0, y1 - c, self.sx0, self.sy1),  # 6: W-top
            (x0, y0 + c, self.sx0, self.sy0),  # 7: W-bottom
        ]

    def crown_polygon(self, inset: float = 0.0, z_shift: float = 0.0):
        pts = []
        for (xb, yb, sx, sy) in self._chamfer_rays(inset):
            zt = self.ray_crown_z(xb, yb, sx, sy) + z_shift
            u = zt - self.z_base
            pts.append(Vector((xb + sx * u, yb + sy * u, zt)))
        return pts

    def level_polygon(self, z: float, inset: float = 0.0):
        u = z - self.z_base
        pts = []
        for (xb, yb, sx, sy) in self._chamfer_rays(inset):
            pts.append(Vector((xb + sx * u, yb + sy * u, z)))
        return pts

    def is_in_mech_band(self, z: float) -> bool:
        for (mb0, mb1) in self.mech_bands:
            if mb0 - 0.3 <= z <= mb1 + 0.3:
                return True
        return False

    def contains_xy_at_z(self, x: float, y: float, z: float, margin: float = 0.15) -> bool:
        if z < self.z_base - 0.1 or z > self.z_peak + 0.1:
            return False
        x0, x1, y0, y1 = self.bounds_at_z(z)
        if not (x0 + margin < x < x1 - margin and y0 + margin < y < y1 - margin):
            return False
        return z <= self.crown_z_at_xy(x, y) - 0.1


def _subtract_interval(intervals, cut_a, cut_b):
    out = []
    for a, b in intervals:
        if cut_b <= a or cut_a >= b:
            out.append((a, b))
        else:
            if cut_a > a + 0.01:
                out.append((a, cut_a))
            if cut_b < b - 0.01:
                out.append((cut_b, b))
    return out


def _visible_subsegments(pa: Vector, pb: Vector, z: float, other_vols):
    """Subtract portions of horizontal segment [pa, pb] buried inside adjacent solid tower volumes."""
    seg = pb - pa
    if seg.length < 0.35:
        return []
    intervals = [(0.0, 1.0)]
    for ov in other_vols:
        if z < ov.z_base or z > ov.z_peak:
            continue
        ox0, ox1, oy0, oy1 = ov.bounds_at_z(z)
        ox0 += 0.15
        ox1 -= 0.15
        oy0 += 0.15
        oy1 -= 0.15
        tmin, tmax = 0.0, 1.0
        for coord0, dcoord, cmin, cmax in [(pa.x, seg.x, ox0, ox1), (pa.y, seg.y, oy0, oy1)]:
            if abs(dcoord) < 1e-6:
                if coord0 <= cmin or coord0 >= cmax:
                    tmin = 2.0
                    break
            else:
                t1 = (cmin - coord0) / dcoord
                t2 = (cmax - coord0) / dcoord
                if t1 > t2:
                    t1, t2 = t2, t1
                tmin = max(tmin, t1)
                tmax = min(tmax, t2)
        if tmin < tmax - 1e-4:
            pm = pa.lerp(pb, 0.5 * (tmin + tmax))
            if z < ov.crown_z_at_xy(pm.x, pm.y) - 0.6:
                intervals = _subtract_interval(intervals, tmin, tmax)
                if not intervals:
                    return []
    result = []
    for a, b in intervals:
        ca = pa.lerp(pb, a)
        cb = pa.lerp(pb, b)
        if (cb - ca).length >= 0.45:
            result.append((ca, cb))
    return result


def _clip_horizontal_segment_below_plane(pa: Vector, pb: Vector, z_req: float, z_plane_fn):
    za = z_plane_fn(pa.x, pa.y) - z_req
    zb = z_plane_fn(pb.x, pb.y) - z_req
    if za < 0.0 and zb < 0.0:
        return None
    if za >= 0.0 and zb >= 0.0:
        return (pa, pb)
    t = za / (za - zb)
    pm = pa.lerp(pb, t)
    if za >= 0.0:
        return (pa, pm) if (pm - pa).length > 0.35 else None
    else:
        return (pm, pb) if (pb - pm).length > 0.35 else None


def _find_visible_mullion_z_start(xb, yb, sx, sy, z_base, z_top, other_vols):
    n_steps = 16
    for i in range(n_steps):
        z_test = z_base + (i / n_steps) * (z_top - z_base) + 0.8
        if z_test >= z_top - 0.5:
            return None
        u = z_test - z_base
        px = xb + sx * u
        py = yb + sy * u
        buried = any(ov.contains_xy_at_z(px, py, z_test, margin=0.25) for ov in other_vols)
        if not buried:
            return max(z_base, z_test - (z_top - z_base) / n_steps - 0.8)
    return None


def build_tapered_volume(spec: TaperedVolumeSpec, all_vols, buckets: MeshBuckets, mats: dict):
    """Build complete multi-layered exterior Film-Reference facade & sloped skylight crown for one interlocking volume."""
    bm_glass = buckets.get("ov_sky_glass_mesh", mats["glass"], smooth=False, uv_scale=1.0 / (8.0 * FLOOR_H))
    bm_terra = buckets.get("ov_terracotta_mesh", mats["terracotta"], smooth=False, uv_scale=0.075)
    bm_bronze = buckets.get("ov_bronze_mesh", mats["bronze"], smooth=False, uv_scale=0.12)
    bm_louver = buckets.get("ov_louver_mesh", mats["louver"], smooth=False, uv_scale=0.14)
    bm_glow = buckets.get("ov_crown_glow_mesh", mats["crown_glow"], smooth=False, uv_scale=0.10)

    other_vols = [v for v in all_vols if v is not spec]

    # 1. Main tapered sky-glass curtain-wall shaft
    if spec.lantern_z0 is not None:
        _add_lofted_prism(bm_glass, spec.level_polygon(spec.z_base), spec.level_polygon(spec.lantern_z0), True, True)
        shaft_top_limit_fn = lambda x, y: spec.lantern_z0
    else:
        _add_lofted_prism(bm_glass, spec.level_polygon(spec.z_base), spec.crown_polygon(0.0, -0.25), True, True)
        shaft_top_limit_fn = spec.crown_z_at_xy

    # 2. Corner dark-bronze mega-mullions along all 4 chamfered corners (exterior segments only!)
    rays = spec._chamfer_rays(inset=0.0)
    corner_pairs = [(7, 0), (1, 2), (3, 4), (5, 6)]
    corner_normals = [Vector((-1, -1, 0)), Vector((1, -1, 0)), Vector((1, 1, 0)), Vector((-1, 1, 0))]
    for (i0, i1), cn in zip(corner_pairs, corner_normals):
        xb = 0.5 * (rays[i0][0] + rays[i1][0])
        yb = 0.5 * (rays[i0][1] + rays[i1][1])
        sx = 0.5 * (rays[i0][2] + rays[i1][2])
        sy = 0.5 * (rays[i0][3] + rays[i1][3])
        zt = spec.lantern_z0 if spec.lantern_z0 is not None else spec.ray_crown_z(xb, yb, sx, sy)
        z_start = _find_visible_mullion_z_start(xb, yb, sx, sy, spec.z_base, zt, other_vols)
        if z_start is None or zt - z_start < 2.0:
            continue
        u0 = z_start - spec.z_base
        u1 = zt - spec.z_base
        cn_n = cn.normalized()
        p0 = Vector((xb + sx * u0, yb + sy * u0, z_start)) + cn_n * 0.14
        p1 = Vector((xb + sx * u1, yb + sy * u1, zt)) + cn_n * 0.14
        bm_add_quad_beam(bm_bronze, p0, p1, width=0.58, depth=0.46, up_hint=cn_n, open_back=True)

    # 3. Crisp dark-bronze vertical curtain-wall mullions (4.0m architectural module, exterior-only!)
    wall_defs = [
        ("S", 0, 1, Vector((0, -1, 0))),
        ("E", 2, 3, Vector((1, 0, 0))),
        ("N", 4, 5, Vector((0, 1, 0))),
        ("W", 6, 7, Vector((-1, 0, 0))),
    ]
    for _, r0, r1, n_out in wall_defs:
        xa0, ya0, sxa0, sya0 = rays[r0]
        xa1, ya1, sxa1, sya1 = rays[r1]
        base_len = math.hypot(xa1 - xa0, ya1 - ya0)
        n_bays = max(4, int(round(base_len / 4.0)))
        for k in range(1, n_bays):
            frac = k / n_bays
            xb = xa0 + (xa1 - xa0) * frac
            yb = ya0 + (ya1 - ya0) * frac
            sx = sxa0 + (sxa1 - sxa0) * frac
            sy = sya0 + (sya1 - sya0) * frac
            zt = spec.lantern_z0 if spec.lantern_z0 is not None else spec.ray_crown_z(xb, yb, sx, sy)
            z_start = _find_visible_mullion_z_start(xb, yb, sx, sy, spec.z_base, zt, other_vols)
            if z_start is None or zt - z_start < 3.0:
                continue
            u0 = z_start - spec.z_base
            u1 = zt - spec.z_base
            p_bot = Vector((xb + sx * u0, yb + sy * u0, z_start)) + n_out * 0.12
            p_top = Vector((xb + sx * u1, yb + sy * u1, zt)) + n_out * 0.12
            is_major = (k % 3 == 0)
            mw = 0.25 if is_major else 0.15
            md = 0.36 if is_major else 0.24
            bm_add_quad_beam(bm_bronze, p_bot, p_top, width=mw, depth=md, up_hint=n_out, open_back=True)

    # 4. Signature slender horizontal cream glazed-terracotta angled spandrel fins (every FLOOR_H = 4.6m)
    max_fin_z = spec.lantern_z0 - 1.0 if spec.lantern_z0 is not None else spec.z_peak - 0.6
    first_k = int(math.ceil((spec.z_base + 1.0) / FLOOR_H))
    last_k = int(math.floor(max_fin_z / FLOOR_H))
    for k in range(first_k, last_k + 1):
        zf_bot = k * FLOOR_H + 0.14
        zf_top = k * FLOOR_H + 0.68
        zf_mid = 0.5 * (zf_bot + zf_top)
        if zf_bot <= spec.z_base + 0.3 or spec.is_in_mech_band(zf_mid):
            continue
        if 307.0 <= zf_mid <= 317.2 and spec.name in ("V3_NW", "V4_CORE"):
            continue

        lvl_pts = spec.level_polygon(zf_mid, inset=0.0)
        for _, r0, r1, n_out in wall_defs:
            sc = _clip_horizontal_segment_below_plane(lvl_pts[r0], lvl_pts[r1], zf_top + 0.35, shaft_top_limit_fn)
            if sc is None:
                continue
            for ca, cb in _visible_subsegments(sc[0], sc[1], zf_mid, other_vols):
                proj = 0.46 if (k % 4 == 0) else 0.36
                bm_add_angled_spandrel_strip(bm_terra, ca, cb, n_out, zf_bot, zf_top, proj)

    # 5. Recessed mechanical louver bands
    for (mb0, mb1) in spec.mech_bands:
        if mb1 > (spec.lantern_z0 or spec.z_peak) - 3.0:
            continue
        _add_lofted_prism(bm_louver, spec.level_polygon(mb0, 0.16), spec.level_polygon(mb1, 0.16), True, True)
        for bi in range(3):
            zb = mb0 + 1.3 + (bi / 3.0) * (mb1 - mb0 - 1.8)
            pts_b = spec.level_polygon(zb, inset=0.02)
            for _, r0, r1, n_out in wall_defs:
                sc = _clip_horizontal_segment_below_plane(pts_b[r0], pts_b[r1], zb + 0.5, shaft_top_limit_fn)
                if sc is None:
                    continue
                for ca, cb in _visible_subsegments(sc[0], sc[1], zb, other_vols):
                    bm_add_quad_beam(
                        bm_louver,
                        Vector((ca.x, ca.y, zb)) + n_out * 0.22,
                        Vector((cb.x, cb.y, zb)) + n_out * 0.22,
                        width=0.30,
                        depth=0.34,
                        up_hint=n_out,
                        open_back=True,
                    )
        for z_cap in (mb0 - 0.18, mb1 + 0.18):
            pts_c = spec.level_polygon(z_cap, inset=0.0)
            for _, r0, r1, n_out in wall_defs:
                sc = _clip_horizontal_segment_below_plane(pts_c[r0], pts_c[r1], z_cap + 0.6, shaft_top_limit_fn)
                if sc is None:
                    continue
                for ca, cb in _visible_subsegments(sc[0], sc[1], z_cap, other_vols):
                    bm_add_angled_spandrel_strip(bm_terra, ca, cb, n_out, z_cap - 0.42, z_cap + 0.42, 0.54)

    # 6. Dramatic Diagonal Sloped Glass Crown & Skylight Rafters (for V1, V2, V3)
    if spec.lantern_z0 is None:
        _build_diagonal_sloped_crown(spec, bm_glass, bm_terra, bm_bronze, bm_louver, bm_glow)


def _build_diagonal_sloped_crown(spec: TaperedVolumeSpec, bm_glass, bm_terra, bm_bronze, bm_louver, bm_glow):
    """Build multi-layered beveled diagonal crown fascia, crystal skylight grid, & warm inner architectural trim."""
    outer_top = spec.crown_polygon(inset=-0.20, z_shift=0.0)
    outer_bot = spec.crown_polygon(inset=-0.20, z_shift=-1.25)
    inner_top = spec.crown_polygon(inset=1.10, z_shift=-0.15)

    n = len(outer_top)
    for i in range(n):
        ni = (i + 1) % n
        bm_add_quad_beam(bm_bronze, outer_top[i], outer_top[ni], width=1.05, depth=0.68)
        bm_add_quad_beam(bm_terra, outer_bot[i] + Vector((0, 0, 0.38)), outer_bot[ni] + Vector((0, 0, 0.38)), width=0.72, depth=0.60)
        bm_add_quad_beam(bm_glow, inner_top[i] + Vector((0, 0, -0.32)), inner_top[ni] + Vector((0, 0, -0.32)), width=0.34, depth=0.28)

    # Sloped crystal skylight mullion grid
    p_sw, p_se, p_ne, p_nw = inner_top[0], inner_top[1], inner_top[4], inner_top[5]
    n_ribs = 5
    for i in range(1, n_ribs):
        t = i / n_ribs
        bm_add_quad_beam(bm_bronze, p_sw.lerp(p_se, t), p_nw.lerp(p_ne, t), width=0.34, depth=0.40)
        bm_add_quad_beam(bm_bronze, p_sw.lerp(p_nw, t), p_se.lerp(p_ne, t), width=0.30, depth=0.34)

    # Recessed sloped glass skylight pane & compact brushed-steel rooftop BMU enclosure
    pane_pts = [p + Vector((0, 0, -0.42)) for p in inner_top]
    pane_bot = [p + Vector((0, 0, -1.10)) for p in inner_top]
    _add_lofted_prism(bm_glass, pane_bot, pane_pts, cap_top=True, cap_bot=False)
    center_xy = sum((p for p in inner_top), Vector((0, 0, 0))) / len(inner_top)
    z_c = spec.crown_z_at_xy(center_xy.x, center_xy.y)
    bm_add_box(bm_louver, (center_xy.x, center_xy.y, z_c - 1.1), (4.4, 4.4, 1.6))


# ---------------------------------------------------------------------------
# Grand Central Granite & Terracotta Base Podium (64m x 64m, Z = 0..34.0m)
# ---------------------------------------------------------------------------
def build_grand_central_podium(buckets: MeshBuckets, mats: dict):
    bm_gran = buckets.get("ov_granite_mesh", mats["granite"], smooth=False, uv_scale=0.075)
    bm_terra = buckets.get("ov_terracotta_mesh", mats["terracotta"], smooth=False, uv_scale=0.075)
    bm_bronze = buckets.get("ov_bronze_mesh", mats["bronze"], smooth=False, uv_scale=0.12)
    bm_lobby = buckets.get("ov_lobby_glass_mesh", mats["lobby_glass"], smooth=False, uv_scale=0.022)
    bm_louver = buckets.get("ov_louver_mesh", mats["louver"], smooth=False, uv_scale=0.14)
    bm_glow = buckets.get("ov_crown_glow_mesh", mats["crown_glow"], smooth=False, uv_scale=0.10)
    bm_cyl_br = buckets.get("ov_bronze_smooth_mesh", mats["bronze"], smooth=True, uv_scale=0.14)
    bm_cyl_gl = buckets.get("ov_lobby_smooth_mesh", mats["lobby_glass"], smooth=True, uv_scale=0.05)

    # 1. Exact 64.0m x 64.0m Stepped Grand Central Granite Plinth (Z = 0.000m..1.40m)
    bm_add_chamfer_box(bm_gran, (0.0, 0.0, 0.35), (64.0, 64.0, 0.70), bevel=0.12)
    bm_add_chamfer_box(bm_gran, (0.0, 0.0, 1.05), (62.8, 62.8, 0.70), bevel=0.10)

    # Grand Central plaza stone entry steps & sculpted granite architectural benches/planters
    for step_i in range(3):
        sz = 0.22 * (step_i + 1)
        bm_add_box(bm_gran, (15.0, -31.1 + step_i * 0.45, sz * 0.5), (26.0, 1.6 - step_i * 0.4, sz))
        bm_add_box(bm_gran, (31.1 - step_i * 0.45, -15.0, sz * 0.5), (1.6 - step_i * 0.4, 26.0, sz))

    for px, py, sx, sy in [
        (-16.0, -31.2, 8.5, 1.1),
        (-4.0, -31.2, 8.5, 1.1),
        (31.2, 4.0, 1.1, 8.5),
        (31.2, 16.0, 1.1, 8.5),
    ]:
        bm_add_box(bm_gran, (px, py, 0.95), (sx, sy, 0.75))
        bm_add_box(bm_bronze, (px, py, 1.36), (sx * 0.96, sy * 0.96, 0.10))

    # 2. Iconic Diagonal SE Corner Cutout Facing Grand Central Terminal!
    lower_poly = [
        (-30.6, -30.6),
        (5.5, -30.6),
        (30.6, -5.5),
        (30.6, 30.6),
        (-30.6, 30.6),
    ]
    bm_add_extruded_poly(bm_lobby, lower_poly, 1.4, 28.0, bevel=0.0)

    # Stepped Cantilevered Diagonal Glazed-Terracotta Coffered Soffit (Z = 18.5..28.5m) + Upper Podium Glazing!
    soffit_steps = [
        (18.5, 21.0, 11.0),
        (21.0, 23.5, 17.5),
        (23.5, 26.0, 24.0),
        (26.0, 28.5, 29.8),
    ]
    for z0, z1, cut_v in soffit_steps:
        poly_s = [
            (-30.65, -30.65),
            (cut_v, -30.65),
            (30.65, -cut_v),
            (30.65, 30.65),
            (-30.65, 30.65),
        ]
        bm_add_extruded_poly(bm_terra, poly_s, z0, z1, bevel=0.0)
        bm_add_quad_beam(bm_glow, Vector((cut_v + 0.3, -30.4, z0 - 0.18)), Vector((30.4, -cut_v - 0.3, z0 - 0.18)), width=0.55, depth=0.35)
        bm_add_quad_beam(bm_bronze, Vector((cut_v, -30.68, z0 + 0.15)), Vector((30.68, -cut_v, z0 + 0.15)), width=0.42, depth=0.38)

    # Upper cantilevered podium glass gallery frieze wrapping SE corner above soffit (Z = 21.2..28.2m)
    # Breaks up the solid terracotta band with gleaming skyscraper curtain glass & bronze mullions!
    bm_add_box(bm_lobby, (17.8, -30.72, 26.8), (24.0, 0.24, 3.2))
    bm_add_box(bm_lobby, (30.72, -17.8, 26.8), (0.24, 24.0, 3.2))
    for i in range(6):
        bm_add_box(bm_bronze, (7.5 + i * 4.2, -30.86, 26.8), (0.28, 0.32, 3.4))
        bm_add_box(bm_bronze, (30.86, -7.5 - i * 4.2, 26.8), (0.32, 0.28, 3.4))

    # 3. Sculptural Diagonal Bronze V-Columns Supporting the SE Cantilever
    diag_anchors = [
        (Vector((12.0, -29.2, 1.4)), Vector((17.5, -29.2, 22.5)), Vector((11.5, -24.5, 20.0))),
        (Vector((20.5, -20.5, 1.4)), Vector((26.8, -22.5, 25.5)), Vector((22.5, -26.8, 25.5))),
        (Vector((29.2, -12.0, 1.4)), Vector((29.2, -17.5, 22.5)), Vector((24.5, -11.5, 20.0))),
    ]
    for base_p, top_a, top_b in diag_anchors:
        bm_add_chamfered_pier(bm_gran, (base_p.x, base_p.y, 1.75), 2.2, 2.2, 1.4, chamfer=0.14)
        bm_add_quad_beam(bm_bronze, base_p + Vector((0, 0, 0.8)), top_a, width=0.92, depth=0.92)
        bm_add_quad_beam(bm_bronze, base_p + Vector((0, 0, 0.8)), top_b, width=0.92, depth=0.92)

    # Diagonal bronze lobby curtain-wall flutes & horizontal transoms
    p_diag0 = Vector((5.8, -30.3, 1.4))
    p_diag1 = Vector((30.3, -5.8, 1.4))
    n_diag = 9
    for i in range(n_diag + 1):
        p = p_diag0.lerp(p_diag1, i / n_diag)
        bm_add_quad_beam(
            bm_bronze,
            Vector((p.x, p.y, 1.4)),
            Vector((p.x, p.y, 20.5)),
            width=0.36 if i % 2 == 0 else 0.22,
            depth=0.64 if i % 2 == 0 else 0.42,
            up_hint=Vector((1, -1, 0)).normalized(),
            open_back=True,
        )
    for zt in (5.2, 10.6, 15.8, 19.8):
        bm_add_quad_beam(
            bm_bronze,
            Vector((5.8, -30.3, zt)),
            Vector((30.3, -5.8, zt)),
            width=0.34,
            depth=0.46,
            up_hint=Vector((1, -1, 0)).normalized(),
            open_back=True,
        )

    # Sleek cantilevered bronze & glass entry canopy + twin revolving glass entrance drums (>=24 segments!)
    bm_add_chamfer_box(bm_bronze, (19.6, -19.6, 5.4), (24.0, 5.2, 0.55), bevel=0.08, rot_euler=(0.0, 0.0, math.radians(45.0)))
    bm_add_box(bm_glow, (19.4, -19.4, 5.10), (21.5, 3.2, 0.14), rot_euler=(0.0, 0.0, math.radians(45.0)))
    for off in (-4.8, 4.8):
        rx = 18.2 + off * 0.707
        ry = -18.2 + off * 0.707
        bm_add_cylinder(bm_cyl_gl, (rx, ry, 3.25), 1.85, 1.85, 3.6, segments=24)
        bm_add_cylinder(bm_cyl_br, (rx, ry, 5.15), 1.98, 1.98, 0.34, segments=24)
        bm_add_cylinder(bm_cyl_br, (rx, ry, 1.52), 1.98, 1.98, 0.24, segments=24)

    # 4. Monumental Fluted Chamfered Terracotta & Granite Podium Colonnade (Z = 1.4..28.5m)
    def _add_podium_pier(x, y, orient_x: bool):
        w, d = (1.15, 1.42) if orient_x else (1.42, 1.15)
        bm_add_box(bm_gran, (x, y, 3.3), (w * 1.12, d * 1.12, 3.8))
        bm_add_chamfered_pier(bm_terra, (x, y, 16.85), w, d, 23.3, chamfer=0.14)
        n_out = Vector((0, -1 if y < 0 else 1, 0)) if orient_x else Vector((-1 if x < 0 else 1, 0, 0))
        p_b = Vector((x, y, 5.2)) + n_out * ((d if orient_x else w) * 0.5 + 0.04)
        p_t = Vector((x, y, 28.4)) + n_out * ((d if orient_x else w) * 0.5 + 0.04)
        bm_add_quad_beam(bm_bronze, p_b, p_t, width=0.26, depth=0.14, up_hint=n_out, open_back=True)

    for i in range(8):
        _add_podium_pier(-30.2 + i * 5.05, -30.7, orient_x=True)
    for i in range(8):
        _add_podium_pier(30.7, -5.2 + i * 5.05, orient_x=False)
    for i in range(13):
        _add_podium_pier(-30.2 + i * 5.03, 30.7, orient_x=True)
        _add_podium_pier(-30.7, -30.2 + i * 5.03, orient_x=False)

    # Podium horizontal belt courses & bronze transoms
    for z_belt, mat_bm, h_b in [
        (6.4, bm_bronze, 0.52),
        (12.2, bm_terra, 0.90),
        (17.8, bm_terra, 0.92),
        (23.4, bm_terra, 0.92),
    ]:
        bm_add_box(mat_bm, (-30.8, 0.0, z_belt), (1.05, 61.8, h_b))
        bm_add_box(mat_bm, (0.0, 30.8, z_belt), (61.8, 1.05, h_b))
        bm_add_box(mat_bm, (-12.5, -30.8, z_belt), (36.8, 1.05, h_b))
        bm_add_box(mat_bm, (30.8, 12.5, z_belt), (1.05, 36.8, h_b))

    # 5. Recessed Dark-Bronze & Brushed-Steel Mechanical Mezzanine Louver Frieze (Z = 28.5..31.8m) & Cornice (Z = 31.8..34.0m)
    bm_add_box(bm_bronze, (0.0, 0.0, 30.15), (60.2, 60.2, 3.3))
    for zl in (29.0, 29.85, 30.7, 31.45):
        bm_add_box(bm_louver, (0.0, -30.32, zl), (60.9, 0.34, 0.24))
        bm_add_box(bm_louver, (0.0, 30.32, zl), (60.9, 0.34, 0.24))
        bm_add_box(bm_louver, (-30.32, 0.0, zl), (0.34, 60.9, 0.24))
        bm_add_box(bm_louver, (30.32, 0.0, zl), (0.34, 60.9, 0.24))

    bm_add_chamfer_box(bm_terra, (0.0, 0.0, 32.45), (61.8, 61.8, 1.35), bevel=0.15)
    bm_add_chamfer_box(bm_bronze, (0.0, 0.0, 33.42), (62.2, 62.2, 0.62), bevel=0.09)
    bm_add_box(bm_gran, (0.0, 0.0, 33.75), (60.6, 60.6, 0.45))


# ---------------------------------------------------------------------------
# SUMMIT One Vanderbilt Observation Deck & Cantilevered "Levitation" Skyboxes
# ---------------------------------------------------------------------------
def build_summit_observation_deck(v4_spec: TaperedVolumeSpec, buckets: MeshBuckets, mats: dict):
    bm_lobby = buckets.get("ov_lobby_glass_mesh", mats["lobby_glass"], smooth=False, uv_scale=0.022)
    bm_bronze = buckets.get("ov_bronze_mesh", mats["bronze"], smooth=False, uv_scale=0.12)
    bm_terra = buckets.get("ov_terracotta_mesh", mats["terracotta"], smooth=False, uv_scale=0.075)
    bm_glow = buckets.get("ov_crown_glow_mesh", mats["crown_glow"], smooth=False, uv_scale=0.10)
    bm_louver = buckets.get("ov_louver_mesh", mats["louver"], smooth=False, uv_scale=0.14)

    # Triple-height illuminated SUMMIT panoramic observation gallery band around V4 (Z = 306.5..317.5m)
    z0, z1 = 306.5, 317.5
    _add_lofted_prism(bm_lobby, v4_spec.level_polygon(z0, inset=-0.08), v4_spec.level_polygon(z1, inset=-0.08), True, True)

    for z_ring in (z0 - 0.32, z1 + 0.32):
        pts = v4_spec.level_polygon(z_ring, inset=-0.36)
        for i in range(len(pts)):
            ni = (i + 1) % len(pts)
            bm_add_quad_beam(bm_terra, pts[i], pts[ni], width=0.82, depth=0.68)
            bm_add_quad_beam(bm_glow, pts[i] + Vector((0, 0, -0.40)), pts[ni] + Vector((0, 0, -0.40)), width=0.22, depth=0.20)

    # Twin cantilevered glass "Levitation" sky-boxes on South (-Y) facade at Z = 310.5m
    x0_v4, x1_v4, y0_v4, y1_v4 = v4_spec.bounds_at_z(310.5)
    for bx in (x0_v4 + 6.0, x1_v4 - 6.0):
        by = y0_v4 - 1.65
        bm_add_box(bm_lobby, (bx, by, 311.2), (4.0, 3.3, 3.6))
        bm_add_box(bm_bronze, (bx, by, 309.25), (4.3, 3.6, 0.38))
        bm_add_box(bm_bronze, (bx, by, 313.15), (4.3, 3.6, 0.34))
        bm_add_box(bm_glow, (bx, by - 0.1, 309.02), (3.8, 3.1, 0.14))
        for cx in (-2.05, 2.05):
            bm_add_box(bm_bronze, (bx + cx, by - 1.65, 311.2), (0.22, 0.22, 3.9))

    # Outdoor SUMMIT sky-terrace canopy & glazed wind-screen along East (+X) side overlooking Grand Central
    ex = x1_v4 + 0.45
    bm_add_box(bm_louver, (ex + 0.85, 2.5, 306.6), (2.4, 15.0, 0.42))
    bm_add_box(bm_lobby, (ex + 1.95, 2.5, 308.4), (0.18, 14.6, 3.2))
    bm_add_box(bm_bronze, (ex + 1.95, 2.5, 310.05), (0.28, 14.8, 0.22))


# ---------------------------------------------------------------------------
# Illuminated Diagonal Glass Fin Lantern Crown (Z = 360.0m .. EXACT 397.0m)
# ---------------------------------------------------------------------------
def build_illuminated_crown_lantern(v4_spec: TaperedVolumeSpec, buckets: MeshBuckets, mats: dict):
    bm_terra = buckets.get("ov_terracotta_mesh", mats["terracotta"], smooth=False, uv_scale=0.075)
    bm_bronze = buckets.get("ov_bronze_mesh", mats["bronze"], smooth=False, uv_scale=0.12)
    bm_louver = buckets.get("ov_louver_mesh", mats["louver"], smooth=False, uv_scale=0.14)
    bm_glow = buckets.get("ov_crown_glow_mesh", mats["crown_glow"], smooth=False, uv_scale=0.10)
    bm_spire = buckets.get("ov_spire_white_mesh", mats["spire_white"], smooth=False, uv_scale=0.10)

    z0 = v4_spec.lantern_z0  # 360.0m

    # 1. Sculpted Crown Base Transfer Cornice Collar at Z = 360.0m
    collar_pts = v4_spec.level_polygon(z0, inset=-0.45)
    for i in range(len(collar_pts)):
        ni = (i + 1) % len(collar_pts)
        bm_add_quad_beam(bm_terra, collar_pts[i], collar_pts[ni], width=1.10, depth=0.92)
        bm_add_quad_beam(bm_bronze, collar_pts[i] + Vector((0, 0, 0.55)), collar_pts[ni] + Vector((0, 0, 0.55)), width=0.50, depth=0.44)
        bm_add_quad_beam(bm_glow, collar_pts[i] + Vector((0, 0, 0.90)), collar_pts[ni] + Vector((0, 0, 0.90)), width=0.38, depth=0.32)

    # 2. Directly Visible Warm-Golden Illuminated Architectural Lantern Core (inset 0.65m behind projecting outer fins!)
    core_bot = v4_spec.level_polygon(z0 + 0.2, inset=0.65)
    core_top = v4_spec.crown_polygon(inset=0.65, z_shift=-1.2)
    _add_lofted_prism(bm_glow, core_bot, core_top, cap_top=True, cap_bot=False)

    # Horizontal dark-bronze structural louver bands wrapping the glowing golden lantern
    for z_ring in (365.5, 371.0, 376.5, 382.0, 387.5):
        r_pts = v4_spec.level_polygon(z_ring, inset=0.36)
        for i in range(len(r_pts)):
            ni = (i + 1) % len(r_pts)
            sc = _clip_horizontal_segment_below_plane(r_pts[i], r_pts[ni], z_ring + 0.9, v4_spec.crown_z_at_xy)
            if sc is not None:
                bm_add_quad_beam(bm_bronze, sc[0], sc[1], width=0.42, depth=0.45, open_back=True)

    # 3. Signature Vertical Illuminated Glass/Terracotta Lantern Fin Blades (every ~2.05m on all 4 facades!)
    rays = v4_spec._chamfer_rays(inset=0.0)
    wall_defs = [
        (0, 1, Vector((0, -1, 0))),
        (2, 3, Vector((1, 0, 0))),
        (4, 5, Vector((0, 1, 0))),
        (6, 7, Vector((-1, 0, 0))),
    ]
    for r0, r1, n_out in wall_defs:
        xa0, ya0, sxa0, sya0 = rays[r0]
        xa1, ya1, sxa1, sya1 = rays[r1]
        u0 = z0 - v4_spec.z_base
        p0_z0 = Vector((xa0 + sxa0 * u0, ya0 + sya0 * u0, z0))
        p1_z0 = Vector((xa1 + sxa1 * u0, ya1 + sya1 * u0, z0))
        w_len = (p1_z0 - p0_z0).length
        n_fins = max(8, int(round(w_len / 2.05)))
        for k in range(n_fins + 1):
            frac = k / n_fins
            xb = xa0 + (xa1 - xa0) * frac
            yb = ya0 + (ya1 - ya0) * frac
            sx = sxa0 + (sxa1 - sxa0) * frac
            sy = sya0 + (sya1 - sya0) * frac
            zt = v4_spec.ray_crown_z(xb, yb, sx, sy)
            u_top = zt - v4_spec.z_base
            p_bot = Vector((xb + sx * u0, yb + sy * u0, z0 + 0.35))
            p_top = Vector((xb + sx * u_top, yb + sy * u_top, zt - 0.12))
            if (p_top - p_bot).length < 2.0:
                continue
            bm_add_quad_beam(
                bm_louver if k % 2 == 0 else bm_terra,
                p_bot + n_out * 0.25,
                p_top + n_out * 0.25,
                width=0.26,
                depth=1.08,
                up_hint=n_out,
                open_back=True,
            )
            if k % 2 == 0:
                bm_add_quad_beam(
                    bm_spire,
                    p_bot + n_out * 0.82,
                    p_top + n_out * 0.82,
                    width=0.14,
                    depth=0.16,
                    up_hint=n_out,
                    open_back=True,
                )

    # 4. Crisp Beveled Diagonal Crown Rim Frame Reaching EXACT Z = 397.00m!
    rim_outer = v4_spec.crown_polygon(inset=-0.32, z_shift=-0.22)
    rim_inner = v4_spec.crown_polygon(inset=0.85, z_shift=-0.22)
    n = len(rim_outer)
    for i in range(n):
        ni = (i + 1) % n
        bm_add_quad_beam(bm_bronze, rim_outer[i], rim_outer[ni], width=0.64, depth=0.44)
        bm_add_quad_beam(bm_spire, rim_outer[i] + Vector((0, 0, -0.32)), rim_outer[ni] + Vector((0, 0, -0.32)), width=0.24, depth=0.28)
        bm_add_quad_beam(bm_louver, rim_inner[i], rim_inner[ni], width=0.62, depth=0.52)

    # 5. Diagonal Structural Steel Crown Diagrid Framing the Sloped Roof Opening
    p_sw, p_se, p_ne, p_nw = rim_inner[0], rim_inner[1], rim_inner[4], rim_inner[5]
    for frac in (0.25, 0.50, 0.75):
        bm_add_quad_beam(bm_louver, p_sw.lerp(p_se, frac), p_nw.lerp(p_ne, frac), width=0.42, depth=0.52)
        bm_add_quad_beam(bm_louver, p_sw.lerp(p_nw, frac), p_se.lerp(p_ne, frac), width=0.42, depth=0.52)


# ---------------------------------------------------------------------------
# Slender Multi-Section Tapering White-Lit Steel Spire (Z = 376m .. EXACT 427.0m)
# ---------------------------------------------------------------------------
def build_spire(v4_spec: TaperedVolumeSpec, buckets: MeshBuckets, mats: dict):
    bm_metal_s = buckets.get("ov_spire_metal_smooth", mats["louver"], smooth=True, uv_scale=0.14)
    bm_white_s = buckets.get("ov_spire_white_smooth", mats["spire_white"], smooth=True, uv_scale=0.14)
    bm_bronze_s = buckets.get("ov_spire_bronze_smooth", mats["bronze"], smooth=True, uv_scale=0.15)
    bm_glow_s = buckets.get("ov_spire_glow_smooth", mats["crown_glow"], smooth=True, uv_scale=0.12)

    x0, x1, y0, y1 = v4_spec.bounds_at_z(397.0)
    cx = 0.5 * (x0 + x1)
    cy = 0.5 * (y0 + y1)

    # 1. Internal Structural Spire Anchor Mast & Radial Bracing Struts (Z = 376..397.5m, >=24 segs)
    bm_add_cylinder(bm_metal_s, (cx, cy, 386.5), 2.35, 1.95, 21.0, segments=24)
    for zc, r_ring, h_ring in [(393.5, 2.55, 0.72), (395.8, 2.28, 0.64), (397.5, 1.98, 0.58)]:
        bm_add_cylinder(bm_bronze_s, (cx, cy, zc), r_ring, r_ring * 0.96, h_ring, segments=24)

    # Structural steel box-beam diagonal braces anchoring spire mast cleanly into crown diagrid!
    bm_metal_flat = buckets.get("ov_louver_mesh", mats["louver"], smooth=False, uv_scale=0.14)
    bm_bronze_flat = buckets.get("ov_bronze_mesh", mats["bronze"], smooth=False, uv_scale=0.12)
    crown_rim = v4_spec.crown_polygon(inset=1.1, z_shift=-1.2)
    for idx in (0, 2, 4, 6):
        pt = crown_rim[idx]
        bm_add_quad_beam(bm_metal_flat, (cx, cy, 383.5), pt, width=0.48, depth=0.48)
        bm_add_quad_beam(bm_bronze_flat, (cx, cy, 394.0), pt + Vector((0, 0, -2.5)), width=0.36, depth=0.36)

    # 2. Lower Tapered Architectural Steel & White-Lit Fin Spire Shaft (Z = 397.5 .. 409.0m)
    bm_add_cylinder(bm_metal_s, (cx, cy, 403.25), 1.65, 1.04, 11.5, segments=24)
    bm_white_flat = buckets.get("ov_spire_white_mesh", mats["spire_white"], smooth=False, uv_scale=0.10)
    for ang_deg in (0, 90, 180, 270):
        ang = math.radians(ang_deg)
        dx, dy = math.cos(ang), math.sin(ang)
        bm_add_quad_beam(
            bm_white_flat,
            (cx + dx * 1.60, cy + dy * 1.60, 397.4),
            (cx + dx * 1.00, cy + dy * 1.00, 409.2),
            width=0.26,
            depth=0.34,
            up_hint=Vector((dx, dy, 0.0)),
            open_back=True,
        )
    for zc, r_c in [(401.2, 1.54), (405.0, 1.34), (409.0, 1.14)]:
        bm_add_cylinder(bm_bronze_s, (cx, cy, zc), r_c, r_c * 0.95, 0.40, segments=24)
        bm_add_cylinder(bm_glow_s, (cx, cy, zc + 0.28), r_c * 0.92, r_c * 0.90, 0.18, segments=24)

    # 3. Middle Tapered White-Lit Steel Spire Mast (Z = 409.0 .. 420.0m)
    bm_add_cylinder(bm_white_s, (cx, cy, 414.5), 0.94, 0.45, 11.0, segments=24)
    for zc, r_c in [(412.6, 0.86), (416.3, 0.68), (420.0, 0.52)]:
        bm_add_cylinder(bm_metal_s, (cx, cy, zc), r_c, r_c * 0.94, 0.34, segments=24)

    # 4. Upper Needle Mast & Exact Apex Finial Beacon (Z = 420.0 .. EXACT 427.000m!)
    bm_add_cylinder(bm_white_s, (cx, cy, 423.15), 0.38, 0.13, 6.3, segments=24)
    bm_add_cylinder(bm_metal_s, (cx, cy, 423.4), 0.32, 0.30, 0.24, segments=24)
    bm_add_cylinder(bm_bronze_s, (cx, cy, 426.30), 0.24, 0.16, 0.22, segments=24)
    bm_add_sphere(bm_white_s, (cx, cy, 426.68), radius=0.32, u_segs=24, v_segs=12)


# ---------------------------------------------------------------------------
# Full-Height 3/4 Film-Reference Skyscraper Render (Base Z=0 to Spire Z=427m)
# ---------------------------------------------------------------------------
def render_full_skyscraper_preview(render_png: str):
    """Render an uncropped, golden-hour portrait 3/4 architectural hero preview of the full 427m tower."""
    scene = bpy.context.scene
    if scene.world and scene.world.node_tree:
        bg = scene.world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs[0].default_value = (0.10, 0.15, 0.25, 1.0)
            bg.inputs[1].default_value = 0.85

    cam_obj = scene.camera
    if cam_obj is None:
        cam_data = bpy.data.cameras.new("HeroCam")
        cam_obj = bpy.data.objects.new("HeroCam", cam_data)
        scene.collection.objects.link(cam_obj)
        scene.camera = cam_obj

    cam_obj.data.lens = 38
    cam_obj.data.clip_start = 1.0
    cam_obj.data.clip_end = 4000.0
    target = Vector((0.0, 0.0, 212.0))
    cam_obj.location = Vector((325.0, -375.0, 205.0))
    cam_obj.rotation_euler = (target - cam_obj.location).to_track_quat("-Z", "Y").to_euler()

    scene.render.resolution_x = 640
    scene.render.resolution_y = 960
    scene.render.filepath = render_png
    scene.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------------------
# Master Scene Assembly
# ---------------------------------------------------------------------------
def build_one_vanderbilt():
    clear_scene()

    # 8 Ultra-Lean Film-Reference Baked PBR Materials (tex_size=256, ~598 KB total PNG payload!)
    mats = {
        "glass": make_pbr_material(
            "OV_SkyGlass",
            pattern="curtain_glass",
            base_rgb=(0.38, 0.56, 0.73),
            accent_rgb=(0.14, 0.12, 0.10),
            roughness=0.06,
            metallic=0.40,
            emissive_rgb=(1.0, 0.89, 0.66),
            emissive_strength=0.48,
            tex_size=256,
            uv_scale=1.0,
        ),
        "lobby_glass": make_pbr_material(
            "OV_LobbyGlass",
            pattern="curtain_glass",
            base_rgb=(0.48, 0.65, 0.78),
            accent_rgb=(0.20, 0.15, 0.11),
            roughness=0.05,
            metallic=0.26,
            emissive_rgb=(1.0, 0.88, 0.64),
            emissive_strength=1.45,
            tex_size=256,
            uv_scale=1.0,
        ),
        "terracotta": make_pbr_material(
            "OV_GlazedTerracotta",
            pattern="limestone",
            base_rgb=(0.90, 0.85, 0.76),
            accent_rgb=(0.72, 0.66, 0.57),
            roughness=0.25,
            metallic=0.05,
            tex_size=256,
            uv_scale=1.0,
        ),
        "bronze": make_pbr_material(
            "OV_DarkBronze",
            pattern="dark_steel",
            base_rgb=(0.18, 0.14, 0.11),
            accent_rgb=(0.10, 0.08, 0.06),
            roughness=0.25,
            metallic=0.84,
            tex_size=256,
            uv_scale=1.0,
        ),
        "granite": make_pbr_material(
            "OV_GrandCentralGranite",
            pattern="granite",
            base_rgb=(0.58, 0.54, 0.49),
            accent_rgb=(0.38, 0.35, 0.31),
            roughness=0.46,
            metallic=0.04,
            tex_size=256,
            uv_scale=1.0,
        ),
        "louver": make_pbr_material(
            "OV_BrushedSteelLouver",
            pattern="dark_steel",
            base_rgb=(0.72, 0.74, 0.78),
            accent_rgb=(0.45, 0.47, 0.50),
            roughness=0.22,
            metallic=0.88,
            tex_size=256,
            uv_scale=1.0,
        ),
        "crown_glow": make_pbr_material(
            "OV_CrownGoldenGlow",
            pattern="gold_flame",
            base_rgb=(1.0, 0.88, 0.62),
            accent_rgb=(0.96, 0.76, 0.40),
            roughness=0.14,
            metallic=0.20,
            emissive_rgb=(1.0, 0.80, 0.42),
            emissive_strength=4.5,
            tex_size=256,
            uv_scale=1.0,
        ),
        "spire_white": make_pbr_material(
            "OV_SpireWhiteLit",
            pattern="gold_flame",
            base_rgb=(0.96, 0.98, 1.0),
            accent_rgb=(0.86, 0.91, 0.98),
            roughness=0.14,
            metallic=0.65,
            emissive_rgb=(0.95, 0.98, 1.0),
            emissive_strength=3.8,
            tex_size=256,
            uv_scale=1.0,
        ),
    }

    buckets = MeshBuckets()

    # 1. Grand Central Granite & Terracotta Base Podium (64m x 64m, Z = 0..34.0m)
    build_grand_central_podium(buckets, mats)

    # 2. Four Interlocking Spiraling Tapered Tower Volumes (ZERO coplanar faces!)
    # Clockwise spiral: SE (175m) -> SW (255m) -> NW (325m) -> NE + Core Pinnacle (397m)
    z_tower_base = 33.5

    v1_se = TaperedVolumeSpec(
        name="V1_SE",
        z_base=z_tower_base,
        z_peak=175.0,
        x0_base=-4.0,
        x1_base=28.2,
        y0_base=-28.2,
        y1_base=4.0,
        taper_x0=0.0,
        taper_x1=-0.020,
        taper_y0=0.020,
        taper_y1=0.0,
        slope_a=-1.0,
        slope_b=1.0,
        z_low_corner=153.0,
        chamfer=0.60,
        mech_bands=[(101.0, 108.5)],
    )

    v2_sw = TaperedVolumeSpec(
        name="V2_SW",
        z_base=z_tower_base,
        z_peak=255.0,
        x0_base=-28.2,
        x1_base=6.0,
        y0_base=-26.4,
        y1_base=7.5,
        taper_x0=0.020,
        taper_x1=0.0,
        taper_y0=0.020,
        taper_y1=0.0,
        slope_a=1.0,
        slope_b=1.0,
        z_low_corner=230.0,
        chamfer=0.60,
        mech_bands=[(101.0, 108.5), (186.0, 193.5)],
    )

    v3_nw = TaperedVolumeSpec(
        name="V3_NW",
        z_base=z_tower_base,
        z_peak=325.0,
        x0_base=-26.4,
        x1_base=8.5,
        y0_base=-6.5,
        y1_base=28.2,
        taper_x0=0.020,
        taper_x1=0.0,
        taper_y0=0.0,
        taper_y1=-0.020,
        slope_a=1.0,
        slope_b=-1.0,
        z_low_corner=300.0,
        chamfer=0.60,
        mech_bands=[(101.0, 108.5), (186.0, 193.5), (264.0, 271.5)],
    )

    v4_core = TaperedVolumeSpec(
        name="V4_CORE",
        z_base=z_tower_base,
        z_peak=397.0,
        x0_base=-12.2,
        x1_base=26.4,
        y0_base=-12.2,
        y1_base=26.4,
        taper_x0=0.005,
        taper_x1=-0.036,
        taper_y0=0.005,
        taper_y1=-0.036,
        slope_a=-0.85,
        slope_b=1.0,
        z_low_corner=368.0,
        chamfer=0.65,
        mech_bands=[(101.0, 108.5), (186.0, 193.5), (264.0, 271.5), (351.0, 359.2)],
        lantern_z0=360.0,
    )

    all_vols = [v1_se, v2_sw, v3_nw, v4_core]
    for vol in all_vols:
        build_tapered_volume(vol, all_vols, buckets, mats)

    # 3. SUMMIT One Vanderbilt Observation Deck & Cantilevered Levitation Glass Sky-Boxes
    build_summit_observation_deck(v4_core, buckets, mats)

    # 4. Illuminated Diagonal Glass Fin Lantern Crown (Z = 360.0 .. EXACT 397.0m)
    build_illuminated_crown_lantern(v4_core, buckets, mats)

    # 5. Slender Multi-Section Tapering White-Lit Steel Spire (Z = 376.0 .. EXACT 427.00m)
    build_spire(v4_core, buckets, mats)

    objs = buckets.build_all()

    # Exact bounding box & geometry verification
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    total_tris = 0
    total_verts = 0
    for obj in objs:
        me = obj.data
        total_verts += len(me.vertices)
        total_tris += sum(max(1, len(p.vertices) - 2) for p in me.polygons)
        for v in me.vertices:
            wc = obj.matrix_world @ v.co
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)

    print(
        f"[ONE VANDERBILT STATS] meshes={len(objs)} verts={total_verts} tris={total_tris} "
        f"X=[{min_v.x:.2f}, {max_v.x:.2f}] ({max_v.x - min_v.x:.2f}m) "
        f"Y=[{min_v.y:.2f}, {max_v.y:.2f}] ({max_v.y - min_v.y:.2f}m) "
        f"Z=[{min_v.z:.3f}, {max_v.z:.3f}] (H={max_v.z - min_v.z:.3f}m)"
    )

    assert abs(min_v.z) < 0.02, f"Base Z must be 0.0m, got {min_v.z:.4f}"
    assert abs(max_v.z - 427.0) < 0.05, f"Spire top must be exact 427.0m, got {max_v.z:.4f}"

    # Export ultra-lean GLB + gltfpack optimization via shared _common pipeline
    join_by_material_or_export(OUT_GLB, render_png=OUT_PNG)

    # Re-frame OUT_PNG with uncropped full-height 3/4 Film-Reference skyscraper camera (Z=0..427m!)
    render_full_skyscraper_preview(OUT_PNG)


if __name__ == "__main__":
    build_one_vanderbilt()
