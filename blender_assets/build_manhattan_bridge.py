"""
Film-Reference 1:1 Architectural Asset Builder: The Manhattan Bridge (New York, 1909)
Designed by Leon Moisseiff with Beaux-Arts architecture by Carrere & Hastings.

Exact 1:1 Meter Envelope (Blender Z-up):
  - Span along X:    -460.00m to +460.00m (Total 920.00m)
  - Width along Y:    -18.00m to  +18.00m (Total  36.00m)
  - Height along Z:     0.00m to  102.40m (Exact gilded finial tip Z = 102.40m)
  - Towers at:       X = -224.0m (Manhattan) & X = +224.0m (Brooklyn), 448.0m main span
  - Double-Deck Z:   Lower roadway & 4 subway tracks at Z = 40.0m (at towers, cambered to 41.2m midspan),
                     Split upper 2+2 roadways at Z + 6.0m, cantilevered promenades at Y = +/-14.5..+/-18.0m
  - 4 Suspension Cables (Y = -14.5, -6.3, +6.3, +14.5), vertical suspenders every 20m.

Output GLB:  C:\\Users\\roese\\Documents\\Modding\\super-hero-new-york\\public\\assets\\landmarks\\manhattan_bridge.glb
Preview PNG: C:\\Users\\roese\\Documents\\Modding\\super-hero-new-york\\blender_assets\\renders\\manhattan_bridge.png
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
    add_catenary_cable,
    join_by_material_or_export,
)

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\manhattan_bridge.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\manhattan_bridge.png"

# ==============================================================================
# Exact 1:1 Architectural Constants (Meters, Blender Z-Up)
# ==============================================================================
SPAN_HALF_X = 460.0
ANCHOR_INNER_X = 432.0
DECK_HALF_Y = 18.0
TOWER_XS = (-224.0, 224.0)
TOWER_HEIGHT = 102.40

# Four structural alignment planes shared by tower legs, main cables,
# stiffening trusses, and vertical suspenders.
LINE_YS = (-14.5, -6.3, 6.3, 14.5)
BAY_PAIRS = ((-14.5, -6.3), (-6.3, 6.3), (6.3, 14.5))

# Main catenary cable geometry
SADDLE_Z = 92.40
MAIN_SAG = 43.00      # Midspan lowest cable centerline at Z = 49.40m (clears truss top 48.35m)
SIDE_ANCHOR_X = 442.0
SIDE_ANCHOR_Z = 45.40
SIDE_SAG = 10.20      # Matches tangent slope smoothly across tower saddle
CABLE_RADIUS = 0.48


def deck_z(x: float) -> float:
    """Graceful parabolic vertical camber of the lower roadway surface (exact 40.0m at towers +/-224m)."""
    return 41.20 - 1.20 * ((x / 224.0) ** 2)


def cable_z_and_slope(x: float):
    """Exact centerline Z and dZ/dX of the main catenary cables at span coordinate x."""
    ax = abs(x)
    sgn = 1.0 if x >= 0.0 else -1.0
    if ax <= 224.0:
        t = (x + 224.0) / 448.0
        z = SADDLE_Z - 4.0 * MAIN_SAG * t * (1.0 - t)
        dz_dx = (-4.0 * MAIN_SAG * (1.0 - 2.0 * t)) / 448.0
        return z, dz_dx
    span = SIDE_ANCHOR_X - 224.0
    t = max(0.0, min(1.0, (ax - 224.0) / span))
    z = SADDLE_Z * (1.0 - t) + SIDE_ANCHOR_Z * t - 4.0 * SIDE_SAG * t * (1.0 - t)
    dz_dax = (SIDE_ANCHOR_Z - SADDLE_Z - 4.0 * SIDE_SAG * (1.0 - 2.0 * t)) / span
    return z, dz_dax * sgn


def tower_leg_half_x(z: float) -> float:
    """Authentic Manhattan Bridge curved/tapered tower leg half-depth along X from pedestal to crown."""
    t = max(0.0, min(1.0, (z - 13.4) / (91.2 - 13.4)))
    return 2.15 + 2.15 * ((1.0 - t) ** 1.65)


def tower_leg_half_y(z: float) -> float:
    """Subtle lateral taper of each tower column along Y."""
    t = max(0.0, min(1.0, (z - 13.4) / (91.2 - 13.4)))
    return 1.02 + 0.24 * (1.0 - t)


# ==============================================================================
# Ultra-Lean Architectural BMesh Helpers (Zero-Seam UVs, < 1.5 MB GLB Target)
# ==============================================================================

def _uv_layer(bm):
    uv = bm.loops.layers.uv.active
    if uv is None:
        uv = bm.loops.layers.uv.new("UVMap")
    return uv


def _assign_box_uv_faces(faces, uv_lay, uv_scale: float):
    for f in faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                loop[uv_lay].uv = (co.x * uv_scale, co.y * uv_scale)
            elif ax >= ay:
                loop[uv_lay].uv = (co.y * uv_scale, co.z * uv_scale)
            else:
                loop[uv_lay].uv = (co.x * uv_scale, co.z * uv_scale)


def bm_add_box(bm, size, center, rot_euler=(0.0, 0.0, 0.0), uv_scale=0.09, open_caps_z=False, smooth_all=False):
    """Crisp architectural prism with tri-planar or zero-seam UVs (optionally omitting hidden Z caps)."""
    sx, sy, sz = size
    if sx <= 1e-4 or sy <= 1e-4 or sz <= 1e-4:
        return
    uv_lay = _uv_layer(bm)
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    xform = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    pts = [
        (-hx, -hy, -hz), (hx, -hy, -hz), (hx, hy, -hz), (-hx, hy, -hz),
        (-hx, -hy,  hz), (hx, -hy,  hz), (hx, hy,  hz), (-hx, hy,  hz),
    ]
    v = [bm.verts.new(xform @ Vector(p)) for p in pts]
    face_defs = [
        (0, 1, 5, 4),
        (1, 2, 6, 5),
        (2, 3, 7, 6),
        (3, 0, 4, 7),
    ]
    if not open_caps_z:
        face_defs.append((3, 2, 1, 0))
        face_defs.append((4, 5, 6, 7))
    new_faces = []
    for fd in face_defs:
        f = bm.faces.new([v[i] for i in fd])
        f.smooth = smooth_all
        f.normal_update()
        new_faces.append(f)
    if smooth_all:
        # Seamless UV so all 8 corners stay welded (only 8 glTF verts!)
        for f in new_faces:
            for loop in f.loops:
                co = loop.vert.co
                loop[uv_lay].uv = ((co.x + co.y) * uv_scale, co.z * uv_scale)
    else:
        _assign_box_uv_faces(new_faces, uv_lay, uv_scale)


def bm_add_plaque(bm, size, center, face_sign_x: float, uv_scale=0.14):
    """5-face outward projecting architectural plaque/medallion (omits hidden back face buried in steel)."""
    sx, sy, sz = size
    uv_lay = _uv_layer(bm)
    cx, cy, cz = center
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    pts = [
        (cx - hx, cy - hy, cz - hz), (cx + hx, cy - hy, cz - hz),
        (cx + hx, cy + hy, cz - hz), (cx - hx, cy + hy, cz - hz),
        (cx - hx, cy - hy, cz + hz), (cx + hx, cy - hy, cz + hz),
        (cx + hx, cy + hy, cz + hz), (cx - hx, cy + hy, cz + hz),
    ]
    v = [bm.verts.new(p) for p in pts]
    # Keep front exposed face + 4 cheeks; omit buried back face
    face_defs = [
        (0, 1, 5, 4), (2, 3, 7, 6), (3, 2, 1, 0), (4, 5, 6, 7),
        (1, 2, 6, 5) if face_sign_x > 0 else (3, 0, 4, 7),
    ]
    new_faces = []
    for fd in face_defs:
        f = bm.faces.new([v[i] for i in fd])
        f.smooth = False
        f.normal_update()
        new_faces.append(f)
    _assign_box_uv_faces(new_faces, uv_lay, uv_scale)


def bm_add_strut(bm, p0, p1, w_local: float, h_local: float, smooth_bar: bool = True, uv_scale: float = 0.12):
    """
    4-sided open-ended structural steel girder between p0 and p1.
    Uses symmetric zero-seam UV (0, 0.5, 1.0, 0.5, 0) so smooth_bar=True exports strictly 8 glTF verts!
    """
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-4:
        return
    uv_lay = _uv_layer(bm)
    axis = diff / length
    ref = Vector((1.0, 0.0, 0.0)) if abs(axis.x) < 0.85 else Vector((0.0, 1.0, 0.0))
    u = axis.cross(ref).normalized()
    v = axis.cross(u).normalized()
    hw = w_local * 0.5
    hh = h_local * 0.5
    offs = [
        -u * hw - v * hh,
        +u * hw - v * hh,
        +u * hw + v * hh,
        -u * hw + v * hh,
    ]
    r0 = [bm.verts.new(v0 + o) for o in offs]
    r1 = [bm.verts.new(v1 + o) for o in offs]
    v_len = length * uv_scale
    u_coords = (0.0, 0.5, 1.0, 0.5, 0.0)
    for i in range(4):
        ni = (i + 1) % 4
        f = bm.faces.new([r0[i], r0[ni], r1[ni], r1[i]])
        f.smooth = smooth_bar
        ua = u_coords[i]
        ub = u_coords[i + 1]
        for loop, uv_val in zip(f.loops, ((ua, 0.0), (ub, 0.0), (ub, v_len), (ua, v_len))):
            loop[uv_lay].uv = uv_val


def bm_add_tube(bm, p0, p1, r0_rad: float, r1_rad: float, segments: int = 10, uv_scale: float = 0.14):
    """Smooth cylindrical tube with zero-seam symmetric wrap UV (exact 2*segments glTF verts!)."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-4:
        return
    uv_lay = _uv_layer(bm)
    axis = diff / length
    ref = Vector((0.0, 0.0, 1.0)) if abs(axis.z) < 0.9 else Vector((1.0, 0.0, 0.0))
    u = ref.cross(axis).normalized()
    w = axis.cross(u).normalized()

    ring0 = []
    ring1 = []
    u_ring = []
    for s in range(segments):
        ang = (2.0 * math.pi * s) / segments
        dir_v = u * math.cos(ang) + w * math.sin(ang)
        ring0.append(bm.verts.new(v0 + dir_v * r0_rad))
        ring1.append(bm.verts.new(v1 + dir_v * r1_rad))
        # Continuous mirrored u in [0..1] around circle -> zero UV seam splits!
        u_ring.append(0.5 + 0.5 * math.cos(ang))

    v_len = length * uv_scale
    for s in range(segments):
        sn = (s + 1) % segments
        f = bm.faces.new([ring0[s], ring0[sn], ring1[sn], ring1[s]])
        f.smooth = True
        ua, ub = u_ring[s], u_ring[sn]
        for loop, uv_val in zip(f.loops, ((ua, 0.0), (ub, 0.0), (ub, v_len), (ua, v_len))):
            loop[uv_lay].uv = uv_val


def bm_add_lathe(bm, center_xy, profile_rz, segments: int = 24, smooth: bool = True, uv_scale: float = 0.24):
    """Revolve a (radius, z) profile around vertical axis with zero-seam symmetric cylindrical UV."""
    cx, cy = center_xy
    uv_lay = _uv_layer(bm)
    rings = []
    zs = []
    u_ring = [0.5 + 0.5 * math.cos(2.0 * math.pi * s / segments) for s in range(segments)]
    for r, z in profile_rz:
        zs.append(z)
        if r < 1e-4:
            rings.append([bm.verts.new((cx, cy, z))])
        else:
            ring = []
            for s in range(segments):
                ang = (2.0 * math.pi * s) / segments
                ring.append(bm.verts.new((cx + r * math.cos(ang), cy + r * math.sin(ang), z)))
            rings.append(ring)

    z_base = zs[0]
    for i in range(len(rings) - 1):
        ra, rb = rings[i], rings[i + 1]
        va = (zs[i] - z_base) * uv_scale
        vb = (zs[i + 1] - z_base) * uv_scale
        if len(ra) == 1 and len(rb) > 1:
            for s in range(segments):
                sn = (s + 1) % segments
                f = bm.faces.new([ra[0], rb[sn], rb[s]])
                f.smooth = smooth
                ua, ub = u_ring[s], u_ring[sn]
                for loop, uv_val in zip(f.loops, ((0.5 * (ua + ub), va), (ub, vb), (ua, vb))):
                    loop[uv_lay].uv = uv_val
        elif len(ra) > 1 and len(rb) == 1:
            for s in range(segments):
                sn = (s + 1) % segments
                f = bm.faces.new([ra[s], ra[sn], rb[0]])
                f.smooth = smooth
                ua, ub = u_ring[s], u_ring[sn]
                for loop, uv_val in zip(f.loops, ((ua, va), (ub, va), (0.5 * (ua + ub), vb))):
                    loop[uv_lay].uv = uv_val
        elif len(ra) > 1 and len(rb) > 1:
            for s in range(segments):
                sn = (s + 1) % segments
                f = bm.faces.new([ra[s], ra[sn], rb[sn], rb[s]])
                f.smooth = smooth
                ua, ub = u_ring[s], u_ring[sn]
                for loop, uv_val in zip(f.loops, ((ua, va), (ub, va), (ub, vb), (ua, vb))):
                    loop[uv_lay].uv = uv_val


def bm_add_oculus_ring(bm, center, major_r: float, half_depth_x: float, wall_t: float, major_segs: int = 24):
    """
    Deep 3D 24-segment circular Beaux-Arts bullseye oculus ring centered on upper X-bracing intersections.
    Welded 4-ring smooth drum uses strictly 4*major_segs = 96 glTF verts per ring!
    """
    cx, cy, cz = center
    uv_lay = _uv_layer(bm)
    r_in = max(0.15, major_r - wall_t * 0.5)
    r_out = major_r + wall_t * 0.5
    x_f = cx + half_depth_x
    x_b = cx - half_depth_x

    ro_f, ro_b, ri_b, ri_f = [], [], [], []
    u_ring = []
    for i in range(major_segs):
        a = (2.0 * math.pi * i) / major_segs
        ca, sa = math.cos(a), math.sin(a)
        ro_f.append(bm.verts.new((x_f, cy + r_out * ca, cz + r_out * sa)))
        ro_b.append(bm.verts.new((x_b, cy + r_out * ca, cz + r_out * sa)))
        ri_b.append(bm.verts.new((x_b, cy + r_in * ca, cz + r_in * sa)))
        ri_f.append(bm.verts.new((x_f, cy + r_in * ca, cz + r_in * sa)))
        u_ring.append(0.5 + 0.5 * ca)

    # Zero-seam continuous UV around the 4 ring edges (ro_f=0.0, ro_b=0.5, ri_b=1.0, ri_f=0.5)
    for i in range(major_segs):
        ni = (i + 1) % major_segs
        ua, ub = u_ring[i], u_ring[ni]
        quads = [
            ([ro_f[i], ro_b[i], ro_b[ni], ro_f[ni]], 0.0, 0.5),
            ([ro_b[i], ri_b[i], ri_b[ni], ro_b[ni]], 0.5, 1.0),
            ([ri_b[i], ri_f[i], ri_f[ni], ri_b[ni]], 1.0, 0.5),
            ([ri_f[i], ro_f[i], ro_f[ni], ri_f[ni]], 0.5, 0.0),
        ]
        for verts_q, va, vb in quads:
            f = bm.faces.new(verts_q)
            f.smooth = True
            for loop, uv_val in zip(f.loops, ((ua, va), (ua, vb), (ub, vb), (ub, va))):
                loop[uv_lay].uv = uv_val


def bm_add_lofted_strip(bm, xs, y0: float, y1: float, z_bot_fn, z_top_fn, uv_scale: float = 0.08, omit_bottom: bool = False, smooth_tube: bool = False):
    """
    Loft a continuous cambered prism along X following deck camber.
    - smooth_tube=False: 4 independent sharp-corner ribbons (ideal for wide roadway slabs & main chords)
    - smooth_tube=True:  welded 4-corner tube with zero-seam UV (50% fewer verts for slender rails/curbs!)
    """
    uv_lay = _uv_layer(bm)
    x0 = xs[0]
    if smooth_tube:
        rings = []
        for x in xs:
            zb, zt = z_bot_fn(x), z_top_fn(x)
            rings.append([
                bm.verts.new((x, y0, zb)),
                bm.verts.new((x, y1, zb)),
                bm.verts.new((x, y1, zt)),
                bm.verts.new((x, y0, zt)),
            ])
        v_coords = (0.0, 0.5, 1.0, 0.5, 0.0)
        for i in range(len(xs) - 1):
            ua = (xs[i] - x0) * uv_scale
            ub = (xs[i + 1] - x0) * uv_scale
            r0, r1 = rings[i], rings[i + 1]
            for k in range(4):
                if omit_bottom and k == 0:
                    continue
                kn = (k + 1) % 4
                f = bm.faces.new([r0[k], r0[kn], r1[kn], r1[k]])
                f.smooth = True
                for loop, uv_val in zip(f.loops, ((ua, v_coords[k]), (ua, v_coords[k + 1]), (ub, v_coords[k + 1]), (ub, v_coords[k]))):
                    loop[uv_lay].uv = uv_val
        return

    def _build_ribbon(p_a_fn, p_b_fn, v_span):
        va_list = [bm.verts.new(p_a_fn(x)) for x in xs]
        vb_list = [bm.verts.new(p_b_fn(x)) for x in xs]
        for i in range(len(xs) - 1):
            f = bm.faces.new([va_list[i], va_list[i + 1], vb_list[i + 1], vb_list[i]])
            f.smooth = True
            ua = (xs[i] - x0) * uv_scale
            ub = (xs[i + 1] - x0) * uv_scale
            for loop, uv_val in zip(f.loops, ((ua, 0.0), (ub, 0.0), (ub, v_span), (ua, v_span))):
                loop[uv_lay].uv = uv_val

    w_y = abs(y1 - y0) * uv_scale
    h_z = abs(z_top_fn(xs[0]) - z_bot_fn(xs[0])) * uv_scale
    if not omit_bottom:
        _build_ribbon(lambda x: (x, y1, z_bot_fn(x)), lambda x: (x, y0, z_bot_fn(x)), w_y)
    _build_ribbon(lambda x: (x, y1, z_top_fn(x)), lambda x: (x, y1, z_bot_fn(x)), h_z)
    _build_ribbon(lambda x: (x, y0, z_top_fn(x)), lambda x: (x, y1, z_top_fn(x)), w_y)
    _build_ribbon(lambda x: (x, y0, z_bot_fn(x)), lambda x: (x, y0, z_top_fn(x)), h_z)


def bm_add_stadium_tier(bm, cx: float, straight_half_y: float, rx_bot: float, ry_bot: float, rx_top: float, ry_top: float, z0: float, z1: float, end_segs: int = 12, uv_scale: float = 0.09, cap_bot: bool = False):
    """Granite caisson pier tier with 24-segment rounded semicircular cutwaters & clean perimeter UVs."""
    uv_lay = _uv_layer(bm)

    def _ring_pts(rx, ry, z):
        pts = []
        for i in range(end_segs + 1):
            ang = math.pi * (i / end_segs)
            pts.append((cx + rx * math.cos(ang), straight_half_y + ry * math.sin(ang), z))
        for i in range(end_segs + 1):
            ang = math.pi + math.pi * (i / end_segs)
            pts.append((cx + rx * math.cos(ang), -straight_half_y + ry * math.sin(ang), z))
        return pts

    pb = _ring_pts(rx_bot, ry_bot, z0)
    pt = _ring_pts(rx_top, ry_top, z1)
    vb = [bm.verts.new(p) for p in pb]
    vt = [bm.verts.new(p) for p in pt]
    n = len(vb)
    v0_uv = z0 * uv_scale
    v1_uv = z1 * uv_scale
    u_acc = 0.0
    for i in range(n):
        ni = (i + 1) % n
        seg_len = (Vector(pb[ni]) - Vector(pb[i])).length * uv_scale
        f = bm.faces.new([vb[i], vb[ni], vt[ni], vt[i]])
        is_flat_side = (i == end_segs) or (i == 2 * end_segs + 1)
        f.smooth = not is_flat_side
        for loop, uv_val in zip(f.loops, ((u_acc, v0_uv), (u_acc + seg_len, v0_uv), (u_acc + seg_len, v1_uv), (u_acc, v1_uv))):
            loop[uv_lay].uv = uv_val
        u_acc += seg_len

    f_top = bm.faces.new(vt)
    f_top.smooth = False
    f_top.normal_update()
    _assign_box_uv_faces([f_top], uv_lay, uv_scale)
    if cap_bot:
        f_bot = bm.faces.new(list(reversed(vb)))
        f_bot.smooth = False
        f_bot.normal_update()
        _assign_box_uv_faces([f_bot], uv_lay, uv_scale)


def bm_add_arch_portal(bm, cx: float, y_left: float, y_right: float, z_spring: float, z_top: float, arch_rise: float, x_half_depth: float, curve_segs: int = 24, add_archivolt: bool = True, uv_scale: float = 0.09):
    """
    Deep 3D Beaux-Arts arched steel portal spanning [y_left, y_right] with:
      - Smooth curved arch soffit through full depth
      - Front (+X) and rear (-X) spandrel webs (coplanar welded strip)
      - Bold projecting curved archivolt trim molding & sculpted Beaux-Arts keystone!
    """
    uv_lay = _uv_layer(bm)
    yc = 0.5 * (y_left + y_right)
    ry = 0.5 * (y_right - y_left)
    x_f = cx + x_half_depth
    x_b = cx - x_half_depth

    # 1. Smooth curved soffit ribbon
    sof_f = []
    sof_b = []
    for i in range(curve_segs + 1):
        ang = math.pi * (1.0 - i / curve_segs)
        cy_p = yc + ry * math.cos(ang)
        cz_p = z_spring + arch_rise * math.sin(ang)
        sof_f.append(bm.verts.new((x_f, cy_p, cz_p)))
        sof_b.append(bm.verts.new((x_b, cy_p, cz_p)))

    v_depth = (2.0 * x_half_depth) * uv_scale
    for i in range(curve_segs):
        f_sof = bm.faces.new([sof_f[i], sof_b[i], sof_b[i + 1], sof_f[i + 1]])
        f_sof.smooth = True
        ua = (i / curve_segs) * math.pi * ry * uv_scale
        ub = ((i + 1) / curve_segs) * math.pi * ry * uv_scale
        for loop, uv_val in zip(f_sof.loops, ((ua, 0.0), (ua, v_depth), (ub, v_depth), (ub, 0.0))):
            loop[uv_lay].uv = uv_val

    # 2. Front (+X) and Rear (-X) coplanar spandrel faces
    for side_sign, x_face in ((1.0, x_f), (-1.0, x_b)):
        ar_v = []
        tp_v = []
        for i in range(curve_segs + 1):
            ang = math.pi * (1.0 - i / curve_segs)
            cy_p = yc + ry * math.cos(ang)
            cz_p = z_spring + arch_rise * math.sin(ang)
            ar_v.append(bm.verts.new((x_face, cy_p, cz_p)))
            tp_v.append(bm.verts.new((x_face, cy_p, z_top)))
        for i in range(curve_segs):
            if side_sign > 0:
                f = bm.faces.new([ar_v[i], ar_v[i + 1], tp_v[i + 1], tp_v[i]])
            else:
                f = bm.faces.new([ar_v[i + 1], ar_v[i], tp_v[i], tp_v[i + 1]])
            f.smooth = True
            for loop in f.loops:
                co = loop.vert.co
                loop[uv_lay].uv = (co.y * uv_scale, co.z * uv_scale)

    # 3. Welded 3-ring projecting curved archivolt molding on both +X and -X faces
    if add_archivolt:
        rib_w = 0.54
        rib_proj = 0.28
        for side_sign, x_face in ((1.0, x_f), (-1.0, x_b)):
            x_out = x_face + side_sign * rib_proj
            # 3 continuous ribbons sharing vertices (in_back -> out_front -> outer_edge)
            v_in, v_fr, v_ou = [], [], []
            for i in range(curve_segs + 1):
                ang = math.pi * (1.0 - i / curve_segs)
                cy_p = yc + ry * math.cos(ang)
                cz_p = z_spring + arch_rise * math.sin(ang)
                ry_o = max(y_left + 0.02, min(y_right - 0.02, cy_p + math.cos(ang) * rib_w))
                rz_o = min(z_top - 0.10, cz_p + math.sin(ang) * rib_w)
                v_in.append(bm.verts.new((x_face, cy_p, cz_p)))
                v_fr.append(bm.verts.new((x_out, 0.5 * (cy_p + ry_o), 0.5 * (cz_p + rz_o))))
                v_ou.append(bm.verts.new((x_face, ry_o, rz_o)))
            for i in range(curve_segs):
                if side_sign > 0:
                    f1 = bm.faces.new([v_in[i], v_in[i + 1], v_fr[i + 1], v_fr[i]])
                    f2 = bm.faces.new([v_fr[i], v_fr[i + 1], v_ou[i + 1], v_ou[i]])
                else:
                    f1 = bm.faces.new([v_in[i + 1], v_in[i], v_fr[i], v_fr[i + 1]])
                    f2 = bm.faces.new([v_fr[i + 1], v_fr[i], v_ou[i], v_ou[i + 1]])
                for fr in (f1, f2):
                    fr.smooth = True
                    for loop in fr.loops:
                        co = loop.vert.co
                        loop[uv_lay].uv = (co.y * uv_scale, co.z * uv_scale)

        # Sculpted Beaux-Arts Keystone at arch crown
        key_h = max(0.95, z_top - (z_spring + arch_rise) + 0.50)
        key_z = z_spring + arch_rise + key_h * 0.42
        for side_sign, x_face in ((1.0, x_f), (-1.0, x_b)):
            bm_add_plaque(bm, (0.36, 0.98, key_h), (x_face + side_sign * 0.18, yc, key_z), side_sign, uv_scale=uv_scale)


# ==============================================================================
# 1. Granite River Caisson Piers (X = -224m, +224m; Z = 0.0m .. 11.5m)
# ==============================================================================

def build_river_caisson_pier(bm_granite, bm_dark_steel, cx: float):
    """Monumental stepped rusticated New England granite river pier with 24-segment semicircular cutwaters."""
    # Waterline base plinth (Z = 0.0 .. 3.4m) -> apex exact Y = +/-18.00m
    bm_add_stadium_tier(bm_granite, cx, 12.2, 7.0, 5.8, 6.85, 5.65, 0.0, 3.4, end_segs=12, cap_bot=True)
    # Main battered rusticated granite shaft (Z = 3.4 .. 10.2m)
    bm_add_stadium_tier(bm_granite, cx, 12.2, 6.60, 5.42, 5.95, 5.05, 3.4, 10.2, end_segs=12)
    # Projecting Beaux-Arts granite cornice cap (Z = 10.2 .. 11.4m)
    bm_add_stadium_tier(bm_granite, cx, 12.2, 6.50, 5.45, 6.60, 5.55, 10.2, 11.4, end_segs=12)

    for side in (-1.0, 1.0):
        for ly in LINE_YS:
            bm_add_box(bm_granite, (0.55, 3.2, 6.5), (cx + side * 6.35, ly, 6.8), open_caps_z=True)

    for ly in LINE_YS:
        bm_add_box(bm_granite, (9.4, 3.5, 0.65), (cx, ly, 11.72))
        bm_add_box(bm_dark_steel, (9.0, 2.95, 1.65), (cx, ly, 12.82))


# ==============================================================================
# 2. Iconic 102.4m Manhattan Bridge Steel-Blue Towers (Beaux-Arts)
# ==============================================================================

def build_tower_leg(bm_steel, cx: float, cy: float):
    """
    Build one of the 4 multi-cellular riveted steel tower legs (Z = 13.4 .. 91.2m):
      - Smooth curved X-taper central cellular web core
      - Projecting +X / -X heavy corner flange box-columns (omitting buried inner faces!)
      - Horizontal riveted splice collar bands at major architectural gallery levels
    """
    z_levels = [13.4, 38.2, 56.6, 91.2]
    uv_lay = _uv_layer(bm_steel)
    uv_s = 0.09

    def _loft_leg_box(hx_fn, hy_fn, x_offset_fn, skip_side=None):
        def _ribbon(c0_fn, c1_fn):
            v0 = [bm_steel.verts.new(c0_fn(z)) for z in z_levels]
            v1 = [bm_steel.verts.new(c1_fn(z)) for z in z_levels]
            for i in range(len(z_levels) - 1):
                f = bm_steel.faces.new([v0[i], v1[i], v1[i + 1], v0[i + 1]])
                f.smooth = True
                for loop in f.loops:
                    co = loop.vert.co
                    loop[uv_lay].uv = ((co.x + co.y) * uv_s, co.z * uv_s)

        _ribbon(lambda z: (x_offset_fn(z) - hx_fn(z), cy - hy_fn(z), z), lambda z: (x_offset_fn(z) + hx_fn(z), cy - hy_fn(z), z))
        if skip_side != "+X":
            _ribbon(lambda z: (x_offset_fn(z) + hx_fn(z), cy - hy_fn(z), z), lambda z: (x_offset_fn(z) + hx_fn(z), cy + hy_fn(z), z))
        _ribbon(lambda z: (x_offset_fn(z) + hx_fn(z), cy + hy_fn(z), z), lambda z: (x_offset_fn(z) - hx_fn(z), cy + hy_fn(z), z))
        if skip_side != "-X":
            _ribbon(lambda z: (x_offset_fn(z) - hx_fn(z), cy + hy_fn(z), z), lambda z: (x_offset_fn(z) - hx_fn(z), cy - hy_fn(z), z))

    _loft_leg_box(lambda z: tower_leg_half_x(z) - 0.18, lambda z: tower_leg_half_y(z) - 0.16, lambda z: cx)

    for side_x in (-1.0, 1.0):
        _loft_leg_box(
            lambda z: 0.48,
            lambda z: tower_leg_half_y(z),
            lambda z, sx=side_x: cx + sx * (tower_leg_half_x(z) - 0.48),
            skip_side="-X" if side_x > 0 else "+X",
        )

    for cz in (14.4, 38.2, 56.6, 84.2):
        hx = tower_leg_half_x(cz) + 0.22
        hy = tower_leg_half_y(cz) + 0.18
        band_h = 0.68 if cz in (38.2, 56.6, 84.2) else 0.48
        bm_add_box(bm_steel, (hx * 2.0, hy * 2.0, band_h), (cx, cy, cz))


def build_tower_x_brace_tier(bm_steel, bm_gold, cx: float, z_bot: float, z_top: float, add_oculus: bool = False):
    """
    Beaux-Arts cross-braced steel X-truss tier across all 3 bays:
      - Heavy riveted horizontal box-girders & mid-tier tie girder
      - Twin-plane (+X and -X) diagonal riveted X-braces
      - Deep 3D 24-segment circular Beaux-Arts bullseye oculus rings on the upper visible tiers!
    """
    z_mid = 0.5 * (z_bot + z_top)
    hx_b = tower_leg_half_x(z_bot) - 0.35
    hx_t = tower_leg_half_x(z_top) - 0.35
    hx_m = 0.5 * (hx_b + hx_t)

    for y0, y1 in BAY_PAIRS:
        yl = y0 + tower_leg_half_y(z_mid) - 0.12
        yr = y1 - tower_leg_half_y(z_mid) + 0.12
        yc = 0.5 * (yl + yr)
        bay_w = yr - yl

        bm_add_strut(bm_steel, (cx, yl, z_bot), (cx, yr, z_bot), hx_b * 1.58, 1.02, smooth_bar=not add_oculus)
        bm_add_strut(bm_steel, (cx, yl, z_top), (cx, yr, z_top), hx_t * 1.58, 1.12, smooth_bar=not add_oculus)
        bm_add_strut(bm_steel, (cx, yl, z_mid), (cx, yr, z_mid), hx_m * 1.15, 0.50, smooth_bar=True)

        if add_oculus:
            for side_x in (-1.0, 1.0):
                xb = cx + side_x * (hx_b * 0.72)
                xt = cx + side_x * (hx_t * 0.72)
                bm_add_strut(bm_steel, (xb, yl, z_bot + 0.3), (xt, yr, z_top - 0.3), 0.58, 0.52, smooth_bar=True)
                bm_add_strut(bm_steel, (xb, yr, z_bot + 0.3), (xt, yl, z_top - 0.3), 0.58, 0.52, smooth_bar=True)
        else:
            # Deep unified heavy structural steel X-braces below deck
            bm_add_strut(bm_steel, (cx, yl, z_bot + 0.3), (cx, yr, z_top - 0.3), hx_m * 1.35, 0.65, smooth_bar=True)
            bm_add_strut(bm_steel, (cx, yr, z_bot + 0.3), (cx, yl, z_top - 0.3), hx_m * 1.35, 0.65, smooth_bar=True)

        ring_r = 1.12 if bay_w > 9.0 else 0.82
        if add_oculus:
            bm_add_oculus_ring(bm_steel, (cx, yc, z_mid), major_r=ring_r, half_depth_x=hx_m * 0.78, wall_t=0.34, major_segs=24)
            for sx in (-1.0, 1.0):
                bm_add_box(bm_gold, (0.22, 0.52, 0.52), (cx + sx * (hx_m * 0.78 + 0.10), yc, z_mid), rot_euler=(math.pi * 0.25, 0.0, 0.0), smooth_all=True)
        else:
            bm_add_box(bm_steel, (hx_m * 1.60, ring_r * 1.30, ring_r * 1.30), (cx, yc, z_mid), smooth_all=True)


def build_gilded_spire_finial(bm_steel, bm_gold, cx: float, cy: float):
    """
    Build one of the 4 iconic Beaux-Arts tower-top curved bell-cupola hoods & ornamental gilded spire finials.
    Reaches EXACT Z = 102.400m!
    """
    # 1. Sculpted Curved 24-Segment Beaux-Arts Steel-Blue Bell-Cupola Hood (Z = 93.60 .. 96.52m)
    bm_add_box(bm_steel, (4.20, 2.70, 0.65), (cx, cy, 93.92))
    cupola_profile = [
        (1.44, 94.22),
        (1.30, 95.10),  # Sweeping Beaux-Arts bell curve
        (1.12, 95.88),  # Molded lantern cornice collar
        (0.84, 96.52),
    ]
    bm_add_lathe(bm_steel, (cx, cy), cupola_profile, segments=24, smooth=True, uv_scale=0.18)

    # 2. Iconic Ornamental Gilded Beaux-Arts Spire Finial (Z = 96.50 .. EXACT 102.400m)
    # 24-segment silky smooth classical urn + gilded orb + tapered needle + top sphere!
    finial_profile = [
        (0.84, 96.50),
        (0.80, 97.45),  # Classical urn belly
        (0.48, 98.18),  # Urn neck
        (0.58, 99.10),  # Large Gilded Orb Sphere
        (0.28, 99.64),
        (0.15, 101.48), # Tapered classical needle spire
        (0.24, 101.86), # Upper crowning gilded finial orb
        (0.00, TOWER_HEIGHT),  # EXACT Z = 102.400m!
    ]
    bm_add_lathe(bm_gold, (cx, cy), finial_profile, segments=24, smooth=True, uv_scale=0.26)


def build_manhattan_tower(bm_granite, bm_steel, bm_dark_steel, bm_gold, cx: float):
    """Assemble one complete 102.4m Manhattan Bridge Steel-Blue Tower with granite pier & gilded finials."""
    # 1. River Caisson Granite Pier (Z = 0.0 .. 12.0m) + Steel Pedestal Shoes (12.0 .. 13.6m)
    build_river_caisson_pier(bm_granite, bm_dark_steel, cx)

    # 2. Four Tapered Riveted Built-Up Steel Legs (Z = 13.4 .. 91.2m)
    for ly in LINE_YS:
        build_tower_leg(bm_steel, cx, ly)

    # 3. Sub-Deck Beaux-Arts Cross-Braced X-Trusses (2 stacked tiers)
    build_tower_x_brace_tier(bm_steel, bm_gold, cx, 14.4, 25.4, add_oculus=False)
    build_tower_x_brace_tier(bm_steel, bm_gold, cx, 25.4, 36.4, add_oculus=False)

    # Under-Deck Curved Segmental Steel Haunches (Z = 35.8 .. 38.8m)
    for y0, y1 in BAY_PAIRS:
        yl = y0 + tower_leg_half_y(37.5) - 0.1
        yr = y1 - tower_leg_half_y(37.5) + 0.1
        bm_add_arch_portal(bm_steel, cx, yl, yr, z_spring=35.8, z_top=38.8, arch_rise=1.7, x_half_depth=2.55, curve_segs=8, add_archivolt=False)

    # 4. Roadway Beaux-Arts Arched Portals above Upper Deck (Z = 51.0 .. 56.6m)
    for y0, y1 in BAY_PAIRS:
        yl = y0 + tower_leg_half_y(53.5) - 0.1
        yr = y1 - tower_leg_half_y(53.5) + 0.1
        rise = 3.2 if (y1 - y0) > 10.0 else 2.4
        bm_add_arch_portal(bm_steel, cx, yl, yr, z_spring=51.0, z_top=56.6, arch_rise=rise, x_half_depth=2.30, curve_segs=10, add_archivolt=True)

    # Continuous riveted entablature gallery cornice at Z = 56.75m
    bm_add_box(bm_steel, (5.55, 32.0, 0.95), (cx, 0.0, 56.75))

    # 5. Upper Tower Beaux-Arts X-Bracing Tiers (with 24-segment circular bullseye oculus rings!)
    build_tower_x_brace_tier(bm_steel, bm_gold, cx, 57.2, 70.6, add_oculus=True)
    build_tower_x_brace_tier(bm_steel, bm_gold, cx, 70.6, 84.0, add_oculus=True)

    # 6. Grand Triple Beaux-Arts Crown Archways (Z = 84.4 .. 90.8m; 16-seg semi-arch = 32-seg full circle!)
    for y0, y1 in BAY_PAIRS:
        yl = y0 + tower_leg_half_y(87.5) - 0.1
        yr = y1 - tower_leg_half_y(87.5) + 0.1
        rise = 4.4 if (y1 - y0) > 10.0 else 3.2
        bm_add_arch_portal(bm_steel, cx, yl, yr, z_spring=84.4, z_top=90.8, arch_rise=rise, x_half_depth=2.10, curve_segs=16, add_archivolt=True)
        # Sculpted gilded arch keystone medallion cleanly proud of the blue keystone (zero z-fighting!)
        yc = 0.5 * (yl + yr)
        for sx in (-1.0, 1.0):
            bm_add_plaque(bm_gold, (0.20, 0.68, 1.05), (cx + sx * 2.58, yc, 89.6), sx)

    # 7. Monumental Cantilevered Beaux-Arts Crown Cornice & Observation Gallery (Z = 90.8 .. 93.8m)
    bm_add_box(bm_steel, (4.95, 32.2, 0.65), (cx, 0.0, 91.12))
    bm_add_box(bm_steel, (5.20, 32.6, 1.05), (cx, 0.0, 91.95))
    bm_add_box(bm_steel, (6.50, 33.8, 0.72), (cx, 0.0, 92.84))
    bm_add_box(bm_steel, (5.75, 33.0, 0.55), (cx, 0.0, 93.45))

    # Cantilevered modillion cornice brackets framed cleanly beside gilded medallions (zero overlap!)
    for my in (-16.0, -12.4, -8.2, 0.0, 8.2, 12.4, 16.0):
        for sx in (-1.0, 1.0):
            bm_add_box(bm_steel, (0.68, 0.44, 0.92), (cx + sx * 2.75, my, 92.12), open_caps_z=True)

    # Gilded frieze medallions placed cleanly BETWEEN the 4 main cable lines (zero cable clipping!)
    for gy in (-10.4, -2.5, 2.5, 10.4):
        for sx in (-1.0, 1.0):
            bm_add_plaque(bm_gold, (0.20, 0.64, 0.64), (cx + sx * 2.70, gy, 91.95), sx)

    # 8. Four Cast-Steel Main Cable Saddle Housings + 4 Curved Cupola Hoods & Gilded Spire Finials!
    for ly in LINE_YS:
        bm_add_box(bm_dark_steel, (6.75, 1.78, 1.55), (cx, ly, 92.30))
        build_gilded_spire_finial(bm_steel, bm_gold, cx, ly)


# ==============================================================================
# 3. Monumental Beaux-Arts Granite Anchorages (X = -460..-432m & +432..+460m)
# ==============================================================================

def build_anchorage(bm_granite, bm_dark_steel, bm_road, sign_x: float):
    """
    Monumental Beaux-Arts granite cable anchorage grounding the 4 catenary cables
    and carrying the double-deck approach cleanly to exact X = +/-460.0m, Y = +/-18.0m.
    """
    x_in = sign_x * ANCHOR_INNER_X      # +/-432.0m
    x_out = sign_x * SPAN_HALF_X        # +/-460.0m
    xc = 0.5 * (x_in + x_out)           # +/-446.0m
    len_x = abs(x_out - x_in)           # 28.0m
    z_deck_mid = deck_z(xc)             # ~36.45m

    bm_add_box(bm_granite, (len_x, 36.0, 5.2), (xc, 0.0, 2.6))
    bm_add_box(bm_granite, (len_x - 0.3, 35.8, 0.8), (xc, 0.0, 5.6))

    sub_h = (z_deck_mid - 0.8) - 6.0
    bm_add_box(bm_granite, (len_x - 1.2, 34.4, sub_h), (xc, 0.0, 6.0 + sub_h * 0.5), open_caps_z=True)

    for side_y in (-1.0, 1.0):
        for dx in (-11.0, -3.7, 3.7, 11.0):
            bm_add_box(bm_granite, (2.4, 1.24, sub_h + 1.0), (xc + dx, side_y * 17.35, 6.0 + sub_h * 0.5), open_caps_z=True)
        bm_add_box(bm_granite, (len_x - 0.8, 1.28, 2.4), (xc, side_y * 17.35, z_deck_mid - 2.4))

    bm_add_box(bm_granite, (len_x - 0.4, 35.8, 1.45), (xc, 0.0, z_deck_mid - 0.7))

    pylon_z0 = z_deck_mid - 0.2
    pylon_z1 = 51.0
    pylon_h = pylon_z1 - pylon_z0
    for ly in LINE_YS:
        pylon_w_y = 3.1 if abs(ly) > 10.0 else 2.2
        bm_add_box(bm_granite, (len_x - 1.8, pylon_w_y, pylon_h), (xc, ly, pylon_z0 + pylon_h * 0.5), open_caps_z=True)
        bm_add_box(bm_granite, (len_x - 0.8, pylon_w_y + 0.85, 1.2), (xc, ly, pylon_z1 + 0.4))
        bm_add_box(bm_granite, (len_x - 3.0, pylon_w_y - 0.2, 1.1), (xc, ly, pylon_z1 + 1.45))
        bm_add_box(bm_dark_steel, (2.8, 2.1, 2.8), (sign_x * (SIDE_ANCHOR_X - 7.5), ly, SIDE_ANCHOR_Z + 0.8))

    bm_add_box(bm_granite, (5.0, 34.6, 3.0), (x_in + sign_x * 4.6, 0.0, 49.4))
    bm_add_box(bm_granite, (5.8, 35.6, 1.0), (x_in + sign_x * 4.6, 0.0, 51.3))

    bm_add_box(bm_road, (len_x, 11.4, 0.65), (xc, 0.0, z_deck_mid - 0.15))
    for side_y in (-1.0, 1.0):
        bm_add_box(bm_road, (len_x, 6.2, 0.55), (xc, side_y * 10.4, z_deck_mid + 5.95))
        bm_add_box(bm_road, (len_x, 2.2, 0.50), (xc, side_y * 16.8, z_deck_mid + 0.70))
        bm_add_box(bm_granite, (len_x - 0.6, 0.55, 1.6), (xc, side_y * 17.65, z_deck_mid + 1.6))


# ==============================================================================
# 4. Double-Deck Steel Truss Roadway (Span -432m .. +432m, Width 36.0m)
# ==============================================================================

def build_double_deck_truss_roadway(bm_steel, bm_dark_steel, bm_road, bm_gold):
    """
    Authentic 920m double-deck Manhattan Bridge steel truss roadway:
      - 4 full-length deep Warren V-truss stiffening trusses (Y = -14.5, -6.3, +6.3, +14.5)
      - Lower deck: 3-lane central vehicular roadway + 4 steel NYC subway tracks in flanking bays
      - Upper deck: Iconic split twin 2+2 roadways over the subway bays (authentic open central well!)
      - Outer cantilevered pedestrian & bicycle promenades (exact Y = +/-18.0m) with steel brackets & fences
      - Transverse floor beams, under-deck lateral X-wind bracing, overhead portal struts, & vintage lamps
    """
    # 7 parabolic camber stations along 864m (<0.12m chord deviation -> silky smooth curve & lean verts!)
    xs_loft = [-ANCHOR_INNER_X, -328.0, -224.0, 0.0, 224.0, 328.0, ANCHOR_INNER_X]

    # 1. Continuous Cambered Asphalt Roadway Slabs & Subway Track Deck
    bm_add_lofted_strip(bm_road, xs_loft, -5.75, 5.75, lambda x: deck_z(x) - 0.45, lambda x: deck_z(x) + 0.05)
    for sy in (-1.0, 1.0):
        bm_add_lofted_strip(bm_steel, xs_loft, sy * 5.75 - 0.25, sy * 5.75 + 0.25, lambda x: deck_z(x) - 0.35, lambda x: deck_z(x) + 0.72, omit_bottom=True, smooth_tube=True)

    # Lower twin subway bays: steel tie deck + 4 steel subway track beds/rails
    for sy in (-1.0, 1.0):
        y_a, y_b = (6.75, 14.05) if sy > 0 else (-14.05, -6.75)
        bm_add_lofted_strip(bm_dark_steel, xs_loft, y_a, y_b, lambda x: deck_z(x) - 0.55, lambda x: deck_z(x) - 0.15)
        for rail_y in (8.8, 12.1):
            ry = sy * rail_y
            bm_add_lofted_strip(bm_dark_steel, xs_loft, ry - 0.65, ry + 0.65, lambda x: deck_z(x) - 0.15, lambda x: deck_z(x) + 0.22, omit_bottom=True, smooth_tube=True)

    # Upper Deck Split Twin 2+2 Roadways directly above the subway bays
    for sy in (-1.0, 1.0):
        y_a, y_b = (6.65, 14.15) if sy > 0 else (-14.15, -6.65)
        bm_add_lofted_strip(bm_road, xs_loft, y_a, y_b, lambda x: deck_z(x) + 5.55, lambda x: deck_z(x) + 6.08)
        for edge_y in (6.75, 14.05):
            ey = sy * edge_y
            bm_add_lofted_strip(bm_steel, xs_loft, ey - 0.16, ey + 0.16, lambda x: deck_z(x) + 6.05, lambda x: deck_z(x) + 7.05, omit_bottom=True, smooth_tube=True)

    # Outer Cantilevered Pedestrian & Bicycle Promenades (exact Y = +/-18.00m -> 36.00m width!)
    for sy in (-1.0, 1.0):
        y_a, y_b = (14.85, DECK_HALF_Y) if sy > 0 else (-DECK_HALF_Y, -14.85)
        bm_add_lofted_strip(bm_road, xs_loft, y_a, y_b, lambda x: deck_z(x) + 0.35, lambda x: deck_z(x) + 0.78)
        fy = sy * (DECK_HALF_Y - 0.12)
        bm_add_lofted_strip(bm_steel, xs_loft, fy - 0.10, fy + 0.10, lambda x: deck_z(x) - 0.15, lambda x: deck_z(x) + 0.78, smooth_tube=True)
        bm_add_lofted_strip(bm_steel, xs_loft, fy - 0.09, fy + 0.09, lambda x: deck_z(x) + 2.90, lambda x: deck_z(x) + 3.14, omit_bottom=True, smooth_tube=True)

    # 2. Four Full-Length Deep Stiffening Truss Chords along LINE_YS (sharp box-girders, depth 8.2m)
    for ly in LINE_YS:
        bm_add_lofted_strip(bm_steel, xs_loft, ly - 0.38, ly + 0.38, lambda x: deck_z(x) - 1.78, lambda x: deck_z(x) - 1.02, smooth_tube=False)
        bm_add_lofted_strip(bm_steel, xs_loft, ly - 0.38, ly + 0.38, lambda x: deck_z(x) + 6.45, lambda x: deck_z(x) + 7.18, smooth_tube=False)

    # 3. 20.0m Warren V-Truss Bays (exact 39.4-deg 10m diagonal rhythm + vertical posts under every 20m suspender!)
    bay_xs = list(range(-420, 421, 20))
    for i, x in enumerate(bay_xs):
        in_tower = any(abs(x - tx) < 8.0 for tx in TOWER_XS)
        z0 = deck_z(x)
        zb = z0 - 1.40
        zt = z0 + 6.80

        if not in_tower:
            # Full-width lower transverse floor girder spanning across all 4 trusses
            bm_add_strut(bm_steel, (x, -14.8, zb), (x, 14.8, zb), 0.56, 0.92, smooth_bar=True)

            # Heavy vertical stiffening-truss posts on outer trusses every 20m (aligned with suspenders!)
            for ly in (-14.5, 14.5):
                bm_add_strut(bm_steel, (x, ly, zb), (x, ly, zt), 0.52, 0.52, smooth_bar=True)

            # Inner truss vertical posts, promenade knee brackets, upper cross-beams & overhead portals every 40m
            if x % 40 == 0:
                for ly in (-6.3, 6.3):
                    bm_add_strut(bm_steel, (x, ly, zb), (x, ly, zt), 0.50, 0.50, smooth_bar=True)
                for sy in (-1.0, 1.0):
                    bm_add_strut(bm_steel, (x, sy * 14.5, zb), (x, sy * 17.72, z0 + 0.30), 0.34, 0.38, smooth_bar=True)
                    bm_add_strut(bm_steel, (x, sy * 6.3, z0 + 5.38), (x, sy * 14.5, z0 + 5.38), 0.44, 0.62, smooth_bar=True)
                    bm_add_strut(bm_steel, (x, sy * 17.86, z0 + 0.40), (x, sy * 17.86, z0 + 3.12), 0.16, 0.16, smooth_bar=True)
                bm_add_strut(bm_steel, (x, -6.3, zt), (x, 6.3, zt), 0.46, 0.58, smooth_bar=True)
                bm_add_strut(bm_steel, (x, -6.3, zt - 2.0), (x, -4.1, zt), 0.30, 0.30, smooth_bar=True)
                bm_add_strut(bm_steel, (x, 6.3, zt - 2.0), (x, 4.1, zt), 0.30, 0.30, smooth_bar=True)

            # Historic NYC Bridge Streetlight Standards every 80m along outer trusses (sleek arch arm + warm lantern)
            if x % 80 == 0:
                for sy in (-1.0, 1.0):
                    ly_lamp = sy * 14.5
                    bm_add_strut(bm_steel, (x, ly_lamp, zt + 0.2), (x, ly_lamp, zt + 4.4), 0.20, 0.20, smooth_bar=True)
                    bm_add_strut(bm_steel, (x, ly_lamp, zt + 4.2), (x, ly_lamp - sy * 1.5, zt + 4.5), 0.14, 0.14, smooth_bar=True)
                    bm_add_box(bm_gold, (0.36, 0.36, 0.44), (x, ly_lamp - sy * 1.5, zt + 4.30), smooth_all=True)

        # Warren V-Truss Diagonals across every 20m bay
        if i < len(bay_xs) - 1:
            x_mid = x + 10.0
            x_next = bay_xs[i + 1]
            in_tower_mid = any(abs(x_mid - tx) < 6.0 for tx in TOWER_XS)
            if not in_tower_mid:
                zb_m = deck_z(x_mid) - 1.40
                zb_n = deck_z(x_next) - 1.40
                zt_n = deck_z(x_next) + 6.80

                # Outer iconic trusses (+/-14.5m): FULL 39.4-deg Warren V-diagonals (10m diamond rhythm!)
                for ly in (-14.5, 14.5):
                    bm_add_strut(bm_steel, (x, ly, zt), (x_mid, ly, zb_m), 0.36, 0.36, smooth_bar=True)
                    bm_add_strut(bm_steel, (x_mid, ly, zb_m), (x_next, ly, zt_n), 0.36, 0.36, smooth_bar=True)

                # Inner trusses (+/-6.3m): Crisp 40m Warren bracing panels
                if (i % 2 == 0) and (i + 2 < len(bay_xs)):
                    x2 = bay_xs[i + 2]
                    if not any(abs(x + 20.0 - tx) < 8.0 for tx in TOWER_XS):
                        zt2 = deck_z(x2) + 6.80
                        for ly in (-6.3, 6.3):
                            bm_add_strut(bm_steel, (x, ly, zb), (x_next, ly, zt_n), 0.34, 0.34, smooth_bar=True)
                            bm_add_strut(bm_steel, (x_next, ly, zt_n), (x2, ly, deck_z(x2) - 1.40), 0.34, 0.34, smooth_bar=True)

            # Under-deck lateral X wind-bracing diagonals every 40m
            if (x % 40 == 0) and not in_tower and (i + 2 < len(bay_xs)):
                x2 = bay_xs[i + 2]
                if not any(abs(x2 - tx) < 8.0 for tx in TOWER_XS) and not any(abs(x + 20.0 - tx) < 8.0 for tx in TOWER_XS):
                    zb2 = deck_z(x2) - 1.40
                    bm_add_strut(bm_steel, (x, -14.5, zb), (x2, 14.5, zb2), 0.32, 0.32, smooth_bar=True)
                    bm_add_strut(bm_steel, (x, 14.5, zb), (x2, -14.5, zb2), 0.32, 0.32, smooth_bar=True)

    # End 12m transition panels into anchorages (-432..-420 and +420..+432)
    for xa, xb in ((-ANCHOR_INNER_X, -420.0), (420.0, ANCHOR_INNER_X)):
        zba, zta = deck_z(xa) - 1.40, deck_z(xa) + 6.80
        zbb, ztb = deck_z(xb) - 1.40, deck_z(xb) + 6.80
        for ly in LINE_YS:
            bm_add_strut(bm_steel, (xa, ly, zta), (xb, ly, zbb), 0.34, 0.34, smooth_bar=True)
            bm_add_strut(bm_steel, (xa, ly, zba), (xb, ly, ztb), 0.34, 0.34, smooth_bar=True)


# ==============================================================================
# 5. Four Thick Catenary Suspension Cables (via _common.add_catenary_cable)
#    & Vertical Suspender Cables Every 20m
# ==============================================================================

def _fix_catenary_normals_uv_and_merge(cat_obj, dst_bm, ly: float, uv_scale: float = 0.08):
    """
    Fix inward-facing face winding on _common.add_catenary_cable meshes so Three.js single-sided PBR
    renders solid cables, apply zero-seam symmetric cylindrical UVs, and merge into the cable BMesh.
    """
    me = cat_obj.data
    sub = bmesh.new()
    sub.from_mesh(me)
    sub.verts.ensure_lookup_table()
    sub.faces.ensure_lookup_table()
    uv_lay = _uv_layer(dst_bm)

    vmap = [dst_bm.verts.new(v.co) for v in sub.verts]
    for f in sub.faces:
        c = f.calc_center_median()
        cz_spine, _ = cable_z_and_slope(c.x)
        rad = Vector((0.0, c.y - ly, c.z - cz_spine))
        verts_seq = [vmap[v.index] for v in f.verts]
        if f.normal.dot(rad) < 0.0:
            verts_seq.reverse()
        try:
            nf = dst_bm.faces.new(verts_seq)
            nf.smooth = True
            for loop in nf.loops:
                co = loop.vert.co
                cz_s, _ = cable_z_and_slope(co.x)
                ang = math.atan2(co.z - cz_s, co.y - ly)
                # Zero-seam continuous u = 0.5 + 0.5*cos(ang) eliminates longitudinal UV seam splits!
                loop[uv_lay].uv = (0.5 + 0.5 * math.cos(ang), co.x * uv_scale)
        except ValueError:
            pass

    sub.free()
    bpy.data.objects.remove(cat_obj, do_unlink=True)
    bpy.data.meshes.remove(me)


def build_cables_and_suspenders(bm_cable, bm_steel, bm_gold, mat_cable):
    """
    Create FOUR thick 24-segment catenary suspension cables using _common.add_catenary_cable,
    plus cast-steel cable clamp bands and vertical suspender cables every 20.0m along the entire span!
    """
    # 1. FOUR Thick 24-Segment Catenary Suspension Cables across all 3 spans (12 catenary sweeps)
    for idx, ly in enumerate(LINE_YS):
        c_main = add_catenary_cable(
            f"Cable_Main_{idx}",
            (-224.0, ly, SADDLE_Z),
            (224.0, ly, SADDLE_Z),
            sag=MAIN_SAG,
            radius=CABLE_RADIUS,
            mat=mat_cable,
            steps=12,
            radial_segs=24,
        )
        _fix_catenary_normals_uv_and_merge(c_main, bm_cable, ly)

        c_west = add_catenary_cable(
            f"Cable_West_{idx}",
            (-SIDE_ANCHOR_X, ly, SIDE_ANCHOR_Z),
            (-224.0, ly, SADDLE_Z),
            sag=SIDE_SAG,
            radius=CABLE_RADIUS,
            mat=mat_cable,
            steps=6,
            radial_segs=24,
        )
        _fix_catenary_normals_uv_and_merge(c_west, bm_cable, ly)

        c_east = add_catenary_cable(
            f"Cable_East_{idx}",
            (224.0, ly, SADDLE_Z),
            (SIDE_ANCHOR_X, ly, SIDE_ANCHOR_Z),
            sag=SIDE_SAG,
            radius=CABLE_RADIUS,
            mat=mat_cable,
            steps=6,
            radial_segs=24,
        )
        _fix_catenary_normals_uv_and_merge(c_east, bm_cable, ly)

    # 2. Cable Clamp Bands & Vertical Suspender Cables EVERY 20.0m across all 4 cables!
    suspender_xs = [float(x) for x in range(-420, 421, 20) if all(abs(x - tx) > 8.0 for tx in TOWER_XS)]
    for x in suspender_xs:
        cz, slope = cable_z_and_slope(x)
        truss_top_z = deck_z(x) + 6.80
        inv_l = 1.0 / math.sqrt(1.0 + slope * slope)
        tx_u, tz_u = inv_l, slope * inv_l

        for ly in LINE_YS:
            if (abs(ly) > 10.0) or (int(round(x)) % 40 == 0):
                p_a = (x - tx_u * 0.60, ly, cz - tz_u * 0.60)
                p_b = (x + tx_u * 0.60, ly, cz + tz_u * 0.60)
                bm_add_strut(bm_steel, p_a, p_b, 1.24, 1.24, smooth_bar=True)

            z_start = cz - 0.52
            z_end = truss_top_z + 0.15
            if z_start > z_end + 0.25:
                bm_add_tube(
                    bm_cable,
                    (x, ly, z_end),
                    (x, ly, z_start),
                    r0_rad=0.14,
                    r1_rad=0.14,
                    segments=10,
                    uv_scale=0.18,
                )

            # Iconic Manhattan Bridge "Necklace of Lights" golden globes along outer cables every 60m
            if (int(round(x)) % 60 == 0) and (abs(ly) > 10.0):
                bm_add_box(bm_gold, (0.40, 0.40, 0.48), (x, ly, cz + 0.85), smooth_all=True)


# ==============================================================================
# Finalization, Diagnostics & Main Entrypoint
# ==============================================================================

def create_batched_object(name: str, bm: bmesh.types.BMesh, mat):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    return obj


def _render_diagnostic_views(out_dir: str):
    """Render close-up inspection views of the tower, gilded finials, DUMBO portal, and double-deck truss."""
    os.makedirs(out_dir, exist_ok=True)
    scene = bpy.context.scene
    cam_obj = scene.camera
    if not cam_obj:
        return
    shots = [
        ("tower_closeup.png", (-138.0, -76.0, 74.0), (-224.0, 0.0, 62.0), 42.0),
        ("finials_closeup.png", (-192.0, -28.0, 98.0), (-224.0, 0.0, 94.0), 50.0),
        ("dumbo_portal.png", (-298.0, -22.0, 48.0), (-224.0, 0.0, 64.0), 38.0),
        ("deck_truss_closeup.png", (75.0, -48.0, 52.0), (0.0, 0.0, 44.0), 40.0),
    ]
    scene.render.resolution_x = 640
    scene.render.resolution_y = 480
    for fname, loc, target, lens in shots:
        cam_obj.data.lens = lens
        cam_obj.location = Vector(loc)
        cam_obj.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(out_dir, fname)
        bpy.ops.render.render(write_still=True)


def build_manhattan_bridge():
    clear_scene()

    # 5 Film-Reference PBR Materials (tex_size=256 for crisp tiling & ultra-lean <1.5 MB GLB)
    mat_steel_blue = make_pbr_material(
        "Mat_ManhattanBridge_SteelBlue",
        pattern="dark_steel",
        base_rgb=(0.24, 0.42, 0.62),
        accent_rgb=(0.14, 0.27, 0.43),
        roughness=0.34,
        metallic=0.65,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_cable_steel = make_pbr_material(
        "Mat_ManhattanBridge_CableSteel",
        pattern="dark_steel",
        base_rgb=(0.30, 0.40, 0.50),
        accent_rgb=(0.16, 0.22, 0.28),
        roughness=0.28,
        metallic=0.78,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_granite = make_pbr_material(
        "Mat_ManhattanBridge_Granite",
        pattern="granite",
        base_rgb=(0.64, 0.60, 0.55),
        accent_rgb=(0.38, 0.36, 0.33),
        roughness=0.74,
        metallic=0.04,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_roadway = make_pbr_material(
        "Mat_ManhattanBridge_RoadwayDeck",
        pattern="concrete_deck",
        base_rgb=(0.25, 0.27, 0.30),
        accent_rgb=(0.48, 0.50, 0.52),
        roughness=0.82,
        metallic=0.03,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_gilded = make_pbr_material(
        "Mat_ManhattanBridge_GildedFinial",
        pattern="gold_flame",
        base_rgb=(0.92, 0.74, 0.30),
        accent_rgb=(0.68, 0.50, 0.16),
        roughness=0.20,
        metallic=0.88,
        emissive_rgb=(1.0, 0.84, 0.46),
        emissive_strength=0.45,
        tex_size=256,
        uv_scale=1.0,
    )

    bm_steel = bmesh.new()
    bm_cable = bmesh.new()
    bm_granite = bmesh.new()
    bm_road = bmesh.new()
    bm_gold = bmesh.new()

    # Build BOTH Iconic 102.4m Manhattan Bridge Steel-Blue Towers (Manhattan & Brooklyn)
    for tx in TOWER_XS:
        build_manhattan_tower(bm_granite, bm_steel, bm_cable, bm_gold, tx)

    # Build Monumental Beaux-Arts Granite Anchorages at West (-460m) & East (+460m) ends
    build_anchorage(bm_granite, bm_cable, bm_road, -1.0)
    build_anchorage(bm_granite, bm_cable, bm_road, +1.0)

    # Build Full 920m Double-Deck Steel Truss Roadway (Lower + Split Upper + Promenades)
    build_double_deck_truss_roadway(bm_steel, bm_cable, bm_road, bm_gold)

    # Build FOUR Thick Catenary Suspension Cables & Vertical Suspender Cables Every 20m
    build_cables_and_suspenders(bm_cable, bm_steel, bm_gold, mat_cable_steel)

    # Finalize batched meshes cleanly
    create_batched_object("ManhattanBridge_SteelBlue", bm_steel, mat_steel_blue)
    create_batched_object("ManhattanBridge_CablesAndRails", bm_cable, mat_cable_steel)
    create_batched_object("ManhattanBridge_GranitePiers", bm_granite, mat_granite)
    create_batched_object("ManhattanBridge_RoadwayDecks", bm_road, mat_roadway)
    create_batched_object("ManhattanBridge_GildedFinials", bm_gold, mat_gilded)

    # Exact 1:1 Architectural Bounds & Mesh Verification
    min_x = min_y = min_z = 1e9
    max_x = max_y = max_z = -1e9
    total_verts = total_polys = 0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        total_verts += len(obj.data.vertices)
        total_polys += len(obj.data.polygons)
        for v in obj.data.vertices:
            wc = obj.matrix_world @ v.co
            min_x, max_x = min(min_x, wc.x), max(max_x, wc.x)
            min_y, max_y = min(min_y, wc.y), max(max_y, wc.y)
            min_z, max_z = min(min_z, wc.z), max(max_z, wc.z)

    print(
        f"[BOUNDS] X=[{min_x:.2f}, {max_x:.2f}] ({max_x - min_x:.2f}m) | "
        f"Y=[{min_y:.2f}, {max_y:.2f}] ({max_y - min_y:.2f}m) | "
        f"Z=[{min_z:.3f}, {max_z:.3f}] (H={max_z - min_z:.3f}m)"
    )
    print(f"[STATS] Objects={len([o for o in bpy.context.scene.objects if o.type == 'MESH'])}, Verts={total_verts}, Polys={total_polys}")
    assert abs(min_x + SPAN_HALF_X) < 0.05 and abs(max_x - SPAN_HALF_X) < 0.05, f"X span mismatch: [{min_x}, {max_x}]"
    assert abs(min_y + DECK_HALF_Y) < 0.05 and abs(max_y - DECK_HALF_Y) < 0.05, f"Y width mismatch: [{min_y}, {max_y}]"
    assert abs(min_z - 0.0) < 0.02, f"Expected base Z=0.0, got {min_z}"
    assert abs(max_z - TOWER_HEIGHT) < 0.02, f"Expected exact height {TOWER_HEIGHT}m, got {max_z}"

    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)

    debug_dir = os.environ.get("MANHATTAN_DEBUG_RENDER_DIR")
    if debug_dir:
        _render_diagnostic_views(debug_dir)


if __name__ == "__main__":
    build_manhattan_bridge()
