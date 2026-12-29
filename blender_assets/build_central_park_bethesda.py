"""
Film-Reference 1:1 AAA Architectural Builder:
Central Park — Bethesda Terrace, Bethesda Fountain ("Angel of the Waters") & Bow Bridge
(`central_park_bethesda.glb`, Blender Z-up, exact base Z = 0.00m, ultra-lean < 1.5 MB GLB)

Real 1:1 Meter Proportions & Spatial Layout:
  1. Bethesda Terrace (centered at X=0.0m, Y=0.0m, facing -Y toward Fountain):
     - Warm carved New Brunswick mustard-sandstone double grand sweeping staircases
       descending from Upper Terrace (Z=5.60m) forward along continuous sloped stone
       stringer walls to sculpted urn-crowned corner belvedere landings (Z=2.80m) and
       sweeping 90 degrees inward onto the Lower Granite Esplanade (Z=0.16m).
     - Central Romanesque Arcade Gallery (22.5m span, 5 deep vaulted semicircular
       arches at 24 segs with coupled colonnettes, foliate capitals, proud carved
       archivolt ribs, projecting keystones, spandrel rosettes, transverse vault ribs,
       bespoke backlit Minton encaustic tile vaulted ceilings, and antique chandeliers).
     - Projecting central Upper Overlook Balcony supported by carved scroll corbels,
       continuous 3D turned-baluster sandstone balustrades, paneled sandstone die piers
       with fluted carved urns, and Victorian Central Park cast-iron globe lamps.
  2. Bethesda Fountain — "Angel of the Waters" (centered at X=0.0m, Y=-24.0m, Z=0..8.00m):
     - 14.0m-diameter (R=7.0m, 32 segments) molded circular granite basin with 8 radial
       granite buttress piers and stepped concentric granite promenade apron.
     - Silky shimmering concentric-rippled turquoise water disks + 16 delicate parabolic
       cascading water streams arching from the upper bronze bowl into frothy splash rings.
     - Multi-tiered granite & cast-bronze pedestal featuring 4 sculpted neoclassical
       bronze cherubs (Temperance, Purity, Health, Peace) & scroll brackets supporting
       the grand fluted upper cast-bronze tazza bowl (R=2.86m, 32 segs), plus curved
       S-scroll bronze volutes framing the classical fluted upper pedestal column.
     - Crowning sculpted winged bronze "Angel of the Waters" figure (Z=5.12..8.00m) with
       pleated flowing chiton drapery, draped shoulder mantle, outstretched blessing
       right hand, sculpted bronze lily cradled in left arm, classical head & hair bun,
       and majestic avian sculpted feathered bronze wings (continuous arched covert
       mantle + 10 seamlessly overlapping scalloped primary plumes soaring to Z=8.00m).
  3. Bow Bridge (centered at X=-55.0m, Y=-48.0m, Z=0..4.78m):
     - Graceful 26.0m clear-span low segmental cast-iron pedestrian bow arch (24 segs,
       soffit Z=0.78..3.12m, cambered deck Z=1.70..3.60m, width 4.80m).
     - Sculpted outer cast-iron I-beam arch ribs, cantilevered deck cornices with
       corbel brackets, pierced graduated spandrel ring filigree, and underside
       structural ribs & cross-beams.
     - Iconic 3D interlocking overlapping circular filigree cast-iron railings
       (12 bays per side, 3 genuinely overlapping interlocking rings per bay with inner
       Victorian rosette hubs, continuous curved handrails & sculpted divider posts).
     - Cambered weathered timber plank walkway deck with beveled timber edge curbs,
       4 rusticated granite/sandstone abutment piers crowned with classical fluted
       patinated-bronze planting urns (24 segs), flared stone approach wings & steps.
"""

import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
import numpy as np
from mathutils import Vector
from _common import (
    clear_scene,
    make_pbr_material,
    join_by_material_or_export,
    _array_to_blender_image,
    _height_to_normal_rgba,
)

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\central_park_bethesda.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\central_park_bethesda.png"


# ---------------------------------------------------------------------------
# Custom Bespoke PBR Materials (Silky Fountain Water & Minton Encaustic Tile)
# ---------------------------------------------------------------------------

def make_fountain_water_material(name: str = "Bethesda_ShimmerWater", tex_size: int = 96):
    """Silky concentric shimmering Central Park fountain water with smooth liquid ripples."""
    if name in bpy.data.materials:
        return bpy.data.materials[name]

    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (250, 0)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    bsdf.inputs["Metallic"].default_value = 0.08
    bsdf.inputs["Roughness"].default_value = 0.11
    if "IOR" in bsdf.inputs:
        bsdf.inputs["IOR"].default_value = 1.333

    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S
    dx = (u - 0.5) * 2.0
    dy = (v - 0.5) * 2.0
    r = np.sqrt(dx * dx + dy * dy)
    ang = np.arctan2(dy, dx)

    rip1 = 0.5 + 0.5 * np.sin(r * 14.0 * math.pi)
    rip2 = 0.5 + 0.5 * np.sin(r * 8.0 * math.pi + 4.0 * ang)
    rip3 = 0.5 + 0.5 * np.cos(r * 20.0 * math.pi - 3.0 * ang)

    foam_mid = np.exp(-((r - 0.52) / 0.075) ** 2) * (0.58 + 0.42 * rip2)
    foam_inner = np.exp(-((r - 0.34) / 0.065) ** 2) * 0.25
    foam = np.clip(foam_mid * 0.62 + foam_inner * 0.35, 0.0, 0.78)

    depth_t = np.clip(r * 1.05, 0.0, 1.0)
    alb = np.ones((S, S, 4), dtype=np.float32)
    base_r = 0.09 + 0.09 * depth_t + 0.04 * rip1
    base_g = 0.33 + 0.12 * (1.0 - depth_t * 0.35) + 0.07 * rip2
    base_b = 0.43 + 0.12 * (1.0 - depth_t * 0.25) + 0.06 * rip1
    alb[..., 0] = np.clip(base_r * (1.0 - foam) + 0.88 * foam, 0.0, 1.0)
    alb[..., 1] = np.clip(base_g * (1.0 - foam) + 0.94 * foam, 0.0, 1.0)
    alb[..., 2] = np.clip(base_b * (1.0 - foam) + 0.97 * foam, 0.0, 1.0)

    height = rip1 * 0.42 + rip2 * 0.35 + rip3 * 0.12 + foam * 0.20
    rough = np.ones((S, S, 4), dtype=np.float32)
    rough[..., :3] = np.clip(0.08 + foam * 0.34 + rip2 * 0.04, 0.06, 0.50)[..., None]

    tex_coord = nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-600, 0)

    alb_tex = nodes.new("ShaderNodeTexImage")
    alb_tex.image = _array_to_blender_image(f"{name}_alb", alb, "sRGB")
    alb_tex.location = (-220, 220)
    links.new(tex_coord.outputs["UV"], alb_tex.inputs["Vector"])
    links.new(alb_tex.outputs["Color"], bsdf.inputs["Base Color"])

    rgh_tex = nodes.new("ShaderNodeTexImage")
    rgh_tex.image = _array_to_blender_image(f"{name}_rgh", rough, "Non-Color")
    rgh_tex.location = (-220, 0)
    links.new(tex_coord.outputs["UV"], rgh_tex.inputs["Vector"])
    links.new(rgh_tex.outputs["Color"], bsdf.inputs["Roughness"])

    nrm_tex = nodes.new("ShaderNodeTexImage")
    nrm_tex.image = _array_to_blender_image(f"{name}_nrm", _height_to_normal_rgba(height, strength=1.5), "Non-Color")
    nrm_tex.location = (-220, -240)
    links.new(tex_coord.outputs["UV"], nrm_tex.inputs["Vector"])
    nrm_node = nodes.new("ShaderNodeNormalMap")
    nrm_node.location = (40, -240)
    nrm_node.inputs["Strength"].default_value = 0.38
    links.new(nrm_tex.outputs["Color"], nrm_node.inputs["Color"])
    links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def make_minton_vault_material(name: str = "Bethesda_MintonVault", tex_size: int = 128):
    """Iconic Bethesda Arcade Minton encaustic coffered ceiling tiles (gold, cobalt, terracotta, ivory) with warm chandelier glow."""
    if name in bpy.data.materials:
        return bpy.data.materials[name]

    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (250, 0)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    bsdf.inputs["Metallic"].default_value = 0.10

    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    cu = (u * 4.0) % 1.0
    cv = (v * 4.0) % 1.0
    du = np.abs(cu - 0.5)
    dv = np.abs(cv - 0.5)
    border = ((du > 0.41) | (dv > 0.41)).astype(np.float32)
    inner_frame = (((du > 0.33) & (du <= 0.41)) | ((dv > 0.33) & (dv <= 0.41))).astype(np.float32)
    diamond = ((du + dv) < 0.28).astype(np.float32)
    center_med = ((du * du + dv * dv) < 0.018).astype(np.float32)
    grout = (((cu * 8.0) % 1.0 < 0.06) | ((cv * 8.0) % 1.0 < 0.06)).astype(np.float32)

    alb = np.ones((S, S, 4), dtype=np.float32)
    c_ivory = np.array([0.84, 0.77, 0.62], dtype=np.float32)
    c_ochre = np.array([0.74, 0.52, 0.22], dtype=np.float32)
    c_terra = np.array([0.62, 0.28, 0.17], dtype=np.float32)
    c_cobalt = np.array([0.18, 0.30, 0.48], dtype=np.float32)
    c_bronze = np.array([0.36, 0.26, 0.15], dtype=np.float32)

    for c in range(3):
        col = c_ivory[c] * np.ones_like(u)
        col = col * (1.0 - diamond) + c_cobalt[c] * diamond
        col = col * (1.0 - center_med) + c_ochre[c] * center_med
        col = col * (1.0 - inner_frame) + c_terra[c] * inner_frame
        col = col * (1.0 - border) + c_bronze[c] * border
        col = col * (1.0 - 0.28 * grout)
        alb[..., c] = np.clip(col, 0.0, 1.0)

    height = 0.65 + 0.30 * border + 0.15 * center_med - 0.35 * grout
    rough = np.ones((S, S, 4), dtype=np.float32)
    rough[..., :3] = np.clip(0.28 + 0.30 * grout + 0.12 * border, 0.18, 0.85)[..., None]

    emis = np.ones((S, S, 4), dtype=np.float32)
    glow_mask = (1.0 - border) * (1.0 - 0.5 * grout)
    emis[..., 0] = alb[..., 0] * 1.00 * glow_mask
    emis[..., 1] = alb[..., 1] * 0.82 * glow_mask
    emis[..., 2] = alb[..., 2] * 0.54 * glow_mask

    tex_coord = nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-600, 0)

    alb_tex = nodes.new("ShaderNodeTexImage")
    alb_tex.image = _array_to_blender_image(f"{name}_alb", alb, "sRGB")
    alb_tex.location = (-220, 220)
    links.new(tex_coord.outputs["UV"], alb_tex.inputs["Vector"])
    links.new(alb_tex.outputs["Color"], bsdf.inputs["Base Color"])

    rgh_tex = nodes.new("ShaderNodeTexImage")
    rgh_tex.image = _array_to_blender_image(f"{name}_rgh", rough, "Non-Color")
    rgh_tex.location = (-220, 0)
    links.new(tex_coord.outputs["UV"], rgh_tex.inputs["Vector"])
    links.new(rgh_tex.outputs["Color"], bsdf.inputs["Roughness"])

    nrm_tex = nodes.new("ShaderNodeTexImage")
    nrm_tex.image = _array_to_blender_image(f"{name}_nrm", _height_to_normal_rgba(height, strength=2.0), "Non-Color")
    nrm_tex.location = (-220, -240)
    links.new(tex_coord.outputs["UV"], nrm_tex.inputs["Vector"])
    nrm_node = nodes.new("ShaderNodeNormalMap")
    nrm_node.location = (40, -240)
    nrm_node.inputs["Strength"].default_value = 0.75
    links.new(nrm_tex.outputs["Color"], nrm_node.inputs["Color"])
    links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])

    emi_tex = nodes.new("ShaderNodeTexImage")
    emi_tex.image = _array_to_blender_image(f"{name}_emi", emis, "sRGB")
    emi_tex.location = (-220, -480)
    links.new(tex_coord.outputs["UV"], emi_tex.inputs["Vector"])
    if "Emission Color" in bsdf.inputs:
        links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = 0.50

    return mat


# ---------------------------------------------------------------------------
# Ultra-Lean, Zero-Seam Welded BMesh Primitives (< 1.5 MB GLB Budget!)
# ---------------------------------------------------------------------------

def finalize_bm(
    bm,
    name: str,
    mat,
    uv_scale: float = 0.14,
    smooth_angle_deg: float = 65.0,
    clamp_z_zero: bool = True,
    uv_mode: str = "seamless_arch",
    polar_uv_center=None,
    polar_uv_radius: float = 1.0,
):
    """
    Weld vertices, orient normals outward, split edges strictly above smooth_angle_deg,
    and generate zero-seam continuous UVs so glTF exports 1:1 compact vertex buffers.
    """
    if len(bm.verts) == 0:
        bm.free()
        return None

    if clamp_z_zero:
        for v in bm.verts:
            if v.co.z < 0.0:
                v.co.z = 0.0

    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.003)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    if 0.0 < smooth_angle_deg < 175.0:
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

    if uv_mode == "polar" and polar_uv_center is not None:
        cx, cy = polar_uv_center
        inv_d = 0.5 / max(1e-4, polar_uv_radius)
        for poly in me.polygons:
            for li in poly.loop_indices:
                v = verts[me.loops[li].vertex_index].co
                uv_layer[li].uv = (0.5 + (v.x - cx) * inv_d, 0.5 + (v.y - cy) * inv_d)
    elif uv_mode == "continuous":
        for poly in me.polygons:
            for li in poly.loop_indices:
                v = verts[me.loops[li].vertex_index].co
                uv_layer[li].uv = ((v.x + v.y) * uv_scale, v.z * uv_scale)
    elif uv_mode == "deck":
        for poly in me.polygons:
            for li in poly.loop_indices:
                v = verts[me.loops[li].vertex_index].co
                uv_layer[li].uv = (v.x * uv_scale, v.y * uv_scale)
    else:
        for poly in me.polygons:
            az = abs(poly.normal.z)
            for li in poly.loop_indices:
                v = verts[me.loops[li].vertex_index].co
                if az > 0.78:
                    uv_layer[li].uv = (v.x * uv_scale, v.y * uv_scale)
                else:
                    uv_layer[li].uv = ((v.x + v.y) * uv_scale, v.z * uv_scale)

    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    return obj


def _safe_face(bm, verts):
    try:
        return bm.faces.new(verts)
    except ValueError:
        return None


def add_box_bm(bm, center: Vector, size: Vector, rot_z: float = 0.0):
    c = Vector(center)
    hx, hy, hz = size[0] * 0.5, size[1] * 0.5, size[2] * 0.5
    cs, sn = math.cos(rot_z), math.sin(rot_z)
    bx = Vector((cs, sn, 0.0))
    by = Vector((-sn, cs, 0.0))
    bz = Vector((0.0, 0.0, 1.0))
    pts = []
    for sz in (-1, 1):
        for sy in (-1, 1):
            for sx in (-1, 1):
                pts.append(bm.verts.new(c + bx * (sx * hx) + by * (sy * hy) + bz * (sz * hz)))
    for f in ((0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)):
        _safe_face(bm, [pts[i] for i in f])


def add_aabb_bm(bm, x0: float, x1: float, y0: float, y1: float, z0: float, z1: float):
    if x1 < x0:
        x0, x1 = x1, x0
    if y1 < y0:
        y0, y1 = y1, y0
    if z1 < z0:
        z0, z1 = z1, z0
    if (x1 - x0) < 1e-4 or (y1 - y0) < 1e-4 or (z1 - z0) < 1e-4:
        return
    add_box_bm(bm, Vector(((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5)), Vector((x1 - x0, y1 - y0, z1 - z0)))


def add_beveled_block_bm(bm, x0: float, x1: float, y0: float, y1: float, z0: float, z1: float, bev: float = 0.05):
    """Lean 16-vert chamfered architectural stone block."""
    if x1 < x0:
        x0, x1 = x1, x0
    if y1 < y0:
        y0, y1 = y1, y0
    if z1 < z0:
        z0, z1 = z1, z0
    dx, dy, dz = x1 - x0, y1 - y0, z1 - z0
    if dx < 1e-4 or dy < 1e-4 or dz < 1e-4:
        return
    b = min(bev, dx * 0.22, dy * 0.22, dz * 0.28)
    if b < 0.008:
        add_aabb_bm(bm, x0, x1, y0, y1, z0, z1)
        return

    def _rect(xi0, xi1, yi0, yi1, z):
        return [
            bm.verts.new((xi0, yi0, z)),
            bm.verts.new((xi1, yi0, z)),
            bm.verts.new((xi1, yi1, z)),
            bm.verts.new((xi0, yi1, z)),
        ]

    r0 = _rect(x0 + b, x1 - b, y0 + b, y1 - b, z0)
    r1 = _rect(x0, x1, y0, y1, z0 + b)
    r2 = _rect(x0, x1, y0, y1, z1 - b)
    r3 = _rect(x0 + b, x1 - b, y0 + b, y1 - b, z1)
    for ra, rb in ((r0, r1), (r1, r2), (r2, r3)):
        for i in range(4):
            j = (i + 1) % 4
            _safe_face(bm, [ra[i], ra[j], rb[j], rb[i]])
    _safe_face(bm, list(reversed(r0)))
    _safe_face(bm, r3)


def add_sloped_wall_bm(bm, p0: Vector, p1: Vector, width: float, z_bottom: float, z_top0: float, z_top1: float):
    """True continuous diagonal sloped masonry cheek wall (8 verts total!)."""
    diff = Vector((p1.x - p0.x, p1.y - p0.y, 0.0))
    if diff.length < 1e-4:
        return
    t = diff.normalized()
    n = Vector((-t.y, t.x, 0.0)) * (width * 0.5)
    b0l = bm.verts.new((p0.x - n.x, p0.y - n.y, z_bottom))
    b0r = bm.verts.new((p0.x + n.x, p0.y + n.y, z_bottom))
    b1r = bm.verts.new((p1.x + n.x, p1.y + n.y, z_bottom))
    b1l = bm.verts.new((p1.x - n.x, p1.y - n.y, z_bottom))
    t0l = bm.verts.new((p0.x - n.x, p0.y - n.y, z_top0))
    t0r = bm.verts.new((p0.x + n.x, p0.y + n.y, z_top0))
    t1r = bm.verts.new((p1.x + n.x, p1.y + n.y, z_top1))
    t1l = bm.verts.new((p1.x - n.x, p1.y - n.y, z_top1))
    _safe_face(bm, [t0l, t0r, t1r, t1l])
    _safe_face(bm, [b0r, b0l, b1l, b1r])
    _safe_face(bm, [b0l, b0r, t0r, t0l])
    _safe_face(bm, [b1r, b1l, t1l, t1r])
    _safe_face(bm, [b0r, b1r, t1r, t0r])
    _safe_face(bm, [b1l, b0l, t0l, t1l])


def add_lathe_bm(bm, cx: float, cy: float, profile_rz, segments: int = 24, cap_bottom: bool = True, cap_top: bool = True, fluting_amp: float = 0.0, fluting_n: int = 0, phase: float = 0.0):
    rings = []
    for (r, z) in profile_rz:
        if r <= 1e-4:
            rings.append([bm.verts.new((cx, cy, z))])
        else:
            ring = []
            for s in range(segments):
                th = phase + (2.0 * math.pi * s) / segments
                rr = r * (1.0 + fluting_amp * math.cos(fluting_n * th)) if fluting_n > 0 else r
                ring.append(bm.verts.new((cx + rr * math.cos(th), cy + rr * math.sin(th), z)))
            rings.append(ring)

    for k in range(len(rings) - 1):
        r0, r1 = rings[k], rings[k + 1]
        if len(r0) == 1 and len(r1) == 1:
            continue
        elif len(r0) == 1:
            p0 = r0[0]
            n = len(r1)
            for i in range(n):
                j = (i + 1) % n
                _safe_face(bm, [p0, r1[j], r1[i]])
        elif len(r1) == 1:
            p1 = r1[0]
            n = len(r0)
            for i in range(n):
                j = (i + 1) % n
                _safe_face(bm, [r0[i], r0[j], p1])
        else:
            n = len(r0)
            for i in range(n):
                j = (i + 1) % n
                _safe_face(bm, [r0[i], r0[j], r1[j], r1[i]])

    if cap_bottom and len(rings[0]) > 2:
        _safe_face(bm, list(reversed(rings[0])))
    if cap_top and len(rings[-1]) > 2:
        _safe_face(bm, rings[-1])


def add_organic_loft_bm(bm, rings_pts, cap_bottom: bool = True, cap_top: bool = True):
    bm_rings = [[bm.verts.new(p) for p in ring] for ring in rings_pts]
    n = len(bm_rings[0])
    for k in range(len(bm_rings) - 1):
        r0, r1 = bm_rings[k], bm_rings[k + 1]
        for i in range(n):
            j = (i + 1) % n
            _safe_face(bm, [r0[i], r0[j], r1[j], r1[i]])
    if cap_bottom and n > 2:
        _safe_face(bm, list(reversed(bm_rings[0])))
    if cap_top and n > 2:
        _safe_face(bm, bm_rings[-1])


def add_swept_profile_bm(bm, spine_pts, profile_2d, up_hint=Vector((0.0, 0.0, 1.0)), cap_ends: bool = True):
    rings = []
    n_pts = len(spine_pts)
    for idx, p in enumerate(spine_pts):
        if idx == 0:
            tan = (spine_pts[1] - spine_pts[0]).normalized()
        elif idx == n_pts - 1:
            tan = (spine_pts[-1] - spine_pts[-2]).normalized()
        else:
            tan = (spine_pts[idx + 1] - spine_pts[idx - 1]).normalized()
        uh = up_hint
        if abs(tan.dot(uh)) > 0.96:
            uh = Vector((0.0, 1.0, 0.0)) if abs(tan.y) < 0.9 else Vector((1.0, 0.0, 0.0))
        side = tan.cross(uh).normalized()
        nrm = side.cross(tan).normalized()
        ring = [bm.verts.new(p + side * u + nrm * v) for (u, v) in profile_2d]
        rings.append(ring)

    m = len(profile_2d)
    for k in range(len(rings) - 1):
        r0, r1 = rings[k], rings[k + 1]
        for i in range(m):
            j = (i + 1) % m
            _safe_face(bm, [r0[i], r0[j], r1[j], r1[i]])
    if cap_ends:
        _safe_face(bm, list(reversed(rings[0])))
        _safe_face(bm, rings[-1])


def add_tube_curve_bm(bm, spine_pts, radii, segs: int = 8, cap_start: bool = True, cap_end: bool = True):
    rings = []
    n_pts = len(spine_pts)
    prev_side = None
    for idx, p in enumerate(spine_pts):
        if idx == 0:
            tan = (spine_pts[1] - spine_pts[0]).normalized()
        elif idx == n_pts - 1:
            tan = (spine_pts[-1] - spine_pts[-2]).normalized()
        else:
            tan = (spine_pts[idx + 1] - spine_pts[idx - 1]).normalized()
        if prev_side is None:
            uh = Vector((0.0, 0.0, 1.0)) if abs(tan.z) < 0.92 else Vector((1.0, 0.0, 0.0))
            side = tan.cross(uh).normalized()
        else:
            side = prev_side - tan * prev_side.dot(tan)
            if side.length < 1e-4:
                uh = Vector((0.0, 1.0, 0.0))
                side = tan.cross(uh).normalized()
            else:
                side.normalize()
        prev_side = side
        nrm = tan.cross(side).normalized()
        rad = radii[idx] if isinstance(radii, (list, tuple)) else radii
        ring = []
        for s in range(segs):
            th = (2.0 * math.pi * s) / segs
            ring.append(bm.verts.new(p + (side * math.cos(th) + nrm * math.sin(th)) * rad))
        rings.append(ring)

    for k in range(len(rings) - 1):
        r0, r1 = rings[k], rings[k + 1]
        for i in range(segs):
            j = (i + 1) % segs
            _safe_face(bm, [r0[i], r0[j], r1[j], r1[i]])
    if cap_start:
        _safe_face(bm, list(reversed(rings[0])))
    if cap_end:
        _safe_face(bm, rings[-1])


def add_filigree_ring_tri_bm(bm, center: Vector, axis_u: Vector, axis_v: Vector, axis_n: Vector, radius: float, bar_radial: float, bar_depth: float, segs: int = 10):
    """Ultra-lean 3D sculpted 3-sided cast-iron filigree ring (strictly 3*segs welded verts!)."""
    r_in = max(0.01, radius - bar_radial * 0.5)
    r_out = radius + bar_radial * 0.5
    hd = bar_depth * 0.55
    loops = []
    for s in range(segs):
        th = (2.0 * math.pi * s) / segs
        radial = axis_u * math.cos(th) + axis_v * math.sin(th)
        v0 = bm.verts.new(center + radial * r_out)
        v1 = bm.verts.new(center + radial * r_in - axis_n * hd)
        v2 = bm.verts.new(center + radial * r_in + axis_n * hd)
        loops.append((v0, v1, v2))
    for s in range(segs):
        sn = (s + 1) % segs
        a = loops[s]
        b = loops[sn]
        for i in range(3):
            j = (i + 1) % 3
            _safe_face(bm, [a[i], a[j], b[j], b[i]])


def add_beam_bm(bm, p0: Vector, p1: Vector, width: float, depth: float):
    diff = p1 - p0
    if diff.length < 1e-4:
        return
    t = diff.normalized()
    uh = Vector((0.0, 0.0, 1.0)) if abs(t.z) < 0.94 else Vector((1.0, 0.0, 0.0))
    s = t.cross(uh).normalized()
    n = s.cross(t).normalized()
    hw, hd = width * 0.5, depth * 0.5
    prof = [(-hw, -hd), (hw, -hd), (hw, hd), (-hw, hd)]
    r0 = [bm.verts.new(p0 + s * u + n * v) for (u, v) in prof]
    r1 = [bm.verts.new(p1 + s * u + n * v) for (u, v) in prof]
    for i in range(4):
        j = (i + 1) % 4
        _safe_face(bm, [r0[i], r0[j], r1[j], r1[i]])
    _safe_face(bm, list(reversed(r0)))
    _safe_face(bm, r1)


# ---------------------------------------------------------------------------
# Architectural Ornament Builders (Ultra-Lean Welded Balusters, Urns, Lamps, Arches)
# ---------------------------------------------------------------------------

def add_stone_baluster_bm(bm_orn, x: float, y: float, z0: float, z1: float):
    """Sculpted classical Romanesque vase baluster (4 rings x 4 welded smooth faces = 16 verts!)."""
    h = z1 - z0
    if h < 0.15:
        return
    prof = [
        (0.095, z0),
        (0.056, z0 + h * 0.24),
        (0.114, z0 + h * 0.56),
        (0.092, z1),
    ]
    add_lathe_bm(bm_orn, x, y, prof, segments=4, cap_bottom=False, cap_top=False, phase=math.pi * 0.25)


def add_classical_urn_bm(bm_orn, bm_base, x: float, y: float, z0: float, scale: float = 1.0, segs: int = 24):
    """Sculpted Neo-Renaissance fluted urn (crisp square base in bm_base + smooth fluted 6-ring chalice in bm_orn!)."""
    s = scale
    if bm_base is not None:
        add_aabb_bm(bm_base, x - 0.28 * s, x + 0.28 * s, y - 0.28 * s, y + 0.28 * s, z0, z0 + 0.14 * s)
    prof = [
        (0.24 * s, z0 + 0.14 * s),
        (0.13 * s, z0 + 0.36 * s),
        (0.37 * s, z0 + 0.78 * s),
        (0.25 * s, z0 + 1.06 * s),
        (0.41 * s, z0 + 1.24 * s),
        (0.00,     z0 + 1.12 * s),
    ]
    add_lathe_bm(bm_orn, x, y, prof, segments=segs, cap_bottom=False, cap_top=False, fluting_amp=0.04, fluting_n=8)


def add_victorian_lamp_bm(bm_iron, bm_glow, x: float, y: float, z0: float, height: float = 2.15, segs: int = 8):
    """Authentic Central Park cast-iron Victorian globe lamp post."""
    h_pole = height - 0.46
    prof = [(0.17, z0), (0.10, z0 + 0.30), (0.056, z0 + h_pole - 0.12), (0.135, z0 + h_pole)]
    add_lathe_bm(bm_iron, x, y, prof, segments=segs, cap_bottom=False, cap_top=True)

    zg = z0 + h_pole + 0.22
    rg = 0.21
    g_prof = [
        (max(0.01, rg * math.cos(-1.32 + 2.64 * k / 3.0)), zg + rg * 1.12 * math.sin(-1.32 + 2.64 * k / 3.0))
        for k in range(4)
    ]
    add_lathe_bm(bm_glow, x, y, g_prof, segments=segs, cap_bottom=True, cap_top=True)
    add_lathe_bm(bm_iron, x, y, [(0.13, zg + rg * 0.94), (0.00, zg + rg * 1.38)], segments=segs, cap_bottom=False, cap_top=False)


def add_balustrade_run_bm(bm_wall, bm_orn, p0: Vector, p1: Vector, height: float = 1.18, spacing: float = 0.78):
    """Horizontal or raked 3D carved sandstone balustrade (crisp rails + welded smooth turned balusters!)."""
    diff = p1 - p0
    horiz_len = math.hypot(diff.x, diff.y)
    if horiz_len < 0.25:
        return
    rail_bot_prof = [(-0.18, 0.0), (0.18, 0.0), (0.15, 0.21), (-0.15, 0.21)]
    rail_top_prof = [(-0.17, height - 0.17), (0.17, height - 0.17), (0.22, height + 0.01), (-0.22, height + 0.01)]
    add_swept_profile_bm(bm_wall, [p0, p1], rail_bot_prof, up_hint=Vector((0, 0, 1)), cap_ends=True)
    add_swept_profile_bm(bm_wall, [p0, p1], rail_top_prof, up_hint=Vector((0, 0, 1)), cap_ends=True)

    n_bal = max(1, int(horiz_len / spacing) - 1)
    for k in range(1, n_bal + 1):
        t = k / (n_bal + 1)
        bp = p0.lerp(p1, t)
        add_stone_baluster_bm(bm_orn, bp.x, bp.y, bp.z + 0.19, bp.z + height - 0.15)


def add_roman_arch_bay_bm(
    bm_wall,
    bm_orn,
    cx: float,
    y_front: float,
    y_back: float,
    half_bay: float,
    z_spring: float,
    r_arch: float,
    z_top: float,
    arch_segs: int = 24,
    add_archivolt: bool = True,
):
    """Watertight Romanesque semicircular arch + spandrel wall + proud carved archivolt rib & keystone."""
    arc_pts = []
    out_pts = []
    for k in range(arch_segs + 1):
        th = math.pi * (k / arch_segs)
        ax = cx + r_arch * math.cos(th)
        az = z_spring + r_arch * math.sin(th)
        arc_pts.append((ax, az))

        ct = math.cos(th)
        st = math.sin(th)
        tx = (half_bay / abs(ct)) if abs(ct) > 1e-5 else 1e9
        tz = ((z_top - z_spring) / st) if st > 1e-5 else 1e9
        t_hit = min(tx, tz)
        out_pts.append((cx + ct * t_hit, z_spring + st * t_hit))

    vf_arc = [bm_wall.verts.new((x, y_front, z)) for (x, z) in arc_pts]
    vf_out = [bm_wall.verts.new((x, y_front, z)) for (x, z) in out_pts]
    vb_arc = [bm_wall.verts.new((x, y_back, z)) for (x, z) in arc_pts]
    vb_out = [bm_wall.verts.new((x, y_back, z)) for (x, z) in out_pts]

    for k in range(arch_segs):
        _safe_face(bm_wall, [vf_arc[k], vf_out[k], vf_out[k + 1], vf_arc[k + 1]])
        _safe_face(bm_wall, [vb_arc[k + 1], vb_out[k + 1], vb_out[k], vb_arc[k]])
        _safe_face(bm_wall, [vf_arc[k + 1], vb_arc[k + 1], vb_arc[k], vf_arc[k]])
        _safe_face(bm_wall, [vf_out[k], vb_out[k], vb_out[k + 1], vf_out[k + 1]])

    _safe_face(bm_wall, [vf_arc[0], vb_arc[0], vb_out[0], vf_out[0]])
    _safe_face(bm_wall, [vf_out[-1], vb_out[-1], vb_arc[-1], vf_arc[-1]])

    if add_archivolt:
        r_mid = r_arch + 0.19
        av_pts = [Vector((cx + r_mid * math.cos(math.pi * k / 12), y_front - 0.04, z_spring + r_mid * math.sin(math.pi * k / 12))) for k in range(13)]
        add_swept_profile_bm(bm_orn, av_pts, [(-0.08, -0.20), (0.06, -0.20), (0.06, 0.20), (-0.08, 0.20)], up_hint=Vector((0, -1, 0)), cap_ends=False)
        add_aabb_bm(bm_wall, cx - 0.26, cx + 0.26, y_front - 0.17, y_front + 0.05, z_spring + r_arch - 0.04, z_spring + r_arch + 0.54)


def add_sandstone_die_pier_bm(bm_stone, bm_granite, x: float, y: float, z_base: float, z_top: float, w: float = 1.06, d: float = 1.06):
    """Monumental sculpted Bethesda Terrace sandstone pedestal pier (crisp 2-tier die + overhanging cornice!)."""
    hw, hd = w * 0.5, d * 0.5
    if z_base < 0.35:
        add_aabb_bm(bm_granite, x - hw - 0.08, x + hw + 0.08, y - hd - 0.08, y + hd + 0.08, 0.0, z_base + 0.24)
        z_shaft0 = z_base + 0.22
    else:
        z_shaft0 = z_base
    z_cap0 = z_top - 0.22
    add_aabb_bm(bm_stone, x - hw, x + hw, y - hd, y + hd, z_shaft0, z_cap0)
    add_aabb_bm(bm_stone, x - hw - 0.13, x + hw + 0.13, y - hd - 0.13, y + hd + 0.13, z_cap0, z_top)


# ---------------------------------------------------------------------------
# HERO LANDMARK 1: BETHESDA TERRACE (X = 0, Y = 0, facing -Y)
# ---------------------------------------------------------------------------

def build_bethesda_terrace(mats):
    bm_stone = bmesh.new()     # Crisp architectural sandstone masonry walls/arches/cornices (65 deg)
    bm_stone_orn = bmesh.new() # Welded smooth turned sandstone ornament (95 deg -> smooth curves, sharp cap rims!)
    bm_gran = bmesh.new()
    bm_minton = bmesh.new()
    bm_iron = bmesh.new()
    bm_glow = bmesh.new()

    Z_PLAZA = 0.16
    Z_MID = 2.80
    Z_UPPER = 5.60

    # 1. Grounded Stepped Granite Lower Esplanade & Axial Fountain Promenade
    add_beveled_block_bm(bm_gran, -22.2, 22.2, -9.6, 9.2, 0.0, Z_PLAZA, bev=0.05)
    add_aabb_bm(bm_gran, -7.4, 7.4, -17.2, -9.5, 0.0, Z_PLAZA - 0.02)
    for sx in (-1.0, 1.0):
        add_aabb_bm(bm_gran, sx * 7.15, sx * 7.65, -17.2, -9.4, 0.0, Z_PLAZA + 0.06)

    # 2. Central Romanesque Arcade Gallery with 5 Vaulted Arches (X in [-11.25..+11.25])
    Y_ARC_F = -0.80
    Y_ARC_FI = 0.90
    Y_ARC_BI = 6.70
    Y_ARC_B = 8.40

    pier_xs = [-10.75, -6.55, -2.35, 2.35, 6.55, 10.75]
    arch_specs = [
        (-8.65, 2.10, 1.65),
        (-4.45, 2.10, 1.65),
        ( 0.00, 2.35, 1.90),
        ( 4.45, 2.10, 1.65),
        ( 8.65, 2.10, 1.65),
    ]
    Z_SPRING = 3.15

    # Front & Rear Rusticated Pier Colonnades + Coupled Front Romanesque Colonnettes
    for px in pier_xs:
        for (y0, y1, face_sign) in ((Y_ARC_F, Y_ARC_FI, -1.0), (Y_ARC_BI, Y_ARC_B, 1.0)):
            add_aabb_bm(bm_gran, px - 0.56, px + 0.56, y0 - 0.10, y1 + 0.10, Z_PLAZA, 0.68)
            add_aabb_bm(bm_stone, px - 0.46, px + 0.46, y0, y1, 0.68, 2.94)
            if face_sign < 0:
                add_aabb_bm(bm_stone, px - 0.51, px + 0.51, y0 - 0.04, y1 + 0.04, 1.48, 2.12)
                # Coupled Engaged Romanesque Colonnettes on the monumental front arcade piers
                y_col = y0 - 0.12
                for col_dx in (-0.28, 0.28):
                    col_prof = [(0.19, 0.66), (0.132, 0.90), (0.132, 2.68), (0.215, 2.94)]
                    add_lathe_bm(bm_stone_orn, px + col_dx, y_col, col_prof, segments=8, cap_bottom=False, cap_top=False)
            add_aabb_bm(bm_stone, px - 0.64, px + 0.64, y0 - 0.20, y1 + 0.20, 2.94, Z_SPRING + 0.04)

    for idx, (ax, half_bay, r_arch) in enumerate(arch_specs):
        # All 5 hero front Romanesque arches strictly 24 segments!
        add_roman_arch_bay_bm(bm_stone, bm_stone_orn, ax, Y_ARC_F, Y_ARC_FI, half_bay, Z_SPRING, r_arch, 5.22, arch_segs=24, add_archivolt=True)
        add_roman_arch_bay_bm(bm_stone, bm_stone_orn, ax, Y_ARC_BI, Y_ARC_B, half_bay, Z_SPRING, r_arch, 5.22, arch_segs=10, add_archivolt=False)

        v_segs = 12
        r_vault = r_arch + 0.05
        ring_f = []
        ring_b = []
        for k in range(v_segs + 1):
            th = math.pi * (k / v_segs)
            vx = ax + r_vault * math.cos(th)
            vz = Z_SPRING + r_vault * math.sin(th)
            ring_f.append(bm_minton.verts.new((vx, Y_ARC_FI + 0.02, vz)))
            ring_b.append(bm_minton.verts.new((vx, Y_ARC_BI - 0.02, vz)))
        for k in range(v_segs):
            _safe_face(bm_minton, [ring_f[k], ring_b[k], ring_b[k + 1], ring_f[k + 1]])

        rib_pts = [Vector((ax + (r_arch - 0.03) * math.cos(math.pi * k / 8), 3.80, Z_SPRING + (r_arch - 0.03) * math.sin(math.pi * k / 8))) for k in range(9)]
        add_swept_profile_bm(bm_stone_orn, rib_pts, [(-0.18, -0.09), (0.18, -0.09), (0.14, 0.10), (-0.14, 0.10)], up_hint=Vector((0, 1, 0)), cap_ends=False)

        if idx < len(arch_specs) - 1:
            px_div = pier_xs[idx + 1]
            add_filigree_ring_tri_bm(
                bm_stone_orn,
                Vector((px_div, Y_ARC_F - 0.06, 4.72)),
                Vector((1, 0, 0)),
                Vector((0, 0, 1)),
                Vector((0, -1, 0)),
                radius=0.31,
                bar_radial=0.11,
                bar_depth=0.10,
                segs=8,
            )
            add_aabb_bm(bm_stone, px_div - 0.36, px_div + 0.36, Y_ARC_FI, Y_ARC_BI, Z_SPRING - 0.08, 5.24)
            add_aabb_bm(bm_stone, px_div - 0.36, px_div + 0.36, 3.44, 4.16, Z_PLAZA, Z_SPRING)

    for sx in (-1.0, 1.0):
        add_aabb_bm(bm_stone, sx * 10.55, sx * 11.45, Y_ARC_FI, Y_ARC_BI, Z_PLAZA, 5.26)

    for x_ch in (-4.45, 0.0, 4.45):
        y_ch = 3.80
        z_ceil = Z_SPRING + (1.90 if x_ch == 0.0 else 1.65)
        add_beam_bm(bm_iron, Vector((x_ch, y_ch, z_ceil)), Vector((x_ch, y_ch, z_ceil - 0.85)), 0.04, 0.04)
        g_prof = [(max(0.01, 0.22 * math.cos(-1.3 + 2.6 * k / 3.0)), z_ceil - 1.10 + 0.22 * math.sin(-1.3 + 2.6 * k / 3.0)) for k in range(4)]
        add_lathe_bm(bm_glow, x_ch, y_ch, g_prof, segments=8)

    # 3. Flanking Carved Sandstone Pavilion Bastions with Blind Romanesque Niches
    for sx in (-1.0, 1.0):
        xa, xb = min(sx * 11.25, sx * 15.20), max(sx * 11.25, sx * 15.20)
        add_aabb_bm(bm_gran, xa - 0.08, xb + 0.08, Y_ARC_F - 0.12, Y_ARC_B + 0.12, Z_PLAZA, 0.68)
        add_aabb_bm(bm_stone, xa, xb, Y_ARC_F + 0.45, Y_ARC_B, 0.68, 5.24)
        cx_niche = sx * 13.22
        add_roman_arch_bay_bm(bm_stone, bm_stone_orn, cx_niche, Y_ARC_F, Y_ARC_F + 0.52, 1.95, 3.15, 1.25, 5.22, arch_segs=10, add_archivolt=True)
        for ndx in (-1.45, 1.45):
            add_aabb_bm(bm_stone, cx_niche + ndx - 0.26, cx_niche + ndx + 0.26, Y_ARC_F - 0.10, Y_ARC_F + 0.52, 0.68, 3.18)
        add_aabb_bm(bm_gran, cx_niche - 1.25, cx_niche + 1.25, Y_ARC_F - 0.08, Y_ARC_F + 0.48, 0.68, 1.12)
        add_filigree_ring_tri_bm(
            bm_stone_orn,
            Vector((cx_niche, Y_ARC_F + 0.40, 3.10)),
            Vector((1, 0, 0)),
            Vector((0, 0, 1)),
            Vector((0, -1, 0)),
            radius=0.55,
            bar_radial=0.11,
            bar_depth=0.12,
            segs=8,
        )

    # 4. Upper Terrace Deck, Entablature, Corbel Table & Projecting Central Overlook Balcony
    add_aabb_bm(bm_stone, -21.1, 21.1, Y_ARC_F - 0.12, Y_ARC_B + 0.12, 5.18, 5.38)
    add_aabb_bm(bm_stone, -21.3, 21.3, Y_ARC_F - 0.34, Y_ARC_B + 0.30, 5.37, Z_UPPER)
    add_aabb_bm(bm_gran, -21.0, 21.0, Y_ARC_F - 0.22, Y_ARC_B + 0.20, Z_UPPER - 0.05, Z_UPPER + 0.02)

    for k in range(13):
        xc = -19.2 + 38.4 * (k / 12.0)
        add_aabb_bm(bm_stone, xc - 0.15, xc + 0.15, Y_ARC_F - 0.32, Y_ARC_F - 0.02, 5.02, 5.39)

    Y_BALC = -2.05
    add_aabb_bm(bm_stone, -4.55, 4.55, Y_BALC, Y_ARC_F + 0.10, 5.22, Z_UPPER)
    add_aabb_bm(bm_gran, -4.40, 4.40, Y_BALC + 0.10, Y_ARC_F + 0.10, Z_UPPER - 0.05, Z_UPPER + 0.02)
    for xc in (-4.00, -2.00, 0.0, 2.00, 4.00):
        add_aabb_bm(bm_stone, xc - 0.20, xc + 0.20, Y_BALC + 0.12, Y_ARC_F + 0.04, 4.78, 5.26)

    # Upper Terrace Carved Sandstone Balustrade Runs (Front Overlook + Wings) + Authentic Solid Molded South Roadway Parapet
    add_balustrade_run_bm(bm_stone, bm_stone_orn, Vector((-3.85, Y_BALC + 0.22, Z_UPPER)), Vector((3.85, Y_BALC + 0.22, Z_UPPER)), height=1.22, spacing=0.78)
    for sx in (-1.0, 1.0):
        add_balustrade_run_bm(bm_stone, bm_stone_orn, Vector((sx * 4.30, Y_BALC + 0.65, Z_UPPER)), Vector((sx * 4.30, Y_ARC_F - 0.10, Z_UPPER)), height=1.22, spacing=0.78)
        add_balustrade_run_bm(bm_stone, bm_stone_orn, Vector((sx * 4.75, Y_ARC_F + 0.05, Z_UPPER)), Vector((sx * 14.65, Y_ARC_F + 0.05, Z_UPPER)), height=1.22, spacing=0.86)
        # Authentic carved solid sandstone south parapet wall along 72nd St Terrace Drive (with coping!)
        x_s0, x_s1 = min(sx * 5.80, sx * 20.50), max(sx * 5.80, sx * 20.50)
        add_aabb_bm(bm_stone, x_s0, x_s1, Y_ARC_B - 0.25, Y_ARC_B + 0.18, Z_UPPER, Z_UPPER + 1.06)
        add_aabb_bm(bm_stone, x_s0 - 0.06, x_s1 + 0.06, Y_ARC_B - 0.30, Y_ARC_B + 0.24, Z_UPPER + 1.05, Z_UPPER + 1.24)
        add_aabb_bm(bm_stone, sx * 20.75 - 0.20, sx * 20.75 + 0.20, 1.25, Y_ARC_B - 0.20, Z_UPPER, Z_UPPER + 1.06)
        add_aabb_bm(bm_stone, sx * 20.75 - 0.25, sx * 20.75 + 0.25, 1.20, Y_ARC_B - 0.15, Z_UPPER + 1.05, Z_UPPER + 1.24)

    for (px, py, u_segs) in (
        (-4.30, Y_BALC + 0.22, 24), (4.30, Y_BALC + 0.22, 24),
        (-11.00, Y_ARC_F + 0.05, 14), (11.00, Y_ARC_F + 0.05, 14),
        (-20.75, Y_ARC_B - 0.05, 10), (20.75, Y_ARC_B - 0.05, 10),
        (-5.50, Y_ARC_B - 0.05, 10), (5.50, Y_ARC_B - 0.05, 10),
    ):
        add_sandstone_die_pier_bm(bm_stone, bm_gran, px, py, Z_UPPER, Z_UPPER + 1.44, w=1.08, d=1.08)
        add_classical_urn_bm(bm_stone_orn, bm_stone, px, py, Z_UPPER + 1.43, scale=1.02, segs=u_segs)

    for (px, py) in ((-15.05, 0.72), (15.05, 0.72), (-20.75, 0.72), (20.75, 0.72)):
        add_sandstone_die_pier_bm(bm_stone, bm_gran, px, py, Z_UPPER, Z_UPPER + 1.46, w=1.12, d=1.12)
        add_victorian_lamp_bm(bm_iron, bm_glow, px, py, Z_UPPER + 1.45, height=1.85, segs=8)

    # 5. GRAND DOUBLE SWEEPING SANDSTONE STAIRCASES (Symmetrical East & West!)
    for sx in (-1.0, 1.0):
        xa, xb = min(sx * 15.10, sx * 21.05), max(sx * 15.10, sx * 21.05)
        add_aabb_bm(bm_gran, xa - 0.08, xb + 0.08, 0.72, Y_ARC_B + 0.12, Z_PLAZA, 0.68)
        add_aabb_bm(bm_stone, xa, xb, 0.80, Y_ARC_B, 0.68, 5.24)
        x_ext = sx * 21.05
        for yp in (1.5, 7.7):
            add_aabb_bm(bm_stone, x_ext - 0.18, x_ext + 0.18, yp - 0.42, yp + 0.42, 0.68, 5.22)

        # Upper Sweeping Flight (7 grand carved granite steps)
        xs0, xs1 = min(sx * 15.40, sx * 20.40), max(sx * 15.40, sx * 20.40)
        y_up0, y_up1 = 0.80, -4.80
        add_sloped_wall_bm(bm_stone, Vector(((xs0 + xs1) * 0.5, y_up0, 0.0)), Vector(((xs0 + xs1) * 0.5, y_up1, 0.0)), xs1 - xs0, Z_PLAZA, Z_UPPER - 0.08, Z_MID - 0.08)
        n_up = 7
        dy_up = (y_up1 - y_up0) / n_up
        dz_up = (Z_MID - Z_UPPER) / n_up
        for k in range(n_up):
            ya = y_up0 + k * dy_up
            yb = ya + dy_up
            zt = Z_UPPER + (k + 1) * dz_up
            add_aabb_bm(bm_gran, xs0 - 0.02, xs1 + 0.02, min(ya, yb) - 0.04, max(ya, yb) + 0.02, zt - 0.40, zt)

        for x_ck in (sx * 15.05, sx * 20.75):
            add_sloped_wall_bm(bm_stone, Vector((x_ck, y_up0, 0.0)), Vector((x_ck, y_up1, 0.0)), 0.68, Z_PLAZA, Z_UPPER + 0.05, Z_MID + 0.05)
            add_balustrade_run_bm(bm_stone, bm_stone_orn, Vector((x_ck, y_up0 - 0.35, Z_UPPER - 0.12)), Vector((x_ck, y_up1 + 0.35, Z_MID + 0.12)), height=1.18, spacing=0.86)

        # Grand Mid-Level Corner Belvedere Landing (Z = 2.80m)
        xl0, xl1 = min(sx * 15.10, sx * 21.05), max(sx * 15.10, sx * 21.05)
        add_aabb_bm(bm_gran, xl0 - 0.10, xl1 + 0.10, -9.02, -4.70, Z_PLAZA, 0.65)
        add_aabb_bm(bm_stone, xl0, xl1, -8.90, -4.78, 0.64, Z_MID - 0.12)
        add_aabb_bm(bm_stone, xl0 - 0.18, xl1 + 0.18, -9.08, -4.65, Z_MID - 0.24, Z_MID)
        add_aabb_bm(bm_gran, xl0 - 0.04, xl1 + 0.04, -8.92, -4.78, Z_MID - 0.05, Z_MID + 0.02)

        add_balustrade_run_bm(bm_stone, bm_stone_orn, Vector((sx * 20.75, -5.15, Z_MID)), Vector((sx * 20.75, -8.40, Z_MID)), height=1.18, spacing=0.86)
        add_balustrade_run_bm(bm_stone, bm_stone_orn, Vector((sx * 20.30, -8.65, Z_MID)), Vector((sx * 15.60, -8.65, Z_MID)), height=1.18, spacing=0.86)

        for (px_m, py_m, has_urn) in (
            (sx * 20.75, -4.85, True),
            (sx * 20.75, -8.65, True),
            (sx * 15.15, -4.85, True),
            (sx * 15.15, -8.65, False),
        ):
            add_sandstone_die_pier_bm(bm_stone, bm_gran, px_m, py_m, Z_MID, Z_MID + 1.38, w=1.08, d=1.08)
            if has_urn:
                add_classical_urn_bm(bm_stone_orn, bm_stone, px_m, py_m, Z_MID + 1.37, scale=0.96, segs=12)
            else:
                add_victorian_lamp_bm(bm_iron, bm_glow, px_m, py_m, Z_MID + 1.37, height=1.78, segs=8)

        # Lower Sweeping Flight (Turning 90 deg INWARD toward Center Axis X=0, 7 grand steps)
        x_lo0 = sx * 15.10
        x_lo1 = sx * 10.35
        add_sloped_wall_bm(bm_stone, Vector((x_lo0, -6.70, 0.0)), Vector((x_lo1, -6.70, 0.0)), 3.56, Z_PLAZA, Z_MID - 0.08, Z_PLAZA + 0.04)
        n_lo = 7
        dx_lo = (x_lo1 - x_lo0) / n_lo
        dz_lo = (Z_PLAZA - Z_MID) / n_lo
        for k in range(n_lo):
            xa_s = x_lo0 + k * dx_lo
            xb_s = xa_s + dx_lo
            zt = Z_MID + (k + 1) * dz_lo
            pad_in = -0.035 * sx
            add_aabb_bm(bm_gran, min(xa_s, xb_s + pad_in), max(xa_s, xb_s + pad_in), -8.50, -4.90, max(Z_PLAZA, zt - 0.40), max(Z_PLAZA + 0.03, zt))

        for y_ck in (-4.85, -8.65):
            add_sloped_wall_bm(bm_stone, Vector((x_lo0, y_ck, 0.0)), Vector((x_lo1, y_ck, 0.0)), 0.68, Z_PLAZA, Z_MID + 0.05, Z_PLAZA + 0.16)
            add_balustrade_run_bm(bm_stone, bm_stone_orn, Vector((x_lo0 - sx * 0.40, y_ck, Z_MID - 0.12)), Vector((x_lo1 + sx * 0.35, y_ck, Z_PLAZA + 0.16)), height=1.18, spacing=0.84)

        for (py_end, use_lamp) in ((-8.65, False), (-4.85, True)):
            add_sandstone_die_pier_bm(bm_stone, bm_gran, sx * 10.05, py_end, Z_PLAZA, Z_PLAZA + 1.56, w=1.14, d=1.14)
            if use_lamp:
                add_victorian_lamp_bm(bm_iron, bm_glow, sx * 10.05, py_end, Z_PLAZA + 1.55, height=2.05, segs=8)
            else:
                add_classical_urn_bm(bm_stone_orn, bm_stone, sx * 10.05, py_end, Z_PLAZA + 1.55, scale=1.08, segs=24)

    # Crisp masonry walls (65 deg) + welded smooth turned ornament (96 deg -> welds 4-sided balusters cleanly, sharpens acute rims!)
    finalize_bm(bm_stone, "BethesdaTerrace_SandstoneWalls", mats["sandstone"], uv_scale=0.14, smooth_angle_deg=65.0, uv_mode="seamless_arch")
    finalize_bm(bm_stone_orn, "BethesdaTerrace_SandstoneOrnament", mats["sandstone"], uv_scale=0.16, smooth_angle_deg=96.0, uv_mode="continuous")
    finalize_bm(bm_gran, "BethesdaTerrace_GranitePlaza", mats["granite"], uv_scale=0.14, smooth_angle_deg=65.0, uv_mode="seamless_arch")
    finalize_bm(bm_minton, "BethesdaTerrace_MintonVaults", mats["minton"], uv_scale=0.22, smooth_angle_deg=180.0, uv_mode="continuous")
    finalize_bm(bm_iron, "BethesdaTerrace_LampStandards", mats["iron"], uv_scale=0.25, smooth_angle_deg=180.0, uv_mode="continuous")
    finalize_bm(bm_glow, "BethesdaTerrace_LanternGlow", mats["glow"], uv_scale=0.25, smooth_angle_deg=180.0, uv_mode="continuous")


# ---------------------------------------------------------------------------
# HERO LANDMARK 2: BETHESDA FOUNTAIN — "ANGEL OF THE WATERS"
#                  (X = 0.0m, Y = -24.0m, 14m Basin 32 segs, Z = 0.00..8.00m)
# ---------------------------------------------------------------------------

def add_bronze_cherub_bm(bm, cx: float, cy: float, z0: float, angle_rad: float):
    """Sculpted classical bronze Cherub (Temperance, Purity, Health, Peace) supporting Bethesda's upper tazza."""
    rad = Vector((math.cos(angle_rad), math.sin(angle_rad), 0.0))
    tan = Vector((-math.sin(angle_rad), math.cos(angle_rad), 0.0))
    up = Vector((0.0, 0.0, 1.0))

    def _pt(dr, dt, dz):
        return Vector((cx, cy, z0)) + rad * dr + tan * dt + up * dz

    add_lathe_bm(bm, cx, cy, [(0.25, z0), (0.23, z0 + 0.14)], segments=8, cap_bottom=False, cap_top=True)

    body_slices = [
        (0.12, 0.00, 0.21, 0.23),
        (0.38, 0.03, 0.17, 0.19),
        (0.68, 0.02, 0.15, 0.17),
        (0.88, 0.00, 0.085, 0.095),
        (1.06, 0.03, 0.145, 0.135),
        (1.20, 0.00, 0.030, 0.030),
    ]
    n_seg = 7
    rings = []
    for (zr, dro, rr, rt) in body_slices:
        ring = []
        for s in range(n_seg):
            th = (2.0 * math.pi * s) / n_seg
            ring.append(_pt(dro + rr * math.cos(th), rt * math.sin(th), zr))
        rings.append(ring)
    add_organic_loft_bm(bm, rings, cap_bottom=False, cap_top=True)

    for side in (-1.0, 1.0):
        arm_pts = [_pt(0.02, side * 0.15, 0.76), _pt(0.12, side * 0.24, 0.94), _pt(0.07, side * 0.20, 1.18)]
        add_tube_curve_bm(bm, arm_pts, [0.056, 0.046, 0.040], segs=5)


def add_sculpted_angel_wing_bm(bm, origin: Vector, side_x: float):
    """
    Museum-Grade Emma Stebbins Neoclassical Cast-Bronze Angel Wing!
    Single unified sculptural feathered avian bronze wing shell (N_U=20 x N_V=5)
    with sweeping swan-arch leading edge, graceful 2-tier raised sculpted covert
    plumage mantle, softly scalloped feathered trailing contour, and sleek soaring
    pointed primary wingtip peaking at exact Z = 8.00m (ZERO glued-on sawteeth!).
    """
    N_U = 20
    N_V = 5

    def eval_leading_edge(u: float) -> Vector:
        # Majestic classical avian arch: sweeps steeply up from shoulder blade to proud wrist crest,
        # arching gracefully outward to sleek soaring outer wingtip at exact Z = 8.00m!
        dx = side_x * (0.14 + 1.42 * (u ** 0.94))
        dy = 0.14 + 0.78 * (u ** 1.06) + 0.10 * math.sin(math.pi * u)
        dz = 1.70 + 1.22 * math.sin(math.pi * (0.58 * u + 0.04)) - 0.10 * (max(0.0, u - 0.68) ** 1.7)
        pt = origin + Vector((dx, dy, dz))
        pt.z = min(8.00, pt.z)
        return pt

    def eval_trailing_edge(u: float) -> Vector:
        # Authentic classical swan/angel wing trailing sweep: full rounded inner secondary lobe,
        # subtle sculpted feather-tier scalloping along trailing margin, tapering smoothly to a sleek pointed tip!
        le = eval_leading_edge(u)
        lobe = 0.22 + 0.74 * math.sin(math.pi * (u ** 0.72)) * (1.0 - 0.18 * u)
        # Gentle subtle scalloped bronze feather-plume wave (smooth, continuous — zero jagged teeth!)
        scallop = 0.045 * (math.sin(5.5 * math.pi * u) ** 2) * math.sin(math.pi * u)
        chord = max(0.045, lobe + scallop)
        sx = side_x * (0.12 + 0.36 * u)
        sy = 0.42 + 0.30 * u
        sz = -0.94 + 0.60 * (u ** 1.15)
        d = Vector((sx, sy, sz)).normalized()
        pt = le + d * chord
        pt.z = min(7.96, pt.z)
        return pt

    wing_n = Vector((-side_x * 0.42, -0.88, 0.22)).normalized()
    grid_front = []
    grid_back = []
    for iu in range(N_U + 1):
        u = iu / N_U
        le = eval_leading_edge(u)
        te = eval_trailing_edge(u)
        row_f = []
        row_b = []
        for iv in range(N_V + 1):
            v = iv / N_V
            p_mid = le.lerp(te, v)
            # Sweeping aerodynamic avian wing camber
            camber = 0.12 * math.sin(math.pi * v) * (1.0 - 0.35 * u)
            # Two raised sculptural cast-bronze feather tiers (upper covert shoulder + mid-wing feather ridge!)
            tier1 = 0.036 * math.exp(-((v - 0.28) / 0.12) ** 2) * (1.0 - 0.30 * u)
            tier2 = 0.022 * math.exp(-((v - 0.58) / 0.11) ** 2) * (0.9 - 0.25 * u)
            # Subtle sculpted feather-vane ribs catching golden-hour light across the bronze surface
            vane = 0.012 * math.sin(10.0 * math.pi * u) * (v ** 0.7) * (1.0 - 0.3 * u)
            thick = max(0.010, (0.095 * (1.0 - 0.60 * u)) * ((1.0 - v) ** 0.72))
            p_f = p_mid + wing_n * (camber + thick + tier1 + tier2 + vane)
            p_b = p_mid + wing_n * (camber - thick * 0.74 - tier1 * 0.45 + vane * 0.4)
            p_f.z = min(8.00, p_f.z)
            p_b.z = min(8.00, p_b.z)
            row_f.append(bm.verts.new(p_f))
            row_b.append(bm.verts.new(p_b))
        grid_front.append(row_f)
        grid_back.append(row_b)

    for iu in range(N_U):
        for iv in range(N_V):
            _safe_face(bm, [grid_front[iu][iv], grid_front[iu + 1][iv], grid_front[iu + 1][iv + 1], grid_front[iu][iv + 1]])
            _safe_face(bm, [grid_back[iu][iv + 1], grid_back[iu + 1][iv + 1], grid_back[iu + 1][iv], grid_back[iu][iv]])
        _safe_face(bm, [grid_back[iu][0], grid_back[iu + 1][0], grid_front[iu + 1][0], grid_front[iu][0]])
        _safe_face(bm, [grid_front[iu][N_V], grid_front[iu + 1][N_V], grid_back[iu + 1][N_V], grid_back[iu][N_V]])
    for iv in range(N_V):
        _safe_face(bm, [grid_back[0][iv], grid_front[0][iv], grid_front[0][iv + 1], grid_back[0][iv + 1]])
        _safe_face(bm, [grid_front[N_U][iv], grid_back[N_U][iv], grid_back[N_U][iv + 1], grid_front[N_U][iv + 1]])


def add_angel_of_the_waters_bm(bm, cx: float, cy: float, z_base: float = 5.12):
    """Museum-Grade Neoclassical Sculpted Bronze 'Angel of the Waters' Statue (Z=5.12..8.00m, facing -Y)."""
    origin = Vector((cx, cy, z_base))

    def P(dx, dy, dz):
        return Vector((cx + dx, cy + dy, z_base + dz))

    body_slices = [
        (0.00, 0.00,  0.16, 0.46, 0.56, 0.14, 10),
        (0.24, 0.00,  0.10, 0.39, 0.46, 0.12, 10),
        (0.50, 0.00,  0.03, 0.32, 0.36, 0.10, 10),
        (0.76, -0.02, -0.03, 0.27, 0.28, 0.09, 10),
        (1.06, 0.00,  0.00, 0.20, 0.19, 0.05,  8),
        (1.22, 0.00,  0.00, 0.22, 0.20, 0.06,  8),
        (1.46, 0.00, -0.02, 0.24, 0.19, 0.03,  6),
        (1.68, 0.00, -0.01, 0.33, 0.19, 0.02,  6),
        (1.82, 0.00,  0.00, 0.22, 0.14, 0.00,  0),
        (1.91, 0.00, -0.01, 0.088, 0.088, 0.0, 0),
        (2.04, 0.00, -0.03, 0.088, 0.095, 0.0, 0),
        (2.20, 0.00, -0.04, 0.145, 0.158, 0.0, 0),
        (2.35, 0.00, -0.01, 0.136, 0.148, 0.0, 0),
        (2.45, 0.00,  0.02, 0.035, 0.035, 0.0, 0),
    ]
    n_rad = 14
    body_rings = []
    for (dz, dxc, dyc, rx, ry, famp, nf) in body_slices:
        ring = []
        for s in range(n_rad):
            th = (2.0 * math.pi * s) / n_rad
            fold = 1.0 + (famp * math.sin(nf * th + dz * 1.6) if nf > 0 else 0.0)
            px = dxc + rx * fold * math.cos(th)
            py = dyc + ry * fold * math.sin(th)
            if 0.35 < dz < 0.82 and math.sin(th) < -0.55:
                py -= 0.055 * (1.0 - abs(dz - 0.58) / 0.25)
            if 2.13 < dz < 2.25 and math.sin(th) < -0.85:
                py -= 0.025
            ring.append(P(px, py, dz))
        body_rings.append(ring)
    add_organic_loft_bm(bm, body_rings, cap_bottom=True, cap_top=True)

    bun_rings = []
    for k in range(4):
        ang = -1.25 + 2.50 * (k / 3.0)
        rb = max(0.015, 0.095 * math.cos(ang))
        zb = 2.27 + 0.090 * math.sin(ang)
        bun_rings.append([P(rb * math.cos(2 * math.pi * s / 7), 0.145 + rb * math.sin(2 * math.pi * s / 7), zb) for s in range(7)])
    add_organic_loft_bm(bm, bun_rings, cap_bottom=True, cap_top=True)

    r_arm_pts = [P(-0.22, -0.01, 1.66), P(-0.34, -0.10, 1.54), P(-0.38, -0.28, 1.38), P(-0.35, -0.52, 1.26), P(-0.29, -0.78, 1.16)]
    add_tube_curve_bm(bm, r_arm_pts, [0.108, 0.086, 0.066, 0.052, 0.026], segs=6)

    l_arm_pts = [P(0.22, -0.01, 1.66), P(0.35, -0.06, 1.50), P(0.38, -0.20, 1.34), P(0.28, -0.34, 1.37), P(0.18, -0.40, 1.43)]
    add_tube_curve_bm(bm, l_arm_pts, [0.108, 0.084, 0.064, 0.050, 0.036], segs=6)

    lily_stem = [P(0.22, -0.37, 1.22), P(0.18, -0.42, 1.46), P(0.12, -0.50, 1.72), P(0.08, -0.56, 1.88)]
    add_tube_curve_bm(bm, lily_stem, [0.017, 0.017, 0.015, 0.013], segs=4)
    lily_top = P(0.08, -0.56, 1.88)
    for k in range(5):
        ang = (2.0 * math.pi * k) / 5.0
        dp = Vector((math.cos(ang) * 0.70, -0.45 + math.sin(ang) * 0.55, 0.72)).normalized()
        add_tube_curve_bm(bm, [lily_top, lily_top + dp * 0.14], [0.026, 0.008], segs=4)

    for sx in (-1.0, 1.0):
        add_sculpted_angel_wing_bm(bm, origin, side_x=sx)


def build_bethesda_fountain(mats):
    FX, FY = 0.0, -24.0
    SEGS = 32  # Exact requirement: 14m diameter, 32 segments!

    bm_gran = bmesh.new()
    bm_bronze = bmesh.new()
    bm_water = bmesh.new()

    # 1. Wide 14.0m-Diameter Stepped Circular Granite Basin (32 segments!)
    apron_prof = [(8.65, 0.00), (8.65, 0.14), (7.82, 0.15), (7.82, 0.28), (7.16, 0.29)]
    add_lathe_bm(bm_gran, FX, FY, apron_prof, segments=SEGS, cap_bottom=True, cap_top=False)

    basin_prof = [(7.18, 0.28), (6.96, 0.48), (6.96, 0.82), (7.16, 0.96), (7.06, 1.07), (6.52, 1.07), (6.46, 0.34), (0.00, 0.34)]
    add_lathe_bm(bm_gran, FX, FY, basin_prof, segments=SEGS, cap_bottom=False, cap_top=False)

    for k in range(8):
        ang = (2.0 * math.pi * k) / 8.0
        add_box_bm(bm_gran, Vector((FX + 7.12 * math.cos(ang), FY + 7.12 * math.sin(ang), 0.72)), Vector((0.64, 0.86, 0.86)), rot_z=ang)

    # 2. Submerged & Emerging Multi-Tiered Granite Center Plinth (Z=0.34..1.74m, 32 segs)
    gran_plinth_prof = [(3.48, 0.34), (3.12, 0.82), (2.22, 1.48), (2.44, 1.62), (2.38, 1.74), (0.00, 1.74)]
    add_lathe_bm(bm_gran, FX, FY, gran_plinth_prof, segments=SEGS, cap_bottom=False, cap_top=False)

    # 3. Tiered Cast-Bronze Pedestal, 4 Classical Cherubs & Grand Fluted Tazza Bowl (32 segs!)
    low_bronze_prof = [(1.64, 1.74), (1.18, 2.02), (0.86, 2.52), (1.24, 2.90)]
    add_lathe_bm(bm_bronze, FX, FY, low_bronze_prof, segments=SEGS, cap_bottom=False, cap_top=False, fluting_amp=0.045, fluting_n=16)

    for k in range(4):
        ang = math.pi * 0.25 + k * (math.pi * 0.5)
        add_bronze_cherub_bm(bm_bronze, FX + 1.48 * math.cos(ang), FY + 1.48 * math.sin(ang), 1.74, ang)

    for k in range(4):
        ang = k * (math.pi * 0.5)
        rv = Vector((math.cos(ang), math.sin(ang), 0.0))
        b_pts = [
            Vector((FX, FY, 1.82)) + rv * 1.50,
            Vector((FX, FY, 2.26)) + rv * 1.28,
            Vector((FX, FY, 2.68)) + rv * 1.74,
            Vector((FX, FY, 2.98)) + rv * 2.34,
        ]
        add_swept_profile_bm(bm_bronze, b_pts, [(-0.11, -0.08), (0.11, -0.08), (0.08, 0.08), (-0.08, 0.08)], cap_ends=True)

    # Grand Fluted Cast-Bronze Upper Tazza Bowl (R = 2.86m, 32 segs!)
    tazza_prof = [(1.18, 2.82), (2.05, 3.00), (2.88, 3.36), (2.72, 3.46), (2.54, 3.30), (2.15, 3.08), (0.00, 3.04)]
    add_lathe_bm(bm_bronze, FX, FY, tazza_prof, segments=SEGS, cap_bottom=False, cap_top=False, fluting_amp=0.028, fluting_n=16)

    for k in range(8):
        ang = (2.0 * math.pi * k) / 8.0
        add_box_bm(bm_bronze, Vector((FX + 2.86 * math.cos(ang), FY + 2.86 * math.sin(ang), 3.34)), Vector((0.20, 0.24, 0.16)), rot_z=ang)

    # Refined Classical Fluted Bronze Upper Baluster Pedestal & Sculpted Rock Plinth (24 segs!)
    up_bronze_prof = [(1.04, 3.04), (0.94, 3.34), (0.64, 3.86), (0.56, 4.30), (0.74, 4.54), (0.62, 4.86), (0.48, 5.12), (0.00, 5.14)]
    add_lathe_bm(bm_bronze, FX, FY, up_bronze_prof, segments=24, cap_bottom=False, cap_top=False, fluting_amp=0.05, fluting_n=12)

    for k in range(4):
        ang = math.pi * 0.25 + k * (math.pi * 0.5)
        rv = Vector((math.cos(ang), math.sin(ang), 0.0))
        s_pts = [
            Vector((FX, FY, 3.26)) + rv * 1.00,
            Vector((FX, FY, 3.60)) + rv * 0.84,
            Vector((FX, FY, 4.00)) + rv * 0.62,
            Vector((FX, FY, 4.54)) + rv * 0.76,
        ]
        add_tube_curve_bm(bm_bronze, s_pts, [0.090, 0.075, 0.065, 0.078], segs=5)

    # 4. CROWNING SCULPTED WINGED "ANGEL OF THE WATERS" (Exact Peak Z = 8.00m!)
    add_angel_of_the_waters_bm(bm_bronze, FX, FY, z_base=5.12)

    # 5. Shimmering Water Disks (Lower 14m Basin + Upper Tazza, 32 segs) & 16 Delicate Parabolic Water Streams!
    n_rings = 3
    w_rings = []
    center_v = bm_water.verts.new((FX, FY, 0.870))
    for ri in range(1, n_rings + 1):
        rad_r = 6.50 * (ri / n_rings)
        ring = []
        for s in range(SEGS):
            th = (2.0 * math.pi * s) / SEGS
            z_rip = 0.865 + 0.008 * math.sin(ri * 1.8)
            ring.append(bm_water.verts.new((FX + rad_r * math.cos(th), FY + rad_r * math.sin(th), z_rip)))
        w_rings.append(ring)
    for s in range(SEGS):
        sn = (s + 1) % SEGS
        _safe_face(bm_water, [center_v, w_rings[0][s], w_rings[0][sn]])
    for ri in range(n_rings - 1):
        r0, r1 = w_rings[ri], w_rings[ri + 1]
        for s in range(SEGS):
            sn = (s + 1) % SEGS
            _safe_face(bm_water, [r0[s], r1[s], r1[sn], r0[sn]])

    u_c = bm_water.verts.new((FX, FY, 3.29))
    u_ring = [bm_water.verts.new((FX + 2.66 * math.cos(2 * math.pi * s / SEGS), FY + 2.66 * math.sin(2 * math.pi * s / SEGS), 3.28)) for s in range(SEGS)]
    for s in range(SEGS):
        sn = (s + 1) % SEGS
        _safe_face(bm_water, [u_c, u_ring[s], u_ring[sn]])

    for k in range(16):
        ang = (2.0 * math.pi * k) / 16.0
        rv = Vector((math.cos(ang), math.sin(ang), 0.0))
        arc_pts = [Vector((FX, FY, 3.36 - 2.50 * ((step / 4.0) ** 1.85))) + rv * (2.84 + 0.64 * (step / 4.0)) for step in range(5)]
        rads = [0.017 + 0.017 * (step / 4.0) for step in range(5)]
        add_tube_curve_bm(bm_water, arc_pts, rads, segs=3, cap_start=False, cap_end=False)

    finalize_bm(bm_gran, "BethesdaFountain_GraniteBasin", mats["granite"], uv_scale=0.18, smooth_angle_deg=60.0, uv_mode="seamless_arch")
    finalize_bm(bm_bronze, "BethesdaFountain_AngelAndBronze", mats["bronze"], uv_scale=0.35, smooth_angle_deg=180.0, uv_mode="continuous")
    finalize_bm(
        bm_water,
        "BethesdaFountain_ShimmerWater",
        mats["water"],
        smooth_angle_deg=180.0,
        uv_mode="polar",
        polar_uv_center=(FX, FY),
        polar_uv_radius=6.55,
    )


# ---------------------------------------------------------------------------
# HERO LANDMARK 3: BOW BRIDGE (X = -55.0m, Y = -48.0m, 26m Cast-Iron Bow Arch)
# ---------------------------------------------------------------------------

def build_bow_bridge(mats):
    BX, BY = -55.0, -48.0
    SPAN = 26.0
    HALF_S = SPAN * 0.5
    HALF_W = 2.40

    bm_iron = bmesh.new()
    bm_gran = bmesh.new()
    bm_sand = bmesh.new()
    bm_wood = bmesh.new()
    bm_bronze = bmesh.new()
    bm_glow = bmesh.new()

    def z_arch(s: float) -> float:
        t = s / HALF_S
        return 3.12 - 2.34 * (t * t)

    def z_deck(s: float) -> float:
        t = s / HALF_S
        return 3.60 - 1.90 * (t * t)

    # 1. Sculpted Cast-Iron Arch Ribs, Molded Deck Cornices, Corbels & Pierced Spandrel Rings
    N_CURVE = 24  # >=24 segments on curved bow arch!
    s_vals = [-HALF_S + SPAN * (k / N_CURVE) for k in range(N_CURVE + 1)]

    ibeam_prof = [(-0.17, -0.14), (0.17, -0.14), (0.17, 0.14), (-0.17, 0.14)]
    cornice_prof = [(-0.14, -0.16), (0.14, -0.16), (0.25, 0.08), (-0.15, 0.11)]

    for sy in (-1.0, 1.0):
        arch_pts = [Vector((BX + s, BY + sy * 2.48, z_arch(s) + 0.10)) for s in s_vals]
        add_swept_profile_bm(bm_iron, arch_pts, ibeam_prof, up_hint=Vector((0, 0, 1)), cap_ends=True)

        deck_pts = [Vector((BX + s, BY + sy * 2.50, z_deck(s) - 0.06)) for s in s_vals]
        c_prof = [(sy * u, v) for (u, v) in cornice_prof] if sy > 0 else [(-u, v) for (u, v) in reversed(cornice_prof)]
        add_swept_profile_bm(bm_iron, deck_pts, c_prof, up_hint=Vector((0, 0, 1)), cap_ends=True)

        for k in range(9):
            sc = -11.2 + k * 2.8
            zd = z_deck(sc)
            add_aabb_bm(bm_iron, BX + sc - 0.05, BX + sc + 0.05, BY + sy * 2.36 - 0.16, BY + sy * 2.36 + 0.16, zd - 0.28, zd - 0.06)

        spandrel_s_list = [-11.8, -10.0, -8.3, -6.6, -4.9, 4.9, 6.6, 8.3, 10.0, 11.8]
        for ss in spandrel_s_list:
            za = z_arch(ss) + 0.22
            zd = z_deck(ss) - 0.20
            gap = zd - za
            if gap > 0.20:
                rad_sp = min(0.42, gap * 0.48)
                add_filigree_ring_tri_bm(
                    bm_iron,
                    Vector((BX + ss, BY + sy * 2.48, (za + zd) * 0.5)),
                    Vector((1, 0, 0)),
                    Vector((0, 0, 1)),
                    Vector((0, sy, 0)),
                    radius=rad_sp,
                    bar_radial=0.058,
                    bar_depth=0.09,
                    segs=6,
                )
        add_aabb_bm(bm_iron, BX - 0.52, BX + 0.52, BY + sy * 2.48 - 0.12, BY + sy * 2.48 + 0.12, z_arch(0.0) + 0.02, z_deck(0.0) + 0.04)

    add_swept_profile_bm(bm_iron, [Vector((BX + s, BY, z_arch(s) + 0.12)) for s in s_vals], [(-0.09, -0.14), (0.09, -0.14), (0.09, 0.12), (-0.09, 0.12)], cap_ends=False)
    for k in range(5):
        sc = -10.0 + k * 5.0
        add_beam_bm(bm_iron, Vector((BX + sc, BY - 2.48, z_arch(sc) + 0.14)), Vector((BX + sc, BY + 2.48, z_arch(sc) + 0.14)), 0.11, 0.14)

    # 2. ICONIC INTERLOCKING OVERLAPPING CIRCULAR FILIGREE CAST-IRON RAILINGS (Both Sides!)
    N_BAYS = 10
    BAY_LEN = SPAN / N_BAYS
    RAIL_H = 1.14
    handrail_prof = [(-0.075, -0.042), (0.075, -0.042), (0.068, 0.052), (-0.068, 0.052)]
    midrail_prof = [(-0.040, -0.028), (0.040, -0.028), (0.00, 0.036)]

    for sy in (-1.0, 1.0):
        yr = BY + sy * 2.46
        add_swept_profile_bm(bm_iron, [Vector((BX + s, yr, z_deck(s) + RAIL_H)) for s in s_vals], handrail_prof, cap_ends=True)
        add_swept_profile_bm(bm_iron, [Vector((BX + s, yr, z_deck(s) + 0.96)) for s in s_vals], midrail_prof, cap_ends=False)
        add_swept_profile_bm(bm_iron, [Vector((BX + s, yr, z_deck(s) + 0.16)) for s in s_vals], midrail_prof, cap_ends=False)

        for k in range(N_BAYS + 1):
            sp = -HALF_S + k * BAY_LEN
            zd = z_deck(sp)
            add_aabb_bm(bm_iron, BX + sp - 0.068, BX + sp + 0.068, yr - 0.068, yr + 0.068, zd, zd + RAIL_H + 0.03)

        # 10 Symmetrical Bays x 3 Authentic Overlapping Interlocking 3D Cast-Iron Circles + Victorian Diamond Rosettes!
        for b in range(N_BAYS):
            s0 = -HALF_S + b * BAY_LEN + 0.12
            s1 = -HALF_S + (b + 1) * BAY_LEN - 0.12
            n_circ = 3
            for ci in range(n_circ):
                t_c = (ci + 0.5) / n_circ
                sc = s0 + (s1 - s0) * t_c
                zc = z_deck(sc) + 0.56
                # Primary interlocking overlapping 3D cast-iron ring (R=0.45m -> D=0.90m on 0.78m centers -> crisp overlap!)
                add_filigree_ring_tri_bm(
                    bm_iron,
                    Vector((BX + sc, yr, zc)),
                    Vector((1, 0, 0)),
                    Vector((0, 0, 1)),
                    Vector((0, sy, 0)),
                    radius=0.45,
                    bar_radial=0.044,
                    bar_depth=0.048,
                    segs=10,
                )
                # Inner concentric Victorian rosette diamond hub
                add_filigree_ring_tri_bm(
                    bm_iron,
                    Vector((BX + sc, yr, zc)),
                    Vector((1, 0, 0)),
                    Vector((0, 0, 1)),
                    Vector((0, sy, 0)),
                    radius=0.14,
                    bar_radial=0.034,
                    bar_depth=0.038,
                    segs=4,
                )

    # 3. Cambered Weathered Timber Plank Walkway Deck (smooth 12-seg deck aligned cleanly with 24-seg bow arch!)
    s_deck = [-HALF_S + SPAN * (k / 12.0) for k in range(13)]
    deck_prof = [(-HALF_W, -0.09), (HALF_W, -0.09), (HALF_W, 0.00), (-HALF_W, 0.00)]
    add_swept_profile_bm(bm_wood, [Vector((BX + s, BY, z_deck(s))) for s in s_deck], deck_prof, up_hint=Vector((0, 0, 1)), cap_ends=True)
    for sy in (-1.0, 1.0):
        pts_wcurb = [Vector((BX + s, BY + sy * (HALF_W - 0.12), z_deck(s) + 0.03)) for s in s_deck]
        add_swept_profile_bm(bm_wood, pts_wcurb, [(-0.10, -0.04), (0.10, -0.04), (0.08, 0.05), (-0.08, 0.05)], cap_ends=True)

    # 4. 4 Rusticated Stone Abutment Piers, Classical Bronze Urns (24 segs!) & Flared Granite Approach Steps
    for sx in (-1.0, 1.0):
        xa0 = min(BX + sx * (HALF_S - 0.15), BX + sx * (HALF_S + 1.35))
        xa1 = max(BX + sx * (HALF_S - 0.15), BX + sx * (HALF_S + 1.35))

        add_beveled_block_bm(bm_gran, xa0 - 0.08, xa1 + 0.08, BY - 3.30, BY + 3.30, 0.0, 0.92, bev=0.05)
        add_aabb_bm(bm_sand, xa0, xa1, BY - 3.10, BY + 3.10, 0.88, 1.66)
        add_aabb_bm(bm_gran, xa0 - 0.04, xa1 + 0.04, BY - 2.48, BY + 2.48, 1.60, 1.72)

        px_p = BX + sx * (HALF_S + 0.68)
        for sy in (-1.0, 1.0):
            py_p = BY + sy * 2.66
            add_aabb_bm(bm_gran, px_p - 0.88, px_p + 0.88, py_p - 0.78, py_p + 0.78, 0.0, 0.96)
            add_aabb_bm(bm_sand, px_p - 0.74, px_p + 0.74, py_p - 0.64, py_p + 0.64, 0.94, 2.52)
            add_beveled_block_bm(bm_gran, px_p - 0.86, px_p + 0.86, py_p - 0.76, py_p + 0.76, 2.50, 2.70, bev=0.04)
            add_classical_urn_bm(bm_bronze, bm_gran, px_p, py_p, 2.69, scale=0.88, segs=24)

        n_app = 5
        s_start = HALF_S + 1.35
        s_end = HALF_S + 5.15
        ds = (s_end - s_start) / n_app
        for k in range(n_app):
            sa = BX + sx * (s_start + k * ds)
            sb = BX + sx * (s_start + (k + 1) * ds)
            zt = 1.70 * (1.0 - (k + 1) / n_app)
            hw_k = 2.40 + 0.82 * ((k + 1) / n_app)
            add_aabb_bm(bm_gran, min(sa, sb) - 0.02, max(sa, sb) + 0.02, BY - hw_k, BY + hw_k, 0.0, max(0.08, zt))
        for sy in (-1.0, 1.0):
            p_w0 = Vector((BX + sx * s_start, BY + sy * 2.78, 0.0))
            p_w1 = Vector((BX + sx * s_end, BY + sy * 3.56, 0.0))
            add_sloped_wall_bm(bm_sand, p_w0, p_w1, 0.64, 0.0, 2.52, 0.96)
            add_sloped_wall_bm(bm_gran, p_w0, p_w1, 0.76, 0.86, 2.62, 1.06)

        x_term = BX + sx * (s_end + 0.35)
        for sy in (-1.0, 1.0):
            y_term = BY + sy * 3.55
            add_aabb_bm(bm_gran, x_term - 0.50, x_term + 0.50, y_term - 0.50, y_term + 0.50, 0.0, 1.22)
            if sy < 0:
                add_victorian_lamp_bm(bm_iron, bm_glow, x_term, y_term, 1.21, height=2.20, segs=8)

    finalize_bm(bm_iron, "BowBridge_CastIronFiligree", mats["iron"], uv_scale=0.30, smooth_angle_deg=180.0, uv_mode="continuous")
    finalize_bm(bm_gran, "BowBridge_GraniteAbutments", mats["granite"], uv_scale=0.16, smooth_angle_deg=65.0, uv_mode="seamless_arch")
    finalize_bm(bm_sand, "BowBridge_SandstonePiers", mats["sandstone"], uv_scale=0.16, smooth_angle_deg=65.0, uv_mode="seamless_arch")
    finalize_bm(bm_wood, "BowBridge_TimberWalkway", mats["timber"], uv_scale=0.16, smooth_angle_deg=65.0, uv_mode="deck")
    finalize_bm(bm_bronze, "BowBridge_BronzeUrns", mats["bronze"], uv_scale=0.35, smooth_angle_deg=180.0, uv_mode="continuous")
    finalize_bm(bm_glow, "BowBridge_LanternGlow", mats["glow"], uv_scale=0.25, smooth_angle_deg=180.0, uv_mode="continuous")


# ---------------------------------------------------------------------------
# Close-Up Inspection Render Helper (Film-Reference QA)
# ---------------------------------------------------------------------------

def render_closeup_shot(out_png: str, target: Vector, cam_loc: Vector, lens: float = 42.0, res=(640, 480)):
    scene = bpy.context.scene
    cam_obj = scene.camera
    if cam_obj is None:
        return
    cam_obj.data.lens = lens
    cam_obj.location = cam_loc
    direction = target - cam_loc
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.render.resolution_x = res[0]
    scene.render.resolution_y = res[1]
    scene.render.filepath = out_png
    os.makedirs(os.path.dirname(out_png), exist_ok=True)
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------------------
# MAIN BUILD PIPELINE
# ---------------------------------------------------------------------------

def build_central_park_bethesda():
    clear_scene()

    # Film-Reference 8-Material PBR Palette (crisp 256px main PBR maps, strictly < 1.5 MB GLB!)
    mats = {
        "sandstone": make_pbr_material(
            "Bethesda_MustardSandstone",
            pattern="limestone",
            base_rgb=(0.76, 0.58, 0.33),
            accent_rgb=(0.48, 0.34, 0.18),
            roughness=0.66,
            metallic=0.03,
            tex_size=256,
            uv_scale=1.0,
        ),
        "granite": make_pbr_material(
            "CentralPark_CarvedGranite",
            pattern="granite",
            base_rgb=(0.56, 0.54, 0.52),
            accent_rgb=(0.28, 0.27, 0.26),
            roughness=0.62,
            metallic=0.05,
            tex_size=256,
            uv_scale=1.0,
        ),
        "bronze": make_pbr_material(
            "Angel_CastBronzePatina",
            pattern="copper_patina",
            base_rgb=(0.34, 0.35, 0.24),
            accent_rgb=(0.22, 0.44, 0.35),
            roughness=0.30,
            metallic=0.84,
            tex_size=256,
            uv_scale=1.0,
        ),
        "iron": make_pbr_material(
            "BowBridge_CastIron",
            pattern="dark_steel",
            base_rgb=(0.26, 0.23, 0.19),
            accent_rgb=(0.14, 0.12, 0.10),
            roughness=0.34,
            metallic=0.78,
            tex_size=256,
            uv_scale=1.0,
        ),
        "timber": make_pbr_material(
            "BowBridge_TimberPlanks",
            pattern="wood_stave",
            base_rgb=(0.46, 0.30, 0.18),
            accent_rgb=(0.22, 0.14, 0.08),
            roughness=0.74,
            metallic=0.02,
            tex_size=256,
            uv_scale=1.0,
        ),
        "water": make_fountain_water_material(
            "Bethesda_ShimmerWater",
            tex_size=96,
        ),
        "minton": make_minton_vault_material(
            "Bethesda_MintonVault",
            tex_size=128,
        ),
        "glow": make_pbr_material(
            "CentralPark_LanternGlow",
            pattern="gold_flame",
            base_rgb=(1.00, 0.90, 0.65),
            accent_rgb=(0.95, 0.78, 0.45),
            roughness=0.18,
            metallic=0.02,
            emissive_rgb=(1.00, 0.85, 0.54),
            emissive_strength=2.8,
            tex_size=32,
            uv_scale=1.0,
        ),
    }

    build_bethesda_terrace(mats)
    build_bethesda_fountain(mats)
    build_bow_bridge(mats)

    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    total_polys, total_verts, mesh_cnt = 0, 0, 0
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            mesh_cnt += 1
            total_polys += len(obj.data.polygons)
            total_verts += len(obj.data.vertices)
            print(f"  [MESH] {obj.name:36s} verts={len(obj.data.vertices):6d} polys={len(obj.data.polygons):6d}")
            for c in obj.bound_box:
                wc = obj.matrix_world @ Vector(c)
                min_v.x = min(min_v.x, wc.x)
                min_v.y = min(min_v.y, wc.y)
                min_v.z = min(min_v.z, wc.z)
                max_v.x = max(max_v.x, wc.x)
                max_v.y = max(max_v.y, wc.y)
                max_v.z = max(max_v.z, wc.z)
    print(
        f"[BETHESDA STATS] Meshes={mesh_cnt}, Verts={total_verts}, Polygons={total_polys}, "
        f"X=[{min_v.x:.2f}..{max_v.x:.2f}m], Y=[{min_v.y:.2f}..{max_v.y:.2f}m], Z=[{min_v.z:.2f}..{max_v.z:.2f}m]"
    )

    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)

    closeup_dir = os.environ.get("BETHESDA_CLOSEUP_DIR")
    if closeup_dir:
        render_closeup_shot(
            os.path.join(closeup_dir, "closeup_terrace.png"),
            target=Vector((0.0, -1.5, 3.6)),
            cam_loc=Vector((20.0, -24.5, 10.5)),
            lens=36.0,
        )
        render_closeup_shot(
            os.path.join(closeup_dir, "closeup_fountain.png"),
            target=Vector((0.0, -24.0, 3.8)),
            cam_loc=Vector((9.5, -35.5, 6.2)),
            lens=42.0,
        )
        render_closeup_shot(
            os.path.join(closeup_dir, "closeup_angel.png"),
            target=Vector((0.0, -24.0, 6.4)),
            cam_loc=Vector((2.8, -28.8, 6.9)),
            lens=48.0,
        )
        render_closeup_shot(
            os.path.join(closeup_dir, "closeup_bow_bridge.png"),
            target=Vector((-55.0, -48.0, 2.5)),
            cam_loc=Vector((-41.0, -66.5, 6.8)),
            lens=38.0,
        )


if __name__ == "__main__":
    build_central_park_bethesda()
