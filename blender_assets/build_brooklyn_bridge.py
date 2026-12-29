"""
Film-Reference 1:1 Brooklyn Bridge (John A., Washington & Emily Roebling, 1883)
Super Hero New York — Blender 5.3 AAA Architectural & Structural Asset Builder

Output GLB:
  C:/Users/roese/Documents/Modding/super-hero-new-york/public/assets/landmarks/brooklyn_bridge.glb
Inspection Preview PNG:
  C:/Users/roese/Documents/Modding/super-hero-new-york/blender_assets/renders/brooklyn_bridge.png

Exact 1:1 Metric Specification (Blender Z-up, 1 unit = 1.000 meter):
  - Total Span (X):         1040.0 m  (-520.0 m to +520.0 m)
  - Roadway Deck Width (Y):   26.0 m  (-13.0 m to +13.0 m)
  - Cambered Roadway Deck:    Z = 38.0 m at midspan curving gently to Z = 26.0 m at approaches
  - Monumental Granite Towers at X = -243.0 m and X = +243.0 m (486.0 m main span):
      * Exact Apex Height:    84.30 m above waterline (Z = 0.00 m)
      * 3-Pier Neo-Gothic granite monoliths pierced by TWO monumental open Pointed Gothic
        Arches (8.4 m wide x 36.3 m tall above deck, 24-segment lancet ogive vaults,
        deeply carved granite voussoir archivolts & sculpted keystones — 100% open &
        unobstructed to swing straight through!)
      * Stepped rusticated waterline caisson plinths with pointed river cutwaters
      * Stepped granite buttresses with stone weatherings on all 3 piers
      * Corbelled machicolation band, 3-tier overhanging molded granite crown cornice,
        recessed upper attic parapet, and 4 cast-iron roller cable saddles per tower
  - Monumental Granite Masonry Anchorages at X = +/-492..+/-520 m (grounded at Z = 0.0 m)
  - FOUR massive steel catenary main suspension cables (add_catenary_cable, radius = 0.45 m,
    24 radial segments) draping from tower saddles (Z = 83.0 m) down to midspan (Z = 43.0 m)
    and sweeping down to anchorage cable portals, complete with cast-iron clamp bands and
    warm glowing NYC cable necklace lights
  - Dense vertical steel suspender ropes every 18.0 m across all 4 cable planes (208 ropes)
  - Iconic John Roebling radiating diagonal wire-rope stays fanning from both tower tops
    across main and side spans (144 stays forming the signature Brooklyn Bridge spiderweb!)
  - Multi-layered steel stiffening Warren truss roadway deck (4 continuous longitudinal
    Warren trusses, under-deck transverse floor beams, wind X-bracing, overhead portals)
  - Elevated central weathered cedar timber pedestrian promenade with flared tower observation
    balconies, ornate cast-iron railings, and 34 vintage warm-glowing NYC bridge lamps
"""

import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
from mathutils import Vector, Matrix

from _common import *  # noqa: F401, F403


# ---------------------------------------------------------------------------
# Exact 1:1 Architectural Constants (meters)
# ---------------------------------------------------------------------------
OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\brooklyn_bridge.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\brooklyn_bridge.png"

HALF_SPAN = 520.0          # X in [-520.0, +520.0]
ANCHOR_FACE_X = 492.0      # River-facing facade of Manhattan & Brooklyn anchorages
CABLE_ANCHOR_X = 506.0     # Point inside anchorage where main cables terminate
TOWER_X = 243.0            # Twin Neo-Gothic granite towers at X = -243m and +243m
TOWER_HEIGHT = 84.30       # Exact peak height (meters above waterline Z=0)

DECK_WIDTH = 26.0          # Roadway deck width along Y (-13.0 .. +13.0)
DECK_Z_MID = 38.0          # Roadway surface height at midspan X = 0
DECK_Z_END = 26.0          # Roadway surface height at approaches X = +/-520
PROM_ELEV = 4.10           # Elevated central timber promenade height above roadway

# 4 main suspension cable & stiffening truss lateral Y positions
CABLE_YS = (-12.60, -2.80, 2.80, 12.60)
TRUSS_YS = (-12.60, -3.00, 3.00, 12.60)
CABLE_RADIUS = 0.45
CABLE_Z_SADDLE = 83.00     # Center of 0.45m main cable over tower roller saddles
CABLE_Z_MID = 43.00        # Midspan low point (main span sag = 40.00 m)
CABLE_Z_ANCHOR = 30.20     # Main cable entry height into granite anchorage
SIDE_SPAN_SAG = 12.20      # Parabolic sag of side-span backstay catenary

# Tower Pier & Pointed Gothic Arch geometry (Y-axis cross-section)
PIER_OUTER_Y0 = 11.80      # Outer face of arch opening / inner face of outer pier
PIER_OUTER_Y1 = 18.00      # Outer flank face of tower shaft
PIER_CENTER_HY = 3.40      # Center pier spans [-3.40, +3.40] (width 6.80 m)
ARCH_CENTER_Y = 7.60       # Center of each pointed Gothic arch (+/-7.60 m)
ARCH_HALF_SPAN = 4.20      # Clear arch opening width = 8.40 m (3.40 .. 11.80)
ARCH_SPRING_Z = 61.50      # Impost capital / arch springing height
ARCH_APEX_Z = 71.70        # Pointed Gothic lancet apex (rise = 10.20 m)
ARCH_SEGS_HALF = 12        # 12 segs per half-arch -> 24 smooth segments per arch!


# ---------------------------------------------------------------------------
# Parametric Bridge Curves (Shared by Deck, Trusses, Cables, Suspenders, Stays)
# ---------------------------------------------------------------------------
def deck_z(x: float) -> float:
    """Smooth parabolic vertical camber from 38.0m at midspan to 26.0m at X=+/-520m."""
    u = x / HALF_SPAN
    return DECK_Z_MID - (DECK_Z_MID - DECK_Z_END) * (u * u)


def prom_z(x: float) -> float:
    """Elevated central timber pedestrian promenade height above waterline."""
    return deck_z(x) + PROM_ELEV


def cable_z(x: float) -> float:
    """Exact height of the 4 main catenary suspension cables at longitudinal coordinate x."""
    ax = abs(x)
    if ax <= TOWER_X:
        u = ax / TOWER_X
        return CABLE_Z_MID + (CABLE_Z_SADDLE - CABLE_Z_MID) * (u * u)
    t = min(1.0, (ax - TOWER_X) / (CABLE_ANCHOR_X - TOWER_X))
    lin = CABLE_Z_SADDLE * (1.0 - t) + CABLE_Z_ANCHOR * t
    return lin - 4.0 * SIDE_SPAN_SAG * t * (1.0 - t)


def cable_slope_dz_dx(x: float) -> float:
    eps = 0.05
    return (cable_z(x + eps) - cable_z(x - eps)) / (2.0 * eps)


def tower_x_half(z: float) -> float:
    """Linear architectural batter (inward taper) of the granite tower shaft along X."""
    if z <= 10.0:
        return 7.70
    if z <= 35.4:
        t = (z - 10.0) / 25.4
        return 7.50 * (1.0 - t) + 6.75 * t
    if z <= 75.6:
        t = (z - 35.4) / 40.2
        return 6.65 * (1.0 - t) + 5.75 * t
    return 5.75


def gothic_arch_points(y_center: float, half_span: float, z_spring: float, z_apex: float, segs_half: int = 12):
    """Exact two-centered circular pointed Gothic lancet arch curve (2*segs_half + 1 points)."""
    a = half_span
    h = z_apex - z_spring
    R = (h * h + a * a) / (2.0 * a)
    theta_apex = math.asin(min(1.0, h / R))

    pts = []
    yc_left = y_center - a + R
    for k in range(segs_half + 1):
        u = k / segs_half
        phi = math.pi - u * theta_apex
        pts.append((yc_left + R * math.cos(phi), z_spring + R * math.sin(phi)))

    yc_right = y_center + a - R
    for k in range(1, segs_half + 1):
        u = k / segs_half
        phi = theta_apex * (1.0 - u)
        pts.append((yc_right + R * math.cos(phi), z_spring + R * math.sin(phi)))

    return pts


# ---------------------------------------------------------------------------
# Ultra-Lean, Film-Reference BMesh Structural Helpers
# ---------------------------------------------------------------------------
def _apply_box_uv_bm(bm, scale: float = 0.095):
    uv_layer = bm.loops.layers.uv.verify()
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


def _apply_continuous_planar_uv_bm(bm, scale: float = 0.16):
    """Seam-free continuous UV projection so smooth meshes share glTF vertices cleanly."""
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        for loop in f.loops:
            co = loop.vert.co
            loop[uv_layer].uv = ((co.x + co.y) * scale, co.z * scale)


def _bm_to_obj(name: str, bm, mat, smooth: bool = False, uv_scale: float = 0.095, continuous_uv: bool = False):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        f.smooth = smooth
    if continuous_uv:
        _apply_continuous_planar_uv_bm(bm, uv_scale)
    else:
        _apply_box_uv_bm(bm, uv_scale)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    me.update()
    return obj


def _bm_add_box(bm, sx: float, sy: float, sz: float, cx: float, cy: float, cz: float, bevel: float = 0.0, segs: int = 1):
    m = Matrix.Translation((cx, cy, cz)) @ Matrix.Diagonal((sx, sy, sz, 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=m)
    if bevel > 0.0:
        vset = set(ret["verts"])
        edges = [e for e in bm.edges if e.verts[0] in vset and e.verts[1] in vset]
        if edges:
            bmesh.ops.bevel(
                bm,
                geom=edges,
                offset=min(bevel, min(sx, sy, sz) * 0.24),
                segments=segs,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )


def _bm_add_outward_box(bm, face_axis: str, sign: float, base_coord: float, proj: float,
                        u0: float, u1: float, z0: float, z1: float, cap_top: bool = True, cap_bot: bool = True):
    """Outward-protruding stone relief block (omits buried back & optional top/bottom faces)."""
    if face_axis == "X":
        x0, x1 = base_coord, base_coord + sign * proj
        a, b = min(x0, x1), max(x0, x1)
        v00 = bm.verts.new((a, u0, z0))
        v10 = bm.verts.new((b, u0, z0))
        v20 = bm.verts.new((b, u1, z0))
        v30 = bm.verts.new((a, u1, z0))
        v01 = bm.verts.new((a, u0, z1))
        v11 = bm.verts.new((b, u0, z1))
        v21 = bm.verts.new((b, u1, z1))
        v31 = bm.verts.new((a, u1, z1))
        bm.faces.new([v00, v10, v11, v01])
        bm.faces.new([v20, v30, v31, v21])
        if sign > 0:
            bm.faces.new([v10, v20, v21, v11])
        else:
            bm.faces.new([v30, v00, v01, v31])
    else:
        y0, y1 = base_coord, base_coord + sign * proj
        a, b = min(y0, y1), max(y0, y1)
        v00 = bm.verts.new((u0, a, z0))
        v10 = bm.verts.new((u1, a, z0))
        v20 = bm.verts.new((u1, b, z0))
        v30 = bm.verts.new((u0, b, z0))
        v01 = bm.verts.new((u0, a, z1))
        v11 = bm.verts.new((u1, a, z1))
        v21 = bm.verts.new((u1, b, z1))
        v31 = bm.verts.new((u0, b, z1))
        bm.faces.new([v10, v20, v21, v11])
        bm.faces.new([v30, v00, v01, v31])
        if sign > 0:
            bm.faces.new([v20, v30, v31, v21])
        else:
            bm.faces.new([v00, v10, v11, v01])
    if cap_top:
        bm.faces.new([v01, v11, v21, v31])
    if cap_bot:
        bm.faces.new([v30, v20, v10, v00])


def _bm_add_tapered_prism(bm, x_center: float, y0: float, y1: float, z0: float, z1: float, xh0: float, xh1: float,
                          y_in_top: float = 0.0, cap_bottom: bool = True, cap_top: bool = True):
    v00 = bm.verts.new((x_center - xh0, y0, z0))
    v10 = bm.verts.new((x_center + xh0, y0, z0))
    v20 = bm.verts.new((x_center + xh0, y1, z0))
    v30 = bm.verts.new((x_center - xh0, y1, z0))
    v01 = bm.verts.new((x_center - xh1, y0 + y_in_top, z1))
    v11 = bm.verts.new((x_center + xh1, y0 + y_in_top, z1))
    v21 = bm.verts.new((x_center + xh1, y1 - y_in_top, z1))
    v31 = bm.verts.new((x_center - xh1, y1 - y_in_top, z1))

    bm.faces.new([v00, v10, v11, v01])
    bm.faces.new([v10, v20, v21, v11])
    bm.faces.new([v20, v30, v31, v21])
    bm.faces.new([v30, v00, v01, v31])
    if cap_bottom:
        bm.faces.new([v30, v20, v10, v00])
    if cap_top:
        bm.faces.new([v01, v11, v21, v31])


def _bm_add_extruded_poly_z(bm, pts_xy, z0: float, z1: float, bevel: float = 0.0):
    vb = [bm.verts.new((x, y, z0)) for (x, y) in pts_xy]
    vt = [bm.verts.new((x, y, z1)) for (x, y) in pts_xy]
    n = len(pts_xy)
    bm.faces.new(list(reversed(vb)))
    bm.faces.new(vt)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([vb[i], vb[j], vt[j], vt[i]])
    if bevel > 0.0:
        vset = set(vb) | set(vt)
        edges = [e for e in bm.edges if e.verts[0] in vset and e.verts[1] in vset]
        bmesh.ops.bevel(
            bm,
            geom=edges,
            offset=bevel,
            segments=1,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )


def _bm_add_strut(bm, p0: Vector, p1: Vector, width_u: float, width_v: float, sides: int = 4, cap_ends: bool = False):
    """Crisp 3-sided or 4-sided structural steel strut between 3D points p0 and p1."""
    diff = p1 - p0
    length = diff.length
    if length < 1e-4:
        return
    z_dir = diff / length
    ref = Vector((0.0, 0.0, 1.0)) if abs(z_dir.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    u_dir = z_dir.cross(ref).normalized()
    v_dir = z_dir.cross(u_dir).normalized()

    hw_u, hw_v = width_u * 0.5, width_v * 0.5
    if sides == 3:
        corners = [
            (hw_u * math.cos(2.0 * math.pi * k / 3.0), hw_v * math.sin(2.0 * math.pi * k / 3.0))
            for k in range(3)
        ]
    else:
        corners = ((-hw_u, -hw_v), (hw_u, -hw_v), (hw_u, hw_v), (-hw_u, hw_v))

    r0 = [bm.verts.new(p0 + u_dir * cu + v_dir * cv) for cu, cv in corners]
    r1 = [bm.verts.new(p1 + u_dir * cu + v_dir * cv) for cu, cv in corners]
    n = len(corners)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([r0[i], r0[j], r1[j], r1[i]])
    if cap_ends:
        bm.faces.new(list(reversed(r0)))
        bm.faces.new(r1)


def _bm_add_swept_box_chain(bm, pts, width_y: float, height_z: float, cap_ends: bool = True):
    if len(pts) < 2:
        return
    hy, hz = width_y * 0.5, height_z * 0.5
    rings = []
    for p in pts:
        rings.append([
            bm.verts.new((p.x, p.y - hy, p.z - hz)),
            bm.verts.new((p.x, p.y + hy, p.z - hz)),
            bm.verts.new((p.x, p.y + hy, p.z + hz)),
            bm.verts.new((p.x, p.y - hy, p.z + hz)),
        ])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(4):
            kn = (k + 1) % 4
            bm.faces.new([r0[k], r0[kn], r1[kn], r1[k]])
    if cap_ends:
        bm.faces.new([rings[0][3], rings[0][2], rings[0][1], rings[0][0]])
        bm.faces.new([rings[-1][0], rings[-1][1], rings[-1][2], rings[-1][3]])


def _bm_add_swept_zigzag_bar(bm, pts, half_w_x: float, half_w_y: float):
    """Continuous 3-sided swept Warren truss zigzag (/\\/\\/\\) sharing elbow vertices."""
    if len(pts) < 2:
        return
    rings = []
    for i, p in enumerate(pts):
        if i == 0:
            t = (pts[1] - pts[0]).normalized()
        elif i == len(pts) - 1:
            t = (pts[-1] - pts[-2]).normalized()
        else:
            t = Vector((1.0, 0.0, 0.0))
        n_xz = Vector((-t.z, 0.0, t.x)).normalized() * half_w_x
        rings.append([
            bm.verts.new(p - n_xz + Vector((0.0, -half_w_y, 0.0))),
            bm.verts.new(p + n_xz + Vector((0.0, -half_w_y, 0.0))),
            bm.verts.new(p + Vector((0.0, half_w_y, 0.0))),
        ])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(3):
            kn = (k + 1) % 3
            bm.faces.new([r0[k], r0[kn], r1[kn], r1[k]])


def _bm_add_cylinder_between(bm, p0: Vector, p1: Vector, r0: float, r1: float = None, segs: int = 6, cap_ends: bool = False):
    if r1 is None:
        r1 = r0
    diff = p1 - p0
    length = diff.length
    if length < 1e-4:
        return
    mid = (p0 + p1) * 0.5
    rot = Vector((0.0, 0.0, 1.0)).rotation_difference(diff.normalized()).to_matrix().to_4x4()
    mat = Matrix.Translation(mid) @ rot
    bmesh.ops.create_cone(
        bm,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=segs,
        radius1=r0,
        radius2=r1,
        depth=length,
        matrix=mat,
    )


def _bm_add_octahedron(bm, center: Vector, radius: float):
    """Smooth 6-vertex octahedron bulb for ultra-lean distant emissive cable necklace lights."""
    cx, cy, cz = center.x, center.y, center.z
    v_top = bm.verts.new((cx, cy, cz + radius))
    v_bot = bm.verts.new((cx, cy, cz - radius))
    ring = [
        bm.verts.new((cx + radius, cy, cz)),
        bm.verts.new((cx, cy + radius, cz)),
        bm.verts.new((cx - radius, cy, cz)),
        bm.verts.new((cx, cy - radius, cz)),
    ]
    for i in range(4):
        j = (i + 1) % 4
        bm.faces.new([ring[i], ring[j], v_top])
        bm.faces.new([ring[j], ring[i], v_bot])


def _bm_add_swept_tri_chain(bm, pts, radius: float):
    """Continuous 3-sided swept handrail/guardrail chain (25% fewer verts than 4-sided box!)."""
    if len(pts) < 2:
        return
    offs = [
        (0.0, radius),
        (radius * 0.866, -radius * 0.5),
        (-radius * 0.866, -radius * 0.5),
    ]
    rings = [
        [bm.verts.new((p.x, p.y + oy, p.z + oz)) for oy, oz in offs]
        for p in pts
    ]
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(3):
            kn = (k + 1) % 3
            bm.faces.new([r0[k], r0[kn], r1[kn], r1[k]])


def _bm_add_lathe_z(bm, cx: float, cy: float, z_base: float, profile_rz, segs: int = 6, cap_bot: bool = False, cap_top: bool = False):
    rings = []
    for r, dz in profile_rz:
        z = z_base + dz
        if r < 1e-4:
            rings.append([bm.verts.new((cx, cy, z))])
        else:
            ring = []
            for s in range(segs):
                a = (2.0 * math.pi * s) / segs
                ring.append(bm.verts.new((cx + r * math.cos(a), cy + r * math.sin(a), z)))
            rings.append(ring)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        if len(r0) == 1 and len(r1) == segs:
            for s in range(segs):
                sn = (s + 1) % segs
                bm.faces.new([r0[0], r1[sn], r1[s]])
        elif len(r0) == segs and len(r1) == 1:
            for s in range(segs):
                sn = (s + 1) % segs
                bm.faces.new([r0[s], r0[sn], r1[0]])
        elif len(r0) == segs and len(r1) == segs:
            for s in range(segs):
                sn = (s + 1) % segs
                bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
    if cap_bot and len(rings[0]) == segs:
        bm.faces.new(list(reversed(rings[0])))
    if cap_top and len(rings[-1]) == segs:
        bm.faces.new(rings[-1])


# ---------------------------------------------------------------------------
# 1. Monumental 84.3m Neo-Gothic Granite Masonry Towers (X = -243m & +243m)
# ---------------------------------------------------------------------------
def build_granite_towers(mats: dict):
    bm_stone = bmesh.new()
    bm_trim = bmesh.new()
    bm_iron = bmesh.new()

    arch_offsets = (-ARCH_CENTER_Y, ARCH_CENTER_Y)

    for tx in (-TOWER_X, TOWER_X):
        # 1A. Stepped Waterline Caisson Plinth with Pointed River Cutwaters (Z = 0..10.0m)
        plinth_tiers = [
            (0.00, 3.60, 8.85, 19.60, 22.80, 0.00),
            (3.60, 7.00, 8.25, 19.00, 21.60, 0.00),
            (7.00, 10.00, 7.75, 18.55, 20.30, 0.00),
        ]
        for z0, z1, xh, yb, yt, bev in plinth_tiers:
            oct_pts = [
                (tx - xh, -yb),
                (tx - xh * 0.36, -yt),
                (tx + xh * 0.36, -yt),
                (tx + xh, -yb),
                (tx + xh, yb),
                (tx + xh * 0.36, yt),
                (tx - xh * 0.36, yt),
                (tx - xh, yb),
            ]
            _bm_add_extruded_poly_z(bm_trim if z0 < 4.0 else bm_stone, oct_pts, z0, z1, bevel=bev)
        _bm_add_box(bm_trim, 16.00, 37.60, 0.42, tx, 0.0, 9.90)

        # 1B. Sub-Deck Solid Monumental Granite Monolith (Z = 10.0..35.4m)
        _bm_add_tapered_prism(
            bm_stone, tx, -18.30, 18.30, 10.00, 35.40,
            tower_x_half(10.0), tower_x_half(35.4), y_in_top=0.30,
        )

        # Sub-deck stepped stone buttresses on BOTH -X and +X faces (2 monumental offsets)
        pier_specs = [
            (-14.90, 6.10),
            (0.00, 6.70),
            (14.90, 6.10),
        ]
        sub_steps = [
            (10.00, 22.00, 1.48),
            (22.00, 34.00, 1.00),
        ]
        for py, pw in pier_specs:
            hw = pw * 0.39
            hw_cap = pw * 0.43
            for z0, z1, proj in sub_steps:
                xh1 = tower_x_half(z1)
                for sx in (-1.0, 1.0):
                    _bm_add_outward_box(
                        bm_stone, "X", sx, tx + sx * (xh1 - 0.15), proj + 0.28,
                        py - hw, py + hw, z0, z1, cap_top=True, cap_bot=False,
                    )
                    _bm_add_outward_box(
                        bm_trim, "X", sx, tx + sx * (xh1 - 0.05), proj + 0.36,
                        py - hw_cap, py + hw_cap, z1 - 0.16, z1 + 0.32, cap_bot=False,
                    )

        # Sub-deck belt course & Bold Beveled Bridge-Seat Cornice (Z = 33.4..35.4m)
        xh_mid = tower_x_half(22.0)
        _bm_add_box(bm_trim, xh_mid * 2.0 + 0.56, 37.00, 0.62, tx, 0.0, 22.00)

        xh_deck = tower_x_half(35.4)
        _bm_add_box(bm_trim, xh_deck * 2.0 + 1.15, 37.30, 0.72, tx, 0.0, 33.90)
        _bm_add_box(bm_trim, xh_deck * 2.0 + 1.65, 37.90, 0.95, tx, 0.0, 34.82)

        # Bearing corbel pedestals under trusses
        for sx in (-1.0, 1.0):
            for cy in TRUSS_YS:
                _bm_add_outward_box(bm_trim, "X", sx, tx + sx * (xh_deck - 0.15), 1.65, cy - 0.70, cy + 0.70, 32.30, 34.85, cap_top=False)

        # 1C. THREE UPPER GRANITE PIERS (Z = 35.4..75.6m)
        z_bot = 35.40
        z_spr = ARCH_SPRING_Z
        z_sp_top = 75.60
        xh_bot = tower_x_half(z_bot)
        xh_spr = tower_x_half(z_spr)
        xh_top = tower_x_half(z_sp_top)

        pier_y_ranges = [
            (-PIER_OUTER_Y1, -PIER_OUTER_Y0),
            (-PIER_CENTER_HY, PIER_CENTER_HY),
            (PIER_OUTER_Y0, PIER_OUTER_Y1),
        ]
        for y0, y1 in pier_y_ranges:
            _bm_add_tapered_prism(bm_stone, tx, y0, y1, z_bot, z_spr, xh_bot, xh_spr, cap_bottom=True, cap_top=False)
            _bm_add_tapered_prism(bm_stone, tx, y0, y1, z_spr, z_sp_top, xh_spr, xh_top, cap_bottom=False, cap_top=True)

        # Molded Granite Impost Capitals wrapping all 3 piers at arch springing line (Z = 60.5..61.7m)
        for y0, y1 in pier_y_ranges:
            yc = (y0 + y1) * 0.5
            yw = y1 - y0
            _bm_add_box(bm_trim, xh_spr * 2.0 + 0.85, yw + 0.55, 0.52, tx, yc, z_spr - 0.72)
            _bm_add_box(bm_trim, xh_spr * 2.0 + 1.30, yw + 0.92, 0.68, tx, yc, z_spr - 0.14)

        # Commemorative Roebling Monument Niche & Bronze Dedication Plaque on Center Pier above promenade!
        for sx in (-1.0, 1.0):
            xh_plq = tower_x_half(44.0)
            _bm_add_outward_box(bm_trim, "X", sx, tx + sx * (xh_plq + 1.15), 0.36, -1.80, 1.80, 41.20, 45.75)
            _bm_add_outward_box(bm_trim, "X", sx, tx + sx * (xh_plq + 1.15), 0.58, -2.05, 2.05, 45.75, 46.30)
            _bm_add_outward_box(bm_iron, "X", sx, tx + sx * (xh_plq + 1.48), 0.14, -1.25, 1.25, 41.80, 44.90)

        # 1D. TWO TRUE OPEN POINTED GOTHIC ARCHES + SPANDREL WALLS (24 smooth segs/arch!)
        for ay in arch_offsets:
            arch_pts = gothic_arch_points(ay, ARCH_HALF_SPAN, ARCH_SPRING_Z, ARCH_APEX_Z, ARCH_SEGS_HALF)
            n_pts = len(arch_pts)

            west_arch_v, east_arch_v, west_top_v, east_top_v = [], [], [], []
            for (y, z) in arch_pts:
                xh = tower_x_half(z)
                west_arch_v.append(bm_stone.verts.new((tx - xh, y, z)))
                east_arch_v.append(bm_stone.verts.new((tx + xh, y, z)))
                west_top_v.append(bm_stone.verts.new((tx - xh_top, y, z_sp_top)))
                east_top_v.append(bm_stone.verts.new((tx + xh_top, y, z_sp_top)))

            for k in range(n_pts - 1):
                bm_stone.faces.new([west_arch_v[k], west_arch_v[k + 1], west_top_v[k + 1], west_top_v[k]])
                bm_stone.faces.new([east_arch_v[k + 1], east_arch_v[k], east_top_v[k], east_top_v[k + 1]])
                bm_stone.faces.new([west_arch_v[k + 1], west_arch_v[k], east_arch_v[k], east_arch_v[k + 1]])
                bm_stone.faces.new([west_top_v[k], west_top_v[k + 1], east_top_v[k + 1], east_top_v[k]])

            # Outward radial normals in (y, z) plane along the 24-segment pointed arch curve
            normals_yz = []
            for k in range(n_pts):
                if k == ARCH_SEGS_HALF:
                    normals_yz.append((0.0, 1.0))
                    continue
                if k == 0:
                    dy, dz = arch_pts[1][0] - arch_pts[0][0], arch_pts[1][1] - arch_pts[0][1]
                elif k == n_pts - 1:
                    dy, dz = arch_pts[-1][0] - arch_pts[-2][0], arch_pts[-1][1] - arch_pts[-2][1]
                else:
                    dy, dz = arch_pts[k + 1][0] - arch_pts[k - 1][0], arch_pts[k + 1][1] - arch_pts[k - 1][1]
                ln = math.hypot(dy, dz) + 1e-8
                ny, nz = -dz / ln, dy / ln
                if ny * (arch_pts[k][0] - ay) + nz * (arch_pts[k][1] - ARCH_SPRING_Z) < 0:
                    ny, nz = -ny, -nz
                normals_yz.append((ny, nz))

            # Bold Proud Carved Granite Voussoir Archivolt Ring with Deep Inner Soffit Reveal!
            r_in, r_out, x_back, x_proj = -0.10, 1.08, -0.75, 0.46
            for sx in (-1.0, 1.0):
                ring_in_f, ring_out_f, ring_in_b, ring_out_b = [], [], [], []
                for k, (y, z) in enumerate(arch_pts):
                    ny, nz = normals_yz[k]
                    scale_apex = 1.38 if k == ARCH_SEGS_HALF else 1.0
                    yi, zi = y + ny * r_in * scale_apex, z + nz * r_in * scale_apex
                    yo, zo = y + ny * r_out * scale_apex, min(z_sp_top - 0.15, z + nz * r_out * scale_apex)
                    xh_i, xh_o = tower_x_half(zi), tower_x_half(zo)
                    ring_in_f.append(bm_trim.verts.new((tx + sx * (xh_i + x_proj), yi, zi)))
                    ring_out_f.append(bm_trim.verts.new((tx + sx * (xh_o + x_proj), yo, zo)))
                    ring_in_b.append(bm_trim.verts.new((tx + sx * (xh_i + x_back), yi, zi)))
                    ring_out_b.append(bm_trim.verts.new((tx + sx * (xh_o + x_back), yo, zo)))

                for k in range(n_pts - 1):
                    if sx > 0:
                        bm_trim.faces.new([ring_in_f[k], ring_out_f[k], ring_out_f[k + 1], ring_in_f[k + 1]])
                        bm_trim.faces.new([ring_out_f[k], ring_out_b[k], ring_out_b[k + 1], ring_out_f[k + 1]])
                        bm_trim.faces.new([ring_in_b[k], ring_in_f[k], ring_in_f[k + 1], ring_in_b[k + 1]])
                    else:
                        bm_trim.faces.new([ring_out_f[k], ring_in_f[k], ring_in_f[k + 1], ring_out_f[k + 1]])
                        bm_trim.faces.new([ring_out_b[k], ring_out_f[k], ring_out_f[k + 1], ring_out_b[k + 1]])
                        bm_trim.faces.new([ring_in_f[k], ring_in_b[k], ring_in_b[k + 1], ring_in_f[k + 1]])

            # Sculpted Prominent Gothic Keystone crowning the pointed apex on BOTH +/-X faces!
            xh_apex = tower_x_half(ARCH_APEX_Z + 0.65)
            for sx in (-1.0, 1.0):
                _bm_add_outward_box(
                    bm_trim, "X", sx, tx + sx * (xh_apex - 0.05), 0.78,
                    ay - 0.56, ay + 0.56, ARCH_APEX_Z - 0.25, ARCH_APEX_Z + 1.65,
                )

            # Vertical stone jamb border strips lining the Gothic arch piers
            for side_y in (-ARCH_HALF_SPAN, ARCH_HALF_SPAN):
                jy = ay + side_y
                sign_in = -1.0 if side_y > 0 else 1.0
                for sx in (-1.0, 1.0):
                    p0 = Vector((tx + sx * (xh_bot + 0.14), jy - sign_in * 0.32, z_bot + 0.2))
                    p1 = Vector((tx + sx * (xh_spr + 0.14), jy - sign_in * 0.32, z_spr - 0.8))
                    _bm_add_strut(bm_trim, p0, p1, 0.42, 0.56, sides=4, cap_ends=False)

        # 1E. Multi-Stepped Granite Buttresses on ALL 3 Upper Piers & Flank Bays
        upper_buttress_steps = [
            (35.40, 50.00, 1.36, 0.64),
            (50.00, 62.00, 1.00, 0.56),
            (62.00, 75.60, 0.68, 0.50),
        ]
        for py, pw in pier_specs:
            for z0, z1, proj, wr in upper_buttress_steps:
                xh1 = tower_x_half(z1)
                hw = pw * wr * 0.5
                for sx in (-1.0, 1.0):
                    _bm_add_outward_box(
                        bm_stone, "X", sx, tx + sx * (xh1 - 0.15), proj + 0.30,
                        py - hw, py + hw, z0, z1, cap_top=True, cap_bot=False,
                    )
                    if z1 < 75.0:
                        _bm_add_outward_box(
                            bm_trim, "X", sx, tx + sx * (xh1 - 0.05), proj + 0.36,
                            py - hw - 0.18, py + hw + 0.18, z1 - 0.14, z1 + 0.30, cap_bot=False,
                        )

        # North & South Outer Flank Articulation (Y = +/-18.0m): stringcourses + vertical pilasters
        for sy in (-1.0, 1.0):
            yf = sy * PIER_OUTER_Y1
            for zb in (50.00, 62.00):
                xhb = tower_x_half(zb)
                _bm_add_outward_box(bm_trim, "Y", sy, yf - sy * 0.06, 0.48, tx - xhb - 0.20, tx + xhb + 0.20, zb - 0.28, zb + 0.28)
            for frac in (-0.82, 0.0, 0.82):
                p0 = Vector((tx + frac * xh_bot, yf + sy * 0.24, z_bot))
                p1 = Vector((tx + frac * xh_top, yf + sy * 0.24, z_sp_top))
                _bm_add_strut(bm_trim, p0, p1, 0.95, 0.62, sides=4, cap_ends=False)

        # 1F. Deeply Molded Neo-Gothic Granite Crown Cornice, Corbels & Attic (Z = 75.6..84.30m)
        _bm_add_box(bm_trim, xh_top * 2.0 + 0.55, 36.50, 0.72, tx, 0.0, 75.96)
        _bm_add_box(bm_stone, xh_top * 2.0 + 0.15, 36.20, 1.85, tx, 0.0, 77.22)

        # Bold Sculpted Neo-Gothic Corbel / Machicolation Brackets wrapping ALL FOUR sides!
        n_corb_y = 13
        for i in range(n_corb_y):
            cy = -17.30 + (34.60 * i) / (n_corb_y - 1)
            for sx in (-1.0, 1.0):
                _bm_add_outward_box(bm_trim, "X", sx, tx + sx * xh_top, 0.98, cy - 0.38, cy + 0.38, 76.45, 78.10, cap_top=False)
        n_corb_x = 4
        for i in range(n_corb_x):
            cx = tx - 4.50 + (9.00 * i) / (n_corb_x - 1)
            for sy in (-1.0, 1.0):
                _bm_add_outward_box(bm_trim, "Y", sy, sy * 18.00, 0.98, cx - 0.38, cx + 0.38, 76.45, 78.10, cap_top=False)

        # 3-Tier Boldly Overhanging Deeply Molded Granite Cornice (Z = 78.1..80.8m)
        _bm_add_box(bm_trim, 13.40, 37.60, 0.80, tx, 0.0, 78.50)
        _bm_add_box(bm_trim, 14.35, 38.65, 0.95, tx, 0.0, 79.375)
        _bm_add_box(bm_trim, 14.95, 39.25, 0.95, tx, 0.0, 80.325)

        # Recessed Upper Attic Story & Battlement Parapet with 4 Cable Saddle Troughs (Z = 80.8..84.30m)
        _bm_add_box(bm_stone, 12.60, 37.00, 1.25, tx, 0.0, 81.425)

        attic_segments_y = [
            (-18.40, -13.45),
            (-11.75, -3.65),
            (-1.95, 1.95),
            (3.65, 11.75),
            (13.45, 18.40),
        ]
        for y0, y1 in attic_segments_y:
            yc = (y0 + y1) * 0.5
            yw = y1 - y0
            _bm_add_box(bm_stone, 12.20, yw, 1.70, tx, yc, 82.90)
            # Molded granite coping cap reaching EXACT Z = 84.30m!
            _bm_add_box(bm_trim, 12.70, yw + 0.24, 0.55, tx, yc, 84.025)

        # Crisp vertical stone attic parapet pilasters on +/-X faces
        for py_pil in (-17.5, -14.2, -10.8, -7.6, -4.4, 0.0, 4.4, 7.6, 10.8, 14.2, 17.5):
            for sx in (-1.0, 1.0):
                _bm_add_outward_box(bm_trim, "X", sx, tx + sx * 6.08, 0.36, py_pil - 0.36, py_pil + 0.36, 80.85, 83.75, cap_top=False, cap_bot=False)

        # 1G. FOUR HEAVY CAST-IRON CABLE SADDLES & ROLLER HOUSINGS ON EACH TOWER
        for cy in CABLE_YS:
            _bm_add_box(bm_iron, 7.40, 1.56, 1.85, tx, cy, 82.96)
            for sx in (-1.0, 1.0):
                _bm_add_outward_box(bm_iron, "X", sx, tx + sx * 5.40, 0.72, cy - 0.55, cy + 0.55, 78.90, 82.50, cap_top=False, cap_bot=False)

    _bm_to_obj("BrooklynBridge_Towers_Granite", bm_stone, mats["granite"], smooth=False, uv_scale=0.095)
    _bm_to_obj("BrooklynBridge_Towers_Trim", bm_trim, mats["granite_trim"], smooth=False, uv_scale=0.105)
    _bm_to_obj("BrooklynBridge_Towers_Saddles", bm_iron, mats["iron_dark"], smooth=False, uv_scale=0.14)


# ---------------------------------------------------------------------------
# 2. Monumental Granite Masonry Anchorages (X = +/-492.0m .. +/-520.0m)
# ---------------------------------------------------------------------------
def build_granite_anchorages(mats: dict):
    bm_stone = bmesh.new()
    bm_trim = bmesh.new()
    bm_iron = bmesh.new()

    for side_x in (-1.0, 1.0):
        x_in = side_x * ANCHOR_FACE_X
        x_out = side_x * HALF_SPAN
        xc = (x_in + x_out) * 0.5
        xlen = abs(x_out - x_in)
        z_sub_top = deck_z(x_out) - 0.45

        # Stepped Rusticated Granite Foundation Plinth (Z = 0.00..4.00m)
        _bm_add_box(bm_trim, xlen, 35.80, 2.20, xc, 0.0, 1.10)
        _bm_add_box(bm_stone, xlen - 0.60, 34.80, 1.80, xc, 0.0, 3.10)
        _bm_add_box(bm_stone, xlen - 1.00, 34.00, z_sub_top - 4.00, xc, 0.0, (4.00 + z_sub_top) * 0.5)

        # Belt course & bridge-seat cornice
        _bm_add_box(bm_trim, xlen - 0.40, 34.70, 0.70, xc, 0.0, 14.50)
        _bm_add_box(bm_trim, xlen - 0.20, 35.20, 1.10, xc, 0.0, z_sub_top - 0.35)

        # Flank pilasters on North/South walls
        for sy in (-1.0, 1.0):
            for dx in (-11.0, -3.8, 3.8, 11.0):
                _bm_add_outward_box(bm_trim, "Y", sy, sy * 16.95, 0.95, xc + dx - 1.10, xc + dx + 1.10, 4.00, z_sub_top - 0.30, cap_top=False, cap_bot=False)

        # River-facing stone buttresses below the 3 cable anchor bastions
        for py, pw in ((-14.6, 5.2), (0.0, 6.4), (14.6, 5.2)):
            _bm_add_outward_box(bm_stone, "X", -side_x, x_in + side_x * 0.35, 1.35, py - pw * 0.5, py + pw * 0.5, 4.00, z_sub_top, cap_bot=False)

        # Three Upper Granite Cable-Anchor Bastions flanking the two open roadways
        anchor_piers = [
            (-17.00, -11.90),
            (-3.45, 3.45),
            (11.90, 17.00),
        ]
        z_bastion_top = 33.40
        for y0, y1 in anchor_piers:
            yc = (y0 + y1) * 0.5
            yw = y1 - y0
            _bm_add_box(bm_stone, xlen - 1.20, yw, z_bastion_top - z_sub_top, xc, yc, (z_sub_top + z_bastion_top) * 0.5)
            _bm_add_box(bm_trim, xlen - 0.35, yw + 0.72, 0.85, xc, yc, z_bastion_top + 0.32)
            _bm_add_box(bm_trim, xlen - 1.00, yw + 0.16, 0.55, xc, yc, z_bastion_top + 0.95)

        # FOUR Heavy Cast-Iron Cable Entry Portals on River-Facing Wall
        z_cable_entry = cable_z(x_in)
        for cy in CABLE_YS:
            _bm_add_outward_box(bm_trim, "X", -side_x, x_in + side_x * 0.40, 1.15, cy - 1.18, cy + 1.18, z_cable_entry - 1.55, z_cable_entry + 1.55)
            _bm_add_cylinder_between(
                bm_iron,
                Vector((x_in - side_x * 1.4, cy, cable_z(x_in - side_x * 1.4))),
                Vector((x_in + side_x * 0.8, cy, cable_z(x_in + side_x * 0.8))),
                CABLE_RADIUS + 0.18,
                CABLE_RADIUS + 0.24,
                segs=12,
                cap_ends=True,
            )

    _bm_to_obj("BrooklynBridge_Anchorages_Granite", bm_stone, mats["granite"], smooth=False, uv_scale=0.095)
    _bm_to_obj("BrooklynBridge_Anchorages_Trim", bm_trim, mats["granite_trim"], smooth=False, uv_scale=0.105)
    _bm_to_obj("BrooklynBridge_Anchorages_Portals", bm_iron, mats["iron_dark"], smooth=True, uv_scale=0.18, continuous_uv=True)


# ---------------------------------------------------------------------------
# 3. Four Massive Steel Catenary Main Suspension Cables + Clamp Bands + Necklace Lights
# ---------------------------------------------------------------------------
def _apply_seamless_uv_to_obj(obj, scale: float = 0.24):
    """Replace box-projected UVs on swept cylindrical cables with fine seam-free continuous UVs."""
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_layer = me.uv_layers.active.data
    verts = me.vertices
    for poly in me.polygons:
        for li in poly.loop_indices:
            co = verts[me.loops[li].vertex_index].co
            uv_layer[li].uv = ((co.x + co.y) * scale, co.z * scale)
    me.update()


def build_main_catenary_cables(mats: dict):
    """
    Uses `_common.add_catenary_cable` (radius = 0.45m, 24 radial segments) for all 4 main
    suspension cables draping gracefully over both 84.3m tower saddles down to midspan (Z=43m)
    and back to anchorages, plus cast-iron clamp collars and glowing NYC cable necklace lights!
    """
    main_sag = CABLE_Z_SADDLE - CABLE_Z_MID  # 40.00m

    for idx, cy in enumerate(CABLE_YS):
        c_mid = add_catenary_cable(
            f"BB_MainCable_Center_{idx}",
            (-TOWER_X, cy, CABLE_Z_SADDLE),
            (TOWER_X, cy, CABLE_Z_SADDLE),
            sag=main_sag,
            radius=CABLE_RADIUS,
            mat=mats["steel_cable"],
            steps=18,
            radial_segs=24,
        )
        c_west = add_catenary_cable(
            f"BB_MainCable_West_{idx}",
            (-CABLE_ANCHOR_X, cy, CABLE_Z_ANCHOR),
            (-TOWER_X, cy, CABLE_Z_SADDLE),
            sag=SIDE_SPAN_SAG,
            radius=CABLE_RADIUS,
            mat=mats["steel_cable"],
            steps=10,
            radial_segs=24,
        )
        c_east = add_catenary_cable(
            f"BB_MainCable_East_{idx}",
            (TOWER_X, cy, CABLE_Z_SADDLE),
            (CABLE_ANCHOR_X, cy, CABLE_Z_ANCHOR),
            sag=SIDE_SPAN_SAG,
            radius=CABLE_RADIUS,
            mat=mats["steel_cable"],
            steps=10,
            radial_segs=24,
        )
        for c_obj in (c_mid, c_west, c_east):
            _apply_seamless_uv_to_obj(c_obj, scale=0.24)

    # Cast-iron cable clamp collars & iconic NYC glowing cable necklace lights (every 36m!)
    bm_bands = bmesh.new()
    bm_necklace = bmesh.new()

    clamp_xs = get_suspender_xs()[::2]  # 26 longitudinal stations x 4 cables = 104 fixtures
    for sx in clamp_xs:
        zc = cable_z(sx)
        slope = cable_slope_dz_dx(sx)
        tan = Vector((1.0, 0.0, slope)).normalized()
        for cy in CABLE_YS:
            p_mid = Vector((sx, cy, zc))
            _bm_add_cylinder_between(
                bm_bands,
                p_mid - tan * 0.38,
                p_mid + tan * 0.38,
                CABLE_RADIUS + 0.11,
                CABLE_RADIUS + 0.11,
                segs=5,
                cap_ends=False,
            )
            p_light = p_mid + Vector((0.0, 0.0, CABLE_RADIUS + 0.24))
            # Smooth 6-vert octahedron emissive bulb (ultra-lean, reads crisp & round at 22cm!)
            _bm_add_octahedron(bm_necklace, p_light, 0.24)

    _bm_to_obj("BrooklynBridge_CableBands", bm_bands, mats["iron_dark"], smooth=True, uv_scale=0.18, continuous_uv=True)
    _bm_to_obj("BrooklynBridge_NecklaceLights", bm_necklace, mats["lamp_glow"], smooth=True, uv_scale=0.20, continuous_uv=True)


# ---------------------------------------------------------------------------
# 4. Dense Vertical Steel Suspender Ropes (every 18m) + Roebling Diagonal Stays
# ---------------------------------------------------------------------------
def get_suspender_xs():
    """Exact 18.0m longitudinal stations aligned with the Warren truss structural grid."""
    xs = []
    for k in range(-13, 13):
        xs.append((k + 0.5) * 18.0)
    for side in (-1.0, 1.0):
        for m in range(1, 14):
            x = side * (TOWER_X + m * 18.0)
            if abs(x) <= ANCHOR_FACE_X - 10.0:
                xs.append(x)
    return sorted(xs)


def build_suspenders_and_roebling_stays(mats: dict):
    """
    208 vertical steel suspender ropes every 18.0 m across all 4 cable planes +
    144 iconic John Roebling radiating diagonal wire-rope stays fanning from both tower tops!
    """
    bm_ropes = bmesh.new()

    for sx in get_suspender_xs():
        zc = cable_z(sx)
        zd = deck_z(sx)
        for idx, cy in enumerate(CABLE_YS):
            ty = TRUSS_YS[idx]
            z_top = zc - CABLE_RADIUS * 0.65
            z_bot = zd + (2.65 if abs(ty) > 6.0 else 3.55)
            if z_top <= z_bot + 0.45:
                z_bot = zd + 0.10
            _bm_add_cylinder_between(
                bm_ropes,
                Vector((sx, cy, z_top)),
                Vector((sx, ty, z_bot)),
                0.115, 0.115, segs=4, cap_ends=False,
            )

    n_stays_dir = 9
    for tx in (-TOWER_X, TOWER_X):
        for dir_x in (-1.0, 1.0):
            for s_idx in range(n_stays_dir):
                dist = (s_idx + 1) * 18.0
                x_land = tx + dir_x * dist
                if abs(x_land) >= ANCHOR_FACE_X - 8.0:
                    continue
                z_anchor = 79.20 + 3.20 * (s_idx / max(1, n_stays_dir - 1))
                x_anchor = tx + dir_x * 5.70
                zd_land = deck_z(x_land)
                for idx, cy in enumerate(CABLE_YS):
                    ty = TRUSS_YS[idx]
                    z_land = zd_land + (2.70 if abs(ty) > 6.0 else 3.60)
                    _bm_add_cylinder_between(
                        bm_ropes,
                        Vector((x_anchor, cy, z_anchor)),
                        Vector((x_land, ty, z_land)),
                        0.088, 0.088, segs=4, cap_ends=False,
                    )

    _bm_to_obj("BrooklynBridge_Suspenders_And_Stays", bm_ropes, mats["steel_cable"], smooth=True, uv_scale=0.22, continuous_uv=True)


# ---------------------------------------------------------------------------
# 5. Multi-Layered Steel Stiffening Warren Truss Deck & Twin Roadways
# ---------------------------------------------------------------------------
def build_truss_deck_and_roadways(mats: dict):
    bm_road = bmesh.new()
    bm_truss_flat = bmesh.new()
    bm_truss_web = bmesh.new()
    bm_iron = bmesh.new()

    def build_xs(xa: float, xb: float, step: float):
        n = max(1, int(round((xb - xa) / step)))
        return [xa + (xb - xa) * (k / n) for k in range(n + 1)]

    # 5A. Continuous Cambered Twin Roadways (X = -520m .. +520m)
    road_ranges = [
        (-HALF_SPAN, -ANCHOR_FACE_X, True, 28.0),
        (-ANCHOR_FACE_X, -TOWER_X - 7.5, False, 36.0),
        (-TOWER_X - 7.5, -TOWER_X + 7.5, True, 15.0),
        (-TOWER_X + 7.5, TOWER_X - 7.5, False, 36.0),
        (TOWER_X - 7.5, TOWER_X + 7.5, True, 15.0),
        (TOWER_X + 7.5, ANCHOR_FACE_X, False, 36.0),
        (ANCHOR_FACE_X, HALF_SPAN, True, 28.0),
    ]
    for xa, xb, narrow, step in road_ranges:
        xs = build_xs(xa, xb, step)
        ya_s, yb_s = (-11.78, -3.45) if narrow else (-12.35, -3.42)
        ya_n, yb_n = (3.45, 11.78) if narrow else (3.42, 12.35)

        for y0, y1 in ((ya_s, yb_s), (ya_n, yb_n)):
            rings = []
            for x in xs:
                z = deck_z(x)
                rings.append([
                    bm_road.verts.new((x, y0, z - 0.65)),
                    bm_road.verts.new((x, y1, z - 0.65)),
                    bm_road.verts.new((x, y1, z)),
                    bm_road.verts.new((x, y0, z)),
                ])
            for i in range(len(rings) - 1):
                r0, r1 = rings[i], rings[i + 1]
                for k in range(4):
                    kn = (k + 1) % 4
                    bm_road.faces.new([r0[k], r0[kn], r1[kn], r1[k]])
            bm_road.faces.new([rings[0][3], rings[0][2], rings[0][1], rings[0][0]])
            bm_road.faces.new([rings[-1][0], rings[-1][1], rings[-1][2], rings[-1][3]])

        if not narrow:
            rings_c = []
            for x in xs:
                zc = deck_z(x) - 0.18
                rings_c.append([
                    bm_road.verts.new((x, -3.42, zc - 0.45)),
                    bm_road.verts.new((x, 3.42, zc - 0.45)),
                    bm_road.verts.new((x, 3.42, zc)),
                    bm_road.verts.new((x, -3.42, zc)),
                ])
            for i in range(len(rings_c) - 1):
                r0, r1 = rings_c[i], rings_c[i + 1]
                bm_road.faces.new([r0[2], r0[3], r1[3], r1[2]])
                bm_road.faces.new([r0[0], r0[1], r1[1], r1[0]])

    # 5B. FOUR Continuous Longitudinal Steel Stiffening Warren Trusses
    span_ranges = [
        (-ANCHOR_FACE_X + 1.0, -TOWER_X - 7.0),
        (-TOWER_X + 7.0, TOWER_X - 7.0),
        (TOWER_X + 7.0, ANCHOR_FACE_X - 1.0),
    ]

    for xa, xb in span_ranges:
        chord_xs = build_xs(xa, xb, 48.0)
        # 13.5m half-bay pitch -> stately classic Warren equilateral triangles (/\/\/\/\)!
        n_half_bays = max(4, int(round((xb - xa) / 13.5)))
        if n_half_bays % 2 != 0:
            n_half_bays += 1
        web_xs = [xa + (xb - xa) * (k / n_half_bays) for k in range(n_half_bays + 1)]

        for ty in TRUSS_YS:
            is_outer = abs(ty) > 6.0
            h_top = 2.75 if is_outer else (PROM_ELEV - 0.25)
            h_bot = -1.65

            # Swept continuous top & bottom longitudinal steel box chords
            _bm_add_swept_box_chain(bm_truss_flat, [Vector((x, ty, deck_z(x) + h_top)) for x in chord_xs], 0.46, 0.48)
            _bm_add_swept_box_chain(bm_truss_flat, [Vector((x, ty, deck_z(x) + h_bot)) for x in chord_xs], 0.50, 0.52)

            # Continuous swept Warren truss zigzag diagonal webbing (/\/\/\/\)!
            zigzag_pts = []
            for k, wx in enumerate(web_xs):
                wz = deck_z(wx) + (h_bot if (k % 2 == 0) else h_top)
                zigzag_pts.append(Vector((wx, ty, wz)))
            _bm_add_swept_zigzag_bar(bm_truss_web, zigzag_pts, 0.16, 0.14)

            # Vertical truss posts at every full Warren bay node (even indices)
            for k in range(0, len(web_xs), 2):
                wx = web_xs[k]
                zd = deck_z(wx)
                _bm_add_strut(bm_truss_web, Vector((wx, ty, zd + h_bot)), Vector((wx, ty, zd + h_top)), 0.34, 0.34, sides=3)

        # 5C. Under-Deck Transverse Steel Floor Beams & Horizontal Wind X-Bracing!
        for k in range(0, len(web_xs), 2):
            wx = web_xs[k]
            zd = deck_z(wx)
            _bm_add_strut(bm_truss_web, Vector((wx, -13.00, zd - 1.25)), Vector((wx, 13.00, zd - 1.25)), 0.62, 0.92, sides=3)
            if k % 4 == 0 and k + 4 < len(web_xs):
                wx2 = web_xs[k + 4]
                zd2 = deck_z(wx2)
                _bm_add_strut(bm_truss_web, Vector((wx, -12.30, zd - 1.50)), Vector((wx2, 12.30, zd2 - 1.50)), 0.22, 0.22, sides=3)
                _bm_add_strut(bm_truss_web, Vector((wx, 12.30, zd - 1.50)), Vector((wx2, -12.30, zd2 - 1.50)), 0.22, 0.22, sides=3)

        # 5D. Iconic Overhead Steel Roadway Portal Cross-Girders with Knee Braces (every ~66m!)
        for k in range(4, len(web_xs) - 3, 6):
            wx = web_xs[k]
            zd = deck_z(wx)
            z_ov = zd + 5.60
            for sy in (-1.0, 1.0):
                y_in, y_out = sy * 3.00, sy * 12.60
                _bm_add_strut(bm_truss_web, Vector((wx, y_out, zd + 2.65)), Vector((wx, y_out, z_ov + 0.20)), 0.34, 0.34, sides=3)
                _bm_add_strut(bm_truss_web, Vector((wx, y_in, zd + PROM_ELEV - 0.30)), Vector((wx, y_in, z_ov + 0.20)), 0.34, 0.34, sides=3)
                _bm_add_strut(bm_truss_web, Vector((wx, y_in, z_ov)), Vector((wx, y_out, z_ov)), 0.38, 0.44, sides=3)
                _bm_add_strut(bm_truss_web, Vector((wx, y_out, zd + 3.85)), Vector((wx, y_out - sy * 1.95, z_ov - 0.05)), 0.22, 0.24, sides=3)
                _bm_add_strut(bm_truss_web, Vector((wx, y_in, zd + 3.85)), Vector((wx, y_in + sy * 1.95, z_ov - 0.05)), 0.22, 0.24, sides=3)

        # Continuous outer roadway guardrails along Y = +/-12.92m
        for sy in (-1.0, 1.0):
            _bm_add_swept_tri_chain(bm_iron, [Vector((x, sy * 12.92, deck_z(x) + 1.05)) for x in chord_xs], 0.11)

    _bm_to_obj("BrooklynBridge_Roadway_Deck", bm_road, mats["roadway"], smooth=False, uv_scale=0.10)
    _bm_to_obj("BrooklynBridge_TrussChords", bm_truss_flat, mats["steel_truss"], smooth=False, uv_scale=0.18)
    _bm_to_obj("BrooklynBridge_TrussWebbing", bm_truss_web, mats["steel_truss"], smooth=True, uv_scale=0.18, continuous_uv=True)
    _bm_to_obj("BrooklynBridge_DeckGuardrails", bm_iron, mats["iron_dark"], smooth=True, uv_scale=0.18, continuous_uv=True)


# ---------------------------------------------------------------------------
# 6. Elevated Central Timber Pedestrian Promenade, Railings & Vintage Lamps
# ---------------------------------------------------------------------------
def build_timber_promenade_and_lamps(mats: dict):
    bm_wood = bmesh.new()
    bm_steel = bmesh.new()
    bm_iron = bmesh.new()
    bm_glow = bmesh.new()

    def add_walkway_strip(xs, ys_south, ys_north, rail_s: bool = True, rail_n: bool = True, post_every: int = 1):
        rings = []
        th = 0.34
        for x, y0, y1 in zip(xs, ys_south, ys_north):
            z = prom_z(x)
            rings.append([
                bm_wood.verts.new((x, y0, z - th)),
                bm_wood.verts.new((x, y1, z - th)),
                bm_wood.verts.new((x, y1, z)),
                bm_wood.verts.new((x, y0, z)),
            ])
        for i in range(len(rings) - 1):
            r0, r1 = rings[i], rings[i + 1]
            for k in range(4):
                kn = (k + 1) % 4
                bm_wood.faces.new([r0[k], r0[kn], r1[kn], r1[k]])
        bm_wood.faces.new([rings[0][3], rings[0][2], rings[0][1], rings[0][0]])
        bm_wood.faces.new([rings[-1][0], rings[-1][1], rings[-1][2], rings[-1][3]])

        # Continuous steel edge stringers supporting the timber planks
        _bm_add_swept_box_chain(bm_steel, [Vector((x, y0, prom_z(x) - 0.24)) for x, y0 in zip(xs, ys_south)], 0.22, 0.42, cap_ends=False)
        _bm_add_swept_box_chain(bm_steel, [Vector((x, y1, prom_z(x) - 0.24)) for x, y1 in zip(xs, ys_north)], 0.22, 0.42, cap_ends=False)

        rail_sets = []
        if rail_s:
            rail_sets.append([y + 0.12 for y in ys_south])
        if rail_n:
            rail_sets.append([y - 0.12 for y in ys_north])

        for ry_list in rail_sets:
            _bm_add_swept_tri_chain(bm_iron, [Vector((x, y, prom_z(x) + 1.18)) for x, y in zip(xs, ry_list)], 0.08)
            _bm_add_swept_tri_chain(bm_iron, [Vector((x, y, prom_z(x) + 0.62)) for x, y in zip(xs, ry_list)], 0.055)
            for idx in range(0, len(xs), post_every):
                px, py = xs[idx], ry_list[idx]
                pz = prom_z(px)
                _bm_add_strut(bm_iron, Vector((px, py, pz)), Vector((px, py, pz + 1.22)), 0.10, 0.10, sides=3)

    def add_straight_promenade(xa: float, xb: float):
        n = max(2, int(round((xb - xa) / 36.0)))
        xs = [xa + (xb - xa) * (k / n) for k in range(n + 1)]
        add_walkway_strip(xs, [-2.68] * len(xs), [2.68] * len(xs), True, True, post_every=1)
        for x in xs:
            zp = prom_z(x)
            _bm_add_strut(bm_steel, Vector((x, -3.05, zp - 0.45)), Vector((x, 3.05, zp - 0.45)), 0.28, 0.34, sides=3)

    add_straight_promenade(-ANCHOR_FACE_X + 1.0, -TOWER_X - 15.0)
    add_straight_promenade(-TOWER_X + 15.0, TOWER_X - 15.0)
    add_straight_promenade(TOWER_X + 15.0, ANCHOR_FACE_X - 1.0)

    # Flared Observation Balconies & Cantilevered Side Walkways around BOTH Granite Towers!
    for tx in (-TOWER_X, TOWER_X):
        add_walkway_strip(
            [tx - 15.0, tx - 10.5, tx - 7.3],
            [-2.68, -5.25, -5.25],
            [2.68, 5.25, 5.25],
            True, True, post_every=1,
        )
        add_walkway_strip(
            [tx + 7.3, tx + 10.5, tx + 15.0],
            [-5.25, -5.25, -2.68],
            [5.25, 5.25, 2.68],
            True, True, post_every=1,
        )
        for sy in (-1.0, 1.0):
            ya, yb = (min(sy * 3.46, sy * 5.25), max(sy * 3.46, sy * 5.25))
            add_walkway_strip(
                [tx - 7.4, tx + 7.4],
                [ya, ya],
                [yb, yb],
                rail_s=(sy < 0), rail_n=(sy > 0), post_every=1,
            )
            zp = prom_z(tx)
            for bx in (tx - 5.0, tx + 5.0):
                _bm_add_strut(bm_steel, Vector((bx, sy * 3.35, zp - 1.80)), Vector((bx, sy * 5.15, zp - 0.30)), 0.26, 0.28, sides=3)

    # 32 Sculpted Lathe-Revolved Vintage Cast-Iron NYC Bridge Lamps + Smooth Warm Globes!
    lamp_post_profile = [
        (0.22, 0.00),
        (0.14, 0.56),
        (0.08, 3.12),
        (0.26, 3.32),
    ]
    lamp_cap_profile = [
        (0.35, 3.88),
        (0.00, 4.42),
    ]
    lamp_globe_profile = [
        (0.00, 3.24),
        (0.27, 3.40),
        (0.31, 3.60),
        (0.25, 3.80),
        (0.00, 3.92),
    ]

    def add_vintage_lamp(lx: float, ly: float, lz: float):
        _bm_add_lathe_z(bm_iron, lx, ly, lz, lamp_post_profile, segs=6, cap_bot=False, cap_top=False)
        _bm_add_lathe_z(bm_iron, lx, ly, lz, lamp_cap_profile, segs=6, cap_bot=False, cap_top=False)
        _bm_add_lathe_z(bm_glow, lx, ly, lz, lamp_globe_profile, segs=6, cap_bot=False, cap_top=False)

    lamp_xs = [
        -459.0, -369.0, -297.0,
        -189.0, -117.0, -45.0,
        45.0, 117.0, 189.0,
        297.0, 369.0, 459.0,
    ]
    for lx in lamp_xs:
        zp = prom_z(lx)
        for sy in (-1.0, 1.0):
            add_vintage_lamp(lx, sy * 2.55, zp)

    for tx in (-TOWER_X, TOWER_X):
        for dx in (-10.2, 10.2):
            zp = prom_z(tx + dx)
            for sy in (-1.0, 1.0):
                add_vintage_lamp(tx + dx, sy * 5.05, zp)

    _bm_to_obj("BrooklynBridge_Promenade_Timber", bm_wood, mats["timber"], smooth=False, uv_scale=0.16)
    _bm_to_obj("BrooklynBridge_Promenade_Steel", bm_steel, mats["steel_truss"], smooth=True, uv_scale=0.18, continuous_uv=True)
    _bm_to_obj("BrooklynBridge_Promenade_Iron", bm_iron, mats["iron_dark"], smooth=True, uv_scale=0.18, continuous_uv=True)
    _bm_to_obj("BrooklynBridge_LampGlobes", bm_glow, mats["lamp_glow"], smooth=True, uv_scale=0.20, continuous_uv=True)


# ---------------------------------------------------------------------------
# 7. Material Library, Mesh Merging, Exact Bounds Check & Optional QA Closeups
# ---------------------------------------------------------------------------
def build_materials() -> dict:
    """
    8 True Baked PBR Materials via `_common.make_pbr_material`:
    Hero Maine granite ashlar at 256px, secondary stone/wood/asphalt at 128px,
    smooth painted/galvanized bridge steel, dark cast iron & glowing globes at 64px.
    """
    return {
        "granite": make_pbr_material(
            "BB_Granite_Ashlar",
            pattern="granite",
            base_rgb=(0.56, 0.53, 0.48),
            accent_rgb=(0.30, 0.28, 0.25),
            roughness=0.74,
            metallic=0.04,
            tex_size=256,
        ),
        "granite_trim": make_pbr_material(
            "BB_Granite_Trim",
            pattern="limestone",
            base_rgb=(0.69, 0.65, 0.59),
            accent_rgb=(0.40, 0.37, 0.33),
            roughness=0.62,
            metallic=0.04,
            tex_size=128,
        ),
        "steel_truss": make_pbr_material(
            "BB_Steel_Truss",
            pattern="dark_steel",
            base_rgb=(0.62, 0.58, 0.52),  # Authentic smooth "Brooklyn Bridge Tan" painted steel!
            roughness=0.42,
            metallic=0.68,
            tex_size=64,
        ),
        "steel_cable": make_pbr_material(
            "BB_Steel_Cable",
            pattern="dark_steel",
            base_rgb=(0.72, 0.69, 0.64),  # Smooth galvanized/painted spun-wire suspension cables!
            roughness=0.38,
            metallic=0.78,
            tex_size=64,
        ),
        "iron_dark": make_pbr_material(
            "BB_Iron_Dark",
            pattern="dark_steel",
            base_rgb=(0.18, 0.19, 0.21),
            roughness=0.38,
            metallic=0.82,
            tex_size=64,
        ),
        "timber": make_pbr_material(
            "BB_Timber_Promenade",
            pattern="wood_stave",
            base_rgb=(0.54, 0.38, 0.24),  # Warm weathered cedar boardwalk planking
            roughness=0.78,
            metallic=0.02,
            tex_size=128,
        ),
        "roadway": make_pbr_material(
            "BB_Roadway_Asphalt",
            pattern="concrete_deck",
            base_rgb=(0.25, 0.26, 0.28),
            roughness=0.84,
            metallic=0.02,
            tex_size=128,
        ),
        "lamp_glow": make_pbr_material(
            "BB_Lamp_Glow",
            pattern="gold_flame",
            base_rgb=(1.0, 0.90, 0.62),
            roughness=0.15,
            metallic=0.04,
            emissive_rgb=(1.0, 0.78, 0.36),
            emissive_strength=4.6,
            tex_size=64,
        ),
    }


def merge_meshes_by_material():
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

        me = bpy.data.meshes.new(f"BrooklynBridge_{mat_name}")
        bm_out.to_mesh(me)
        bm_out.free()
        merged_obj = bpy.data.objects.new(f"BrooklynBridge_{mat_name}", me)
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
        f"[BROOKLYN BRIDGE BOUNDS] X: {min_v.x:.2f}..{max_v.x:.2f} ({ext.x:.2f}m) | "
        f"Y: {min_v.y:.2f}..{max_v.y:.2f} ({ext.y:.2f}m) | "
        f"Z: {min_v.z:.3f}..{max_v.z:.3f} ({ext.z:.3f}m) | "
        f"Tris: {tri_count:,}"
    )
    assert abs(min_v.x + HALF_SPAN) < 0.05, f"Expected min X={-HALF_SPAN}, got {min_v.x:.3f}"
    assert abs(max_v.x - HALF_SPAN) < 0.05, f"Expected max X={HALF_SPAN}, got {max_v.x:.3f}"
    assert abs(min_v.z - 0.0) < 0.02, f"Expected base Z=0.0, got {min_v.z:.4f}"
    assert abs(max_v.z - TOWER_HEIGHT) < 0.05, f"Expected tower apex Z={TOWER_HEIGHT}, got {max_v.z:.4f}"


def render_optional_closeups(debug_dir: str):
    """Render detailed close-up QA shots when BB_DEBUG_DIR env var is set."""
    os.makedirs(debug_dir, exist_ok=True)
    scene = bpy.context.scene
    cam = scene.camera
    if not cam:
        return
    scene.render.resolution_x = 768
    scene.render.resolution_y = 512
    shots = [
        ("bb_tower_hero_v3.png", Vector((125.0, -92.0, 62.0)), Vector((243.0, 0.0, 54.0)), 38.0),
        ("bb_promenade_pov_v3.png", Vector((145.0, 0.0, 44.5)), Vector((243.0, 0.0, 56.0)), 32.0),
        ("bb_tower_crown_v3.png", Vector((205.0, -44.0, 88.0)), Vector((243.0, -3.0, 74.0)), 44.0),
        ("bb_midspan_deck_v3.png", Vector((-42.0, -48.0, 46.0)), Vector((12.0, 0.0, 40.5)), 40.0),
    ]
    for fname, loc, target, lens in shots:
        cam.data.lens = lens
        cam.location = loc
        cam.rotation_euler = (target - loc).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(debug_dir, fname)
        bpy.ops.render.render(write_still=True)


def main():
    clear_scene()
    mats = build_materials()

    build_granite_towers(mats)
    build_granite_anchorages(mats)
    build_main_catenary_cables(mats)
    build_suspenders_and_roebling_stays(mats)
    build_truss_deck_and_roadways(mats)
    build_timber_promenade_and_lamps(mats)

    merge_meshes_by_material()
    verify_bounds()

    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)

    debug_dir = os.environ.get("BB_DEBUG_DIR")
    if debug_dir:
        render_optional_closeups(debug_dir)


if __name__ == "__main__":
    main()
