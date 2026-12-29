"""
Film-Reference 1:1 Architectural Asset Builder: The Chrysler Building (New York, 1930)
Exact 1:1 meter dimensions: Base Z = 0.0m, Exact Spire Tip Z = 318.90m.
Output GLB: C:\\Users\\roese\\Documents\\Modding\\super-hero-new-york\\public\\assets\\landmarks\\chrysler_building.glb
Preview PNG: C:\\Users\\roese\\Documents\\Modding\\super-hero-new-york\\blender_assets\\renders\\chrysler_building.png
"""
import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
from mathutils import Vector, Matrix, Euler
from _common import clear_scene, make_pbr_material, join_by_material_or_export

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\chrysler_building.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\chrysler_building.png"

EXACT_HEIGHT = 318.9


# ==============================================================================
# Ultra-Lean Architectural BMesh Utilities (Batched by Material for < 1.5 MB GLB)
# ==============================================================================

def _merge_bmesh(dst: bmesh.types.BMesh, src: bmesh.types.BMesh):
    """Fast copy of geometry + face smooth flags from src BMesh into dst BMesh."""
    src.verts.ensure_lookup_table()
    vmap = [dst.verts.new(v.co) for v in src.verts]
    for f in src.faces:
        try:
            nf = dst.faces.new([vmap[v.index] for v in f.verts])
            nf.smooth = f.smooth
        except ValueError:
            pass


def bm_add_box(bm, size, center, rot_euler=(0.0, 0.0, 0.0), bevel=0.0, bevel_segs=1):
    """Add an architectural box (optionally chamfered/beveled) directly into a shared BMesh."""
    sx, sy, sz = size
    if sx <= 1e-4 or sy <= 1e-4 or sz <= 1e-4:
        return
    sub = bmesh.new()
    bmesh.ops.create_cube(sub, size=1.0)
    bmesh.ops.scale(sub, vec=Vector((sx, sy, sz)), verts=sub.verts)
    if bevel > 1e-4:
        off = min(bevel, min(sx, sy, sz) * 0.28)
        bmesh.ops.bevel(
            sub,
            geom=list(sub.edges),
            offset=off,
            segments=bevel_segs,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    xform = Matrix.Translation(Vector(center)) @ rot_m
    bmesh.ops.transform(sub, matrix=xform, verts=sub.verts)
    _merge_bmesh(bm, sub)
    sub.free()


def bm_add_band(bm, w, d, h, z_center, center_xy=(0.0, 0.0)):
    """Add a 4-sided horizontal architectural belt/spandrel band (omits hidden top/bottom caps)."""
    cx, cy = center_xy
    hw, hd, hh = w * 0.5, d * 0.5, h * 0.5
    z0, z1 = z_center - hh, z_center + hh
    pts = [(cx - hw, cy - hd), (cx + hw, cy - hd), (cx + hw, cy + hd), (cx - hw, cy + hd)]
    vb = [bm.verts.new((x, y, z0)) for x, y in pts]
    vt = [bm.verts.new((x, y, z1)) for x, y in pts]
    for i in range(4):
        ni = (i + 1) % 4
        bm.faces.new([vb[i], vb[ni], vt[ni], vt[i]])


def bm_add_wall_pier(bm, w, proj, h, center, yaw=0.0):
    """
    Add a 3-sided projecting vertical facade pier (front + left/right cheeks, no hidden back/end caps!).
    Local frame: +X width, -Y outward projection from wall, +Z height.
    """
    hw = w * 0.5
    hh = h * 0.5
    xform = Matrix.Translation(Vector(center)) @ Matrix.Rotation(yaw, 4, "Z")
    cols = [(-hw, 0.0), (-hw, -proj), (hw, -proj), (hw, 0.0)]
    vb = [bm.verts.new(xform @ Vector((x, y, -hh))) for x, y in cols]
    vt = [bm.verts.new(xform @ Vector((x, y, hh))) for x, y in cols]
    bm.faces.new([vb[0], vb[1], vt[1], vt[0]])
    bm.faces.new([vb[1], vb[2], vt[2], vt[1]])
    bm.faces.new([vb[2], vb[3], vt[3], vt[2]])


def bm_add_cylinder(bm, r1, r2, depth, center, segments=24, rot_euler=(0.0, 0.0, 0.0), smooth=True, cap_bottom=True):
    """Add a smooth cylinder or tapered frustum (>=24 segments) into a shared BMesh."""
    sub = bmesh.new()
    bmesh.ops.create_cone(
        sub,
        cap_ends=True,
        cap_tris=False,
        segments=max(24, segments),
        radius1=r1,
        radius2=r2,
        depth=depth,
    )
    if not cap_bottom:
        for f in list(sub.faces):
            if f.normal.z < -0.95:
                sub.faces.remove(f)
    if smooth:
        for f in sub.faces:
            f.smooth = True
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    xform = Matrix.Translation(Vector(center)) @ rot_m
    bmesh.ops.transform(sub, matrix=xform, verts=sub.verts)
    _merge_bmesh(bm, sub)
    sub.free()


def bm_add_loft(bm, rings, cap_start=True, cap_end=True, smooth=True, xform=None):
    """Loft a closed tube through a list of vertex rings (each ring same length >= 3)."""
    sub = bmesh.new()
    bm_rings = [[sub.verts.new(Vector(p)) for p in ring] for ring in rings]
    n_seg = len(bm_rings[0])
    for r in range(len(bm_rings) - 1):
        r0 = bm_rings[r]
        r1 = bm_rings[r + 1]
        for s in range(n_seg):
            sn = (s + 1) % n_seg
            f = sub.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.smooth = smooth
    if cap_start:
        f = sub.faces.new(list(reversed(bm_rings[0])))
        f.smooth = False
    if cap_end:
        f = sub.faces.new(bm_rings[-1])
        f.smooth = False
    bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
    if xform is not None:
        bmesh.ops.transform(sub, matrix=xform, verts=sub.verts)
    _merge_bmesh(bm, sub)
    sub.free()


def bm_add_wedge_chevron(bm, base_l, base_r, apex, depth_vec):
    """3-face outward projecting triangular chevron plaque (omits hidden back face buried in wall)."""
    v0 = bm.verts.new(base_l)
    v1 = bm.verts.new(base_r)
    v2 = bm.verts.new(apex)
    b0 = bm.verts.new(base_l + depth_vec)
    b1 = bm.verts.new(base_r + depth_vec)
    b2 = bm.verts.new(apex + depth_vec)
    bm.faces.new([v0, v1, v2])
    bm.faces.new([b0, b1, v1, v0])
    bm.faces.new([b1, b2, v2, v1])
    bm.faces.new([b2, b0, v0, v2])


def create_mesh_object(name, bm, mat, uv_scale=0.10, split_sharp_deg=50.0, custom_uv_fn=None):
    """
    Finalize a batched BMesh into a Blender Mesh Object with clean outward normals,
    sharp-edge splitting for smooth curved reflections + crisp corners (Blender 5.3),
    and 1:1 world-aligned UVs.
    """
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    if split_sharp_deg is not None:
        rad = math.radians(split_sharp_deg)
        sharp_edges = []
        for e in bm.edges:
            if len(e.link_faces) == 2:
                f0, f1 = e.link_faces[0], e.link_faces[1]
                if (f0.smooth or f1.smooth) and e.calc_face_angle(0.0) > rad:
                    sharp_edges.append(e)
        if sharp_edges:
            bmesh.ops.split_edges(bm, edges=sharp_edges)

    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()

    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_data = me.uv_layers.active.data
    verts = me.vertices

    if custom_uv_fn is not None:
        custom_uv_fn(me, uv_data, verts)
    else:
        for poly in me.polygons:
            n = poly.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for li in poly.loop_indices:
                co = verts[me.loops[li].vertex_index].co
                if az >= ax and az >= ay:
                    uv_data[li].uv = (co.x * uv_scale, co.y * uv_scale)
                elif ax >= ay:
                    uv_data[li].uv = (co.y * uv_scale, co.z * uv_scale)
                else:
                    uv_data[li].uv = (co.x * uv_scale, co.z * uv_scale)

    me.materials.append(mat)
    me.update()

    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    return obj


# ==============================================================================
# Helper: Architectural Cornice & Pier/Spandrel Facade Grid
# ==============================================================================

def add_stepped_cornice(bm_white, bm_dark, bm_steel, w, d, z_top, height=1.8, overhang=0.65, hero_bevel=False):
    """Multi-layered Art Deco stepped setback cornice with dark frieze, white masonry ledge & steel coping."""
    bm_add_band(bm_dark, w + overhang * 0.4, d + overhang * 0.4, height * 0.36, z_top - height * 0.82)
    bm_add_box(bm_white, (w + overhang * 1.4, d + overhang * 1.4, height * 0.40), (0, 0, z_top - height * 0.44),
               bevel=0.10 if hero_bevel else 0.0, bevel_segs=1)
    bm_add_box(bm_white, (w + overhang * 1.8, d + overhang * 1.8, height * 0.24), (0, 0, z_top - height * 0.14), bevel=0.0)
    bm_add_band(bm_steel, w + overhang * 1.95, d + overhang * 1.95, 0.20, z_top + 0.04)


def add_facade_pier_grid(bm_brick, bm_dark, bm_glass, w, d, z0, z1, bay_w=5.2, floor_h=3.8, pier_w=1.55, pier_proj=0.58):
    """
    Populate all 4 facades of a rectangular tier with real 3D recessed office glass,
    projecting 3-sided white-brick vertical piers, and dark-grey spandrel bands.
    """
    h = z1 - z0
    cz = (z0 + z1) * 0.5
    bm_add_box(bm_glass, (w - 0.60, d - 0.60, h - 0.2), (0, 0, cz), bevel=0.0)

    for sx in (-1, 1):
        for sy in (-1, 1):
            bm_add_box(bm_brick, (pier_w * 1.35, pier_w * 1.35, h),
                       (sx * (w * 0.5 - pier_w * 0.52), sy * (d * 0.5 - pier_w * 0.52), cz), bevel=0.0)

    nx = max(3, int(round(w / bay_w)))
    for i in range(1, nx):
        px = -w * 0.5 + (i / nx) * w
        bm_add_wall_pier(bm_brick, pier_w, pier_proj, h, (px, -d * 0.5 + 0.30, cz), yaw=0.0)
        bm_add_wall_pier(bm_brick, pier_w, pier_proj, h, (px,  d * 0.5 - 0.30, cz), yaw=math.pi)

    ny = max(3, int(round(d / bay_w)))
    for j in range(1, ny):
        py = -d * 0.5 + (j / ny) * d
        bm_add_wall_pier(bm_brick, pier_w, pier_proj, h, ( w * 0.5 - 0.30, py, cz), yaw=math.pi * 0.5)
        bm_add_wall_pier(bm_brick, pier_w, pier_proj, h, (-w * 0.5 + 0.30, py, cz), yaw=-math.pi * 0.5)

    n_floors = max(1, int(round(h / floor_h)))
    for f in range(1, n_floors):
        fz = z0 + (f / n_floors) * h
        bm_add_band(bm_dark, w - 0.20, d - 0.20, 1.05, fz)


# ==============================================================================
# Section 1: Ground-Level Shubert Black Granite Base & Art Deco Portals (Z=0..12m)
# ==============================================================================

def build_street_base_and_portals(bm_granite, bm_white, bm_steel, bm_glass, bm_glow):
    """62m x 52m Art Deco Shubert black granite plinth with monumental stepped Nirosta steel portals."""
    W, D = 62.0, 52.0
    bm_add_box(bm_granite, (W + 0.9, D + 0.9, 1.4), (0, 0, 0.7), bevel=0.14, bevel_segs=2)
    bm_add_box(bm_glass, (W - 1.2, D - 1.2, 9.8), (0, 0, 6.2), bevel=0.0)
    bm_add_box(bm_granite, (W + 0.2, D + 0.2, 2.2), (0, 0, 10.9), bevel=0.0)

    for sx in (-1, 1):
        for sy in (-1, 1):
            bm_add_box(bm_granite, (2.6, 2.6, 10.6), (sx * (W * 0.5 - 1.15), sy * (D * 0.5 - 1.15), 6.5), bevel=0.08, bevel_segs=1)

    nx = 10
    for i in range(1, nx):
        px = -W * 0.5 + (i / nx) * W
        if abs(px) < 6.8:
            continue
        bm_add_wall_pier(bm_granite, 1.65, 1.15, 10.6, (px, -D * 0.5 + 0.55, 6.5), yaw=0.0)
        bm_add_wall_pier(bm_granite, 1.65, 1.15, 10.6, (px,  D * 0.5 - 0.55, 6.5), yaw=math.pi)
    for sx in (-1, 1):
        bm_add_box(bm_steel, (21.0, 0.45, 0.34), (sx * 19.2, -D * 0.5 + 0.42, 5.4), bevel=0.0)
        bm_add_box(bm_steel, (21.0, 0.45, 0.34), (sx * 19.2,  D * 0.5 - 0.42, 5.4), bevel=0.0)

    ny = 8
    for j in range(1, ny):
        py = -D * 0.5 + (j / ny) * D
        if abs(py) < 6.2:
            continue
        bm_add_wall_pier(bm_granite, 1.65, 1.15, 10.6, ( W * 0.5 - 0.55, py, 6.5), yaw=math.pi * 0.5)
        bm_add_wall_pier(bm_granite, 1.65, 1.15, 10.6, (-W * 0.5 + 0.55, py, 6.5), yaw=-math.pi * 0.5)
    for sy in (-1, 1):
        bm_add_box(bm_steel, (0.45, 16.8, 0.34), ( W * 0.5 - 0.42, sy * 16.0, 5.4), bevel=0.0)
        bm_add_box(bm_steel, (0.45, 16.8, 0.34), (-W * 0.5 + 0.42, sy * 16.0, 5.4), bevel=0.0)

    # 4 Monumental 3-Story Stepped Art Deco Nirosta Stainless-Steel Entrance Portals
    portal_specs = [
        ((0.0, -D * 0.5, 0.0), 0.0, 12.6, 12.4),
        ((0.0, D * 0.5, 0.0), math.pi, 12.6, 12.4),
        ((-W * 0.5, 0.0, 0.0), -math.pi * 0.5, 11.4, 12.0),
        ((W * 0.5, 0.0, 0.0), math.pi * 0.5, 11.4, 12.0),
    ]
    for pos, yaw, pw, ph in portal_specs:
        xform = Matrix.Translation(Vector(pos)) @ Matrix.Rotation(yaw, 4, "Z")

        def _place_box(bm_target, size, local_c):
            sub = bmesh.new()
            bmesh.ops.create_cube(sub, size=1.0)
            bmesh.ops.scale(sub, vec=Vector(size), verts=sub.verts)
            bmesh.ops.transform(sub, matrix=xform @ Matrix.Translation(Vector(local_c)), verts=sub.verts)
            _merge_bmesh(bm_target, sub)
            sub.free()

        # 3 Bold nested stepped Nirosta portal frames stepping gracefully inward
        for step in range(3):
            sw = pw - step * 1.90
            sh = ph - step * 0.95
            sy_off = -0.35 + step * 0.34
            jamb_w = 0.92
            p_l = xform @ Vector((-sw * 0.5 + jamb_w * 0.5, sy_off + 0.32, sh * 0.5))
            p_r = xform @ Vector(( sw * 0.5 - jamb_w * 0.5, sy_off + 0.32, sh * 0.5))
            bm_add_wall_pier(bm_steel, jamb_w, 0.64, sh, p_l, yaw=yaw)
            bm_add_wall_pier(bm_steel, jamb_w, 0.64, sh, p_r, yaw=yaw)
            _place_box(bm_steel, (sw, 0.64, 0.88), (0.0, sy_off, sh - 0.42))

        # Glowing Art Deco sunburst lobby fanlight glass + true rising-sun radiating mullions!
        _place_box(bm_glow, (pw - 5.4, 0.22, 4.4), (0.0, 0.55, 7.6))
        for ang_deg in (-54, -27, 0, 27, 54):
            ang = math.radians(ang_deg)
            rad_l = 4.1
            m = (
                xform
                @ Matrix.Translation(Vector((math.sin(ang) * rad_l * 0.5, 0.42, 5.45 + math.cos(ang) * rad_l * 0.5)))
                @ Matrix.Rotation(ang, 4, "Y")
            )
            # Clean 3-sided ray bar (no hidden back!)
            sub = bmesh.new()
            hw, hh = 0.08, rad_l * 0.5
            cols = [(-hw, 0.0), (-hw, -0.18), (hw, -0.18), (hw, 0.0)]
            vb = [sub.verts.new((x, y, -hh)) for x, y in cols]
            vt = [sub.verts.new((x, y, hh)) for x, y in cols]
            sub.faces.new([vb[0], vb[1], vt[1], vt[0]])
            sub.faces.new([vb[1], vb[2], vt[2], vt[1]])
            sub.faces.new([vb[2], vb[3], vt[3], vt[2]])
            bmesh.ops.transform(sub, matrix=m, verts=sub.verts)
            _merge_bmesh(bm_steel, sub)
            sub.free()

        _place_box(bm_steel, (pw - 2.6, 2.2, 0.48), (0.0, -1.15, 4.75))
        _place_box(bm_glow, (pw - 3.6, 1.5, 0.12), (0.0, -1.05, 4.48))

    add_stepped_cornice(bm_white, bm_granite, bm_steel, W, D, z_top=13.2, height=1.5, overhang=0.65, hero_bevel=True)


# ==============================================================================
# Section 2: Stepped Art Deco Podium (Z=13.2..38m) & Setbacks (Z=38..110m)
# ==============================================================================

def add_art_deco_urn_finial(bm_white, bm_steel, pos, scale=1.0):
    """Sculpted 24-segment Art Deco corner urn / pineapple finial for the 24th-floor setback corners."""
    x, y, z = pos
    bm_add_box(bm_white, (2.2 * scale, 2.2 * scale, 1.4 * scale), (x, y, z + 0.7 * scale), bevel=0.0)
    urn_rings = []
    for dz, rad in [(1.35, 0.96), (2.15, 0.64), (2.95, 1.06), (3.75, 0.98)]:
        urn_rings.append([
            (x + math.cos(2 * math.pi * i / 24) * rad * scale,
             y + math.sin(2 * math.pi * i / 24) * rad * scale,
             z + dz * scale)
            for i in range(24)
        ])
    bm_add_loft(bm_white, urn_rings, cap_start=False, cap_end=False, smooth=True)
    cap_rings = []
    for dz, rad in [(3.72, 1.02), (4.70, 0.46), (5.85, 0.02)]:
        cap_rings.append([
            (x + math.cos(2 * math.pi * i / 24) * rad * scale,
             y + math.sin(2 * math.pi * i / 24) * rad * scale,
             z + dz * scale)
            for i in range(24)
        ])
    bm_add_loft(bm_steel, cap_rings, cap_start=False, cap_end=True, smooth=True)


def add_winged_radiator_cap(bm_steel, pos, yaw, scale=1.0):
    """Iconic 31st-floor 1929 Chrysler Winged Radiator Cap corner ornament jutting diagonally."""
    xform = Matrix.Translation(Vector(pos)) @ Matrix.Rotation(yaw, 4, "Z")

    # 24-segment smooth aerodynamic hood ornament body
    cap_rings = []
    for sx, ry, rz, zoff in [(-0.5, 0.42, 0.58, 0.0), (0.85, 0.47, 0.64, 0.10), (1.95, 0.36, 0.48, 0.22), (2.85, 0.03, 0.05, 0.18)]:
        cap_rings.append([
            (sx * scale, math.cos(2 * math.pi * i / 24) * ry * scale, (math.sin(2 * math.pi * i / 24) * rz + zoff) * scale)
            for i in range(24)
        ])
    bm_add_loft(bm_steel, cap_rings, cap_start=False, cap_end=True, smooth=True, xform=xform)

    # Swept 3-tiered streamlined Art Deco wing blades on both sides
    for side in (-1.0, 1.0):
        for tier in range(3):
            zb = (0.30 - tier * 0.22) * scale
            w_len = (2.25 - tier * 0.38) * scale
            w_span = (1.65 - tier * 0.28) * scale
            x0 = (1.30 - tier * 0.22) * scale
            w_rings = [
                [(x0, side * 0.24 * scale, zb + 0.11 * scale),
                 (x0 - 0.85 * scale, side * 0.24 * scale, zb),
                 (x0, side * 0.24 * scale, zb - 0.09 * scale)],
                [(x0 - 1.00 * scale, side * (0.24 + w_span) * scale, zb + 0.44 * scale),
                 (x0 - w_len, side * (0.24 + w_span) * scale, zb + 0.30 * scale),
                 (x0 - 1.00 * scale, side * (0.24 + w_span) * scale, zb + 0.30 * scale)],
            ]
            bm_add_loft(bm_steel, w_rings, cap_start=False, cap_end=True, smooth=True, xform=xform)


def build_podium_and_setbacks(bm_brick, bm_dark, bm_steel, bm_glass):
    """
    Build the stepped Art Deco white-brick podium (62m x 52m, Z=13.2..38m)
    and dramatic Art Deco setbacks (Z=38..72m and Z=72..110m) with
    24th-floor corner urns & 31st-floor automotive frieze + winged radiator caps.
    """
    # --- Podium Tier 1 (Z = 13.2 .. 38.0m, outer footprint 62m x 52m) ---
    W1, D1 = 62.0, 52.0
    add_facade_pier_grid(bm_brick, bm_dark, bm_glass, W1 - 3.6, D1 - 3.6, 13.2, 38.0, bay_w=5.4, floor_h=3.8, pier_w=1.50)

    # 4 Projecting Art Deco corner pavilions defining exact 62m x 52m perimeter
    pw, pd = 18.0, 15.0
    h1 = 38.0 - 13.2
    cz1 = 13.2 + h1 * 0.5
    for sx in (-1, 1):
        for sy in (-1, 1):
            cx = sx * (W1 * 0.5 - pw * 0.5)
            cy = sy * (D1 * 0.5 - pd * 0.5)
            bm_add_box(bm_glass, (pw - 0.6, pd - 0.6, h1 - 0.2), (cx, cy, cz1), bevel=0.0)
            bm_add_box(bm_brick, (2.4, 2.4, h1), (sx * (W1 * 0.5 - 0.9), sy * (D1 * 0.5 - 0.9), cz1), bevel=0.14, bevel_segs=1)
            for ix in range(1, 4):
                px = cx - pw * 0.5 + (ix / 4.0) * pw
                bm_add_wall_pier(bm_brick, 1.55, 0.72, h1, (px, cy + sy * (pd * 0.5 - 0.32), cz1), yaw=0.0 if sy < 0 else math.pi)
            for iy in range(1, 3):
                py = cy - pd * 0.5 + (iy / 3.0) * pd
                bm_add_wall_pier(bm_brick, 1.55, 0.72, h1, (cx + sx * (pw * 0.5 - 0.32), py, cz1), yaw=(math.pi * 0.5) if sx > 0 else (-math.pi * 0.5))
            for fz in (17.2, 21.0, 24.8, 28.6, 32.4, 36.2):
                bm_add_band(bm_dark, pw - 0.2, pd - 0.2, 1.0, fz, center_xy=(cx, cy))
            bm_add_box(bm_brick, (pw + 0.8, pd + 0.8, 1.1), (cx, cy, 37.9), bevel=0.0)
            bm_add_band(bm_steel, pw + 0.95, pd + 0.95, 0.18, 38.52, center_xy=(cx, cy))

    bm_add_box(bm_brick, (W1 - 2.6, D1 - 2.6, 1.3), (0, 0, 37.8), bevel=0.0)
    add_stepped_cornice(bm_brick, bm_dark, bm_steel, W1 - 3.6, D1 - 3.6, z_top=38.4, height=1.6, overhang=0.65, hero_bevel=True)

    # --- Setback Tier 2 (Z = 38.0 .. 72.0m, 16th-to-24th floor stepped Art Deco body) ---
    W2, D2 = 48.0, 42.0
    add_facade_pier_grid(bm_brick, bm_dark, bm_glass, W2, D2, 38.0, 72.0, bay_w=5.2, floor_h=3.8, pier_w=1.55)
    add_facade_pier_grid(bm_brick, bm_dark, bm_glass, 52.4, 25.0, 38.0, 62.0, bay_w=5.2, floor_h=3.8, pier_w=1.45)
    add_facade_pier_grid(bm_brick, bm_dark, bm_glass, 29.0, 46.2, 38.0, 62.0, bay_w=5.2, floor_h=3.8, pier_w=1.45)
    add_stepped_cornice(bm_brick, bm_dark, bm_steel, 52.4, 25.0, z_top=62.2, height=1.4, overhang=0.55)
    add_stepped_cornice(bm_brick, bm_dark, bm_steel, 29.0, 46.2, z_top=62.2, height=1.4, overhang=0.55)

    for sx in (-1, 1):
        for sy in (-1, 1):
            bm_add_box(bm_dark, (2.6, 2.6, 33.0), (sx * (W2 * 0.5 - 1.1), sy * (D2 * 0.5 - 1.1), 54.8), bevel=0.0)

    add_stepped_cornice(bm_brick, bm_dark, bm_steel, W2, D2, z_top=72.2, height=1.9, overhang=0.75, hero_bevel=True)
    for sx in (-1, 1):
        for sy in (-1, 1):
            add_art_deco_urn_finial(bm_brick, bm_steel, (sx * (W2 * 0.5 - 0.6), sy * (D2 * 0.5 - 0.6), 72.2), scale=1.08)

    # --- Setback Tier 3 (Z = 72.0 .. 110.0m, transitioning to the 31st-Floor Automotive Frieze!) ---
    W3, D3 = 38.6, 37.0
    add_facade_pier_grid(bm_brick, bm_dark, bm_glass, W3, D3, 72.0, 104.2, bay_w=4.8, floor_h=3.8, pier_w=1.55)
    add_facade_pier_grid(bm_brick, bm_dark, bm_glass, 41.4, 22.0, 72.0, 96.0, bay_w=4.8, floor_h=3.8, pier_w=1.45)
    add_facade_pier_grid(bm_brick, bm_dark, bm_glass, 22.0, 39.8, 72.0, 96.0, bay_w=4.8, floor_h=3.8, pier_w=1.45)
    add_stepped_cornice(bm_brick, bm_dark, bm_steel, 41.4, 22.0, z_top=96.2, height=1.4, overhang=0.55)
    add_stepped_cornice(bm_brick, bm_dark, bm_steel, 22.0, 39.8, z_top=96.2, height=1.4, overhang=0.55)

    # Iconic 31st-Floor Automotive Racing Frieze (Z = 104.0 .. 110.0m)
    bm_add_band(bm_dark, W3 + 0.5, D3 + 0.5, 5.6, 107.0)
    for z_band in (104.6, 106.8, 109.2):
        bm_add_band(bm_steel, W3 + 0.9, D3 + 0.9, 0.34, z_band)
    # 12 Bold 24-Segment Stainless-Steel Automotive Hubcap Medallions (3 per face)
    for face_idx in range(4):
        yaw = face_idx * math.pi * 0.5
        face_d = D3 if face_idx % 2 == 0 else W3
        for m in (-9.6, 0.0, 9.6):
            p_world = Matrix.Rotation(yaw, 4, "Z") @ Vector((m, -face_d * 0.5 - 0.32, 107.0))
            rot_e = (math.pi * 0.5, 0.0, yaw)
            bm_add_cylinder(bm_steel, 1.15, 0.96, 0.32, p_world, segments=24, rot_euler=rot_e, cap_bottom=False)

    add_stepped_cornice(bm_brick, bm_dark, bm_steel, W3, D3, z_top=110.2, height=1.9, overhang=0.80, hero_bevel=True)

    # 4 Sculpted Stainless-Steel Winged Radiator Caps projecting diagonally from 31st-floor corners!
    for sx in (-1, 1):
        for sy in (-1, 1):
            yaw = math.atan2(sy, sx)
            cx = sx * (W3 * 0.5 - 0.3)
            cy = sy * (D3 * 0.5 - 0.3)
            add_winged_radiator_cap(bm_steel, (cx, cy, 109.5), yaw, scale=1.32)


# ==============================================================================
# Section 3: Iconic Square Art Deco Tower Shaft (Z=110..248m)
# ==============================================================================

def build_iconic_square_shaft(bm_brick, bm_dark, bm_steel, bm_glass):
    """
    Build the soaring 138m square Art Deco shaft (Z=110..248m, 31.6m x 31.6m) with:
    - Continuous projecting white-brick / limestone-style vertical piers,
    - Iconic corner vertical dark-brick racing stripes,
    - Recessed vertical office window ribbons + 33 horizontal dark-grey floor spandrels,
    - 60th-floor black-and-white Art Deco triangular chevron frieze & 61st-floor setback cornice!
    """
    S = 31.6
    Z1 = 244.5

    # Transitional stepped shoulder collar at base of shaft (Z=110..115.5m)
    bm_add_box(bm_brick, (S + 2.4, S + 2.4, 5.5), (0, 0, 112.75), bevel=0.14, bevel_segs=1)
    add_stepped_cornice(bm_brick, bm_dark, bm_steel, S + 2.4, S + 2.4, z_top=115.6, height=1.2, overhang=0.45)

    # Main recessed office glass volume across shaft height (Z=115..244.5m)
    H_shaft = Z1 - 115.0
    CZ_shaft = (115.0 + Z1) * 0.5
    bm_add_box(bm_glass, (S - 0.90, S - 0.90, H_shaft), (0, 0, CZ_shaft), bevel=0.0)

    # 33 Horizontal Dark-Grey Floor Spandrel Bands wrapping all 4 faces (including corner window slots!)
    n_floors = 33
    for f in range(n_floors + 1):
        fz = 115.6 + (f / n_floors) * (240.0 - 115.6)
        bm_add_band(bm_dark, S - 0.08, S - 0.08, 1.12, fz)

    H_piers = 240.2 - 115.0
    CZ_piers = (115.0 + 240.2) * 0.5

    # 4 Chamfered gleaming white-brick corner mega-piers
    for sx in (-1, 1):
        for sy in (-1, 1):
            bm_add_box(bm_brick, (2.25, 2.25, H_piers), (sx * (S * 0.5 - 0.80), sy * (S * 0.5 - 0.80), CZ_piers), bevel=0.20, bevel_segs=1)

    for face_idx in range(4):
        yaw = face_idx * math.pi * 0.5
        rot_m = Matrix.Rotation(yaw, 4, "Z")

        def _pier_at(bm_t, pw, proj, h, lx, ly, lz):
            p = rot_m @ Vector((lx, ly, lz))
            bm_add_wall_pier(bm_t, pw, proj, h, p, yaw=yaw)

        # 2 Bold Vertical Dark-Brick Corner Racing Stripes per face (framing both sides!)
        for side in (-1.0, 1.0):
            _pier_at(bm_dark, 0.92, 0.62, H_piers, side * 13.62, -S * 0.5 + 0.42, CZ_piers)
            _pier_at(bm_dark, 0.92, 0.62, H_piers, side * 11.78, -S * 0.5 + 0.42, CZ_piers)
            _pier_at(bm_glass, 0.92, 0.16, H_piers - 2.0, side * 12.70, -S * 0.5 + 0.32, CZ_piers)

        # 4 Soaring Continuous Projecting White-Brick Vertical Piers + subtle stepped outer flute!
        for px, pw in ((-10.2, 2.25), (-3.3, 2.05), (3.3, 2.05), (10.2, 2.25)):
            _pier_at(bm_brick, pw, 0.96, H_piers, px, -S * 0.5 + 0.46, CZ_piers)
            _pier_at(bm_brick, pw * 0.45, 1.22, H_piers, px, -S * 0.5 + 0.46, CZ_piers)

        # Slender dark-steel center mullions bisecting each of the 3 tall window ribbons
        for mx in (-6.75, 0.0, 6.75):
            _pier_at(bm_dark, 0.42, 0.48, H_piers, mx, -S * 0.5 + 0.48, CZ_piers)

        # Mid-shaft Art Deco horizontal accent bands (44th & 53rd floors)
        for z_acc in (162.0, 204.0):
            _pier_at(bm_dark, S - 4.0, 0.65, 1.55, 0.0, -S * 0.5 + 0.38, z_acc)
            _pier_at(bm_brick, S - 3.6, 0.78, 0.44, 0.0, -S * 0.5 + 0.38, z_acc + 0.85)

        # Iconic 60th-Floor Black-and-White Art Deco Triangular Brick Chevron Frieze (Z=240.2..244.8m)!
        _pier_at(bm_brick, S, 0.75, 4.6, 0.0, -S * 0.5 + 0.52, 242.5)
        n_chev = 9
        depth_d = rot_m @ Vector((0.0, 0.42, 0.0))
        for ci in range(n_chev):
            cx_c = -12.4 + ci * (24.8 / (n_chev - 1))
            bm_add_wedge_chevron(
                bm_dark,
                rot_m @ Vector((cx_c - 1.15, -S * 0.5 - 0.36, 240.6)),
                rot_m @ Vector((cx_c + 1.15, -S * 0.5 - 0.36, 240.6)),
                rot_m @ Vector((cx_c,        -S * 0.5 - 0.36, 244.2)),
                depth_d,
            )
            # Crisp stainless-steel inner triangular inlay flush on chevron
            p0 = rot_m @ Vector((cx_c - 0.52, -S * 0.5 - 0.42, 241.3))
            p1 = rot_m @ Vector((cx_c + 0.52, -S * 0.5 - 0.42, 241.3))
            p2 = rot_m @ Vector((cx_c,        -S * 0.5 - 0.42, 243.3))
            bm_steel.faces.new([bm_steel.verts.new(p0), bm_steel.verts.new(p1), bm_steel.verts.new(p2)])

    # --- 61st-Floor Grand Setback Cornice & Terrace (Z = 244.5 .. 248.9m) ---
    bm_add_band(bm_dark, S + 0.9, S + 0.9, 1.35, 245.45)
    bm_add_box(bm_brick, (S + 2.2, S + 2.2, 1.45), (0, 0, 246.75), bevel=0.14, bevel_segs=1)
    bm_add_box(bm_steel, (S + 2.6, S + 2.6, 0.55), (0, 0, 247.72), bevel=0.0)
    bm_add_box(bm_brick, (S + 1.4, S + 1.4, 1.05), (0, 0, 248.32), bevel=0.0)
    bm_add_band(bm_steel, S + 1.6, S + 1.6, 0.24, 248.90)

    # 8 Stepped Art Deco pedestal corbels anchoring the 8 Eagle Gargoyles at corners & faces!
    for sx in (-1, 1):
        for sy in (-1, 1):
            yaw = math.atan2(sy, sx)
            bm_add_box(bm_steel, (2.8, 2.8, 3.0), (sx * (S * 0.5 + 0.25), sy * (S * 0.5 + 0.25), 247.8),
                       rot_euler=(0, 0, yaw), bevel=0.0)
    for ang_deg in (0, 90, 180, 270):
        ang = math.radians(ang_deg)
        bm_add_box(bm_steel, (2.4, 2.4, 2.7), (math.cos(ang) * (S * 0.5 + 0.35), math.sin(ang) * (S * 0.5 + 0.35), 247.8),
                   rot_euler=(0, 0, ang), bevel=0.0)


# ==============================================================================
# Section 4: 8 Sculpted Stainless-Steel Art Deco Eagle Gargoyles (Z=248m)
# ==============================================================================

def add_eagle_gargoyle(bm_steel, anchor_pos, yaw, scale=1.0):
    """
    Sculpted Multi-Layered Nirosta Stainless-Steel Art Deco Eagle Gargoyle
    (1929 Chrysler hood ornament eagles on the 61st floor):
    - 10-station smoothly lofted aerodynamic neck, keeled breast, fierce sculpted brow & downward-hooked beak
    - Bold swept dorsal head/neck crest fin
    - 4 tiered overlapping swept feathered wing blades per side (8 sculpted airfoil wings!)
    - Sculpted underside breast speed-keel
    """
    xform = Matrix.Translation(Vector(anchor_pos)) @ Matrix.Rotation(yaw, 4, "Z")

    # 1. Sculpted 10-station x 10-ring smooth aerodynamic eagle collar, neck, browed head & hooked beak!
    body_stations = [
        (-0.55, -0.05, 0.90, 1.04, 1.08, 0.15),
        (0.25,  -0.02, 0.72, 0.80, 0.88, 0.25),
        (1.10,   0.12, 0.56, 0.60, 0.70, 0.34),
        (1.92,   0.33, 0.46, 0.49, 0.52, 0.32),
        (2.58,   0.50, 0.52, 0.56, 0.43, 0.20),
        (3.12,   0.59, 0.54, 0.56, 0.36, 0.22),  # Pronounced Art Deco brow & cheek flair!
        (3.54,   0.50, 0.31, 0.38, 0.26, 0.38),
        (3.94,   0.30, 0.17, 0.22, 0.19, 0.48),
        (4.20,   0.02, 0.08, 0.11, 0.12, 0.54),
        (4.32,  -0.24, 0.02, 0.03, 0.03, 0.55),
    ]
    n_prof = 10
    body_rings = []
    for sx, sz, wy, htop, hbot, sharp in body_stations:
        ring = []
        for i in range(n_prof):
            a = 2.0 * math.pi * i / n_prof
            ca, sa = math.cos(a), math.sin(a)
            y_val = ca * wy * (1.0 - sharp * (sa * sa))
            z_val = sz + sa * (htop if sa >= 0.0 else hbot)
            # Sculpted fierce brow ridge flare & recessed eye hollow directly in head loft
            if 2.85 <= sx <= 3.30:
                if 0.30 < sa < 0.75:
                    y_val *= 1.18
                    z_val += 0.06
                elif -0.10 < sa <= 0.30:
                    y_val *= 0.84
            ring.append((sx * scale, y_val * scale, z_val * scale))
        body_rings.append(ring)
    bm_add_loft(bm_steel, body_rings, cap_start=False, cap_end=True, smooth=True, xform=xform)

    # 2. Bold Swept-Back Art Deco Dorsal Head & Neck Crest Fin
    c_rings = []
    for t in (0.0, 0.50, 1.0):
        px = (0.55 + 2.60 * t) * scale
        pz = (0.56 + 0.44 * t) * scale
        h_loc = 0.40 * math.sin(t * math.pi * 0.82 + 0.18) * scale
        w_loc = 0.08 * (1.0 - 0.52 * t) * scale
        c_rings.append([(px, -w_loc, pz - 0.08 * scale), (px, w_loc, pz - 0.08 * scale), (px - 0.16 * scale, 0.0, pz + h_loc)])
    bm_add_loft(bm_steel, c_rings, cap_start=False, cap_end=True, smooth=True, xform=xform)

    # 3. Multi-Layered Swept-Back Art Deco Feathered Wings (4 tiered overlapping blades per side = 8 per eagle!)
    wing_tiers = [
        (2.12,  0.36, 1.52, 2.40, 2.55, 1.12, 0.14),
        (1.86,  0.04, 1.36, 1.98, 2.18, 0.72, 0.13),
        (1.58, -0.26, 1.18, 1.54, 1.80, 0.36, 0.12),
        (1.26, -0.54, 0.98, 1.10, 1.42, 0.08, 0.10),
    ]
    for side in (-1.0, 1.0):
        for xr, zr, chord, span, sweep, lift, thick in wing_tiers:
            w_rings = [
                [(xr * scale, side * 0.34 * scale, (zr + thick * 0.85) * scale),
                 ((xr - chord) * scale, side * 0.34 * scale, zr * scale),
                 ((xr - chord * 0.15) * scale, side * 0.34 * scale, (zr - thick * 0.95) * scale)],
                [((xr - sweep) * scale, side * (0.34 + span) * scale, (zr + lift + thick * 0.30) * scale),
                 ((xr - sweep - chord * 0.38) * scale, side * (0.34 + span) * scale, (zr + lift) * scale),
                 ((xr - sweep - chord * 0.08) * scale, side * (0.34 + span) * scale, (zr + lift - thick * 0.32) * scale)],
            ]
            bm_add_loft(bm_steel, w_rings, cap_start=False, cap_end=True, smooth=True, xform=xform)

    # 4. Sculpted Underside Breast Speed-Keel Flange
    k_rings = [
        [(1.75 * scale, -0.18 * scale, -0.36 * scale), (1.75 * scale, 0.18 * scale, -0.36 * scale), (1.55 * scale, 0.0, -0.72 * scale)],
        [(-0.35 * scale, -0.36 * scale, -0.78 * scale), (-0.35 * scale, 0.36 * scale, -0.78 * scale), (-0.35 * scale, 0.0, -1.28 * scale)],
    ]
    bm_add_loft(bm_steel, k_rings, cap_start=True, cap_end=False, smooth=True, xform=xform)


def build_eight_eagle_gargoyles(bm_steel):
    """Place all 8 sculpted Art Deco stainless-steel Eagle Gargoyles on the 61st-floor cornice (Z=248m)."""
    S = 31.6
    for sx in (-1, 1):
        for sy in (-1, 1):
            yaw = math.atan2(sy, sx)
            anchor = (sx * (S * 0.5 + 0.12), sy * (S * 0.5 + 0.12), 248.15)
            add_eagle_gargoyle(bm_steel, anchor, yaw, scale=1.38)

    for ang_deg in (0, 90, 180, 270):
        ang = math.radians(ang_deg)
        anchor = (math.cos(ang) * (S * 0.5 + 0.32), math.sin(ang) * (S * 0.5 + 0.32), 248.10)
        add_eagle_gargoyle(bm_steel, anchor, ang, scale=1.15)


# ==============================================================================
# Section 5: Iconic 7-Tiered Terraced Stainless-Steel Sunburst Crown (Z=248..296m)
# ==============================================================================

CROWN_TIERS = [
    (248.0, 261.0, 14.35, 13.70, 0.92, 7),  # Tier 1
    (256.2, 268.4, 13.45, 12.45, 0.86, 7),  # Tier 2
    (264.0, 275.2, 12.15, 10.85, 0.80, 7),  # Tier 3
    (271.2, 281.4, 10.50,  8.95, 0.74, 7),  # Tier 4
    (277.8, 286.8,  8.50,  6.75, 0.66, 7),  # Tier 5
    (283.6, 291.2,  6.20,  4.45, 0.56, 7),  # Tier 6
    (288.6, 294.8,  3.90,  2.20, 0.45, 5),  # Tier 7
]


def _eval_south_arch_point(tier_idx: int, u: float, v: float) -> Vector:
    z_sp, z_ap, wb, wt, proj, _ = CROWN_TIERS[tier_idx]
    h_arch = z_ap - z_sp
    h_edge = h_arch * 0.20

    arch_env = max(0.0, math.cos(u * math.pi * 0.5))
    arch_curve = arch_env ** 0.64

    z_bot = z_sp if tier_idx == 0 else (z_sp - 1.40)
    z_top = z_sp + h_edge + (h_arch - h_edge) * arch_curve
    z = z_bot + (z_top - z_bot) * v

    h_frac = max(0.0, min(1.0, (z - z_sp) / h_arch))
    depth_base = wb + (wt - wb) * (h_frac ** 1.30)

    z_corner = z_bot + ((z_sp + h_edge) - z_bot) * v
    h_frac_c = max(0.0, min(1.0, (z_corner - z_sp) / h_arch))
    depth_corner = (wb + (wt - wb) * (h_frac_c ** 1.30)) + proj * 0.62

    y_out = depth_base + proj * (0.62 + 0.38 * arch_env)
    x = u * depth_corner
    return Vector((x, -y_out, z))


def _eval_south_arch_frame(tier_idx: int, u: float, v: float):
    du = 0.015
    dv = 0.015
    p = _eval_south_arch_point(tier_idx, u, v)
    pu0 = _eval_south_arch_point(tier_idx, max(-1.0, u - du), v)
    pu1 = _eval_south_arch_point(tier_idx, min(1.0, u + du), v)
    pv0 = _eval_south_arch_point(tier_idx, u, max(0.0, v - dv))
    pv1 = _eval_south_arch_point(tier_idx, u, min(1.0, v + dv))
    tu = (pu1 - pu0).normalized()
    tv = (pv1 - pv0).normalized()
    n_out = tu.cross(tv).normalized()
    tv = n_out.cross(tu).normalized()
    return p, n_out, tu, tv


def _rotate_z_quad(p: Vector, face_idx: int) -> Vector:
    if face_idx == 0:
        return Vector((p.x, p.y, p.z))
    elif face_idx == 1:
        return Vector((-p.y, p.x, p.z))
    elif face_idx == 2:
        return Vector((-p.x, -p.y, p.z))
    else:
        return Vector((p.y, -p.x, p.z))


def _bm_add_tri_window_bezel(bm_steel, outer_pts, inner_pts, n_out, front_off, back_off):
    """
    Ultra-lean single-piece sculpted triangular stainless-steel window bezel (9 verts, 12 tris!):
    Outer metallic collar rising from curved arch shell to raised frame lip + recessed reveal down to glowing glass!
    """
    sub = bmesh.new()
    mid_pts = [outer_pts[i].lerp(inner_pts[i], 0.38) for i in range(3)]
    vo = [sub.verts.new(p + n_out * back_off) for p in outer_pts]
    vm = [sub.verts.new(p + n_out * front_off) for p in mid_pts]
    vi = [sub.verts.new(p + n_out * (back_off * 0.10)) for p in inner_pts]

    for i in range(3):
        ni = (i + 1) % 3
        f1 = sub.faces.new([vo[i], vo[ni], vm[ni], vm[i]])
        f2 = sub.faces.new([vm[i], vm[ni], vi[ni], vi[i]])
        f1.smooth = True
        f2.smooth = True

    bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
    _merge_bmesh(bm_steel, sub)
    sub.free()


def build_seven_tier_sunburst_crown(bm_crown_steel, bm_sunburst_glow):
    """
    Build the iconic 7-Tiered Terraced Nirosta Stainless-Steel Sunburst Crown (Z=248..296m):
    - 7 watertight 360-degree vaulted cruciform stainless-steel arch shells (16 segs/face = 64 segs/360 ring!)
    - Convex Chrysler parabolic ogive silhouette with bold stepped horseshoe arch rim moldings
    - Radial Nirosta stainless-steel sunburst ribs + 4 diagonal groin corner ribs
    - 188 physically recessed, miter-bezeled glowing warm-lit triangular sunburst windows!
    - Smooth 24-segment vaulted 7th-tier dome cap merging cleanly into the needle spire at Z=296.0m!
    """
    SEG_PER_FACE = 16  # 16 segments per 90-deg arch face = 64 smooth segments per 360-deg crown tier!

    # Closed inner structural core inside the crown (5 stations x 24 segs)
    core_rings = []
    for z_c, r_c in [(247.5, 13.6), (262.0, 11.4), (275.0, 8.2), (286.5, 4.1), (296.0, 1.32)]:
        ring = []
        for s in range(24):
            ang = 2.0 * math.pi * s / 24.0
            ca, sa = math.cos(ang), math.sin(ang)
            m = max(abs(ca), abs(sa))
            blend = 0.72 * (1.0 / max(m, 1e-4)) + 0.28
            ring.append((ca * blend * r_c * 0.89, sa * blend * r_c * 0.89, z_c))
        core_rings.append(ring)
    bm_add_loft(bm_crown_steel, core_rings, cap_start=True, cap_end=True, smooth=True)

    # --- Build all 7 terraced vaulted cruciform sunburst arch tiers ---
    for k in range(len(CROWN_TIERS)):
        z_sp, z_ap, wb, wt, proj, n_win = CROWN_TIERS[k]
        rim_thick = 0.26 + (6 - k) * 0.03
        terrace_in = proj + 1.65

        # 1. Watertight 360-degree Vaulted Cruciform Arch Shell (5 sleek profile rings!)
        v_wall = [0.0, 0.50, 0.91]
        n_prof = len(v_wall) + 2
        profile_rings = [[] for _ in range(n_prof)]

        for f_idx in range(4):
            for s in range(SEG_PER_FACE):
                u = -1.0 + 2.0 * (s / SEG_PER_FACE)

                for pi, vv in enumerate(v_wall):
                    profile_rings[pi].append(_rotate_z_quad(_eval_south_arch_point(k, u, vv), f_idx))

                p10, n10, _, _ = _eval_south_arch_frame(k, u, 1.00)
                rim_scale = 0.62 + 0.38 * max(0.0, math.cos(u * math.pi * 0.5))
                p_rim_crest = p10 + n10 * (rim_thick * 1.05 * rim_scale) + Vector((0, 0, 0.06))
                rad_in = max(0.45, 1.0 - terrace_in / max(wb, 2.5))
                p_terrace = Vector((p10.x * rad_in, p10.y * rad_in, p10.z - 0.16))

                profile_rings[3].append(_rotate_z_quad(p_rim_crest, f_idx))
                profile_rings[4].append(_rotate_z_quad(p_terrace, f_idx))

        sub = bmesh.new()
        n_circ = 4 * SEG_PER_FACE
        bm_grid = [[sub.verts.new(pt) for pt in ring] for ring in profile_rings]
        for j in range(n_prof - 1):
            r0 = bm_grid[j]
            r1 = bm_grid[j + 1]
            for i in range(n_circ):
                inext = (i + 1) % n_circ
                face = sub.faces.new([r0[i], r0[inext], r1[inext], r1[i]])
                face.smooth = True
        bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
        _merge_bmesh(bm_crown_steel, sub)
        sub.free()

        # 2. 4 Crisp Diagonal Groin Corner Ribs along the 45-degree miter ridges
        nd = Vector((-0.7071, -0.7071, 0.0))
        td = Vector((0.7071, -0.7071, 0.0))
        rw = 0.24 + (6 - k) * 0.025
        rd = 0.22 + (6 - k) * 0.020
        for f_idx in range(4):
            p0 = _eval_south_arch_point(k, -1.0, 0.10)
            p1 = _eval_south_arch_point(k, -1.0, 0.98)
            l0 = bm_crown_steel.verts.new(_rotate_z_quad(p0 - td * rw - nd * 0.12, f_idx))
            r0 = bm_crown_steel.verts.new(_rotate_z_quad(p0 + td * rw - nd * 0.12, f_idx))
            m0 = bm_crown_steel.verts.new(_rotate_z_quad(p0 + nd * rd, f_idx))
            l1 = bm_crown_steel.verts.new(_rotate_z_quad(p1 - td * rw - nd * 0.12, f_idx))
            r1 = bm_crown_steel.verts.new(_rotate_z_quad(p1 + td * rw - nd * 0.12, f_idx))
            m1 = bm_crown_steel.verts.new(_rotate_z_quad(p1 + nd * rd, f_idx))
            f1 = bm_crown_steel.faces.new([l0, m0, m1, l1])
            f2 = bm_crown_steel.faces.new([m0, r0, r1, m1])
            f1.smooth = True
            f2.smooth = True

        # 3. Radial Sunburst Ribs + 188 Recessed Glowing Warm-Lit Triangular Sunburst Windows!
        u_max = 0.68 if n_win == 7 else 0.62
        u_positions = [(-u_max + 2.0 * u_max * (i / (n_win - 1))) for i in range(n_win)]
        du_step = (2.0 * u_max) / max(1, n_win - 1)
        rib_u_list = [0.5 * (u_positions[i] + u_positions[i + 1]) for i in range(n_win - 1)]

        for f_idx in range(4):
            # Sleek smooth-shaded radial sunburst ribs between every pair of triangular windows
            for ur in rib_u_list:
                pr0, nr0, tu0, _ = _eval_south_arch_frame(k, ur, 0.38)
                pr1, nr1, tu1, _ = _eval_south_arch_frame(k, ur, 0.91)
                r_w = 0.12 + (6 - k) * 0.016
                r_h = 0.16 + (6 - k) * 0.016
                l0 = bm_crown_steel.verts.new(_rotate_z_quad(pr0 - tu0 * r_w - nr0 * 0.05, f_idx))
                r0 = bm_crown_steel.verts.new(_rotate_z_quad(pr0 + tu0 * r_w - nr0 * 0.05, f_idx))
                m0 = bm_crown_steel.verts.new(_rotate_z_quad(pr0 + nr0 * r_h, f_idx))
                l1 = bm_crown_steel.verts.new(_rotate_z_quad(pr1 - tu1 * (r_w * 0.85) - nr1 * 0.05, f_idx))
                r1 = bm_crown_steel.verts.new(_rotate_z_quad(pr1 + tu1 * (r_w * 0.85) - nr1 * 0.05, f_idx))
                m1 = bm_crown_steel.verts.new(_rotate_z_quad(pr1 + nr1 * r_h, f_idx))
                fa = bm_crown_steel.faces.new([l0, m0, m1, l1])
                fb = bm_crown_steel.faces.new([m0, r0, r1, m1])
                fa.smooth = True
                fb.smooth = True

            # Iconic Glowing Warm-Lit Recessed Triangular Sunburst Windows!
            for uc in u_positions:
                p_mid, n_mid, _, _ = _eval_south_arch_frame(k, uc, 0.71)

                eps = 0.04
                p_l = _eval_south_arch_point(k, max(-0.98, uc - eps), 0.71)
                p_r = _eval_south_arch_point(k, min(0.98, uc + eps), 0.71)
                t_arc = (p_r - p_l).normalized()
                t_rad = n_mid.cross(t_arc).normalized()
                if t_rad.z < 0.0:
                    t_rad = -t_rad
                t_arc = t_rad.cross(n_mid).normalized()

                p_prev = _eval_south_arch_point(k, max(-0.98, uc - du_step * 0.5), 0.62)
                p_next = _eval_south_arch_point(k, min(0.98, uc + du_step * 0.5), 0.62)
                arc_span = (p_next - p_prev).length

                p_vbot = _eval_south_arch_point(k, uc, 0.52)
                p_vtop = _eval_south_arch_point(k, uc, 0.89)
                rad_span = (p_vtop - p_vbot).length

                tri_hw = min(arc_span * 0.41, rad_span * 0.56)
                tri_h = rad_span * 0.90
                p_base_c = p_mid - t_rad * (tri_h * 0.42)

                A_o = p_base_c + t_rad * tri_h
                B_o = p_base_c - t_arc * tri_hw
                C_o = p_base_c + t_arc * tri_hw

                centroid = (A_o + B_o + C_o) / 3.0
                inset_f = 0.70
                A_i = centroid + (A_o - centroid) * inset_f
                B_i = centroid + (B_o - centroid) * inset_f
                C_i = centroid + (C_o - centroid) * inset_f

                frame_front = 0.24 + (6 - k) * 0.018
                frame_back = -0.18
                glass_front = 0.085

                out_rot = [_rotate_z_quad(pt, f_idx) for pt in (A_o, B_o, C_o)]
                in_rot = [_rotate_z_quad(pt, f_idx) for pt in (A_i, B_i, C_i)]
                n_rot = _rotate_z_quad(n_mid, f_idx)

                _bm_add_tri_window_bezel(bm_crown_steel, out_rot, in_rot, n_rot, frame_front, frame_back)

                g_pts = [pt + n_rot * glass_front for pt in in_rot]
                if (g_pts[1] - g_pts[0]).cross(g_pts[2] - g_pts[0]).dot(n_rot) < 0.0:
                    g_pts = [g_pts[0], g_pts[2], g_pts[1]]
                bm_sunburst_glow.faces.new([bm_sunburst_glow.verts.new(p) for p in g_pts])

    # --- Smooth 24-Segment Vaulted 7th-Tier Crown Cap Dome transitioning cleanly to Z = 296.0m ---
    cap_rings = []
    for zc, rc in [(292.6, 2.65), (294.2, 2.15), (295.3, 1.68), (296.0, 1.32)]:
        ring = []
        for s in range(24):
            ang = 2.0 * math.pi * s / 24.0
            ca, sa = math.cos(ang), math.sin(ang)
            lobe = 1.0 + 0.06 * math.cos(4.0 * ang) * max(0.0, (296.0 - zc) / 3.4)
            ring.append((ca * rc * lobe, sa * rc * lobe, zc))
        cap_rings.append(ring)
    bm_add_loft(bm_crown_steel, cap_rings, cap_start=False, cap_end=True, smooth=True)


# ==============================================================================
# Section 6: Dramatic Slender Stainless-Steel Needle Spire (Z=296.0..318.90m)
# ==============================================================================

def build_needle_spire(bm_spire_steel, bm_glow):
    """
    Build the iconic Chrysler Building Nirosta stainless-steel needle spire ("The Vertex")
    soaring cleanly from Z = 296.0m to exact Z = 318.900m:
    - Single seamless 24-segment fluted stainless-steel spire with integrated Art Deco stepped collar sleeves
    - 4 sculpted tapering cruciform Art Deco spire ribs/fins
    - Warm glowing aviation beacon collar near peak + exact apex at Z = 318.900m!
    """
    spire_stations = [
        (295.80, 1.54),
        (296.35, 1.38),
        (296.45, 1.24),
        (297.00, 1.10),
        (299.60, 0.92),
        (299.85, 1.00),  # Stepped collar 1
        (300.20, 0.84),
        (304.00, 0.64),
        (304.25, 0.72),  # Stepped collar 2
        (304.60, 0.58),
        (309.00, 0.41),
        (309.25, 0.48),  # Stepped collar 3
        (309.55, 0.37),
        (313.80, 0.24),
        (314.05, 0.29),  # Stepped collar 4
        (314.35, 0.21),
        (317.85, 0.082),
        (EXACT_HEIGHT, 0.008),  # Exact Z = 318.900m needle apex!
    ]
    n_seg = 24
    spire_rings = []
    for zs, rs in spire_stations:
        ring = []
        for i in range(n_seg):
            a = 2.0 * math.pi * i / n_seg
            flute = 1.0 + 0.035 * math.cos(4.0 * a)
            ring.append((math.cos(a) * rs * flute, math.sin(a) * rs * flute, zs))
        spire_rings.append(ring)
    bm_add_loft(bm_spire_steel, spire_rings, cap_start=False, cap_end=True, smooth=True)

    # 4 Sculpted Tapering Cruciform Art Deco Spire Fins (+X, -X, +Y, -Y)
    for f_idx in range(4):
        yaw = f_idx * math.pi * 0.5
        xform = Matrix.Rotation(yaw, 4, "Z")
        fin_rings = []
        for zf, r_in, r_out, hw in [
            (295.6, 1.00, 1.88, 0.16),
            (302.0, 0.62, 1.05, 0.095),
            (309.5, 0.32, 0.56, 0.055),
            (317.2, 0.06, 0.12, 0.015),
        ]:
            fin_rings.append([(r_in, -hw, zf), (r_out, 0.0, zf), (r_in, hw, zf)])
        bm_add_loft(bm_spire_steel, fin_rings, cap_start=False, cap_end=True, smooth=True, xform=xform)

    bm_add_cylinder(bm_glow, 0.115, 0.105, 0.28, (0, 0, 317.65), segments=24, cap_bottom=False)


# ==============================================================================
# Optional Diagnostic Close-Up Verification Renders (only when env var is set)
# ==============================================================================

def _render_diagnostic_views(out_dir: str):
    """Render high-detail close-up of the crown+eagles, street portal, and full-height portrait for QA."""
    scene = bpy.context.scene
    os.makedirs(out_dir, exist_ok=True)
    cam = scene.camera
    if cam is None:
        return

    shots = [
        ("crown_eagles_closeup.png", (52.0, -56.0, 276.0), (0.0, 0.0, 274.0), 42.0, 768, 640),
        ("full_portrait.png", (195.0, -225.0, 168.0), (0.0, 0.0, 158.0), 34.0, 540, 960),
        ("base_portal_closeup.png", (42.0, -76.0, 24.0), (0.0, -24.0, 16.0), 38.0, 640, 480),
    ]
    for fname, loc, target, lens, rx, ry in shots:
        cam.data.lens = lens
        cam.location = Vector(loc)
        cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        scene.render.resolution_x = rx
        scene.render.resolution_y = ry
        scene.render.filepath = os.path.join(out_dir, fname)
        bpy.ops.render.render(write_still=True)


# ==============================================================================
# Main Build & Verification Entrypoint
# ==============================================================================

def build_chrysler_building():
    clear_scene()

    # 6 Baked Film-Reference PBR Materials (tex_size=256 -> ultra-lean GLB < 1.5 MB!)
    mat_granite = make_pbr_material(
        "Mat_Chrysler_Granite",
        pattern="granite",
        base_rgb=(0.13, 0.14, 0.16),
        accent_rgb=(0.07, 0.08, 0.09),
        roughness=0.28,
        metallic=0.10,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_white_brick = make_pbr_material(
        "Mat_Chrysler_WhiteBrick",
        pattern="brick",
        base_rgb=(0.86, 0.84, 0.79),
        accent_rgb=(0.66, 0.64, 0.60),
        roughness=0.62,
        metallic=0.02,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_dark_brick = make_pbr_material(
        "Mat_Chrysler_DarkBrick",
        pattern="brick",
        base_rgb=(0.24, 0.25, 0.28),
        accent_rgb=(0.14, 0.15, 0.18),
        roughness=0.68,
        metallic=0.05,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_office_glass = make_pbr_material(
        "Mat_Chrysler_OfficeGlass",
        pattern="curtain_glass",
        base_rgb=(0.13, 0.19, 0.27),
        accent_rgb=(0.20, 0.22, 0.25),
        roughness=0.12,
        metallic=0.38,
        emissive_rgb=(1.0, 0.82, 0.52),
        emissive_strength=1.25,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_nirosta_steel = make_pbr_material(
        "Mat_Chrysler_NirostaSteel",
        pattern="art_deco_steel",
        base_rgb=(0.84, 0.87, 0.92),
        accent_rgb=(0.56, 0.60, 0.66),
        roughness=0.18,
        metallic=0.92,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_sunburst_glow = make_pbr_material(
        "Mat_Chrysler_SunburstGlow",
        pattern="gold_flame",
        base_rgb=(1.0, 0.90, 0.64),
        accent_rgb=(0.95, 0.74, 0.36),
        roughness=0.14,
        metallic=0.12,
        emissive_rgb=(1.0, 0.84, 0.46),
        emissive_strength=3.8,
        tex_size=256,
        uv_scale=1.0,
    )

    bm_granite = bmesh.new()
    bm_white_brick = bmesh.new()
    bm_dark_brick = bmesh.new()
    bm_office_glass = bmesh.new()
    bm_trim_steel = bmesh.new()
    bm_eagles = bmesh.new()
    bm_crown_steel = bmesh.new()
    bm_spire_steel = bmesh.new()
    bm_sunburst_glow = bmesh.new()

    build_street_base_and_portals(bm_granite, bm_white_brick, bm_trim_steel, bm_office_glass, bm_sunburst_glow)
    build_podium_and_setbacks(bm_white_brick, bm_dark_brick, bm_trim_steel, bm_office_glass)
    build_iconic_square_shaft(bm_white_brick, bm_dark_brick, bm_trim_steel, bm_office_glass)
    build_eight_eagle_gargoyles(bm_eagles)
    build_seven_tier_sunburst_crown(bm_crown_steel, bm_sunburst_glow)
    build_needle_spire(bm_spire_steel, bm_sunburst_glow)

    def _crown_radial_uv(me, uv_data, verts):
        for poly in me.polygons:
            for li in poly.loop_indices:
                co = verts[me.loops[li].vertex_index].co
                ang = math.atan2(co.y, co.x)
                uv_data[li].uv = (ang / (2.0 * math.pi) * 12.0, (co.z - 248.0) * 0.085)

    create_mesh_object("Chrysler_GraniteBase", bm_granite, mat_granite, uv_scale=0.11, split_sharp_deg=None)
    create_mesh_object("Chrysler_WhiteBrick", bm_white_brick, mat_white_brick, uv_scale=0.13, split_sharp_deg=50.0)
    create_mesh_object("Chrysler_DarkBrick", bm_dark_brick, mat_dark_brick, uv_scale=0.14, split_sharp_deg=None)
    create_mesh_object("Chrysler_OfficeGlass", bm_office_glass, mat_office_glass, uv_scale=0.034, split_sharp_deg=None)
    create_mesh_object("Chrysler_SteelTrim", bm_trim_steel, mat_nirosta_steel, uv_scale=0.12, split_sharp_deg=54.0)
    create_mesh_object("Chrysler_EagleGargoyles", bm_eagles, mat_nirosta_steel, uv_scale=0.22, split_sharp_deg=58.0)
    create_mesh_object("Chrysler_SunburstCrown", bm_crown_steel, mat_nirosta_steel, uv_scale=0.10, split_sharp_deg=60.0, custom_uv_fn=_crown_radial_uv)
    create_mesh_object("Chrysler_NeedleSpire", bm_spire_steel, mat_nirosta_steel, uv_scale=0.15, split_sharp_deg=54.0)
    create_mesh_object("Chrysler_SunburstWindows", bm_sunburst_glow, mat_sunburst_glow, uv_scale=0.25, split_sharp_deg=None)

    # Verify exact 1:1 architectural bounds before exporting!
    min_z, max_z = 1e9, -1e9
    min_x, max_x = 1e9, -1e9
    min_y, max_y = 1e9, -1e9
    total_verts = 0
    total_polys = 0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        total_verts += len(obj.data.vertices)
        total_polys += len(obj.data.polygons)
        for v in obj.data.vertices:
            wc = obj.matrix_world @ v.co
            min_x = min(min_x, wc.x)
            max_x = max(max_x, wc.x)
            min_y = min(min_y, wc.y)
            max_y = max(max_y, wc.y)
            min_z = min(min_z, wc.z)
            max_z = max(max_z, wc.z)

    print(
        f"[BOUNDS] X=[{min_x:.2f}, {max_x:.2f}] ({max_x - min_x:.2f}m) | "
        f"Y=[{min_y:.2f}, {max_y:.2f}] ({max_y - min_y:.2f}m) | "
        f"Z=[{min_z:.3f}, {max_z:.3f}] (H={max_z - min_z:.3f}m)"
    )
    print(f"[STATS] Objects={len([o for o in bpy.context.scene.objects if o.type == 'MESH'])}, Verts={total_verts}, Polys={total_polys}")
    assert abs(min_z - 0.0) < 0.02, f"Expected base Z=0.0, got {min_z}"
    assert abs(max_z - EXACT_HEIGHT) < 0.02, f"Expected exact height {EXACT_HEIGHT}m, got {max_z}"

    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)

    debug_dir = os.environ.get("CHRYSLER_DEBUG_RENDER_DIR")
    if debug_dir:
        _render_diagnostic_views(debug_dir)


if __name__ == "__main__":
    build_chrysler_building()
