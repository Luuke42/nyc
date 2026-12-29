"""
Film-Reference 1:1 AAA Architectural Builder:
30 Hudson Yards + The Edge Sky Deck + The Vessel (hudson_yards.glb)

Real 1:1 Meter Proportions (Blender Z-up, exact base Z=0.00m, peak Z=387.10m):
  - 30 Hudson Yards: centered at (0, 0), exact height 387.10m.
      * Dramatic leaning/canted sheared-parallelogram cool blue-grey glass skyscraper
      * Interlocking sloped companion blade & recessed dark mechanical louver belt tiers
      * Bold brushed titanium-steel diagonal mega-frame X-bracing fins, mullions & corner blades
      * Monumental double-height glowing lobby podium with inclined V-strut transfer piers
      * Iconic sloped diamond glass & diagrid steel crown peaking at exact Z = 387.10m
  - The Edge Sky Deck: at Z = 335.0m, cantilevering 24.0m out on the South-East face.
      * Flush-anchored sculpted tapered metallic steel keel hull with illuminated underside ribs
      * True carved triangular glass floor cutout with steel frame, sub-trusses & perimeter glow
      * 2.75m frameless laminated glass windscreens tilted outward at 6.6 degrees
      * Stepped stone Skyline Steps & glowing 100th/101st-floor panoramic observatory atrium
  - The Vessel: centered at (-65.0, 18.0), exact height 46.0m.
      * 16-story flaring honeycomb chalice (R=7.5m base flaring smoothly to R=22.0m top)
      * 8 full widening diamond tiers built from 256 interlocking diagonal copper-bronze-clad
        stair flights and 120 curved landing balconies + 32-segment top crown promenade ring
      * Stepped stone stair treads, bronze-trimmed glazed balustrades, hollow courtyard,
        curved interior scenic elevator track & 32-segment stepped granite plaza base
"""

import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
from mathutils import Vector
from _common import clear_scene, make_pbr_material, join_by_material_or_export

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\hudson_yards.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\hudson_yards.png"


# ---------------------------------------------------------------------------
# Mesh & Geometry Helpers (Ultra-Clean, Zero Redundant Caps, < 1.5 MB GLB)
# ---------------------------------------------------------------------------

def finalize_bm(bm, name: str, mat, uv_scale: float = 0.05, smooth_angle_deg: float = 0.0, clamp_z_zero: bool = True):
    """Convert bmesh into a clean Blender object with welded verts, outward normals, UVs, and optional crease-split smoothing."""
    if clamp_z_zero:
        for v in bm.verts:
            if v.co.z < 0.0:
                v.co.z = 0.0

    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.008)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    if smooth_angle_deg > 0.0:
        thresh = math.radians(smooth_angle_deg)
        sharp_edges = [
            e for e in bm.edges
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > thresh
        ]
        if sharp_edges:
            bmesh.ops.split_edges(bm, edges=sharp_edges)

    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()

    if smooth_angle_deg > 0.0:
        for p in me.polygons:
            p.use_smooth = True

    if mat is not None:
        me.materials.append(mat)

    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_layer = me.uv_layers.active.data
    verts = me.vertices
    for poly in me.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for li in poly.loop_indices:
            v = verts[me.loops[li].vertex_index].co
            if az >= ax and az >= ay:
                uv_layer[li].uv = (v.x * uv_scale, v.y * uv_scale)
            elif ax >= ay:
                uv_layer[li].uv = (v.y * uv_scale, v.z * uv_scale)
            else:
                uv_layer[li].uv = (v.x * uv_scale, v.z * uv_scale)

    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    return obj


def add_girder_bm(
    bm,
    p0: Vector,
    p1: Vector,
    width: float,
    depth: float,
    up_hint: Vector = None,
    beveled: bool = True,
    cap_ends: bool = True,
):
    """Architectural structural steel girder between p0 and p1 (6-sided chamfered or 4-sided lean fin)."""
    axis = p1 - p0
    length = axis.length
    if length < 1e-4:
        return
    t = axis / length
    if up_hint is None:
        up_hint = Vector((0.0, 0.0, 1.0))
    if abs(t.dot(up_hint.normalized())) > 0.96:
        up_hint = Vector((1.0, 0.0, 0.0))
    side = t.cross(up_hint).normalized()
    nrm = side.cross(t).normalized()

    hw = width * 0.5
    hd = depth * 0.5
    if beveled:
        profile = [
            (-hw,       -hd),
            ( hw,       -hd),
            ( hw,        hd * 0.52),
            ( hw * 0.66, hd),
            (-hw * 0.66, hd),
            (-hw,        hd * 0.52),
        ]
    else:
        profile = [
            (-hw, -hd),
            ( hw, -hd),
            ( hw,  hd),
            (-hw,  hd),
        ]

    ring0 = [bm.verts.new(p0 + side * u + nrm * v) for (u, v) in profile]
    ring1 = [bm.verts.new(p1 + side * u + nrm * v) for (u, v) in profile]
    n = len(profile)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([ring0[i], ring0[j], ring1[j], ring1[i]])
    if cap_ends:
        bm.faces.new(list(reversed(ring0)))
        bm.faces.new(ring1)


def add_box_bm(bm, center: Vector, size: Vector, basis_x: Vector = None, basis_y: Vector = None, basis_z: Vector = None):
    bx = basis_x if basis_x is not None else Vector((1, 0, 0))
    by = basis_y if basis_y is not None else Vector((0, 1, 0))
    bz = basis_z if basis_z is not None else Vector((0, 0, 1))
    hx, hy, hz = size.x * 0.5, size.y * 0.5, size.z * 0.5
    corners = []
    for sz in (-1, 1):
        for sy in (-1, 1):
            for sx in (-1, 1):
                corners.append(bm.verts.new(center + bx * (sx * hx) + by * (sy * hy) + bz * (sz * hz)))
    for f in ((0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)):
        bm.faces.new([corners[i] for i in f])


def add_loft_rings_bm(bm, rings_3d, cap_bottom=True, cap_top=True):
    bm_rings = [[bm.verts.new(p) for p in ring] for ring in rings_3d]
    n = len(bm_rings[0])
    for r in range(len(bm_rings) - 1):
        r0, r1 = bm_rings[r], bm_rings[r + 1]
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new([r0[i], r0[j], r1[j], r1[i]])
    if cap_bottom:
        bm.faces.new(list(reversed(bm_rings[0])))
    if cap_top:
        bm.faces.new(bm_rings[-1])


def add_quad_prism_bm(bm, quad_bot, quad_top, cap_bottom=True, cap_top=True):
    vb = [bm.verts.new(p) for p in quad_bot]
    vt = [bm.verts.new(p) for p in quad_top]
    for i in range(4):
        j = (i + 1) % 4
        bm.faces.new([vb[i], vb[j], vt[j], vt[i]])
    if cap_bottom:
        bm.faces.new(list(reversed(vb)))
    if cap_top:
        bm.faces.new(vt)


def add_curved_sweep_bm(bm, cross_sections, cap_ends=True, closed_ring=False, open_profile=False):
    bm_rings = [[bm.verts.new(p) for p in ring] for ring in cross_sections]
    n_s = len(bm_rings)
    n_p = len(bm_rings[0])
    s_limit = n_s if closed_ring else (n_s - 1)
    p_limit = (n_p - 1) if open_profile else n_p
    for s in range(s_limit):
        r0 = bm_rings[s]
        r1 = bm_rings[(s + 1) % n_s]
        for i in range(p_limit):
            j = (i + 1) % n_p
            bm.faces.new([r0[i], r0[j], r1[j], r1[i]])
    if cap_ends and not closed_ring and not open_profile:
        bm.faces.new(list(reversed(bm_rings[0])))
        bm.faces.new(bm_rings[-1])


def chamfered_parallelogram_2d(cx, cy, hx, hy, shear_x=0.28, chamfer=2.2):
    """8-vertex CCW chamfered parallelogram footprint (signature KPF 30 Hudson Yards plan)."""
    raw = [
        Vector((cx - hx - shear_x * hy, cy - hy)),  # SW
        Vector((cx + hx - shear_x * hy, cy - hy)),  # SE
        Vector((cx + hx + shear_x * hy, cy + hy)),  # NE
        Vector((cx - hx + shear_x * hy, cy + hy)),  # NW
    ]
    pts = []
    for i in range(4):
        p_prev = raw[(i - 1) % 4]
        p_curr = raw[i]
        p_next = raw[(i + 1) % 4]
        d_prev = (p_prev - p_curr).normalized()
        d_next = (p_next - p_curr).normalized()
        pts.append(p_curr + d_prev * chamfer)
        pts.append(p_curr + d_next * chamfer)
    return pts


def make_clear_glass_material(name: str, base_rgb=(0.66, 0.86, 0.98), alpha=0.44):
    """Crystal-clear laminated architectural glass (Blender 5.3 + glTF BLEND safe)."""
    mat = make_pbr_material(
        name,
        pattern="dark_steel",
        base_rgb=base_rgb,
        accent_rgb=(0.30, 0.44, 0.56),
        roughness=0.06,
        metallic=0.16,
        tex_size=64,
        uv_scale=1.0,
    )
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf:
        if "Alpha" in bsdf.inputs:
            bsdf.inputs["Alpha"].default_value = alpha
        if "IOR" in bsdf.inputs:
            bsdf.inputs["IOR"].default_value = 1.52
        if "Coat Weight" in bsdf.inputs:
            bsdf.inputs["Coat Weight"].default_value = 0.70
            bsdf.inputs["Coat Roughness"].default_value = 0.04
    for n in nt.nodes:
        if n.type == "NORMAL_MAP":
            n.inputs["Strength"].default_value = 0.08
    if hasattr(mat, "blend_method"):
        mat.blend_method = "BLEND"
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED"
    return mat


# ---------------------------------------------------------------------------
# PART 1: 30 HUDSON YARDS (X=0, Y=0, Exact Height = 387.10m)
# ---------------------------------------------------------------------------

def hy30_lean_center(z: float):
    """Dramatic unmistakable KPF cant/lean of 30 Hudson Yards above Z=42m."""
    dz = max(0.0, z - 42.0)
    return (0.048 * dz, 0.036 * dz)


def hy30_ring_3d(z: float, hx: float, hy: float, shift_x: float = 0.0, shift_y: float = 0.0, chamfer: float = 2.0):
    cx, cy = hy30_lean_center(z)
    pts2 = chamfered_parallelogram_2d(cx + shift_x, cy + shift_y, hx, hy, shear_x=0.28, chamfer=chamfer)
    return [Vector((p.x, p.y, z)) for p in pts2]


def hy30_crown_z(x: float, y: float, z_low: float, z_peak: float, ring_ref):
    slope_dir = Vector((0.80, 0.60))
    projs = [p.x * slope_dir.x + p.y * slope_dir.y for p in ring_ref]
    p_min, p_max = min(projs), max(projs)
    t = ((x * slope_dir.x + y * slope_dir.y) - p_min) / max(1e-5, (p_max - p_min))
    return z_low + (z_peak - z_low) * t


def add_facade_exoskeleton_tier(bm_steel, ring_bot, ring_top, n_bays_long=5, n_bays_short=4, n_diag_stories=3, fin_proj=1.02):
    """Proud brushed titanium-steel mega-frame exoskeleton wrapped flush onto a leaning parallelogram tier."""
    center_bot = sum(ring_bot, Vector()) / len(ring_bot)
    center_top = sum(ring_top, Vector()) / len(ring_top)

    # 1. Sculpted 6-sided chamfered corner blades on all 8 parallelogram vertices
    for i in range(8):
        p0, p1 = ring_bot[i], ring_top[i]
        out0 = Vector((p0.x - center_bot.x, p0.y - center_bot.y, 0.0)).normalized()
        out1 = Vector((p1.x - center_top.x, p1.y - center_top.y, 0.0)).normalized()
        add_girder_bm(bm_steel, p0 + out0 * (fin_proj * 0.45), p1 + out1 * (fin_proj * 0.45), 1.15, 1.25, out0, beveled=True, cap_ends=False)

    # 2. Top & bottom perimeter spandrel belt girders
    for ring, ctr in ((ring_bot, center_bot), (ring_top, center_top)):
        for i in range(8):
            j = (i + 1) % 8
            mid = (ring[i] + ring[j]) * 0.5
            out = Vector((mid.x - ctr.x, mid.y - ctr.y, 0.0)).normalized()
            add_girder_bm(bm_steel, ring[i] + out * (fin_proj * 0.38), ring[j] + out * (fin_proj * 0.38), 0.95, 1.35, Vector((0, 0, 1)), beveled=False, cap_ends=False)

    # 3. Primary 4 facades: vertical mullions + bold diagonal structural steel mega-frame X-braces!
    face_edges = [(1, 2, n_bays_long), (3, 4, n_bays_short), (5, 6, n_bays_long), (7, 0, n_bays_short)]
    for (i0, i1, nb) in face_edges:
        b0, b1 = ring_bot[i0], ring_bot[i1]
        t0, t1 = ring_top[i0], ring_top[i1]
        edge_vec = (b1 - b0).normalized()
        face_out = Vector((edge_vec.y, -edge_vec.x, 0.0)).normalized()
        mid_b = (b0 + b1) * 0.5
        if face_out.dot(Vector((mid_b.x - center_bot.x, mid_b.y - center_bot.y, 0.0))) < 0:
            face_out = -face_out

        for k in range(1, nb):
            f = k / nb
            pb = b0.lerp(b1, f) + face_out * (fin_proj * 0.28)
            pt = t0.lerp(t1, f) + face_out * (fin_proj * 0.28)
            add_girder_bm(bm_steel, pb, pt, 0.52, 0.72, face_out, beveled=False, cap_ends=False)

        for s in range(n_diag_stories):
            v0, v1 = s / n_diag_stories, (s + 1) / n_diag_stories
            bl = b0.lerp(t0, v0) + face_out * (fin_proj * 0.62)
            br = b1.lerp(t1, v0) + face_out * (fin_proj * 0.62)
            tl = b0.lerp(t0, v1) + face_out * (fin_proj * 0.62)
            tr = b1.lerp(t1, v1) + face_out * (fin_proj * 0.62)
            if s > 0:
                add_girder_bm(bm_steel, bl, br, 0.72, 0.80, Vector((0, 0, 1)), beveled=False, cap_ends=False)
            add_girder_bm(bm_steel, bl, tr, 1.15, 1.10, face_out, beveled=False, cap_ends=False)
            add_girder_bm(bm_steel, br, tl, 1.15, 1.10, face_out, beveled=False, cap_ends=False)


def build_30_hudson_yards(mats):
    bm_glass = bmesh.new()
    bm_steel = bmesh.new()
    bm_glow = bmesh.new()
    bm_stone = bmesh.new()

    # 1. Granite Plinth & Monumental Double-Height Podium (Z = 0.00 to 42.0m)
    plinth_b = hy30_ring_3d(0.0, 32.0, 23.5, chamfer=3.0)
    plinth_t = hy30_ring_3d(0.55, 31.4, 22.9, chamfer=3.0)
    add_loft_rings_bm(bm_stone, [plinth_b, plinth_t], cap_bottom=True, cap_top=True)

    # Grand double-height lobby glass core + warm interior lobby ceiling glow band (Z=0.55 to 17.5m)
    lob_b = hy30_ring_3d(0.55, 25.4, 17.8, chamfer=2.2)
    lob_t = hy30_ring_3d(17.5, 25.4, 17.8, chamfer=2.2)
    add_loft_rings_bm(bm_glass, [lob_b, lob_t], cap_bottom=False, cap_top=True)
    lob_glow_b = hy30_ring_3d(15.6, 25.55, 17.95, chamfer=2.2)
    lob_glow_t = hy30_ring_3d(16.6, 25.55, 17.95, chamfer=2.2)
    add_loft_rings_bm(bm_glow, [lob_glow_b, lob_glow_t], cap_bottom=False, cap_top=False)

    # Cantilevered steel & glowing entrance canopies (West plaza & SE entries)
    for side_sign in (-1.0, 1.0):
        can_c = Vector((side_sign * 28.5, -2.8 * side_sign, 7.8))
        add_box_bm(bm_steel, can_c, Vector((6.4, 17.5, 0.60)))
        add_box_bm(bm_glow, can_c + Vector((0, 0, -0.34)), Vector((5.6, 16.0, 0.14)))

    # Inclined structural V-strut transfer piers supporting the canted tower load (Z=0.55 to 18.0m)
    pod_vb = hy30_ring_3d(0.55, 29.0, 21.0, chamfer=2.6)
    pod_vt = hy30_ring_3d(18.0, 28.6, 20.6, chamfer=2.5)
    for (i0, i1, n_v) in [(1, 2, 4), (3, 4, 3), (5, 6, 4), (7, 0, 3)]:
        for k in range(n_v):
            f0, f1 = k / n_v, (k + 1) / n_v
            fm = (f0 + f1) * 0.5
            p_base = pod_vb[i0].lerp(pod_vb[i1], fm) + Vector((0, 0, 0.35))
            add_girder_bm(bm_steel, p_base, pod_vt[i0].lerp(pod_vt[i1], f0), 1.35, 1.38, beveled=True)
            add_girder_bm(bm_steel, p_base, pod_vt[i0].lerp(pod_vt[i1], f1), 1.35, 1.38, beveled=True)

    # Podium upper commercial block (Z = 17.5 to 42.0m)
    pod_b = hy30_ring_3d(17.5, 28.6, 20.6, chamfer=2.5)
    pod_t = hy30_ring_3d(42.0, 28.0, 20.2, chamfer=2.4)
    add_loft_rings_bm(bm_glass, [pod_b, pod_t], cap_bottom=True, cap_top=True)
    add_facade_exoskeleton_tier(bm_steel, pod_b, pod_t, n_bays_long=5, n_bays_short=4, n_diag_stories=1, fin_proj=1.02)

    # Mechanical Transfer Louver Belt 1 (Z = 42.0 to 49.0m)
    m1_b = hy30_ring_3d(42.0, 26.6, 19.0, chamfer=2.2)
    m1_t = hy30_ring_3d(49.0, 26.6, 19.0, chamfer=2.2)
    add_loft_rings_bm(bm_steel, [m1_b, m1_t], cap_bottom=True, cap_top=True)
    for lz in (44.2, 46.8):
        lr = hy30_ring_3d(lz, 27.3, 19.6, chamfer=2.2)
        for i in range(8):
            add_girder_bm(bm_steel, lr[i], lr[(i + 1) % 8], 0.45, 0.62, beveled=False, cap_ends=False)

    # 2. Main Leaning Faceted Parallelogram Shaft (Z = 49.0m to 335.0m)
    # TIER 1: Lower-Mid Leaning Shaft (Z = 49.0 to 152.0m)
    t1_b = hy30_ring_3d(49.0, 27.6, 19.8, shift_x=0.0, shift_y=0.0, chamfer=2.2)
    t1_t = hy30_ring_3d(152.0, 25.8, 18.8, shift_x=1.2, shift_y=0.6, chamfer=2.1)
    add_loft_rings_bm(bm_glass, [t1_b, t1_t], cap_bottom=True, cap_top=True)
    add_facade_exoskeleton_tier(bm_steel, t1_b, t1_t, n_bays_long=5, n_bays_short=4, n_diag_stories=3, fin_proj=1.02)

    # Interlocking Angled Companion West/South-West Architectural Blade (Z = 42m to 224m)
    cb_b = hy30_ring_3d(42.0, 14.5, 13.8, shift_x=-14.8, shift_y=-4.4, chamfer=1.6)
    cb_mid = hy30_ring_3d(212.0, 12.0, 12.2, shift_x=-13.2, shift_y=-3.2, chamfer=1.5)
    min_cbx = min(q.x for q in cb_mid)
    cb_top = [Vector((p.x, p.y, 212.0 + max(0.0, (p.x - min_cbx) * 0.48))) for p in cb_mid]
    add_loft_rings_bm(bm_glass, [cb_b, cb_top], cap_bottom=True, cap_top=True)
    add_facade_exoskeleton_tier(bm_steel, cb_b, cb_top, n_bays_long=3, n_bays_short=3, n_diag_stories=4, fin_proj=0.80)

    # Mechanical Louver Belt 2 (Z = 152.0 to 159.5m)
    m2_b = hy30_ring_3d(152.0, 24.4, 17.6, shift_x=1.4, shift_y=0.7, chamfer=2.0)
    m2_t = hy30_ring_3d(159.5, 24.4, 17.6, shift_x=1.4, shift_y=0.7, chamfer=2.0)
    add_loft_rings_bm(bm_steel, [m2_b, m2_t], cap_bottom=True, cap_top=True)
    for lz in (154.5, 157.0):
        lr = hy30_ring_3d(lz, 25.1, 18.2, shift_x=1.4, shift_y=0.7, chamfer=2.0)
        for i in range(8):
            add_girder_bm(bm_steel, lr[i], lr[(i + 1) % 8], 0.45, 0.62, beveled=False, cap_ends=False)

    # TIER 2: Mid-Upper Leaning Tapered Shaft (Z = 159.5 to 258.0m)
    t2_b = hy30_ring_3d(159.5, 24.8, 18.0, shift_x=1.6, shift_y=0.8, chamfer=2.0)
    t2_t = hy30_ring_3d(258.0, 23.0, 16.8, shift_x=2.8, shift_y=1.3, chamfer=1.9)
    add_loft_rings_bm(bm_glass, [t2_b, t2_t], cap_bottom=True, cap_top=True)
    add_facade_exoskeleton_tier(bm_steel, t2_b, t2_t, n_bays_long=5, n_bays_short=4, n_diag_stories=3, fin_proj=1.00)

    # Mechanical Louver Belt 3 / Sky-Lobby Transfer Band (Z = 258.0 to 265.5m)
    m3_b = hy30_ring_3d(258.0, 21.6, 15.8, shift_x=3.0, shift_y=1.4, chamfer=1.8)
    m3_t = hy30_ring_3d(265.5, 21.6, 15.8, shift_x=3.0, shift_y=1.4, chamfer=1.8)
    add_loft_rings_bm(bm_steel, [m3_b, m3_t], cap_bottom=True, cap_top=True)
    for lz in (260.5, 263.0):
        lr = hy30_ring_3d(lz, 22.4, 16.4, shift_x=3.0, shift_y=1.4, chamfer=1.8)
        for i in range(8):
            add_girder_bm(bm_steel, lr[i], lr[(i + 1) % 8], 0.45, 0.62, beveled=False, cap_ends=False)

    # TIER 3: Upper Tower Shaft up to The Edge Deck (Z = 265.5 to 335.0m)
    t3_b = hy30_ring_3d(265.5, 22.2, 16.3, shift_x=3.2, shift_y=1.5, chamfer=1.8)
    t3_t = hy30_ring_3d(335.0, 20.8, 15.5, shift_x=4.2, shift_y=2.0, chamfer=1.7)
    add_loft_rings_bm(bm_glass, [t3_b, t3_t], cap_bottom=True, cap_top=True)
    add_facade_exoskeleton_tier(bm_steel, t3_b, t3_t, n_bays_long=5, n_bays_short=3, n_diag_stories=2, fin_proj=0.96)

    # 3. 100th/101st-Floor Observatory Atrium & SLOPED DIAMOND GLASS CROWN (Z = 335.0m -> 387.10m EXACT!)
    atr_b = hy30_ring_3d(335.0, 19.6, 14.5, shift_x=4.2, shift_y=2.0, chamfer=1.6)
    atr_t = hy30_ring_3d(345.0, 19.5, 14.4, shift_x=4.4, shift_y=2.1, chamfer=1.6)
    add_loft_rings_bm(bm_glass, [atr_b, atr_t], cap_bottom=True, cap_top=True)
    # Warm glowing observatory ceiling cornice line visible through glass
    atr_glow_b = hy30_ring_3d(343.4, 19.7, 14.6, shift_x=4.4, shift_y=2.1, chamfer=1.6)
    atr_glow_t = hy30_ring_3d(344.2, 19.7, 14.6, shift_x=4.4, shift_y=2.1, chamfer=1.6)
    add_loft_rings_bm(bm_glow, [atr_glow_b, atr_glow_t], cap_bottom=False, cap_top=False)
    for i in range(8):
        add_girder_bm(bm_steel, t3_t[i], Vector((t3_t[i].x + 0.48, t3_t[i].y + 0.36, 345.0)), 1.15, 1.15, beveled=True, cap_ends=False)

    # Sloped Diamond Glass Crown (Z = 344.5m up to EXACT Z = 387.10m!)
    crown_base = hy30_ring_3d(344.5, 20.8, 15.5, shift_x=4.4, shift_y=2.1, chamfer=1.6)
    ref_370 = hy30_ring_3d(370.0, 20.2, 15.0, shift_x=4.8, shift_y=2.3, chamfer=1.5)
    raw_z = [hy30_crown_z(p.x, p.y, z_low=349.5, z_peak=387.10, ring_ref=ref_370) for p in ref_370]
    max_raw = max(raw_z)
    scale_top = 386.60  # top beveled parapet cap hits exact 387.10m!
    crown_top = []
    for idx, _ in enumerate(ref_370):
        z_target = 349.5 + (raw_z[idx] - 349.5) * ((scale_top - 349.5) / max(1e-5, (max_raw - 349.5)))
        r_at_z = hy30_ring_3d(z_target, 20.2, 15.0, shift_x=4.8, shift_y=2.3, chamfer=1.5)
        crown_top.append(r_at_z[idx])

    # Recessed interior crown mechanical core
    inner_b = hy30_ring_3d(345.0, 13.8, 9.8, shift_x=4.4, shift_y=2.1, chamfer=1.2)
    inner_t = [Vector((p.x, p.y, min(374.0, crown_top[i].z - 5.5))) for i, p in enumerate(inner_b)]
    add_loft_rings_bm(bm_steel, [inner_b, inner_t], cap_bottom=False, cap_top=True)

    # Reflective sloped diamond crown glass walls & sloped diamond roof
    add_loft_rings_bm(bm_glass, [crown_base, crown_top], cap_bottom=True, cap_top=True)

    # Heavy Sculpted Diamond Crown Parapet Rim, Diagrid & Luminous Accent Frame!
    ctr_cb = sum(crown_base, Vector()) / 8.0
    for i in range(8):
        j = (i + 1) % 8
        out_i = Vector((crown_base[i].x - ctr_cb.x, crown_base[i].y - ctr_cb.y, 0.0)).normalized()
        out_j = Vector((crown_base[j].x - ctr_cb.x, crown_base[j].y - ctr_cb.y, 0.0)).normalized()
        add_girder_bm(bm_steel, crown_base[i] + out_i * 0.45, crown_top[i] + out_i * 0.45, 1.15, 1.25, out_i, beveled=True, cap_ends=False)
        add_girder_bm(bm_steel, crown_top[i], crown_top[j], 1.20, 1.00, Vector((0, 0, 1)), beveled=True)
        add_girder_bm(
            bm_glow,
            crown_top[i] + out_i * 0.65 + Vector((0, 0, -0.35)),
            crown_top[j] + out_j * 0.65 + Vector((0, 0, -0.35)),
            0.38, 0.42, Vector((0, 0, 1)), beveled=False,
        )

    # Crown Facade Diagrid X-Bracing
    for (i0, i1, ndiv) in [(1, 2, 4), (3, 4, 3), (5, 6, 4), (7, 0, 3)]:
        b0, b1 = crown_base[i0], crown_base[i1]
        t0, t1 = crown_top[i0], crown_top[i1]
        e_vec = (b1 - b0).normalized()
        fout = Vector((e_vec.y, -e_vec.x, 0.0)).normalized()
        mid_b = (b0 + b1) * 0.5
        if fout.dot(Vector((mid_b.x - ctr_cb.x, mid_b.y - ctr_cb.y, 0.0))) < 0:
            fout = -fout
        for k in range(ndiv):
            f0, f1 = k / ndiv, (k + 1) / ndiv
            p_bl = b0.lerp(b1, f0) + fout * 0.52
            p_br = b0.lerp(b1, f1) + fout * 0.52
            p_tl = t0.lerp(t1, f0) + fout * 0.52
            p_tr = t0.lerp(t1, f1) + fout * 0.52
            add_girder_bm(bm_steel, p_bl, p_tr, 0.80, 0.88, fout, beveled=False, cap_ends=False)
            add_girder_bm(bm_steel, p_br, p_tl, 0.80, 0.88, fout, beveled=False, cap_ends=False)

    # Sloped diamond glass roof diagrid steel truss ribs
    for k in range(1, 5):
        f = k / 5.0
        add_girder_bm(bm_steel, crown_top[1].lerp(crown_top[2], f), crown_top[6].lerp(crown_top[5], f), 0.70, 0.88, Vector((0, 0, 1)), beveled=False, cap_ends=False)
    for k in range(1, 4):
        f = k / 4.0
        add_girder_bm(bm_steel, crown_top[0].lerp(crown_top[7], f), crown_top[3].lerp(crown_top[4], f), 0.70, 0.88, Vector((0, 0, 1)), beveled=False, cap_ends=False)

    finalize_bm(bm_glass, "HY30_MainAndCrownGlass", mats["hy_glass"], uv_scale=0.055, smooth_angle_deg=0.0)
    finalize_bm(bm_steel, "HY30_SteelExoskeleton", mats["hy_steel"], uv_scale=0.14, smooth_angle_deg=0.0)
    finalize_bm(bm_glow, "HY30_CrownAndAtriumGlow", mats["edge_glow"], uv_scale=0.15, smooth_angle_deg=0.0)
    finalize_bm(bm_stone, "HY30_GranitePlinth", mats["stone"], uv_scale=0.08, smooth_angle_deg=0.0)

    return t3_t


# ---------------------------------------------------------------------------
# PART 2: THE EDGE SKY DECK (At Z = 335.0m, 24.0m Flush SE Cantilever)
# ---------------------------------------------------------------------------

def build_the_edge(tower_ring_335, mats):
    bm_steel = bmesh.new()
    bm_deck = bmesh.new()
    bm_clear = bmesh.new()
    bm_glow = bmesh.new()

    z_deck = 335.0
    ctr = sum(tower_ring_335, Vector()) / len(tower_ring_335)
    ctr.z = z_deck

    # East-South-East cantilever jutting a TRUE 24.0m out flush from the South-East face!
    fwd = Vector((0.91, -0.41, 0.0)).normalized()
    right = Vector((fwd.y, -fwd.x, 0.0)).normalized()
    up = Vector((0.0, 0.0, 1.0))

    max_proj = max((p - ctr).dot(fwd) for p in tower_ring_335)
    # Anchor deeply inside tower with tight wing span so deck wings emerge 100% FLUSH from the SE facade!
    se_wall_pt = ctr + fwd * (max_proj - 2.6)
    anchor_pt = ctr + fwd * (max_proj - 9.2)
    tip_pt = ctr + fwd * (max_proj + 24.0)  # Exact 24.0m cantilevered sharp prow!

    half_base_w = 13.8
    p_back_l = anchor_pt - right * (half_base_w * 1.02)
    p_back_r = anchor_pt + right * (half_base_w * 0.96)
    p_wall_l = se_wall_pt - right * (half_base_w * 0.86)
    p_wall_r = se_wall_pt + right * (half_base_w * 0.82)
    p_tip_l = tip_pt - right * 0.65
    p_tip_r = tip_pt + right * 0.65

    # 1. Triangular Deck Floor WITH Real Open Triangular Glass Floor Cutout!
    gf_base_c = se_wall_pt + fwd * 7.8
    gf_tip = se_wall_pt + fwd * 16.0
    gf_l = gf_base_c - right * 4.2
    gf_r = gf_base_c + right * 4.2
    z_sub = z_deck - 0.42

    def add_deck_quad(a, b, c, d):
        add_quad_prism_bm(
            bm_deck,
            [Vector((p.x, p.y, z_sub)) for p in (a, b, c, d)],
            [Vector((p.x, p.y, z_deck)) for p in (a, b, c, d)],
        )

    side_l_mid = p_back_l.lerp(p_tip_l, 0.48)
    side_r_mid = p_back_r.lerp(p_tip_r, 0.48)
    add_deck_quad(p_back_l, p_back_r, side_r_mid, side_l_mid)
    add_deck_quad(side_l_mid, gf_l, gf_r, side_r_mid)
    add_deck_quad(side_l_mid, gf_l, gf_tip, p_tip_l)
    add_deck_quad(gf_r, side_r_mid, p_tip_r, gf_tip)
    add_deck_quad(gf_tip, p_tip_r, p_tip_r + fwd * 0.02, p_tip_l)

    # Structural Steel Bezel, Glowing Recess & Exposed Sub-Deck Trusses under Glass Floor!
    gf_pts = [gf_l, gf_r, gf_tip]
    gf_center = (gf_l + gf_r + gf_tip) / 3.0
    for i in range(3):
        a = gf_pts[i] + Vector((0, 0, -0.04))
        b = gf_pts[(i + 1) % 3] + Vector((0, 0, -0.04))
        add_girder_bm(bm_steel, a, b, 0.42, 0.46, up, beveled=False)
        add_girder_bm(bm_glow, a + Vector((0, 0, -0.22)), b + Vector((0, 0, -0.22)), 0.16, 0.16, up, beveled=False)
        add_girder_bm(bm_steel, gf_pts[i] + Vector((0, 0, -0.28)), gf_center + Vector((0, 0, -0.28)), 0.18, 0.22, up, beveled=False)

    for f in (0.35, 0.68):
        add_girder_bm(bm_steel, gf_l.lerp(gf_tip, f) + Vector((0, 0, -1.6)), gf_r.lerp(gf_tip, f) + Vector((0, 0, -1.6)), 0.28, 0.34, up, beveled=False)

    # Transparent Laminated Triangular Glass Floor Panel
    v_gf_t = [bm_clear.verts.new(Vector((p.x, p.y, z_deck - 0.02))) for p in gf_pts]
    v_gf_b = [bm_clear.verts.new(Vector((p.x, p.y, z_deck - 0.14))) for p in gf_pts]
    bm_clear.faces.new(v_gf_t)
    bm_clear.faces.new(list(reversed(v_gf_b)))
    for i in range(3):
        j = (i + 1) % 3
        bm_clear.faces.new([v_gf_b[i], v_gf_b[j], v_gf_t[j], v_gf_t[i]])

    # 2. Tapered Faceted Structural Underside Keel Hull & Illuminated Architectural Underside!
    z_root_keel = z_deck - 8.4
    z_root_side = z_deck - 5.4
    z_tip_keel = z_deck - 1.25

    fascia_top = [
        Vector((p_back_l.x, p_back_l.y, z_deck + 0.06)),
        Vector((p_tip_l.x, p_tip_l.y, z_deck + 0.06)),
        Vector((p_tip_r.x, p_tip_r.y, z_deck + 0.06)),
        Vector((p_back_r.x, p_back_r.y, z_deck + 0.06)),
    ]
    fascia_bot = [
        Vector((p_back_l.x, p_back_l.y, z_root_side)),
        Vector((p_tip_l.x, p_tip_l.y, z_tip_keel)),
        Vector((p_tip_r.x, p_tip_r.y, z_tip_keel)),
        Vector((p_back_r.x, p_back_r.y, z_root_side)),
    ]
    keel_back = Vector((anchor_pt.x, anchor_pt.y, z_root_keel))
    keel_tip = Vector((tip_pt.x, tip_pt.y, z_tip_keel - 0.15))

    add_quad_prism_bm(
        bm_steel,
        [fascia_bot[0], fascia_bot[1], fascia_bot[1] + right * 1.0, fascia_bot[0] + right * 1.4],
        [fascia_top[0], fascia_top[1], fascia_top[1] + right * 0.7, fascia_top[0] + right * 1.0],
    )
    add_quad_prism_bm(
        bm_steel,
        [fascia_bot[2] - right * 1.0, fascia_bot[2], fascia_bot[3], fascia_bot[3] - right * 1.4],
        [fascia_top[2] - right * 0.7, fascia_top[2], fascia_top[3], fascia_top[3] - right * 1.0],
    )

    for i in range(4):
        f0, f1 = i / 4.0, (i + 1) / 4.0
        l0, l1 = fascia_bot[0].lerp(fascia_bot[1], f0), fascia_bot[0].lerp(fascia_bot[1], f1)
        r0, r1 = fascia_bot[3].lerp(fascia_bot[2], f0), fascia_bot[3].lerp(fascia_bot[2], f1)
        k0, k1 = keel_back.lerp(keel_tip, f0), keel_back.lerp(keel_tip, f1)
        add_quad_prism_bm(bm_steel, [l0, l1, k1, k0], [l0 + up * 0.35, l1 + up * 0.35, k1 + up * 0.35, k0 + up * 0.35])
        add_quad_prism_bm(bm_steel, [k0, k1, r1, r0], [k0 + up * 0.35, k1 + up * 0.35, r1 + up * 0.35, r0 + up * 0.35])
        if i > 0:
            add_girder_bm(bm_steel, l0 - up * 0.14, k0 - up * 0.20, 0.36, 0.42, up, beveled=False, cap_ends=False)
            add_girder_bm(bm_steel, r0 - up * 0.14, k0 - up * 0.20, 0.36, 0.42, up, beveled=False, cap_ends=False)

    add_girder_bm(bm_steel, fascia_top[0], fascia_top[1], 0.58, 0.74, up, beveled=True)
    add_girder_bm(bm_steel, fascia_top[3], fascia_top[2], 0.58, 0.74, up, beveled=True)
    add_girder_bm(bm_steel, fascia_top[1], fascia_top[2], 0.58, 0.74, up, beveled=True)

    # Illuminated Architectural Underside Cove Lighting
    add_girder_bm(bm_glow, fascia_bot[0] + right * 0.35 - up * 0.14, fascia_bot[1] + right * 0.2 - up * 0.14, 0.45, 0.34, up, beveled=False)
    add_girder_bm(bm_glow, fascia_bot[3] - right * 0.35 - up * 0.14, fascia_bot[2] - right * 0.2 - up * 0.14, 0.45, 0.34, up, beveled=False)
    add_girder_bm(bm_glow, keel_back - up * 0.22, keel_tip - up * 0.22, 0.62, 0.36, up, beveled=False)
    for f in (0.32, 0.58, 0.82):
        lm = fascia_bot[0].lerp(fascia_bot[1], f) + right * 0.5 - up * 0.20
        rm = fascia_bot[3].lerp(fascia_bot[2], f) - right * 0.5 - up * 0.20
        km = keel_back.lerp(keel_tip, f + 0.08) - up * 0.24
        add_girder_bm(bm_glow, lm, km, 0.30, 0.22, up, beveled=False, cap_ends=False)
        add_girder_bm(bm_glow, rm, km, 0.30, 0.22, up, beveled=False, cap_ends=False)

    # 3. 2.75m Outward-Angled (6.6 deg) Frameless Glass Windscreens
    glass_h = 2.75
    tilt_out = glass_h * math.tan(math.radians(6.6))

    def add_angled_railing(p_start: Vector, p_end: Vector, out_dir: Vector, n_panels: int):
        edge_len = (p_end - p_start).length
        edge_dir = (p_end - p_start) / max(1e-5, edge_len)
        add_girder_bm(bm_steel, p_start + up * 0.14, p_end + up * 0.14, 0.28, 0.30, up, beveled=True)
        add_girder_bm(bm_steel, p_start + up * glass_h + out_dir * tilt_out, p_end + up * glass_h + out_dir * tilt_out, 0.07, 0.07, up, beveled=False)
        gap = 0.06
        for k in range(n_panels):
            a = p_start.lerp(p_end, k / n_panels) + edge_dir * (gap * 0.5)
            b = p_start.lerp(p_end, (k + 1) / n_panels) - edge_dir * (gap * 0.5)
            add_quad_prism_bm(
                bm_clear,
                [a + up * 0.24 - out_dir * 0.04, b + up * 0.24 - out_dir * 0.04, b + up * 0.24 + out_dir * 0.04, a + up * 0.24 + out_dir * 0.04],
                [a + up * glass_h + out_dir * (tilt_out - 0.04), b + up * glass_h + out_dir * (tilt_out - 0.04), b + up * glass_h + out_dir * (tilt_out + 0.04), a + up * glass_h + out_dir * (tilt_out + 0.04)],
            )

    left_edge = (p_tip_l - p_wall_l).normalized()
    left_out = Vector((-left_edge.y, left_edge.x, 0.0)).normalized()
    if left_out.dot(-right) < 0:
        left_out = -left_out

    right_edge = (p_tip_r - p_wall_r).normalized()
    right_out = Vector((right_edge.y, -right_edge.x, 0.0)).normalized()
    if right_out.dot(right) < 0:
        right_out = -right_out

    add_angled_railing(p_wall_l, p_tip_l, left_out, n_panels=6)
    add_angled_railing(p_wall_r, p_tip_r, right_out, n_panels=6)
    add_angled_railing(p_tip_l, p_tip_r, fwd, n_panels=1)

    # 4. Outdoor "Skyline Steps" Stone Amphitheater Seating (Z = 335..339.2m)
    for s in range(7):
        z0 = z_deck + s * 0.58
        step_c = se_wall_pt + fwd * (3.2 - s * 0.55) - right * 1.4
        step_c.z = z0 + 0.29
        add_box_bm(bm_deck, step_c, Vector((0.74, 11.6, 0.56)), basis_x=fwd, basis_y=right, basis_z=up)

    finalize_bm(bm_steel, "Edge_CantileverHull", mats["hy_steel"], uv_scale=0.14, smooth_angle_deg=0.0)
    finalize_bm(bm_deck, "Edge_DeckAndSteps", mats["stone"], uv_scale=0.10, smooth_angle_deg=0.0)
    finalize_bm(bm_clear, "Edge_AngledGlassAndFloor", mats["clear_glass"], uv_scale=0.12, smooth_angle_deg=0.0)
    finalize_bm(bm_glow, "Edge_IlluminatedUnderside", mats["edge_glow"], uv_scale=0.15, smooth_angle_deg=0.0)


# ---------------------------------------------------------------------------
# PART 3: THE VESSEL (X = -65.0m, Y = 18.0m, Exact Height = 46.0m)
# ---------------------------------------------------------------------------

def vessel_radius(z: float) -> float:
    """Exact flaring chalice radius: 7.5m at base (Z=0) flaring smoothly to 22.0m at top (Z=46m)."""
    t = max(0.0, min(1.0, z / 46.0))
    return 7.5 + 14.5 * (0.28 * t + 0.72 * (t ** 1.12))


def vessel_shell_depth(z: float) -> float:
    t = max(0.0, min(1.0, z / 46.0))
    return 2.55 + 1.10 * t


def build_the_vessel(mats):
    """
    Build Heatherwick's The Vessel at X=-65.0m, Y=18.0m, Height=46.0m:
      - 8 full widening honeycomb diamond tiers (16 stories, dZ=2.875m per flight)
      - 8 circumferential bays -> 120 curved landing balconies + 256 interlocking diagonal
        copper-bronze-clad stair flights + 32-segment top crown ring + 32-segment stepped granite plinth
      - Welded ultra-lean architectural topology (< 1.5 MB GLB budget with zero visual compromises!)
    """
    vx, vy = -65.0, 18.0
    total_h = 46.0
    n_bays = 8
    n_half = 16
    dz = total_h / n_half
    n_ring_segs = 32  # >=24 segments smooth circular crown & base rings!

    bm_copper = bmesh.new()
    bm_stone = bmesh.new()
    bm_glass = bmesh.new()
    bm_glow = bmesh.new()
    bm_steel = bmesh.new()

    def cyl_pt(r: float, ang: float, z: float) -> Vector:
        return Vector((vx + r * math.cos(ang), vy + r * math.sin(ang), z))

    # 1. Stepped 32-Segment Concentric Granite Plaza Base Plinth (Z = 0.00..0.44m)
    for (r_out, z0, z1) in [(13.5, 0.0, 0.16), (11.5, 0.16, 0.30), (9.5, 0.30, 0.44)]:
        bot_r = [cyl_pt(r_out, 2.0 * math.pi * k / n_ring_segs, z0) for k in range(n_ring_segs)]
        top_r = [cyl_pt(r_out - 0.14, 2.0 * math.pi * k / n_ring_segs, z1) for k in range(n_ring_segs)]
        add_loft_rings_bm(bm_stone, [bot_r, top_r], cap_bottom=(z0 == 0.0), cap_top=True)

    bay_ang = 2.0 * math.pi / n_bays
    half_bay = bay_ang * 0.5

    def landing_half_ang(lvl: int) -> float:
        return half_bay * (0.28 - 0.03 * (lvl / n_half))

    # 2. Ground-Level Sculpted Copper-Clad Structural Piers (8 open arched entrances!)
    for i in range(n_bays):
        ang_c = i * bay_ang
        d_a = landing_half_ang(0) * 0.92
        r0 = vessel_radius(0.4)
        dr0 = vessel_shell_depth(0.4)
        pier_secs = []
        for s in range(3):
            a = ang_c - d_a + (2.0 * d_a) * (s / 2.0)
            pier_secs.append([
                cyl_pt(r0 - dr0 + 0.15, a, 0.40),
                cyl_pt(r0 + 0.10, a, 0.40),
                cyl_pt(r0 + 0.04, a, 1.50),
                cyl_pt(r0 - dr0 + 0.25, a, 1.50),
            ])
        add_curved_sweep_bm(bm_copper, pier_secs, cap_ends=True)

    # 3. 120 Curved Landing Balconies (Levels 1..15)
    for lvl in range(1, n_half):
        z_lvl = lvl * dz
        r_out = vessel_radius(z_lvl)
        dr = vessel_shell_depth(z_lvl)
        r_in = r_out - dr
        phase = (lvl % 2) * half_bay
        d_a = landing_half_ang(lvl)
        belly_d = 1.22 + 0.18 * (lvl / n_half)

        for i in range(n_bays):
            ang_c = i * bay_ang + phase
            a0, a1 = ang_c - d_a, ang_c + d_a
            n_arc = 2  # Crisp curved arc on each 2-3m landing balcony

            copper_secs = []
            conc_top = []
            glass_out = []
            glass_in = []
            rail_out = []
            rail_in = []

            for s in range(n_arc + 1):
                a = a0 + (a1 - a0) * (s / n_arc)
                # 4-point sculpted beveled copper boat-hull underside soffit!
                copper_secs.append([
                    cyl_pt(r_in, a, z_lvl - 0.05),
                    cyl_pt(r_out, a, z_lvl - 0.05),
                    cyl_pt(r_out - 0.48, a, z_lvl - belly_d),
                    cyl_pt(r_in + 0.48, a, z_lvl - belly_d),
                ])
                conc_top.append((cyl_pt(r_in + 0.08, a, z_lvl + 0.02), cyl_pt(r_out - 0.08, a, z_lvl + 0.02)))
                glass_out.append((cyl_pt(r_out - 0.08, a, z_lvl + 0.02), cyl_pt(r_out + 0.02, a, z_lvl + 1.16)))
                glass_in.append((cyl_pt(r_in + 0.08, a, z_lvl + 0.02), cyl_pt(r_in + 0.08, a, z_lvl + 1.16)))
                # Crisp angled copper handrail cap strip
                rail_out.append((cyl_pt(r_out - 0.08, a, z_lvl + 1.16), cyl_pt(r_out + 0.12, a, z_lvl + 1.28)))
                rail_in.append((cyl_pt(r_in - 0.02, a, z_lvl + 1.28), cyl_pt(r_in + 0.18, a, z_lvl + 1.16)))

            add_curved_sweep_bm(bm_copper, copper_secs, cap_ends=True)

            # Share vertices cleanly across curved stations (minimal glTF vertex count!)
            v_conc = [(bm_stone.verts.new(p0), bm_stone.verts.new(p1)) for (p0, p1) in conc_top]
            v_go = [(bm_glass.verts.new(p0), bm_glass.verts.new(p1)) for (p0, p1) in glass_out]
            v_gi = [(bm_glass.verts.new(p0), bm_glass.verts.new(p1)) for (p0, p1) in glass_in]
            v_ro = [(bm_copper.verts.new(p0), bm_copper.verts.new(p1)) for (p0, p1) in rail_out]
            v_ri = [(bm_copper.verts.new(p0), bm_copper.verts.new(p1)) for (p0, p1) in rail_in]

            for s in range(n_arc):
                bm_stone.faces.new([v_conc[s][0], v_conc[s][1], v_conc[s + 1][1], v_conc[s + 1][0]])
                bm_glass.faces.new([v_go[s][0], v_go[s + 1][0], v_go[s + 1][1], v_go[s][1]])
                bm_glass.faces.new([v_gi[s + 1][0], v_gi[s][0], v_gi[s][1], v_gi[s + 1][1]])
                bm_copper.faces.new([v_ro[s][0], v_ro[s + 1][0], v_ro[s + 1][1], v_ro[s][1]])
                bm_copper.faces.new([v_ri[s][0], v_ri[s + 1][0], v_ri[s + 1][1], v_ri[s][1]])

            if lvl % 2 == 0:
                a_s0 = a0 + (a1 - a0) * 0.20
                a_s1 = a0 + (a1 - a0) * 0.80
                bm_glow.faces.new([
                    bm_glow.verts.new(cyl_pt(r_in + 0.25, a_s0, z_lvl - belly_d + 0.18)),
                    bm_glow.verts.new(cyl_pt(r_in + 0.45, a_s0, z_lvl - belly_d - 0.04)),
                    bm_glow.verts.new(cyl_pt(r_in + 0.45, a_s1, z_lvl - belly_d - 0.04)),
                    bm_glow.verts.new(cyl_pt(r_in + 0.25, a_s1, z_lvl - belly_d + 0.18)),
                ])

    # 4. Continuous 32-Segment Top Crown Promenade Ring (Peaks at EXACT Z = 46.0m!)
    z_top = total_h - 1.30
    r_top_out = vessel_radius(total_h)
    r_top_in = r_top_out - vessel_shell_depth(total_h)
    crown_cop, crown_ro, crown_ri = [], [], []
    v_ccon, v_cgo, v_cgi = [], [], []
    for k in range(n_ring_segs):
        a = 2.0 * math.pi * k / n_ring_segs
        crown_cop.append([
            cyl_pt(r_top_in, a, z_top - 0.06),
            cyl_pt(r_top_out, a, z_top - 0.06),
            cyl_pt(r_top_out - 0.56, a, z_top - 1.55),
            cyl_pt(r_top_in + 0.56, a, z_top - 1.55),
        ])
        crown_ro.append([
            cyl_pt(r_top_out - 0.08, a, z_top + 1.15),
            cyl_pt(r_top_out + 0.04, a, total_h),
            cyl_pt(r_top_out + 0.16, a, z_top + 1.15),
        ])
        crown_ri.append([
            cyl_pt(r_top_in - 0.04, a, z_top + 1.15),
            cyl_pt(r_top_in + 0.08, a, total_h),
            cyl_pt(r_top_in + 0.20, a, z_top + 1.15),
        ])
        v_ccon.append((bm_stone.verts.new(cyl_pt(r_top_in + 0.08, a, z_top + 0.02)), bm_stone.verts.new(cyl_pt(r_top_out - 0.08, a, z_top + 0.02))))
        v_cgo.append((bm_glass.verts.new(cyl_pt(r_top_out - 0.08, a, z_top + 0.02)), bm_glass.verts.new(cyl_pt(r_top_out + 0.04, a, z_top + 1.16))))
        v_cgi.append((bm_glass.verts.new(cyl_pt(r_top_in + 0.08, a, z_top + 0.02)), bm_glass.verts.new(cyl_pt(r_top_in + 0.08, a, z_top + 1.16))))

    add_curved_sweep_bm(bm_copper, crown_cop, closed_ring=True)
    add_curved_sweep_bm(bm_copper, crown_ro, closed_ring=True, open_profile=True)
    add_curved_sweep_bm(bm_copper, crown_ri, closed_ring=True, open_profile=True)
    for k in range(n_ring_segs):
        kn = (k + 1) % n_ring_segs
        bm_stone.faces.new([v_ccon[k][0], v_ccon[k][1], v_ccon[kn][1], v_ccon[kn][0]])
        bm_glass.faces.new([v_cgo[k][0], v_cgo[kn][0], v_cgo[kn][1], v_cgo[k][1]])
        bm_glass.faces.new([v_cgi[kn][0], v_cgi[k][0], v_cgi[k][1], v_cgi[kn][1]])

    # 5. 256 Authentic Interlocking Diagonal Copper-Clad Stair Flights!
    for lvl in range(n_half):
        z0 = 0.50 if lvl == 0 else (lvl * dz)
        z1 = z_top if (lvl + 1 == n_half) else ((lvl + 1) * dz)
        phase0 = (lvl % 2) * half_bay
        da0 = landing_half_ang(lvl) * 0.72
        da1 = landing_half_ang(lvl + 1) * 0.72

        for i in range(n_bays):
            ang_start_c = i * bay_ang + phase0
            for direction in (-1, 1):
                ang_end_c = ang_start_c + direction * half_bay
                a_start = ang_start_c + direction * da0
                a_end = ang_end_c - direction * da1

                hull_secs = []
                ro_pts, ri_pts, go_pts, gi_pts = [], [], [], []
                for (a, z) in ((a_start, z0), (a_end, z1)):
                    r_o = vessel_radius(z)
                    dr = vessel_shell_depth(z)
                    f_ro = r_o - 0.14
                    f_ri = r_o - dr + 0.24
                    r_mid = (f_ro + f_ri) * 0.5
                    belly = 1.12 + 0.18 * (z / total_h)

                    # Sculpted 3-sided Heatherwick V-keel copper underside soffit (ultra-crisp & compact!)
                    hull_secs.append([
                        cyl_pt(f_ri, a, z + 0.18),
                        cyl_pt(f_ro, a, z + 0.18),
                        cyl_pt(r_mid, a, z - belly),
                    ])
                    ro_pts.append((cyl_pt(f_ro - 0.14, a, z + 1.12), cyl_pt(f_ro + 0.04, a, z + 1.24)))
                    ri_pts.append((cyl_pt(f_ri - 0.02, a, z + 1.24), cyl_pt(f_ri + 0.16, a, z + 1.12)))
                    go_pts.append((cyl_pt(f_ro - 0.08, a, z + 0.18), cyl_pt(f_ro - 0.05, a, z + 1.14)))
                    gi_pts.append((cyl_pt(f_ri + 0.08, a, z + 0.18), cyl_pt(f_ri + 0.08, a, z + 1.14)))

                add_curved_sweep_bm(bm_copper, hull_secs, cap_ends=False)
                # Sleek inclined outer bronze handrail cap + dual glazed balustrades
                bm_copper.faces.new([bm_copper.verts.new(ro_pts[0][0]), bm_copper.verts.new(ro_pts[1][0]), bm_copper.verts.new(ro_pts[1][1]), bm_copper.verts.new(ro_pts[0][1])])
                bm_glass.faces.new([bm_glass.verts.new(go_pts[0][0]), bm_glass.verts.new(go_pts[1][0]), bm_glass.verts.new(go_pts[1][1]), bm_glass.verts.new(go_pts[0][1])])
                bm_glass.faces.new([bm_glass.verts.new(gi_pts[1][0]), bm_glass.verts.new(gi_pts[0][0]), bm_glass.verts.new(gi_pts[0][1]), bm_glass.verts.new(gi_pts[1][1])])

                # Compact continuous stone stair deck run (1 clean quad/flight, flush between copper cheeks!)
                r0_m = vessel_radius(z0)
                dr0_m = vessel_shell_depth(z0)
                r1_m = vessel_radius(z1)
                dr1_m = vessel_shell_depth(z1)
                bm_stone.faces.new([
                    bm_stone.verts.new(cyl_pt(r0_m - dr0_m + 0.30, a_start, z0 + 0.22)),
                    bm_stone.verts.new(cyl_pt(r0_m - 0.20, a_start, z0 + 0.22)),
                    bm_stone.verts.new(cyl_pt(r1_m - 0.20, a_end, z1 + 0.22)),
                    bm_stone.verts.new(cyl_pt(r1_m - dr1_m + 0.30, a_end, z1 + 0.22)),
                ])

    # 6. Iconic Curved Interior Scenic Elevator Track & Panoramic Cab
    elev_ang = math.pi * 0.85
    n_elev = 12
    for rail_off in (-0.045, 0.045):
        pts_rail = [
            cyl_pt(vessel_radius(total_h * s / n_elev) - vessel_shell_depth(total_h * s / n_elev) - 0.35, elev_ang + rail_off, 0.45 + (z_top - 0.45) * s / n_elev)
            for s in range(n_elev + 1)
        ]
        for s in range(n_elev):
            add_girder_bm(bm_steel, pts_rail[s], pts_rail[s + 1], 0.28, 0.34, beveled=False, cap_ends=False)

    z_cab = 23.0
    r_cab = vessel_radius(z_cab) - vessel_shell_depth(z_cab) - 1.05
    cab_c = cyl_pt(r_cab, elev_ang, z_cab)
    rad_dir = Vector((math.cos(elev_ang), math.sin(elev_ang), 0.0))
    tan_dir = Vector((-math.sin(elev_ang), math.cos(elev_ang), 0.0))
    add_box_bm(bm_copper, cab_c + Vector((0, 0, -1.35)), Vector((1.65, 2.2, 0.45)), basis_x=rad_dir, basis_y=tan_dir)
    add_box_bm(bm_copper, cab_c + Vector((0, 0,  1.35)), Vector((1.65, 2.2, 0.35)), basis_x=rad_dir, basis_y=tan_dir)
    add_box_bm(bm_glass, cab_c, Vector((1.50, 2.0, 2.30)), basis_x=rad_dir, basis_y=tan_dir)
    add_box_bm(bm_glow, cab_c + Vector((0, 0, 1.05)), Vector((1.25, 1.75, 0.16)), basis_x=rad_dir, basis_y=tan_dir)

    # Welded smooth-angle 76 deg keeps Vessel copper & balustrades ultra-compact (< 1.5 MB GLB!) while catching bevel highlights!
    finalize_bm(bm_copper, "Vessel_CopperHoneycomb", mats["vessel_copper"], uv_scale=0.14, smooth_angle_deg=76.0)
    finalize_bm(bm_stone, "Vessel_StoneStairsAndPlinth", mats["stone"], uv_scale=0.14, smooth_angle_deg=65.0)
    finalize_bm(bm_glass, "Vessel_GlazedBalustrades", mats["clear_glass"], uv_scale=0.15, smooth_angle_deg=75.0)
    finalize_bm(bm_glow, "Vessel_CourtyardGlow", mats["edge_glow"], uv_scale=0.15, smooth_angle_deg=0.0)
    finalize_bm(bm_steel, "Vessel_ElevatorTrack", mats["hy_steel"], uv_scale=0.18, smooth_angle_deg=0.0)


def render_closeup_shot(out_png: str, target: Vector, cam_loc: Vector, lens: float = 40.0):
    scene = bpy.context.scene
    cam_obj = scene.camera
    if cam_obj is None:
        return
    cam_obj.data.lens = lens
    cam_obj.location = cam_loc
    direction = target - cam_loc
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = out_png
    os.makedirs(os.path.dirname(out_png), exist_ok=True)
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------------------
# MAIN BUILD PIPELINE
# ---------------------------------------------------------------------------

def build_hudson_yards():
    clear_scene()

    # Ultra-lean 6-material Film-Reference PBR palette (< 1.5 MB GLB budget, crisp 256px PBR maps!)
    mats = {
        "hy_glass": make_pbr_material(
            "HY30_CurtainGlass",
            pattern="curtain_glass",
            base_rgb=(0.30, 0.45, 0.62),
            accent_rgb=(0.15, 0.20, 0.27),
            roughness=0.12,
            metallic=0.28,
            emissive_rgb=(0.98, 0.92, 0.80),
            emissive_strength=0.26,
            tex_size=256,
            uv_scale=1.0,
        ),
        "hy_steel": make_pbr_material(
            "HY30_MegaSteel",
            pattern="art_deco_steel",
            base_rgb=(0.48, 0.54, 0.62),
            accent_rgb=(0.28, 0.32, 0.38),
            roughness=0.26,
            metallic=0.76,
            tex_size=256,
            uv_scale=1.0,
        ),
        "vessel_copper": make_pbr_material(
            "Vessel_CopperBronze",
            pattern="art_deco_steel",
            base_rgb=(0.90, 0.54, 0.32),
            accent_rgb=(0.58, 0.32, 0.18),
            roughness=0.22,
            metallic=0.85,
            tex_size=256,
            uv_scale=1.0,
        ),
        "stone": make_pbr_material(
            "Architectural_GraniteConcrete",
            pattern="granite",
            base_rgb=(0.46, 0.45, 0.44),
            accent_rgb=(0.26, 0.26, 0.27),
            roughness=0.68,
            metallic=0.05,
            tex_size=256,
            uv_scale=1.0,
        ),
        "edge_glow": make_pbr_material(
            "Edge_UndersideGlow",
            pattern="dark_steel",
            base_rgb=(0.98, 0.97, 0.94),
            accent_rgb=(0.86, 0.90, 0.96),
            roughness=0.16,
            metallic=0.12,
            emissive_rgb=(0.98, 0.96, 0.90),
            emissive_strength=3.4,
            tex_size=64,
            uv_scale=1.0,
        ),
        "clear_glass": make_clear_glass_material(
            "Edge_ClearGlass",
            base_rgb=(0.66, 0.86, 0.98),
            alpha=0.44,
        ),
    }

    tower_ring_335 = build_30_hudson_yards(mats)
    build_the_edge(tower_ring_335, mats)
    build_the_vessel(mats)

    min_z, max_z = 1e9, -1e9
    total_polys, total_verts = 0, 0
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            total_polys += len(obj.data.polygons)
            total_verts += len(obj.data.vertices)
            for c in obj.bound_box:
                wc = obj.matrix_world @ Vector(c)
                min_z = min(min_z, wc.z)
                max_z = max(max_z, wc.z)
    print(f"[HY STATS] Meshes={len(bpy.context.scene.objects)}, Verts={total_verts}, Polygons={total_polys}, Z=[{min_z:.2f}m .. {max_z:.2f}m]")

    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)

    closeup_dir = os.environ.get("HY_CLOSEUP_DIR")
    if closeup_dir:
        render_closeup_shot(
            os.path.join(closeup_dir, "closeup_crown_edge.png"),
            target=Vector((30.0, 4.0, 354.0)),
            cam_loc=Vector((98.0, -78.0, 366.0)),
            lens=36.0,
        )
        render_closeup_shot(
            os.path.join(closeup_dir, "closeup_vessel.png"),
            target=Vector((-65.0, 18.0, 23.0)),
            cam_loc=Vector((-108.0, -34.0, 34.0)),
            lens=38.0,
        )


if __name__ == "__main__":
    build_hudson_yards()
