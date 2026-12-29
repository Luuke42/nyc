"""
Film-Reference 1:1 One Times Square & Broadway Jumbotron Tower + TKTS Red Steps
for Super Hero New York (Blender 5.3 Headless).

Coordinates (Blender Z-up, exported to Three.js Y-up):
  - Ground base: Z = 0.0 m
  - North: -Y, South: +Y, East: +X, West: -X
  - One Times Square tower footprint: trapezoidal wedge, 22m wide at South (Y=+19m),
    narrowing to 7m wide at North tip (Y=-19m), 38m deep (Y=-19..+19m), roof Z=111m.
  - 10 distinct multi-layered protruding curved & angled glowing LED Jumbotrons
    (Cyan, Magenta, Amber, Gold, Emerald) on dark structural steel truss scaffolds & catwalks.
  - Rooftop steel New Year's Eve flagpole (Z=111..126m) + multifaceted glowing crystal Ball.
  - At Y = -62m (north across the bowtie plaza): iconic glowing translucent Red Glass
    TKTS Steps (27 illuminated ruby glass amphitheater stairs rising 6m with sleek steel
    underside, recessed ticket pavilion, and glass/stainless guardrails).
"""

import json
import math
import os
import struct
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix, Euler
from _common import (
    clear_scene,
    make_pbr_material,
    _height_to_normal_rgba,
    add_beveled_box,
    add_cylinder,
    add_tapered_cylinder,
    add_extruded_polygon,
    join_by_material_or_export,
    _ensure_box_uv,
)

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\times_square_one.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\times_square_one.png"

# Exact One Times Square trapezoidal geometry constants
Y_NORTH = -19.0
Y_SOUTH = 19.0
DEPTH_Y = Y_SOUTH - Y_NORTH  # 38.0 m
HALF_W_NORTH = 3.5           # 7.0 m wide at north tip
HALF_W_SOUTH = 11.0          # 22.0 m wide at south face

# Side-wall slope angle: East/West walls flare outward by 7.5m over 38m length
SIDE_SLOPE_RAD = math.atan2(HALF_W_SOUTH - HALF_W_NORTH, DEPTH_Y)  # ~11.164 deg
COS_S = math.cos(SIDE_SLOPE_RAD)
SIN_S = math.sin(SIDE_SLOPE_RAD)

# Outward unit normals for angled East (+X) and West (-X) facades
NORM_EAST = Vector((COS_S, -SIN_S, 0.0))
TANG_EAST = Vector((SIN_S, COS_S, 0.0))
NORM_WEST = Vector((-COS_S, -SIN_S, 0.0))
TANG_WEST = Vector((-SIN_S, COS_S, 0.0))


def half_width_at_y(y: float) -> float:
    t = (y - Y_NORTH) / DEPTH_Y
    return HALF_W_NORTH + t * (HALF_W_SOUTH - HALF_W_NORTH)


def trap_poly(inset: float = 0.0, y0: float = Y_NORTH, y1: float = Y_SOUTH, chamfer_n: float = 0.55):
    """Return 2D CCW polygon for the chamfered trapezoidal One Times Square floorplan."""
    yn = y0 + inset
    ys = y1 - inset
    x_inset = inset / COS_S
    wn = max(0.8, half_width_at_y(yn) - x_inset)
    ws = max(1.2, half_width_at_y(ys) - x_inset)
    c = min(chamfer_n, wn * 0.25)
    if c > 0.05:
        wn_c = max(0.5, half_width_at_y(yn + c) - x_inset)
        return [
            (-wn + c, yn),
            (wn - c, yn),
            (wn_c, yn + c),
            (ws, ys),
            (-ws, ys),
            (-wn_c, yn + c),
        ]
    return [(-wn, yn), (wn, yn), (ws, ys), (-ws, ys)]


def _assign_seamfree_uv(obj, scale: float = 0.16):
    """Continuous seam-free UV mapping for smooth structural pipes/trusses (avoids glTF vertex splitting)."""
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_layer = me.uv_layers.active.data
    verts = me.vertices
    for poly in me.polygons:
        for li in poly.loop_indices:
            v = verts[me.loops[li].vertex_index].co
            uv_layer[li].uv = ((v.x + v.y) * scale, v.z * scale)


def create_mesh_obj(name: str, bm: bmesh.types.BMesh, mat, smooth: bool = False, uv_scale: float = 0.12, custom_uv: bool = False, seamfree_uv: bool = False):
    """Convert bmesh to scene object, apply material & UVs cleanly."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    if mat is not None:
        obj.data.materials.append(mat)
    if smooth:
        for p in obj.data.polygons:
            p.use_smooth = True
    if seamfree_uv:
        _assign_seamfree_uv(obj, uv_scale)
    elif not custom_uv:
        _ensure_box_uv(obj, uv_scale)
    obj.data.update()
    return obj


def bm_add_box(bm: bmesh.types.BMesh, center, size, rot_mat=None):
    """Add an oriented box directly into an existing bmesh for lean batching."""
    m = Matrix.Translation(Vector(center))
    if rot_mat is not None:
        m = m @ rot_mat.to_4x4()
    m = m @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    bmesh.ops.create_cube(bm, size=1.0, matrix=m)


def bm_add_strut(bm: bmesh.types.BMesh, p0, p1, radius: float, segs: int = 4, cap: bool = False):
    """Add a lean HSS structural steel truss/rail member between p0 and p1."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-4:
        return
    mid = (v0 + v1) * 0.5
    quat = Vector((0, 0, 1)).rotation_difference(diff.normalized())
    m = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
    bmesh.ops.create_cone(
        bm,
        cap_ends=cap,
        cap_tris=False,
        segments=segs,
        radius1=radius,
        radius2=radius,
        depth=length,
        matrix=m,
    )


def bm_add_swept_tube(bm: bmesh.types.BMesh, pts, radius: float, radial_segs: int = 4, closed: bool = False):
    """Sweep a single continuous smooth circular tube along a 3D polyline (ultra-lean verts!)."""
    n = len(pts)
    if n < 2:
        return
    rings = []
    for i, p in enumerate(pts):
        if closed:
            tan = (pts[(i + 1) % n] - pts[(i - 1) % n]).normalized()
        elif i == 0:
            tan = (pts[1] - pts[0]).normalized()
        elif i == n - 1:
            tan = (pts[-1] - pts[-2]).normalized()
        else:
            tan = (pts[i + 1] - pts[i - 1]).normalized()
        up = Vector((0.0, 0.0, 1.0))
        if abs(tan.dot(up)) > 0.94:
            up = Vector((1.0, 0.0, 0.0))
        side = tan.cross(up).normalized()
        binorm = side.cross(tan).normalized()
        ring = []
        for s in range(radial_segs):
            ang = (2.0 * math.pi * s) / radial_segs
            off = (side * math.cos(ang) + binorm * math.sin(ang)) * radius
            ring.append(bm.verts.new(p + off))
        rings.append(ring)

    count = n if closed else (n - 1)
    for i in range(count):
        r0 = rings[i]
        r1 = rings[(i + 1) % n]
        for s in range(radial_segs):
            sn = (s + 1) % radial_segs
            bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])


def _overwrite_packed_image(img_name: str, rgba: np.ndarray):
    """Update pixels of an existing packed Blender image cleanly in-memory (no disk writes)."""
    img = bpy.data.images.get(img_name)
    if img is None:
        return
    h, w, _ = rgba.shape
    if img.size[0] != w or img.size[1] != h:
        img.scale(w, h)
    img.pixels.foreach_set(np.clip(rgba, 0.0, 1.0).ravel())
    img.pack()


def _share_albedo_as_emission(mat, emi_img_name: str):
    """Wire Base Color image directly to Emission Color so glTF packs ONE PNG instead of two duplicates!"""
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    if not bsdf:
        return
    alb_tex = None
    emi_tex = None
    for n in nt.nodes:
        if n.type == "TEX_IMAGE" and n.image:
            if n.image.name.endswith("_alb"):
                alb_tex = n
            elif n.image.name == emi_img_name:
                emi_tex = n
    if alb_tex and emi_tex:
        em_in = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
        if em_in:
            for lk in list(em_in.links):
                nt.links.remove(lk)
            nt.links.new(alb_tex.outputs["Color"], em_in)
        nt.nodes.remove(emi_tex)
        img = bpy.data.images.get(emi_img_name)
        if img and img.users == 0:
            bpy.data.images.remove(img)


def _bake_clean_billboard_maps(mat, mat_name: str, theme: str, tex_size: int = 256):
    """
    Upgrade a make_pbr_material(..., pattern='illuminated_billboard') material with
    high-contrast cinematic Times Square LED graphic artwork & modular LED tile seams.
    Clean posterized LED levels + shared albedo/emission texture make every 256px billboard
    pack to ~20-35 KB while rendering razor-sharp & richly saturated under AgX / Three.js!
    """
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    grid_u = np.minimum((u * 8.0) % 1.0, 1.0 - ((u * 8.0) % 1.0))
    grid_v = np.minimum((v * 6.0) % 1.0, 1.0 - ((v * 6.0) % 1.0))
    seam = ((grid_u < 0.028) | (grid_v < 0.028)).astype(np.float32)
    scan = 0.92 + 0.08 * np.sin(v * S * 0.5 * math.pi)

    rgb = np.zeros((S, S, 3), dtype=np.float32)

    if theme == "cyan":
        bg = np.array([0.015, 0.045, 0.13], dtype=np.float32)
        c1 = np.array([0.02, 0.85, 1.00], dtype=np.float32)
        c2 = np.array([0.12, 0.42, 1.00], dtype=np.float32)
        c3 = np.array([0.75, 0.98, 1.00], dtype=np.float32)
        r_dist = np.sqrt((u - 0.52) ** 2 + (v - 0.55) ** 2)
        ring = np.exp(-((r_dist - 0.27) / 0.055) ** 2)
        inner_glow = np.exp(-(r_dist / 0.18) ** 2) * 0.75
        diag = np.clip(np.sin((u * 2.5 + v * 1.8) * math.pi * 2.0) * 0.5 + 0.5, 0.0, 1.0) ** 3
        ticker = ((v > 0.10) & (v < 0.22)).astype(np.float32)
        blocks = (((np.floor(u * 14.0) % 3) != 0) & (v > 0.13) & (v < 0.19)).astype(np.float32)
        top_bar = (v > 0.84).astype(np.float32)
        rgb = bg + c2 * diag[..., None] * 0.65 + c1 * (ring + inner_glow + top_bar * 0.55)[..., None] + c3 * (blocks * 0.9 + ring * 0.45)[..., None]
        rgb = rgb * (1.0 - 0.35 * ticker[..., None]) + c1 * (ticker * 0.28)[..., None]

    elif theme == "magenta":
        bg = np.array([0.08, 0.01, 0.11], dtype=np.float32)
        c1 = np.array([1.00, 0.05, 0.62], dtype=np.float32)
        c2 = np.array([0.62, 0.05, 1.00], dtype=np.float32)
        c3 = np.array([1.00, 0.65, 0.88], dtype=np.float32)
        beam1 = np.exp(-(((u - 0.25) - (v - 0.1) * 0.45) / 0.14) ** 2)
        beam2 = np.exp(-(((u - 0.75) + (v - 0.1) * 0.45) / 0.14) ** 2)
        wave = np.exp(-((v - (0.50 + 0.14 * np.sin(u * 4.0 * math.pi))) / 0.065) ** 2)
        banner = ((v > 0.74) & (v < 0.88) & (u > 0.08) & (u < 0.92)).astype(np.float32)
        text_bars = (banner * ((np.floor(u * 18.0) % 2) == 0)).astype(np.float32)
        rgb = bg + c2 * (beam1 + beam2)[..., None] * 0.58 + c1 * (wave * 1.05 + banner * 0.45)[..., None] + c3 * (text_bars * 0.85 + wave * 0.35)[..., None]

    elif theme == "amber":
        bg = np.array([0.10, 0.025, 0.01], dtype=np.float32)
        c1 = np.array([1.00, 0.38, 0.02], dtype=np.float32)
        c2 = np.array([0.92, 0.08, 0.02], dtype=np.float32)
        c3 = np.array([1.00, 0.82, 0.30], dtype=np.float32)
        band_id = np.floor(v * 5.0)
        chev = ((np.floor((u * 8.0 + np.abs((v * 5.0) % 1.0 - 0.5) * 2.0)) % 2) == 0).astype(np.float32)
        mid_band = ((v > 0.34) & (v < 0.68)).astype(np.float32)
        bot_band = ((v > 0.08) & (v < 0.24)).astype(np.float32)
        top_band = ((v > 0.78) & (v < 0.92)).astype(np.float32)
        pulse = 0.5 + 0.5 * np.cos(u * 6.0 * math.pi + band_id * 1.2)
        rgb = (
            bg
            + c2 * ((0.45 + 0.55 * pulse) * (1.0 - mid_band))[..., None]
            + c1 * (mid_band * (0.55 + 0.45 * chev) + top_band * 0.8)[..., None]
            + c3 * (bot_band * chev * 0.95 + mid_band * ((v > 0.47) & (v < 0.55)).astype(np.float32) * 0.85)[..., None]
        )

    elif theme == "gold":
        bg = np.array([0.05, 0.04, 0.09], dtype=np.float32)
        c1 = np.array([1.00, 0.76, 0.04], dtype=np.float32)
        c2 = np.array([0.95, 0.46, 0.04], dtype=np.float32)
        c3 = np.array([1.00, 0.95, 0.62], dtype=np.float32)
        ang = np.arctan2(v - 0.45, u - 0.5)
        rays = (0.5 + 0.5 * np.cos(ang * 14.0)) ** 2.5
        rad = np.sqrt((u - 0.5) ** 2 + (v - 0.45) ** 2)
        sun = np.exp(-(rad / 0.28) ** 2)
        border = ((u < 0.07) | (u > 0.93) | (v < 0.07) | (v > 0.93)).astype(np.float32)
        bulbs = (border * ((np.floor((u + v) * 28.0) % 2) == 0)).astype(np.float32)
        rgb = bg + c2 * (rays * 0.55)[..., None] + c1 * (sun * 0.9 + border * 0.5)[..., None] + c3 * (bulbs * 0.95 + sun * rays * 0.6)[..., None]

    else:  # emerald
        bg = np.array([0.01, 0.065, 0.055], dtype=np.float32)
        c1 = np.array([0.02, 0.95, 0.42], dtype=np.float32)
        c2 = np.array([0.02, 0.72, 0.85], dtype=np.float32)
        c3 = np.array([0.65, 1.00, 0.78], dtype=np.float32)
        col_i = np.floor(u * 12.0)
        bar_h = 0.28 + 0.52 * (0.5 + 0.5 * np.sin(col_i * 1.35 + 0.6))
        in_bar = ((v < bar_h) & (((u * 12.0) % 1.0) > 0.14) & (((u * 12.0) % 1.0) < 0.86)).astype(np.float32)
        seg_lit = (in_bar * (((v * 16.0) % 1.0) > 0.18)).astype(np.float32)
        horiz = np.exp(-((v - 0.82) / 0.045) ** 2)
        rgb = (
            bg
            + c2 * (horiz * 0.75 + (1.0 - v) * 0.18)[..., None]
            + c1 * (seg_lit * 0.92)[..., None]
            + c3 * (seg_lit * (v > bar_h - 0.09).astype(np.float32) * 0.9 + horiz * 0.35)[..., None]
        )

    # Crisp dark LED tile seams + clean 24-level LED quantization for tiny PNG compression
    rgb = np.clip(rgb, 0.0, 1.0) * scan[..., None] * (1.0 - 0.82 * seam[..., None])
    rgb = np.round(rgb * 24.0) / 24.0

    alb = np.ones((S, S, 4), dtype=np.float32)
    alb[..., :3] = rgb

    rgh = np.full((S, S, 4), 0.16, dtype=np.float32)
    rgh[..., :3] = np.clip(0.14 + 0.48 * seam, 0.10, 0.80)[..., None]
    rgh[..., 3] = 1.0

    height = (1.0 - seam) * 0.85
    nrm = _height_to_normal_rgba(height, strength=1.8)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)
    _share_albedo_as_emission(mat, f"{mat_name}_emi")


def _bake_clean_curtain_glass_maps(mat_name: str, tex_size: int = 256):
    """Sleek dark architectural Times Square glass curtain wall (noise-free, ultra-lean PNG)."""
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    cols, rows = 8.0, 8.0
    cu = (u * cols) % 1.0
    cv = (v * rows) % 1.0
    mullion = ((cu < 0.07) | (cu > 0.94) | (cv < 0.10) | (cv > 0.93)).astype(np.float32)
    spandrel = (cv < 0.24).astype(np.float32)

    cell_id = (np.floor(u * cols) * 19 + np.floor(v * rows) * 37).astype(np.int32)
    cell_r = ((cell_id * 1103515245 + 12345) & 0xFFFF) / 65535.0
    lit = ((cell_r > 0.82) & (mullion < 0.5) & (spandrel < 0.5)).astype(np.float32)
    grad = np.round((0.68 + 0.32 * (1.0 - cv)) * 12.0) / 12.0

    alb = np.ones((S, S, 4), dtype=np.float32)
    glass_rgb = np.array([0.07, 0.11, 0.17], dtype=np.float32)
    mull_rgb = np.array([0.14, 0.16, 0.20], dtype=np.float32)
    for c in range(3):
        gc = glass_rgb[c] * (0.78 + 0.32 * cell_r) * grad
        alb[..., c] = gc * (1.0 - mullion) * (1.0 - 0.35 * spandrel) + mull_rgb[c] * np.maximum(mullion, spandrel * 0.65)

    emi = np.ones((S, S, 4), dtype=np.float32)
    emi[..., 0] = lit * 0.92 * (0.6 + 0.4 * cell_r)
    emi[..., 1] = lit * 0.82 * (0.6 + 0.4 * cell_r)
    emi[..., 2] = lit * 0.68 * (0.6 + 0.4 * cell_r)

    rgh = np.full((S, S, 4), 0.10, dtype=np.float32)
    rgh[..., :3] = np.clip(0.08 + mullion * 0.34 + spandrel * 0.18, 0.06, 0.65)[..., None]
    rgh[..., 3] = 1.0

    height = mullion * 0.82 + spandrel * 0.42 + 0.10
    nrm = _height_to_normal_rgba(height, strength=2.0)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_emi", emi)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)


def _bake_clean_ruby_glass_maps(mat, mat_name: str, tex_size: int = 256):
    """Luminous architectural laminated ruby-red glass for the iconic TKTS Steps (noise-free!)."""
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    rib = np.round((0.5 + 0.5 * np.sin(u * 24.0 * math.pi)) * 16.0) / 16.0
    seam_u = (np.minimum((u * 6.0) % 1.0, 1.0 - ((u * 6.0) % 1.0)) < 0.025).astype(np.float32)
    seam_v = (np.minimum((v * 4.0) % 1.0, 1.0 - ((v * 4.0) % 1.0)) < 0.03).astype(np.float32)
    seam = np.maximum(seam_u, seam_v)

    alb = np.ones((S, S, 4), dtype=np.float32)
    alb[..., 0] = np.clip((0.90 + 0.09 * rib) * (1.0 - 0.35 * seam), 0.0, 1.0)
    alb[..., 1] = np.clip((0.022 + 0.015 * rib) * (1.0 - 0.4 * seam), 0.0, 1.0)
    alb[..., 2] = np.clip((0.040 + 0.022 * rib) * (1.0 - 0.4 * seam), 0.0, 1.0)

    rgh = np.full((S, S, 4), 0.09, dtype=np.float32)
    rgh[..., :3] = np.clip(0.08 + 0.18 * seam + 0.03 * (1.0 - rib), 0.05, 0.45)[..., None]
    rgh[..., 3] = 1.0

    height = (1.0 - seam) * 0.78 + rib * 0.12
    nrm = _height_to_normal_rgba(height, strength=1.8)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)
    _share_albedo_as_emission(mat, f"{mat_name}_emi")


def build_materials():
    """
    Create compact high-detail PBR materials keeping final GLB well under 1.5 MB!
    """
    mats = {}

    mats["limestone"] = make_pbr_material(
        "TS1_Limestone",
        pattern="limestone",
        base_rgb=(0.70, 0.66, 0.59),
        accent_rgb=(0.30, 0.28, 0.26),
        roughness=0.58,
        metallic=0.04,
        tex_size=128,
        uv_scale=1.0,
    )
    mats["granite"] = make_pbr_material(
        "TS1_DarkGranite",
        pattern="granite",
        base_rgb=(0.15, 0.16, 0.19),
        accent_rgb=(0.06, 0.07, 0.09),
        roughness=0.38,
        metallic=0.10,
        tex_size=128,
        uv_scale=1.0,
    )
    mats["curtain_glass"] = make_pbr_material(
        "TS1_CurtainGlass",
        pattern="curtain_glass",
        base_rgb=(0.07, 0.11, 0.17),
        accent_rgb=(0.14, 0.16, 0.20),
        roughness=0.11,
        metallic=0.28,
        emissive_rgb=(0.95, 0.85, 0.68),
        emissive_strength=0.35,
        tex_size=256,
        uv_scale=1.0,
    )
    _bake_clean_curtain_glass_maps("TS1_CurtainGlass", tex_size=256)

    mats["dark_steel"] = make_pbr_material(
        "TS1_DarkSteelTruss",
        pattern="dark_steel",
        base_rgb=(0.08, 0.09, 0.12),
        accent_rgb=(0.04, 0.05, 0.07),
        roughness=0.36,
        metallic=0.88,
        tex_size=64,
        uv_scale=1.0,
    )
    mats["brushed_steel"] = make_pbr_material(
        "TS1_BrushedSteel",
        pattern="art_deco_steel",
        base_rgb=(0.72, 0.76, 0.82),
        accent_rgb=(0.38, 0.42, 0.48),
        roughness=0.20,
        metallic=0.94,
        tex_size=64,
        uv_scale=1.0,
    )

    # 5 vibrant Times Square LED Jumbotron variations (Cyan, Magenta, Amber, Gold, Emerald)
    bb_specs = [
        ("bb_cyan", "TS1_LED_Cyan", "cyan", (0.04, 0.88, 1.0), (0.05, 0.90, 1.0), (0.08, 0.95, 1.0), 1.85),
        ("bb_magenta", "TS1_LED_Magenta", "magenta", (1.0, 0.06, 0.68), (0.90, 0.04, 0.70), (1.0, 0.08, 0.95), 1.85),
        ("bb_amber", "TS1_LED_Amber", "amber", (1.0, 0.42, 0.04), (1.0, 0.36, 0.04), (1.0, 0.45, 0.10), 1.85),
        ("bb_gold", "TS1_LED_Gold", "gold", (1.0, 0.82, 0.08), (1.0, 0.86, 0.08), (1.0, 0.82, 0.14), 1.95),
        ("bb_emerald", "TS1_LED_Emerald", "emerald", (0.05, 0.95, 0.42), (0.05, 1.00, 0.50), (0.08, 0.95, 0.44), 1.85),
    ]
    for key, mname, theme, brgb, argb, ergb, estr in bb_specs:
        mat_bb = make_pbr_material(
            mname,
            pattern="illuminated_billboard",
            base_rgb=brgb,
            accent_rgb=argb,
            roughness=0.16,
            metallic=0.12,
            emissive_rgb=ergb,
            emissive_strength=estr,
            tex_size=256,
            uv_scale=1.0,
        )
        _bake_clean_billboard_maps(mat_bb, mname, theme, tex_size=256)
        bsdf = mat_bb.node_tree.nodes.get("Principled BSDF")
        if bsdf and "Emission Strength" in bsdf.inputs:
            bsdf.inputs["Emission Strength"].default_value = estr
        mats[key] = mat_bb

    # New Year's Eve Crystal Times Square Ball material
    mat_ball = make_pbr_material(
        "TS1_NYE_CrystalBall",
        pattern="gold_flame",
        base_rgb=(0.98, 0.96, 1.00),
        accent_rgb=(1.00, 0.88, 0.55),
        roughness=0.05,
        metallic=0.22,
        emissive_rgb=(1.00, 0.93, 0.78),
        emissive_strength=3.6,
        tex_size=64,
        uv_scale=1.0,
    )
    bsdf_b = mat_ball.node_tree.nodes.get("Principled BSDF")
    if bsdf_b:
        if "Coat Weight" in bsdf_b.inputs:
            bsdf_b.inputs["Coat Weight"].default_value = 0.95
        if "IOR" in bsdf_b.inputs:
            bsdf_b.inputs["IOR"].default_value = 1.68
    mats["crystal_ball"] = mat_ball

    # Glowing Translucent Red Glass TKTS Steps material
    mat_ruby = make_pbr_material(
        "TKTS_RubyGlass",
        pattern="art_deco_steel",
        base_rgb=(0.92, 0.03, 0.05),
        accent_rgb=(0.55, 0.01, 0.03),
        roughness=0.09,
        metallic=0.04,
        emissive_rgb=(1.00, 0.03, 0.06),
        emissive_strength=2.2,
        tex_size=256,
        uv_scale=1.0,
    )
    _bake_clean_ruby_glass_maps(mat_ruby, "TKTS_RubyGlass", tex_size=256)
    bsdf_r = mat_ruby.node_tree.nodes.get("Principled BSDF")
    if bsdf_r:
        if "Transmission Weight" in bsdf_r.inputs:
            bsdf_r.inputs["Transmission Weight"].default_value = 0.45
        elif "Transmission" in bsdf_r.inputs:
            bsdf_r.inputs["Transmission"].default_value = 0.45
        if "IOR" in bsdf_r.inputs:
            bsdf_r.inputs["IOR"].default_value = 1.52
        if "Coat Weight" in bsdf_r.inputs:
            bsdf_r.inputs["Coat Weight"].default_value = 0.85
        if "Coat Roughness" in bsdf_r.inputs:
            bsdf_r.inputs["Coat Roughness"].default_value = 0.04
    mats["tkts_ruby"] = mat_ruby

    # Translucent ruby-tinted balustrade glass for TKTS railings
    mat_rail_glass = make_pbr_material(
        "TKTS_GuardGlass",
        pattern="gold_flame",
        base_rgb=(0.90, 0.08, 0.12),
        accent_rgb=(0.68, 0.04, 0.08),
        roughness=0.06,
        metallic=0.04,
        emissive_rgb=(0.95, 0.05, 0.09),
        emissive_strength=0.65,
        tex_size=64,
        uv_scale=1.0,
    )
    bsdf_g = mat_rail_glass.node_tree.nodes.get("Principled BSDF")
    if bsdf_g:
        if "Transmission Weight" in bsdf_g.inputs:
            bsdf_g.inputs["Transmission Weight"].default_value = 0.72
        if "Alpha" in bsdf_g.inputs:
            bsdf_g.inputs["Alpha"].default_value = 0.56
        if "IOR" in bsdf_g.inputs:
            bsdf_g.inputs["IOR"].default_value = 1.50
    mats["tkts_guard_glass"] = mat_rail_glass

    # Warm illuminated ticket booth interior windows
    mats["ticket_glow"] = make_pbr_material(
        "TKTS_TicketWindowGlow",
        pattern="gold_flame",
        base_rgb=(0.96, 0.78, 0.52),
        accent_rgb=(0.85, 0.65, 0.42),
        roughness=0.12,
        metallic=0.08,
        emissive_rgb=(1.00, 0.80, 0.48),
        emissive_strength=1.55,
        tex_size=64,
        uv_scale=1.0,
    )

    return mats


def build_tower_core(mats):
    """
    Build the authentic 1:1 One Times Square trapezoidal skyscraper core (Z=0..111m):
    - Beveled dark granite street plinth, flagship glass podium, street bollards & canopy
    - Multi-tiered recessed curtain-wall shaft with vertical aluminum mullion fins
    - Limestone/granite horizontal cornice bands & south-facade Beaux-Arts pilasters
    - Stepped upper viewing gallery crown (Z=96..105m) & rooftop mechanical penthouse (Z=105..111m)
    """
    add_extruded_polygon("TS1_GroundPlinth", trap_poly(inset=-0.85, chamfer_n=0.85), 0.0, 0.55, mats["granite"], bevel=0.10, uv_scale=0.10)
    add_extruded_polygon("TS1_PodiumGlass", trap_poly(inset=0.25, chamfer_n=0.55), 0.55, 9.8, mats["curtain_glass"], bevel=0.05, uv_scale=0.14)
    add_extruded_polygon("TS1_PodiumCornice", trap_poly(inset=-0.45, chamfer_n=0.65), 9.5, 10.8, mats["limestone"], bevel=0.12, uv_scale=0.10)
    add_extruded_polygon(
        "TS1_StreetCanopy",
        trap_poly(inset=-1.35, y0=Y_NORTH, y1=8.0, chamfer_n=0.95),
        5.4,
        6.15,
        mats["dark_steel"],
        bevel=0.09,
        uv_scale=0.12,
    )

    add_extruded_polygon("TS1_TowerShaft", trap_poly(inset=0.0, chamfer_n=0.55), 10.8, 96.0, mats["curtain_glass"], bevel=0.08, uv_scale=0.105)

    cornice_levels = [
        (31.2, 32.3, -0.38, mats["limestone"]),
        (55.2, 56.3, -0.38, mats["limestone"]),
        (77.5, 78.7, -0.38, mats["limestone"]),
        (95.0, 96.6, -0.68, mats["limestone"]),
    ]
    for idx, (z0, z1, ins, mat_c) in enumerate(cornice_levels):
        add_extruded_polygon(f"TS1_Cornice_{idx}", trap_poly(inset=ins, chamfer_n=0.65), z0, z1, mat_c, bevel=0.12, uv_scale=0.10)

    add_extruded_polygon("TS1_UpperCrownBody", trap_poly(inset=0.85, chamfer_n=0.50), 96.6, 105.0, mats["limestone"], bevel=0.10, uv_scale=0.09)
    add_extruded_polygon("TS1_UpperCrownGlass", trap_poly(inset=0.60, chamfer_n=0.45), 97.6, 103.6, mats["curtain_glass"], bevel=0.04, uv_scale=0.14)
    add_extruded_polygon("TS1_UpperCrownCap", trap_poly(inset=0.28, chamfer_n=0.55), 104.7, 106.0, mats["limestone"], bevel=0.14, uv_scale=0.10)

    add_extruded_polygon("TS1_PenthouseCore", trap_poly(inset=1.9, y0=-16.5, y1=16.5, chamfer_n=0.45), 106.0, 110.6, mats["granite"], bevel=0.10, uv_scale=0.10)
    add_extruded_polygon("TS1_PenthouseCap", trap_poly(inset=1.55, y0=-16.5, y1=16.5, chamfer_n=0.50), 110.4, 111.0, mats["limestone"], bevel=0.10, uv_scale=0.10)

    # Batched Architectural Mullions, Corner Piers, Spandrels & Rooftop Equipment
    bm_steel_trim = bmesh.new()
    bm_steel_round = bmesh.new()  # Smooth-shaded round railings, cooling rings & bollards
    bm_stone_piers = bmesh.new()

    rot_e = Euler((0.0, 0.0, -SIDE_SLOPE_RAD), "XYZ").to_matrix()
    rot_w = Euler((0.0, 0.0, SIDE_SLOPE_RAD), "XYZ").to_matrix()

    for y_pos in [-17.0, -12.0, -7.0, -2.0, 3.0, 8.0, 13.0, 17.5]:
        hw = half_width_at_y(y_pos)
        bm_add_box(bm_stone_piers, (hw + 0.12, y_pos, 5.1), (0.65, 0.72, 9.2), rot_e)
        bm_add_box(bm_stone_piers, (-hw - 0.12, y_pos, 5.1), (0.65, 0.72, 9.2), rot_w)

    for sx in (-1.0, 1.0):
        bm_add_box(bm_stone_piers, (sx * (HALF_W_SOUTH - 0.35), Y_SOUTH - 0.25, 48.2), (1.35, 1.15, 95.5))
        bm_add_box(bm_stone_piers, (sx * (HALF_W_NORTH + 0.15), Y_NORTH + 0.45, 53.0), (0.85, 0.95, 85.0))

    for i in range(1, 13):
        y_pos = Y_NORTH + 1.2 + (i / 13.0) * (DEPTH_Y - 2.4)
        hw = half_width_at_y(y_pos)
        bm_add_box(bm_steel_trim, (hw + 0.14, y_pos, 53.4), (0.34, 0.26, 84.8), rot_e)
        bm_add_box(bm_steel_trim, (-hw - 0.14, y_pos, 53.4), (0.34, 0.26, 84.8), rot_w)

    for ix in range(9):
        px = -HALF_W_SOUTH + 1.6 + (ix / 8.0) * (2.0 * HALF_W_SOUTH - 3.2)
        if ix in (0, 2, 4, 6, 8):
            bm_add_box(bm_stone_piers, (px, Y_SOUTH + 0.16, 53.4), (0.68, 0.48, 85.2))
        else:
            bm_add_box(bm_steel_trim, (px, Y_SOUTH + 0.14, 53.4), (0.28, 0.34, 84.8))

    for fl in range(3, 23):
        zf = fl * 4.2
        bm_add_box(bm_steel_trim, (0.0, Y_SOUTH + 0.12, zf), (2.0 * HALF_W_SOUTH + 0.1, 0.28, 0.42))
        y_mid_rear = 13.5
        hw_r = half_width_at_y(y_mid_rear)
        bm_add_box(bm_steel_trim, (hw_r + 0.10, y_mid_rear, zf), (0.28, 10.6, 0.38), rot_e)
        bm_add_box(bm_steel_trim, (-hw_r - 0.10, y_mid_rear, zf), (0.28, 10.6, 0.38), rot_w)

    for y_pos in [-14.0, -8.0, -2.0, 4.0, 10.0, 15.5]:
        hw = half_width_at_y(y_pos) - 0.72
        bm_add_box(bm_stone_piers, (hw, y_pos, 100.8), (0.52, 0.52, 8.2), rot_e)
        bm_add_box(bm_stone_piers, (-hw, y_pos, 100.8), (0.52, 0.52, 8.2), rot_w)

    # Rooftop HVAC chillers & cooling fan shrouds (>=24 segs smooth!)
    bm_add_box(bm_steel_trim, (-2.8, 7.5, 112.0), (3.4, 5.2, 2.2))
    bm_add_box(bm_steel_trim, (2.8, 7.5, 112.0), (3.4, 5.2, 2.2))
    bm_add_box(bm_steel_trim, (0.0, 1.5, 111.9), (4.6, 3.8, 1.9))
    for fx in (-2.8, 2.8):
        for fy in (6.1, 8.9):
            m = Matrix.Translation((fx, fy, 113.25))
            bmesh.ops.create_cone(bm_steel_round, cap_ends=True, segments=24, radius1=1.05, radius2=0.95, depth=0.45, matrix=m)

    # Rooftop safety guardrail perimeter (smooth swept tubes + posts)
    crown_pts = trap_poly(inset=0.48, chamfer_n=0.55)
    bm_add_swept_tube(bm_steel_round, [Vector((p[0], p[1], 107.15)) for p in crown_pts], 0.06, radial_segs=6, closed=True)
    bm_add_swept_tube(bm_steel_round, [Vector((p[0], p[1], 106.60)) for p in crown_pts], 0.045, radial_segs=6, closed=True)
    for idx in range(len(crown_pts)):
        p0 = crown_pts[idx]
        p1 = crown_pts[(idx + 1) % len(crown_pts)]
        dist = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
        n_posts = max(2, int(dist / 3.5))
        for k in range(n_posts):
            t = k / n_posts
            px = p0[0] + (p1[0] - p0[0]) * t
            py = p0[1] + (p1[1] - p0[1]) * t
            bm_add_strut(bm_steel_round, (px, py, 105.95), (px, py, 107.18), 0.05, segs=6)

    # Street-level Broadway anti-vehicle security bollards around north prow (>=24 segs smooth!)
    for bx_i in range(9):
        ang = math.radians(-160 + bx_i * 20)
        bx = math.cos(ang) * 5.2
        by = Y_NORTH - 1.6 + math.sin(ang) * 2.2
        m = Matrix.Translation((bx, by, 0.55))
        bmesh.ops.create_cone(bm_steel_round, cap_ends=True, segments=24, radius1=0.14, radius2=0.13, depth=1.1, matrix=m)

    create_mesh_obj("TS1_ArchitecturalTrim", bm_steel_trim, mats["dark_steel"], smooth=False, uv_scale=0.15)
    create_mesh_obj("TS1_ArchitecturalPipes", bm_steel_round, mats["dark_steel"], smooth=True, uv_scale=0.20, seamfree_uv=True)
    create_mesh_obj("TS1_LimestonePiers", bm_stone_piers, mats["limestone"], smooth=False, uv_scale=0.10)


def build_curved_north_jumbotron(
    name: str,
    z0: float,
    z1: float,
    width: float,
    y_front: float,
    bow_depth: float,
    cabinet_depth: float,
    mat_screen,
    mat_steel,
    bm_truss: bmesh.types.BMesh,
    bm_catwalk_deck: bmesh.types.BMesh,
    bm_brushed_trim: bmesh.types.BMesh,
    u_repeat: float = 1.0,
    v_repeat: float = 1.0,
    u_offset: float = 0.0,
    v_offset: float = 0.0,
    flip_u: bool = False,
    segs: int = 28,
    curved_top_arch: float = 0.0,
    add_catwalk: bool = True,
):
    """
    Create a curved cylindrical-arc protruding LED Jumbotron on the North prow (-Y):
      - Smooth curved LED screen with seamless [0..1] arc UVs (>= 24 segments)
      - Deep curved rear steel weatherproof cabinet + overhanging recessed perimeter bezel
      - Continuous swept brushed-steel crown & sill architectural trim bars
      - Bold structural dark-steel cantilevered truss scaffold + continuous curved catwalk & rails
    """
    def arc_xy(t: float, radial_off: float = 0.0):
        s = t * 2.0 - 1.0
        x = s * (width * 0.5)
        y = y_front + bow_depth * (s * s)
        dx_dt = width
        dy_dt = 4.0 * bow_depth * s
        n = Vector((dy_dt, -dx_dt, 0.0)).normalized()
        return Vector((x, y, 0.0)) + n * radial_off, n

    def z_top_at(t: float):
        if curved_top_arch <= 0.0:
            return z1
        s = t * 2.0 - 1.0
        return z1 + curved_top_arch * (1.0 - s * s)

    # 1. Curved glowing LED Screen Mesh (seamless arc UVs)
    bm_scr = bmesh.new()
    uv_layer = bm_scr.loops.layers.uv.new("UVMap")
    v_bot, v_top = [], []
    for i in range(segs + 1):
        t = i / segs
        p, _ = arc_xy(t, 0.03)
        v_bot.append(bm_scr.verts.new((p.x, p.y, z0 + 0.30)))
        v_top.append(bm_scr.verts.new((p.x, p.y, z_top_at(t) - 0.30)))

    for i in range(segs):
        f = bm_scr.faces.new([v_bot[i], v_bot[i + 1], v_top[i + 1], v_top[i]])
        t0, t1 = i / segs, (i + 1) / segs
        if flip_u:
            t0, t1 = 1.0 - t0, 1.0 - t1
        u0 = u_offset + t0 * u_repeat
        u1 = u_offset + t1 * u_repeat
        for loop, uv in zip(f.loops, [(u0, v_offset), (u1, v_offset), (u1, v_offset + v_repeat), (u0, v_offset + v_repeat)]):
            loop[uv_layer].uv = uv

    create_mesh_obj(f"{name}_Screen", bm_scr, mat_screen, smooth=True, custom_uv=True)

    # 2. Curved Multi-Layered Steel Cabinet Housing + Recessed Perimeter Bezel
    bm_cab = bmesh.new()
    r_fb, r_ft, r_bb, r_bt, r_ib, r_it = [], [], [], [], [], []
    bot_trim_pts, top_trim_pts = [], []
    for i in range(segs + 1):
        t = i / segs
        zt = z_top_at(t)
        p_f, _ = arc_xy(t, 0.30)
        p_b, _ = arc_xy(t, -cabinet_depth)
        p_i, _ = arc_xy(t, 0.0)
        p_tr, _ = arc_xy(t, 0.36)
        r_fb.append(bm_cab.verts.new((p_f.x, p_f.y, z0)))
        r_ft.append(bm_cab.verts.new((p_f.x, p_f.y, zt)))
        r_bb.append(bm_cab.verts.new((p_b.x, p_b.y, z0)))
        r_bt.append(bm_cab.verts.new((p_b.x, p_b.y, zt)))
        r_ib.append(bm_cab.verts.new((p_i.x, p_i.y, z0 + 0.30)))
        r_it.append(bm_cab.verts.new((p_i.x, p_i.y, zt - 0.30)))
        bot_trim_pts.append(Vector((p_tr.x, p_tr.y, z0 + 0.10)))
        top_trim_pts.append(Vector((p_tr.x, p_tr.y, zt - 0.10)))

    for i in range(segs):
        bm_cab.faces.new([r_bb[i + 1], r_bb[i], r_bt[i], r_bt[i + 1]])
        bm_cab.faces.new([r_ft[i], r_ft[i + 1], r_bt[i + 1], r_bt[i]])
        bm_cab.faces.new([r_bb[i], r_bb[i + 1], r_fb[i + 1], r_fb[i]])
        bm_cab.faces.new([r_fb[i], r_fb[i + 1], r_ib[i + 1], r_ib[i]])
        bm_cab.faces.new([r_it[i], r_it[i + 1], r_ft[i + 1], r_ft[i]])

    bm_cab.faces.new([r_bb[0], r_fb[0], r_ft[0], r_bt[0]])
    bm_cab.faces.new([r_fb[-1], r_bb[-1], r_bt[-1], r_ft[-1]])
    create_mesh_obj(f"{name}_Cabinet", bm_cab, mat_steel, smooth=False, uv_scale=0.14)

    # Continuous swept brushed-steel top & bottom bezel trim rails
    bm_add_swept_tube(bm_brushed_trim, bot_trim_pts, 0.11, radial_segs=4)
    bm_add_swept_tube(bm_brushed_trim, top_trim_pts, 0.11, radial_segs=4)

    # 3. Bold Structural Dark Steel Cantilevered Truss Scaffolds into tower wall
    truss_ts = [0.04, 0.27, 0.50, 0.73, 0.96]
    z_levels = [z0 + 0.35, (z0 + z1) * 0.5, z1 - 0.35]
    for t in truss_ts:
        p_back, _ = arc_xy(t, -cabinet_depth)
        wall_x = max(-HALF_W_NORTH + 0.2, min(HALF_W_NORTH - 0.2, p_back.x * 0.78))
        wall_y = Y_NORTH + 0.35
        bm_add_strut(bm_truss, (p_back.x, p_back.y, z0 - 0.35), (p_back.x, p_back.y, z_top_at(t) + 0.35), 0.16, segs=4)
        for zl in z_levels:
            bm_add_strut(bm_truss, (p_back.x, p_back.y, zl), (wall_x, wall_y, zl), 0.15, segs=4)
        bm_add_strut(bm_truss, (p_back.x, p_back.y, z_levels[0]), (wall_x, wall_y, z_levels[1]), 0.11, segs=4)
        bm_add_strut(bm_truss, (p_back.x, p_back.y, z_levels[2]), (wall_x, wall_y, z_levels[1]), 0.11, segs=4)

    for zl in z_levels:
        pts_h = [Vector((arc_xy(t, -cabinet_depth - 0.14)[0].x, arc_xy(t, -cabinet_depth - 0.14)[0].y, zl)) for t in truss_ts]
        bm_add_swept_tube(bm_truss, pts_h, 0.13, radial_segs=4)

    # 4. Continuous Curved Grated Steel Catwalk Ribbon + Swept Safety Handrails
    if add_catwalk:
        cw_z = z0 - 0.38
        cw_segs = 10
        cf_b, cf_t, cb_b, cb_t = [], [], [], []
        rail_top_pts, rail_mid_pts = [], []
        for i in range(cw_segs + 1):
            t = i / cw_segs
            pa, _ = arc_xy(t, 0.72)
            pb, _ = arc_xy(t, -cabinet_depth - 0.55)
            cf_b.append(bm_catwalk_deck.verts.new((pa.x, pa.y, cw_z - 0.08)))
            cf_t.append(bm_catwalk_deck.verts.new((pa.x, pa.y, cw_z + 0.08)))
            cb_b.append(bm_catwalk_deck.verts.new((pb.x, pb.y, cw_z - 0.08)))
            cb_t.append(bm_catwalk_deck.verts.new((pb.x, pb.y, cw_z + 0.08)))
            rail_top_pts.append(Vector((pa.x, pa.y, cw_z + 1.12)))
            rail_mid_pts.append(Vector((pa.x, pa.y, cw_z + 0.58)))
            if i % 2 == 0 or i == cw_segs:
                bm_add_strut(bm_truss, (pa.x, pa.y, cw_z), (pa.x, pa.y, cw_z + 1.15), 0.052, segs=4)
                bm_add_strut(bm_truss, (pa.x, pa.y, cw_z - 0.08), (pb.x, pb.y, cw_z - 1.35), 0.09, segs=4)
        for i in range(cw_segs):
            bm_catwalk_deck.faces.new([cf_t[i], cf_t[i + 1], cb_t[i + 1], cb_t[i]])
            bm_catwalk_deck.faces.new([cb_b[i], cb_b[i + 1], cf_b[i + 1], cf_b[i]])
            bm_catwalk_deck.faces.new([cf_b[i], cf_b[i + 1], cf_t[i + 1], cf_t[i]])
            bm_catwalk_deck.faces.new([cb_t[i], cb_t[i + 1], cb_b[i + 1], cb_b[i]])
        bm_add_swept_tube(bm_truss, rail_top_pts, 0.055, radial_segs=4)
        bm_add_swept_tube(bm_truss, rail_mid_pts, 0.042, radial_segs=4)


def build_wrap_ticker_ribbon(mats, bm_truss: bmesh.types.BMesh):
    """
    Jumbotron #1: Iconic Times Square continuous curved LED News Zipper wrapping around
    the North prow and 15m down both East and West flanks (Z = 6.25..10.7m).
    """
    z0, z1 = 6.25, 10.70
    pts = []
    for i in range(7):
        y = -1.5 - (i / 6.0) * 16.0
        hw = half_width_at_y(y)
        pts.append((Vector((-hw, y, 0.0)) + NORM_WEST * 1.25, NORM_WEST))

    p_e = Vector((half_width_at_y(-17.5), -17.5, 0.0)) + NORM_EAST * 1.25
    cx, cy = 0.0, -17.5
    rx = p_e.x
    ry = 3.45
    arc_n = 24
    for i in range(1, arc_n):
        ang = math.pi + (i / arc_n) * math.pi
        px = cx + math.cos(ang) * rx
        py = cy + math.sin(ang) * ry
        nrm = Vector((math.cos(ang) / rx, math.sin(ang) / ry, 0.0)).normalized()
        pts.append((Vector((px, py, 0.0)), nrm))

    for i in range(7):
        y = -17.5 + (i / 6.0) * 16.0
        hw = half_width_at_y(y)
        pts.append((Vector((hw, y, 0.0)) + NORM_EAST * 1.25, NORM_EAST))

    bm_scr = bmesh.new()
    uv_layer = bm_scr.loops.layers.uv.new("UVMap")
    bm_cab = bmesh.new()

    cum_len = [0.0]
    for i in range(1, len(pts)):
        cum_len.append(cum_len[-1] + (pts[i][0] - pts[i - 1][0]).length)
    total_len = max(1.0, cum_len[-1])

    sb, st, fb, ft, bb, bt = [], [], [], [], [], []
    for p, n in pts:
        pf = p + n * 0.16
        pb = p - n * 0.70
        sb.append(bm_scr.verts.new((p.x + n.x * 0.04, p.y + n.y * 0.04, z0 + 0.24)))
        st.append(bm_scr.verts.new((p.x + n.x * 0.04, p.y + n.y * 0.04, z1 - 0.24)))
        fb.append(bm_cab.verts.new((pf.x, pf.y, z0)))
        ft.append(bm_cab.verts.new((pf.x, pf.y, z1)))
        bb.append(bm_cab.verts.new((pb.x, pb.y, z0)))
        bt.append(bm_cab.verts.new((pb.x, pb.y, z1)))

    for i in range(len(pts) - 1):
        f = bm_scr.faces.new([sb[i], sb[i + 1], st[i + 1], st[i]])
        u0 = (cum_len[i] / total_len) * 3.5
        u1 = (cum_len[i + 1] / total_len) * 3.5
        for loop, uv in zip(f.loops, [(u0, 0.0), (u1, 0.0), (u1, 0.95), (u0, 0.95)]):
            loop[uv_layer].uv = uv
        bm_cab.faces.new([bb[i + 1], bb[i], bt[i], bt[i + 1]])
        bm_cab.faces.new([ft[i], ft[i + 1], bt[i + 1], bt[i]])
        bm_cab.faces.new([bb[i], bb[i + 1], fb[i + 1], fb[i]])
        if i % 4 == 0:
            p, n = pts[i]
            p_in = p - n * 1.65
            bm_add_strut(bm_truss, (p.x - n.x * 0.65, p.y - n.y * 0.65, z0 + 0.2), (p_in.x, p_in.y, z0 + 0.2), 0.13, segs=4)
            bm_add_strut(bm_truss, (p.x - n.x * 0.65, p.y - n.y * 0.65, z1 - 0.2), (p_in.x, p_in.y, z1 - 0.2), 0.13, segs=4)
            bm_add_strut(bm_truss, (p.x - n.x * 0.65, p.y - n.y * 0.65, z0 + 0.2), (p_in.x, p_in.y, z1 - 0.2), 0.09, segs=4)

    bm_cab.faces.new([bb[0], fb[0], ft[0], bt[0]])
    bm_cab.faces.new([fb[-1], bb[-1], bt[-1], ft[-1]])

    create_mesh_obj("TS1_JB01_NewsZipper_Screen", bm_scr, mats["bb_amber"], smooth=True, custom_uv=True)
    create_mesh_obj("TS1_JB01_NewsZipper_Cab", bm_cab, mats["dark_steel"], smooth=False, uv_scale=0.14)


def build_angled_north_jumbotron(
    name: str,
    z0: float,
    z1: float,
    width: float,
    y_front: float,
    wing_w: float,
    wing_back: float,
    pitch_deg: float,
    cabinet_depth: float,
    mat_screen,
    mat_steel,
    mat_brushed,
    bm_truss: bmesh.types.BMesh,
    bm_catwalk_deck: bmesh.types.BMesh,
    u_repeat: float = 1.0,
    v_repeat: float = 1.0,
    u_offset: float = 0.0,
    add_gantry: bool = False,
):
    """
    Create a protruding multi-layered angled / V-winged or downward-pitched North Jumbotron
    with deep beveled steel housing, truss frame, optional top floodlight gantry, & lower catwalk.
    """
    h = z1 - z0
    pitch_dy = math.tan(math.radians(pitch_deg)) * h

    half_c = width * 0.5
    stations = [
        (-half_c - wing_w, y_front + wing_back),
        (-half_c, y_front),
        (half_c, y_front),
        (half_c + wing_w, y_front + wing_back),
    ]
    if wing_w <= 0.05:
        stations = [(-half_c, y_front), (half_c, y_front)]

    bm_scr = bmesh.new()
    uv_layer = bm_scr.loops.layers.uv.new("UVMap")
    bm_cab = bmesh.new()

    sb, st, fb, ft, bb, bt = [], [], [], [], [], []
    cum = [0.0]
    for i in range(1, len(stations)):
        cum.append(cum[-1] + math.hypot(stations[i][0] - stations[i - 1][0], stations[i][1] - stations[i - 1][1]))
    tot = max(1.0, cum[-1])

    for i, (sx, sy) in enumerate(stations):
        if i == 0:
            t_v = Vector((stations[1][0] - sx, stations[1][1] - sy, 0.0)).normalized()
        elif i == len(stations) - 1:
            t_v = Vector((sx - stations[-2][0], sy - stations[-2][1], 0.0)).normalized()
        else:
            t1 = Vector((stations[i][0] - stations[i - 1][0], stations[i][1] - stations[i - 1][1], 0.0)).normalized()
            t2 = Vector((stations[i + 1][0] - stations[i][0], stations[i + 1][1] - stations[i][1], 0.0)).normalized()
            t_v = (t1 + t2).normalized()
        n = Vector((t_v.y, -t_v.x, 0.0)).normalized()

        p_bot = Vector((sx, sy, z0))
        p_top = Vector((sx + n.x * pitch_dy, sy + n.y * pitch_dy, z1))

        sb.append(bm_scr.verts.new(p_bot + n * 0.04 + Vector((0, 0, 0.30))))
        st.append(bm_scr.verts.new(p_top + n * 0.04 - Vector((0, 0, 0.30))))
        fb.append(bm_cab.verts.new(p_bot + n * 0.30))
        ft.append(bm_cab.verts.new(p_top + n * 0.30))
        bb.append(bm_cab.verts.new(p_bot - n * cabinet_depth))
        bt.append(bm_cab.verts.new(p_top - n * cabinet_depth))

    for i in range(len(stations) - 1):
        f = bm_scr.faces.new([sb[i], sb[i + 1], st[i + 1], st[i]])
        u0 = u_offset + (cum[i] / tot) * u_repeat
        u1 = u_offset + (cum[i + 1] / tot) * u_repeat
        for loop, uv in zip(f.loops, [(u0, 0.0), (u1, 0.0), (u1, v_repeat), (u0, v_repeat)]):
            loop[uv_layer].uv = uv
        bm_cab.faces.new([bb[i + 1], bb[i], bt[i], bt[i + 1]])
        bm_cab.faces.new([ft[i], ft[i + 1], bt[i + 1], bt[i]])
        bm_cab.faces.new([bb[i], bb[i + 1], fb[i + 1], fb[i]])

    bm_cab.faces.new([bb[0], fb[0], ft[0], bt[0]])
    bm_cab.faces.new([fb[-1], bb[-1], bt[-1], ft[-1]])

    bm_fins = bmesh.new()
    for side_idx in (0, -1):
        sx, sy = stations[side_idx]
        bm_add_box(bm_fins, (sx, sy - 0.14, (z0 + z1) * 0.5), (0.38, 1.15, h + 0.65))

    create_mesh_obj(f"{name}_Screen", bm_scr, mat_screen, smooth=False, custom_uv=True)
    create_mesh_obj(f"{name}_Cabinet", bm_cab, mat_steel, smooth=False, uv_scale=0.14)
    create_mesh_obj(f"{name}_SideFins", bm_fins, mat_brushed, smooth=False, uv_scale=0.16)

    xs = [-half_c * 0.88, -half_c * 0.28, half_c * 0.28, half_c * 0.88]
    z_rows = [z0 + 0.4, (z0 + z1) * 0.5, z1 - 0.4]
    for px in xs:
        wy = Y_NORTH + 0.35
        wx = max(-HALF_W_NORTH + 0.2, min(HALF_W_NORTH - 0.2, px * 0.82))
        by_bot = y_front + cabinet_depth
        by_top = y_front - pitch_dy + cabinet_depth
        bm_add_strut(bm_truss, (px, by_bot, z0 - 0.35), (px, by_top, z1 + 0.35), 0.16, segs=4)
        for zr in z_rows:
            t_z = (zr - z0) / h
            by_z = by_bot + (by_top - by_bot) * t_z
            bm_add_strut(bm_truss, (px, by_z, zr), (wx, wy, zr), 0.15, segs=4)
        bm_add_strut(bm_truss, (px, by_bot, z_rows[0]), (wx, wy, z_rows[1]), 0.11, segs=4)
        bm_add_strut(bm_truss, (px, by_top, z_rows[2]), (wx, wy, z_rows[1]), 0.11, segs=4)

    for zr in z_rows:
        t_z = (zr - z0) / h
        by_z = y_front - pitch_dy * t_z + cabinet_depth
        bm_add_strut(bm_truss, (xs[0], by_z, zr), (xs[-1], by_z, zr), 0.13, segs=4)

    if add_gantry:
        gz = z1 + 0.40
        for px in xs:
            p_base = (px, y_front - pitch_dy + 0.4, gz)
            p_tip = (px, y_front - pitch_dy - 2.1, gz + 0.55)
            bm_add_strut(bm_truss, p_base, p_tip, 0.10, segs=4)
            bm_add_strut(bm_truss, (px, y_front - pitch_dy + 0.4, gz - 0.95), p_tip, 0.075, segs=4)
        bm_add_strut(bm_truss, (xs[0], y_front - pitch_dy - 2.1, gz + 0.55), (xs[-1], y_front - pitch_dy - 2.1, gz + 0.55), 0.11, segs=4)

    cw_z = z0 - 0.40
    cw_w = width + wing_w * 1.45
    bm_add_box(bm_catwalk_deck, (0.0, y_front + 0.20, cw_z), (cw_w, 2.05, 0.16))
    bm_add_strut(bm_truss, (-cw_w * 0.5, y_front - 0.80, cw_z + 1.12), (cw_w * 0.5, y_front - 0.80, cw_z + 1.12), 0.055, segs=4)
    bm_add_strut(bm_truss, (-cw_w * 0.5, y_front - 0.80, cw_z + 0.58), (cw_w * 0.5, y_front - 0.80, cw_z + 0.58), 0.042, segs=4)
    for k in range(7):
        px = -cw_w * 0.5 + (k / 6.0) * cw_w
        bm_add_strut(bm_truss, (px, y_front - 0.80, cw_z), (px, y_front - 0.80, cw_z + 1.15), 0.05, segs=4)
        bm_add_strut(bm_truss, (px, y_front - 0.78, cw_z - 0.08), (px * 0.72, Y_NORTH + 0.2, cw_z - 1.45), 0.095, segs=4)


def build_side_jumbotron(
    name: str,
    side: int,
    y0: float,
    y1: float,
    z0: float,
    z1: float,
    standoff: float,
    bow_depth: float,
    cabinet_depth: float,
    mat_screen,
    mat_steel,
    mat_blade_led,
    bm_truss: bmesh.types.BMesh,
    bm_catwalk_deck: bmesh.types.BMesh,
    u_repeat: float = 1.0,
    v_repeat: float = 1.0,
    u_offset: float = 0.0,
    v_offset: float = 0.0,
    add_blade_fin: bool = False,
    segs: int = 24,
):
    """
    Create a massive protruding curved or angled Jumbotron mounted along the sloped
    East (Broadway, side=+1) or West (7th Ave, side=-1) trapezoidal tower wall,
    with cantilevered steel trusses, continuous curved catwalks, and optional Broadway blade fin.
    """
    nrm = NORM_EAST if side > 0 else NORM_WEST

    def wall_pt(t: float) -> Vector:
        y = y0 + t * (y1 - y0)
        x = side * half_width_at_y(y)
        return Vector((x, y, 0.0))

    def surf_pt(t: float, extra_out: float = 0.0) -> Vector:
        s = t * 2.0 - 1.0
        bow = bow_depth * (1.0 - s * s)
        return wall_pt(t) + nrm * (standoff + bow + extra_out)

    # 1. Curved/Planar Glowing LED Screen with crisp UVs
    bm_scr = bmesh.new()
    uv_layer = bm_scr.loops.layers.uv.new("UVMap")
    sb, st = [], []
    for i in range(segs + 1):
        t = i / segs
        p = surf_pt(t, 0.04)
        sb.append(bm_scr.verts.new((p.x, p.y, z0 + 0.34)))
        st.append(bm_scr.verts.new((p.x, p.y, z1 - 0.34)))

    for i in range(segs):
        if side > 0:
            f = bm_scr.faces.new([sb[i + 1], sb[i], st[i], st[i + 1]])
            u0 = u_offset + ((i + 1) / segs) * u_repeat
            u1 = u_offset + (i / segs) * u_repeat
        else:
            f = bm_scr.faces.new([sb[i], sb[i + 1], st[i + 1], st[i]])
            u0 = u_offset + (i / segs) * u_repeat
            u1 = u_offset + ((i + 1) / segs) * u_repeat
        for loop, uv in zip(f.loops, [(u0, v_offset), (u1, v_offset), (u1, v_offset + v_repeat), (u0, v_offset + v_repeat)]):
            loop[uv_layer].uv = uv

    create_mesh_obj(f"{name}_Screen", bm_scr, mat_screen, smooth=(bow_depth > 0.05), custom_uv=True)

    # 2. Deep Curved Steel Cabinet & Overhanging Bezel Frame
    bm_cab = bmesh.new()
    fb, ft, bb, bt = [], [], [], []
    for i in range(segs + 1):
        t = i / segs
        pf = surf_pt(t, 0.32)
        pb = surf_pt(t, -cabinet_depth)
        fb.append(bm_cab.verts.new((pf.x, pf.y, z0)))
        ft.append(bm_cab.verts.new((pf.x, pf.y, z1)))
        bb.append(bm_cab.verts.new((pb.x, pb.y, z0)))
        bt.append(bm_cab.verts.new((pb.x, pb.y, z1)))

    for i in range(segs):
        if side > 0:
            bm_cab.faces.new([bb[i], bb[i + 1], bt[i + 1], bt[i]])
            bm_cab.faces.new([ft[i + 1], ft[i], bt[i], bt[i + 1]])
            bm_cab.faces.new([bb[i + 1], bb[i], fb[i], fb[i + 1]])
        else:
            bm_cab.faces.new([bb[i + 1], bb[i], bt[i], bt[i + 1]])
            bm_cab.faces.new([ft[i], ft[i + 1], bt[i + 1], bt[i]])
            bm_cab.faces.new([bb[i], bb[i + 1], fb[i + 1], fb[i]])

    bm_cab.faces.new([bb[0], fb[0], ft[0], bt[0]])
    bm_cab.faces.new([fb[-1], bb[-1], bt[-1], ft[-1]])
    create_mesh_obj(f"{name}_Cabinet", bm_cab, mat_steel, smooth=False, uv_scale=0.14)

    # 3. Structural Steel Space-Frame Cantilevered Trusses into Sloped Tower Wall
    n_bays = 5
    z_rows = [z0 + 0.5, z0 + (z1 - z0) * 0.35, z0 + (z1 - z0) * 0.68, z1 - 0.5]
    for b in range(n_bays):
        t = 0.04 + (b / (n_bays - 1)) * 0.92
        p_w = wall_pt(t) - nrm * 0.15
        p_c = surf_pt(t, -cabinet_depth)
        bm_add_strut(bm_truss, (p_c.x, p_c.y, z0 - 0.5), (p_c.x, p_c.y, z1 + 0.5), 0.17, segs=4)
        for zr in z_rows:
            bm_add_strut(bm_truss, (p_w.x, p_w.y, zr), (p_c.x, p_c.y, zr), 0.15, segs=4)
        for k in range(len(z_rows) - 1):
            bm_add_strut(bm_truss, (p_w.x, p_w.y, z_rows[k]), (p_c.x, p_c.y, z_rows[k + 1]), 0.11, segs=4)
            bm_add_strut(bm_truss, (p_c.x, p_c.y, z_rows[k]), (p_w.x, p_w.y, z_rows[k + 1]), 0.11, segs=4)

    for zr in z_rows:
        pts_h = [Vector((surf_pt(0.04 + (b / (n_bays - 1)) * 0.92, -cabinet_depth - 0.12).x, surf_pt(0.04 + (b / (n_bays - 1)) * 0.92, -cabinet_depth - 0.12).y, zr)) for b in range(n_bays)]
        bm_add_swept_tube(bm_truss, pts_h, 0.13, radial_segs=4)

    # 4. Continuous Curved Grated Steel Catwalks (bottom + mid-height + top)
    for cw_z in (z0 - 0.42, z0 + (z1 - z0) * 0.50, z1 + 0.25):
        cw_segs = 8
        cf_b, cf_t, cb_b, cb_t = [], [], [], []
        rail_top, rail_mid = [], []
        out_off = 0.60 if cw_z < z0 else -cabinet_depth - 0.08
        for i in range(cw_segs + 1):
            t = i / cw_segs
            pa = surf_pt(t, out_off)
            pb = wall_pt(t) + nrm * 0.10
            cf_b.append(bm_catwalk_deck.verts.new((pa.x, pa.y, cw_z - 0.08)))
            cf_t.append(bm_catwalk_deck.verts.new((pa.x, pa.y, cw_z + 0.08)))
            cb_b.append(bm_catwalk_deck.verts.new((pb.x, pb.y, cw_z - 0.08)))
            cb_t.append(bm_catwalk_deck.verts.new((pb.x, pb.y, cw_z + 0.08)))
            if cw_z < z0:
                rail_top.append(Vector((pa.x, pa.y, cw_z + 1.12)))
                rail_mid.append(Vector((pa.x, pa.y, cw_z + 0.58)))
                if i % 2 == 0 or i == cw_segs:
                    bm_add_strut(bm_truss, (pa.x, pa.y, cw_z), (pa.x, pa.y, cw_z + 1.15), 0.05, segs=4)
        for i in range(cw_segs):
            bm_catwalk_deck.faces.new([cf_t[i], cf_t[i + 1], cb_t[i + 1], cb_t[i]])
            bm_catwalk_deck.faces.new([cb_b[i], cb_b[i + 1], cf_b[i + 1], cf_b[i]])
            bm_catwalk_deck.faces.new([cf_b[i], cf_b[i + 1], cf_t[i + 1], cf_t[i]])
            bm_catwalk_deck.faces.new([cb_t[i], cb_t[i + 1], cb_b[i + 1], cb_b[i]])
        if cw_z < z0:
            bm_add_swept_tube(bm_truss, rail_top, 0.055, radial_segs=4)
            bm_add_swept_tube(bm_truss, rail_mid, 0.042, radial_segs=4)

    # 5. Protruding Vertical Broadway Neon Blade-Sign Fin on North Edge
    if add_blade_fin:
        p_edge = surf_pt(0.0, 1.35)
        rot_s = Euler((0.0, 0.0, -side * SIDE_SLOPE_RAD), "XYZ").to_matrix()
        bm_blade_f = bmesh.new()
        bm_add_box(bm_blade_f, (p_edge.x, p_edge.y - 0.25, (z0 + z1) * 0.5 + 1.5), (2.8, 0.62, (z1 - z0) + 4.4), rot_s)
        create_mesh_obj(f"{name}_BladeFrame", bm_blade_f, mat_steel, smooth=False, uv_scale=0.14)
        bm_blade_led = bmesh.new()
        p_led = surf_pt(0.0, 2.75)
        bm_add_box(bm_blade_led, (p_led.x, p_led.y - 0.25, (z0 + z1) * 0.5 + 1.5), (0.38, 0.72, (z1 - z0) + 3.4), rot_s)
        create_mesh_obj(f"{name}_BladeLED", bm_blade_led, mat_blade_led, smooth=False, uv_scale=0.06)


def build_all_ten_jumbotrons(mats):
    """
    Build all 10 distinct multi-layered protruding curved & angled glowing LED Jumbotrons
    wrapping the North, East, and West facades of One Times Square on dark steel trusses & catwalks.
    """
    bm_truss = bmesh.new()
    bm_catwalk_deck = bmesh.new()
    bm_brushed_trim = bmesh.new()

    # JUMBOTRON #1: Curved Wrap-Around News Zipper / Motogram Band (North + East/West Flanks, Amber)
    build_wrap_ticker_ribbon(mats, bm_truss)

    # JUMBOTRON #2: North Lower-Mid Giant Convex-Curved Wraparound Screen (Cyan, Z=13.0..28.5m)
    build_curved_north_jumbotron(
        name="TS1_JB02_NorthLowerCurved",
        z0=13.0, z1=28.5, width=11.8, y_front=-22.0, bow_depth=1.55, cabinet_depth=1.10,
        mat_screen=mats["bb_cyan"], mat_steel=mats["dark_steel"],
        bm_truss=bm_truss, bm_catwalk_deck=bm_catwalk_deck, bm_brushed_trim=bm_brushed_trim,
        u_repeat=1.0, v_repeat=1.0, u_offset=0.0, segs=28,
    )

    # JUMBOTRON #3: North Mid Stacked Angled V-Proscenium Screen (Magenta, Z=30.5..47.5m)
    build_angled_north_jumbotron(
        name="TS1_JB03_NorthMidAngled",
        z0=30.5, z1=47.5, width=8.8, y_front=-22.7, wing_w=2.4, wing_back=1.60, pitch_deg=1.6,
        cabinet_depth=1.15, mat_screen=mats["bb_magenta"], mat_steel=mats["dark_steel"],
        mat_brushed=mats["brushed_steel"], bm_truss=bm_truss, bm_catwalk_deck=bm_catwalk_deck,
        u_repeat=1.0, v_repeat=1.0, u_offset=0.0, add_gantry=False,
    )

    # JUMBOTRON #4: North Upper-Mid Curved Super-Billboard (Gold, Z=49.5..68.0m)
    build_curved_north_jumbotron(
        name="TS1_JB04_NorthUpperCurved",
        z0=49.5, z1=68.0, width=12.8, y_front=-23.0, bow_depth=1.70, cabinet_depth=1.15,
        mat_screen=mats["bb_gold"], mat_steel=mats["dark_steel"],
        bm_truss=bm_truss, bm_catwalk_deck=bm_catwalk_deck, bm_brushed_trim=bm_brushed_trim,
        u_repeat=1.0, v_repeat=1.0, u_offset=0.0, segs=28,
    )

    # JUMBOTRON #5: North Upper Giant Tilted Flagship Screen + Top Floodlight Gantry (Emerald, Z=70.0..87.5m)
    build_angled_north_jumbotron(
        name="TS1_JB05_NorthFlagshipTilt",
        z0=70.0, z1=87.5, width=11.6, y_front=-22.3, wing_w=0.0, wing_back=0.0, pitch_deg=3.4,
        cabinet_depth=1.20, mat_screen=mats["bb_emerald"], mat_steel=mats["dark_steel"],
        mat_brushed=mats["brushed_steel"], bm_truss=bm_truss, bm_catwalk_deck=bm_catwalk_deck,
        u_repeat=1.0, v_repeat=1.0, u_offset=0.0, add_gantry=True,
    )

    # JUMBOTRON #6: North Crown Pinnacle Arched Crest Screen directly beneath NYE Ball (Cyan variant, Z=89.2..103.5m)
    build_curved_north_jumbotron(
        name="TS1_JB06_NorthCrownCrest",
        z0=89.2, z1=102.0, width=10.8, y_front=-22.0, bow_depth=1.25, cabinet_depth=1.05,
        mat_screen=mats["bb_cyan"], mat_steel=mats["dark_steel"],
        bm_truss=bm_truss, bm_catwalk_deck=bm_catwalk_deck, bm_brushed_trim=bm_brushed_trim,
        u_repeat=1.55, v_repeat=0.82, u_offset=0.32, v_offset=0.14, flip_u=True,
        segs=28, curved_top_arch=2.2, add_catwalk=True,
    )

    # JUMBOTRON #7: East (Broadway) Lower-Mid Curved Spectacle Screen (Magenta variant, Z=15.0..42.0m)
    build_side_jumbotron(
        name="TS1_JB07_EastBroadwayCurved",
        side=+1, y0=-13.2, y1=8.2, z0=15.0, z1=42.0, standoff=1.75, bow_depth=1.35, cabinet_depth=1.10,
        mat_screen=mats["bb_magenta"], mat_steel=mats["dark_steel"], mat_blade_led=mats["bb_cyan"],
        bm_truss=bm_truss, bm_catwalk_deck=bm_catwalk_deck,
        u_repeat=1.55, v_repeat=0.86, u_offset=0.22, v_offset=0.08, add_blade_fin=False, segs=24,
    )

    # JUMBOTRON #8: East (Broadway) Upper Towering Angled Screen + Vertical Cyan Blade Fin (Amber, Z=45.5..83.5m)
    build_side_jumbotron(
        name="TS1_JB08_EastBroadwayUpper",
        side=+1, y0=-13.5, y1=9.5, z0=45.5, z1=83.5, standoff=1.95, bow_depth=0.40, cabinet_depth=1.15,
        mat_screen=mats["bb_amber"], mat_steel=mats["dark_steel"], mat_blade_led=mats["bb_cyan"],
        bm_truss=bm_truss, bm_catwalk_deck=bm_catwalk_deck,
        u_repeat=1.0, v_repeat=1.3, u_offset=0.0, add_blade_fin=True, segs=24,
    )

    # JUMBOTRON #9: West (7th Ave) Lower-Mid Curved Spectacle Screen (Emerald variant, Z=15.0..42.0m)
    build_side_jumbotron(
        name="TS1_JB09_West7thAveCurved",
        side=-1, y0=-13.2, y1=8.2, z0=15.0, z1=42.0, standoff=1.75, bow_depth=1.35, cabinet_depth=1.10,
        mat_screen=mats["bb_emerald"], mat_steel=mats["dark_steel"], mat_blade_led=mats["bb_magenta"],
        bm_truss=bm_truss, bm_catwalk_deck=bm_catwalk_deck,
        u_repeat=1.45, v_repeat=0.92, u_offset=0.25, v_offset=0.04, add_blade_fin=False, segs=24,
    )

    # JUMBOTRON #10: West (7th Ave) Upper Towering Angled Screen + Vertical Magenta Blade Fin (Gold variant, Z=45.5..83.5m)
    build_side_jumbotron(
        name="TS1_JB10_West7thAveUpper",
        side=-1, y0=-13.5, y1=9.5, z0=45.5, z1=83.5, standoff=1.95, bow_depth=0.40, cabinet_depth=1.15,
        mat_screen=mats["bb_gold"], mat_steel=mats["dark_steel"], mat_blade_led=mats["bb_magenta"],
        bm_truss=bm_truss, bm_catwalk_deck=bm_catwalk_deck,
        u_repeat=1.3, v_repeat=1.4, u_offset=0.18, add_blade_fin=True, segs=24,
    )

    create_mesh_obj("TS1_JumbotronTrussScaffolds", bm_truss, mats["dark_steel"], smooth=True, uv_scale=0.20, seamfree_uv=True)
    create_mesh_obj("TS1_JumbotronCatwalks", bm_catwalk_deck, mats["dark_steel"], smooth=False, uv_scale=0.20)
    create_mesh_obj("TS1_JumbotronBrushedTrim", bm_brushed_trim, mats["brushed_steel"], smooth=True, uv_scale=0.20, seamfree_uv=True)


def build_nye_ball_and_flagpole(mats):
    """
    Build the iconic Rooftop New Year's Eve Steel Flagpole (Z=111..126m) carrying the
    glowing multifaceted Waterford-crystal geodesic Times Square Ball!
    """
    bx, by = 0.0, -11.2
    z_base = 110.8
    z_top = 126.0
    z_ball = 122.0
    ball_r = 2.15

    # 1. Heavy structural steel base pedestal & technician gantry ring (Z=110.8..113.5m)
    add_cylinder("TS1_NYE_BasePedestal", radius=2.15, depth=1.15, center=(bx, by, z_base + 0.58), mat=mats["dark_steel"], segments=24, bevel=0.08)
    add_cylinder("TS1_NYE_TechDeck", radius=2.85, depth=0.24, center=(bx, by, z_base + 2.35), mat=mats["dark_steel"], segments=28, bevel=0.04)

    # 2. Stepped Tapered Steel Flagpole (Z=111..126m, 28 segments)
    add_tapered_cylinder("TS1_NYE_MastLower", r1=0.42, r2=0.30, depth=6.5, center=(bx, by, 114.25), mat=mats["brushed_steel"], segments=28)
    add_tapered_cylinder("TS1_NYE_MastUpper", r1=0.28, r2=0.15, depth=8.5, center=(bx, by, 121.75), mat=mats["brushed_steel"], segments=28)
    for z_col, r_col in [(113.5, 0.60), (117.5, 0.48), (119.5, 0.52), (124.4, 0.38), (125.7, 0.26)]:
        add_cylinder(f"TS1_NYE_Collar_{int(z_col)}", radius=r_col, depth=0.24, center=(bx, by, z_col), mat=mats["brushed_steel"], segments=24, bevel=0.03)

    # 3. Open Steel Lattice Buttresses, Ball-Drop Guide Rails & Swept Circular Guardrail
    bm_mast_steel = bmesh.new()
    for i in range(4):
        ang = math.radians(45 + i * 90)
        p_roof = (bx + math.cos(ang) * 4.0, by + math.sin(ang) * 4.0, z_base)
        p_mast = (bx + math.cos(ang) * 0.40, by + math.sin(ang) * 0.40, z_base + 5.8)
        p_mid = (bx + math.cos(ang) * 2.2, by + math.sin(ang) * 2.2, z_base + 2.40)
        bm_add_strut(bm_mast_steel, p_roof, p_mast, 0.16, segs=6)
        bm_add_strut(bm_mast_steel, p_mid, (bx + math.cos(ang) * 0.40, by + math.sin(ang) * 0.40, z_base + 2.40), 0.11, segs=6)

    cage_r = 0.72
    for i in range(3):
        a0 = math.radians(i * 120 + 30)
        a1 = math.radians((i + 1) * 120 + 30)
        p0_b = (bx + math.cos(a0) * cage_r, by + math.sin(a0) * cage_r, z_base + 0.8)
        p0_t = (bx + math.cos(a0) * cage_r, by + math.sin(a0) * cage_r, z_ball - ball_r - 0.1)
        bm_add_strut(bm_mast_steel, p0_b, p0_t, 0.075, segs=6)
        for step in range(6):
            zs0 = z_base + 1.0 + step * 1.40
            zs1 = zs0 + 1.40
            bm_add_strut(
                bm_mast_steel,
                (bx + math.cos(a0) * cage_r, by + math.sin(a0) * cage_r, zs0),
                (bx + math.cos(a1) * cage_r, by + math.sin(a1) * cage_r, zs1),
                0.045,
                segs=5,
            )

    # Swept circular guardrails around technician deck (24-seg continuous circles!)
    n_g = 24
    g_r = 2.78
    ring_top = [Vector((bx + math.cos(2 * math.pi * i / n_g) * g_r, by + math.sin(2 * math.pi * i / n_g) * g_r, z_base + 3.50)) for i in range(n_g)]
    ring_mid = [Vector((bx + math.cos(2 * math.pi * i / n_g) * g_r, by + math.sin(2 * math.pi * i / n_g) * g_r, z_base + 2.98)) for i in range(n_g)]
    bm_add_swept_tube(bm_mast_steel, ring_top, 0.05, radial_segs=6, closed=True)
    bm_add_swept_tube(bm_mast_steel, ring_mid, 0.038, radial_segs=6, closed=True)
    for i in range(0, n_g, 2):
        p = ring_top[i]
        bm_add_strut(bm_mast_steel, (p.x, p.y, z_base + 2.40), (p.x, p.y, z_base + 3.52), 0.05, segs=6)

    # Rooftop NYE countdown gantry frame behind flagpole base
    bm_add_strut(bm_mast_steel, (bx - 3.8, by + 1.8, z_base), (bx - 3.8, by + 1.8, z_base + 5.4), 0.18, segs=6)
    bm_add_strut(bm_mast_steel, (bx + 3.8, by + 1.8, z_base), (bx + 3.8, by + 1.8, z_base + 5.4), 0.18, segs=6)
    bm_add_strut(bm_mast_steel, (bx - 3.8, by + 1.8, z_base + 5.4), (bx + 3.8, by + 1.8, z_base + 5.4), 0.18, segs=6)
    bm_add_strut(bm_mast_steel, (bx - 3.8, by + 1.8, z_base + 3.2), (bx + 3.8, by + 1.8, z_base + 3.2), 0.14, segs=6)
    create_mesh_obj("TS1_NYE_MastStructure", bm_mast_steel, mats["dark_steel"], smooth=True, uv_scale=0.20, seamfree_uv=True)

    add_beveled_box("TS1_NYE_CountdownBar", (7.2, 0.48, 1.85), (bx, by + 1.65, z_base + 4.3), mats["bb_gold"], bevel=0.06, segs=2, uv_scale=0.14)

    # 4. THE GLOWING MULTIFACETED CRYSTAL TIMES SQUARE BALL (Z=122.0m, diameter 4.3m)
    bm_ball = bmesh.new()
    bmesh.ops.create_icosphere(bm_ball, subdivisions=2, radius=ball_r)
    ret = bmesh.ops.poke(bm_ball, faces=list(bm_ball.faces))
    for v in ret["verts"]:
        v.co = v.co.normalized() * (ball_r * 1.08)
    bmesh.ops.translate(bm_ball, verts=bm_ball.verts, vec=Vector((bx, by, z_ball)))
    create_mesh_obj("TS1_NYE_CrystalBall", bm_ball, mats["crystal_ball"], smooth=False, uv_scale=0.35)

    # Continuous swept brushed-steel geodesic armature rings cradling the crystal ball (28-seg smooth!)
    bm_rings = bmesh.new()
    ring_segs = 28
    ring_r = ball_r * 1.06
    ring_rots = [
        Matrix.Identity(4),
        Matrix.Rotation(math.radians(90), 4, "X"),
        Matrix.Rotation(math.radians(90), 4, "Y"),
        Matrix.Rotation(math.radians(45), 4, "X") @ Matrix.Rotation(math.radians(45), 4, "Y"),
    ]
    for rmat in ring_rots:
        pts_r = [
            rmat @ Vector((math.cos(2 * math.pi * i / ring_segs) * ring_r, math.sin(2 * math.pi * i / ring_segs) * ring_r, 0.0)) + Vector((bx, by, z_ball))
            for i in range(ring_segs)
        ]
        bm_add_swept_tube(bm_rings, pts_r, 0.055, radial_segs=6, closed=True)
    create_mesh_obj("TS1_NYE_BallArmature", bm_rings, mats["brushed_steel"], smooth=True, uv_scale=0.25, seamfree_uv=True)

    # Top glowing crystal beacon finial & lightning spire tip (Z=126.0m)
    bm_tip = bmesh.new()
    bmesh.ops.create_icosphere(bm_tip, subdivisions=2, radius=0.40)
    bmesh.ops.translate(bm_tip, verts=bm_tip.verts, vec=Vector((bx, by, z_top + 0.12)))
    create_mesh_obj("TS1_NYE_TipBeacon", bm_tip, mats["crystal_ball"], smooth=False, uv_scale=0.5)
    add_tapered_cylinder("TS1_NYE_LightningRod", r1=0.065, r2=0.015, depth=1.0, center=(bx, by, z_top + 0.85), mat=mats["brushed_steel"], segments=24)


def build_tkts_red_steps(mats):
    """
    Build the iconic Father Duffy Square Glowing Translucent Red Glass TKTS Steps
    at Y = -62m (north across the bowtie plaza):
      - Beveled dark granite island plinth + perimeter bollards
      - 27 individually beveled glowing translucent ruby-red glass steps rising 0..6.0m
        from south (Y=-53.6m, facing One Times Square) up to north viewing terrace (Y=-70.4m)
      - Sleek cantilevered brushed-steel & dark-steel structural soffit underside + steel girder ribs
      - Recessed dark-steel & glass TKTS ticket pavilion with 6 illuminated ticket windows
      - Brushed stainless-steel & translucent ruby glass guardrails along sides & upper terrace
    """
    y_bot = -53.6
    y_crest = -68.2
    y_north = -70.4
    z_plinth = 0.22
    z_top = 6.00
    n_steps = 27

    w_south = 18.2
    w_north = 16.0

    def tkts_half_w(y: float) -> float:
        t = (y_bot - y) / (y_bot - y_north)
        t = max(0.0, min(1.0, t))
        return 0.5 * (w_south + t * (w_north - w_south))

    # 1. Beveled Dark Granite Father Duffy Square Island Plinth (Z=0..0.22m)
    plinth_pts = [
        (-w_south * 0.5 - 1.5, y_bot + 1.6),
        (w_south * 0.5 + 1.5, y_bot + 1.6),
        (w_north * 0.5 + 1.5, y_north - 1.8),
        (-w_north * 0.5 - 1.5, y_north - 1.8),
    ]
    add_extruded_polygon("TKTS_GranitePlinth", plinth_pts, 0.0, z_plinth, mats["granite"], bevel=0.08, uv_scale=0.12)

    # 2. 27 Glowing Translucent Ruby-Red Glass Steps + Elevated Viewing Terrace (Z=0.22..6.0m)
    bm_ruby = bmesh.new()
    step_dy = (y_bot - y_crest) / n_steps
    step_dz = (z_top - z_plinth) / n_steps

    for i in range(n_steps):
        ys = y_bot - i * step_dy
        yn = ys - step_dy - 0.04
        zb = z_plinth + i * step_dz
        zt = zb + step_dz
        hw_s = tkts_half_w(ys)
        hw_n = tkts_half_w(yn)

        slab_thick = 0.095
        verts_r = [
            bm_ruby.verts.new((-hw_s, ys, zb)),
            bm_ruby.verts.new((hw_s, ys, zb)),
            bm_ruby.verts.new((hw_n, yn, zb)),
            bm_ruby.verts.new((-hw_n, yn, zb)),
            bm_ruby.verts.new((-hw_s, ys, zt - slab_thick)),
            bm_ruby.verts.new((hw_s, ys, zt - slab_thick)),
            bm_ruby.verts.new((hw_n, yn, zt - slab_thick)),
            bm_ruby.verts.new((-hw_n, yn, zt - slab_thick)),
        ]
        for face_ids in [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7), (3, 2, 1, 0)]:
            bm_ruby.faces.new([verts_r[idx] for idx in face_ids])

        ys_nose = ys + 0.04
        hw_sn = tkts_half_w(ys_nose)
        verts_t = [
            bm_ruby.verts.new((-hw_sn, ys_nose, zt - slab_thick)),
            bm_ruby.verts.new((hw_sn, ys_nose, zt - slab_thick)),
            bm_ruby.verts.new((hw_n, yn, zt - slab_thick)),
            bm_ruby.verts.new((-hw_n, yn, zt - slab_thick)),
            bm_ruby.verts.new((-hw_sn, ys_nose, zt)),
            bm_ruby.verts.new((hw_sn, ys_nose, zt)),
            bm_ruby.verts.new((hw_n, yn, zt)),
            bm_ruby.verts.new((-hw_n, yn, zt)),
        ]
        for face_ids in [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7), (3, 2, 1, 0)]:
            bm_ruby.faces.new([verts_t[idx] for idx in face_ids])

    # Elevated Upper Ruby-Glass Viewing Terrace Platform (Y=-68.2..-70.4m, Z=5.65..6.0m)
    hw_c = tkts_half_w(y_crest)
    hw_nt = tkts_half_w(y_north)
    vt_plat = [
        bm_ruby.verts.new((-hw_c, y_crest + 0.04, z_top - 0.36)),
        bm_ruby.verts.new((hw_c, y_crest + 0.04, z_top - 0.36)),
        bm_ruby.verts.new((hw_nt, y_north, z_top - 0.36)),
        bm_ruby.verts.new((-hw_nt, y_north, z_top - 0.36)),
        bm_ruby.verts.new((-hw_c, y_crest + 0.04, z_top)),
        bm_ruby.verts.new((hw_c, y_crest + 0.04, z_top)),
        bm_ruby.verts.new((hw_nt, y_north, z_top)),
        bm_ruby.verts.new((-hw_nt, y_north, z_top)),
    ]
    for face_ids in [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7), (3, 2, 1, 0)]:
        bm_ruby.faces.new([vt_plat[idx] for idx in face_ids])

    # Glowing ruby-red glass side cheek stringers framing both sloped flanks
    for sx in (-1.0, 1.0):
        p0_x = sx * (tkts_half_w(y_bot) + 0.09)
        p1_x = sx * (tkts_half_w(y_crest) + 0.09)
        p2_x = sx * (tkts_half_w(y_north) + 0.09)
        in_dx = -sx * 0.18
        vs = [
            bm_ruby.verts.new((p0_x, y_bot, z_plinth)),
            bm_ruby.verts.new((p1_x, y_crest, z_top - 0.60)),
            bm_ruby.verts.new((p2_x, y_north, z_top - 0.60)),
            bm_ruby.verts.new((p2_x, y_north, z_top + 0.06)),
            bm_ruby.verts.new((p1_x, y_crest, z_top + 0.06)),
            bm_ruby.verts.new((p0_x, y_bot, z_plinth + 0.45)),
        ]
        vs_in = [bm_ruby.verts.new((v.co.x + in_dx, v.co.y, v.co.z)) for v in vs]
        if sx > 0:
            bm_ruby.faces.new(vs)
            bm_ruby.faces.new(list(reversed(vs_in)))
        else:
            bm_ruby.faces.new(list(reversed(vs)))
            bm_ruby.faces.new(vs_in)
        for k in range(len(vs)):
            kn = (k + 1) % len(vs)
            if sx > 0:
                bm_ruby.faces.new([vs[kn], vs[k], vs_in[k], vs_in[kn]])
            else:
                bm_ruby.faces.new([vs[k], vs[kn], vs_in[kn], vs_in[k]])

    create_mesh_obj("TKTS_RubyGlassSteps", bm_ruby, mats["tkts_ruby"], smooth=False, uv_scale=0.18)

    # 3. Sleek Cantilevered Brushed-Steel Underside, Fascia Cheeks & Structural Girder Ribs
    bm_steel_under = bmesh.new()
    bm_steel_ribs = bmesh.new()
    soffit_thick = 0.28
    y_s0 = y_bot - 0.5
    w0 = tkts_half_w(y_s0) - 0.04
    w1 = tkts_half_w(y_crest) - 0.04
    w2 = tkts_half_w(y_north) - 0.04

    v_sof = [
        bm_steel_under.verts.new((-w0, y_s0, z_plinth)),
        bm_steel_under.verts.new((w0, y_s0, z_plinth)),
        bm_steel_under.verts.new((w1, y_crest, z_top - 0.65)),
        bm_steel_under.verts.new((-w1, y_crest, z_top - 0.65)),
        bm_steel_under.verts.new((-w0, y_s0, z_plinth + soffit_thick)),
        bm_steel_under.verts.new((w0, y_s0, z_plinth + soffit_thick)),
        bm_steel_under.verts.new((w1, y_crest, z_top - 0.65 + soffit_thick)),
        bm_steel_under.verts.new((-w1, y_crest, z_top - 0.65 + soffit_thick)),
    ]
    for face_ids in [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7), (3, 2, 1, 0)]:
        bm_steel_under.faces.new([v_sof[idx] for idx in face_ids])

    v_can = [
        bm_steel_under.verts.new((-w1, y_crest, z_top - 0.65)),
        bm_steel_under.verts.new((w1, y_crest, z_top - 0.65)),
        bm_steel_under.verts.new((w2, y_north - 0.18, z_top - 0.65)),
        bm_steel_under.verts.new((-w2, y_north - 0.18, z_top - 0.65)),
        bm_steel_under.verts.new((-w1, y_crest, z_top - 0.35)),
        bm_steel_under.verts.new((w1, y_crest, z_top - 0.35)),
        bm_steel_under.verts.new((w2, y_north - 0.18, z_top - 0.35)),
        bm_steel_under.verts.new((-w2, y_north - 0.18, z_top - 0.35)),
    ]
    for face_ids in [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7), (3, 2, 1, 0)]:
        bm_steel_under.faces.new([v_can[idx] for idx in face_ids])

    # Triangular sculpted brushed-steel architectural cheek walls enclosing the lower stair wedge
    for sx in (-1.0, 1.0):
        px0 = sx * (tkts_half_w(y_s0) - 0.14)
        px1 = sx * (tkts_half_w(-61.2) - 0.14)
        z_mid = z_plinth + ((y_s0 - (-61.2)) / (y_s0 - y_crest)) * (z_top - 0.65 - z_plinth)
        in_x = -sx * 0.25
        v_tri = [
            bm_steel_under.verts.new((px0, y_s0, z_plinth)),
            bm_steel_under.verts.new((px1, -61.2, z_plinth)),
            bm_steel_under.verts.new((px1, -61.2, z_mid)),
        ]
        v_tri_in = [bm_steel_under.verts.new((v.co.x + in_x, v.co.y, v.co.z)) for v in v_tri]
        if sx > 0:
            bm_steel_under.faces.new(v_tri)
            bm_steel_under.faces.new(list(reversed(v_tri_in)))
        else:
            bm_steel_under.faces.new(list(reversed(v_tri)))
            bm_steel_under.faces.new(v_tri_in)
        for k in range(3):
            kn = (k + 1) % 3
            if sx > 0:
                bm_steel_under.faces.new([v_tri[kn], v_tri[k], v_tri_in[k], v_tri_in[kn]])
            else:
                bm_steel_under.faces.new([v_tri[k], v_tri[kn], v_tri_in[kn], v_tri_in[k]])

    for rx_i in range(7):
        frac = -1.0 + (rx_i / 6.0) * 2.0
        p_lo = Vector((frac * (w0 - 0.35), y_s0 - 0.2, z_plinth + 0.05))
        p_hi = Vector((frac * (w1 - 0.35), y_crest, z_top - 0.72))
        p_end = Vector((frac * (w2 - 0.35), y_north - 0.08, z_top - 0.72))
        bm_add_strut(bm_steel_ribs, p_lo, p_hi, 0.16, segs=6)
        bm_add_strut(bm_steel_ribs, p_hi, p_end, 0.15, segs=6)

    for ty in [-57.0, -60.5, -64.0, -67.5, -69.6]:
        hw_t = tkts_half_w(ty) - 0.22
        if ty > y_crest:
            frac_y = (y_s0 - ty) / (y_s0 - y_crest)
            tz = z_plinth + frac_y * (z_top - 0.65 - z_plinth) - 0.10
        else:
            tz = z_top - 0.75
        bm_add_strut(bm_steel_ribs, (-hw_t, ty, tz), (hw_t, ty, tz), 0.12, segs=6)

    for sx in (-1.0, 1.0):
        for cy_pos in (-65.5, -69.2):
            hw_c_col = tkts_half_w(cy_pos) - 0.75
            top_z = (z_top - 0.72) if cy_pos <= y_crest else (z_plinth + ((y_s0 - cy_pos) / (y_s0 - y_crest)) * (z_top - 0.65 - z_plinth))
            bm_add_strut(bm_steel_ribs, (sx * (hw_c_col - 0.45), cy_pos, z_plinth), (sx * hw_c_col, cy_pos, top_z), 0.22, segs=12)

    create_mesh_obj("TKTS_SteelUnderside", bm_steel_under, mats["brushed_steel"], smooth=False, uv_scale=0.14)
    create_mesh_obj("TKTS_SteelRibs", bm_steel_ribs, mats["brushed_steel"], smooth=True, uv_scale=0.16, seamfree_uv=True)

    # 4. Recessed TKTS Ticket Pavilion tucked beneath the cantilevered north stairs
    booth_pts = [
        (-6.2, -60.8),
        (6.2, -60.8),
        (6.8, -63.0),
        (6.5, -68.8),
        (-6.5, -68.8),
        (-6.8, -63.0),
    ]
    add_extruded_polygon("TKTS_BoothShell", booth_pts, z_plinth, 3.85, mats["dark_steel"], bevel=0.14, uv_scale=0.14)
    add_beveled_box("TKTS_TicketWindowsNorth", (11.6, 0.28, 2.25), (0.0, -68.86, 1.95), mats["ticket_glow"], bevel=0.04, uv_scale=0.28)
    add_beveled_box("TKTS_TicketWindowsEast", (0.28, 4.4, 2.15), (6.65, -65.8, 1.95), mats["ticket_glow"], bevel=0.04, uv_scale=0.28)
    add_beveled_box("TKTS_TicketWindowsWest", (0.28, 4.4, 2.15), (-6.65, -65.8, 1.95), mats["ticket_glow"], bevel=0.04, uv_scale=0.28)

    add_beveled_box("TKTS_HeaderFasciaNorth", (12.2, 0.35, 0.65), (0.0, -69.02, 3.48), mats["tkts_ruby"], bevel=0.05, uv_scale=0.22)
    add_beveled_box("TKTS_HeaderFasciaEast", (0.35, 5.2, 0.60), (6.78, -65.8, 3.48), mats["tkts_ruby"], bevel=0.05, uv_scale=0.22)
    add_beveled_box("TKTS_HeaderFasciaWest", (0.35, 5.2, 0.60), (-6.78, -65.8, 3.48), mats["tkts_ruby"], bevel=0.05, uv_scale=0.22)

    bm_booth_trim = bmesh.new()
    bm_booth_bollards = bmesh.new()
    for i in range(7):
        mx = -5.7 + (i / 6.0) * 11.4
        bm_add_box(bm_booth_trim, (mx, -68.96, 1.95), (0.14, 0.24, 2.35))
    bm_add_box(bm_booth_trim, (0.0, -69.16, 1.05), (12.0, 0.62, 0.12))
    for bx_i in range(9):
        bx = -8.5 + (bx_i / 8.0) * 17.0
        m = Matrix.Translation((bx, y_north - 1.45, z_plinth + 0.45))
        bmesh.ops.create_cone(bm_booth_bollards, cap_ends=True, segments=24, radius1=0.12, radius2=0.11, depth=0.9, matrix=m)
    create_mesh_obj("TKTS_BoothSteelTrim", bm_booth_trim, mats["brushed_steel"], smooth=False, uv_scale=0.20)
    create_mesh_obj("TKTS_PlazaBollards", bm_booth_bollards, mats["brushed_steel"], smooth=True, uv_scale=0.20, seamfree_uv=True)

    # 5. Sleek Stainless-Steel & Translucent Ruby-Tinted Glass Guardrails
    bm_rails = bmesh.new()
    bm_gpan = bmesh.new()
    rail_h = 1.15

    for sx in (-1.0, 1.0):
        p0 = Vector((sx * (tkts_half_w(y_bot) - 0.08), y_bot, z_plinth + 0.35))
        p1 = Vector((sx * (tkts_half_w(y_crest) - 0.08), y_crest, z_top))
        p2 = Vector((sx * (tkts_half_w(y_north) - 0.08), y_north + 0.08, z_top))
        bm_add_swept_tube(bm_rails, [p0 + Vector((0, 0, rail_h)), p1 + Vector((0, 0, rail_h)), p2 + Vector((0, 0, rail_h))], 0.055, radial_segs=8)
        for k in range(8):
            t = k / 7.0
            pm = p0.lerp(p1, t)
            bm_add_strut(bm_rails, pm, pm + Vector((0, 0, rail_h)), 0.04, segs=6)
        bm_add_strut(bm_rails, p2, p2 + Vector((0, 0, rail_h)), 0.045, segs=6)

        bm_gpan.faces.new([
            bm_gpan.verts.new(p0 + Vector((0, 0, 0.08))),
            bm_gpan.verts.new(p1 + Vector((0, 0, 0.08))),
            bm_gpan.verts.new(p1 + Vector((0, 0, rail_h - 0.06))),
            bm_gpan.verts.new(p0 + Vector((0, 0, rail_h - 0.06))),
        ])
        bm_gpan.faces.new([
            bm_gpan.verts.new(p1 + Vector((0, 0, 0.08))),
            bm_gpan.verts.new(p2 + Vector((0, 0, 0.08))),
            bm_gpan.verts.new(p2 + Vector((0, 0, rail_h - 0.06))),
            bm_gpan.verts.new(p1 + Vector((0, 0, rail_h - 0.06))),
        ])

    hw_nr = tkts_half_w(y_north) - 0.08
    p_nw = Vector((-hw_nr, y_north + 0.08, z_top))
    p_ne = Vector((hw_nr, y_north + 0.08, z_top))
    bm_add_strut(bm_rails, p_nw + Vector((0, 0, rail_h)), p_ne + Vector((0, 0, rail_h)), 0.055, segs=8)
    bm_add_strut(bm_rails, p_nw + Vector((0, 0, 0.14)), p_ne + Vector((0, 0, 0.14)), 0.04, segs=6)
    for k in range(9):
        t = k / 8.0
        pm = p_nw.lerp(p_ne, t)
        bm_add_strut(bm_rails, pm, pm + Vector((0, 0, rail_h)), 0.042, segs=6)
    bm_gpan.faces.new([
        bm_gpan.verts.new(p_nw + Vector((0, 0, 0.12))),
        bm_gpan.verts.new(p_ne + Vector((0, 0, 0.12))),
        bm_gpan.verts.new(p_ne + Vector((0, 0, rail_h - 0.06))),
        bm_gpan.verts.new(p_nw + Vector((0, 0, rail_h - 0.06))),
    ])

    create_mesh_obj("TKTS_StainlessGuardrails", bm_rails, mats["brushed_steel"], smooth=True, uv_scale=0.25, seamfree_uv=True)
    create_mesh_obj("TKTS_GuardGlassPanels", bm_gpan, mats["tkts_guard_glass"], smooth=False, uv_scale=0.20)


def render_hero_wide_inspection(render_png: str):
    """
    Re-shoot inspection PNG with architectural wide framing & twilight Manhattan backdrop
    so BOTH the full 126m One Times Square + NYE Crystal Ball AND the glowing Red Glass
    TKTS Steps at Y=-62m are framed crisply with zero clipping!
    """
    scene = bpy.context.scene
    if scene.world and scene.world.node_tree:
        bg = scene.world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs[0].default_value = (0.04, 0.07, 0.15, 1.0)
            bg.inputs[1].default_value = 0.75

    cam_obj = scene.camera
    if cam_obj and cam_obj.data:
        cam_obj.data.lens = 28.0
        cam_obj.location = Vector((108.0, -138.0, 56.0))
        target = Vector((0.0, -24.0, 54.0))
        cam_obj.rotation_euler = (target - cam_obj.location).to_track_quat("-Z", "Y").to_euler()

    scene.render.resolution_x = 768
    scene.render.resolution_y = 576
    scene.render.filepath = render_png
    bpy.ops.render.render(write_still=True)


def report_glb_breakdown(glb_path: str):
    """Print exact GLB total, image vs geometry byte breakdown for strict disk discipline."""
    with open(glb_path, "rb") as f:
        data = f.read()
    jlen = struct.unpack("<I", data[12:16])[0]
    g = json.loads(data[20 : 20 + jlen])
    bvs = g.get("bufferViews", [])
    imgs = g.get("images", [])
    img_bytes = sum(bvs[im["bufferView"]]["byteLength"] for im in imgs if "bufferView" in im)
    tot_kb = len(data) / 1024.0
    img_kb = img_bytes / 1024.0
    geo_kb = (len(data) - img_bytes) / 1024.0
    print(f"[GLB STATS] Total={tot_kb:.1f} KB | Images({len(imgs)})={img_kb:.1f} KB | Geo+JSON={geo_kb:.1f} KB")
    top_imgs = sorted(
        [(im.get("name", "?"), bvs[im["bufferView"]]["byteLength"] / 1024.0) for im in imgs if "bufferView" in im],
        key=lambda x: -x[1],
    )[:8]
    print("[TOP IMAGES KB]", [(n, round(kb, 1)) for n, kb in top_imgs])
    # Top meshes by vertex count
    accs = g.get("accessors", [])
    mesh_verts = []
    for m in g.get("meshes", []):
        vcount = sum(accs[p["attributes"]["POSITION"]]["count"] for p in m.get("primitives", []) if "POSITION" in p.get("attributes", {}))
        mesh_verts.append((m.get("name", "?"), vcount))
    print("[TOP MESHES VERTS]", sorted(mesh_verts, key=lambda x: -x[1])[:8])


def build():
    clear_scene()
    mats = build_materials()

    # 1. Iconic trapezoidal One Times Square architectural core (Z=0..111m)
    build_tower_core(mats)

    # 2. 10 distinct multi-layered protruding curved & angled glowing LED Jumbotrons
    build_all_ten_jumbotrons(mats)

    # 3. Rooftop New Year's Eve steel flagpole (Z=111..126m) & glowing crystal Times Square Ball
    build_nye_ball_and_flagpole(mats)

    # 4. Iconic glowing translucent Red Glass TKTS Steps at Y=-62m (north across bowtie plaza)
    build_tkts_red_steps(mats)

    # Export compressed GLB via shared pipeline (and run standard inspection pass)
    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)
    # Re-frame inspection shot so 126m NYE Ball + 10 Jumbotrons + Y=-62m TKTS Steps all show cleanly
    render_hero_wide_inspection(RENDER_PNG)
    report_glb_breakdown(OUT_GLB)


if __name__ == "__main__":
    build()
