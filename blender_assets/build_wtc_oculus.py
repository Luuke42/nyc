"""
Film-Reference 1:1 WTC Transportation Hub Oculus (Santiago Calatrava)
Super Hero New York — Blender 5.3 AAA Asset Builder

Dimensions (Blender Z-up, 1 unit = 1.000 meter):
  - Length (X, East-West):  106.0 m  (-53.0 to +53.0)
  - Width  (Y, North-South): 35.0 m  (-17.5 to +17.5)
  - Height (Z, Up):          49.0 m  (  0.0 to +49.0)

Architectural highlights:
  - 44 individually arched & splayed white beveled steel structural ribs (22 pairs North/South)
    sweeping from sculpted steel base pedestals on the eye-shaped travertine podium, curving
    inward to the cathedral vault shoulder and flaring skyward to jagged beveled wingtips at Z=49m.
  - 44 inner cathedral vault arch branches + diagonal wing-root braces framing the central
    longitudinal "Wedge of Light" skylight spine.
  - Recessed reflective curved skylight glass bays between every pair of ribs with crisp 3D
    horizontal tie-beams, purlins, shoulder ring girder, lower wing tension bars, and mullions.
  - True 3D glowing warm Italian travertine interior concourse (polished marble floor, dual
    cantilevered curved mezzanine balconies, backlit arcade galleries, golden cove uplights)
    visible through the semi-transparent reflective skylight glazing.
  - Multi-tiered eye-shaped (vesica-piscis) travertine marble & granite podium base with sleek
    curved East & West monumental glazed entrance portals, cantilevered awnings, curved stairs,
    and brushed-steel architectural bollards.
"""

import math
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix
from _common import (
    clear_scene,
    make_pbr_material,
    finalize_mesh,
    join_by_material_or_export,
    _array_to_blender_image,
    _height_to_normal_rgba,
)


# ---------------------------------------------------------------------------
# Exact 1:1 Architectural Constants (meters)
# ---------------------------------------------------------------------------
LENGTH = 106.0
WIDTH = 35.0
HEIGHT = 49.0
HALF_L = LENGTH * 0.5   # 53.0 m
HALF_W = WIDTH * 0.5    # 17.5 m
NUM_PAIRS = 22          # 22 pairs = 44 individual ribs (North + South)
RIB_SPAN_X = 46.0       # Rib pairs span X in [-46.0, +46.0]


# ---------------------------------------------------------------------------
# Parametric Architectural Curves (Calatrava Eye Planform & Rib Splines)
# ---------------------------------------------------------------------------
def eye_polygon_2d(rx: float, ry: float, segments: int = 48, power: float = 1.24):
    """Smooth vesica-piscis / eye-shaped planform polygon in XY plane."""
    pts = []
    for k in range(segments):
        th = (2.0 * math.pi * k) / segments
        x = rx * math.cos(th)
        s = math.sin(th)
        y = ry * math.copysign(abs(s) ** power, s)
        pts.append((x, y))
    return pts


def cubic_bezier(p0: Vector, p1: Vector, p2: Vector, p3: Vector, u: float) -> Vector:
    iu = 1.0 - u
    return (
        p0 * (iu * iu * iu)
        + p1 * (3.0 * iu * iu * u)
        + p2 * (3.0 * iu * u * u)
        + p3 * (u * u * u)
    )


def rib_params(i: int):
    """Compute exact geometric parameters for rib pair index i in [0..NUM_PAIRS-1]."""
    s = -1.0 + 2.0 * i / (NUM_PAIRS - 1)  # -1..+1
    x_base = RIB_SPAN_X * s

    # Eye planform width scale along X
    e = max(0.32, (1.0 - (x_base / 50.8) ** 2) ** 0.62)

    # Normalized height envelope so central pairs (i=10, 11) hit exact Z=49.00m
    x_center_ref = RIB_SPAN_X * (1.0 / (NUM_PAIRS - 1))
    ref_env = (1.0 - (x_center_ref / 50.6) ** 2) ** 0.65
    raw_env = max(0.05, (1.0 - (x_base / 50.6) ** 2) ** 0.65)
    h_norm = min(1.0, raw_env / ref_env)

    # Sweeping dove-wing crest height (centerline 48.96m + oblique tip cap = exact 49.00m)
    z_tip = 18.5 + (48.96 - 18.5) * (h_norm ** 1.10)
    z_waist = 12.2 + 13.6 * (h_norm ** 1.05)          # ~25.8 m at center, ~16.2 m at ends
    z_spine = z_waist + 4.9 * (0.42 + 0.58 * h_norm)  # ~30.7 m at center, ~19.2 m at ends

    y_foot = 13.5 * e
    y_belly_ctrl = 16.0 * e
    y_waist = 5.4 * (0.30 + 0.70 * e)
    y_tip = 17.16 * (0.42 + 0.58 * e)  # With outer blade flange -> exact +/-17.50m width
    y_spine = 2.05 * (0.35 + 0.65 * e)

    return {
        "s": s,
        "x_base": x_base,
        "e": e,
        "h_norm": h_norm,
        "z_tip": z_tip,
        "z_waist": z_waist,
        "z_spine": z_spine,
        "y_foot": y_foot,
        "y_belly_ctrl": y_belly_ctrl,
        "y_waist": y_waist,
        "y_tip": y_tip,
        "y_spine": y_spine,
    }


def eval_rib_centerline(i: int, side: int, t: float) -> Vector:
    """
    Evaluate 3D centerline point on rib (i, side in {-1, +1}) at t in [0, 1].
    t in [0.0, 0.50]: Curved vaulted nave rib from travertine podium to shoulder waist.
    t in [0.50, 1.0]: Proud soaring outward-splayed cantilevered steel wing blade to Z=49m.
    Exact C1 vertical tangent continuity at t = 0.50.
    """
    p = rib_params(i)
    z0 = 1.90
    zw = p["z_waist"]
    zt = p["z_tip"]
    yf = p["y_foot"]
    yb = p["y_belly_ctrl"]
    yw = p["y_waist"]
    yt = p["y_tip"]

    if t <= 0.50:
        u = t / 0.50
        b0 = Vector((0.0, yf, z0))
        b1 = Vector((0.0, yb, z0 + 0.34 * (zw - z0)))
        b2 = Vector((0.0, yw, zw - 0.30 * (zw - z0)))
        b3 = Vector((0.0, yw, zw))
        pt = cubic_bezier(b0, b1, b2, b3, u)
        x = p["x_base"]
    else:
        u = (t - 0.50) / 0.50
        # Proud straighter architectural wing flare (crisp Calatrava blade rake ~61 deg)
        c0 = Vector((0.0, yw, zw))
        c1 = Vector((0.0, yw + 0.10 * (yt - yw), zw + 0.30 * (zt - zw)))
        c2 = Vector((0.0, yw + 0.58 * (yt - yw), zw + 0.67 * (zt - zw)))
        c3 = Vector((0.0, yt, zt))
        pt = cubic_bezier(c0, c1, c2, c3, u)
        # Subtle primary-feather sweep toward East & West ends
        x = p["x_base"] + 1.35 * (p["s"] ** 3) * (u ** 1.35)

    return Vector((x, side * pt.y, pt.z))


def eval_inner_arch(i: int, side: int, u: float) -> Vector:
    """Inner cathedral arch branch curving from rib shoulder (t=0.44) to central skylight spine."""
    p = rib_params(i)
    p_start = eval_rib_centerline(i, side, 0.44)
    p_end = Vector((p["x_base"], side * p["y_spine"], p["z_spine"]))
    c1 = Vector((p["x_base"], side * (abs(p_start.y) * 0.72), p_start.z + (p_end.z - p_start.z) * 0.58))
    c2 = Vector((p["x_base"], side * (p["y_spine"] + (abs(p_start.y) - p["y_spine"]) * 0.32), p_end.z - 0.35))
    return cubic_bezier(p_start, c1, c2, p_end, u)


def eval_glass_point(i: int, side: int, t: float, recess: float = 0.60) -> Vector:
    """Point along recessed curved skylight glass envelope corresponding to rib (i, side)."""
    if t <= 0.48:
        p0 = eval_rib_centerline(i, side, max(0.0, t - 0.015))
        p1 = eval_rib_centerline(i, side, min(0.50, t + 0.015))
        tan = (p1 - p0).normalized()
        n_in = Vector((0.0, -side * tan.z, side * tan.y))
        pc = eval_rib_centerline(i, side, t)
        if n_in.y * side > 0:
            n_in = -n_in
        return pc + n_in.normalized() * recess
    else:
        u = (t - 0.48) / (0.85 - 0.48)
        pa = eval_inner_arch(i, side, u)
        return pa + Vector((0.0, -side * 0.14, -0.22))


# ---------------------------------------------------------------------------
# Ultra-Clean Compact PBR Materials (tex_size=256, crisp & PNG-friendly!)
# ---------------------------------------------------------------------------
def _make_clean_pbr(
    name: str,
    alb: np.ndarray,
    rgh: np.ndarray,
    height: np.ndarray,
    metallic: float = 0.05,
    normal_strength: float = 0.80,
    emi: np.ndarray = None,
    emi_strength: float = 0.0,
    alpha_blend: bool = False,
    coat_weight: float = 0.0,
    coat_roughness: float = 0.15,
    ior: float = 1.45,
):
    """Build a crisp Principled BSDF PBR material with smooth PNG-compressible 256x256 maps."""
    mat = bpy.data.materials.new(name)
    if alpha_blend:
        if hasattr(mat, "surface_render_method"):
            mat.surface_render_method = "BLENDED"
        if hasattr(mat, "blend_method"):
            mat.blend_method = "BLEND"

    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (240, 0)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    bsdf.inputs["Metallic"].default_value = metallic
    if "IOR" in bsdf.inputs:
        bsdf.inputs["IOR"].default_value = ior
    if coat_weight > 0.0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat_weight
        bsdf.inputs["Coat Roughness"].default_value = coat_roughness

    tc = nodes.new("ShaderNodeTexCoord")
    tc.location = (-680, 0)
    mp = nodes.new("ShaderNodeMapping")
    mp.location = (-480, 0)
    links.new(tc.outputs["UV"], mp.inputs["Vector"])

    alb_img = _array_to_blender_image(f"{name}_alb", alb, "sRGB")
    alb_tex = nodes.new("ShaderNodeTexImage")
    alb_tex.image = alb_img
    alb_tex.location = (-220, 260)
    links.new(mp.outputs["Vector"], alb_tex.inputs["Vector"])
    links.new(alb_tex.outputs["Color"], bsdf.inputs["Base Color"])
    if alpha_blend:
        links.new(alb_tex.outputs["Alpha"], bsdf.inputs["Alpha"])

    rgh_img = _array_to_blender_image(f"{name}_rgh", rgh, "Non-Color")
    rgh_tex = nodes.new("ShaderNodeTexImage")
    rgh_tex.image = rgh_img
    rgh_tex.location = (-220, 0)
    links.new(mp.outputs["Vector"], rgh_tex.inputs["Vector"])
    links.new(rgh_tex.outputs["Color"], bsdf.inputs["Roughness"])

    nrm_rgba = _height_to_normal_rgba(height, strength=2.2)
    nrm_img = _array_to_blender_image(f"{name}_nrm", nrm_rgba, "Non-Color")
    nrm_tex = nodes.new("ShaderNodeTexImage")
    nrm_tex.image = nrm_img
    nrm_tex.location = (-220, -260)
    links.new(mp.outputs["Vector"], nrm_tex.inputs["Vector"])
    nrm_node = nodes.new("ShaderNodeNormalMap")
    nrm_node.location = (30, -240)
    nrm_node.inputs["Strength"].default_value = normal_strength
    links.new(nrm_tex.outputs["Color"], nrm_node.inputs["Color"])
    links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])

    if emi is not None and emi_strength > 0.001:
        emi_img = _array_to_blender_image(f"{name}_emi", emi, "sRGB")
        emi_tex = nodes.new("ShaderNodeTexImage")
        emi_tex.image = emi_img
        emi_tex.location = (-220, -520)
        links.new(mp.outputs["Vector"], emi_tex.inputs["Vector"])
        if "Emission Color" in bsdf.inputs:
            links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = emi_strength
        elif "Emission" in bsdf.inputs:
            links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission"])

    return mat


def _smooth_noise_2d(S: int, grid: int, seed: int) -> np.ndarray:
    """Clean bilinear low-frequency value noise (no uncompressible pixel static!)."""
    rng = np.random.default_rng(seed)
    coarse = rng.random((grid, grid), dtype=np.float32)
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    gy = (yy / S * grid) % grid
    gx = (xx / S * grid) % grid
    y0 = np.floor(gy).astype(np.int32) % grid
    x0 = np.floor(gx).astype(np.int32) % grid
    y1 = (y0 + 1) % grid
    x1 = (x0 + 1) % grid
    fy = gy - np.floor(gy)
    fx = gx - np.floor(gx)
    return (
        coarse[y0, x0] * (1 - fx) * (1 - fy)
        + coarse[y0, x1] * fx * (1 - fy)
        + coarse[y1, x0] * (1 - fx) * fy
        + coarse[y1, x1] * fx * fy
    )


def build_materials():
    S = 256
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    # 1. Calatrava Satin-White Painted Structural Steel (crisp welded plate seams, coat sheen)
    n_ws = _smooth_noise_2d(S, 12, 101)
    seam_v = ((v * 6.0) % 1.0 < 0.035).astype(np.float32)
    seam_u = ((u * 4.0) % 1.0 < 0.025).astype(np.float32)
    seam = np.maximum(seam_v, seam_u * 0.65)
    alb_ws = np.ones((S, S, 4), dtype=np.float32)
    shade_ws = 0.94 + 0.04 * n_ws - 0.09 * seam
    alb_ws[..., 0] = 0.95 * shade_ws
    alb_ws[..., 1] = 0.96 * shade_ws
    alb_ws[..., 2] = 0.98 * shade_ws
    rgh_ws = np.ones((S, S, 4), dtype=np.float32)
    rgh_ws[..., :3] = np.clip(0.25 + 0.14 * seam + 0.04 * n_ws, 0.14, 0.55)[..., None]
    h_ws = (1.0 - seam) * 0.65 + n_ws * 0.08
    mat_white_steel = _make_clean_pbr(
        "Oculus_White_Steel",
        alb_ws, rgh_ws, h_ws,
        metallic=0.22,
        normal_strength=0.65,
        coat_weight=0.35,
        coat_roughness=0.14,
    )

    # 2. Warm Italian Travertine Marble (podium, plaza steps, cantilevered interior balconies)
    n_tr = _smooth_noise_2d(S, 16, 202)
    row_h = (v * 10.0) % 1.0
    col_w = ((u * 5.0) + 0.5 * (np.floor(v * 10.0) % 2)) % 1.0
    mortar = ((row_h < 0.045) | (col_w < 0.035)).astype(np.float32)
    vein = 0.5 + 0.5 * np.sin(v * 22.0 * math.pi + n_tr * 5.0)
    shade_tr = 0.90 + 0.08 * n_tr + 0.03 * vein - 0.14 * mortar
    alb_tr = np.ones((S, S, 4), dtype=np.float32)
    alb_tr[..., 0] = 0.92 * shade_tr
    alb_tr[..., 1] = 0.89 * shade_tr
    alb_tr[..., 2] = 0.83 * shade_tr
    rgh_tr = np.ones((S, S, 4), dtype=np.float32)
    rgh_tr[..., :3] = np.clip(0.38 + 0.24 * mortar + 0.08 * (1.0 - vein), 0.22, 0.82)[..., None]
    h_tr = (1.0 - mortar) * 0.72 + vein * 0.08 + n_tr * 0.08
    mat_travertine = _make_clean_pbr(
        "Oculus_Travertine_Marble",
        alb_tr, rgh_tr, h_tr,
        metallic=0.02,
        normal_strength=0.75,
    )

    # 3. Dark Manhattan Granite Curb & Architectural Dark Steel Mullions/Louvers
    # Use shared _common make_pbr_material helper with clean dark steel pattern
    mat_dark_granite = make_pbr_material(
        "Oculus_Dark_Granite_Steel",
        pattern="dark_steel",
        base_rgb=(0.21, 0.23, 0.27),
        accent_rgb=(0.12, 0.14, 0.17),
        roughness=0.40,
        metallic=0.32,
        tex_size=256,
        uv_scale=1.0,
    )

    # 4. Glowing Warm Travertine Interior Concourse (backlit stone galleries + golden coves)
    cove = np.exp(-(((v * 3.0) % 1.0 - 0.16) ** 2) / 0.014)
    bay = 0.72 + 0.28 * (np.sin(u * 12.0 * math.pi) ** 2)
    glow = np.clip(0.55 * bay + 0.55 * cove, 0.30, 1.0)
    alb_ig = np.ones((S, S, 4), dtype=np.float32)
    alb_ig[..., 0] = 0.98 * (0.86 + 0.14 * bay)
    alb_ig[..., 1] = 0.92 * (0.86 + 0.14 * bay)
    alb_ig[..., 2] = 0.79 * (0.86 + 0.14 * bay)
    rgh_ig = np.ones((S, S, 4), dtype=np.float32)
    rgh_ig[..., :3] = 0.34
    h_ig = bay * 0.35 + cove * 0.25
    emi_ig = np.ones((S, S, 4), dtype=np.float32)
    emi_ig[..., 0] = 1.00 * glow
    emi_ig[..., 1] = 0.85 * glow
    emi_ig[..., 2] = 0.58 * glow
    mat_interior_glow = _make_clean_pbr(
        "Oculus_Interior_Warm_Glow",
        alb_ig, rgh_ig, h_ig,
        metallic=0.0,
        normal_strength=0.45,
        emi=emi_ig,
        emi_strength=2.8,
    )

    # 5. Recessed Reflective Semi-Transparent Skylight Glass (crystal-clear blue-silver reflections!)
    cu = (u * 4.0) % 1.0
    cv = (v * 6.0) % 1.0
    mull = ((cu < 0.042) | (cu > 0.958) | (cv < 0.052) | (cv > 0.948)).astype(np.float32)
    sky_grad = 0.76 + 0.24 * v

    alb_gl = np.ones((S, S, 4), dtype=np.float32)
    alb_gl[..., 0] = 0.28 * sky_grad * (1.0 - mull) + 0.84 * mull
    alb_gl[..., 1] = 0.48 * sky_grad * (1.0 - mull) + 0.87 * mull
    alb_gl[..., 2] = 0.70 * sky_grad * (1.0 - mull) + 0.91 * mull
    # Semi-transparent panes (0.44) revealing warm travertine interior; crisp opaque mullion grid (0.96)
    alb_gl[..., 3] = 0.44 * (1.0 - mull) + 0.96 * mull

    rgh_gl = np.ones((S, S, 4), dtype=np.float32)
    rgh_gl[..., :3] = (0.05 + 0.34 * mull)[..., None]
    h_gl = mull * 0.85 + 0.15

    emi_gl = np.zeros((S, S, 4), dtype=np.float32)
    emi_gl[..., 3] = 1.0
    warm_hint = (1.0 - mull) * (0.24 + 0.36 * (1.0 - v))
    emi_gl[..., 0] = 0.96 * warm_hint
    emi_gl[..., 1] = 0.82 * warm_hint
    emi_gl[..., 2] = 0.56 * warm_hint

    mat_glass = _make_clean_pbr(
        "Oculus_Skylight_Glass",
        alb_gl, rgh_gl, h_gl,
        metallic=0.26,
        normal_strength=0.70,
        emi=emi_gl,
        emi_strength=0.32,
        alpha_blend=True,
        coat_weight=0.90,
        coat_roughness=0.025,
        ior=1.52,
    )

    return {
        "white_steel": mat_white_steel,
        "travertine": mat_travertine,
        "dark_granite": mat_dark_granite,
        "interior_glow": mat_interior_glow,
        "glass": mat_glass,
    }


# ---------------------------------------------------------------------------
# BMesh Geometry Utilities (Lean, Smooth-Along-Sweep + Sharp Crease Splits!)
# ---------------------------------------------------------------------------
def _finish_bmesh(
    bm: bmesh.types.BMesh,
    name: str,
    mat,
    smooth: bool = True,
    split_sharp_angle_deg: float = None,
    uv_scale: float = 0.08,
):
    """
    Finalize BMesh with outward normals and optional angle-based edge splitting.
    Splitting only sharp creases (> angle) keeps curved sweeps smooth & vertex-shared
    while preserving razor-crisp architectural bevel highlights at ~50% lower GLB size!
    """
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if split_sharp_angle_deg is not None:
        thresh = math.radians(split_sharp_angle_deg)
        sharp_edges = []
        for e in bm.edges:
            if len(e.link_faces) == 2:
                ang = e.calc_face_angle(0.0)
                if ang >= thresh:
                    sharp_edges.append(e)
        if sharp_edges:
            bmesh.ops.split_edges(bm, edges=sharp_edges)

    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    finalize_mesh(obj, mat, 0.0, 0, smooth=smooth, uv_scale=uv_scale)
    return obj


def _add_extruded_eye_tier(
    bm: bmesh.types.BMesh,
    rx: float,
    ry: float,
    z0: float,
    z1: float,
    segments: int = 48,
    bevel_top: float = 0.12,
):
    """Add a beveled eye-shaped architectural podium tier from z0 to z1."""
    pts = eye_polygon_2d(rx, ry, segments=segments)
    pts_in = eye_polygon_2d(max(1.0, rx - bevel_top), max(0.5, ry - bevel_top * 0.85), segments=segments)

    r_bot = [bm.verts.new((x, y, z0)) for (x, y) in pts]
    r_mid = [bm.verts.new((x, y, z1 - bevel_top)) for (x, y) in pts]
    r_top = [bm.verts.new((x, y, z1)) for (x, y) in pts_in]

    for k in range(segments):
        kn = (k + 1) % segments
        bm.faces.new([r_bot[k], r_bot[kn], r_mid[kn], r_mid[k]])
        bm.faces.new([r_mid[k], r_mid[kn], r_top[kn], r_top[k]])

    c_top = bm.verts.new((0.0, 0.0, z1))
    c_bot = bm.verts.new((0.0, 0.0, z0))
    for k in range(segments):
        kn = (k + 1) % segments
        bm.faces.new([r_top[k], r_top[kn], c_top])
        bm.faces.new([r_bot[kn], r_bot[k], c_bot])


def _chamfered_blade_profile(wx: float, dn: float, chamfer_x: float = 0.28, chamfer_n: float = 0.16):
    """
    Crisp 8-vertex chamfered plate-girder / Calatrava blade cross-section:
    slightly wider outer nose bevel, proud muscular depth, crisp specular chamfers.
    """
    hx = wx * 0.5
    hn_out = dn * 0.54
    hn_in = -dn * 0.46
    cx = hx * (1.0 - chamfer_x)
    cn_o = hn_out - dn * chamfer_n
    cn_i = hn_in + dn * chamfer_n
    return [
        (cx, hn_out), (-cx, hn_out),
        (-hx, cn_o), (-hx, cn_i),
        (-cx, hn_in), (cx, hn_in),
        (hx, cn_i), (hx, cn_o),
    ]


def _hex_bevel_profile(wx: float, dn: float):
    """Lean 6-vertex beveled steel strut profile."""
    hx = wx * 0.5
    hn = dn * 0.5
    return [
        (0.0, hn),
        (-hx, hn * 0.52),
        (-hx, -hn * 0.52),
        (0.0, -hn),
        (hx, -hn * 0.52),
        (hx, hn * 0.52),
    ]


def _rect_profile(wx: float, dn: float):
    hx = wx * 0.5
    hn = dn * 0.5
    return [(hx, hn), (-hx, hn), (-hx, -hn), (hx, -hn)]


def _add_swept_profile(
    bm: bmesh.types.BMesh,
    pts: list,
    profile_fn,
    cap_start: bool = True,
    cap_end: bool = True,
    tip_oblique_tilt: float = 0.0,
    ref_axis: Vector = None,
):
    """Sweep a closed 2D cross-section [(local_x, local_n), ...] along 3D spine `pts`."""
    n_pts = len(pts)
    rings = []
    use_up_ref = ref_axis is not None
    ref_v = ref_axis if use_up_ref else Vector((1.0, 0.0, 0.0))

    for k, p in enumerate(pts):
        t = k / max(1, n_pts - 1)
        if k == 0:
            tan = (pts[1] - pts[0]).normalized()
        elif k == n_pts - 1:
            tan = (pts[-1] - pts[-2]).normalized()
        else:
            tan = (pts[k + 1] - pts[k - 1]).normalized()

        if use_up_ref:
            axis_x = tan.cross(ref_v)
            if axis_x.length < 1e-5:
                axis_x = Vector((0.0, 1.0, 0.0))
            else:
                axis_x.normalize()
            axis_n = axis_x.cross(tan).normalized()
        else:
            axis_n = tan.cross(ref_v)
            if axis_n.length < 1e-5:
                axis_n = Vector((0.0, 1.0, 0.0))
            else:
                axis_n.normalize()
            if p.y != 0.0 and axis_n.y * p.y < 0.0:
                axis_n = -axis_n
            axis_x = axis_n.cross(tan).normalized()

        prof = profile_fn(t)
        ring = []
        for (px, pn) in prof:
            pos = p + axis_x * px + axis_n * pn
            if tip_oblique_tilt != 0.0 and k == n_pts - 1:
                pos += tan * (pn * tip_oblique_tilt)
            ring.append(bm.verts.new(pos))
        rings.append(ring)

    m = len(rings[0])
    for k in range(n_pts - 1):
        r0 = rings[k]
        r1 = rings[k + 1]
        for j in range(m):
            jn = (j + 1) % m
            bm.faces.new([r0[j], r0[jn], r1[jn], r1[j]])

    if cap_start:
        bm.faces.new(list(reversed(rings[0])))
    if cap_end:
        bm.faces.new(rings[-1])


def _add_tube_between(bm: bmesh.types.BMesh, p0: Vector, p1: Vector, r0: float, r1: float, segs: int = 24):
    diff = p1 - p0
    length = diff.length
    if length < 1e-4:
        return
    tan = diff / length
    up = Vector((0.0, 0.0, 1.0)) if abs(tan.z) < 0.94 else Vector((1.0, 0.0, 0.0))
    u_ax = tan.cross(up).normalized()
    v_ax = tan.cross(u_ax).normalized()

    ring0 = []
    ring1 = []
    for k in range(segs):
        ang = (2.0 * math.pi * k) / segs
        d = u_ax * math.cos(ang) + v_ax * math.sin(ang)
        ring0.append(bm.verts.new(p0 + d * r0))
        ring1.append(bm.verts.new(p1 + d * r1))

    for k in range(segs):
        kn = (k + 1) % segs
        bm.faces.new([ring0[k], ring0[kn], ring1[kn], ring1[k]])
    bm.faces.new(list(reversed(ring0)))
    bm.faces.new(ring1)


def _add_strut_between(bm: bmesh.types.BMesh, p0: Vector, p1: Vector, w: float, h: float, sides: int = 6):
    """Beveled structural beam (6 or 8 sides) or crisp rectangular mullion (4 sides) between p0 & p1."""
    diff = p1 - p0
    length = diff.length
    if length < 1e-4:
        return
    tan = diff / length
    up = Vector((0.0, 0.0, 1.0)) if abs(tan.z) < 0.94 else Vector((1.0, 0.0, 0.0))
    ax_u = tan.cross(up).normalized()
    ax_v = ax_u.cross(tan).normalized()
    if sides == 4:
        prof = _rect_profile(w, h)
    elif sides == 8:
        prof = _chamfered_blade_profile(w, h, chamfer_x=0.25, chamfer_n=0.22)
    else:
        prof = _hex_bevel_profile(w, h)

    r0 = [bm.verts.new(p0 + ax_u * px + ax_v * py) for (px, py) in prof]
    r1 = [bm.verts.new(p1 + ax_u * px + ax_v * py) for (px, py) in prof]
    m = len(prof)
    for k in range(m):
        kn = (k + 1) % m
        bm.faces.new([r0[k], r0[kn], r1[kn], r1[k]])
    bm.faces.new(list(reversed(r0)))
    bm.faces.new(r1)


# ---------------------------------------------------------------------------
# 1. Multi-Tiered Elliptical Travertine & Granite Podium Base (Z = 0..3.05 m)
# ---------------------------------------------------------------------------
def build_podium(mats):
    bm_granite = bmesh.new()
    bm_trav = bmesh.new()

    # Tier 1: Dark Manhattan granite plinth base flush at Z = 0.0 (exact 106.0m x 35.0m!)
    _add_extruded_eye_tier(bm_granite, rx=HALF_L, ry=HALF_W, z0=0.0, z1=0.44, segments=48, bevel_top=0.10)

    # Recessed dark perimeter ventilation shadow-reveal band & glass sill grille
    _add_extruded_eye_tier(bm_granite, rx=50.1, ry=15.30, z0=1.74, z1=2.06, segments=48, bevel_top=0.04)
    _add_extruded_eye_tier(bm_granite, rx=47.0, ry=13.50, z0=2.04, z1=2.40, segments=48, bevel_top=0.04)

    # Tier 2: Lower stepped Italian travertine plaza terrace
    _add_extruded_eye_tier(bm_trav, rx=52.1, ry=16.92, z0=0.44, z1=1.10, segments=48, bevel_top=0.12)

    # Tier 3: Upper travertine concourse promenade deck & coping
    _add_extruded_eye_tier(bm_trav, rx=50.8, ry=15.90, z0=1.10, z1=1.76, segments=48, bevel_top=0.12)
    _add_extruded_eye_tier(bm_trav, rx=50.3, ry=15.50, z0=2.00, z1=2.12, segments=48, bevel_top=0.05)

    # Curved low travertine perimeter knee-wall directly beneath the skylight glass bays
    segs = 48
    pts_out = eye_polygon_2d(47.8, 14.00, segments=segs)
    pts_in = eye_polygon_2d(46.0, 12.80, segments=segs)
    z_a, z_b = 2.10, 3.02
    ro0 = [bm_trav.verts.new((x, y, z_a)) for (x, y) in pts_out]
    ro1 = [bm_trav.verts.new((x, y, z_b)) for (x, y) in pts_out]
    ri1 = [bm_trav.verts.new((x, y, z_b)) for (x, y) in pts_in]
    ri0 = [bm_trav.verts.new((x, y, z_a)) for (x, y) in pts_in]
    for k in range(segs):
        kn = (k + 1) % segs
        mx = 0.5 * (pts_out[k][0] + pts_out[kn][0])
        my = 0.5 * (pts_out[k][1] + pts_out[kn][1])
        if abs(mx) > 45.0 and abs(my) < 4.5:
            continue
        bm_trav.faces.new([ro0[k], ro0[kn], ro1[kn], ro1[k]])
        bm_trav.faces.new([ro1[k], ro1[kn], ri1[kn], ri1[k]])
        bm_trav.faces.new([ri1[k], ri1[kn], ri0[kn], ri0[k]])

    # Sleek Prow-Conforming Curved Monumental Travertine Entrance Stairs (East & West)
    # Conforms organically to the eye prow curve — NO boxy overhang!
    for end_sign in (-1.0, 1.0):
        n_steps = 6
        arc_segs = 10
        for st in range(n_steps):
            t0 = st / n_steps
            t1 = (st + 1) / n_steps
            z0 = 0.42 + t0 * 1.68
            z1 = 0.42 + t1 * 1.68
            rx_s = 52.35 - st * 0.48
            ry_s = 4.35 - st * 0.12
            x_back = end_sign * 46.8

            bot_ring = []
            top_ring = []
            for a in range(arc_segs + 1):
                ang = -0.44 * math.pi + (0.88 * math.pi * a / arc_segs)
                px = end_sign * (48.0 + (rx_s - 48.0) * math.cos(ang))
                py = ry_s * math.sin(ang)
                bot_ring.append(bm_trav.verts.new((px, py, z0)))
                top_ring.append(bm_trav.verts.new((px, py, z1)))

            vb_l = bm_trav.verts.new((x_back, -ry_s, z0))
            vb_r = bm_trav.verts.new((x_back, ry_s, z0))
            vt_l = bm_trav.verts.new((x_back, -ry_s, z1))
            vt_r = bm_trav.verts.new((x_back, ry_s, z1))

            for a in range(arc_segs):
                if end_sign > 0:
                    bm_trav.faces.new([bot_ring[a], bot_ring[a + 1], top_ring[a + 1], top_ring[a]])
                else:
                    bm_trav.faces.new([bot_ring[a + 1], bot_ring[a], top_ring[a], top_ring[a + 1]])

            # Top tread fan
            c_t = bm_trav.verts.new((x_back, 0.0, z1))
            for a in range(arc_segs):
                if end_sign > 0:
                    bm_trav.faces.new([c_t, top_ring[a], top_ring[a + 1]])
                else:
                    bm_trav.faces.new([c_t, top_ring[a + 1], top_ring[a]])
            if end_sign > 0:
                bm_trav.faces.new([c_t, vt_l, top_ring[0]])
                bm_trav.faces.new([c_t, top_ring[-1], vt_r])
                bm_trav.faces.new([vb_l, bot_ring[0], top_ring[0], vt_l])
                bm_trav.faces.new([bot_ring[-1], vb_r, vt_r, top_ring[-1]])
            else:
                bm_trav.faces.new([c_t, top_ring[0], vt_l])
                bm_trav.faces.new([c_t, vt_r, top_ring[-1]])
                bm_trav.faces.new([bot_ring[0], vb_l, vt_l, top_ring[0]])
                bm_trav.faces.new([vb_r, bot_ring[-1], top_ring[-1], vt_r])

        # Sleek brushed-steel cylindrical security bollards (24-seg) curved along prow edge
        for bk in range(-2, 3):
            ang = bk * 0.24
            bx = end_sign * (49.2 + 3.45 * math.cos(ang))
            by = 4.55 * math.sin(ang)
            _add_tube_between(bm_granite, Vector((bx, by, 0.42)), Vector((bx, by, 1.32)), 0.12, 0.11, segs=24)

    _finish_bmesh(
        bm_granite, "Oculus_Podium_Granite", mats["dark_granite"],
        smooth=True, split_sharp_angle_deg=35.0, uv_scale=0.14,
    )
    _finish_bmesh(
        bm_trav, "Oculus_Podium_Travertine", mats["travertine"],
        smooth=True, split_sharp_angle_deg=32.0, uv_scale=0.10,
    )


# ---------------------------------------------------------------------------
# 2. 44 Individually Arched & Splayed White Beveled Steel Ribs + Spine + Bracing
# ---------------------------------------------------------------------------
def build_calatrava_steel_structure(mats):
    bm_steel = bmesh.new()
    bm_bases = bmesh.new()

    # 2A. 44 Primary Soaring Wing Ribs (22 pairs North/South)
    # Optimal non-uniform stations concentrated along curved vault & soaring wing flare
    t_stations = [
        0.00, 0.06, 0.14, 0.23, 0.33, 0.42, 0.50,
        0.57, 0.65, 0.74, 0.83, 0.92, 1.00,
    ]
    for i in range(NUM_PAIRS):
        p = rib_params(i)
        scale_end = 0.68 + 0.32 * p["h_norm"]

        for side in (-1, 1):
            spine_pts = [eval_rib_centerline(i, side, tv) for tv in t_stations]

            def _rib_prof(t_idx_norm, sc=scale_end):
                # Map index parameter back to exact curve t
                idx_f = t_idx_norm * (len(t_stations) - 1)
                idx0 = min(len(t_stations) - 1, int(idx_f))
                idx1 = min(len(t_stations) - 1, idx0 + 1)
                frac = idx_f - idx0
                t = t_stations[idx0] * (1.0 - frac) + t_stations[idx1] * frac

                # Muscular Calatrava plate-girder width (X): 0.58m base -> 0.50m shoulder -> 0.24m crisp blade tip
                if t <= 0.50:
                    wx = (0.58 - 0.08 * (t / 0.50)) * (0.80 + 0.20 * sc)
                else:
                    u = (t - 0.50) / 0.50
                    wx = (0.50 - 0.26 * (u ** 1.05)) * (0.80 + 0.20 * sc)

                # Radial fin depth: deepest at shoulder/waist cantilever root (2.14m), bold 0.50m blade tip
                if t <= 0.50:
                    u = t / 0.50
                    dn = (1.42 + 0.72 * math.sin(u * math.pi * 0.68)) * sc
                else:
                    u = (t - 0.50) / 0.50
                    dn = (1.66 * ((1.0 - u) ** 0.85) + 0.48) * sc
                return _chamfered_blade_profile(wx, dn, chamfer_x=0.28, chamfer_n=0.16)

            _add_swept_profile(
                bm_steel,
                spine_pts,
                _rib_prof,
                cap_start=True,
                cap_end=True,
                tip_oblique_tilt=0.82,  # Crisp angled feathered wingtip blade!
            )

            # Sculpted white-steel anchor pedestal & dark steel baseplate bolting rib to podium
            base_pt = spine_pts[0]
            _add_strut_between(
                bm_steel,
                Vector((base_pt.x, base_pt.y + side * 0.28, 1.55)),
                Vector((base_pt.x, base_pt.y + side * 0.12, 3.05)),
                0.78 * (0.82 + 0.18 * scale_end),
                1.88 * scale_end,
                sides=8,
            )
            m_plate = (
                Matrix.Translation((base_pt.x, base_pt.y + side * 0.30, 1.92))
                @ Matrix.Diagonal((0.96, 2.20 * scale_end, 0.26, 1.0))
            )
            bmesh.ops.create_cube(bm_bases, size=1.0, matrix=m_plate)

            # 2B. 44 Inner Cathedral Vault Arch Branches (shoulder -> central skylight spine)
            arch_steps = 5
            arch_pts = [eval_inner_arch(i, side, k / arch_steps) for k in range(arch_steps + 1)]

            def _arch_prof(t, sc=scale_end):
                wx = 0.42 * (0.80 + 0.20 * sc)
                dn = (1.12 - 0.36 * t) * sc
                return _hex_bevel_profile(wx, dn)

            _add_swept_profile(bm_steel, arch_pts, _arch_prof, cap_start=True, cap_end=True)

            # 2C. 44 Diagonal Wing-Root Bracing Struts (central spine -> lower cantilevered wing)
            p_spine_node = arch_pts[-1]
            p_wing_brace = eval_rib_centerline(i, side, 0.63)
            _add_strut_between(bm_steel, p_spine_node, p_wing_brace, 0.30, 0.46 * scale_end, sides=6)

    # 2D. Central Longitudinal "Wedge of Light" Skylight Spine Girders & Transverse Collar Beams
    for side in (-1, 1):
        spine_rail_pts = [
            Vector((rib_params(i)["x_base"], side * rib_params(i)["y_spine"], rib_params(i)["z_spine"]))
            for i in range(NUM_PAIRS)
        ]
        _add_swept_profile(
            bm_steel,
            spine_rail_pts,
            lambda t: _chamfered_blade_profile(0.62, 0.84, chamfer_x=0.25, chamfer_n=0.20),
            cap_start=True,
            cap_end=True,
            ref_axis=Vector((0.0, 0.0, 1.0)),
        )

    for i in range(NUM_PAIRS):
        p = rib_params(i)
        _add_strut_between(
            bm_steel,
            Vector((p["x_base"], -p["y_spine"], p["z_spine"])),
            Vector((p["x_base"], p["y_spine"], p["z_spine"])),
            0.34,
            0.44,
            sides=6,
        )

    # 2E. Crisp Horizontal Tie-Beams / Longitudinal Purlins Connecting Adjacent Ribs
    # Swept continuously across all 22 ribs per tier (cleaner joints, zero hidden internal caps!)
    tie_beam_specs = [
        (0.06, 0.40, 0.46, 0.56, 6),   # Heavy lower concourse sill ring girder
        (0.15, 0.44, 0.28, 0.34, 6),   # Lower vault horizontal tie-beam
        (0.25, 0.46, 0.28, 0.34, 6),   # Mid-lower vault horizontal tie-beam
        (0.35, 0.46, 0.28, 0.34, 6),   # Mid-upper vault horizontal tie-beam
        (0.45, 0.42, 0.36, 0.44, 6),   # Upper vault cornice tie-beam
        (0.51, 0.22, 0.58, 0.68, 8),   # Bold continuous shoulder/waist tension ring girder!
        (0.64, 0.00, 0.24, 0.24, 6),   # Crisp slender lower-wing horizontal tie-bar (upper wingtips open!)
    ]

    for side in (-1, 1):
        for (t_val, rec, bw, bh, sides) in tie_beam_specs:
            if t_val <= 0.48:
                beam_pts = [eval_glass_point(i, side, t_val, recess=rec) for i in range(NUM_PAIRS)]
            else:
                beam_pts = [eval_rib_centerline(i, side, t_val) for i in range(NUM_PAIRS)]
            if sides == 8:
                prof_fn = lambda t, w=bw, h=bh: _chamfered_blade_profile(w, h, chamfer_x=0.25, chamfer_n=0.22)
            else:
                prof_fn = lambda t, w=bw, h=bh: _hex_bevel_profile(w, h)
            _add_swept_profile(
                bm_steel, beam_pts, prof_fn, cap_start=True, cap_end=True,
                ref_axis=Vector((0.0, 0.0, 1.0)),
            )

        # Clerestory roof continuous longitudinal purlin halfway between shoulder and central spine
        clere_pts = [eval_inner_arch(i, side, 0.52) for i in range(NUM_PAIRS)]
        _add_swept_profile(
            bm_steel, clere_pts, lambda t: _hex_bevel_profile(0.28, 0.32),
            cap_start=True, cap_end=True, ref_axis=Vector((0.0, 0.0, 1.0)),
        )

    # 2F. Monumental East & West Prow Arches & Sleek Integrated Portal Canopies
    for end_idx, end_sign in ((0, -1.0), (NUM_PAIRS - 1, 1.0)):
        p_end = rib_params(end_idx)
        x_rib = p_end["x_base"]
        x_prow = end_sign * 49.8

        # Curved prow ridge arch sweeping from central skylight spine down to portal eyebrow
        prow_ridge = []
        for k in range(9):
            u = k / 8.0
            c0 = Vector((x_rib, 0.0, p_end["z_spine"]))
            c1 = Vector((x_rib + end_sign * 2.0, 0.0, p_end["z_spine"] - 2.2))
            c2 = Vector((x_prow - end_sign * 0.2, 0.0, 11.2))
            c3 = Vector((x_prow, 0.0, 5.15))
            prow_ridge.append(cubic_bezier(c0, c1, c2, c3, u))
        _add_swept_profile(
            bm_steel,
            prow_ridge,
            lambda t: _chamfered_blade_profile(0.60 - 0.16 * t, 0.84 - 0.22 * t),
            cap_start=True,
            cap_end=True,
        )

        # Flanking curved portal frame ribs cleanly framing the pointed-arch glass entrance
        for side in (-1, 1):
            p_arch_pts = []
            for k in range(9):
                u = k / 8.0
                c0 = Vector((x_rib + end_sign * 0.4, side * (p_end["y_foot"] * 0.94), 2.05))
                c1 = Vector((x_rib + end_sign * 2.4, side * (p_end["y_foot"] * 0.86), 6.2))
                c2 = Vector((x_prow - end_sign * 0.8, side * 2.6, 12.2))
                c3 = Vector((x_rib + end_sign * 0.6, side * p_end["y_spine"], p_end["z_spine"]))
                p_arch_pts.append(cubic_bezier(c0, c1, c2, c3, u))
            _add_swept_profile(
                bm_steel,
                p_arch_pts,
                lambda t: _hex_bevel_profile(0.44, 0.68),
                cap_start=True,
                cap_end=True,
            )

            for frac in (0.30, 0.62):
                pt_top = eval_inner_arch(end_idx, side, frac)
                pt_bot = Vector((x_prow - end_sign * (1.6 * frac), side * (4.1 * (1.0 - frac * 0.62)), 2.1))
                _add_strut_between(bm_steel, pt_bot, pt_top, 0.22, 0.30, sides=6)

        # Sleek curved aerodynamic white-steel entrance awning hood smoothly following prow arc
        canopy_pts = []
        for k in range(9):
            ang = -0.40 * math.pi + (0.80 * math.pi * k / 8.0)
            cx = end_sign * (47.4 + 2.55 * math.cos(ang))
            cy = 3.85 * math.sin(ang)
            cz = 5.05 + 0.26 * math.cos(ang)
            canopy_pts.append(Vector((cx, cy, cz)))
        _add_swept_profile(
            bm_steel,
            canopy_pts,
            lambda t: _hex_bevel_profile(1.15, 0.30),
            cap_start=True,
            cap_end=True,
            ref_axis=Vector((0.0, 0.0, 1.0)),
        )

    _finish_bmesh(
        bm_steel, "Oculus_Steel_Ribs_Structure", mats["white_steel"],
        smooth=True, split_sharp_angle_deg=44.0, uv_scale=0.10,
    )
    _finish_bmesh(
        bm_bases, "Oculus_Rib_Base_Plates", mats["dark_granite"],
        smooth=False, uv_scale=0.20,
    )


# ---------------------------------------------------------------------------
# 3. Recessed Reflective Curved Skylight Glass Bays + Fine Mullions
# ---------------------------------------------------------------------------
def build_skylight_glass_bays(mats):
    bm_glass = bmesh.new()
    bm_mullions = bmesh.new()

    wall_t_samples = [0.03, 0.10, 0.17, 0.25, 0.33, 0.41, 0.48]
    roof_t_samples = [0.48, 0.58, 0.71, 0.85]

    for side in (-1, 1):
        for i in range(NUM_PAIRS - 1):
            # Curved vaulted facade glass bay (recessed 0.60m behind white steel ribs!)
            grid_w = []
            for tv in wall_t_samples:
                p0 = eval_glass_point(i, side, tv, recess=0.60)
                p1 = eval_glass_point(i + 1, side, tv, recess=0.60)
                pm = (p0 + p1) * 0.5
                grid_w.append([bm_glass.verts.new(p0), bm_glass.verts.new(pm), bm_glass.verts.new(p1)])

            for r in range(len(grid_w) - 1):
                for c in range(2):
                    if side > 0:
                        bm_glass.faces.new([grid_w[r][c], grid_w[r][c + 1], grid_w[r + 1][c + 1], grid_w[r + 1][c]])
                    else:
                        bm_glass.faces.new([grid_w[r][c + 1], grid_w[r][c], grid_w[r + 1][c], grid_w[r + 1][c + 1]])

            # Crisp continuous central vertical glazing mullion sweeping cleanly up each curved bay
            mull_pts = [
                (eval_glass_point(i, side, tv, recess=0.56) + eval_glass_point(i + 1, side, tv, recess=0.56)) * 0.5
                for tv in wall_t_samples
            ]
            _add_swept_profile(bm_mullions, mull_pts, lambda t: _rect_profile(0.08, 0.11), cap_start=True, cap_end=True)

            # Upper curved clerestory / roof skylight glass bay
            grid_r = []
            for tv in roof_t_samples:
                p0 = eval_glass_point(i, side, tv, recess=0.60)
                p1 = eval_glass_point(i + 1, side, tv, recess=0.60)
                grid_r.append([bm_glass.verts.new(p0), bm_glass.verts.new(p1)])

            for r in range(len(grid_r) - 1):
                if side > 0:
                    bm_glass.faces.new([grid_r[r][0], grid_r[r][1], grid_r[r + 1][1], grid_r[r + 1][0]])
                else:
                    bm_glass.faces.new([grid_r[r][1], grid_r[r][0], grid_r[r + 1][0], grid_r[r + 1][1]])

    # Central "Wedge of Light" top skylight glass ribbon
    for i in range(NUM_PAIRS - 1):
        p0 = rib_params(i)
        p1 = rib_params(i + 1)
        v_s0 = bm_glass.verts.new((p0["x_base"], -p0["y_spine"], p0["z_spine"] - 0.16))
        v_n0 = bm_glass.verts.new((p0["x_base"], p0["y_spine"], p0["z_spine"] - 0.16))
        v_n1 = bm_glass.verts.new((p1["x_base"], p1["y_spine"], p1["z_spine"] - 0.16))
        v_s1 = bm_glass.verts.new((p1["x_base"], -p1["y_spine"], p1["z_spine"] - 0.16))
        bm_glass.faces.new([v_s0, v_s1, v_n1, v_n0])

    # East & West Pointed-Arch Entrance Glazed Curtain Walls + Door Frames
    for end_idx, end_sign in ((0, -1.0), (NUM_PAIRS - 1, 1.0)):
        p_end = rib_params(end_idx)
        x_gl = p_end["x_base"] + end_sign * 1.20
        n_w, n_h = 6, 5
        grid_e = []
        for hz in range(n_h + 1):
            fz = hz / n_h
            z_curr = 2.10 + fz * (p_end["z_spine"] - 2.6)
            half_span = p_end["y_foot"] * 0.90 * ((1.0 - fz * 0.86) ** 0.58)
            row = []
            for wy in range(n_w + 1):
                fy = -1.0 + 2.0 * wy / n_w
                y_curr = fy * half_span
                x_curr = x_gl + end_sign * 1.95 * (1.0 - fy * fy) * (1.0 - 0.65 * fz)
                row.append(bm_glass.verts.new((x_curr, y_curr, z_curr)))
            grid_e.append(row)

        for hz in range(n_h):
            for wy in range(n_w):
                if end_sign > 0:
                    bm_glass.faces.new([grid_e[hz][wy], grid_e[hz][wy + 1], grid_e[hz + 1][wy + 1], grid_e[hz + 1][wy]])
                else:
                    bm_glass.faces.new([grid_e[hz][wy + 1], grid_e[hz][wy], grid_e[hz + 1][wy], grid_e[hz + 1][wy + 1]])

        for wy in range(1, n_w):
            v_pts = [grid_e[hz][wy].co.copy() for hz in range(n_h + 1)]
            _add_swept_profile(bm_mullions, v_pts, lambda t: _rect_profile(0.09, 0.12), cap_start=True, cap_end=True)
        for hz in (1, 2, 3):
            h_pts = [grid_e[hz][wy].co.copy() for wy in range(n_w + 1)]
            _add_swept_profile(
                bm_mullions, h_pts, lambda t: _rect_profile(0.08, 0.11),
                cap_start=True, cap_end=True, ref_axis=Vector((0.0, 0.0, 1.0)),
            )

    _finish_bmesh(bm_glass, "Oculus_Skylight_Glass_Bays", mats["glass"], smooth=True, uv_scale=0.18)
    _finish_bmesh(
        bm_mullions, "Oculus_Glazing_Mullions", mats["dark_granite"],
        smooth=True, split_sharp_angle_deg=45.0, uv_scale=0.25,
    )


# ---------------------------------------------------------------------------
# 4. Glowing Warm Travertine Interior Concourse (Visible Through Glass!)
# ---------------------------------------------------------------------------
def build_interior_concourse(mats):
    bm_trav_int = bmesh.new()
    bm_glow = bmesh.new()

    # 4A. Grand Elliptical Warm Travertine Concourse Floor (Z = 2.20m)
    _add_extruded_eye_tier(bm_trav_int, rx=45.4, ry=12.5, z0=2.06, z1=2.22, segments=40, bevel_top=0.04)

    # 4B. Two Cantilevered Curved White Travertine Mezzanine Balconies (Z = 7.4m & 13.0m)
    for z_balc, rx_o, ry_o, rx_i, ry_i in (
        (7.4, 43.0, 11.8, 37.8, 8.1),
        (13.0, 39.0, 9.5, 34.2, 6.5),
    ):
        segs = 40
        po = eye_polygon_2d(rx_o, ry_o, segments=segs)
        pi = eye_polygon_2d(rx_i, ry_i, segments=segs)
        z_bot = z_balc - 0.65
        z_top = z_balc + 0.55

        ro0 = [bm_trav_int.verts.new((x, y, z_bot)) for (x, y) in po]
        ro1 = [bm_trav_int.verts.new((x, y, z_top)) for (x, y) in po]
        ri1 = [bm_trav_int.verts.new((x, y, z_top)) for (x, y) in pi]
        ri0 = [bm_trav_int.verts.new((x, y, z_bot)) for (x, y) in pi]
        for k in range(segs):
            kn = (k + 1) % segs
            bm_trav_int.faces.new([ro0[k], ro0[kn], ro1[kn], ro1[k]])
            bm_trav_int.faces.new([ro1[k], ro1[kn], ri1[kn], ri1[k]])
            bm_trav_int.faces.new([ri1[k], ri1[kn], ri0[kn], ri0[k]])
            bm_trav_int.faces.new([ri0[k], ri0[kn], ro0[kn], ro0[k]])

        # Continuous warm backlit travertine gallery wall tucked behind each balcony
        p_gal = eye_polygon_2d(rx_o - 0.45, ry_o - 0.45, segments=segs)
        rg0 = [bm_glow.verts.new((x, y, z_bot - 3.95)) for (x, y) in p_gal]
        rg1 = [bm_glow.verts.new((x, y, z_bot + 0.05)) for (x, y) in p_gal]
        for k in range(segs):
            kn = (k + 1) % segs
            bm_glow.faces.new([rg0[k], rg0[kn], rg1[kn], rg1[k]])

    # 4C. Warm Illuminated Concourse Floor Light Core & Upper Backlit Gallery Vault Shell
    _add_extruded_eye_tier(bm_glow, rx=34.0, ry=6.8, z0=2.22, z1=2.48, segments=40, bevel_top=0.05)

    segs = 40
    p_lo = eye_polygon_2d(37.2, 8.5, segments=segs)
    p_hi = eye_polygon_2d(31.2, 4.5, segments=segs)
    rl = [bm_glow.verts.new((x, y, 13.6)) for (x, y) in p_lo]
    rh = [bm_glow.verts.new((x, y, 21.4)) for (x, y) in p_hi]
    for k in range(segs):
        kn = (k + 1) % segs
        bm_glow.faces.new([rl[k], rl[kn], rh[kn], rh[k]])

    # East & West warm glowing interior entrance vestibules
    for end_sign in (-1.0, 1.0):
        m_vest = Matrix.Translation((end_sign * 44.2, 0.0, 6.8)) @ Matrix.Diagonal((2.2, 7.8, 9.0, 1.0))
        bmesh.ops.create_cube(bm_glow, size=1.0, matrix=m_vest)

    _finish_bmesh(
        bm_trav_int, "Oculus_Interior_Balconies_Travertine", mats["travertine"],
        smooth=True, split_sharp_angle_deg=35.0, uv_scale=0.10,
    )
    _finish_bmesh(bm_glow, "Oculus_Interior_Concourse_Glow", mats["interior_glow"], smooth=True, uv_scale=0.08)


# ---------------------------------------------------------------------------
# Main Build & Verification Pipeline
# ---------------------------------------------------------------------------
def main():
    clear_scene()
    mats = build_materials()

    build_podium(mats)
    build_calatrava_steel_structure(mats)
    build_skylight_glass_bays(mats)
    build_interior_concourse(mats)

    # Verify exact 1:1 world bounding box and triangle budget
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    total_tris = 0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        for c in obj.bound_box:
            wc = obj.matrix_world @ Vector(c)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)
        total_tris += sum(max(1, len(p.vertices) - 2) for p in obj.data.polygons)

    ext = max_v - min_v
    print(
        f"[WTC OCULUS BBOX] X=[{min_v.x:.2f}, {max_v.x:.2f}] ({ext.x:.2f}m) | "
        f"Y=[{min_v.y:.2f}, {max_v.y:.2f}] ({ext.y:.2f}m) | "
        f"Z=[{min_v.z:.2f}, {max_v.z:.2f}] ({ext.z:.2f}m) | "
        f"Tris={total_tris}"
    )

    out_glb = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\wtc_oculus.glb"
    render_png = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\wtc_oculus.png"

    join_by_material_or_export(out_glb, render_png=render_png)


if __name__ == "__main__":
    main()
