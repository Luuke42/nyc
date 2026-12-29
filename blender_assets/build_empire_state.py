"""
Film-Reference 1:1 Empire State Building Architect for Super Hero New York.
Builds C:/Users/roese/Documents/Modding/super-hero-new-york/public/assets/landmarks/empire_state.glb
and renders an inspection preview to
C:/Users/roese/Documents/Modding/super-hero-new-york/blender_assets/renders/empire_state.png

Exact Metric Spec (Blender Z-up, ground at Z=0.0m, exact apex at Z=443.20m):
- Base podium (125m x 60m footprint, Z=0..22m): Indiana limestone, granite plinth,
  4 monumental 3-story recessed Art Deco entrance arches (5th Ave, 33rd St, 34th St, West),
  fluted vertical Art Deco pilasters, stepped bronze marquee canopies with suspension tie-rods.
- Iconic 5-tier Art Deco setbacks with notched/cruciform light-court silhouette:
    Tier 1: Z=22..90m  (two-stage shoulder wings Z=22..68m -> Z=68..90m)
    Tier 2: Z=90..295m (soaring main notched shaft with 55th-floor shoulder step)
    Tier 3: Z=295..320m
    Tier 4: Z=320..368m (upper tower crown with stepped Art Deco buttress ribs)
    Tier 5: Z=368..381m (86th-floor wrap-around promenade, Art Deco balustrade, glazed pavilion)
- Recessed vertical fluted stainless-steel/aluminum spandrel strips & glowing warm/cool
  interior windows between protruding Indiana limestone vertical piers on every tier.
- 102nd-floor cylindrical glazed observatory drum (Z=381..389m, 32 segs).
- Tapered cylindrical fluted steel & illuminated glass mooring mast (Z=389..406m, 32 segs).
- Open-lattice steel broadcast antenna spire reaching exact Z=443.20m with glowing red
  aviation obstruction beacon.
"""

import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
from mathutils import Vector, Matrix

from _common import (
    clear_scene,
    make_pbr_material,
    add_beveled_box,
    add_extruded_polygon,
    add_facade_mullion_fins,
    join_by_material_or_export,
)

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\empire_state.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\empire_state.png"
TOTAL_HEIGHT = 443.2


# ---------------------------------------------------------------------------
# Lean, Film-Reference Architectural Geometry Helpers
# ---------------------------------------------------------------------------

def _apply_box_uv_bm(bm, scale: float = 0.08, cylindrical: bool = False):
    uv_layer = bm.loops.layers.uv.verify()
    if cylindrical:
        for f in bm.faces:
            for loop in f.loops:
                co = loop.vert.co
                u = (math.atan2(co.y, co.x) / (2.0 * math.pi) + 0.5) * 4.0
                loop[uv_layer].uv = (u, co.z * scale)
        return
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                loop[uv_layer].uv = (co.x * scale, co.y * scale)
            elif ax >= ay:
                loop[uv_layer].uv = (co.y * scale, co.z * scale)
            else:
                loop[uv_layer].uv = (co.x * scale, co.z * scale)


def _bm_to_obj(name: str, bm, mat, smooth: bool = False, smooth_all: bool = False, uv_scale: float = 0.08, cylindrical_uv: bool = False):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if smooth_all:
        for f in bm.faces:
            f.smooth = True
    elif smooth:
        for f in bm.faces:
            # Smooth curved/sloped surfaces while preserving crisp flat horizontal caps
            f.smooth = abs(f.normal.z) < 0.92
    _apply_box_uv_bm(bm, uv_scale, cylindrical=cylindrical_uv)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    me.update()
    return obj


def _bm_add_box(bm, sx, sy, sz, cx, cy, cz, bevel=0.0, bevel_segs=1, vertical_bevel_only=False):
    m = Matrix.Translation((cx, cy, cz)) @ Matrix.Diagonal((sx, sy, sz, 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=m)
    if bevel > 0.0:
        vset = set(ret["verts"])
        edges = [e for e in bm.edges if e.verts[0] in vset and e.verts[1] in vset]
        if vertical_bevel_only:
            edges = [e for e in edges if abs(e.verts[0].co.z - e.verts[1].co.z) > 1e-3]
        if edges:
            bmesh.ops.bevel(
                bm,
                geom=edges,
                offset=min(bevel, min(sx, sy, sz) * 0.24),
                segments=bevel_segs,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )


def _bm_add_outward_channel(
    bm, axis: str, sign: float, u_center: float, face_coord: float,
    z0: float, z1: float, width: float, proj: float,
):
    """3-sided outward-protruding vertical rib/mullion (omits buried back/top/bottom faces -> 12 verts)."""
    hw = width * 0.5
    if axis == "Y":
        y0 = face_coord
        y1 = face_coord + sign * proj
        x0, x1 = u_center - hw, u_center + hw
        v00 = bm.verts.new((x0, y0, z0))
        v10 = bm.verts.new((x0, y1, z0))
        v20 = bm.verts.new((x1, y1, z0))
        v30 = bm.verts.new((x1, y0, z0))
        v01 = bm.verts.new((x0, y0, z1))
        v11 = bm.verts.new((x0, y1, z1))
        v21 = bm.verts.new((x1, y1, z1))
        v31 = bm.verts.new((x1, y0, z1))
    else:
        x0 = face_coord
        x1 = face_coord + sign * proj
        y0, y1 = u_center - hw, u_center + hw
        v00 = bm.verts.new((x0, y0, z0))
        v10 = bm.verts.new((x1, y0, z0))
        v20 = bm.verts.new((x1, y1, z0))
        v30 = bm.verts.new((x0, y1, z0))
        v01 = bm.verts.new((x0, y0, z1))
        v11 = bm.verts.new((x1, y0, z1))
        v21 = bm.verts.new((x1, y1, z1))
        v31 = bm.verts.new((x0, y1, z1))
    bm.faces.new([v00, v10, v11, v01])
    bm.faces.new([v10, v20, v21, v11])
    bm.faces.new([v20, v30, v31, v21])


def _bm_add_tube(bm, p0, p1, r0, r1=None, segments=6, cap_ends=False):
    """Add a smooth structural strut directly into an existing bmesh."""
    if r1 is None:
        r1 = r0
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-4:
        return
    mid = (v0 + v1) * 0.5
    rot = Vector((0, 0, 1)).rotation_difference(diff.normalized()).to_matrix().to_4x4()
    mat = Matrix.Translation(mid) @ rot
    bmesh.ops.create_cone(
        bm,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=segments,
        radius1=r0,
        radius2=r1,
        depth=length,
        matrix=mat,
    )


def add_beveled_tapered_drum(name, r_bot, r_top, z0, z1, mat, segments=32, bevel=0.05, smooth_all=False, uv_scale=0.10):
    """Smooth >=24-seg tapered architectural drum with optional crisp beveled top/bottom rims."""
    h = z1 - z0
    cz = (z0 + z1) * 0.5
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=max(24, segments),
        radius1=r_bot,
        radius2=r_top,
        depth=h,
        matrix=Matrix.Translation((0.0, 0.0, cz)),
    )
    if bevel > 0.0:
        rim_edges = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-3]
        if rim_edges:
            bmesh.ops.bevel(
                bm,
                geom=rim_edges,
                offset=min(bevel, min(r_bot, r_top) * 0.2, h * 0.22),
                segments=1,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
    return _bm_to_obj(name, bm, mat, smooth=True, smooth_all=smooth_all, uv_scale=uv_scale, cylindrical_uv=True)


def add_ring_collar(name, r_inner, r_outer, z0, z1, mat, segments=32, smooth_all=False, open_inner=False, uv_scale=0.12):
    """Hollow circular architectural ring/annulus (>=24 segments)."""
    bm = bmesh.new()
    segs = max(24, segments)
    b_in, b_out, t_in, t_out = [], [], [], []
    for i in range(segs):
        a = 2.0 * math.pi * i / segs
        ca, sa = math.cos(a), math.sin(a)
        b_in.append(bm.verts.new((ca * r_inner, sa * r_inner, z0)))
        b_out.append(bm.verts.new((ca * r_outer, sa * r_outer, z0)))
        t_in.append(bm.verts.new((ca * r_inner, sa * r_inner, z1)))
        t_out.append(bm.verts.new((ca * r_outer, sa * r_outer, z1)))
    for i in range(segs):
        j = (i + 1) % segs
        bm.faces.new([b_out[i], b_out[j], t_out[j], t_out[i]])
        if not open_inner:
            bm.faces.new([t_in[i], t_in[j], b_in[j], b_in[i]])
        bm.faces.new([t_out[i], t_out[j], t_in[j], t_in[i]])
        bm.faces.new([b_in[i], b_in[j], b_out[j], b_out[i]])
    return _bm_to_obj(name, bm, mat, smooth=True, smooth_all=smooth_all, uv_scale=uv_scale, cylindrical_uv=True)


def add_rect_parapet(name, w, d, z0, z1, wall_t, mat, uv_scale=0.08):
    """Clean continuous 4-sided hollow parapet wall (omits invisible bottom cap resting on cornice)."""
    bm = bmesh.new()
    hx0, hy0 = w * 0.5, d * 0.5
    hx1, hy1 = max(0.1, hx0 - wall_t), max(0.1, hy0 - wall_t)
    out_pts = [(-hx0, -hy0), (hx0, -hy0), (hx0, hy0), (-hx0, hy0)]
    in_pts = [(-hx1, -hy1), (hx1, -hy1), (hx1, hy1), (-hx1, hy1)]
    bo = [bm.verts.new((x, y, z0)) for x, y in out_pts]
    to = [bm.verts.new((x, y, z1)) for x, y in out_pts]
    bi = [bm.verts.new((x, y, z0)) for x, y in in_pts]
    ti = [bm.verts.new((x, y, z1)) for x, y in in_pts]
    for i in range(4):
        j = (i + 1) % 4
        bm.faces.new([bo[i], bo[j], to[j], to[i]])
        bm.faces.new([ti[i], ti[j], bi[j], bi[i]])
        bm.faces.new([to[i], to[j], ti[j], ti[i]])
    return _bm_to_obj(name, bm, mat, smooth=False, uv_scale=uv_scale)


def _prune_buried_faces(obj, cull_boxes, prune_horizontal=False):
    """
    Remove faces strictly buried inside sibling/core/corner boxes (plus optional top/bottom
    caps buried under cornices) — cuts wasted hidden vertices by >50% with zero visual change!
    """
    bpy.context.view_layer.update()
    mw = obj.matrix_world
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    to_del = []
    for f in bm.faces:
        if prune_horizontal and abs(f.normal.z) > 0.9:
            to_del.append(f)
            continue
        c = mw @ f.calc_center_median()
        for cx0, cx1, cy0, cy1, cz0, cz1 in cull_boxes:
            if cx0 <= c.x <= cx1 and cy0 <= c.y <= cy1 and cz0 <= c.z <= cz1:
                to_del.append(f)
                break
    if to_del:
        bmesh.ops.delete(bm, geom=to_del, context="FACES")
        bm.to_mesh(obj.data)
        obj.data.update()
    bm.free()


def add_facade_steel_spandrels_and_strips(
    prefix: str,
    width: float,
    depth: float,
    z0: float,
    z1: float,
    fin_spacing: float,
    band_step: float,
    mat_steel,
    sibling_boxes=None,
):
    """
    Signature Empire State Building continuous vertical stainless-steel mullion ribbons
    and fluted horizontal cast-aluminum spandrel bands nested cleanly between the
    protruding Indiana limestone piers on all 4 facades.
    """
    bm = bmesh.new()
    nx = max(2, int(width / fin_spacing))
    ny = max(2, int(depth / fin_spacing))
    bay_w_x = width / nx
    bay_w_y = depth / ny
    strip_w = 0.30
    strip_proj = 0.24
    cz = (z0 + z1) * 0.5

    def _inside_sibling(px, py):
        if not sibling_boxes:
            return False
        for bx, by, bz0, bz1 in sibling_boxes:
            if abs(px) < bx - 0.1 and abs(py) < by - 0.1 and bz0 <= cz <= bz1:
                return True
        return False

    for i in range(nx):
        px = -width * 0.5 + (i + 0.5) * bay_w_x
        for sy in (-1.0, 1.0):
            if not _inside_sibling(px, sy * depth * 0.5):
                _bm_add_outward_channel(bm, "Y", sy, px, sy * depth * 0.5, z0, z1, strip_w, strip_proj)

    for j in range(ny):
        py = -depth * 0.5 + (j + 0.5) * bay_w_y
        for sx in (-1.0, 1.0):
            if not _inside_sibling(sx * width * 0.5, py):
                _bm_add_outward_channel(bm, "X", sx, py, sx * width * 0.5, z0, z1, strip_w, strip_proj)

    # Major architectural fluted aluminum spandrel belt courses (omitting buried top/bottom caps)
    h = z1 - z0
    if h >= band_step * 1.1:
        n_bands = max(1, int(h / band_step))
        hx, hy = width * 0.5 + 0.14, depth * 0.5 + 0.14
        for k in range(1, n_bands):
            bz = z0 + k * (h / n_bands)
            z_lo, z_hi = bz - 0.36, bz + 0.36
            pts = [(-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy)]
            vb = [bm.verts.new((x, y, z_lo)) for x, y in pts]
            vt = [bm.verts.new((x, y, z_hi)) for x, y in pts]
            for s in range(4):
                sn = (s + 1) % 4
                bm.faces.new([vb[s], vb[sn], vt[sn], vt[s]])

    obj = _bm_to_obj(f"{prefix}_steel_spandrels", bm, mat_steel, smooth=False, uv_scale=0.14)
    if sibling_boxes:
        cull = [(-bx + 0.15, bx - 0.15, -by + 0.15, by - 0.15, bz0 - 0.1, bz1 + 0.1) for bx, by, bz0, bz1 in sibling_boxes]
        _prune_buried_faces(obj, cull, prune_horizontal=False)
    return obj


def add_esb_articulated_block(
    prefix: str,
    width: float,
    depth: float,
    z0: float,
    z1: float,
    mats: dict,
    fin_spacing: float = 5.8,
    fin_w: float = 1.24,
    fin_proj: float = 0.86,
    band_step: float = 20.0,
    corner_pier_w: float = 2.9,
    add_cornice: bool = True,
    add_uplight: bool = False,
    sibling_boxes=None,
):
    """
    Build one complete Film-Reference Empire State Building architectural volume:
    - Recessed illuminated window glazing core (ESB_Windows)
    - Protruding beveled Indiana limestone corner mega-piers (ESB_Limestone)
    - Protruding vertical limestone piers on all 4 facades via add_facade_mullion_fins
    - Continuous vertical stainless-steel trim ribbons & fluted spandrel bands (ESB_Steel)
    - Stepped Art Deco limestone cornice, hollow parapet wall & recessed roof terrace
    - Optional warm golden-white Art Deco setback uplighting band
    """
    h = z1 - z0
    cz = (z0 + z1) * 0.5

    # 1. Recessed glazed curtain-wall core
    add_beveled_box(
        f"{prefix}_glass_core",
        (width, depth, h),
        (0.0, 0.0, cz),
        mats["windows"],
        bevel=0.0,
        segs=0,
        uv_scale=0.030,
    )

    # 2. Sculpted beveled Indiana limestone corner mega-piers (heavy ESB masonry corners)
    cp_bm = bmesh.new()
    cp_w = min(corner_pier_w, width * 0.16, depth * 0.16)
    out_x = width * 0.5 + fin_proj * 0.48
    out_y = depth * 0.5 + fin_proj * 0.48
    corner_cull = []
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            px = sx * (out_x - cp_w * 0.5)
            py = sy * (out_y - cp_w * 0.5)
            buried = False
            if sibling_boxes:
                for bx, by, bz0, bz1 in sibling_boxes:
                    if abs(px) < bx - cp_w * 0.4 and abs(py) < by - cp_w * 0.4 and bz0 <= cz <= bz1:
                        buried = True
                        break
            if not buried:
                _bm_add_box(cp_bm, cp_w, cp_w, h, px, py, cz, bevel=0.16, bevel_segs=1, vertical_bevel_only=True)
                corner_cull.append((px - cp_w * 0.52, px + cp_w * 0.52, py - cp_w * 0.52, py + cp_w * 0.52, z0 - 0.1, z1 + 0.1))
    if len(cp_bm.verts) > 0:
        cp_obj = _bm_to_obj(f"{prefix}_corner_piers", cp_bm, mats["limestone"], smooth=False, uv_scale=0.075)
        _prune_buried_faces(cp_obj, [], prune_horizontal=True)
    else:
        cp_bm.free()

    # 3. Protruding Indiana limestone vertical piers on all 4 facades (via _common helper)
    fins_obj = add_facade_mullion_fins(
        f"{prefix}_limestone_piers",
        (0.0, 0.0),
        width,
        depth,
        z0,
        z1,
        fin_spacing=fin_spacing,
        fin_w=fin_w,
        fin_proj=fin_proj,
        mat=mats["limestone"],
    )
    # Cull back faces embedded inside the glass core + fins hidden inside corners/siblings
    cull_boxes = [
        (-width * 0.5 + 0.05, width * 0.5 - 0.05, -depth * 0.5 + 0.05, depth * 0.5 - 0.05, z0 - 0.1, z1 + 0.1),
    ] + corner_cull
    if sibling_boxes:
        for bx, by, bz0, bz1 in sibling_boxes:
            cull_boxes.append((-bx + 0.15, bx - 0.15, -by + 0.15, by - 0.15, bz0 - 0.1, bz1 + 0.1))
    _prune_buried_faces(fins_obj, cull_boxes, prune_horizontal=True)

    # 4. Recessed vertical stainless-steel trim ribbons & fluted spandrel bands
    add_facade_steel_spandrels_and_strips(
        prefix,
        width,
        depth,
        z0,
        z1,
        fin_spacing=fin_spacing,
        band_step=band_step,
        mat_steel=mats["steel"],
        sibling_boxes=sibling_boxes,
    )

    # 5. Stepped Art Deco setback cornice, hollow parapet wall & roof terrace
    if add_cornice:
        cw = width + fin_proj * 1.48
        cd = depth + fin_proj * 1.48
        sib_cull = []
        if sibling_boxes:
            for bx, by, bz0, bz1 in sibling_boxes:
                sib_cull.append((-bx + 0.15, bx - 0.15, -by + 0.15, by - 0.15, bz0 - 1.5, bz1 + 2.0))
        cb_obj = add_beveled_box(
            f"{prefix}_cornice_base",
            (cw, cd, 1.35),
            (0.0, 0.0, z1 - 0.65),
            mats["limestone_trim"],
            bevel=0.12,
            segs=1,
            uv_scale=0.08,
        )
        cs_obj = add_beveled_box(
            f"{prefix}_cornice_steel",
            (cw + 0.28, cd + 0.28, 0.42),
            (0.0, 0.0, z1 - 0.12),
            mats["steel"],
            bevel=0.0,
            segs=0,
            uv_scale=0.15,
        )
        p_obj = add_rect_parapet(
            f"{prefix}_parapet",
            cw + 0.14,
            cd + 0.14,
            z1,
            z1 + 1.35,
            wall_t=0.88,
            mat=mats["limestone_trim"],
            uv_scale=0.08,
        )
        rd_obj = add_beveled_box(
            f"{prefix}_roof_deck",
            (max(1.0, cw - 1.5), max(1.0, cd - 1.5), 0.30),
            (0.0, 0.0, z1 + 0.15),
            mats["granite"],
            bevel=0.0,
            segs=0,
            uv_scale=0.08,
        )
        if sib_cull:
            _prune_buried_faces(cb_obj, sib_cull, prune_horizontal=False)
            _prune_buried_faces(cs_obj, sib_cull, prune_horizontal=False)
            _prune_buried_faces(p_obj, sib_cull, prune_horizontal=False)
            _prune_buried_faces(rd_obj, sib_cull, prune_horizontal=False)
        if add_uplight:
            u_obj = add_rect_parapet(
                f"{prefix}_uplight_band",
                cw - 1.25,
                cd - 1.25,
                z1 + 0.48,
                z1 + 1.08,
                wall_t=0.42,
                mat=mats["crown_glow"],
                uv_scale=0.2,
            )
            if sib_cull:
                _prune_buried_faces(u_obj, sib_cull, prune_horizontal=False)


def add_entrance_portal(
    name: str,
    face_axis: str,
    face_sign: float,
    offset_along: float,
    face_coord: float,
    portal_w: float,
    portal_h: float,
    canopy_proj: float,
    mats: dict,
):
    """
    Build a monumental 3-story recessed Art Deco entrance portal with:
    - Stepped beveled Indiana limestone outer & inner arch surrounds
    - True 24-segment curved Art Deco semicircular arch vault & stainless-steel archivolt
    - Warm-lit recessed lobby glazing & bronze sunburst grille + revolving-door vestibule
    - Cantilevered stepped bronze marquee canopy with stainless fascia, glowing soffit,
      and structural steel suspension tie-rods anchored into the limestone facade.
    """
    bm_lime = bmesh.new()
    bm_trim = bmesh.new()
    bm_arch = bmesh.new()
    bm_steel = bmesh.new()
    bm_bronze = bmesh.new()
    bm_bronze_sm = bmesh.new()
    bm_gran = bmesh.new()
    bm_glow = bmesh.new()
    bm_glass = bmesh.new()

    arch_r = portal_w * 0.36
    spring_z = portal_h - arch_r - 1.6
    y_back = -0.52
    y_front = 1.65
    recess_d = y_front - y_back

    # 1. Stepped monumental limestone surround piers flanking the recessed arch
    pier_w = (portal_w - arch_r * 2.0) * 0.5
    for sx in (-1.0, 1.0):
        _bm_add_box(bm_trim, pier_w * 1.15, recess_d + 0.15, portal_h + 0.8, sx * (arch_r + pier_w * 0.55), (y_front + y_back) * 0.5, (portal_h + 0.8) * 0.5, bevel=0.10, bevel_segs=1, vertical_bevel_only=True)
        _bm_add_box(bm_lime, pier_w * 0.48, recess_d, spring_z + arch_r, sx * (arch_r + pier_w * 0.18), (y_front + y_back) * 0.5, (spring_z + arch_r) * 0.5)
        _bm_add_box(bm_steel, 0.34, 0.34, portal_h - 0.6, sx * (arch_r + pier_w * 0.32), y_front + 0.10, (portal_h - 0.6) * 0.5)
        # Art Deco bronze & frosted-glass lobby light sconce flanking doors
        _bm_add_box(bm_bronze, 0.58, 0.44, 2.9, sx * (arch_r + 0.68), y_front + 0.18, 3.2)
        _bm_add_box(bm_glow, 0.36, 0.22, 2.45, sx * (arch_r + 0.68), y_front + 0.36, 3.2)

    # Upper limestone spandrel lintel + Art Deco stainless-steel keystone medallion
    _bm_add_box(bm_trim, portal_w + 1.2, recess_d + 0.20, 1.9, 0.0, (y_front + y_back) * 0.5, portal_h + 0.25, bevel=0.12, bevel_segs=1, vertical_bevel_only=True)
    _bm_add_box(bm_steel, 2.2, 0.42, 2.4, 0.0, y_front + 0.14, portal_h - 0.55)

    # 2. True 24-segment curved Art Deco arch vault + stainless-steel archivolt
    segs = 24
    r_in = arch_r
    r_out = arch_r + 1.18

    def _add_arch_ring(bm_target, r0, r1, yf, yb):
        vf_in, vf_out, vb_in, vb_out = [], [], [], []
        for i in range(segs + 1):
            ang = math.pi * (i / segs)
            ca, sa = math.cos(ang), math.sin(ang)
            vf_in.append(bm_target.verts.new((ca * r0, yf, spring_z + sa * r0)))
            vf_out.append(bm_target.verts.new((ca * r1, yf, spring_z + sa * r1)))
            vb_in.append(bm_target.verts.new((ca * r0, yb, spring_z + sa * r0)))
            vb_out.append(bm_target.verts.new((ca * r1, yb, spring_z + sa * r1)))
        for i in range(segs):
            bm_target.faces.new([vf_in[i], vf_out[i], vf_out[i + 1], vf_in[i + 1]])
            bm_target.faces.new([vb_in[i], vf_in[i], vf_in[i + 1], vb_in[i + 1]])
            bm_target.faces.new([vf_out[i], vb_out[i], vb_out[i + 1], vf_out[i + 1]])

    _add_arch_ring(bm_arch, r_in, r_out, y_front, y_back)
    _add_arch_ring(bm_steel, r_in - 0.22, r_in + 0.08, y_front + 0.08, y_front - 0.55)

    # 3. Recessed glowing lobby glazing + bronze sunburst mullions + granite threshold
    _bm_add_box(bm_glass, arch_r * 2.02, 0.24, spring_z + arch_r * 0.92, 0.0, y_back + 0.12, (spring_z + arch_r * 0.92) * 0.5)
    _bm_add_box(bm_glow, arch_r * 1.78, 0.16, 4.4, 0.0, y_back + 0.30, 2.35)
    _bm_add_box(bm_gran, arch_r * 2.25, recess_d + 1.0, 0.32, 0.0, (y_front + y_back) * 0.5 + 0.35, 0.16)

    for k in range(5):
        mx = -arch_r * 0.8 + (2.0 * arch_r * 0.8) * (k / 4.0)
        col_top = spring_z + math.sqrt(max(0.0, arch_r * arch_r - mx * mx)) - 0.15
        _bm_add_box(bm_bronze, 0.20, 0.32, col_top, mx, y_back + 0.38, col_top * 0.5)
    for tz in (3.8, 6.4, spring_z):
        _bm_add_box(bm_bronze, arch_r * 1.96, 0.36, 0.26, 0.0, y_back + 0.42, tz)
    for r_idx in range(1, 8):
        ang = math.pi * (r_idx / 8.0)
        p0 = (0.0, y_back + 0.45, spring_z)
        p1 = (math.cos(ang) * (arch_r - 0.15), y_back + 0.45, spring_z + math.sin(ang) * (arch_r - 0.15))
        _bm_add_tube(bm_bronze_sm, p0, p1, 0.075, segments=4)

    # 4. Cantilevered Stepped Bronze Marquee Canopy (Z = 4.65 .. 6.25m)
    if canopy_proj > 0.5:
        cw = portal_w * 0.92
        can_y = y_front + canopy_proj * 0.5 - 0.35
        _bm_add_box(bm_bronze, cw, canopy_proj, 1.05, 0.0, can_y, 5.25, bevel=0.08, bevel_segs=1)
        _bm_add_box(bm_bronze, cw * 0.86, canopy_proj * 0.82, 0.52, 0.0, can_y - canopy_proj * 0.08, 5.98, bevel=0.06, bevel_segs=1)
        _bm_add_box(bm_steel, cw + 0.18, canopy_proj + 0.14, 0.18, 0.0, can_y, 5.55)
        _bm_add_box(bm_steel, cw + 0.14, canopy_proj + 0.10, 0.14, 0.0, can_y, 4.92)
        _bm_add_box(bm_glow, cw - 1.1, canopy_proj - 0.9, 0.14, 0.0, can_y, 4.70)
        for sx in (-1.0, 1.0):
            for fx in (0.34, 0.44):
                p_can = (sx * cw * fx, y_front + canopy_proj * 0.82 - 0.35, 5.80)
                p_wall = (sx * cw * fx, y_front - 0.15, 9.40)
                _bm_add_tube(bm_steel, p_can, p_wall, 0.075, segments=4)

    if face_axis == "Y":
        rot_z = 0.0 if face_sign > 0 else math.pi
        trans = Matrix.Translation((offset_along, face_coord, 0.0)) @ Matrix.Rotation(rot_z, 4, "Z")
    else:
        rot_z = -math.pi * 0.5 if face_sign > 0 else math.pi * 0.5
        trans = Matrix.Translation((face_coord, offset_along, 0.0)) @ Matrix.Rotation(rot_z, 4, "Z")

    for suffix, bm, mat, smooth, smooth_all, uvs in (
        ("lime", bm_lime, mats["limestone"], False, False, 0.08),
        ("trim", bm_trim, mats["limestone_trim"], False, False, 0.08),
        ("arch", bm_arch, mats["limestone_trim"], False, True, 0.08),
        ("steel", bm_steel, mats["steel"], False, True, 0.14),
        ("bronze", bm_bronze, mats["bronze"], False, False, 0.16),
        ("bronze_sm", bm_bronze_sm, mats["bronze"], False, True, 0.16),
        ("gran", bm_gran, mats["granite"], False, False, 0.10),
        ("glow", bm_glow, mats["crown_glow"], False, False, 0.20),
        ("glass", bm_glass, mats["windows"], False, False, 0.052),
    ):
        if len(bm.verts) == 0:
            bm.free()
            continue
        bmesh.ops.transform(bm, matrix=trans, verts=bm.verts)
        _bm_to_obj(f"{name}_{suffix}", bm, mat, smooth=smooth, smooth_all=smooth_all, uv_scale=uvs)


# ---------------------------------------------------------------------------
# Section Builders
# ---------------------------------------------------------------------------

def build_podium(mats: dict):
    """
    Base Podium: exact 125m x 60m footprint, Z = 0.0 .. 22.0m.
    - Dark honed granite plinth (Z=0..2.2m)
    - Recessed limestone & 5-story storefront/office glazing block
    - Monumental Art Deco fluted vertical pilasters & bronze street-level storefronts
    - 4 grand 3-story recessed Art Deco entrance arches & stepped bronze marquee canopies
      (Fifth Avenue +X, West -X, 33rd Street -Y, 34th Street +Y)
    - Carved frieze, cornice overhang & 6th-floor setback parapet terrace
    """
    W, D = 125.0, 60.0

    # 1. Ground granite plinth & recessed 5-story podium glazing core
    add_beveled_box("Podium_GranitePlinth", (W - 1.2, D - 1.2, 2.2), (0.0, 0.0, 1.1), mats["granite"], bevel=0.0, segs=0, uv_scale=0.09)
    add_beveled_box("Podium_GlassCore", (W - 1.4, D - 1.4, 18.4), (0.0, 0.0, 11.2), mats["windows"], bevel=0.0, segs=0, uv_scale=0.052)

    # 2. Heavy limestone corner anchor pavilions & rhythmic Art Deco fluted pilasters
    bm_lime = bmesh.new()
    bm_trim = bmesh.new()
    bm_steel = bmesh.new()
    bm_bronze = bmesh.new()
    bm_gran = bmesh.new()

    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            _bm_add_box(bm_gran, 9.5, 8.5, 2.2, sx * (W * 0.5 - 4.5), sy * (D * 0.5 - 4.0), 1.1)
            _bm_add_box(bm_lime, 9.2, 8.2, 18.8, sx * (W * 0.5 - 4.5), sy * (D * 0.5 - 4.0), 11.4, bevel=0.14, bevel_segs=1, vertical_bevel_only=True)
            _bm_add_box(bm_trim, 2.4, 2.4, 19.2, sx * (W * 0.5 - 0.8), sy * (D * 0.5 - 0.8), 11.6, bevel=0.08, bevel_segs=1, vertical_bevel_only=True)

    # Rhythmic Art Deco fluted pilasters along North/South (±Y) facades
    n_x = 16
    for i in range(1, n_x):
        px = -W * 0.5 + (i / n_x) * W
        if abs(px) < 10.2:
            continue
        for sy in (-1.0, 1.0):
            _bm_add_outward_channel(bm_gran, "Y", sy, px, sy * (D * 0.5 - 0.65), 0.0, 2.2, 1.75, 1.35)
            _bm_add_outward_channel(bm_lime, "Y", sy, px, sy * (D * 0.5 - 0.65), 2.2, 20.6, 1.60, 1.22)
            _bm_add_outward_channel(bm_trim, "Y", sy, px, sy * (D * 0.5 + 0.57), 2.4, 20.4, 0.66, 0.36)
            _bm_add_outward_channel(bm_steel, "Y", sy, px, sy * (D * 0.5 + 0.93), 3.0, 19.6, 0.22, 0.12)

    # Rhythmic Art Deco fluted pilasters along East/West (±X) facades
    n_y = 6
    for j in range(1, n_y):
        py = -D * 0.5 + (j / n_y) * D
        if abs(py) < 9.2:
            continue
        for sx in (-1.0, 1.0):
            _bm_add_outward_channel(bm_gran, "X", sx, py, sx * (W * 0.5 - 0.65), 0.0, 2.2, 1.75, 1.35)
            _bm_add_outward_channel(bm_lime, "X", sx, py, sx * (W * 0.5 - 0.65), 2.2, 20.6, 1.60, 1.22)
            _bm_add_outward_channel(bm_trim, "X", sx, py, sx * (W * 0.5 + 0.57), 2.4, 20.4, 0.66, 0.36)
            _bm_add_outward_channel(bm_steel, "X", sx, py, sx * (W * 0.5 + 0.93), 3.0, 19.6, 0.22, 0.12)

    # Ground-floor bronze storefront transom lintel & horizontal aluminum spandrel courses
    for z_band, band_h, target_bm, inset in (
        (5.4, 0.44, bm_bronze, 0.95),
        (10.2, 0.72, bm_steel, 1.15),
        (15.2, 0.72, bm_steel, 1.15),
    ):
        _bm_add_box(target_bm, W - inset, D - inset, band_h, 0.0, 0.0, z_band)

    _bm_to_obj("Podium_GraniteBases", bm_gran, mats["granite"], smooth=False, uv_scale=0.09)
    _bm_to_obj("Podium_PilastersLime", bm_lime, mats["limestone"], smooth=False, uv_scale=0.075)
    _bm_to_obj("Podium_PilastersTrim", bm_trim, mats["limestone_trim"], smooth=False, uv_scale=0.08)
    _bm_to_obj("Podium_SteelFlutes", bm_steel, mats["steel"], smooth=False, uv_scale=0.14)
    _bm_to_obj("Podium_BronzeStorefront", bm_bronze, mats["bronze"], smooth=False, uv_scale=0.15)

    # 3. Podium upper limestone frieze, stepped cornice & 5th-floor setback parapet (Z=19.2..22.9m)
    add_beveled_box("Podium_Frieze", (W + 0.4, D + 0.4, 1.55), (0.0, 0.0, 20.0), mats["limestone_trim"], bevel=0.12, segs=1, uv_scale=0.08)
    add_beveled_box("Podium_Cornice", (W + 1.4, D + 1.4, 0.95), (0.0, 0.0, 21.15), mats["limestone_trim"], bevel=0.14, segs=1, uv_scale=0.08)
    add_beveled_box("Podium_SteelMold", (W + 1.65, D + 1.65, 0.32), (0.0, 0.0, 21.65), mats["steel"], bevel=0.0, segs=0, uv_scale=0.15)
    add_rect_parapet("Podium_Parapet", W + 0.9, D + 0.9, 21.6, 22.9, wall_t=0.95, mat=mats["limestone_trim"], uv_scale=0.08)
    add_beveled_box("Podium_TerraceDeck", (W - 1.2, D - 1.2, 0.35), (0.0, 0.0, 21.8), mats["granite"], bevel=0.0, segs=0, uv_scale=0.08)

    # 4. Four Grand 3-Story Recessed Art Deco Entrance Arches & Stepped Bronze Marquee Canopies
    add_entrance_portal("Portal_East_5thAve", "X", 1.0, 0.0, W * 0.5, portal_w=16.0, portal_h=15.5, canopy_proj=3.8, mats=mats)
    add_entrance_portal("Portal_West", "X", -1.0, 0.0, -W * 0.5, portal_w=16.0, portal_h=15.5, canopy_proj=3.8, mats=mats)
    add_entrance_portal("Portal_South_33rd", "Y", -1.0, 0.0, -D * 0.5, portal_w=18.2, portal_h=15.2, canopy_proj=3.8, mats=mats)
    add_entrance_portal("Portal_North_34th", "Y", 1.0, 0.0, D * 0.5, portal_w=18.2, portal_h=15.2, canopy_proj=3.8, mats=mats)


def build_five_setback_tiers(mats: dict):
    """
    Iconic 5-tier Art Deco setbacks from Z = 22.0m to Z = 368.0m
    (plus Tier 5 = 86th-floor observatory Z = 368.0 .. 381.0m):
      Tier 1: Z=22..90m  (Sub-tier 1A Z=22..68m + Sub-tier 1B Z=68..90m)
      Tier 2: Z=90..295m (Main notched shaft with 55th-floor shoulder step at Z=232m)
      Tier 3: Z=295..320m
      Tier 4: Z=320..368m (Upper crown tower + corbeled 86th-floor brackets)
    """
    # --- TIER 1A (Z = 22.0 .. 68.0m) ---
    t1a_core = (38.0, 22.0, 22.0, 68.0)
    t1a_ew = (51.0, 16.0, 22.0, 68.0)
    t1a_ns = (17.0, 24.25, 22.0, 68.0)
    add_esb_articulated_block(
        "Tier1A_Core", width=76.0, depth=44.0, z0=22.0, z1=68.0, mats=mats,
        fin_spacing=6.8, fin_w=1.35, fin_proj=0.86, band_step=24.0, corner_pier_w=3.2,
        add_cornice=True, sibling_boxes=[t1a_ew, t1a_ns],
    )
    add_esb_articulated_block(
        "Tier1A_WingsEW", width=102.0, depth=32.0, z0=22.0, z1=68.0, mats=mats,
        fin_spacing=6.8, fin_w=1.28, fin_proj=0.80, band_step=99.0, corner_pier_w=2.8,
        add_cornice=True, sibling_boxes=[t1a_core],
    )
    add_esb_articulated_block(
        "Tier1A_PavilionNS", width=34.0, depth=48.5, z0=22.0, z1=68.0, mats=mats,
        fin_spacing=6.4, fin_w=1.26, fin_proj=0.80, band_step=99.0, corner_pier_w=2.6,
        add_cornice=True, sibling_boxes=[t1a_core],
    )

    # --- TIER 1B (Z = 68.0 .. 90.0m) ---
    t1b_core = (32.0, 20.0, 68.0, 90.0)
    t1b_ew = (41.0, 13.75, 68.0, 90.0)
    t1b_ns = (14.5, 21.75, 68.0, 90.0)
    add_esb_articulated_block(
        "Tier1B_Core", width=64.0, depth=40.0, z0=68.0, z1=90.0, mats=mats,
        fin_spacing=6.6, fin_w=1.28, fin_proj=0.82, band_step=99.0, corner_pier_w=2.9,
        add_cornice=True, add_uplight=True, sibling_boxes=[t1b_ew, t1b_ns],
    )
    add_esb_articulated_block(
        "Tier1B_WingsEW", width=82.0, depth=27.5, z0=68.0, z1=90.0, mats=mats,
        fin_spacing=6.6, fin_w=1.22, fin_proj=0.76, band_step=99.0, corner_pier_w=2.5,
        add_cornice=True, sibling_boxes=[t1b_core],
    )
    add_esb_articulated_block(
        "Tier1B_PavilionNS", width=29.0, depth=43.5, z0=68.0, z1=90.0, mats=mats,
        fin_spacing=6.2, fin_w=1.22, fin_proj=0.76, band_step=99.0, corner_pier_w=2.4,
        add_cornice=True, sibling_boxes=[t1b_core],
    )

    # --- TIER 2 (Z = 90.0 .. 295.0m): Iconic Soaring Main Notched Shaft ---
    t2_core = (26.0, 17.75, 90.0, 295.0)
    t2_ns = (12.75, 19.9, 90.0, 295.0)
    t2_ew_lo = (30.75, 11.75, 90.0, 232.0)
    t2_ew_hi = (28.25, 9.75, 232.0, 295.0)
    add_esb_articulated_block(
        "Tier2_MainCore", width=52.0, depth=35.5, z0=90.0, z1=295.0, mats=mats,
        fin_spacing=6.4, fin_w=1.35, fin_proj=0.88, band_step=34.0, corner_pier_w=3.0,
        add_cornice=True, add_uplight=True, sibling_boxes=[t2_ns, t2_ew_lo, t2_ew_hi],
    )
    add_esb_articulated_block(
        "Tier2_PavilionNS", width=25.5, depth=39.8, z0=90.0, z1=295.0, mats=mats,
        fin_spacing=6.0, fin_w=1.26, fin_proj=0.84, band_step=34.0, corner_pier_w=2.4,
        add_cornice=True, add_uplight=True, sibling_boxes=[t2_core],
    )
    add_esb_articulated_block(
        "Tier2_WingsEW_Lower", width=61.5, depth=23.5, z0=90.0, z1=232.0, mats=mats,
        fin_spacing=6.4, fin_w=1.24, fin_proj=0.82, band_step=999.0, corner_pier_w=2.5,
        add_cornice=True, sibling_boxes=[t2_core],
    )
    add_esb_articulated_block(
        "Tier2_WingsEW_Upper", width=56.5, depth=19.5, z0=232.0, z1=295.0, mats=mats,
        fin_spacing=6.2, fin_w=1.20, fin_proj=0.80, band_step=999.0, corner_pier_w=2.3,
        add_cornice=True, add_uplight=True, sibling_boxes=[t2_core],
    )

    bm_fin = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            _bm_add_box(bm_fin, 1.45, 1.45, 6.2, sx * 25.8, sy * 17.5, 297.2, bevel=0.10, bevel_segs=1)
    _bm_to_obj("Tier2_CornerFinials", bm_fin, mats["limestone_trim"], smooth=False, uv_scale=0.09)

    # --- TIER 3 (Z = 295.0 .. 320.0m) ---
    t3_core = (20.5, 14.5, 295.0, 320.0)
    t3_ew = (22.75, 8.5, 295.0, 320.0)
    t3_ns = (10.5, 16.4, 295.0, 320.0)
    add_esb_articulated_block(
        "Tier3_Core", width=41.0, depth=29.0, z0=295.0, z1=320.0, mats=mats,
        fin_spacing=5.4, fin_w=1.14, fin_proj=0.78, band_step=16.0, corner_pier_w=2.4,
        add_cornice=True, add_uplight=True, sibling_boxes=[t3_ew, t3_ns],
    )
    add_esb_articulated_block(
        "Tier3_WingsEW", width=45.5, depth=17.0, z0=295.0, z1=320.0, mats=mats,
        fin_spacing=5.2, fin_w=1.08, fin_proj=0.72, band_step=16.0, corner_pier_w=2.0,
        add_cornice=True, sibling_boxes=[t3_core],
    )
    add_esb_articulated_block(
        "Tier3_PavilionNS", width=21.0, depth=32.8, z0=295.0, z1=320.0, mats=mats,
        fin_spacing=5.2, fin_w=1.08, fin_proj=0.72, band_step=16.0, corner_pier_w=2.0,
        add_cornice=True, sibling_boxes=[t3_core],
    )

    # --- TIER 4 (Z = 320.0 .. 368.0m) ---
    t4_core = (15.25, 11.25, 320.0, 368.0)
    t4_ew = (17.0, 6.75, 320.0, 368.0)
    t4_ns = (8.25, 13.0, 320.0, 368.0)
    add_esb_articulated_block(
        "Tier4_Core", width=30.5, depth=22.5, z0=320.0, z1=368.0, mats=mats,
        fin_spacing=4.8, fin_w=1.04, fin_proj=0.74, band_step=18.0, corner_pier_w=2.2,
        add_cornice=False, sibling_boxes=[t4_ew, t4_ns],
    )
    add_esb_articulated_block(
        "Tier4_WingsEW", width=34.0, depth=13.5, z0=320.0, z1=368.0, mats=mats,
        fin_spacing=4.6, fin_w=0.96, fin_proj=0.68, band_step=18.0, corner_pier_w=1.8,
        add_cornice=False, sibling_boxes=[t4_core],
    )
    add_esb_articulated_block(
        "Tier4_PavilionNS", width=16.5, depth=26.0, z0=320.0, z1=368.0, mats=mats,
        fin_spacing=4.6, fin_w=0.96, fin_proj=0.68, band_step=18.0, corner_pier_w=1.8,
        add_cornice=False, sibling_boxes=[t4_core],
    )

    # Stepped Art Deco corner corbel brackets & stainless corner ribs below 86th-floor deck
    bm_corb = bmesh.new()
    bm_steel_fin = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            _bm_add_box(bm_corb, 2.3, 2.3, 3.4, sx * 15.4, sy * 11.4, 366.1, bevel=0.08, bevel_segs=1)
            _bm_add_box(bm_steel_fin, 0.45, 0.45, 22.0, sx * 15.8, sy * 11.7, 355.0)
    for i in (-3, -1, 1, 3):
        px = i * 4.2
        for sy in (-1.0, 1.0):
            _bm_add_box(bm_corb, 0.90, 1.35, 2.4, px, sy * 12.1, 366.4)
    for j in (-2, 0, 2):
        py = j * 4.2
        for sx in (-1.0, 1.0):
            _bm_add_box(bm_corb, 1.35, 0.90, 2.4, sx * 16.0, py, 366.4)
    _bm_to_obj("Tier4_CorbelBrackets", bm_corb, mats["limestone_trim"], smooth=False, uv_scale=0.09)
    _bm_to_obj("Tier4_CornerSteelRibs", bm_steel_fin, mats["steel"], smooth=False, uv_scale=0.14)


def build_86th_observatory(mats: dict):
    """
    Tier 5: 86th-Floor Wrap-Around Observation Deck Promenade & Pavilion (Z = 368.0 .. 381.0m).
    """
    deck_w, deck_d = 33.4, 25.4

    # 1. Cantilevered 86th-floor deck slab & stainless-steel perimeter trim
    add_beveled_box("Obs86_DeckFascia", (deck_w, deck_d, 1.45), (0.0, 0.0, 367.85), mats["limestone_trim"], bevel=0.14, segs=1, uv_scale=0.08)
    add_beveled_box("Obs86_DeckSteelTrim", (deck_w + 0.35, deck_d + 0.35, 0.36), (0.0, 0.0, 368.35), mats["steel"], bevel=0.0, segs=0, uv_scale=0.15)
    add_beveled_box("Obs86_PromenadeFloor", (deck_w - 1.2, deck_d - 1.2, 0.25), (0.0, 0.0, 368.50), mats["granite"], bevel=0.0, segs=0, uv_scale=0.10)

    # 2. Wrap-around Art Deco stone parapet wall (Z = 368.55 .. 370.05m)
    add_rect_parapet("Obs86_StoneParapet", deck_w - 0.1, deck_d - 0.1, 368.55, 370.05, wall_t=0.68, mat=mats["limestone_trim"], uv_scale=0.09)

    # 3. Sculpted Art Deco corner & mid-span parapet pylons + bronze observation balustrade railing
    bm_pyl = bmesh.new()
    bm_rail = bmesh.new()
    bm_st = bmesh.new()

    hx, hy = deck_w * 0.5 - 0.34, deck_d * 0.5 - 0.34
    pylon_coords = [
        (-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy),
        (0.0, -hy), (0.0, hy), (-hx, 0.0), (hx, 0.0),
    ]
    for px, py in pylon_coords:
        _bm_add_box(bm_pyl, 1.35, 1.35, 3.85, px, py, 370.45, bevel=0.08, bevel_segs=1)
        _bm_add_box(bm_st, 1.48, 1.48, 0.32, px, py, 372.42)

    for rz in (370.85, 371.65):
        _bm_add_box(bm_rail, deck_w - 0.6, 0.14, 0.12, 0.0, hy, rz)
        _bm_add_box(bm_rail, deck_w - 0.6, 0.14, 0.12, 0.0, -hy, rz)
        _bm_add_box(bm_rail, 0.14, deck_d - 0.6, 0.12, hx, 0.0, rz)
        _bm_add_box(bm_rail, 0.14, deck_d - 0.6, 0.12, -hx, 0.0, rz)

    # Vertical bronze observation balustrade pickets (smooth 4-sided posts -> only 8 verts each!)
    nx_bal = 12
    for i in range(1, nx_bal):
        px = -hx + (2.0 * hx) * (i / nx_bal)
        _bm_add_tube(bm_rail, (px, hy, 370.0), (px, hy, 371.65), 0.055, segments=4)
        _bm_add_tube(bm_rail, (px, -hy, 370.0), (px, -hy, 371.65), 0.055, segments=4)
    ny_bal = 8
    for j in range(1, ny_bal):
        py = -hy + (2.0 * hy) * (j / ny_bal)
        _bm_add_tube(bm_rail, (hx, py, 370.0), (hx, py, 371.65), 0.055, segments=4)
        _bm_add_tube(bm_rail, (-hx, py, 370.0), (-hx, py, 371.65), 0.055, segments=4)

    _bm_to_obj("Obs86_ParapetPylons", bm_pyl, mats["limestone_trim"], smooth=False, uv_scale=0.09)
    _bm_to_obj("Obs86_Balustrade", bm_rail, mats["bronze"], smooth=True, uv_scale=0.18)
    _bm_to_obj("Obs86_PylonCaps", bm_st, mats["steel"], smooth=False, uv_scale=0.16)

    # 4. Warm golden-white architectural uplighting bands (under cornice + inside promenade parapet)
    add_rect_parapet("Obs86_UnderGlowBand", deck_w - 1.4, deck_d - 1.4, 367.05, 367.45, wall_t=0.45, mat=mats["crown_glow"], uv_scale=0.2)
    add_rect_parapet("Obs86_PromenadeUplight", deck_w - 1.5, deck_d - 1.5, 369.05, 369.65, wall_t=0.38, mat=mats["crown_glow"], uv_scale=0.2)

    # 5. 86th-Floor Enclosed Glazed Observatory Pavilion (Z = 368.5 .. 377.0m)
    add_esb_articulated_block(
        "Obs86_Pavilion", width=23.4, depth=17.4, z0=368.5, z1=377.0, mats=mats,
        fin_spacing=4.2, fin_w=0.86, fin_proj=0.62, band_step=9.0, corner_pier_w=1.8,
        add_cornice=True, add_uplight=True,
    )
    add_beveled_box("Obs86_GalleryGlow", (23.75, 17.75, 1.35), (0.0, 0.0, 374.4), mats["crown_glow"], bevel=0.0, segs=0, uv_scale=0.18)

    # 6. Stepped Art Deco Upper Penthouse & Octagonal Transition Base (Z = 377.0 .. 381.0m)
    add_esb_articulated_block(
        "Obs86_UpperPenthouse", width=18.2, depth=14.6, z0=377.0, z1=380.2, mats=mats,
        fin_spacing=3.8, fin_w=0.78, fin_proj=0.52, band_step=6.0, corner_pier_w=1.6,
        add_cornice=True, add_uplight=True,
    )
    oct_pts = []
    r_oct = 8.4
    for i in range(8):
        ang = (i + 0.5) * (2.0 * math.pi / 8.0)
        oct_pts.append((math.cos(ang) * r_oct, math.sin(ang) * r_oct))
    add_extruded_polygon("Obs86_OctagonCollar", oct_pts, 379.5, 381.1, mats["limestone_trim"], bevel=0.10, uv_scale=0.09)


def build_102nd_drum_and_mooring_mast(mats: dict):
    """
    - 102nd-floor cylindrical glazed observatory drum (Z = 381.0 .. 389.0m, 32 segs)
    - Tapered cylindrical fluted steel & illuminated glass mooring mast (Z = 389.0 .. 406.0m, 32 segs)
    """
    # --- 102ND FLOOR OBSERVATORY DRUM (Z = 381.0 .. 389.0m, 32 segs) ---
    add_beveled_tapered_drum("Obs102_BaseCollar", 7.75, 7.25, 381.0, 382.2, mats["steel"], segments=32, bevel=0.0, smooth_all=True)
    add_ring_collar("Obs102_BaseUplight", 7.18, 7.62, 381.85, 382.35, mats["crown_glow"], segments=32, smooth_all=True, open_inner=True)

    add_beveled_tapered_drum("Obs102_LowerSkirt", 7.15, 6.95, 382.2, 384.2, mats["steel"], segments=32, bevel=0.0, smooth_all=True)

    # 360-degree recessed cylindrical panoramic glazed gallery (Z = 384.1 .. 387.6m, 32 segs)
    add_beveled_tapered_drum("Obs102_GlazedDrum", 6.64, 6.54, 384.1, 387.6, mats["windows"], segments=32, bevel=0.0, uv_scale=0.06)
    add_ring_collar("Obs102_GalleryGlowBot", 6.56, 6.76, 384.38, 384.72, mats["crown_glow"], segments=32, smooth_all=True, open_inner=True)
    add_ring_collar("Obs102_GalleryGlowTop", 6.48, 6.68, 386.95, 387.28, mats["crown_glow"], segments=32, smooth_all=True, open_inner=True)

    # Bronze horizontal window transom rings + 16 radial Art Deco stainless-steel vertical fins
    add_ring_collar("Obs102_SillRing", 6.45, 7.08, 384.05, 384.42, mats["bronze"], segments=32, smooth_all=True, open_inner=True)
    add_ring_collar("Obs102_MidTransom", 6.56, 6.86, 385.65, 385.90, mats["bronze"], segments=32, smooth_all=True, open_inner=True)
    add_ring_collar("Obs102_HeadRing", 6.42, 7.05, 387.22, 387.58, mats["bronze"], segments=32, smooth_all=True, open_inner=True)

    bm_fins = bmesh.new()
    for i in range(16):
        ang = 2.0 * math.pi * i / 16
        is_cardinal = (i % 4 == 0)
        fin_rad = 6.88 if not is_cardinal else 7.05
        fin_depth = 0.85 if not is_cardinal else 1.25
        fin_thick = 0.34 if not is_cardinal else 0.52
        m = (
            Matrix.Translation((math.cos(ang) * fin_rad, math.sin(ang) * fin_rad, 385.4))
            @ Matrix.Rotation(ang, 4, "Z")
            @ Matrix.Diagonal((fin_depth, fin_thick, 6.7, 1.0))
        )
        bmesh.ops.create_cube(bm_fins, size=1.0, matrix=m)
    _bm_to_obj("Obs102_RadialFins", bm_fins, mats["steel"], smooth=False, uv_scale=0.14)

    # 102nd-floor crown overhang cornice, catwalk railing & glowing ring (Z = 387.5 .. 389.0m)
    add_beveled_tapered_drum("Obs102_CrownCornice", 7.25, 6.75, 387.5, 389.0, mats["steel"], segments=32, bevel=0.0, smooth_all=True)
    add_ring_collar("Obs102_CrownGlowRing", 6.62, 6.95, 388.75, 389.18, mats["crown_glow"], segments=32, smooth_all=True, open_inner=True)
    add_ring_collar("Obs102_CatwalkRailTop", 6.92, 7.06, 389.75, 389.92, mats["bronze"], segments=32, smooth_all=True)
    add_ring_collar("Obs102_CatwalkRailMid", 6.92, 7.05, 389.28, 389.40, mats["bronze"], segments=32, smooth_all=True)
    bm_stanch = bmesh.new()
    for i in range(16):
        ang = 2.0 * math.pi * i / 16
        px, py = math.cos(ang) * 6.98, math.sin(ang) * 6.98
        _bm_add_tube(bm_stanch, (px, py, 388.85), (px, py, 389.90), 0.045, segments=4)
    _bm_to_obj("Obs102_CatwalkStanchions", bm_stanch, mats["bronze"], smooth_all=True, uv_scale=0.2)

    # --- TAPERED FLUTED STEEL/GLASS MOORING MAST (Z = 389.0 .. 406.0m, 32 segs) ---
    add_beveled_tapered_drum("Mast_GlazedDrum", 6.08, 3.55, 389.0, 403.8, mats["windows"], segments=32, bevel=0.0, uv_scale=0.065)

    bm_ribs = bmesh.new()
    bm_slits = bmesh.new()
    z_bot, z_top = 389.0, 404.1
    r_bot_core, r_top_core = 6.05, 3.52

    def _add_tapered_radial_panel(bm_target, ang, ri_b, ro_b, ri_t, ro_t, hw_b, hw_t, z0_p, z1_p):
        ca, sa = math.cos(ang), math.sin(ang)
        tx, ty = -sa, ca
        b0 = bm_target.verts.new((ca * ri_b - tx * hw_b, sa * ri_b - ty * hw_b, z0_p))
        b1 = bm_target.verts.new((ca * ro_b - tx * hw_b * 0.72, sa * ro_b - ty * hw_b * 0.72, z0_p))
        b2 = bm_target.verts.new((ca * ro_b + tx * hw_b * 0.72, sa * ro_b + ty * hw_b * 0.72, z0_p))
        b3 = bm_target.verts.new((ca * ri_b + tx * hw_b, sa * ri_b + ty * hw_b, z0_p))

        t0 = bm_target.verts.new((ca * ri_t - tx * hw_t, sa * ri_t - ty * hw_t, z1_p))
        t1 = bm_target.verts.new((ca * ro_t - tx * hw_t * 0.72, sa * ro_t - ty * hw_t * 0.72, z1_p))
        t2 = bm_target.verts.new((ca * ro_t + tx * hw_t * 0.72, sa * ro_t + ty * hw_t * 0.72, z1_p))
        t3 = bm_target.verts.new((ca * ri_t + tx * hw_t, sa * ri_t + ty * hw_t, z1_p))

        bm_target.faces.new([b1, b2, t2, t1])
        bm_target.faces.new([b0, b1, t1, t0])
        bm_target.faces.new([b2, b3, t3, t2])
        bm_target.faces.new([t0, t1, t2, t3])

    for i in range(16):
        ang = 2.0 * math.pi * i / 16
        is_cardinal = (i % 4 == 0)
        proj_bot = 0.92 if is_cardinal else 0.50
        proj_top = 0.62 if is_cardinal else 0.36
        half_w_bot = 0.34 if is_cardinal else 0.22
        half_w_top = 0.22 if is_cardinal else 0.15
        _add_tapered_radial_panel(
            bm_ribs, ang,
            r_bot_core - 0.15, r_bot_core + proj_bot,
            r_top_core - 0.12, r_top_core + proj_top,
            half_w_bot, half_w_top,
            z_bot, z_top,
        )
        ang_mid = ang + math.pi / 16.0
        _add_tapered_radial_panel(
            bm_slits, ang_mid,
            r_bot_core - 0.08, r_bot_core + 0.14,
            r_top_core - 0.06, r_top_core + 0.12,
            0.38, 0.22,
            z_bot + 0.4, z_top - 0.4,
        )
    _bm_to_obj("Mast_VerticalFlutedRibs", bm_ribs, mats["steel"], smooth=False, uv_scale=0.14)
    _bm_to_obj("Mast_IlluminatedPanels", bm_slits, mats["crown_glow"], smooth=False, uv_scale=0.12)

    # 5 Horizontal Flanged Stainless-Steel Mast Collar Rings (32 segs)
    for frac in (0.16, 0.37, 0.58, 0.79, 0.99):
        zm = z_bot + frac * (z_top - z_bot)
        rm = r_bot_core + frac * (r_top_core - r_bot_core)
        add_beveled_tapered_drum(
            f"Mast_FlangeRing_{int(frac * 100)}",
            rm + 0.56,
            rm + 0.52,
            zm - 0.34,
            zm + 0.34,
            mats["steel"],
            segments=32,
            bevel=0.0,
            smooth_all=True,
        )

    # Tiered Art Deco Domed Mooring Cap (Z = 403.8 .. 406.0m, 32 segs)
    add_beveled_tapered_drum("Mast_CapTier1", 4.05, 3.30, 403.8, 404.65, mats["steel"], segments=32, bevel=0.0, smooth_all=True)
    add_ring_collar("Mast_CapGlowRing", 3.15, 3.42, 404.60, 404.95, mats["crown_glow"], segments=32, smooth_all=True, open_inner=True)
    add_beveled_tapered_drum("Mast_CapTier2", 3.30, 2.35, 404.85, 405.55, mats["steel"], segments=32, bevel=0.0, smooth_all=True)
    add_beveled_tapered_drum("Mast_CapTier3", 2.35, 1.92, 405.50, 406.05, mats["steel"], segments=32, bevel=0.0, smooth_all=True)


def build_broadcast_antenna_spire(mats: dict):
    """
    Lattice Steel Broadcast Antenna Spire (Z = 406.0 .. 443.20m exact!):
    - Transmitter base collar, circular catwalk & microwave dishes (Z=406.0..408.8m)
    - 7-bay tapered 4-sided open-lattice steel truss tower with corner chords,
      horizontal girts, full diagonal X-bracing & central coaxial core (Z=408.8..427.0m)
    - Two broadcast service ring platforms (Z=416.6m, Z=427.0m) with dipole arrays
      & secondary red aviation warning lights
    - Upper cylindrical broadcast mast with 5 tiered FM/VHF radiator bays (Z=427.0..438.8m)
    - Stepped lightning-rod needle & glowing red aviation obstruction beacon dome
      whose apex reaches EXACT Z = 443.20m!
    """
    # 1. Transmitter base collar & catwalk gallery (Z = 406.0 .. 408.8m)
    add_beveled_tapered_drum("Spire_BaseCollar", 1.92, 1.62, 406.0, 408.8, mats["steel"], segments=24, bevel=0.0, smooth_all=True)
    add_ring_collar("Spire_BaseCatwalk", 1.65, 2.52, 407.45, 407.72, mats["steel"], segments=24, smooth_all=True)
    add_ring_collar("Spire_BaseRail", 2.40, 2.50, 408.55, 408.68, mats["bronze"], segments=24, smooth_all=True)

    bm_base_det = bmesh.new()
    for i in range(12):
        ang = 2.0 * math.pi * i / 12
        px, py = math.cos(ang) * 2.44, math.sin(ang) * 2.44
        _bm_add_tube(bm_base_det, (px, py, 407.65), (px, py, 408.65), 0.035, segments=4)
    for i in range(4):
        ang = i * math.pi * 0.5 + math.pi * 0.25
        p0 = (math.cos(ang) * 1.75, math.sin(ang) * 1.75, 408.15)
        p1 = (math.cos(ang) * 2.38, math.sin(ang) * 2.38, 408.15)
        _bm_add_tube(bm_base_det, p0, p1, 0.36, 0.38, segments=12, cap_ends=True)
    _bm_to_obj("Spire_BaseDetails", bm_base_det, mats["steel"], smooth_all=True, uv_scale=0.22)

    # 2. Tapered 4-Sided Open-Lattice Steel Truss Tower (Z = 408.8 .. 427.0m)
    z_truss0, z_truss1 = 408.8, 427.0
    hw0, hw1 = 1.42, 0.72
    n_bays = 7
    bm_truss = bmesh.new()

    def _bay_corners(t: float):
        z = z_truss0 + t * (z_truss1 - z_truss0)
        hw = hw0 + t * (hw1 - hw0)
        return [
            Vector((-hw, -hw, z)),
            Vector((hw, -hw, z)),
            Vector((hw, hw, z)),
            Vector((-hw, hw, z)),
        ]

    c_bot = _bay_corners(0.0)
    c_top = _bay_corners(1.0)
    for k in range(4):
        _bm_add_tube(bm_truss, c_bot[k], c_top[k], 0.125, 0.095, segments=6)

    for b in range(n_bays):
        t0 = b / n_bays
        t1 = (b + 1) / n_bays
        p0s = _bay_corners(t0)
        p1s = _bay_corners(t1)
        for k in range(4):
            kn = (k + 1) % 4
            _bm_add_tube(bm_truss, p1s[k], p1s[kn], 0.072, segments=4)
            _bm_add_tube(bm_truss, p0s[k], p1s[kn], 0.052, segments=4)
            _bm_add_tube(bm_truss, p0s[kn], p1s[k], 0.052, segments=4)
        if b % 2 == 1:
            _bm_add_tube(bm_truss, p1s[0], p1s[2], 0.048, segments=4)
            _bm_add_tube(bm_truss, p1s[1], p1s[3], 0.048, segments=4)

    _bm_to_obj("Spire_LatticeTruss", bm_truss, mats["steel"], smooth_all=True, uv_scale=0.25, cylindrical_uv=True)

    add_beveled_tapered_drum("Spire_CentralConduit", 0.42, 0.28, 408.6, 427.1, mats["steel"], segments=24, bevel=0.0, smooth_all=True)

    # Broadcast service ring platforms (Z = 416.6m & Z = 427.0m)
    add_ring_collar("Spire_MidRingDeck", 0.95, 1.92, 416.45, 416.75, mats["steel"], segments=24, smooth_all=True)
    add_ring_collar("Spire_MidRingRail", 1.82, 1.90, 417.45, 417.56, mats["bronze"], segments=24, smooth_all=True)
    add_ring_collar("Spire_TopRingDeck", 0.45, 1.48, 426.85, 427.20, mats["steel"], segments=24, smooth_all=True)
    add_ring_collar("Spire_TopRingRail", 1.38, 1.46, 427.85, 427.96, mats["bronze"], segments=24, smooth_all=True)

    # 4 Secondary Red Aviation Obstruction Lights around the Z = 427.0m Broadcast Collar
    bm_sec_red = bmesh.new()
    for i in range(4):
        ang = i * math.pi * 0.5
        m = Matrix.Translation((math.cos(ang) * 1.42, math.sin(ang) * 1.42, 428.08))
        bmesh.ops.create_uvsphere(bm_sec_red, u_segments=12, v_segments=6, radius=0.16, matrix=m)
    _bm_to_obj("Spire_MidAviationBeacons", bm_sec_red, mats["aviation_red"], smooth_all=True, uv_scale=0.5, cylindrical_uv=True)

    # 3. Upper Cylindrical Broadcast Mast & 5 Tiered VHF/FM Dipole Bays (Z = 427.0 .. 438.8m)
    add_beveled_tapered_drum("Spire_UpperMast", 0.48, 0.22, 427.0, 438.8, mats["steel"], segments=24, bevel=0.0, smooth_all=True)
    bm_dipoles = bmesh.new()
    for idx, zb in enumerate((428.8, 431.2, 433.6, 436.0, 438.4)):
        r_bay = 0.88 - idx * 0.09
        bmesh.ops.create_cone(
            bm_dipoles, cap_ends=True, cap_tris=False, segments=24,
            radius1=r_bay, radius2=r_bay * 0.94, depth=0.22,
            matrix=Matrix.Translation((0.0, 0.0, zb)),
        )
        for k in range(4):
            ang = k * math.pi * 0.5 + (idx % 2) * math.pi * 0.25
            px, py = math.cos(ang) * (r_bay - 0.06), math.sin(ang) * (r_bay - 0.06)
            _bm_add_tube(bm_dipoles, (px, py, zb - 0.85), (px, py, zb + 0.85), 0.042, segments=4)
    _bm_to_obj("Spire_DipoleArrays", bm_dipoles, mats["steel"], smooth_all=True, uv_scale=0.30, cylindrical_uv=True)

    # 4. Lightning Rod Finial (Z = 438.8 .. 442.72m) & Glowing Red Aviation Beacon (EXACT Apex Z = 443.20m)
    add_beveled_tapered_drum("Spire_LightningRod", 0.22, 0.085, 438.8, 442.75, mats["steel"], segments=24, bevel=0.0, smooth_all=True)
    add_beveled_tapered_drum("Spire_BeaconBase", 0.28, 0.24, 442.58, 442.78, mats["steel"], segments=24, bevel=0.0, smooth_all=True)

    bm_beacon = bmesh.new()
    beacon_r = 0.26
    beacon_cz = TOTAL_HEIGHT - beacon_r
    bmesh.ops.create_uvsphere(
        bm_beacon,
        u_segments=24,
        v_segments=12,
        radius=beacon_r,
        matrix=Matrix.Translation((0.0, 0.0, beacon_cz)),
    )
    _bm_to_obj("Spire_AviationBeaconApex", bm_beacon, mats["aviation_red"], smooth_all=True, uv_scale=0.5, cylindrical_uv=True)


# ---------------------------------------------------------------------------
# Material Merging, Verification & Optional Close-Up QA Shots
# ---------------------------------------------------------------------------

def merge_meshes_by_material():
    """
    Merge all scene meshes sharing the same material into one clean object per material
    (preserving world-space geometry, UVs, and per-face smooth/flat shading).
    Reduces draw calls to 8 and keeps the GLB ultra-lean!
    """
    bpy.context.view_layer.update()
    scene = bpy.context.scene
    groups = {}
    mesh_objs = [o for o in list(scene.objects) if o.type == "MESH"]
    for obj in mesh_objs:
        mat = obj.data.materials[0] if obj.data.materials else None
        key = mat.name if mat else "Untextured"
        groups.setdefault(key, (mat, []))[1].append(obj)

    for mat_name, (mat, objs) in groups.items():
        bm_out = bmesh.new()
        uv_out = bm_out.loops.layers.uv.new("UVMap")
        for obj in objs:
            bm_in = bmesh.new()
            bm_in.from_mesh(obj.data)
            bmesh.ops.transform(bm_in, matrix=obj.matrix_world, verts=bm_in.verts)
            uv_in = bm_in.loops.layers.uv.active
            v_map = {v.index: bm_out.verts.new(v.co) for v in bm_in.verts}
            for f in bm_in.faces:
                try:
                    nf = bm_out.faces.new([v_map[v.index] for v in f.verts])
                    nf.smooth = f.smooth
                    if uv_in is not None:
                        for li, lo in zip(f.loops, nf.loops):
                            lo[uv_out].uv = li[uv_in].uv.copy()
                except ValueError:
                    pass
            bm_in.free()

        me = bpy.data.meshes.new(f"EmpireState_{mat_name}")
        bm_out.to_mesh(me)
        bm_out.free()
        merged_obj = bpy.data.objects.new(f"EmpireState_{mat_name}", me)
        scene.collection.objects.link(merged_obj)
        if mat is not None:
            merged_obj.data.materials.append(mat)
        me.update()

    for obj in mesh_objs:
        old_me = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        if old_me.users == 0:
            bpy.data.meshes.remove(old_me)
    bpy.context.view_layer.update()


def verify_bounds():
    bpy.context.view_layer.update()
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    tri_count = 0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        for p in obj.data.polygons:
            tri_count += max(1, len(p.vertices) - 2)
        for v in obj.data.vertices:
            wc = obj.matrix_world @ v.co
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)

    ext = max_v - min_v
    print(
        f"[BOUNDS] X: {min_v.x:.2f}..{max_v.x:.2f} ({ext.x:.2f}m) | "
        f"Y: {min_v.y:.2f}..{max_v.y:.2f} ({ext.y:.2f}m) | "
        f"Z: {min_v.z:.3f}..{max_v.z:.3f} ({ext.z:.3f}m) | "
        f"Tris: {tri_count:,}"
    )
    assert abs(min_v.z - 0.0) < 0.02, f"Expected base at Z=0.0, got {min_v.z:.4f}"
    assert abs(max_v.z - TOTAL_HEIGHT) < 0.02, f"Expected apex at Z={TOTAL_HEIGHT}, got {max_v.z:.4f}"


def render_optional_closeups(debug_dir: str):
    """Render close-up shots of the crown/spire, podium, and full silhouette when ESB_DEBUG_DIR is set."""
    os.makedirs(debug_dir, exist_ok=True)
    scene = bpy.context.scene
    cam = scene.camera
    if not cam:
        return
    shots = [
        ("empire_state_crown_v3.png", Vector((74.0, -82.0, 412.0)), Vector((0.0, 0.0, 400.0)), 38.0),
        ("empire_state_podium_v3.png", Vector((90.0, -80.0, 28.0)), Vector((12.0, -6.0, 13.0)), 38.0),
        ("empire_state_full_v3.png", Vector((360.0, -440.0, 210.0)), Vector((0.0, 0.0, 215.0)), 32.0),
    ]
    for fname, loc, target, lens in shots:
        cam.data.lens = lens
        cam.location = loc
        cam.rotation_euler = (target - loc).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(debug_dir, fname)
        bpy.ops.render.render(write_still=True)


def main():
    clear_scene()

    # 8 True Baked PBR Materials (hero textures at 256px, secondary trim/emissives at 128/64px)
    mats = {
        "limestone": make_pbr_material(
            "ESB_Limestone",
            pattern="limestone",
            base_rgb=(0.80, 0.77, 0.71),
            roughness=0.60,
            metallic=0.02,
            tex_size=256,
        ),
        "limestone_trim": make_pbr_material(
            "ESB_LimestoneTrim",
            pattern="limestone",
            base_rgb=(0.86, 0.83, 0.77),
            roughness=0.52,
            metallic=0.03,
            tex_size=128,
        ),
        "granite": make_pbr_material(
            "ESB_Granite",
            pattern="granite",
            base_rgb=(0.24, 0.23, 0.22),
            roughness=0.36,
            metallic=0.08,
            tex_size=128,
        ),
        "steel": make_pbr_material(
            "ESB_ArtDecoSteel",
            pattern="art_deco_steel",
            base_rgb=(0.84, 0.85, 0.88),
            roughness=0.28,
            metallic=0.80,
            tex_size=128,
        ),
        "bronze": make_pbr_material(
            "ESB_Bronze",
            pattern="dark_steel",
            base_rgb=(0.45, 0.33, 0.18),
            roughness=0.30,
            metallic=0.85,
            tex_size=128,
        ),
        "windows": make_pbr_material(
            "ESB_Windows",
            pattern="curtain_glass",
            base_rgb=(0.13, 0.19, 0.27),
            accent_rgb=(0.38, 0.42, 0.47),
            roughness=0.12,
            metallic=0.26,
            emissive_rgb=(1.0, 0.88, 0.64),
            emissive_strength=1.45,
            tex_size=256,
        ),
        "crown_glow": make_pbr_material(
            "ESB_CrownGlow",
            pattern="gold_flame",
            base_rgb=(1.0, 0.95, 0.82),
            roughness=0.20,
            metallic=0.05,
            emissive_rgb=(1.0, 0.91, 0.70),
            emissive_strength=3.6,
            tex_size=64,
        ),
        "aviation_red": make_pbr_material(
            "ESB_AviationRed",
            pattern="gold_flame",
            base_rgb=(0.98, 0.10, 0.08),
            roughness=0.15,
            metallic=0.05,
            emissive_rgb=(1.0, 0.06, 0.04),
            emissive_strength=7.0,
            tex_size=64,
        ),
    }

    build_podium(mats)
    build_five_setback_tiers(mats)
    build_86th_observatory(mats)
    build_102nd_drum_and_mooring_mast(mats)
    build_broadcast_antenna_spire(mats)

    merge_meshes_by_material()
    verify_bounds()

    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)

    debug_dir = os.environ.get("ESB_DEBUG_DIR")
    if debug_dir:
        render_optional_closeups(debug_dir)


if __name__ == "__main__":
    main()
