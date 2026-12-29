"""
Film-Reference 1:1 Statue of Liberty on Fort Wood (`statue_of_liberty.glb`)
Super Hero New York — Exact 93.00m Monumental Landmark Sculpt & Beaux-Arts Architecture

Exact Metric Spec (Blender Z-up, ground base at Z=0.000m, flame apex at Z=93.000m, facing -Y):
1. Fort Wood 11-Pointed Star Granite Masonry Bastion (Z = 0.00 .. 12.00m, R_outer ~ 42.0m):
   - Stepped star-plan granite water-table foundation plinth & chamfered salient bastions.
   - Battered (inward-sloping) granite scarp walls with 22 recessed granite casemate embrasures.
   - Projecting semicircular beveled stone cordon (stringcourse) wrapping all 22 star facets.
   - Hollow upper granite parapet wall with sloped coping cap, recessed inner rampart terrace,
     monumental stepped inner bastion plaza, cardinal stairways, bollards, and warm uplights.
2. Grand Beaux-Arts Tiered Granite Pedestal (Z = 12.00 .. 47.00m, 20m x 20m -> 13m x 13m):
   - Stepped stylobate base plinth (22m -> 20m) with corner die-blocks.
   - Rusticated cyclopean lower pedestal with 4 monumental deeply recessed classical entrance
     arches, stepped voussoir archivolts, bronze double portals, and projecting lower cornice.
   - Gently battered main granite shaft with rusticated corner pier buttresses, pedimented
     framed wall panels, and iconic 10-per-side carved heraldic escutcheon shield frieze.
   - Cantilevered observation balcony on sculpted console corbels with pierced stone balustrade.
   - Deep recessed classical Doric colonnade loggia (16 full-round 24-seg smooth columns + crisp
     flat-shaded corner piers + arched stone arcade + warm backlit gallery bays), crowned by a
     dramatic dentil Beaux-Arts cornice.
   - Upper granite attic drum, corner acroteria, bronze dedication plaques & footing plinth.
3. Sculpted Verdigris Oxidized-Copper Lady Liberty (Z = 47.00 .. 93.00m, height = 46.00m):
   - Contrapposto draped classical stola with crisp deep organic pleats + separate sweeping
     diagonal Roman palla/toga mantle wrap flowing from left shoulder across waist & hip.
   - Peeking sandaled feet (right heel lifted mid-stride) & broken shackles/chain links at base.
   - Anatomically sculpted shoulders (raised right, relaxed left), graceful neck, classical face
     (arched brow, deeply recessed lidded eyes, crisp straight Greek nose, sculpted parted lips,
     dignified chin), smooth classical wavy hair framing temples with rear chignon bun & ringlets.
   - Iconic snug molded crown diadem with 25 recessed observation windows & 7 bold fluted spikes.
   - Draped left arm (+X) cradling the beveled, dovetail-eared Tabula Ansata tablet cleanly
     clear of the torso with raised Roman numeral relief ("JULY IV / MDCCLXXVI").
   - Raised right arm (-X) with flared classical sleeve fold & hanging drapery curtain, sculpted
     gripping hand, fluted lotus torch cup, corbel-supported circular observation balcony with
     filigree railing (Z = 86.6 .. 88.4m), lantern crown, and swirling multi-tongued 24k gilded
     emissive flame reaching exact Z = 93.000m.
"""

import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
from mathutils import Euler, Matrix, Vector

from _common import (
    clear_scene,
    join_by_material_or_export,
    make_pbr_material,
)

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\statue_of_liberty.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\statue_of_liberty.png"
TOTAL_HEIGHT = 93.00


# =============================================================================
# MATH & PARAMETRIC SCULPTING HELPERS
# =============================================================================

def clamp(x: float, lo: float, hi: float) -> float:
    return lo if x < lo else (hi if x > hi else x)


def smoothstep(e0: float, e1: float, x: float) -> float:
    if abs(e1 - e0) < 1e-8:
        return 1.0 if x >= e1 else 0.0
    t = clamp((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def gauss(x: float, mu: float, sigma: float) -> float:
    d = (x - mu) / max(sigma, 1e-6)
    return math.exp(-0.5 * d * d)


def angle_diff(a: float, b: float) -> float:
    return (a - b + math.pi) % (2.0 * math.pi) - math.pi


def interp_table(val: float, table):
    if val <= table[0][0]:
        return table[0][1:]
    if val >= table[-1][0]:
        return table[-1][1:]
    for i in range(len(table) - 1):
        r0 = table[i]
        r1 = table[i + 1]
        k0, k1 = r0[0], r1[0]
        if k0 <= val <= k1:
            t = (val - k0) / max(k1 - k0, 1e-8)
            s = t * t * (3.0 - 2.0 * t)
            return tuple(a + (b - a) * s for a, b in zip(r0[1:], r1[1:]))
    return table[-1][1:]


# =============================================================================
# BMESH GEOMETRY & UV BUILDERS (SEAMLESS SCULPT + ULTRA-LEAN ARCHITECTURE)
# =============================================================================

def _apply_uv_bm(bm, scale: float = 0.08, cylindrical: bool = False, cyl_center=(0.0, 0.0), cyl_u_repeat: float = 0.85):
    uv_layer = bm.loops.layers.uv.verify()
    if cylindrical:
        cx, cy = cyl_center
        for f in bm.faces:
            # Seam-safe cylindrical UVs: unwrap seam at back (+Y, atan2 = +pi/-pi) so front (-Y) is 100% seamless!
            us = []
            vs = []
            for loop in f.loops:
                co = loop.vert.co
                # Angle = 0 at front (-Y), +-pi at back (+Y)
                ang = math.atan2(co.x - cx, -(co.y - cy))
                us.append((ang / (2.0 * math.pi) + 0.5) * cyl_u_repeat)
                vs.append(co.z * scale)
            # Fix triangles straddling the back seam
            if max(us) - min(us) > cyl_u_repeat * 0.5:
                us = [u + cyl_u_repeat if u < cyl_u_repeat * 0.5 else u for u in us]
            for loop, u_val, v_val in zip(f.loops, us, vs):
                loop[uv_layer].uv = (u_val, v_val)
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


def _bm_to_obj(
    name: str,
    bm,
    mat,
    smooth: bool = False,
    smooth_all: bool = False,
    preserve_face_smooth: bool = False,
    uv_scale: float = 0.08,
    cylindrical_uv: bool = False,
    cyl_center=(0.0, 0.0),
    cyl_u_repeat: float = 0.85,
):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if not preserve_face_smooth:
        if smooth_all:
            for f in bm.faces:
                f.smooth = True
        elif smooth:
            for f in bm.faces:
                f.smooth = abs(f.normal.z) < 0.88
    _apply_uv_bm(bm, uv_scale, cylindrical=cylindrical_uv, cyl_center=cyl_center, cyl_u_repeat=cyl_u_repeat)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    me.update()
    return obj


def _bm_add_box(bm, sx, sy, sz, cx, cy, cz, bevel=0.0, bevel_segs=1, rot_euler=None):
    m = Matrix.Translation((cx, cy, cz))
    if rot_euler is not None:
        m = m @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    m = m @ Matrix.Diagonal((sx, sy, sz, 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=m)
    if bevel > 0.0:
        vset = set(ret["verts"])
        edges = [e for e in bm.edges if e.verts[0] in vset and e.verts[1] in vset]
        if edges:
            bmesh.ops.bevel(
                bm,
                geom=edges,
                offset=min(bevel, min(sx, sy, sz) * 0.28),
                segments=bevel_segs,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )


def _bm_add_relief_box(bm, sx, sy, sz, cx, cy, cz, rot_euler=None, omit_faces=()):
    """Lean architectural relief prism omitting hidden faces (e.g. ('-Z', '+Y'))."""
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    local_pts = [
        Vector((-hx, -hy, -hz)),
        Vector(( hx, -hy, -hz)),
        Vector(( hx,  hy, -hz)),
        Vector((-hx,  hy, -hz)),
        Vector((-hx, -hy,  hz)),
        Vector(( hx, -hy,  hz)),
        Vector(( hx,  hy,  hz)),
        Vector((-hx,  hy,  hz)),
    ]
    rot_m = Euler(rot_euler, "XYZ").to_matrix() if rot_euler is not None else None
    ctr = Vector((cx, cy, cz))
    vs = [bm.verts.new(ctr + (rot_m @ p if rot_m else p)) for p in local_pts]
    face_defs = [
        ("-Z", (3, 2, 1, 0)),
        ("+Z", (4, 5, 6, 7)),
        ("-Y", (0, 1, 5, 4)),
        ("+Y", (2, 3, 7, 6)),
        ("-X", (3, 0, 4, 7)),
        ("+X", (1, 2, 6, 5)),
    ]
    if isinstance(omit_faces, str):
        omit_faces = (omit_faces,)
    for tag, idxs in face_defs:
        if tag in omit_faces:
            continue
        bm.faces.new([vs[i] for i in idxs])


def _bm_add_tapered_box(bm, w0, d0, w1, d1, z0, z1, cx=0.0, cy=0.0, bevel=0.0, bevel_segs=1):
    hw0, hd0 = w0 * 0.5, d0 * 0.5
    hw1, hd1 = w1 * 0.5, d1 * 0.5
    v0 = [
        bm.verts.new((cx - hw0, cy - hd0, z0)),
        bm.verts.new((cx + hw0, cy - hd0, z0)),
        bm.verts.new((cx + hw0, cy + hd0, z0)),
        bm.verts.new((cx - hw0, cy + hd0, z0)),
    ]
    v1 = [
        bm.verts.new((cx - hw1, cy - hd1, z1)),
        bm.verts.new((cx + hw1, cy - hd1, z1)),
        bm.verts.new((cx + hw1, cy + hd1, z1)),
        bm.verts.new((cx - hw1, cy + hd1, z1)),
    ]
    bm.faces.new([v0[3], v0[2], v0[1], v0[0]])
    bm.faces.new([v1[0], v1[1], v1[2], v1[3]])
    for i in range(4):
        ni = (i + 1) % 4
        bm.faces.new([v0[i], v0[ni], v1[ni], v1[i]])
    if bevel > 0.0:
        vset = set(v0 + v1)
        edges = [e for e in bm.edges if e.verts[0] in vset and e.verts[1] in vset]
        bmesh.ops.bevel(
            bm,
            geom=edges,
            offset=min(bevel, abs(z1 - z0) * 0.30, min(w0, d0, w1, d1) * 0.15),
            segments=bevel_segs,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )


def _bm_add_cylinder_lathe(bm, profile_rz, cx=0.0, cy=0.0, segments=24, cap_bot=True, cap_top=True, smooth_faces=True):
    rings = []
    for r, z in profile_rz:
        ring = []
        for s in range(segments):
            ang = 2.0 * math.pi * s / segments
            ring.append(bm.verts.new((cx + r * math.cos(ang), cy + r * math.sin(ang), z)))
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(segments):
            sn = (s + 1) % segments
            f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.smooth = smooth_faces
    if cap_bot and profile_rz[0][0] > 1e-4:
        bm.faces.new(list(reversed(rings[0])))
    if cap_top and profile_rz[-1][0] > 1e-4:
        bm.faces.new(rings[-1])
    return rings


def _bm_add_tube_along_curve(bm, points, radii, radial_segs=20, cap_start=True, cap_end=True, oval_ratio=1.0, twist_fn=None):
    n = len(points)
    assert n >= 2 and len(radii) == n
    rings = []
    prev_side = None
    for i in range(n):
        p = points[i]
        if i == 0:
            tan = (points[1] - points[0]).normalized()
        elif i == n - 1:
            tan = (points[-1] - points[-2]).normalized()
        else:
            tan = (points[i + 1] - points[i - 1]).normalized()
        if prev_side is None:
            ref = Vector((0.0, 0.0, 1.0)) if abs(tan.z) < 0.92 else Vector((1.0, 0.0, 0.0))
            side = tan.cross(ref).normalized()
        else:
            side = prev_side - tan * prev_side.dot(tan)
            if side.length < 1e-5:
                side = tan.cross(Vector((1.0, 0.0, 0.0)))
            side.normalize()
        prev_side = side
        binorm = tan.cross(side).normalized()

        t = i / (n - 1)
        r = radii[i]
        ring = []
        for s in range(radial_segs):
            ang = 2.0 * math.pi * s / radial_segs
            dr = twist_fn(t, ang) if twist_fn is not None else 0.0
            rx = r + dr
            ry = (r + dr) * oval_ratio
            offset = side * (math.cos(ang) * rx) + binorm * (math.sin(ang) * ry)
            ring.append(bm.verts.new(p + offset))
        rings.append(ring)

    for i in range(n - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(radial_segs):
            sn = (s + 1) % radial_segs
            f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.smooth = True

    if cap_start:
        c0 = bm.verts.new(points[0])
        for s in range(radial_segs):
            sn = (s + 1) % radial_segs
            f = bm.faces.new([rings[0][sn], rings[0][s], c0])
            f.smooth = True
    if cap_end:
        c1 = bm.verts.new(points[-1])
        for s in range(radial_segs):
            sn = (s + 1) % radial_segs
            f = bm.faces.new([rings[-1][s], rings[-1][sn], c1])
            f.smooth = True
    return rings


def _bm_add_torus(bm, center, major_r, minor_r, major_segs=24, minor_segs=7, rot_euler=(0.0, 0.0, 0.0)):
    rot_m = Euler(rot_euler, "XYZ").to_matrix()
    ctr = Vector(center)
    rings = []
    for i in range(major_segs):
        phi = 2.0 * math.pi * i / major_segs
        cp, sp = math.cos(phi), math.sin(phi)
        ring = []
        for j in range(minor_segs):
            th = 2.0 * math.pi * j / minor_segs
            r = major_r + minor_r * math.cos(th)
            local = Vector((r * cp, r * sp, minor_r * math.sin(th)))
            ring.append(bm.verts.new(ctr + rot_m @ local))
        rings.append(ring)
    for i in range(major_segs):
        ni = (i + 1) % major_segs
        r0, r1 = rings[i], rings[ni]
        for j in range(minor_segs):
            nj = (j + 1) % minor_segs
            f = bm.faces.new([r0[j], r1[j], r1[nj], r0[nj]])
            f.smooth = True


def _bm_add_star_loft(bm, profiles, n_points=11, start_angle=-math.pi * 0.5, cap_bot=True, cap_top=True):
    """11-pointed star bastion loft with chamfered granite salient noses (44 verts/ring)."""
    rings = []
    half_step = math.pi / n_points
    tip_chamfer_ang = 0.038

    for r_out, r_in, z in profiles:
        ring = []
        for k in range(n_points):
            a_tip = start_angle + k * (2.0 * math.pi / n_points)
            a_val = a_tip + half_step
            r_sh = r_out * 0.985
            ring.append(bm.verts.new((r_sh * math.cos(a_tip - tip_chamfer_ang), r_sh * math.sin(a_tip - tip_chamfer_ang), z)))
            ring.append(bm.verts.new((r_out * math.cos(a_tip), r_out * math.sin(a_tip), z)))
            ring.append(bm.verts.new((r_sh * math.cos(a_tip + tip_chamfer_ang), r_sh * math.sin(a_tip + tip_chamfer_ang), z)))
            ring.append(bm.verts.new((r_in * math.cos(a_val), r_in * math.sin(a_val), z)))
        rings.append(ring)

    nv = len(rings[0])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(nv):
            jn = (j + 1) % nv
            bm.faces.new([r0[j], r0[jn], r1[jn], r1[j]])

    if cap_bot:
        c_bot = bm.verts.new((0.0, 0.0, profiles[0][2]))
        r0 = rings[0]
        for j in range(nv):
            jn = (j + 1) % nv
            bm.faces.new([r0[jn], r0[j], c_bot])
    if cap_top:
        c_top = bm.verts.new((0.0, 0.0, profiles[-1][2]))
        rt = rings[-1]
        for j in range(nv):
            jn = (j + 1) % nv
            bm.faces.new([rt[j], rt[jn], c_top])
    return rings


# =============================================================================
# TIER 1: FORT WOOD — 11-POINTED STAR GRANITE BASTION (Z = 0.00 .. 12.00m)
# =============================================================================

def build_fort_wood(mats):
    bm_fort = bmesh.new()
    bm_trim = bmesh.new()
    bm_dark = bmesh.new()
    bm_glow = bmesh.new()

    n_pts = 11
    start_ang = -math.pi * 0.5  # Salient point 0 aims straight along -Y!

    star_profile = [
        (43.20, 30.80,  0.00),  # Broad granite foundation toe at exact Z=0.000
        (42.85, 30.50,  1.85),
        (42.15, 29.90,  2.28),  # Beveled water-table setback
        (39.95, 28.20,  9.38),  # Battered (inward-sloping) Fort Wood granite scarp!
        (40.68, 28.75,  9.78),  # Projecting beveled stone cordon crest
        (39.75, 28.05, 10.18),  # Parapet throat
        (39.40, 27.78, 11.78),  # Outer parapet wall
        (39.18, 27.60, 12.00),  # Outer coping crest (exact Z=12.00m)
        (37.40, 26.25, 11.96),  # Sloped stone coping top
        (37.05, 26.00, 10.75),  # Recessed interior rampart terrace deck!
    ]
    _bm_add_star_loft(bm_fort, star_profile, n_points=n_pts, start_angle=start_ang, cap_bot=True, cap_top=True)

    # Lighter granite cordon band & parapet coping cap wrapping all 11 star bastions
    _bm_add_star_loft(
        bm_trim,
        [(40.55, 28.66, 9.56), (40.76, 28.82, 9.80), (40.55, 28.66, 10.06)],
        n_points=n_pts, start_angle=start_ang, cap_bot=False, cap_top=False,
    )
    _bm_add_star_loft(
        bm_trim,
        [(39.46, 27.82, 11.74), (39.20, 27.62, 12.02), (37.38, 26.22, 11.98), (37.08, 26.02, 11.72)],
        n_points=n_pts, start_angle=start_ang, cap_bot=False, cap_top=False,
    )

    # 22 Recessed Casemate Embrasures + Stone Lintels along the 22 Star Curtain Walls
    half_step = math.pi / n_pts
    t_mid = (6.2 - 2.28) / (9.38 - 2.28)
    r_out_m = 42.15 + (39.95 - 42.15) * t_mid
    r_in_m = 29.90 + (28.20 - 29.90) * t_mid

    for k in range(n_pts):
        a_tip = start_ang + k * (2.0 * math.pi / n_pts)
        p_tip = Vector((r_out_m * math.cos(a_tip), r_out_m * math.sin(a_tip), 6.2))
        for a_val in (a_tip - half_step, a_tip + half_step):
            p_val = Vector((r_in_m * math.cos(a_val), r_in_m * math.sin(a_val), 6.2))
            wall_dir = (p_val - p_tip).normalized()
            out_n = Vector((wall_dir.y, -wall_dir.x, 0.0))
            mid_pt = (p_tip + p_val) * 0.5
            if out_n.dot(Vector((mid_pt.x, mid_pt.y, 0.0))) < 0:
                out_n = -out_n
            out_n.normalize()
            yaw = math.atan2(out_n.y, out_n.x)

            ep = p_tip.lerp(p_val, 0.50) + out_n * 0.14
            _bm_add_relief_box(bm_dark, 0.40, 1.55, 2.15, ep.x, ep.y, 6.25, rot_euler=(0.0, 0.0, yaw), omit_faces="-X")
            lp = ep + out_n * 0.16
            _bm_add_relief_box(bm_trim, 0.42, 2.10, 0.36, lp.x, lp.y, 7.42, rot_euler=(0.0, 0.0, yaw), omit_faces="-X")

    # Inner Raised Bastion Terrace Plaza & 4 Cardinal Stairways (Z = 10.65 .. 12.00m)
    _bm_add_tapered_box(bm_fort, 28.4, 28.4, 27.2, 27.2, 10.65, 11.45, bevel=0.14)
    _bm_add_tapered_box(bm_trim, 26.2, 26.2, 25.4, 25.4, 11.45, 12.00, bevel=0.12)

    for ang_deg in (0, 90, 180, 270):
        ang = math.radians(ang_deg)
        ca, sa = math.cos(ang), math.sin(ang)
        for step_i in range(4):
            sz_bot = 10.75 + step_i * 0.31
            dist = 14.9 - step_i * 0.55
            sx_w = 8.4 if ang_deg in (90, 270) else 0.72
            sy_w = 0.72 if ang_deg in (90, 270) else 8.4
            _bm_add_relief_box(bm_trim, sx_w, sy_w, 0.31, ca * dist, sa * dist, sz_bot + 0.155, omit_faces="-Z")

    # 4 Plaza Corner Bollards + Warm Architectural Floodlights
    for sx in (-12.2, 12.2):
        for sy in (-12.2, 12.2):
            _bm_add_relief_box(bm_fort, 1.45, 1.45, 1.35, sx, sy, 12.55, omit_faces="-Z")
            _bm_add_relief_box(bm_trim, 1.68, 1.68, 0.24, sx, sy, 13.28, omit_faces="-Z")
            fx, fy = sx * 0.88, sy * 0.88
            _bm_add_relief_box(bm_dark, 0.65, 0.65, 0.38, fx, fy, 12.19, omit_faces="-Z")
            _bm_add_relief_box(bm_glow, 0.48, 0.48, 0.10, fx, fy, 12.40, omit_faces="-Z")

    # 11 Outer Star Salient Uplight Fixtures
    for k in range(n_pts):
        a_tip = start_ang + k * (2.0 * math.pi / n_pts)
        rx, ry = 33.2 * math.cos(a_tip), 33.2 * math.sin(a_tip)
        _bm_add_relief_box(bm_dark, 0.85, 0.85, 0.46, rx, ry, 10.98, rot_euler=(0, 0, a_tip), omit_faces="-Z")
        _bm_add_relief_box(bm_glow, 0.62, 0.62, 0.12, rx, ry, 11.24, rot_euler=(0, 0, a_tip), omit_faces="-Z")

    _bm_to_obj("FortWood_Bastion", bm_fort, mats["fort_granite"], smooth=False, uv_scale=0.055)
    _bm_to_obj("FortWood_GraniteTrim", bm_trim, mats["granite_light"], smooth=False, uv_scale=0.075)
    _bm_to_obj("FortWood_Embrasures", bm_dark, mats["dark_bronze"], smooth=False, uv_scale=0.14)
    _bm_to_obj("FortWood_Uplights", bm_glow, mats["warm_lantern"], smooth=False, uv_scale=0.35)


# =============================================================================
# TIER 2: GRAND BEAUX-ARTS GRANITE PEDESTAL (Z = 12.00 .. 47.00m)
# =============================================================================

def _add_beaux_arts_arch_portal(bm_stone, bm_dark, face_axis, sign, z0, arch_w, arch_h, face_dist):
    hw = arch_w * 0.5
    arch_r = hw
    spring_z = z0 + arch_h - arch_r
    segs = 8

    def to_world(u, n_off, z):
        if face_axis == "Y":
            return Vector((u * sign, sign * (face_dist + n_off), z))
        else:
            return Vector((sign * (face_dist + n_off), -u * sign, z))

    p_rec = to_world(0.0, 0.08, z0 + (spring_z - z0) * 0.5)
    omit = ("+Y" if sign < 0 else "-Y") if face_axis == "Y" else ("+X" if sign < 0 else "-X")
    if face_axis == "Y":
        _bm_add_relief_box(bm_dark, arch_w, 0.52, spring_z - z0, p_rec.x, p_rec.y, p_rec.z, omit_faces=(omit, "-Z"))
    else:
        _bm_add_relief_box(bm_dark, 0.52, arch_w, spring_z - z0, p_rec.x, p_rec.y, p_rec.z, omit_faces=(omit, "-Z"))

    for i in range(segs):
        a0 = math.pi * (i / segs)
        a1 = math.pi * ((i + 1) / segs)
        u0, z_0 = math.cos(a0) * arch_r, spring_z + math.sin(a0) * arch_r
        u1, z_1 = math.cos(a1) * arch_r, spring_z + math.sin(a1) * arch_r

        v_cf = bm_dark.verts.new(to_world(0.0, 0.30, spring_z))
        v_0f = bm_dark.verts.new(to_world(u0, 0.30, z_0))
        v_1f = bm_dark.verts.new(to_world(u1, 0.30, z_1))
        bm_dark.faces.new([v_cf, v_0f, v_1f])

        is_key = i in (segs // 2 - 1, segs // 2)
        v_r_in = arch_r
        v_r_out = arch_r + (0.78 if is_key else 0.56)
        n_proj = 0.64 if is_key else 0.48
        pts_in = [
            to_world(math.cos(a0) * v_r_in,  0.02, spring_z + math.sin(a0) * v_r_in),
            to_world(math.cos(a1) * v_r_in,  0.02, spring_z + math.sin(a1) * v_r_in),
            to_world(math.cos(a1) * v_r_out, 0.02, spring_z + math.sin(a1) * v_r_out),
            to_world(math.cos(a0) * v_r_out, 0.02, spring_z + math.sin(a0) * v_r_out),
        ]
        pts_out = [
            to_world(math.cos(a0) * v_r_in,  n_proj, spring_z + math.sin(a0) * v_r_in),
            to_world(math.cos(a1) * v_r_in,  n_proj, spring_z + math.sin(a1) * v_r_in),
            to_world(math.cos(a1) * v_r_out, n_proj, spring_z + math.sin(a1) * v_r_out),
            to_world(math.cos(a0) * v_r_out, n_proj, spring_z + math.sin(a0) * v_r_out),
        ]
        vb = [bm_stone.verts.new(p) for p in pts_in]
        vf = [bm_stone.verts.new(p) for p in pts_out]
        bm_stone.faces.new(vf)
        for e in (0, 2):  # Inner soffit & outer extrados visible rims
            en = (e + 1) % 4
            bm_stone.faces.new([vb[e], vb[en], vf[en], vf[e]])
        if is_key:
            for e in (1, 3):
                en = (e + 1) % 4
                bm_stone.faces.new([vb[e], vb[en], vf[en], vf[e]])

    for s_side in (-1.0, 1.0):
        jp = to_world(s_side * (hw + 0.40), 0.34, z0 + (spring_z - z0) * 0.5)
        ip = to_world(s_side * (hw + 0.42), 0.42, spring_z + 0.14)
        if face_axis == "Y":
            _bm_add_relief_box(bm_stone, 0.80, 0.68, spring_z - z0, jp.x, jp.y, jp.z, omit_faces=(omit, "-Z"))
            _bm_add_relief_box(bm_stone, 1.06, 0.84, 0.34, ip.x, ip.y, ip.z, omit_faces=omit)
        else:
            _bm_add_relief_box(bm_stone, 0.68, 0.80, spring_z - z0, jp.x, jp.y, jp.z, omit_faces=(omit, "-Z"))
            _bm_add_relief_box(bm_stone, 0.84, 1.06, 0.34, ip.x, ip.y, ip.z, omit_faces=omit)


def build_beaux_arts_pedestal(mats):
    bm_stone = bmesh.new()
    bm_accent = bmesh.new()
    bm_dark = bmesh.new()
    bm_glow = bmesh.new()
    bm_patina = bmesh.new()

    # 1. Stepped Monumental Granite Stylobate Base (Z = 12.00 .. 15.80m, 22m -> 20m)
    _bm_add_tapered_box(bm_accent, 22.4, 22.4, 21.8, 21.8, 12.00, 13.10, bevel=0.14)
    _bm_add_tapered_box(bm_stone,  21.2, 21.2, 20.6, 20.6, 13.10, 14.35, bevel=0.14)
    _bm_add_tapered_box(bm_stone,  20.2, 20.2, 19.9, 19.9, 14.35, 15.80, bevel=0.14)

    for sx in (-9.6, 9.6):
        for sy in (-9.6, 9.6):
            _bm_add_relief_box(bm_accent, 2.5, 2.5, 3.6, sx, sy, 13.85, omit_faces="-Z")
            _bm_add_relief_box(bm_stone,  2.8, 2.8, 0.38, sx, sy, 15.72, omit_faces="-Z")

    # 2. Rusticated Lower Pedestal Tier + 4 Deep Monumental Entrance Arches (Z = 15.80 .. 24.22m)
    _bm_add_tapered_box(bm_stone, 19.6, 19.6, 18.7, 18.7, 15.80, 22.65, bevel=0.12)

    for i in range(6):
        zc = 16.35 + i * 1.05
        t = (zc - 15.80) / (22.65 - 15.80)
        w = 19.6 + (18.7 - 19.6) * t + 0.24
        _bm_add_box(bm_accent if i % 2 == 0 else bm_stone, w, w, 0.68, 0.0, 0.0, zc)

    for axis, sign in (("Y", -1), ("Y", 1), ("X", -1), ("X", 1)):
        _add_beaux_arts_arch_portal(bm_stone, bm_dark, axis, sign, 15.80, 4.4, 5.4, 9.65)
        omit = ("+Y" if sign < 0 else "-Y") if axis == "Y" else ("+X" if sign < 0 else "-X")
        if axis == "Y":
            _bm_add_relief_box(bm_stone, 4.4, 0.16, 0.18, 0.0, sign * 10.02, 18.95, omit_faces=omit)
            _bm_add_relief_box(bm_stone, 0.18, 0.16, 3.15, 0.0, sign * 10.02, 17.38, omit_faces=omit)
        else:
            _bm_add_relief_box(bm_stone, 0.16, 4.4, 0.18, sign * 10.02, 0.0, 18.95, omit_faces=omit)
            _bm_add_relief_box(bm_stone, 0.16, 0.18, 3.15, sign * 10.02, 0.0, 17.38, omit_faces=omit)

    _bm_add_tapered_box(bm_stone,  19.0, 19.0, 20.0, 20.0, 22.65, 23.38, bevel=0.10)
    _bm_add_tapered_box(bm_stone,  20.3, 20.3, 20.3, 20.3, 23.38, 23.82, bevel=0.08)
    _bm_add_tapered_box(bm_accent, 19.8, 19.8, 18.4, 18.4, 23.82, 24.22, bevel=0.06)

    # 3. Battered Main Pedestal Shaft + Corner Quoins + Heraldic Shield Frieze (Z = 24.10 .. 34.55m)
    _bm_add_tapered_box(bm_stone, 17.7, 17.7, 15.6, 15.6, 24.10, 34.55, bevel=0.12)

    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            for c_i in range(7):
                zc = 24.85 + c_i * 1.12
                t = (zc - 24.10) / (34.55 - 24.10)
                hw = (17.7 + (15.6 - 17.7) * t) * 0.5
                pw = 2.52 if c_i % 2 == 0 else 2.24
                _bm_add_box(bm_accent if c_i % 2 == 0 else bm_stone, pw, pw, 0.84, sx * (hw - 0.85), sy * (hw - 0.85), zc)

    for axis, sign in (("Y", -1), ("Y", 1), ("X", -1), ("X", 1)):
        dist = 8.48
        omit = ("+Y" if sign < 0 else "-Y") if axis == "Y" else ("+X" if sign < 0 else "-X")
        if axis == "Y":
            _bm_add_relief_box(bm_accent, 9.2, 0.52, 5.8, 0.0, sign * dist, 28.40, omit_faces=omit)
            _bm_add_relief_box(bm_stone,  7.6, 0.30, 4.6, 0.0, sign * (dist + 0.14), 28.40, omit_faces=omit)
            for ux in (-2.2, 0.0, 2.2):
                _bm_add_relief_box(bm_dark, 0.72, 0.26, 2.45, ux, sign * (dist + 0.22), 28.35, omit_faces=omit)
            for px in (-4.3, -3.45, 3.45, 4.3):
                _bm_add_relief_box(bm_stone, 0.58, 0.76, 6.2, px, sign * (dist + 0.16), 28.45, omit_faces=omit)
            _bm_add_relief_box(bm_stone, 10.2, 1.05, 0.52, 0.0, sign * (dist + 0.26), 31.58, omit_faces=omit)
            _bm_add_relief_box(bm_stone,  7.4, 0.85, 0.42, 0.0, sign * (dist + 0.18), 32.02, omit_faces=omit)
        else:
            _bm_add_relief_box(bm_accent, 0.52, 9.2, 5.8, sign * dist, 0.0, 28.40, omit_faces=omit)
            _bm_add_relief_box(bm_stone,  0.30, 7.6, 4.6, sign * (dist + 0.14), 0.0, 28.40, omit_faces=omit)
            for uy in (-2.2, 0.0, 2.2):
                _bm_add_relief_box(bm_dark, 0.26, 0.72, 2.45, sign * (dist + 0.22), uy, 28.35, omit_faces=omit)
            for py in (-4.3, -3.45, 3.45, 4.3):
                _bm_add_relief_box(bm_stone, 0.76, 0.58, 6.2, sign * (dist + 0.16), py, 28.45, omit_faces=omit)
            _bm_add_relief_box(bm_stone, 1.05, 10.2, 0.52, sign * (dist + 0.26), 0.0, 31.58, omit_faces=omit)
            _bm_add_relief_box(bm_stone, 0.85,  7.4, 0.42, sign * (dist + 0.18), 0.0, 32.02, omit_faces=omit)

    # ICONIC HERALDIC SHIELD FRIEZE (10 sculpted shields per side!)
    _bm_add_box(bm_accent, 16.3, 16.3, 0.36, 0.0, 0.0, 32.35)
    _bm_add_box(bm_stone,  16.1, 16.1, 1.75, 0.0, 0.0, 33.40)
    n_shields = 10
    shield_span = 12.6
    for axis, sign in (("Y", -1), ("Y", 1), ("X", -1), ("X", 1)):
        omit = ("+Y" if sign < 0 else "-Y") if axis == "Y" else ("+X" if sign < 0 else "-X")
        for i in range(n_shields):
            u = -shield_span * 0.5 + (i + 0.5) * (shield_span / n_shields)
            if axis == "Y":
                _bm_add_relief_box(bm_accent, 0.80, 0.42, 1.12, u, sign * 8.15, 33.42, omit_faces=omit)
            else:
                _bm_add_relief_box(bm_accent, 0.42, 0.80, 1.12, sign * 8.15, u, 33.42, omit_faces=omit)

    # 4. Cantilevered Balcony Gallery & Recessed Classical Doric Colonnade (Z = 34.45 .. 41.20m)
    for axis, sign in (("Y", -1), ("Y", 1), ("X", -1), ("X", 1)):
        omit = ("+Y" if sign < 0 else "-Y") if axis == "Y" else ("+X" if sign < 0 else "-X")
        for i in range(9):
            u = -6.4 + i * 1.60
            if axis == "Y":
                _bm_add_relief_box(bm_stone, 0.48, 1.02, 0.86, u, sign * 8.28, 34.48, omit_faces=(omit, "+Z"))
            else:
                _bm_add_relief_box(bm_stone, 1.02, 0.48, 0.86, sign * 8.28, u, 34.48, omit_faces=(omit, "+Z"))

    _bm_add_tapered_box(bm_stone, 16.4, 16.4, 17.2, 17.2, 34.80, 35.42, bevel=0.08)
    _bm_add_box(bm_stone, 17.3, 17.3, 0.34, 0.0, 0.0, 35.56)

    # Pierced Stone Balustrade Parapet
    bal_r = 8.28
    for sx in (-bal_r, bal_r):
        for sy in (-bal_r, bal_r):
            _bm_add_relief_box(bm_stone, 1.05, 1.05, 1.25, sx, sy, 36.32, omit_faces="-Z")
    for axis, sign in (("Y", -1), ("Y", 1), ("X", -1), ("X", 1)):
        if axis == "Y":
            _bm_add_box(bm_stone, 16.6, 0.56, 0.24, 0.0, sign * bal_r, 36.82)
            _bm_add_box(bm_stone, 16.6, 0.52, 0.22, 0.0, sign * bal_r, 35.80)
            for b_i in range(9):
                u = -6.4 + b_i * 1.60
                _bm_add_relief_box(bm_accent, 0.32, 0.32, 0.86, u, sign * bal_r, 36.32, omit_faces=("-Z", "+Z"))
        else:
            _bm_add_box(bm_stone, 0.56, 16.6, 0.24, sign * bal_r, 0.0, 36.82)
            _bm_add_box(bm_stone, 0.52, 16.6, 0.22, sign * bal_r, 0.0, 35.80)
            for b_i in range(9):
                u = -6.4 + b_i * 1.60
                _bm_add_relief_box(bm_accent, 0.32, 0.32, 0.86, sign * bal_r, u, 36.32, omit_faces=("-Z", "+Z"))

    # Recessed Inner Gallery Core + 3 Backlit Gallery Bays per side
    _bm_add_box(bm_accent, 12.0, 12.0, 5.40, 0.0, 0.0, 38.35)
    for axis, sign in (("Y", -1), ("Y", 1), ("X", -1), ("X", 1)):
        omit = ("+Y" if sign < 0 else "-Y") if axis == "Y" else ("+X" if sign < 0 else "-X")
        for u_bay in (-3.2, 0.0, 3.2):
            if axis == "Y":
                _bm_add_relief_box(bm_dark, 1.85, 0.36, 3.85, u_bay, sign * 5.95, 38.05, omit_faces=omit)
                _bm_add_relief_box(bm_glow, 1.25, 0.14, 2.95, u_bay, sign * 6.08, 38.05, omit_faces=omit)
            else:
                _bm_add_relief_box(bm_dark, 0.36, 1.85, 3.85, sign * 5.95, u_bay, 38.05, omit_faces=omit)
                _bm_add_relief_box(bm_glow, 0.14, 1.25, 2.95, sign * 6.08, u_bay, 38.05, omit_faces=omit)

    # Crisp Flat-Shaded Corner Arcade Piers (NO accidental cylinder smoothing!)
    for sx in (-6.95, 6.95):
        for sy in (-6.95, 6.95):
            _bm_add_box(bm_stone, 2.05, 2.05, 5.35, sx, sy, 38.32)
            _bm_add_box(bm_stone, 2.35, 2.35, 0.44, sx, sy, 40.82)
            _bm_add_box(bm_stone, 2.30, 2.30, 0.42, sx, sy, 35.88)

    # 16 Full-Round Smooth-Shaded Classical Doric Columns (24 segments each!)
    col_profile = [
        (0.54, 35.72),
        (0.43, 36.12),
        (0.41, 37.85),
        (0.36, 40.28),
        (0.47, 40.60),
        (0.55, 40.88),
    ]
    col_u_coords = [-4.20, -1.40, 1.40, 4.20]
    col_dist = 7.05
    for axis, sign in (("Y", -1), ("Y", 1), ("X", -1), ("X", 1)):
        for u in col_u_coords:
            cx = u if axis == "Y" else sign * col_dist
            cy = sign * col_dist if axis == "Y" else u
            _bm_add_cylinder_lathe(bm_stone, col_profile, cx=cx, cy=cy, segments=24, cap_bot=False, cap_top=False, smooth_faces=True)
            _bm_add_box(bm_stone, 1.12, 1.12, 0.28, cx, cy, 40.86)
            _bm_add_box(bm_stone, 1.16, 1.16, 0.30, cx, cy, 35.82)

        # Classical Stone Colonnade Arches spanning between Doric columns & corner piers
        bay_centers = [-5.45, -2.80, 0.0, 2.80, 5.45]
        bay_radii = [0.78, 0.92, 0.94, 0.92, 0.78]
        for bc, br in zip(bay_centers, bay_radii):
            arch_segs = 6
            spring_z = 39.75
            for s_i in range(arch_segs):
                a0 = math.pi * (s_i / arch_segs)
                a1 = math.pi * ((s_i + 1) / arch_segs)
                r_in = br
                r_out = br + 0.42
                z_top_sp = 41.02
                u0_in, z0_in = bc + math.cos(a0) * r_in, spring_z + math.sin(a0) * r_in
                u1_in, z1_in = bc + math.cos(a1) * r_in, spring_z + math.sin(a1) * r_in
                u0_out = bc + math.cos(a0) * r_out
                u1_out = bc + math.cos(a1) * r_out
                z0_out = min(z_top_sp, spring_z + math.sin(a0) * r_out)
                z1_out = min(z_top_sp, spring_z + math.sin(a1) * r_out)
                d_in = col_dist - 0.46
                d_out = col_dist + 0.46

                if axis == "Y":
                    p_f = [Vector((u0_in, sign * d_out, z0_in)), Vector((u1_in, sign * d_out, z1_in)), Vector((u1_out, sign * d_out, z1_out)), Vector((u0_out, sign * d_out, z0_out))]
                    p_b = [Vector((u0_in, sign * d_in, z0_in)), Vector((u1_in, sign * d_in, z1_in)), Vector((u1_out, sign * d_in, z1_out)), Vector((u0_out, sign * d_in, z0_out))]
                else:
                    p_f = [Vector((sign * d_out, u0_in, z0_in)), Vector((sign * d_out, u1_in, z1_in)), Vector((sign * d_out, u1_out, z1_out)), Vector((sign * d_out, u0_out, z0_out))]
                    p_b = [Vector((sign * d_in, u0_in, z0_in)), Vector((sign * d_in, u1_in, z1_in)), Vector((sign * d_in, u1_out, z1_out)), Vector((sign * d_in, u0_out, z0_out))]
                vf = [bm_stone.verts.new(p) for p in p_f]
                vb = [bm_stone.verts.new(p) for p in p_b]
                bm_stone.faces.new(vf)
                bm_stone.faces.new(list(reversed(vb)))
                bm_stone.faces.new([vb[0], vb[1], vf[1], vf[0]])

    # 5. Stepped Beaux-Arts Entablature, Bold Dentils & Overhanging Cornice (Z = 40.96 .. 43.92m)
    _bm_add_box(bm_stone,  15.3, 15.3, 0.56, 0.0, 0.0, 41.24)
    _bm_add_box(bm_accent, 15.0, 15.0, 0.72, 0.0, 0.0, 41.84)
    for axis, sign in (("Y", -1), ("Y", 1), ("X", -1), ("X", 1)):
        omit = ("+Y" if sign < 0 else "-Y") if axis == "Y" else ("+X" if sign < 0 else "-X")
        for d_i in range(11):
            u = -6.5 + d_i * 1.30
            if axis == "Y":
                _bm_add_relief_box(bm_stone, 0.52, 0.58, 0.38, u, sign * 7.72, 42.26, omit_faces=(omit, "+Z"))
            else:
                _bm_add_relief_box(bm_stone, 0.58, 0.52, 0.38, sign * 7.72, u, 42.26, omit_faces=(omit, "+Z"))

    _bm_add_tapered_box(bm_stone, 15.5, 15.5, 16.7, 16.7, 42.34, 42.98, bevel=0.10)
    _bm_add_box(bm_stone, 16.8, 16.8, 0.36, 0.0, 0.0, 43.12)
    _bm_add_tapered_box(bm_stone, 15.6, 15.6, 14.4, 14.4, 43.28, 43.92, bevel=0.08)

    # 6. Upper Granite Attic Pedestal & Statue Footing Plinth (Z = 43.90 .. 47.00m)
    _bm_add_tapered_box(bm_stone, 13.6, 13.6, 12.8, 12.8, 43.90, 45.65, bevel=0.12)
    for sx in (-6.5, 6.5):
        for sy in (-6.5, 6.5):
            _bm_add_relief_box(bm_accent, 1.35, 1.35, 1.15, sx, sy, 44.35, omit_faces="-Z")
            _bm_add_relief_box(bm_stone,  1.50, 1.50, 0.25, sx, sy, 45.00, omit_faces="-Z")

    for axis, sign in (("Y", -1), ("Y", 1), ("X", -1), ("X", 1)):
        omit = ("+Y" if sign < 0 else "-Y") if axis == "Y" else ("+X" if sign < 0 else "-X")
        if axis == "Y":
            _bm_add_relief_box(bm_dark, 5.8, 0.28, 1.05, 0.0, sign * 6.58, 44.78, omit_faces=omit)
        else:
            _bm_add_relief_box(bm_dark, 0.28, 5.8, 1.05, sign * 6.58, 0.0, 44.78, omit_faces=omit)

    _bm_add_tapered_box(bm_stone,  13.1, 13.1, 13.5, 13.5, 45.65, 46.15, bevel=0.08)
    _bm_add_tapered_box(bm_accent, 11.8, 11.8, 10.4, 10.4, 46.15, 46.82, bevel=0.09)
    _bm_add_tapered_box(bm_patina,  9.9,  9.4,  9.5,  9.0, 46.82, 47.04, bevel=0.05)

    # Preserve per-face smoothing: Doric columns stay silky smooth, piers & cornices stay razor-crisp flat!
    _bm_to_obj("Pedestal_GraniteMain", bm_stone, mats["granite_light"], preserve_face_smooth=True, uv_scale=0.075)
    _bm_to_obj("Pedestal_GraniteAccent", bm_accent, mats["fort_granite"], smooth=False, uv_scale=0.075)
    _bm_to_obj("Pedestal_BronzeRecesses", bm_dark, mats["dark_bronze"], smooth=False, uv_scale=0.16)
    _bm_to_obj("Pedestal_GalleryGlow", bm_glow, mats["warm_lantern"], smooth=False, uv_scale=0.35)
    _bm_to_obj("Pedestal_BronzeFootplate", bm_patina, mats["copper_shadow"], smooth=False, uv_scale=0.14)


# =============================================================================
# TIER 3: SCULPTED VERDIGRIS LADY LIBERTY STATUE (Z = 47.00 .. 93.00m)
# =============================================================================

_ROBE_TABLE = [
    (47.00, 4.65, 4.18, 4.38,  0.10,  0.10),
    (48.80, 4.42, 3.92, 4.18,  0.12,  0.08),
    (51.50, 4.05, 3.55, 3.85,  0.16,  0.04),
    (55.00, 3.72, 3.25, 3.50,  0.22, -0.02),
    (58.50, 3.52, 3.10, 3.28,  0.24, -0.08),
    (62.00, 3.56, 3.02, 3.20,  0.18, -0.04),
    (64.80, 3.35, 2.72, 2.90,  0.10,  0.00),
    (67.20, 2.92, 2.38, 2.48,  0.04,  0.02),
    (69.50, 3.16, 2.58, 2.44,  0.02, -0.02),
    (71.20, 3.38, 2.68, 2.40,  0.00, -0.05),
    (72.70, 3.68, 2.30, 2.24, -0.08, -0.02),
    (73.60, 3.15, 1.85, 1.90, -0.12,  0.00),
    (74.25, 1.62, 1.32, 1.42, -0.05,  0.02),
]


def _eval_robe_point(z: float, theta: float) -> Vector:
    rx, ry_f, ry_b, xc, yc = interp_table(z, _ROBE_TABLE)
    ct = math.cos(theta)
    st = math.sin(theta)
    ry = ry_f if ct >= 0.0 else ry_b

    t_h = clamp((z - 47.00) / (74.25 - 47.00), 0.0, 1.0)

    knee_r = 0.45 * gauss(z, 57.2, 3.5) * gauss(angle_diff(theta, -0.45), 0.0, 0.45)
    thigh_l = 0.30 * gauss(z, 60.5, 4.6) * gauss(angle_diff(theta, 0.55), 0.0, 0.52)
    inter_leg = -0.42 * gauss(z, 54.0, 6.2) * gauss(angle_diff(theta, 0.06), 0.0, 0.25)
    bust_mask = gauss(z, 70.5, 1.50)
    bust_l = 0.36 * bust_mask * gauss(angle_diff(theta, 0.42), 0.0, 0.30)
    bust_r = 0.36 * bust_mask * gauss(angle_diff(theta, -0.42), 0.0, 0.30)
    neck_v = -0.18 * gauss(z, 72.8, 0.80) * gauss(angle_diff(theta, 0.0), 0.0, 0.32)
    z_lift = 0.92 * smoothstep(70.5, 73.7, z) * max(0.0, -st) ** 1.4

    fold_fade = smoothstep(0.98, 0.82, t_h)
    twist = 0.95 * (1.0 - t_h) * (1.0 - 0.35 * ct)
    p1 = math.sin(8.0 * theta + twist + 0.30 * math.sin(z * 0.24))
    ridge1 = (pow(0.5 + 0.5 * p1, 1.65) - 0.44) * (0.56 * (1.0 - 0.45 * t_h))
    p2 = math.sin(15.0 * theta - 0.40 * twist + 1.2)
    ridge2 = (pow(0.5 + 0.5 * p2, 1.85) - 0.38) * (0.26 * (1.0 - 0.28 * t_h))
    chest_pl = math.sin(18.0 * theta) * 0.12 * smoothstep(0.62, 0.84, t_h) * smoothstep(0.98, 0.88, t_h)
    hem_flare = 0.38 * gauss(z, 47.4, 1.3) * (0.5 + 0.5 * math.sin(9.0 * theta + 0.6))

    dr = (ridge1 + ridge2 + chest_pl) * fold_fade + knee_r + thigh_l + inter_leg + bust_l + bust_r + neck_v + hem_flare

    x = xc + (rx + dr) * st
    y = yc - (ry + dr) * ct
    return Vector((x, y, z + z_lift))


def build_liberty_robe_and_mantle(bm_copper, bm_shadow):
    # 1. Primary Draped Stola & Bodice (48 segs x 36 rings)
    n_seg = 48
    n_z = 36
    z_vals = [47.00 + (74.25 - 47.00) * (i / (n_z - 1)) for i in range(n_z)]

    rings = []
    for z in z_vals:
        ring = []
        for s in range(n_seg):
            theta = (2.0 * math.pi * s) / n_seg
            p = _eval_robe_point(z, theta)
            if z <= 47.02:
                p.z = 47.00
            ring.append(bm_copper.verts.new(p))
        rings.append(ring)

    for i in range(n_z - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(n_seg):
            sn = (s + 1) % n_seg
            bm_copper.faces.new([r0[s], r0[sn], r1[sn], r1[s]])

    c_bot = bm_copper.verts.new((0.1, 0.1, 47.00))
    for s in range(n_seg):
        sn = (s + 1) % n_seg
        bm_copper.faces.new([rings[0][sn], rings[0][s], c_bot])

    # 2. Diagonal Sweeping Roman Palla / Toga Mantle Wrap
    u_segs = 36
    v_segs = 16
    palla_grid = []
    for iv in range(v_segs):
        v = iv / (v_segs - 1)
        row = []
        for iu in range(u_segs):
            u = iu / (u_segs - 1)
            theta = -1.55 + u * 5.05
            z_top = clamp(67.8 + 4.4 * math.sin(theta - 0.35) - 1.2 * math.cos(theta), 61.5, 73.1)
            drop = 8.2 + 5.2 * math.sin(theta - 0.15) + 2.4 * math.cos(2.0 * theta - 0.5)
            z_bot = clamp(z_top - drop, 49.0, 64.5)
            z = z_bot + (z_top - z_bot) * v

            base_p = _eval_robe_point(z, theta)
            rad_dir = Vector((base_p.x, base_p.y, 0.0))
            if rad_dir.length > 1e-4:
                rad_dir.normalize()

            edge_u = smoothstep(0.0, 0.12, u) * smoothstep(1.0, 0.88, u)
            edge_v = smoothstep(0.0, 0.14, v) * smoothstep(1.0, 0.90, v)
            cat_wave = math.sin(v * 5.5 * math.pi + theta * 2.1)
            cat_fold = 0.32 * (0.5 + 0.5 * cat_wave) ** 1.5
            bolster = 0.52 * gauss(v, 0.84, 0.13)
            standoff = (0.34 + cat_fold + bolster) * edge_u * edge_v - 0.10 * (1.0 - edge_u * edge_v)
            row.append(bm_copper.verts.new(base_p + rad_dir * standoff))
        palla_grid.append(row)

    for iv in range(v_segs - 1):
        for iu in range(u_segs - 1):
            bm_copper.faces.new([palla_grid[iv][iu], palla_grid[iv][iu + 1], palla_grid[iv + 1][iu + 1], palla_grid[iv + 1][iu]])

    # 3. Sculpted Left-Shoulder Over-Cloak & Vertical Rear Mantle Cascade
    cape_pts = [
        Vector(( 2.40, -0.35, 73.15)),
        Vector(( 3.75,  0.25, 72.55)),
        Vector(( 4.45,  0.95, 68.40)),
        Vector(( 4.35,  1.75, 62.50)),
        Vector(( 4.05,  2.45, 55.50)),
        Vector(( 3.85,  2.95, 47.15)),
    ]
    _bm_add_tube_along_curve(
        bm_copper, cape_pts, [0.72, 1.18, 1.38, 1.42, 1.44, 1.28], radial_segs=16, oval_ratio=0.58,
        twist_fn=lambda t, a: 0.22 * math.sin(4.0 * a + t * 2.5),
    )

    # 4. Peeking Sandaled Feet & Broken Shackles/Chains
    _bm_add_tube_along_curve(
        bm_copper,
        [Vector((1.35, -3.10, 47.42)), Vector((1.52, -4.05, 47.34)), Vector((1.65, -4.65, 47.24))],
        [0.62, 0.56, 0.42], radial_segs=12, oval_ratio=0.55,
    )
    _bm_add_relief_box(bm_shadow, 1.18, 1.85, 0.16, 1.55, -3.98, 47.10, rot_euler=(0, 0, -0.14), omit_faces="-Z")

    _bm_add_tube_along_curve(
        bm_copper,
        [Vector((-1.35, 2.80, 47.55)), Vector((-1.58, 3.85, 47.88)), Vector((-1.75, 4.55, 48.22))],
        [0.60, 0.54, 0.46], radial_segs=12, oval_ratio=0.62,
    )

    shackle_links = [
        ((-3.55, -3.15, 47.24), (0.18, 0.12, 0.40)),
        ((-2.85, -3.72, 47.26), (1.35, 0.10, 0.65)),
        ((-2.05, -4.10, 47.24), (0.15, -0.15, 0.90)),
        ((-1.25, -4.32, 47.26), (1.38, 0.08, 1.25)),
        (( 3.45, -3.15, 47.24), (0.12, 0.18, -0.55)),
    ]
    for pos, rot in shackle_links:
        _bm_add_torus(bm_shadow, pos, major_r=0.45, minor_r=0.14, major_segs=12, minor_segs=6, rot_euler=rot)


# =============================================================================
# SCULPTED CLASSICAL HEAD, FACE, SMOOTH WAVY HAIR & 7-RAY CROWN
# =============================================================================

_HEAD_TABLE = [
    (73.75, 1.32, 1.20, 1.24,  0.02),
    (74.45, 1.04, 0.98, 1.02,  0.00),
    (75.05, 0.96, 0.94, 0.98, -0.04),  # Clean sub-mental chin undercut
    (75.46, 0.98, 1.44, 1.04, -0.10),  # Dignified classical chin
    (75.92, 1.24, 1.58, 1.18, -0.12),  # Jawline
    (76.48, 1.42, 1.64, 1.32, -0.08),  # Mouth / lips
    (77.22, 1.50, 1.66, 1.48, -0.04),  # Cheeks / nose base
    (77.96, 1.56, 1.66, 1.62,  0.02),  # Cheekbones / eyes
    (78.64, 1.58, 1.68, 1.72,  0.06),  # Classical brow ridge
    (79.32, 1.56, 1.66, 1.76,  0.10),  # Serene forehead
    (79.96, 1.40, 1.46, 1.60,  0.14),  # Upper cranium inside diadem
    (80.42, 0.92, 0.96, 1.10,  0.16),
    (80.66, 0.18, 0.20, 0.22,  0.16),
]


def _eval_head_point(z: float, theta: float) -> Vector:
    """Museum-grade parametric Greco-Roman face (smooth brows, almond eyes, straight Greek nose, parted lips)."""
    rx, ry_f, ry_b, yc = interp_table(z, _HEAD_TABLE)
    ct = math.cos(theta)  # +1 front (-Y), -1 back (+Y)
    st = math.sin(theta)  # +1 left (+X),  -1 right (-X)
    ry = ry_f if ct >= 0.0 else ry_b

    at = abs(theta)
    front_mask = smoothstep(-0.08, 0.35, ct)
    dy_front = 0.0
    dr = 0.0

    if front_mask > 0.001:
        # 1. Dignified rounded classical chin
        chin = 0.24 * gauss(z, 75.66, 0.25) * gauss(at, 0.0, 0.25)

        # 2. Serene sculpted classical lips (crisp cupid's bow upper lip, clear parted crease, fuller lower lip)
        lip_w = gauss(at, 0.0, 0.28)
        upper_lip = 0.28 * gauss(z, 76.58, 0.095) * lip_w * (1.0 - 0.16 * gauss(at, 0.0, 0.045))
        lip_part = -0.22 * gauss(z, 76.44, 0.048) * lip_w
        lower_lip = 0.26 * gauss(z, 76.28, 0.095) * gauss(at, 0.0, 0.24)
        chin_dip = -0.15 * gauss(z, 75.98, 0.11) * gauss(at, 0.0, 0.24)

        # 3. Classic straight Greek nose bridge (smoothly beveled flanks, crisp tip, soft nostril wings)
        nose_z = smoothstep(76.98, 77.22, z) * smoothstep(78.72, 78.42, z)
        nose_prof = 0.62 * (1.0 - 0.28 * clamp((z - 77.22) / 1.38, 0.0, 1.0))
        nose_bridge = nose_prof * nose_z * gauss(at, 0.0, 0.115)
        nostrils = 0.24 * gauss(z, 77.22, 0.125) * gauss(at, 0.165, 0.078)
        philtrum = -0.07 * gauss(z, 76.82, 0.12) * gauss(at, 0.0, 0.06)

        # 4. Sculpted orbital sockets, crisp classical almond lids & dignified brow ridge
        eye_socket = -0.34 * gauss(z, 78.18, 0.24) * gauss(at, 0.36, 0.20)
        eyeball = 0.20 * gauss(z, 78.16, 0.115) * gauss(at, 0.35, 0.115)
        upper_lid = 0.18 * gauss(z, 78.32, 0.055) * gauss(at, 0.35, 0.145)
        lower_lid = 0.11 * gauss(z, 78.00, 0.052) * gauss(at, 0.35, 0.135)
        brow = 0.28 * gauss(z, 78.66, 0.145) * (gauss(at, 0.36, 0.28) + 0.52 * gauss(at, 0.0, 0.16))

        # 5. Soft classical cheekbones & harmonious jaw contour
        cheekbone = 0.20 * gauss(z, 77.72, 0.34) * gauss(at, 0.62, 0.24)
        cheek_plane = -0.07 * gauss(z, 76.92, 0.36) * gauss(at, 0.44, 0.22)

        dy_front = (
            chin + upper_lip + lip_part + lower_lip + chin_dip
            + nose_bridge + nostrils + philtrum
            + eye_socket + eyeball + upper_lid + lower_lid + brow
            + cheekbone + cheek_plane
        ) * front_mask

    # 6. Smooth Classical Hair Volume strictly at temples/sides/occiput (clean serene forehead, zero spikes!)
    side_back = smoothstep(0.65, 1.35, at)
    hair_z_mask = smoothstep(76.40, 77.40, z) * smoothstep(80.62, 79.85, z)
    if side_back > 0.001 and hair_z_mask > 0.001:
        gentle_wave = 0.09 * math.sin(8.0 * at + (z - 77.5) * 2.2)
        dr += (0.24 + gentle_wave) * side_back * hair_z_mask

    # Neck sternocleidomastoid contour
    dr += 0.08 * gauss(z, 74.4, 0.50) * gauss(abs(at - 0.55), 0.0, 0.20)

    x = (rx + dr) * st
    y = yc - (ry + dr) * ct - dy_front
    return Vector((x, y, z))


def build_liberty_head_hair_crown(bm_copper, bm_shadow, bm_dark):
    # 1. Head & Face Mesh with Non-Uniform Dense Z-Rings Concentrated on Facial Features (Z=75.3..79.2)!
    n_seg = 52
    z_vals = (
        [73.75, 74.25, 74.70, 75.08]
        + [75.35 + (79.25 - 75.35) * (i / 24.0) for i in range(25)]  # 25 ultra-crisp facial rings!
        + [79.55, 79.88, 80.20, 80.46, 80.66]
    )

    rings = []
    for z in z_vals:
        ring = [bm_copper.verts.new(_eval_head_point(z, 2.0 * math.pi * s / n_seg)) for s in range(n_seg)]
        rings.append(ring)

    for i in range(len(z_vals) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(n_seg):
            sn = (s + 1) % n_seg
            bm_copper.faces.new([r0[s], r0[sn], r1[sn], r1[s]])

    c_top = bm_copper.verts.new((0.0, 0.16, 80.70))
    for s in range(n_seg):
        sn = (s + 1) % n_seg
        bm_copper.faces.new([rings[-1][s], rings[-1][sn], c_top])

    # 2. Smooth Swept Classical Wavy Temple Hair Rolls + Rear Chignon Bun + Soft Neck Ringlets
    _bm_add_torus(bm_copper, (0.0, 1.72, 77.30), major_r=0.72, minor_r=0.44, major_segs=18, minor_segs=9, rot_euler=(math.radians(78), 0.0, 0.0))
    _bm_add_torus(bm_copper, (0.0, 1.94, 77.26), major_r=0.40, minor_r=0.32, major_segs=14, minor_segs=7, rot_euler=(math.radians(78), 0.0, 0.0))

    for side in (-1.0, 1.0):
        # Classical Greek wavy hair crown tucked neatly UNDER the diadem rim & sweeping cleanly BEHIND temples/ears!
        roll_pts = [
            Vector((side * 0.22, -1.42, 79.34)),  # Center part nestled snugly right under the crown diadem brow!
            Vector((side * 0.92, -1.26, 79.22)),  # Soft wave framing upper hairline above brow
            Vector((side * 1.54, -0.62, 78.82)),  # Outside upper temple (100% clear of eyes & brow!)
            Vector((side * 1.72,  0.18, 78.12)),  # Sweeping gracefully over ear
            Vector((side * 1.50,  1.06, 77.52)),  # Wrapping around back occiput
            Vector((side * 0.72,  1.68, 77.32)),  # Merging seamlessly into rear chignon bun!
        ]
        _bm_add_tube_along_curve(
            bm_copper, roll_pts, [0.22, 0.32, 0.42, 0.48, 0.48, 0.38], radial_segs=14, oval_ratio=0.76,
            twist_fn=lambda t, a: 0.06 * math.sin(5.0 * a + t * 4.5),
        )
        # Soft cascading classical neck ringlets flowing behind ears onto shoulders
        curl_pts = [
            Vector((side * 1.38,  0.52, 76.95)),
            Vector((side * 1.44,  0.24, 76.00)),
            Vector((side * 1.54, -0.02, 75.05)),
            Vector((side * 1.78, -0.08, 74.15)),
            Vector((side * 2.08,  0.00, 73.55)),
        ]
        _bm_add_tube_along_curve(bm_copper, curl_pts, [0.28, 0.26, 0.22, 0.18, 0.11], radial_segs=10)

    # 3. SNUG AUTHENTIC CROWN DIADEM + 25 FLUSH RECESSED WINDOWS + 7 BOLD SPIKES!
    crown_origin = Vector((0.0, -0.04, 79.10))
    crown_rot = Euler((math.radians(-16.0), 0.0, 0.0), "XYZ").to_matrix()

    band_u = 32
    band_prof = [
        (-0.18, -0.06),
        ( 0.08, -0.06),
        ( 0.18,  0.06),
        ( 0.08,  0.16),
        ( 0.08,  0.66),
        ( 0.24,  0.80),
        ( 0.20,  0.94),
        (-0.20,  0.90),
    ]
    n_p = len(band_prof)
    band_rings = []
    for iu in range(band_u):
        u = iu / (band_u - 1)
        ang = -math.radians(118) + u * math.radians(236)
        arch_lift = 0.24 * math.cos(ang * 0.72)
        base_rx, base_ry = 1.62, 1.78
        ring = []
        for r_off, z_loc in band_prof:
            local_p = Vector(((base_rx + r_off) * math.sin(ang), -(base_ry + r_off) * math.cos(ang), z_loc + arch_lift))
            ring.append(bm_copper.verts.new(crown_origin + crown_rot @ local_p))
        band_rings.append(ring)

    for iu in range(band_u - 1):
        r0, r1 = band_rings[iu], band_rings[iu + 1]
        for ip in range(n_p):
            ipn = (ip + 1) % n_p
            bm_copper.faces.new([r0[ip], r0[ipn], r1[ipn], r1[ip]])
    bm_copper.faces.new(list(reversed(band_rings[0])))
    bm_copper.faces.new(band_rings[-1])

    # 25 Sleek Flush Dark Observation Window Panes inside the recessed diadem channel
    n_win = 25
    for iw in range(n_win):
        frac = (iw + 0.5) / n_win
        ang = -math.radians(102) + frac * math.radians(204)
        arch_lift = 0.24 * math.cos(ang * 0.72)
        da = math.radians(2.8)
        rx_w, ry_w = 1.725, 1.885
        z_lo, z_hi = 0.19 + arch_lift, 0.63 + arch_lift
        pts = [
            crown_origin + crown_rot @ Vector((rx_w * math.sin(ang - da), -ry_w * math.cos(ang - da), z_lo)),
            crown_origin + crown_rot @ Vector((rx_w * math.sin(ang + da), -ry_w * math.cos(ang + da), z_lo)),
            crown_origin + crown_rot @ Vector((rx_w * math.sin(ang + da), -ry_w * math.cos(ang + da), z_hi)),
            crown_origin + crown_rot @ Vector((rx_w * math.sin(ang - da), -ry_w * math.cos(ang - da), z_hi)),
        ]
        bm_dark.faces.new([bm_dark.verts.new(p) for p in pts])

    # 7 ICONIC BOLD RADIATING CROWN SPIKES
    spike_specs = [
        (-80.0, 3.35),
        (-53.0, 3.70),
        (-26.5, 4.00),
        (  0.0, 4.25),
        ( 26.5, 4.00),
        ( 53.0, 3.70),
        ( 80.0, 3.35),
    ]
    for deg, length in spike_specs:
        ang = math.radians(deg)
        base_local = Vector((1.66 * math.sin(ang), -1.62 * (1.0 - 0.52 * abs(math.sin(ang))), 0.78 + 0.24 * math.cos(ang * 0.72)))
        dir_local = Vector((math.sin(ang), -0.14 * math.cos(ang), math.cos(ang))).normalized()

        base_w = crown_origin + crown_rot @ base_local
        dir_w = (crown_rot @ dir_local).normalized()

        fwd_w = (crown_rot @ Vector((0.0, -1.0, 0.0))).normalized()
        side_w = dir_w.cross(fwd_w).normalized()
        face_w = side_w.cross(dir_w).normalized()

        sock_rings = []
        for s_t, s_rx, s_ry in ((-0.05, 0.34, 0.26), (0.18, 0.30, 0.22), (0.36, 0.24, 0.18)):
            ring = [bm_shadow.verts.new(base_w + dir_w * s_t + side_w * (math.cos(2.0 * math.pi * k / 8) * s_rx) + face_w * (math.sin(2.0 * math.pi * k / 8) * s_ry)) for k in range(8)]
            sock_rings.append(ring)
        for ir in range(len(sock_rings) - 1):
            r0, r1 = sock_rings[ir], sock_rings[ir + 1]
            for k in range(8):
                kn = (k + 1) % 8
                bm_shadow.faces.new([r0[k], r0[kn], r1[kn], r1[k]])

        blade_stations = [
            (0.20, 0.28, 0.19),
            (0.65, 0.25, 0.17),
            (length * 0.48, 0.17, 0.12),
            (length * 0.80, 0.09, 0.07),
            (length, 0.015, 0.012),
        ]
        b_rings = []
        for dist, w_s, w_f in blade_stations:
            ring = []
            for k in range(6):
                a = 2.0 * math.pi * k / 6
                flute = 1.0 if (k in (0, 3)) else 0.78
                ring.append(bm_copper.verts.new(base_w + dir_w * dist + side_w * (math.cos(a) * w_s * flute) + face_w * (math.sin(a) * w_f * flute)))
            b_rings.append(ring)
        for ir in range(len(b_rings) - 1):
            r0, r1 = b_rings[ir], b_rings[ir + 1]
            for k in range(6):
                kn = (k + 1) % 6
                bm_copper.faces.new([r0[k], r0[kn], r1[kn], r1[k]])
        tip_v = bm_copper.verts.new(base_w + dir_w * (length + 0.06))
        for k in range(6):
            kn = (k + 1) % 6
            bm_copper.faces.new([b_rings[-1][k], b_rings[-1][kn], tip_v])


# =============================================================================
# LEFT ARM (+X) & AUTHENTIC TABULA ANSATA TABLET (100% CLEAR OF CHEST!)
# =============================================================================

def build_left_arm_and_tablet(bm_copper, bm_shadow):
    # Smooth, natural 9-point classical arc cradling the tablet cleanly proud of her torso!
    arm_pts = [
        Vector((2.55,  0.10, 72.75)),
        Vector((3.62, -0.08, 72.05)),
        Vector((4.38, -0.32, 70.30)),
        Vector((4.68, -0.62, 68.35)),
        Vector((4.68, -1.12, 66.75)),
        Vector((4.42, -1.82, 66.40)),
        Vector((3.95, -2.52, 66.72)),
        Vector((3.45, -2.92, 67.20)),
        Vector((3.08, -3.08, 67.45)),
    ]
    arm_rads = [1.24, 1.20, 1.10, 1.02, 0.96, 0.86, 0.74, 0.58, 0.48]
    _bm_add_tube_along_curve(
        bm_copper, arm_pts, arm_rads, radial_segs=18,
        twist_fn=lambda t, a: 0.12 * math.sin(5.0 * a + t * 3.0) * smoothstep(0.75, 0.15, t),
    )

    drape_pts = [
        Vector((4.52, -0.38, 69.10)),
        Vector((4.82, -1.02, 66.55)),
        Vector((4.56, -1.72, 64.95)),
        Vector((4.02, -2.18, 64.65)),
    ]
    _bm_add_tube_along_curve(
        bm_copper, drape_pts, [0.95, 1.22, 1.12, 0.70], radial_segs=16, oval_ratio=0.65,
        twist_fn=lambda t, a: 0.14 * math.sin(4.0 * a + t * 2.5),
    )

    hand_base = Vector((3.18, -3.08, 67.45))
    for fi in range(4):
        z_off = -0.18 + fi * 0.22
        f0 = hand_base + Vector((-0.10, -0.24, z_off))
        f1 = f0 + Vector((-0.44, -0.15, 0.14))
        f2 = f1 + Vector((-0.34,  0.14, 0.08))
        _bm_add_tube_along_curve(bm_copper, [f0, f1, f2], [0.14, 0.12, 0.08], radial_segs=7)

    # AUTHENTIC BEVELED TABULA ANSATA TABLET positioned cleanly clear of chest & folds!
    tab_center = Vector((3.62, -2.58, 70.55))
    tab_rot = Euler((math.radians(-9.0), math.radians(-13.0), math.radians(-24.0)), "XYZ").to_matrix()

    def tab_pt(lx, ly, lz):
        return tab_center + tab_rot @ Vector((lx, ly, lz))

    w_half = 2.02
    h_bot = -3.45
    h_shoulder = 2.85
    h_apex = 3.60
    thick = 0.64

    outline_2d = [
        (-w_half, h_bot),
        ( w_half, h_bot),
        ( w_half, -0.78),
        ( w_half + 0.36, -1.06),
        ( w_half + 0.36,  0.66),
        ( w_half,  0.38),
        ( w_half, h_shoulder),
        ( w_half * 0.68, h_shoulder + 0.45),
        ( w_half * 0.32, h_apex - 0.08),
        ( 0.0, h_apex),
        (-w_half * 0.32, h_apex - 0.08),
        (-w_half * 0.68, h_shoulder + 0.45),
        (-w_half, h_shoulder),
        (-w_half,  0.38),
        (-w_half - 0.36,  0.66),
        (-w_half - 0.36, -1.06),
        (-w_half, -0.78),
    ]

    bm_tab = bmesh.new()
    n_ol = len(outline_2d)
    slices = [
        (-thick * 0.50, 0.94),
        (-thick * 0.40, 1.00),
        ( thick * 0.40, 1.00),
        ( thick * 0.50, 0.94),
    ]
    t_rings = [[bm_tab.verts.new(tab_pt(lx * sc, ly, lz * sc)) for lx, lz in outline_2d] for ly, sc in slices]
    for is_i in range(len(t_rings) - 1):
        r0, r1 = t_rings[is_i], t_rings[is_i + 1]
        for k in range(n_ol):
            kn = (k + 1) % n_ol
            bm_tab.faces.new([r0[k], r0[kn], r1[kn], r1[k]])
    bm_tab.faces.new(list(reversed(t_rings[0])))
    bm_tab.faces.new(t_rings[-1])

    bmesh.ops.recalc_face_normals(bm_tab, faces=bm_tab.faces)
    vmap = {v: bm_copper.verts.new(v.co) for v in bm_tab.verts}
    for f in bm_tab.faces:
        bm_copper.faces.new([vmap[v] for v in f.verts])
    bm_tab.free()

    tab_euler = tab_rot.to_euler()
    p_panel = tab_pt(0.0, -thick * 0.50 - 0.03, -0.10)
    _bm_add_relief_box(bm_shadow, 3.22, 0.12, 5.45, p_panel.x, p_panel.y, p_panel.z, rot_euler=tab_euler, omit_faces="+Y")

    for fx, fz, fw, fh in (
        (0.0,   -2.98, 3.65, 0.30),
        (0.0,    2.72, 3.65, 0.30),
        (-1.68, -0.12, 0.30, 5.95),
        ( 1.68, -0.12, 0.30, 5.95),
    ):
        fp = tab_pt(fx, -thick * 0.50 - 0.12, fz)
        _bm_add_relief_box(bm_copper, fw, 0.18, fh, fp.x, fp.y, fp.z, rot_euler=tab_euler, omit_faces="+Y")

    for gx in (-1.10, -0.72, -0.34, 0.04, 0.58, 0.98):
        gp = tab_pt(gx, -thick * 0.50 - 0.10, 1.15)
        _bm_add_relief_box(bm_copper, 0.20, 0.10, 0.68, gp.x, gp.y, gp.z, rot_euler=tab_euler, omit_faces="+Y")
    p_div = tab_pt(0.0, -thick * 0.50 - 0.10, 0.32)
    _bm_add_relief_box(bm_copper, 2.65, 0.10, 0.14, p_div.x, p_div.y, p_div.z, rot_euler=tab_euler, omit_faces="+Y")
    for i in range(9):
        gx = -1.24 + i * 0.31
        gp = tab_pt(gx, -thick * 0.50 - 0.10, -0.58)
        _bm_add_relief_box(bm_copper, 0.16, 0.10, 0.74, gp.x, gp.y, gp.z, rot_euler=tab_euler, omit_faces="+Y")


# =============================================================================
# RAISED RIGHT ARM (-X), TORCH BALCONY & 24K GILDED FLAME (Z = 73.5 .. 93.00m)
# =============================================================================

def build_right_arm_and_torch(bm_copper, bm_shadow, bm_gold, bm_glow):
    tx, ty = -4.30, -0.95

    r_arm_pts = [
        Vector((-2.60, -0.05, 73.55)),
        Vector((-3.45, -0.20, 74.95)),
        Vector((-3.88, -0.38, 77.15)),
        Vector((-4.04, -0.50, 78.65)),
        Vector((-4.12, -0.58, 79.25)),
        Vector((-4.18, -0.68, 80.60)),
        Vector((-4.25, -0.82, 82.65)),
        Vector((-4.28, -0.92, 84.35)),
    ]
    r_arm_rads = [1.34, 1.24, 1.12, 1.18, 0.90, 0.85, 0.74, 0.60]
    _bm_add_tube_along_curve(
        bm_copper, r_arm_pts, r_arm_rads, radial_segs=22,
        twist_fn=lambda t, a: 0.10 * math.sin(6.0 * a + t * 2.5) * smoothstep(0.56, 0.30, t),
    )

    u_s, v_s = 12, 10
    s_out, s_in = [], []
    for iv in range(v_s):
        v = iv / (v_s - 1)
        ro_row, ri_row = [], []
        for iu in range(u_s):
            u = iu / (u_s - 1)
            p_top = Vector((
                -2.85 + (-4.06 - -2.85) * u,
                -0.18 + (-0.52 - -0.18) * u,
                73.85 + (78.80 - 73.85) * u,
            ))
            drop = 3.90 * (1.0 - 0.38 * u) + 0.60 * math.sin(u * math.pi)
            p_bot = Vector((p_top.x + 0.35 * (1.0 - u), p_top.y + 0.15, p_top.z - drop))
            p = p_bot.lerp(p_top, v)
            fold_y = 0.38 * math.sin(u * 4.5 * math.pi + 0.4) * (1.0 - 0.5 * v)
            thick = 0.26 + 0.28 * v
            ro_row.append(bm_copper.verts.new(p + Vector((0.0, fold_y - thick * 0.5, 0.0))))
            ri_row.append(bm_copper.verts.new(p + Vector((0.0, fold_y + thick * 0.5, 0.0))))
        s_out.append(ro_row)
        s_in.append(ri_row)

    for iv in range(v_s - 1):
        for iu in range(u_s - 1):
            bm_copper.faces.new([s_out[iv][iu], s_out[iv][iu + 1], s_out[iv + 1][iu + 1], s_out[iv + 1][iu]])
            bm_copper.faces.new([s_in[iv][iu + 1], s_in[iv][iu], s_in[iv + 1][iu], s_in[iv + 1][iu + 1]])
    for iu in range(u_s - 1):
        bm_copper.faces.new([s_in[0][iu], s_in[0][iu + 1], s_out[0][iu + 1], s_out[0][iu]])
        bm_copper.faces.new([s_out[-1][iu], s_out[-1][iu + 1], s_in[-1][iu + 1], s_in[-1][iu]])
    for iv in range(v_s - 1):
        bm_copper.faces.new([s_in[iv][0], s_out[iv][0], s_out[iv + 1][0], s_in[iv + 1][0]])
        bm_copper.faces.new([s_out[iv][-1], s_in[iv][-1], s_in[iv + 1][-1], s_out[iv + 1][-1]])

    # Sculpted Right Hand gripping Torch Shaft
    _bm_add_tube_along_curve(
        bm_copper,
        [Vector((tx + 0.05, ty + 0.12, 84.15)), Vector((tx + 0.12, ty + 0.35, 84.95)), Vector((tx + 0.06, ty + 0.28, 85.65))],
        [0.62, 0.68, 0.56], radial_segs=12, oval_ratio=0.82,
    )
    for fi in range(4):
        fz = 84.58 + fi * 0.32
        f_pts = [Vector((tx + 0.68 * math.cos(math.radians(-10.0 + s_k * 38.0)), ty - 0.68 * math.sin(math.radians(-10.0 + s_k * 38.0)), fz + 0.05 * s_k)) for s_k in range(6)]
        _bm_add_tube_along_curve(bm_copper, f_pts, [0.16, 0.16, 0.15, 0.14, 0.12, 0.10], radial_segs=7)
    thumb_pts = [
        Vector((tx + 0.45, ty + 0.15, 84.70)),
        Vector((tx + 0.68, ty - 0.22, 85.15)),
        Vector((tx + 0.35, ty - 0.65, 85.55)),
        Vector((tx - 0.15, ty - 0.68, 85.72)),
    ]
    _bm_add_tube_along_curve(bm_copper, thumb_pts, [0.22, 0.19, 0.16, 0.13], radial_segs=7)

    # Monumental Torch Shaft, Fluted Chalice Cup & Circular Observation Balcony
    torch_profile = [
        (0.24, 83.25),
        (0.46, 83.48),
        (0.36, 83.78),
        (0.54, 84.18),
        (0.50, 85.80),
        (0.68, 86.02),
        (0.58, 86.20),
        (0.95, 86.58),
        (1.48, 86.95),
        (1.94, 87.08),
        (1.96, 87.28),
        (1.88, 87.34),
        (1.12, 87.34),
        (1.06, 88.25),
        (1.28, 88.52),
        (1.36, 88.92),
        (1.18, 89.18),
    ]
    _bm_add_cylinder_lathe(bm_copper, torch_profile, cx=tx, cy=ty, segments=28, cap_bot=True, cap_top=True)

    # 12 Sculpted Corbel Console Brackets supporting the Circular Observation Balcony
    for k in range(12):
        ang = 2.0 * math.pi * k / 12
        bp = Vector((tx + math.cos(ang) * 1.28, ty + math.sin(ang) * 1.28, 86.78))
        _bm_add_relief_box(bm_shadow, 0.72, 0.16, 0.52, bp.x, bp.y, bp.z, rot_euler=(0.0, math.radians(-26.0), ang), omit_faces="+Z")

    # Circular Observation Balcony Filigree Railing (Z = 87.32 .. 88.36m, radius = 1.84m, 24+ segs!)
    rail_r = 1.84
    _bm_add_torus(bm_shadow, (tx, ty, 87.42), major_r=rail_r, minor_r=0.075, major_segs=24, minor_segs=6)
    _bm_add_torus(bm_shadow, (tx, ty, 87.88), major_r=rail_r, minor_r=0.055, major_segs=24, minor_segs=6)
    _bm_add_torus(bm_shadow, (tx, ty, 88.34), major_r=rail_r, minor_r=0.090, major_segs=24, minor_segs=7)

    n_posts = 12
    for k in range(n_posts):
        a0 = 2.0 * math.pi * k / n_posts
        a1 = 2.0 * math.pi * (k + 1) / n_posts
        p0_b = Vector((tx + rail_r * math.cos(a0), ty + rail_r * math.sin(a0), 87.34))
        p0_t = Vector((tx + rail_r * math.cos(a0), ty + rail_r * math.sin(a0), 88.34))
        p1_b = Vector((tx + rail_r * math.cos(a1), ty + rail_r * math.sin(a1), 87.34))
        p1_t = Vector((tx + rail_r * math.cos(a1), ty + rail_r * math.sin(a1), 88.34))
        _bm_add_tube_along_curve(bm_shadow, [p0_b, p0_t], [0.068, 0.068], radial_segs=5, cap_start=False, cap_end=False)
        _bm_add_tube_along_curve(bm_shadow, [p0_b + Vector((0, 0, 0.08)), p1_t - Vector((0, 0, 0.06))], [0.038, 0.038], radial_segs=4, cap_start=False, cap_end=False)
        _bm_add_tube_along_curve(bm_shadow, [p1_b + Vector((0, 0, 0.08)), p0_t - Vector((0, 0, 0.06))], [0.038, 0.038], radial_segs=4, cap_start=False, cap_end=False)

    # Upper Torch Lantern Rim + 12 Ornamental Ribs + Gilded Flame Collar
    _bm_add_cylinder_lathe(bm_glow, [(1.10, 88.18), (1.14, 88.50), (1.22, 88.95)], cx=tx, cy=ty, segments=24, cap_bot=False, cap_top=False)
    for k in range(12):
        ang = 2.0 * math.pi * k / 12
        rp = Vector((tx + math.cos(ang) * 1.24, ty + math.sin(ang) * 1.24, 88.62))
        _bm_add_relief_box(bm_shadow, 0.16, 0.14, 0.88, rp.x, rp.y, rp.z, rot_euler=(0.0, math.radians(-12.0), ang), omit_faces="-X")
    _bm_add_torus(bm_gold, (tx, ty, 89.10), major_r=1.18, minor_r=0.14, major_segs=24, minor_segs=7)

    # ICONIC 24-KARAT GILDED SWIRLING REPOUSSÉ FLAME (Z = 89.02 .. EXACT 93.000m!)
    z_f0 = 89.02
    z_f1 = TOTAL_HEIGHT
    f_rings_n = 22
    f_segs = 26
    f_rings = []

    for ir in range(f_rings_n):
        t = ir / (f_rings_n - 1)
        z = z_f0 + (z_f1 - z_f0) * t
        base_r = 1.18 * math.sin(math.pow(t, 0.56) * math.pi * 0.88 + 0.18) * (1.0 - 0.96 * math.pow(t, 1.45))
        if ir == f_rings_n - 1:
            base_r = 0.015
        sway_x = 0.28 * math.sin(t * math.pi * 1.40) * (1.0 - 0.30 * t)
        sway_y = -0.20 * math.sin(t * math.pi * 1.10) * (1.0 - 0.25 * t)

        ring = []
        for s in range(f_segs):
            ang = 2.0 * math.pi * s / f_segs
            spiral_phase = 5.0 * ang - t * 3.4
            lobe = (0.5 + 0.5 * math.sin(spiral_phase)) ** 1.65
            sub_lobe = 0.5 + 0.5 * math.sin(10.0 * ang - t * 5.6 + 0.8)
            r_eff = base_r * (0.70 + 0.52 * lobe + 0.12 * sub_lobe)
            ring.append(bm_gold.verts.new((tx + sway_x + r_eff * math.cos(ang), ty + sway_y + r_eff * math.sin(ang), z)))
        f_rings.append(ring)

    for ir in range(f_rings_n - 1):
        r0, r1 = f_rings[ir], f_rings[ir + 1]
        for s in range(f_segs):
            sn = (s + 1) % f_segs
            bm_gold.faces.new([r0[s], r0[sn], r1[sn], r1[s]])

    apex_x = tx + 0.28 * math.sin(math.pi * 1.40) * 0.70
    apex_y = ty - 0.20 * math.sin(math.pi * 1.10) * 0.75
    v_apex = bm_gold.verts.new((apex_x, apex_y, TOTAL_HEIGHT))
    for s in range(f_segs):
        sn = (s + 1) % f_segs
        bm_gold.faces.new([f_rings[-1][s], f_rings[-1][sn], v_apex])

    for k in range(6):
        a0 = 2.0 * math.pi * k / 6 + 0.25
        h_tip = 91.45 + 0.45 * (k % 2)
        t_pts, t_rads = [], []
        for step in range(7):
            u = step / 6.0
            a = a0 + u * 0.72
            r_out = (0.98 + 0.26 * math.sin(u * math.pi)) * (1.0 - 0.46 * u * u)
            z_p = 89.10 + (h_tip - 89.10) * u
            t_pts.append(Vector((tx + r_out * math.cos(a), ty + r_out * math.sin(a), z_p)))
            t_rads.append(max(0.03, 0.34 * math.sin(u * math.pi * 0.85 + 0.22) * (1.0 - 0.88 * u)))
        _bm_add_tube_along_curve(bm_gold, t_pts, t_rads, radial_segs=7, oval_ratio=0.72)


def build_lady_liberty(mats):
    bm_copper = bmesh.new()
    bm_shadow = bmesh.new()
    bm_dark = bmesh.new()
    bm_gold = bmesh.new()
    bm_glow = bmesh.new()

    build_liberty_robe_and_mantle(bm_copper, bm_shadow)
    build_liberty_head_hair_crown(bm_copper, bm_shadow, bm_dark)
    build_left_arm_and_tablet(bm_copper, bm_shadow)
    build_right_arm_and_torch(bm_copper, bm_shadow, bm_gold, bm_glow)

    # Seamless back-seam cylindrical UVs with low horizontal repeat (0.65) -> silky smooth face + zero UV seam bloat!
    _bm_to_obj("Liberty_CopperStatue", bm_copper, mats["copper_patina"], smooth_all=True, uv_scale=0.055, cylindrical_uv=True, cyl_u_repeat=0.65)
    _bm_to_obj("Liberty_CopperDetails", bm_shadow, mats["copper_shadow"], smooth_all=True, uv_scale=0.14, cylindrical_uv=True, cyl_u_repeat=1.0)
    _bm_to_obj("Liberty_CrownWindows", bm_dark, mats["dark_bronze"], smooth=False, uv_scale=0.35)
    _bm_to_obj("Liberty_GoldFlame", bm_gold, mats["gold_flame"], smooth_all=True, uv_scale=0.25, cylindrical_uv=True, cyl_center=(-4.30, -0.95), cyl_u_repeat=1.0)
    _bm_to_obj("Liberty_TorchLantern", bm_glow, mats["warm_lantern"], smooth_all=True, uv_scale=0.45, cylindrical_uv=True, cyl_center=(-4.30, -0.95), cyl_u_repeat=1.0)


# =============================================================================
# MERGE BY MATERIAL, BOUNDS VERIFICATION & OPTIONAL CLOSE-UP DEBUG SHOTS
# =============================================================================

def merge_meshes_by_material():
    scene = bpy.context.scene
    mesh_objs = [o for o in scene.objects if o.type == "MESH"]
    groups = {}
    for obj in mesh_objs:
        mat = obj.data.materials[0] if obj.data.materials else None
        key = mat.name if mat else "NoMat"
        groups.setdefault(key, (mat, []))[1].append(obj)

    for mat_name, (mat, objs) in groups.items():
        if len(objs) == 1:
            continue
        bm_out = bmesh.new()
        uv_out = bm_out.loops.layers.uv.verify()
        for obj in objs:
            bm_in = bmesh.new()
            bm_in.from_mesh(obj.data)
            bm_in.transform(obj.matrix_world)
            uv_in = bm_in.loops.layers.uv.active
            vmap = {v: bm_out.verts.new(v.co) for v in bm_in.verts}
            for f in bm_in.faces:
                try:
                    nf = bm_out.faces.new([vmap[v] for v in f.verts])
                    nf.smooth = f.smooth
                    if uv_in is not None:
                        for li, lo in zip(f.loops, nf.loops):
                            lo[uv_out].uv = li[uv_in].uv.copy()
                except ValueError:
                    pass
            bm_in.free()

        me = bpy.data.meshes.new(f"StatueOfLiberty_{mat_name}")
        bm_out.to_mesh(me)
        bm_out.free()
        merged = bpy.data.objects.new(f"StatueOfLiberty_{mat_name}", me)
        scene.collection.objects.link(merged)
        if mat is not None:
            merged.data.materials.append(mat)
        me.update()

        for obj in objs:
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
    os.makedirs(debug_dir, exist_ok=True)
    scene = bpy.context.scene
    cam = scene.camera
    if not cam:
        return
    scene.render.resolution_x = 640
    scene.render.resolution_y = 480
    shots = [
        ("liberty_head_crown.png",  Vector((  6.5, -14.5, 79.0)), Vector((  0.1,  -0.4, 78.2)), 48.0),
        ("liberty_statue_hero.png", Vector(( 22.0, -34.0, 74.0)), Vector(( -0.6,  -0.5, 70.5)), 40.0),
        ("liberty_torch.png",       Vector((  3.5, -12.0, 90.0)), Vector(( -4.2,  -0.9, 88.6)), 48.0),
        ("liberty_pedestal.png",    Vector(( 34.0, -40.0, 34.0)), Vector((  0.0,   0.0, 28.0)), 42.0),
        ("liberty_starfort.png",    Vector(( 55.0, -75.0, 72.0)), Vector((  0.0,   0.0, 14.0)), 36.0),
    ]
    for fname, loc, target, lens in shots:
        cam.data.lens = lens
        cam.location = loc
        cam.rotation_euler = (target - loc).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(debug_dir, fname)
        bpy.ops.render.render(write_still=True)


# =============================================================================
# MAIN ENTRYPOINT
# =============================================================================

def main():
    clear_scene()

    # 7 True Baked PBR Materials (hero textures at 256px, secondary trims at 128px, glow at 64px)
    mats = {
        "copper_patina": make_pbr_material(
            "Liberty_CopperPatina",
            pattern="copper_patina",
            base_rgb=(0.41, 0.69, 0.59),
            accent_rgb=(0.20, 0.40, 0.35),
            roughness=0.48,
            metallic=0.38,
            tex_size=256,
        ),
        "copper_shadow": make_pbr_material(
            "Liberty_CopperShadow",
            pattern="copper_patina",
            base_rgb=(0.23, 0.44, 0.38),
            accent_rgb=(0.12, 0.24, 0.21),
            roughness=0.54,
            metallic=0.46,
            tex_size=128,
        ),
        "granite_light": make_pbr_material(
            "Liberty_StonyCreekGranite",
            pattern="granite",
            base_rgb=(0.68, 0.63, 0.57),
            accent_rgb=(0.38, 0.34, 0.30),
            roughness=0.66,
            metallic=0.03,
            tex_size=256,
        ),
        "fort_granite": make_pbr_material(
            "Liberty_FortWoodGranite",
            pattern="granite",
            base_rgb=(0.48, 0.46, 0.43),
            accent_rgb=(0.24, 0.23, 0.21),
            roughness=0.76,
            metallic=0.04,
            tex_size=128,
        ),
        "dark_bronze": make_pbr_material(
            "Liberty_DarkBronze",
            pattern="dark_steel",
            base_rgb=(0.14, 0.13, 0.11),
            accent_rgb=(0.06, 0.05, 0.04),
            roughness=0.38,
            metallic=0.70,
            tex_size=64,
        ),
        "gold_flame": make_pbr_material(
            "Liberty_GoldFlame",
            pattern="gold_flame",
            base_rgb=(1.00, 0.72, 0.14),
            roughness=0.18,
            metallic=0.84,
            emissive_rgb=(1.00, 0.58, 0.06),
            emissive_strength=1.65,
            tex_size=64,
        ),
        "warm_lantern": make_pbr_material(
            "Liberty_WarmLantern",
            pattern="gold_flame",
            base_rgb=(1.00, 0.90, 0.65),
            roughness=0.22,
            metallic=0.05,
            emissive_rgb=(1.00, 0.82, 0.48),
            emissive_strength=2.2,
            tex_size=64,
        ),
    }

    build_fort_wood(mats)
    build_beaux_arts_pedestal(mats)
    build_lady_liberty(mats)

    merge_meshes_by_material()
    verify_bounds()

    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)

    debug_dir = os.environ.get("LIBERTY_DEBUG_DIR")
    if debug_dir:
        render_optional_closeups(debug_dir)


if __name__ == "__main__":
    main()
