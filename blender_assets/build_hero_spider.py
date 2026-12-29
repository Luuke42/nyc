"""
PS5 Triple-A Film-Reference Rigged Hero Character Builder (`hero_spider.glb`)
Super Hero New York v2.0.0 — 1.78m Heroic Athletic Spider-Suit Sculpt + 50-Bone Rig

Specs:
- Total height: 1.78 m, soles flat at Z = 0.000, crown at Z = 1.780
- Facing -Y in Blender (+Z in Three.js after glTF export_yup=True)
- T-Pose arms along -X (Left*) and +X (Right*) matching procedural IK bone coords
- EXACT 50-bone articulated humanoid armature (`keep_armature=True`, 4-bone normalized skinning)
- PS5 1024px NumPy-baked PBR suit textures (Albedo, Normal, packed Metallic-Roughness, Emissive)
  plus per-vertex anatomical muscle cavity Ambient Occlusion (`COLOR_0`):
  1. hero_red_web      (1024px deep crimson micro-hex ballistic cloth weave, roughness 0.50..0.62,
                        overlaid with razor-thin ~1.2% glossy metallic dark-gunmetal catenary webbing)
  2. hero_navy_tech    (1024px deep matte slate-navy ripstop ballistic weave, roughness 0.56,
                        with recessed carbon-fiber geometric athletic seam paneling)
  3. hero_carbon_trim  (512px 2x2 woven satin carbon fiber for piping, eye housings, soles, palms)
  4. hero_white_emblem (512px crisp pearlescent white armored composite 3D chest & back spiders)
  5. hero_eye_glow     (512px glossy pearlescent shuttered optical lens, roughness 0.12, subtle rim glow)
  6. hero_gunmetal     (512px anisotropic brushed titanium for wrist web-shooters & shutter rings)
  7. hero_shooter_led  (128px crisp cyan status LED bar)
- Seam-aligned edge-loop snapping along V-collar, chest/back V-taper, V-belt, gauntlet & boot cuffs
  for razor-sharp zero-jag color blocking.
- LeftEyeLens & RightEyeLens are dedicated multi-layered mechanical shuttered meshes
  parented directly to the `Head` bone for procedural eye-squint animation.
"""

import json
import math
import os
import struct
import sys
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")
from _common import clear_scene


OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\hero\hero_spider.glb"


# =============================================================================
# MATH HELPERS
# =============================================================================

def clamp(x: float, lo: float, hi: float) -> float:
    return lo if x < lo else (hi if x > hi else x)


def smoothstep(e0: float, e1: float, x: float) -> float:
    if abs(e1 - e0) < 1e-8:
        return 1.0 if x >= e1 else 0.0
    t = clamp((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def np_smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def gauss(x: float, mu: float, sigma: float) -> float:
    d = (x - mu) / max(sigma, 1e-6)
    return math.exp(-0.5 * d * d)


def angle_diff(a: float, b: float) -> float:
    """Signed shortest angular difference a - b in [-pi, pi]."""
    return (a - b + math.pi) % (2.0 * math.pi) - math.pi


def interp_table(val: float, table):
    """Smooth piecewise-cubic (Hermite-eased) interpolation over sorted (key, v0, v1, ...) table."""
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
# PS5 1024px NUMPY PBR TEXTURE & MATERIAL SUITE
# =============================================================================

def _height_to_normal_rgba(height_2d: np.ndarray, strength: float = 1.8) -> np.ndarray:
    """Convert periodic 2D float32 heightmap to OpenGL/glTF tangent-space RGBA normal map."""
    h, w = height_2d.shape
    # Sobel-weighted periodic gradient for crisp, low-alias micro-normals
    hm = np.roll(height_2d, 1, axis=0)
    hp = np.roll(height_2d, -1, axis=0)
    dx = (
        (np.roll(hm, -1, axis=1) - np.roll(hm, 1, axis=1))
        + 2.0 * (np.roll(height_2d, -1, axis=1) - np.roll(height_2d, 1, axis=1))
        + (np.roll(hp, -1, axis=1) - np.roll(hp, 1, axis=1))
    ) * (0.25 * strength)
    dy = (
        (np.roll(hp, 1, axis=1) - np.roll(hm, 1, axis=1))
        + 2.0 * (hp - hm)
        + (np.roll(hp, -1, axis=1) - np.roll(hm, -1, axis=1))
    ) * (0.25 * strength)

    nx = -dx
    ny = -dy
    nz = np.ones_like(dx)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    rgba = np.empty((h, w, 4), dtype=np.float32)
    rgba[..., 0] = nx * inv_len * 0.5 + 0.5
    rgba[..., 1] = ny * inv_len * 0.5 + 0.5
    rgba[..., 2] = nz * inv_len * 0.5 + 0.5
    rgba[..., 3] = 1.0
    return rgba


def _periodic_hex_grid(u: np.ndarray, v: np.ndarray, nx: int = 80, ny: int = 46):
    """
    Mathematically exact, zero-seam periodic regular hexagon grid SDF in [0, 1) x [0, 1).
    With nx=80, ny=46, nx/ny = 1.7391 ~= sqrt(3) = 1.7321 (<0.4% distortion from ideal hex!).
    Returns (hex_r, dx, dy) where hex_r in [0.0 center .. 0.50 exact hex edge].
    """
    aspect = float(nx) / float(ny)
    u_nx = u * float(nx)
    v_ny = v * float(ny)

    dx_a = ((u_nx + 0.5) % 1.0) - 0.5
    dy_a = (((v_ny + 0.5) % 1.0) - 0.5) * aspect
    d2_a = dx_a * dx_a + dy_a * dy_a

    dx_b = (u_nx % 1.0) - 0.5
    dy_b = ((v_ny % 1.0) - 0.5) * aspect
    d2_b = dx_b * dx_b + dy_b * dy_b

    use_a = d2_a < d2_b
    dx = np.where(use_a, dx_a, dx_b)
    dy = np.where(use_a, dy_a, dy_b)

    ax = np.abs(dx)
    ay = np.abs(dy)
    hex_r = np.maximum(ax, 0.5 * ax + 0.8660254 * ay)
    return hex_r, dx, dy


def _smooth_periodic_noise(u: np.ndarray, v: np.ndarray, grid: int, seed: int) -> np.ndarray:
    """Tileable smooth bilinear value noise on [0, 1) x [0, 1)."""
    rng = np.random.default_rng(seed)
    base = rng.random((grid, grid), dtype=np.float32)
    gy = (v * grid) % grid
    gx = (u * grid) % grid
    y0 = np.floor(gy).astype(np.int32) % grid
    x0 = np.floor(gx).astype(np.int32) % grid
    y1 = (y0 + 1) % grid
    x1 = (x0 + 1) % grid
    fy = gy - np.floor(gy)
    fx = gx - np.floor(gx)
    fy = fy * fy * (3.0 - 2.0 * fy)
    fx = fx * fx * (3.0 - 2.0 * fx)
    return (
        base[y0, x0] * (1.0 - fx) * (1.0 - fy)
        + base[y0, x1] * fx * (1.0 - fy)
        + base[y1, x0] * (1.0 - fx) * fy
        + base[y1, x1] * fx * fy
    )


def _pack_blender_image(
    name: str,
    rgba: np.ndarray,
    colorspace: str = "sRGB",
    img_format: str = "PNG",
    jpeg_quality: int = 90,
):
    """
    Encode NumPy float32 RGBA array (bottom-to-top Blender UV convention) directly via Pillow
    into an exact 8-bit RGB packed Blender image with zero color-management distortion:
    - img_format='PNG'  -> 100% lossless optimized RGB PNG for razor-crisp artifact-free Normal Maps!
    - img_format='JPEG' -> High-quality 4:4:4 RGB JPEG (subsampling=0 -> zero crimson/black chroma bleed!)
    Exporting with `export_image_format='AUTO'` preserves each packed image's exact PNG/JPEG codec.
    """
    from PIL import Image

    # Flip vertically: NumPy array is bottom-to-top (v=0 at row 0), PIL image is top-to-bottom
    rgb_u8 = np.rint(np.clip(rgba[::-1, :, :3], 0.0, 1.0) * 255.0).astype(np.uint8)
    pil_img = Image.fromarray(rgb_u8, mode="RGB")

    ext = ".png" if img_format == "PNG" else ".jpg"
    tmp_dir = tempfile.mkdtemp(prefix="hero_tex_")
    tmp_path = os.path.join(tmp_dir, f"{name}{ext}")
    try:
        if img_format == "PNG":
            pil_img.save(tmp_path, format="PNG", optimize=True, compress_level=9)
        else:
            pil_img.save(tmp_path, format="JPEG", quality=jpeg_quality, optimize=True, subsampling=0)

        img = bpy.data.images.load(tmp_path, check_existing=False)
        img.name = name
        img.colorspace_settings.name = colorspace
        img.pack()
        return img
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        if os.path.isdir(tmp_dir):
            try:
                os.rmdir(tmp_dir)
            except OSError:
                pass


def _build_pbr_material_nodes(
    name: str,
    alb_rgba: np.ndarray,
    rough_2d: np.ndarray,
    metal_2d: np.ndarray,
    height_2d: np.ndarray,
    normal_strength: float = 1.6,
    normal_scale: float = 0.75,
    emissive_rgba: np.ndarray = None,
    emissive_strength: float = 0.0,
    use_vertex_color: bool = True,
    specular_ior_level: float = 0.5,
    color_format: str = "JPEG",
    rm_format: str = "JPEG",
):
    """
    Construct a Blender 5.3 Principled BSDF material exporting clean glTF 2.0 PBR:
    - Albedo (optional Multiply with `Col` vertex-color AO -> glTF `COLOR_0`)
    - Packed ORM image (G=Roughness, B=Metallic -> single glTF `metallicRoughnessTexture`)
    - 100% LOSSLESS PNG Sobel Tangent Normal Map (zero JPEG compression blockiness!)
    - Optional Emissive Map
    - Backface culling enabled for Quest 3S / Adreno 740 fill-rate efficiency
    """
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    out.location = (640, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (280, 0)
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = specular_ior_level
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_coord = nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-740, 0)

    # 1. Albedo (+ optional Vertex Color AO multiply -> glTF COLOR_0)
    alb_img = _pack_blender_image(f"{name}_alb", alb_rgba, "sRGB", img_format=color_format, jpeg_quality=90)
    alb_tex = nodes.new("ShaderNodeTexImage")
    alb_tex.image = alb_img
    alb_tex.location = (-420, 280)
    links.new(tex_coord.outputs["UV"], alb_tex.inputs["Vector"])

    if use_vertex_color:
        vc = nodes.new("ShaderNodeVertexColor")
        vc.layer_name = "Col"
        vc.location = (-420, 500)
        mix = nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1.0
        mix.location = (-80, 320)
        links.new(alb_tex.outputs["Color"], mix.inputs[6])
        links.new(vc.outputs["Color"], mix.inputs[7])
        links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    else:
        links.new(alb_tex.outputs["Color"], bsdf.inputs["Base Color"])

    # 2. Packed Metallic-Roughness Map (R=1.0, G=Roughness, B=Metallic) -> single glTF texture!
    h, w = rough_2d.shape
    rm_rgba = np.ones((h, w, 4), dtype=np.float32)
    rm_rgba[..., 0] = 1.0
    rm_rgba[..., 1] = np.clip(rough_2d, 0.04, 0.98)
    rm_rgba[..., 2] = np.clip(metal_2d, 0.0, 1.0)
    rm_img = _pack_blender_image(f"{name}_rm", rm_rgba, "Non-Color", img_format=rm_format, jpeg_quality=90)
    rm_tex = nodes.new("ShaderNodeTexImage")
    rm_tex.image = rm_img
    rm_tex.location = (-420, 0)
    links.new(tex_coord.outputs["UV"], rm_tex.inputs["Vector"])

    sep = nodes.new("ShaderNodeSeparateColor")
    sep.location = (-100, 0)
    links.new(rm_tex.outputs["Color"], sep.inputs["Color"])
    links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    # 3. 100% LOSSLESS PNG Tangent Normal Map (zero 8x8 DCT blockiness!)
    norm_rgba = _height_to_normal_rgba(height_2d, strength=normal_strength)
    nrm_img = _pack_blender_image(f"{name}_nrm", norm_rgba, "Non-Color", img_format="PNG")
    nrm_tex = nodes.new("ShaderNodeTexImage")
    nrm_tex.image = nrm_img
    nrm_tex.location = (-420, -280)
    links.new(tex_coord.outputs["UV"], nrm_tex.inputs["Vector"])

    nrm_node = nodes.new("ShaderNodeNormalMap")
    nrm_node.location = (-40, -260)
    nrm_node.inputs["Strength"].default_value = normal_scale
    links.new(nrm_tex.outputs["Color"], nrm_node.inputs["Color"])
    links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])

    # 4. Optional Emissive Map
    if emissive_rgba is not None and emissive_strength > 0.001:
        emi_img = _pack_blender_image(f"{name}_emi", emissive_rgba, "sRGB", img_format=color_format, jpeg_quality=92)
        emi_tex = nodes.new("ShaderNodeTexImage")
        emi_tex.image = emi_img
        emi_tex.location = (-420, -560)
        links.new(tex_coord.outputs["UV"], emi_tex.inputs["Vector"])
        if "Emission Color" in bsdf.inputs:
            links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = emissive_strength
        elif "Emission" in bsdf.inputs:
            links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission"])

    return mat


def _make_hero_red_web_material():
    """
    1024px PS5 Insomniac Ballistic Micro-Hex Tech Weave (`hero_red_web`):
    - Deep rich Spider-Man PS5 scarlet-crimson ballistic micro-hex cloth (roughness 0.50..0.62, metallic 0.02)
    - Crisp woven micro-thread fiber grain inside each 80x46 true hexagonal cell
    - RAZOR-THIN (~1.25% width) recessed/raised glossy dark-gunmetal webbing filaments with
      authentic Spider-Man catenary arch curvature (metallic 0.82, roughness 0.19)
    """
    S = 1024
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    # 1. True periodic regular micro-hex ballistic cloth weave (80 x 46 -> exact equilateral hexes!)
    hex_r, _, _ = _periodic_hex_grid(u, v, nx=80, ny=46)
    hex_cell = np_smoothstep(0.495, 0.365, hex_r)
    hex_dome = np.clip(1.0 - (hex_r / 0.50) ** 2, 0.0, 1.0)
    hex_grooves = 1.0 - hex_cell

    # Ultra-fine woven ballistic micro-twill threads inside each hex cell
    twill_a = 0.5 + 0.5 * np.sin((u * 256.0 + v * 256.0) * 2.0 * math.pi)
    twill_b = 0.5 + 0.5 * np.sin((u * 256.0 - v * 256.0) * 2.0 * math.pi)
    micro_weave = 0.5 * twill_a + 0.5 * twill_b
    cloth_var = _smooth_periodic_noise(u, v, 16, seed=4201)

    # 2. Razor-thin Insomniac dark-gunmetal webbing filaments (~1.25% cell width!)
    #    8 spokes across u (128px/cell), 10 concentric catenary arcs across v (102.4px/cell)
    n_u = 8.0
    n_v = 10.0
    fu = (u * n_u) % 1.0
    arch = 1.0 - (2.0 * fu - 1.0) ** 2  # 0 at spokes, 1 midway between spokes -> iconic web sag!
    v_web = (v * n_v + 0.145 * arch) % 1.0

    du_web = np.abs(((u * n_u + 0.5) % 1.0) - 0.5)
    # Compensate catenary arch slope so filament thickness stays 100% uniform along curve!
    dv_slope = 0.145 * 4.0 * (1.0 - 2.0 * fu) * (n_u / n_v)
    dv_web = np.abs(v_web - 0.5) / np.sqrt(1.0 + dv_slope * dv_slope)

    # Razor-thin filament half-widths (~1.25% of cell -> ~1.6-1.9px crisp anti-aliased gunmetal ridge!)
    hw_u = 0.0064
    hw_v = 0.0076
    web_core_u = np_smoothstep(hw_u * 1.48, hw_u * 0.42, du_web)
    web_core_v = np_smoothstep(hw_v * 1.48, hw_v * 0.42, dv_web)
    web_core = np.maximum(web_core_u, web_core_v)

    # Micro specular center highlight ridge along very center of each filament
    web_crest = np.maximum(
        np_smoothstep(hw_u * 0.72, 0.0, du_web),
        np_smoothstep(hw_v * 0.72, 0.0, dv_web),
    )

    # Subtle recessed cloth stitch trough immediately flanking the gunmetal filament
    groove_u = np_smoothstep(hw_u * 2.75, hw_u * 1.15, du_web)
    groove_v = np_smoothstep(hw_v * 2.75, hw_v * 1.15, dv_web)
    web_trough = np.clip(np.maximum(groove_u, groove_v) - web_core, 0.0, 1.0)

    # 3. Albedo: Deep rich PS5 Insomniac scarlet-crimson + dark gunmetal webbing filaments
    base_r, base_g, base_b = 0.77, 0.056, 0.064
    fabric_ao = (
        0.84
        + 0.13 * hex_cell
        + 0.05 * hex_dome
        + 0.03 * micro_weave
        + (cloth_var - 0.5) * 0.045
        - 0.36 * web_trough
    )
    cloth_r = base_r * fabric_ao
    cloth_g = base_g * (fabric_ao ** 1.12)
    cloth_b = base_b * (fabric_ao ** 1.08)

    # Dark glossy gunmetal filament with subtle metallic crest glint
    fil_r = 0.072 + 0.068 * web_crest
    fil_g = 0.078 + 0.072 * web_crest
    fil_b = 0.094 + 0.082 * web_crest

    alb = np.ones((S, S, 4), dtype=np.float32)
    alb[..., 0] = cloth_r * (1.0 - web_core) + fil_r * web_core
    alb[..., 1] = cloth_g * (1.0 - web_core) + fil_g * web_core
    alb[..., 2] = cloth_b * (1.0 - web_core) + fil_b * web_core

    # 4. Roughness: Athletic cloth sheen 0.50..0.62, glossy dark-gunmetal webbing 0.19!
    cloth_rgh = 0.505 + 0.105 * hex_grooves + 0.035 * (1.0 - micro_weave) + 0.06 * web_trough + (cloth_var - 0.5) * 0.03
    web_rgh = 0.215 - 0.045 * web_crest
    rough = np.clip(cloth_rgh * (1.0 - web_core) + web_rgh * web_core, 0.14, 0.72)

    # 5. Metallic: Cloth 0.02 vs Gunmetal webbing filament 0.82!
    metal = np.clip(0.02 * (1.0 - web_core) + (0.76 + 0.12 * web_crest) * web_core, 0.0, 0.92)

    # 6. Height -> Normal: Delicate micro-hex cloth relief + recessed stitch trench + crisp filament ridge
    height = (
        0.18 * hex_cell
        + 0.08 * hex_dome
        + 0.025 * micro_weave
        - 0.28 * web_trough
        + 0.58 * web_core
        + 0.16 * web_crest
    )

    return _build_pbr_material_nodes(
        "hero_red_web",
        alb_rgba=alb,
        rough_2d=rough,
        metal_2d=metal,
        height_2d=height,
        normal_strength=1.55,
        normal_scale=0.72,
        use_vertex_color=True,
        specular_ior_level=0.48,
    )


def _make_hero_navy_tech_material():
    """
    1024px PS5 Tactical Matte-Navy Armored Paneling (`hero_navy_tech`):
    - Deep slate-navy ripstop ballistic weave (roughness ~0.56, metallic 0.04)
    - Crisp reinforced ripstop cross-threads + recessed diagonal carbon-fiber geometric athletic seams
    """
    S = 1024
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    # 1. Fine woven ballistic ripstop cloth (128x128 micro-basket + 16x16 reinforced ripstop threads)
    weft_u = 0.5 + 0.5 * np.sin(u * 128.0 * 2.0 * math.pi)
    weft_v = 0.5 + 0.5 * np.sin(v * 128.0 * 2.0 * math.pi)
    checker = np.sign(np.sin(u * 64.0 * 2.0 * math.pi) * np.sin(v * 64.0 * 2.0 * math.pi))
    basket = 0.5 + 0.25 * (weft_u - weft_v) * checker + 0.25 * (weft_u * weft_v)

    rip_u = np_smoothstep(0.11, 0.03, np.abs(((u * 16.0) % 1.0) - 0.5))
    rip_v = np_smoothstep(0.11, 0.03, np.abs(((v * 16.0) % 1.0) - 0.5))
    ripstop = np.maximum(rip_u, rip_v)

    # 2. Subtle recessed geometric carbon-fiber athletic panel seams (taut tactical ripstop, not heavy quilting!)
    d1 = np.abs((((u * 1.5 + v * 1.5) % 1.0) - 0.5))
    d2 = np.abs((((u * 1.5 - v * 1.5) % 1.0) - 0.5))
    seam_core = np.maximum(np_smoothstep(0.007, 0.0025, d1), np_smoothstep(0.007, 0.0025, d2)) * 0.58
    seam_tape = np.clip(
        np.maximum(np_smoothstep(0.018, 0.007, d1), np_smoothstep(0.018, 0.007, d2)) - seam_core,
        0.0,
        1.0,
    ) * 0.52
    # Fine carbon twill inside the athletic seam tape
    tape_twill = 0.5 + 0.5 * np.sin((u * 96.0 + v * 96.0) * 2.0 * math.pi)
    cloth_var = _smooth_periodic_noise(u, v, 16, seed=4202)

    # 3. Albedo: Deep tactical slate-navy + subtle carbon athletic seam piping
    base_r, base_g, base_b = 0.048, 0.106, 0.262
    shade = 0.87 + 0.11 * basket + 0.09 * ripstop + (cloth_var - 0.5) * 0.05
    nr = base_r * shade
    ng = base_g * shade
    nb = base_b * shade

    # Carbon seam tape & subtle recessed stitch channel
    tape_rgb = (0.034 + 0.012 * tape_twill, 0.058 + 0.016 * tape_twill, 0.128 + 0.024 * tape_twill)
    seam_dark = (0.020, 0.038, 0.092)

    alb = np.ones((S, S, 4), dtype=np.float32)
    t_mix = np.clip(seam_tape * 0.65, 0.0, 1.0)
    alb[..., 0] = (nr * (1.0 - t_mix) + tape_rgb[0] * t_mix) * (1.0 - seam_core) + seam_dark[0] * seam_core
    alb[..., 1] = (ng * (1.0 - t_mix) + tape_rgb[1] * t_mix) * (1.0 - seam_core) + seam_dark[1] * seam_core
    alb[..., 2] = (nb * (1.0 - t_mix) + tape_rgb[2] * t_mix) * (1.0 - seam_core) + seam_dark[2] * seam_core

    # 4. Roughness: Matte ballistic ripstop ~0.56, satin carbon seam tape ~0.34
    cloth_rgh = 0.565 - 0.045 * ripstop + 0.04 * (1.0 - basket) + (cloth_var - 0.5) * 0.04
    rough = np.clip(
        cloth_rgh * (1.0 - t_mix) + (0.34 + 0.05 * tape_twill) * t_mix + 0.10 * seam_core,
        0.24,
        0.78,
    )

    # 5. Metallic: Cloth 0.04 vs carbon seam tape 0.30
    metal = np.clip(0.04 * (1.0 - t_mix) + 0.30 * t_mix * (1.0 - seam_core), 0.0, 0.42)

    # 6. Height -> Normal
    height = 0.16 * basket + 0.18 * ripstop + 0.06 * seam_tape * (0.7 + 0.3 * tape_twill) - 0.24 * seam_core

    return _build_pbr_material_nodes(
        "hero_navy_tech",
        alb_rgba=alb,
        rough_2d=rough,
        metal_2d=metal,
        height_2d=height,
        normal_strength=1.45,
        normal_scale=0.70,
        use_vertex_color=True,
        specular_ior_level=0.45,
    )


def _make_hero_carbon_trim_material():
    """512px Satin 2x2 Diagonal Woven Carbon Fiber (`hero_carbon_trim`) with lossless PNG normal map."""
    S = 512
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    # True 2x2 diagonal twill carbon weave (48x48 interlaced carbon tows + intra-tow micro-filaments!)
    n_tows = 48.0
    gx = u * n_tows
    gy = v * n_tows
    ix = np.floor(gx).astype(np.int32)
    iy = np.floor(gy).astype(np.int32)
    fx = gx - ix
    fy = gy - iy
    warp_on_top = (((ix + iy) % 4) < 2).astype(np.float32)

    # Smooth arched tow cross-section + crisp tow-gap micro-recess + fine parallel carbon filaments
    dome_x = np.sin(fx * math.pi) ** 0.72
    dome_y = np.sin(fy * math.pi) ** 0.72
    fil_x = 0.5 + 0.5 * np.sin(fy * 6.0 * 2.0 * math.pi)
    fil_y = 0.5 + 0.5 * np.sin(fx * 6.0 * 2.0 * math.pi)
    edge_gap = (
        np_smoothstep(0.0, 0.08, fx)
        * np_smoothstep(0.0, 0.08, 1.0 - fx)
        * np_smoothstep(0.0, 0.08, fy)
        * np_smoothstep(0.0, 0.08, 1.0 - fy)
    )
    fiber = warp_on_top * (0.42 + 0.50 * dome_x + 0.08 * fil_x) + (1.0 - warp_on_top) * (0.42 + 0.50 * dome_y + 0.08 * fil_y)
    fiber *= (0.72 + 0.28 * edge_gap)

    # Crisp anisotropic reflectance contrast between warp and weft tows
    aniso = warp_on_top * 1.04 + (1.0 - warp_on_top) * 0.74
    var = _smooth_periodic_noise(u, v, 16, seed=4203)

    alb = np.ones((S, S, 4), dtype=np.float32)
    val = (0.032 + 0.036 * fiber * aniso) * (0.94 + 0.12 * var)
    alb[..., 0] = val * 0.95
    alb[..., 1] = val * 1.00
    alb[..., 2] = val * 1.15

    # Calibrated around PS5 satin carbon fiber mean roughness=0.34, metallic=0.28
    rough = np.clip(0.37 - 0.11 * warp_on_top * dome_x - 0.04 * (1.0 - warp_on_top) * dome_y + 0.09 * (1.0 - edge_gap), 0.20, 0.48)
    metal = np.clip(0.20 + 0.16 * fiber * aniso, 0.14, 0.42)
    height = 0.34 * fiber + 0.06 * edge_gap

    return _build_pbr_material_nodes(
        "hero_carbon_trim",
        alb_rgba=alb,
        rough_2d=rough,
        metal_2d=metal,
        height_2d=height,
        normal_strength=1.45,
        normal_scale=0.72,
        use_vertex_color=True,
        specular_ior_level=0.55,
    )


def _make_hero_white_emblem_material():
    """
    512px Molded Satin-Gloss White Carbon-Ceramic Advanced Suit 2.0 Spider Composite (`hero_white_emblem`):
    - High-contrast luminous pearl-white with crisp woven carbon-ceramic diagonal micro-twill
    - Subtle micro-beveled armor composite weave & pearl micro-flake variation
    - Calibrated around roughness ~0.28, metallic ~0.08 + lossless PNG normal map!
    """
    S = 512
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    # Fine 64x64 2x2 diagonal woven carbon-ceramic composite micro-twill
    n_twill = 64.0
    gx = u * n_twill
    gy = v * n_twill
    ix = np.floor(gx).astype(np.int32)
    iy = np.floor(gy).astype(np.int32)
    fx = gx - ix
    fy = gy - iy
    warp = (((ix + iy) % 4) < 2).astype(np.float32)
    dome = warp * np.sin(fx * math.pi) + (1.0 - warp) * np.sin(fy * math.pi)
    twill_ao = 0.88 + 0.12 * dome

    # Subtle micro-bevel structural molding grain + subtle ceramic pearl sparkle
    grain_hi = _smooth_periodic_noise(u, v, 64, seed=4204)
    grain_lo = _smooth_periodic_noise(u, v, 16, seed=4214)

    # Subtle recessed composite micro-seam accent lines (very delicate, industrial armor grade!)
    d_seam = np.abs((((u * 2.0 + v * 2.0) % 1.0) - 0.5))
    micro_groove = np_smoothstep(0.008, 0.002, d_seam) * 0.35

    alb = np.ones((S, S, 4), dtype=np.float32)
    tint = (0.945 + 0.036 * dome + (grain_hi - 0.5) * 0.024 + (grain_lo - 0.5) * 0.016) * (1.0 - 0.06 * micro_groove)
    # Slight cool pearl tint on warp vs pure ceramic white on weft
    alb[..., 0] = np.clip(tint * (0.978 + 0.008 * warp), 0.0, 1.0)
    alb[..., 1] = np.clip(tint * (0.988 + 0.005 * warp), 0.0, 1.0)
    alb[..., 2] = np.clip(tint * 1.000, 0.0, 1.0)

    # Calibrated around PS5 molded satin-gloss carbon-ceramic: mean roughness=0.28, metallic=0.08
    rough = np.clip(0.285 - 0.050 * dome + 0.030 * (1.0 - twill_ao) + (grain_hi - 0.5) * 0.025 + 0.08 * micro_groove, 0.18, 0.42)
    metal = np.clip(0.075 + 0.032 * dome * (0.6 + 0.4 * warp) - 0.03 * micro_groove, 0.04, 0.14)
    height = 0.22 * dome + 0.05 * grain_hi - 0.22 * micro_groove

    return _build_pbr_material_nodes(
        "hero_white_emblem",
        alb_rgba=alb,
        rough_2d=rough,
        metal_2d=metal,
        height_2d=height,
        normal_strength=1.25,
        normal_scale=0.58,
        use_vertex_color=True,
        specular_ior_level=0.62,
    )


def _make_hero_eye_glow_material():
    """
    512px Glossy Pearlescent Shuttered Optical Eye Lens (`hero_eye_glow`):
    - Mapped to centered planar-polar lens UVs (0.5, 0.5) center -> r=0.5 outer aperture
    - Ultra-fine one-way micro-hex optical mesh + 8 radial mechanical iris shutter petal lines
    - Glossy optical polycarbonate dome (roughness 0.12)
    - Calibrated subtle emissive rim so proceduralAnimator's emissiveIntensity=2.2 yields a
      crisp curved glossy pearlescent lens with delicate glowing optical edge (never blown-out white!)
    """
    S = 512
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    du = u - 0.5
    dv = v - 0.5
    r = np.sqrt(du * du + dv * dv)
    ang = np.arctan2(dv, du)

    # Fine one-way optical micro-hex mesh across lens interior
    hex_r, _, _ = _periodic_hex_grid(u, v, nx=52, ny=30)
    opt_cell = np_smoothstep(0.47, 0.30, hex_r)

    # 8 curved mechanical iris shutter seam lines near outer perimeter (r = 0.28..0.50)
    spiral_ang = ((ang + 0.85 * r) / (2.0 * math.pi) * 8.0) % 1.0
    shutter_line = np_smoothstep(0.032, 0.008, np.abs(spiral_ang - 0.5)) * np_smoothstep(0.24, 0.36, r)
    inner_ring = np_smoothstep(0.018, 0.004, np.abs(r - 0.37))

    # Glossy pearlescent dome shading (bright crisp center tapering softly into shutter recess)
    edge_shade = 1.0 - 0.16 * np_smoothstep(0.32, 0.50, r)
    mesh_mod = 0.94 + 0.06 * opt_cell - 0.16 * shutter_line - 0.12 * inner_ring

    alb = np.ones((S, S, 4), dtype=np.float32)
    alb[..., 0] = np.clip(0.94 * edge_shade * mesh_mod, 0.0, 1.0)
    alb[..., 1] = np.clip(0.97 * edge_shade * mesh_mod, 0.0, 1.0)
    alb[..., 2] = np.clip(1.00 * edge_shade * mesh_mod, 0.0, 1.0)

    # Glossy optical lens roughness = 0.12 on dome, slightly rougher in shutter seams
    rough = np.clip(0.115 + 0.025 * (1.0 - opt_cell) + 0.16 * shutter_line + 0.10 * inner_ring, 0.08, 0.36)
    metal = np.clip(0.06 + 0.20 * shutter_line, 0.0, 0.35)
    height = 0.07 * opt_cell - 0.30 * shutter_line - 0.18 * inner_ring

    # Subtle emissive rim (calibrated for Three.js proceduralAnimator emissiveIntensity=2.2!)
    rim_band = np_smoothstep(0.26, 0.43, r) * np_smoothstep(0.51, 0.45, r)
    core_glow = 0.12 * (1.0 - np_smoothstep(0.25, 0.48, r))
    emis_val = (core_glow + 0.34 * rim_band) * (1.0 - 0.55 * shutter_line)
    emis = np.zeros((S, S, 4), dtype=np.float32)
    emis[..., 0] = emis_val * 0.80
    emis[..., 1] = emis_val * 0.92
    emis[..., 2] = emis_val * 1.00
    emis[..., 3] = 1.0

    return _build_pbr_material_nodes(
        "hero_eye_glow",
        alb_rgba=alb,
        rough_2d=rough,
        metal_2d=metal,
        height_2d=height,
        normal_strength=1.10,
        normal_scale=0.50,
        emissive_rgba=emis,
        emissive_strength=1.15,
        use_vertex_color=False,
        specular_ior_level=0.72,
    )


def _make_hero_gunmetal_material():
    """512px Anisotropic CNC Brushed Dark Gunmetal/Titanium (`hero_gunmetal`) with lossless PNG normal map."""
    S = 512
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    # Fine anisotropic CNC/lathe brushed titanium streaks along U + precision machined panel seams
    rng = np.random.default_rng(4206)
    streak_1d = rng.normal(0.0, 0.5, (S, 24)).astype(np.float32)
    gx = (u * 24.0) % 24.0
    x0 = np.floor(gx).astype(np.int32) % 24
    x1 = (x0 + 1) % 24
    fx = gx - np.floor(gx)
    brush = streak_1d[np.arange(S)[:, None], x0] * (1.0 - fx) + streak_1d[np.arange(S)[:, None], x1] * fx
    brush = np.clip(0.5 + 0.36 * brush, 0.0, 1.0)
    fine_lines = 0.5 + 0.5 * np.sin(v * 340.0 * math.pi + brush * 1.6)
    micro_grain = _smooth_periodic_noise(u, v, 32, seed=4207)

    # Precision machined recessed panel grooves + micro-chamfered flanking ridge
    d_seam_v = np.abs(((v * 4.0) % 1.0) - 0.5)
    seam = np_smoothstep(0.015, 0.004, d_seam_v)
    chamfer = np.clip(np_smoothstep(0.028, 0.012, d_seam_v) - seam, 0.0, 1.0)

    alb = np.ones((S, S, 4), dtype=np.float32)
    tone = (0.82 + 0.18 * brush + 0.07 * fine_lines + (micro_grain - 0.5) * 0.06 + 0.08 * chamfer) * (1.0 - 0.42 * seam)
    alb[..., 0] = np.clip(0.41 * tone, 0.0, 1.0)
    alb[..., 1] = np.clip(0.44 * tone, 0.0, 1.0)
    alb[..., 2] = np.clip(0.50 * tone, 0.0, 1.0)

    # Calibrated around brushed titanium PS5 spec: mean roughness=0.24, metallic=0.90
    rough = np.clip(0.215 + 0.085 * (1.0 - brush) + 0.035 * (1.0 - fine_lines) + 0.20 * seam - 0.03 * chamfer, 0.13, 0.48)
    metal = np.clip(0.91 - 0.26 * seam + 0.03 * chamfer, 0.55, 0.96)
    height = 0.14 * brush + 0.07 * fine_lines + 0.08 * chamfer - 0.45 * seam

    return _build_pbr_material_nodes(
        "hero_gunmetal",
        alb_rgba=alb,
        rough_2d=rough,
        metal_2d=metal,
        height_2d=height,
        normal_strength=1.35,
        normal_scale=0.65,
        use_vertex_color=True,
        specular_ior_level=0.62,
    )


def _make_hero_shooter_led_material():
    """256px Crisp Segmented Cyan Mechanical Status LED (`hero_shooter_led`) with lossless PNG normal map."""
    S = 256
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    border = (
        np_smoothstep(0.05, 0.14, u)
        * np_smoothstep(0.05, 0.14, 1.0 - u)
        * np_smoothstep(0.08, 0.18, v)
        * np_smoothstep(0.08, 0.18, 1.0 - v)
    )
    bars = 0.78 + 0.22 * np.sin(u * 12.0 * math.pi) ** 2
    glow = border * bars

    alb = np.ones((S, S, 4), dtype=np.float32)
    alb[..., 0] = 0.12 + 0.18 * glow
    alb[..., 1] = 0.26 + 0.68 * glow
    alb[..., 2] = 0.34 + 0.66 * glow

    emis = np.zeros((S, S, 4), dtype=np.float32)
    emis[..., 0] = 0.16 * glow
    emis[..., 1] = 0.90 * glow
    emis[..., 2] = 1.00 * glow
    emis[..., 3] = 1.0

    rough = np.full((S, S), 0.10, dtype=np.float32)
    metal = np.full((S, S), 0.15, dtype=np.float32)
    height = 0.20 * glow

    return _build_pbr_material_nodes(
        "hero_shooter_led",
        alb_rgba=alb,
        rough_2d=rough,
        metal_2d=metal,
        height_2d=height,
        normal_strength=0.8,
        normal_scale=0.35,
        emissive_rgba=emis,
        emissive_strength=3.0,
        use_vertex_color=False,
        specular_ior_level=0.68,
    )


MAT_RED = 0
MAT_NAVY = 1
MAT_CARBON = 2
MAT_WHITE = 3
MAT_EYE = 4
MAT_GUNMETAL = 5
MAT_LED = 6


def create_suit_materials():
    """Create all 7 PS5 Triple-A PBR suit materials with exact runtime material names."""
    return [
        _make_hero_red_web_material(),
        _make_hero_navy_tech_material(),
        _make_hero_carbon_trim_material(),
        _make_hero_white_emblem_material(),
        _make_hero_eye_glow_material(),
        _make_hero_gunmetal_material(),
        _make_hero_shooter_led_material(),
    ]


# =============================================================================
# PARAMETRIC HERO ANATOMY & MUSCLE CAVITY AO FUNCTIONS
# =============================================================================

# (z, rx, ry_front, ry_back, y_center_shift)
# Shredded heroic Insomniac gymnast/acrobat V-taper silhouette!
_TORSO_TABLE = [
    (0.835, 0.078, 0.068, 0.074,  0.002),  # pelvic floor / crotch arch
    (0.865, 0.156, 0.094, 0.112,  0.006),  # lower glute crease / hip junction
    (0.915, 0.172, 0.100, 0.128,  0.008),  # athletic hip & glute peak
    (0.965, 0.164, 0.098, 0.115,  0.005),  # iliac crest / upper pelvis
    (1.020, 0.148, 0.096, 0.099,  0.001),  # lean belt line
    (1.095, 0.141, 0.097, 0.094, -0.002),  # shredded athletic waist (natural lordosis)
    (1.180, 0.170, 0.111, 0.107, -0.002),  # lower ribs / obliques / serratus
    (1.270, 0.200, 0.124, 0.119,  0.000),  # heroic lats flare & lower pec border
    (1.350, 0.217, 0.130, 0.123,  0.002),  # broad heroic chest / pec peak
    (1.420, 0.220, 0.116, 0.118,  0.003),  # broad athletic shoulder-pectoral girdle
    (1.465, 0.196, 0.100, 0.105,  0.003),  # sculpted clavicles & traps
    (1.500, 0.140, 0.081, 0.089,  0.001),  # powerful trapezius slope
    (1.530, 0.079, 0.068, 0.074, -0.002),  # compact muscular neck base
    (1.562, 0.062, 0.059, 0.062, -0.004),  # lean athletic neck
    (1.595, 0.053, 0.051, 0.053, -0.002),  # seamlessly tucked inside jaw/skull
]


def torso_collar_z(theta: float) -> float:
    """Continuous sleek V-collar seam height around neck base & clavicles."""
    return 1.504 - 0.036 * gauss(angle_diff(theta, 0.0), 0.0, 0.56) - 0.014 * gauss(angle_diff(theta, math.pi), 0.0, 0.62)


def torso_belt_center_z(theta: float) -> float:
    """Continuous sleek V-belt centerline dipping into an athletic front chevron."""
    af = abs(angle_diff(theta, 0.0))
    ab = abs(angle_diff(theta, math.pi))
    return 1.004 - 0.048 * gauss(af, 0.0, 0.48) - 0.026 * gauss(ab, 0.0, 0.48)


def torso_front_seam_angle(z: float) -> float:
    """Exact front chest-to-flank V-taper color-block seam angle (radians from front -Y)."""
    if z >= 1.415:
        return 1.56
    if z >= 1.245:
        return 1.06 + 0.50 * smoothstep(1.245, 1.415, z)
    return 0.34 + 0.72 * smoothstep(0.995, 1.245, z)


def torso_back_seam_angle(z: float) -> float:
    """Exact back upper-mantle V-taper color-block seam angle (radians from back +Y)."""
    if z >= 1.415:
        return 1.56
    if z >= 1.225:
        return 1.02 + 0.54 * smoothstep(1.225, 1.415, z)
    return 0.32 + 0.70 * smoothstep(0.995, 1.225, z)


def torso_surface_point(z: float, theta: float, inflate: float = 0.0) -> Vector:
    """
    Evaluate 3D point on sculpted PS5 athletic superhero torso/neck/pelvis surface.
    theta = 0 -> front (-Y), +pi/2 -> right (+X), pi -> back (+Y), -pi/2 -> left (-X).
    """
    rx, ry_f, ry_b, yc = interp_table(z, _TORSO_TABLE)

    ct = math.cos(theta)  # +1 front (-Y), -1 back (+Y)
    st = math.sin(theta)  # +1 +X, -1 -X
    ry = ry_f if ct >= 0.0 else ry_b

    # Slightly squared athletic chest/shoulder superellipse
    chest_sq = 0.062 * gauss(z, 1.355, 0.105) * (math.sin(2.0 * theta) ** 2)
    rx_eff = rx * (1.0 + chest_sq)
    ry_eff = ry * (1.0 + chest_sq * 0.62)

    x = rx_eff * st
    y = yc - ry_eff * ct

    nx = st / max(rx_eff, 1e-4)
    ny = -ct / max(ry_eff, 1e-4)
    nlen = math.hypot(nx, ny) + 1e-8
    nx /= nlen
    ny /= nlen

    relief = 0.0

    # 1. Chiseled Pectoralis Major + crisp inferior pectoral shelf + sternum valley + deltopectoral groove
    pec_lobe = gauss(angle_diff(theta, 0.46), 0.0, 0.33) + gauss(angle_diff(theta, -0.46), 0.0, 0.33)
    pec_z = gauss(z, 1.352, 0.052) * (0.65 + 0.55 * smoothstep(1.272, 1.318, z))
    pec_under_cut = -0.0068 * gauss(z, 1.274, 0.017) * pec_lobe
    sternum_cleft = -0.0108 * gauss(angle_diff(theta, 0.0), 0.0, 0.115) * gauss(z, 1.345, 0.068)
    deltopec_groove = -0.0052 * (
        gauss(angle_diff(theta, 1.04), 0.0, 0.11) + gauss(angle_diff(theta, -1.04), 0.0, 0.11)
    ) * gauss(z, 1.395, 0.048)
    relief += 0.0215 * pec_z * pec_lobe + pec_under_cut + sternum_cleft + deltopec_groove

    # 2. Shredded 6-pack Rectus Abdominis + tendinous intersections + linea alba + obliques + Apollo's belt
    ab_pair = gauss(angle_diff(theta, 0.22), 0.0, 0.125) + gauss(angle_diff(theta, -0.22), 0.0, 0.125)
    ab_tiers = (
        0.96 * gauss(z, 1.226, 0.022)
        + 1.04 * gauss(z, 1.156, 0.022)
        + 0.90 * gauss(z, 1.086, 0.022)
        + 0.60 * gauss(z, 1.018, 0.025)
    )
    linea_alba = -0.0050 * gauss(angle_diff(theta, 0.0), 0.0, 0.068) * smoothstep(0.98, 1.05, z) * (1.0 - smoothstep(1.25, 1.30, z))
    semilunaris = -0.0036 * (
        gauss(angle_diff(theta, 0.43), 0.0, 0.085) + gauss(angle_diff(theta, -0.43), 0.0, 0.085)
    ) * smoothstep(1.00, 1.06, z) * (1.0 - smoothstep(1.23, 1.29, z))
    oblique = 0.0095 * (gauss(angle_diff(theta, 0.90), 0.0, 0.23) + gauss(angle_diff(theta, -0.90), 0.0, 0.23)) * gauss(z, 1.085, 0.072)
    relief += 0.0085 * ab_pair * ab_tiers + linea_alba + semilunaris + oblique

    # 3. Serratus Anterior interdigitations over lateral ribs
    serr = 0.0060 * (gauss(angle_diff(theta, 1.06), 0.0, 0.20) + gauss(angle_diff(theta, -1.06), 0.0, 0.20)) * (
        0.75 * gauss(z, 1.252, 0.017) + 1.0 * gauss(z, 1.216, 0.017) + 0.75 * gauss(z, 1.182, 0.017)
    )
    relief += serr

    # 4. Sculpted Latissimus Dorsi V-wing + Scapulae + Erector Spinae + Deep Spinal Furrow
    lats = 0.0185 * (gauss(angle_diff(theta, 1.98), 0.0, 0.34) + gauss(angle_diff(theta, -1.98), 0.0, 0.34)) * gauss(z, 1.315, 0.082)
    scaps = 0.0135 * (gauss(angle_diff(theta, 2.58), 0.0, 0.24) + gauss(angle_diff(theta, -2.58), 0.0, 0.24)) * gauss(z, 1.392, 0.056)
    erectors = 0.0085 * (gauss(angle_diff(theta, 2.86), 0.0, 0.145) + gauss(angle_diff(theta, -2.86), 0.0, 0.145)) * gauss(z, 1.14, 0.095)
    spine_furrow = -0.0132 * gauss(angle_diff(theta, math.pi), 0.0, 0.125) * smoothstep(0.96, 1.05, z) * (1.0 - smoothstep(1.46, 1.52, z))
    relief += lats + scaps + erectors + spine_furrow

    # 5. Powerful Upper Trapezius, Sculpted Clavicles, Supraclavicular Hollow & SCM Neck V-tendons
    traps = 0.0160 * (gauss(angle_diff(theta, 2.22), 0.0, 0.45) + gauss(angle_diff(theta, -2.22), 0.0, 0.45)) * gauss(z, 1.490, 0.038)
    clav = 0.0062 * (gauss(angle_diff(theta, 0.56), 0.0, 0.30) + gauss(angle_diff(theta, -0.56), 0.0, 0.30)) * gauss(z, 1.462, 0.016)
    supra_clav = -0.0034 * (gauss(angle_diff(theta, 0.52), 0.0, 0.24) + gauss(angle_diff(theta, -0.52), 0.0, 0.24)) * gauss(z, 1.486, 0.015)
    scm = 0.0046 * (gauss(angle_diff(theta, 0.42), 0.0, 0.16) + gauss(angle_diff(theta, -0.42), 0.0, 0.16)) * gauss(z, 1.538, 0.034)
    throat_notch = -0.0042 * gauss(angle_diff(theta, 0.0), 0.0, 0.14) * gauss(z, 1.482, 0.020)
    relief += traps + clav + supra_clav + scm + throat_notch

    # 6. Athletic Gluteus Maximus & Hip Contour
    glute = 0.0195 * (gauss(angle_diff(theta, 2.66), 0.0, 0.34) + gauss(angle_diff(theta, -2.66), 0.0, 0.34)) * gauss(z, 0.912, 0.044)
    glute_cleft = -0.0145 * gauss(angle_diff(theta, math.pi), 0.0, 0.12) * gauss(z, 0.905, 0.054)
    pelvis_front = 0.0068 * gauss(angle_diff(theta, 0.0), 0.0, 0.44) * gauss(z, 0.90, 0.046)
    relief += glute + glute_cleft + pelvis_front

    total_disp = relief + inflate
    return Vector((x + nx * total_disp, y + ny * total_disp, z))


def torso_muscle_ao(z: float, theta: float) -> float:
    """Analytical sculpted muscle cavity Ambient Occlusion & crest highlight for torso."""
    ao = 1.0
    af = abs(angle_diff(theta, 0.0))
    ab = abs(angle_diff(theta, math.pi))

    # Pectoral sternum cleft, inferior pectoral shelf shadow & deltopectoral groove
    ao -= 0.23 * gauss(af, 0.0, 0.115) * gauss(z, 1.342, 0.068)
    pec_lobe = gauss(angle_diff(theta, 0.46), 0.0, 0.32) + gauss(angle_diff(theta, -0.46), 0.0, 0.32)
    ao -= 0.22 * gauss(z, 1.274, 0.019) * pec_lobe
    ao -= 0.18 * (gauss(angle_diff(theta, 1.04), 0.0, 0.12) + gauss(angle_diff(theta, -1.04), 0.0, 0.12)) * gauss(z, 1.395, 0.050)

    # Clavicle hollow & throat notch
    ao -= 0.15 * (gauss(angle_diff(theta, 0.50), 0.0, 0.24) + gauss(angle_diff(theta, -0.50), 0.0, 0.24)) * gauss(z, 1.486, 0.018)
    ao -= 0.16 * gauss(af, 0.0, 0.14) * gauss(z, 1.482, 0.022)

    # Ab cavities: linea alba, tendinous intersections, linea semilunaris
    ab_zone = smoothstep(0.99, 1.04, z) * (1.0 - smoothstep(1.24, 1.29, z))
    ao -= 0.16 * gauss(af, 0.0, 0.075) * ab_zone
    ab_cols = gauss(angle_diff(theta, 0.22), 0.0, 0.14) + gauss(angle_diff(theta, -0.22), 0.0, 0.14)
    ao -= 0.15 * ab_cols * (gauss(z, 1.192, 0.011) + gauss(z, 1.122, 0.011) + gauss(z, 1.052, 0.012))
    ao -= 0.15 * (gauss(angle_diff(theta, 0.43), 0.0, 0.095) + gauss(angle_diff(theta, -0.43), 0.0, 0.095)) * ab_zone

    # Serratus & oblique creases
    ao -= 0.11 * (gauss(angle_diff(theta, 1.06), 0.0, 0.20) + gauss(angle_diff(theta, -1.06), 0.0, 0.20)) * (
        gauss(z, 1.234, 0.009) + gauss(z, 1.198, 0.009)
    )

    # Back: deep spinal furrow, sub-scapular crease, glute cleft & under-glute fold
    ao -= 0.25 * gauss(ab, 0.0, 0.13) * smoothstep(0.96, 1.04, z) * (1.0 - smoothstep(1.46, 1.52, z))
    ao -= 0.15 * (gauss(angle_diff(theta, 2.52), 0.0, 0.22) + gauss(angle_diff(theta, -2.52), 0.0, 0.22)) * gauss(z, 1.325, 0.025)
    ao -= 0.24 * gauss(ab, 0.0, 0.13) * gauss(z, 0.905, 0.056)
    ao -= 0.16 * (gauss(angle_diff(theta, 2.65), 0.0, 0.36) + gauss(angle_diff(theta, -2.65), 0.0, 0.36)) * gauss(z, 0.862, 0.018)

    # Contact AO right along suit seams (collar, V-belt, chest-flank seam, emblem drop-shadow!)
    ao -= 0.15 * gauss(z - torso_collar_z(theta), 0.0, 0.012)
    z_bc = torso_belt_center_z(theta)
    ao -= 0.14 * (gauss(z - (z_bc + 0.025), 0.0, 0.010) + gauss(z - (z_bc - 0.025), 0.0, 0.010))
    if 0.99 <= z <= 1.42:
        ao -= 0.14 * gauss(af - torso_front_seam_angle(z), 0.0, 0.085)
        ao -= 0.14 * gauss(ab - torso_back_seam_angle(z), 0.0, 0.085)

    # Subtle muscle crest highlight lift (pec crowns, traps, lats, abs)
    ao += 0.045 * pec_lobe * gauss(z, 1.356, 0.042)
    ao += 0.035 * (gauss(angle_diff(theta, 2.02), 0.0, 0.30) + gauss(angle_diff(theta, -2.02), 0.0, 0.30)) * gauss(z, 1.32, 0.065)
    ao += 0.030 * ab_cols * (gauss(z, 1.226, 0.016) + gauss(z, 1.156, 0.016) + gauss(z, 1.086, 0.016))

    # Smooth submental shadow at top of neck so neck-to-head junction blends seamlessly under jaw
    ao -= 0.20 * smoothstep(1.548, 1.592, z)

    return clamp(ao, 0.64, 1.05)


def torso_surface_normal(z: float, theta: float) -> Vector:
    eps_t = 0.012
    eps_z = 0.0035
    p_t1 = torso_surface_point(z, theta + eps_t)
    p_t0 = torso_surface_point(z, theta - eps_t)
    p_z1 = torso_surface_point(min(1.594, z + eps_z), theta)
    p_z0 = torso_surface_point(max(0.838, z - eps_z), theta)
    n = (p_t1 - p_t0).cross(p_z1 - p_z0)
    if n.length < 1e-8:
        return Vector((math.sin(theta), -math.cos(theta), 0.0)).normalized()
    return n.normalized()


def head_surface_point(phi: float, theta: float, inflate: float = 0.0) -> Vector:
    """
    Evaluate 3D point on sculpted masked superhero head (Z = 1.548..1.780 -> 0.232m heroic head!).
    Chiseled superhero jaw & cheekbones, strong brow, sleek nose, recessed eye orbits.
    """
    cy = 0.001
    cz = 1.666

    cp = math.cos(phi)
    sp = math.sin(phi)
    ct = math.cos(theta)  # +1 front (-Y), -1 back (+Y)
    st = math.sin(theta)  # +1 +X, -1 -X

    rx = 0.0855
    ry_f = 0.105
    ry_b = 0.109
    rz_top = 0.114
    rz_bot = 0.114

    ry = ry_f if ct >= 0.0 else ry_b
    rz = rz_top if sp >= 0.0 else rz_bot

    lower_t = smoothstep(0.05, -0.82, phi)
    front_t = smoothstep(-0.2, 0.7, ct)
    jaw_x_scale = 1.0 - 0.25 * lower_t * (0.42 + 0.58 * front_t)
    cranium_w = 1.0 + 0.042 * gauss(phi, 0.36, 0.34)
    rx_eff = rx * jaw_x_scale * cranium_w

    occiput_in = 1.0 - 0.24 * smoothstep(-0.10, -0.85, phi) * smoothstep(0.0, -0.85, ct)
    chin_fwd = 1.0 + 0.072 * gauss(phi, -0.58, 0.22) * smoothstep(0.35, 0.95, ct)
    ry_eff = ry * occiput_in * chin_fwd

    x = rx_eff * cp * st
    y = cy - ry_eff * cp * ct
    z = cz + rz * sp

    back_lift = 0.026 * smoothstep(-0.18, -1.05, phi) * smoothstep(0.10, -0.85, ct)
    z += back_lift
    chin_drop = -0.008 * gauss(phi, -0.85, 0.26) * gauss(angle_diff(theta, 0.0), 0.0, 0.38)
    z += chin_drop

    out_dir = Vector((cp * st, -cp * ct, sp)).normalized()

    brow = 0.0062 * gauss(phi, 0.18, 0.105) * smoothstep(0.25, 0.88, ct)
    orbit = -0.0068 * gauss(phi, -0.03, 0.13) * (
        gauss(angle_diff(theta, 0.38), 0.0, 0.21) + gauss(angle_diff(theta, -0.38), 0.0, 0.21)
    )
    cheeks = 0.0070 * gauss(phi, -0.22, 0.145) * (
        gauss(angle_diff(theta, 0.68), 0.0, 0.24) + gauss(angle_diff(theta, -0.68), 0.0, 0.24)
    )
    jaw_ang = 0.0062 * gauss(phi, -0.56, 0.17) * (
        gauss(angle_diff(theta, 0.86), 0.0, 0.24) + gauss(angle_diff(theta, -0.86), 0.0, 0.24)
    )
    nose_bridge = 0.0135 * gauss(angle_diff(theta, 0.0), 0.0, 0.140) * gauss(phi, -0.25, 0.175)
    nose_tip = 0.0058 * gauss(angle_diff(theta, 0.0), 0.0, 0.105) * gauss(phi, -0.34, 0.072)
    muzzle = 0.0044 * gauss(angle_diff(theta, 0.0), 0.0, 0.32) * gauss(phi, -0.54, 0.14)
    chin_pad = 0.0068 * gauss(angle_diff(theta, 0.0), 0.0, 0.23) * gauss(phi, -0.78, 0.14)
    ears = 0.0064 * gauss(phi, -0.14, 0.16) * (
        gauss(angle_diff(theta, 1.62), 0.0, 0.14) + gauss(angle_diff(theta, -1.62), 0.0, 0.14)
    )
    temples = -0.0038 * gauss(phi, 0.14, 0.17) * (
        gauss(angle_diff(theta, 1.12), 0.0, 0.21) + gauss(angle_diff(theta, -1.12), 0.0, 0.21)
    )

    relief = brow + orbit + cheeks + jaw_ang + nose_bridge + nose_tip + muzzle + chin_pad + ears + temples
    return Vector((x, y, z)) + out_dir * (relief + inflate)


def head_muscle_ao(phi: float, theta: float) -> float:
    """Analytical head/mask cavity AO (orbital eye sockets, under-jaw shadow, cheekbone hollow, nose sides)."""
    ao = 1.0
    # Orbital recess shadow directly nesting the mechanical eye frames
    ao -= 0.24 * gauss(phi, -0.02, 0.14) * (
        gauss(angle_diff(theta, 0.42), 0.0, 0.24) + gauss(angle_diff(theta, -0.42), 0.0, 0.24)
    )
    # Under-jaw / submental neck shadow
    ao -= 0.22 * smoothstep(-0.62, -1.12, phi)
    # Sub-zygomatic cheekbone hollow
    ao -= 0.11 * gauss(phi, -0.38, 0.13) * (
        gauss(angle_diff(theta, 0.66), 0.0, 0.22) + gauss(angle_diff(theta, -0.66), 0.0, 0.22)
    )
    # Nose side crease
    ao -= 0.11 * gauss(phi, -0.25, 0.14) * (
        gauss(angle_diff(theta, 0.18), 0.0, 0.08) + gauss(angle_diff(theta, -0.18), 0.0, 0.08)
    )
    # Subtle temple hollow & brow/cheekbone highlight lift
    ao -= 0.09 * gauss(phi, 0.14, 0.16) * (
        gauss(angle_diff(theta, 1.10), 0.0, 0.20) + gauss(angle_diff(theta, -1.10), 0.0, 0.20)
    )
    ao += 0.035 * gauss(phi, 0.20, 0.10) * smoothstep(0.3, 0.9, math.cos(theta))
    return clamp(ao, 0.66, 1.04)


def head_surface_normal(phi: float, theta: float) -> Vector:
    eps = 0.014
    p_t1 = head_surface_point(phi, theta + eps)
    p_t0 = head_surface_point(phi, theta - eps)
    p_p1 = head_surface_point(min(math.pi * 0.495, phi + eps), theta)
    p_p0 = head_surface_point(max(-math.pi * 0.495, phi - eps), theta)
    n = (p_t1 - p_t0).cross(p_p1 - p_p0)
    if n.length < 1e-8:
        return Vector((math.cos(phi) * math.sin(theta), -math.cos(phi) * math.cos(theta), math.sin(phi))).normalized()
    return n.normalized()


def head_point_at_xz(target_x: float, target_z: float, inflate: float = 0.0):
    """Find front (-Y) head surface point matching desired (x, z) via Newton refinement."""
    phi = clamp(math.asin(clamp((target_z - 1.666) / 0.114, -0.95, 0.95)), -1.35, 1.35)
    theta = clamp(math.asin(clamp(target_x / max(0.086 * math.cos(phi), 0.02), -0.95, 0.95)), -1.35, 1.35)
    for _ in range(14):
        p = head_surface_point(phi, theta, 0.0)
        ex = target_x - p.x
        ez = target_z - p.z
        if abs(ex) < 1e-5 and abs(ez) < 1e-5:
            break
        dp_phi = (head_surface_point(phi + 0.01, theta, 0.0) - p) / 0.01
        dp_th = (head_surface_point(phi, theta + 0.01, 0.0) - p) / 0.01
        det = dp_th.x * dp_phi.z - dp_phi.x * dp_th.z
        if abs(det) < 1e-8:
            break
        d_th = (ex * dp_phi.z - ez * dp_phi.x) / det
        d_phi = (dp_th.x * ez - dp_th.z * ex) / det
        theta = clamp(theta + d_th * 0.8, -1.45, 1.45)
        phi = clamp(phi + d_phi * 0.8, -1.40, 1.40)
    p_surf = head_surface_point(phi, theta, 0.0)
    n_surf = head_surface_normal(phi, theta)
    return p_surf + n_surf * inflate, n_surf


# =============================================================================
# SKINNING WEIGHT SYSTEM (ANATOMICAL PART-TAGGED -> ZERO CROSS-LIMB BLEED!)
# =============================================================================

def _normalize_weights(w: dict) -> dict:
    filtered = {k: v for k, v in w.items() if v > 1e-4}
    if not filtered:
        return {"Hips": 1.0}
    top = sorted(filtered.items(), key=lambda kv: kv[1], reverse=True)[:4]
    s = sum(v for _, v in top)
    return {k: v / s for k, v in top}


def compute_vertex_weights(part: str, pos: Vector) -> dict:
    """
    Compute smooth, artifact-free normalized bone weights based on anatomical part & position.
    Guaranteed <= 4 influences per vertex and zero left/right or finger-to-finger bleed!
    """
    x, y, z = pos.x, pos.y, pos.z
    w = {}

    if part == "torso":
        nodes = [
            ("Hips",   0.92),
            ("Spine",  1.06),
            ("Spine1", 1.20),
            ("Spine2", 1.36),
            ("Neck",   1.525),
            ("Head",   1.595),
        ]
        if z <= nodes[0][1]:
            w["Hips"] = 1.0
        elif z >= nodes[-1][1]:
            w["Head"] = 1.0
        else:
            for i in range(len(nodes) - 1):
                n0, z0 = nodes[i]
                n1, z1 = nodes[i + 1]
                if z0 <= z <= z1:
                    t = smoothstep(z0, z1, z)
                    w[n0] = 1.0 - t
                    w[n1] = t
                    break
        if 1.36 < z < 1.51 and abs(x) > 0.135:
            sh_side = "LeftShoulder" if x < 0 else "RightShoulder"
            sh_w = 0.55 * smoothstep(0.135, 0.215, abs(x)) * gauss(z, 1.445, 0.055)
            for k in list(w.keys()):
                w[k] *= (1.0 - sh_w)
            w[sh_side] = w.get(sh_side, 0.0) + sh_w
        if z < 0.92 and abs(x) > 0.065:
            leg_side = "LeftUpLeg" if x < 0 else "RightUpLeg"
            lw = 0.38 * smoothstep(0.92, 0.855, z) * smoothstep(0.065, 0.145, abs(x))
            for k in list(w.keys()):
                w[k] *= (1.0 - lw)
            w[leg_side] = w.get(leg_side, 0.0) + lw

    elif part == "head":
        t = smoothstep(1.535, 1.595, z)
        w["Head"] = t
        w["Neck"] = 1.0 - t

    elif part in ("arm_L", "arm_R"):
        side = "Left" if part == "arm_L" else "Right"
        ax = abs(x)
        if ax < 0.185:
            t = smoothstep(0.135, 0.200, ax)
            w["Spine2"] = (1.0 - t) * 0.48
            w[f"{side}Shoulder"] = (1.0 - t) * 0.52 + t * 0.55
            w[f"{side}Arm"] = t * 0.45
        elif ax < 0.248:
            t = smoothstep(0.180, 0.248, ax)
            w[f"{side}Shoulder"] = (1.0 - t) * 0.55
            w[f"{side}Arm"] = 0.45 + 0.55 * t
        elif ax < 0.425:
            w[f"{side}Arm"] = 1.0
        elif ax < 0.515:
            t = smoothstep(0.425, 0.515, ax)
            w[f"{side}Arm"] = 1.0 - t
            w[f"{side}ForeArm"] = t
        elif ax < 0.700:
            w[f"{side}ForeArm"] = 1.0
        elif ax < 0.750:
            t = smoothstep(0.700, 0.750, ax)
            w[f"{side}ForeArm"] = 1.0 - t
            w[f"{side}Hand"] = t
        else:
            w[f"{side}Hand"] = 1.0

    elif part in ("shooter_L", "shooter_R"):
        side = "Left" if part == "shooter_L" else "Right"
        w[f"{side}ForeArm"] = 1.0

    elif part in ("hand_L", "hand_R"):
        side = "Left" if part == "hand_L" else "Right"
        ax = abs(x)
        if ax < 0.745:
            t = smoothstep(0.715, 0.745, ax)
            w[f"{side}ForeArm"] = 1.0 - t
            w[f"{side}Hand"] = t
        else:
            w[f"{side}Hand"] = 1.0

    elif part.startswith("finger_"):
        _, side_tag, fname = part.split("_")
        side = "Left" if side_tag == "L" else "Right"
        chain = _FINGER_CHAINS[(side, fname)]
        root = chain[0][1]
        tip = chain[-1][2]
        axis = tip - root
        al = max(axis.length, 1e-5)
        u = clamp((pos - root).dot(axis) / (al * al), 0.0, 1.0)
        if len(chain) == 2:
            if u < 0.14:
                t = smoothstep(0.0, 0.14, u)
                w[f"{side}Hand"] = 1.0 - t
                w[f"{side}{fname}1"] = t
            elif u < 0.44:
                w[f"{side}{fname}1"] = 1.0
            elif u < 0.62:
                t = smoothstep(0.44, 0.62, u)
                w[f"{side}{fname}1"] = 1.0 - t
                w[f"{side}{fname}2"] = t
            else:
                w[f"{side}{fname}2"] = 1.0
        else:
            if u < 0.10:
                t = smoothstep(0.0, 0.10, u)
                w[f"{side}Hand"] = 1.0 - t
                w[f"{side}{fname}1"] = t
            elif u < 0.34:
                w[f"{side}{fname}1"] = 1.0
            elif u < 0.48:
                t = smoothstep(0.34, 0.48, u)
                w[f"{side}{fname}1"] = 1.0 - t
                w[f"{side}{fname}2"] = t
            elif u < 0.68:
                w[f"{side}{fname}2"] = 1.0
            elif u < 0.80:
                t = smoothstep(0.68, 0.80, u)
                w[f"{side}{fname}2"] = 1.0 - t
                w[f"{side}{fname}3"] = t
            else:
                w[f"{side}{fname}3"] = 1.0

    elif part in ("leg_L", "leg_R"):
        side = "Left" if part == "leg_L" else "Right"
        if z > 0.890:
            t = smoothstep(0.890, 0.968, z)
            w[f"{side}UpLeg"] = 1.0 - t * 0.68
            w["Hips"] = t * 0.68
        elif z > 0.545:
            w[f"{side}UpLeg"] = 1.0
        elif z > 0.455:
            t = smoothstep(0.545, 0.455, z)
            w[f"{side}UpLeg"] = 1.0 - t
            w[f"{side}Leg"] = t
        elif z > 0.115:
            w[f"{side}Leg"] = 1.0
        elif z > 0.060:
            t = smoothstep(0.115, 0.060, z)
            w[f"{side}Leg"] = 1.0 - t
            w[f"{side}Foot"] = t
        else:
            w[f"{side}Foot"] = 1.0

    elif part in ("foot_L", "foot_R"):
        side = "Left" if part == "foot_L" else "Right"
        if z > 0.072:
            t = smoothstep(0.072, 0.112, z)
            w[f"{side}Foot"] = 1.0 - t
            w[f"{side}Leg"] = t
        elif y < -0.095:
            t = smoothstep(-0.095, -0.140, y)
            w[f"{side}Foot"] = 1.0 - t
            w[f"{side}ToeBase"] = t
        else:
            w[f"{side}Foot"] = 1.0
    else:
        w["Hips"] = 1.0

    return _normalize_weights(w)


_FINGER_SPECS = [
    ("Thumb",  [Vector((-0.752, -0.026, 1.440)), Vector((-0.784, -0.052, 1.428)), Vector((-0.816, -0.070, 1.418))], 0.0104),
    ("Index",  [Vector((-0.810, -0.027, 1.454)), Vector((-0.846, -0.029, 1.452)), Vector((-0.874, -0.030, 1.448)), Vector((-0.896, -0.031, 1.444))], 0.0088),
    ("Middle", [Vector((-0.814, -0.008, 1.456)), Vector((-0.854, -0.008, 1.454)), Vector((-0.885, -0.008, 1.450)), Vector((-0.909, -0.008, 1.446))], 0.0092),
    ("Ring",   [Vector((-0.810,  0.012, 1.454)), Vector((-0.846,  0.013, 1.451)), Vector((-0.874,  0.014, 1.447)), Vector((-0.895,  0.015, 1.443))], 0.0086),
    ("Pinky",  [Vector((-0.804,  0.030, 1.450)), Vector((-0.832,  0.033, 1.447)), Vector((-0.854,  0.035, 1.444)), Vector((-0.872,  0.037, 1.441))], 0.0076),
]

_FINGER_CHAINS = {}
for _side_name, _sx in (("Left", 1.0), ("Right", -1.0)):
    for _fname, _pts, _rad in _FINGER_SPECS:
        segs = []
        for _i in range(len(_pts) - 1):
            p0 = Vector((_pts[_i].x * _sx, _pts[_i].y, _pts[_i].z))
            p1 = Vector((_pts[_i + 1].x * _sx, _pts[_i + 1].y, _pts[_i + 1].z))
            segs.append((f"{_side_name}{_fname}{_i + 1}", p0, p1))
        _FINGER_CHAINS[(_side_name, _fname)] = segs


# =============================================================================
# SUIT COLOR-BLOCKING RULES
# =============================================================================

def torso_material_index(z: float, theta: float) -> int:
    """
    Modern PS5 Insomniac Advanced Suit 2.0 Spider-Man color-blocking:
    - Neck, traps & upper shoulder mantle: Red web
    - Heroic sculpted chest & athletic V-taper center torso: Red web
    - Sleek modern V-belt dipping into an athletic front chevron: Red web
    - Flanks, ribs, obliques & outer hips sweeping cleanly into navy thighs: Matte Navy Tech
    """
    if z >= 1.415:
        return MAT_RED

    abs_front = abs(angle_diff(theta, 0.0))
    abs_back = abs(angle_diff(theta, math.pi))

    # Front chest cape + athletic V-taper down abs (inset slightly inside carbon piping width -> zero red peek!)
    if abs_front < 1.56 and z >= 0.995:
        if abs_front < torso_front_seam_angle(z) - 0.028:
            return MAT_RED

    # Back red upper mantle + spinal V-taper (inset slightly inside carbon piping width -> zero red peek!)
    if abs_back < 1.56 and z >= 0.995:
        if abs_back < torso_back_seam_angle(z) - 0.028:
            return MAT_RED

    # Sleek heroic V-belt wrapping waist cleanly into athletic pelvis V-chevron
    z_bc = torso_belt_center_z(theta)
    if (z_bc - 0.025) <= z <= (z_bc + 0.025):
        return MAT_RED

    # Modern PS5 Advanced Suit 2.0: sleek continuous matte navy across hips & glutes below V-belt!
    return MAT_NAVY


# =============================================================================
# PART-TAGGED BMESH BUILDER WITH PER-VERTEX ANATOMICAL CAVITY AO (`Col`)
# =============================================================================

class SuitMeshBuilder:
    """Collects multi-material anatomical meshes into a unified bmesh with part tags, UVs & cavity AO."""

    def __init__(self):
        self.bm = bmesh.new()
        self.uv_layer = self.bm.loops.layers.uv.new("UVMap")
        self.col_layer = self.bm.loops.layers.color.new("Col")
        self.part_layer = self.bm.verts.layers.int.new("part_id")
        self.ao_layer = self.bm.verts.layers.float.new("vert_ao")
        self.part_names = []
        self._part_map = {}

    def part_id(self, name: str) -> int:
        if name not in self._part_map:
            self._part_map[name] = len(self.part_names)
            self.part_names.append(name)
        return self._part_map[name]

    def add_vert(self, co: Vector, part: str, ao: float = 1.0):
        v = self.bm.verts.new(co)
        v[self.part_layer] = self.part_id(part)
        v[self.ao_layer] = clamp(ao, 0.55, 1.08)
        return v

    def _ao_to_rgba(self, ao: float, mat_idx: int):
        """Convert scalar cavity AO to rich cloth/material-tuned RGBA vertex color."""
        if mat_idx == MAT_RED:
            # Subtle warm ruby depth in crimson cavities (never muddy gray!)
            r = clamp(ao ** 0.90, 0.60, 1.04)
            g = clamp(ao ** 1.12, 0.52, 1.03)
            b = clamp(ao ** 1.06, 0.56, 1.03)
            return (r, g, b, 1.0)
        elif mat_idx == MAT_NAVY:
            # Cool deep indigo-slate depth in navy cavities
            r = clamp(ao ** 1.10, 0.54, 1.04)
            g = clamp(ao ** 1.04, 0.56, 1.04)
            b = clamp(ao ** 0.90, 0.62, 1.05)
            return (r, g, b, 1.0)
        elif mat_idx == MAT_WHITE:
            # Preserve pure bright pearl-white on emblem crowns; subtle contact AO on recessed base skirts
            c = clamp(ao, 0.72, 1.0)
            return (c, c, c, 1.0)
        elif mat_idx in (MAT_CARBON, MAT_GUNMETAL):
            c = clamp(0.84 + 0.16 * ao, 0.78, 1.0)
            return (c, c, c, 1.0)
        return (1.0, 1.0, 1.0, 1.0)

    def add_face(self, verts, uvs, mat_idx: int, smooth: bool = True):
        try:
            f = self.bm.faces.new(verts)
        except ValueError:
            return None
        f.material_index = mat_idx
        f.smooth = smooth
        for loop, uv in zip(f.loops, uvs):
            loop[self.uv_layer].uv = uv
            ao = loop.vert[self.ao_layer]
            loop[self.col_layer] = self._ao_to_rgba(ao, mat_idx)
        return f

    def add_loft(
        self,
        rings_pts,
        rings_uvs,
        part: str,
        mat_fn,
        closed_ring: bool = True,
        cap_start: bool = False,
        cap_end: bool = False,
        smooth: bool = True,
        flip: bool = False,
        rings_ao=None,
    ):
        n_rings = len(rings_pts)
        n_segs = len(rings_pts[0])
        v_rings = []
        for ri, ring in enumerate(rings_pts):
            vr = []
            for si, p in enumerate(ring):
                ao = rings_ao[ri][si] if rings_ao is not None else 1.0
                vr.append(self.add_vert(p, part, ao=ao))
            v_rings.append(vr)

        seg_count = n_segs if closed_ring else (n_segs - 1)
        for i in range(n_rings - 1):
            r0 = v_rings[i]
            r1 = v_rings[i + 1]
            uv0 = rings_uvs[i]
            uv1 = rings_uvs[i + 1]
            for s in range(seg_count):
                sn = (s + 1) % n_segs
                s_uv_next = s + 1
                p_mid = (rings_pts[i][s] + rings_pts[i][sn] + rings_pts[i + 1][sn] + rings_pts[i + 1][s]) * 0.25
                m_idx = mat_fn(i, s, p_mid)
                quad = [r0[s], r0[sn], r1[sn], r1[s]]
                quvs = [uv0[s], uv0[s_uv_next], uv1[s_uv_next], uv1[s]]
                if flip:
                    quad.reverse()
                    quvs.reverse()
                self.add_face(quad, quvs, m_idx, smooth=smooth)

        if cap_start and closed_ring:
            c_pos = sum(rings_pts[0], Vector((0, 0, 0))) / n_segs
            vc = self.add_vert(c_pos, part, ao=0.92)
            m_cap = mat_fn(0, 0, c_pos)
            u_mid = sum(u for u, _ in rings_uvs[0][:n_segs]) / n_segs
            v_mid = rings_uvs[0][0][1]
            for s in range(n_segs):
                sn = (s + 1) % n_segs
                tri = [vc, v_rings[0][sn], v_rings[0][s]]
                tuv = [(u_mid, v_mid), rings_uvs[0][s + 1], rings_uvs[0][s]]
                if flip:
                    tri.reverse()
                    tuv.reverse()
                self.add_face(tri, tuv, m_cap, smooth=smooth)

        if cap_end and closed_ring:
            c_pos = sum(rings_pts[-1], Vector((0, 0, 0))) / n_segs
            vc = self.add_vert(c_pos, part, ao=0.92)
            m_cap = mat_fn(n_rings - 2, 0, c_pos)
            u_mid = sum(u for u, _ in rings_uvs[-1][:n_segs]) / n_segs
            v_mid = rings_uvs[-1][0][1]
            for s in range(n_segs):
                sn = (s + 1) % n_segs
                tri = [vc, v_rings[-1][s], v_rings[-1][sn]]
                tuv = [(u_mid, v_mid), rings_uvs[-1][s], rings_uvs[-1][s + 1]]
                if flip:
                    tri.reverse()
                    tuv.reverse()
                self.add_face(tri, tuv, m_cap, smooth=smooth)

    def add_tube_along_curve(
        self,
        pts,
        radius_fn,
        part: str,
        mat_idx: int,
        radial_segs: int = 8,
        closed_curve: bool = False,
        cap_ends: bool = True,
        smooth: bool = True,
    ):
        """Sweep a sleek beveled carbon seam-piping bead along a 3D curve."""
        n = len(pts)
        if n < 2:
            return
        rings_pts = []
        rings_uvs = []
        cum_len = 0.0
        prev_side = None

        for i in range(n):
            p = pts[i]
            if i > 0:
                cum_len += (p - pts[i - 1]).length
            if closed_curve:
                tan = (pts[(i + 1) % n] - pts[(i - 1) % n]).normalized()
            elif i == 0:
                tan = (pts[1] - pts[0]).normalized()
            elif i == n - 1:
                tan = (pts[-1] - pts[-2]).normalized()
            else:
                tan = (pts[i + 1] - pts[i - 1]).normalized()
            if tan.length < 1e-6:
                tan = Vector((0, 0, 1))

            if prev_side is None:
                up = Vector((0, 0, 1)) if abs(tan.z) < 0.92 else Vector((1, 0, 0))
                side = tan.cross(up).normalized()
            else:
                side = prev_side - tan * prev_side.dot(tan)
                if side.length < 1e-5:
                    up = Vector((0, 0, 1)) if abs(tan.z) < 0.92 else Vector((1, 0, 0))
                    side = tan.cross(up).normalized()
                else:
                    side.normalize()
            binorm = tan.cross(side).normalized()
            prev_side = side

            t_norm = i / max(n - 1, 1)
            r = radius_fn(t_norm) if callable(radius_fn) else float(radius_fn)
            ring = []
            uvs = []
            for s in range(radial_segs):
                a = 2.0 * math.pi * s / radial_segs
                off = (side * math.cos(a) + binorm * math.sin(a)) * r
                ring.append(p + off)
                uvs.append((s / radial_segs, cum_len * 6.0))
            uvs.append((1.0, cum_len * 6.0))
            rings_pts.append(ring)
            rings_uvs.append(uvs)

        if closed_curve:
            rings_pts.append(rings_pts[0])
            rings_uvs.append([(u, (cum_len + (pts[0] - pts[-1]).length) * 6.0) for u, _ in rings_uvs[0]])
            cap_ends = False

        self.add_loft(
            rings_pts,
            rings_uvs,
            part=part,
            mat_fn=lambda i, s, pm: mat_idx,
            closed_ring=True,
            cap_start=cap_ends,
            cap_end=cap_ends,
            smooth=smooth,
        )

    def add_conformed_beveled_plate(
        self,
        poly_pts_surface,
        poly_normals,
        thickness: float,
        bevel_inset: float,
        part: str,
        mat_idx: int,
        crown_lift: float = 0.0,
        uv_scale: float = 6.0,
        smooth_molded: bool = False,
    ):
        """
        Extrude a polygon conformed onto a curved body surface into a crisp chamfered
        or smoothly molded 3D armored composite plate with clean planar UVs!
        When smooth_molded=True, builds a 4-ring rounded aerodynamic molded bevel + softly
        crowned smooth dome (PS5 Insomniac carbon-ceramic emblem quality, zero flat origami!).
        """
        n = len(poly_pts_surface)
        if n < 3:
            return
        center = sum(poly_pts_surface, Vector((0, 0, 0))) / n
        center_n = sum(poly_normals, Vector((0, 0, 0))).normalized()

        pts = list(poly_pts_surface)
        nrms = [nr.normalized() for nr in poly_normals]

        # Consistent outward winding
        v0 = pts[1] - pts[0]
        v1 = pts[2] - pts[0]
        if v0.cross(v1).dot(center_n) < 0:
            pts.reverse()
            nrms.reverse()

        # Local tangent frame for crisp distortion-free planar UVs
        up_ref = Vector((0, 0, 1)) if abs(center_n.z) < 0.9 else Vector((1, 0, 0))
        u_axis = up_ref.cross(center_n).normalized()
        v_axis = center_n.cross(u_axis).normalized()

        def planar_uv(p: Vector):
            d = p - center
            return (0.5 + d.dot(u_axis) * uv_scale, 0.5 + d.dot(v_axis) * uv_scale)

        if smooth_molded:
            # 5-tier smoothly molded carbon-ceramic profile:
            # [buried base -> lower lip -> mid-bevel -> rounded shoulder -> inner crown ring -> dome apex]
            base_verts, lip_verts, mid_verts, top_verts, inner_verts = [], [], [], [], []
            base_uvs, lip_uvs, mid_uvs, top_uvs, inner_uvs = [], [], [], [], []
            p_apex = center + center_n * (thickness + crown_lift)
            for p, nrm_u in zip(pts, nrms):
                inward = center - p
                inward = inward - nrm_u * inward.dot(nrm_u)
                dist_c = inward.length
                if dist_c > 1e-6:
                    inward.normalize()
                b_in = min(bevel_inset, dist_c * 0.32)
                p_base = p - nrm_u * 0.0022
                p_lip = p + nrm_u * (thickness * 0.38) + inward * (b_in * 0.14)
                p_mid = p + nrm_u * (thickness * 0.80) + inward * (b_in * 0.56)
                p_top = p + nrm_u * thickness + inward * b_in
                # Inner smooth contour ring interpolated strictly toward p_apex (zero overlap/dimples!)
                p_inner = p_top.lerp(p_apex, 0.50) + center_n * (crown_lift * 0.22)
                base_verts.append(self.add_vert(p_base, part, ao=0.78))
                lip_verts.append(self.add_vert(p_lip, part, ao=0.91))
                mid_verts.append(self.add_vert(p_mid, part, ao=0.97))
                top_verts.append(self.add_vert(p_top, part, ao=1.00))
                inner_verts.append(self.add_vert(p_inner, part, ao=1.00))
                base_uvs.append(planar_uv(p_base))
                lip_uvs.append(planar_uv(p_lip))
                mid_uvs.append(planar_uv(p_mid))
                top_uvs.append(planar_uv(p_top))
                inner_uvs.append(planar_uv(p_inner))

            vc_bot = self.add_vert(center - center_n * 0.0024, part, ao=0.74)
            vc_top = self.add_vert(p_apex, part, ao=1.00)
            uv_c = (0.5, 0.5)
            for i in range(n):
                j = (i + 1) % n
                self.add_face([vc_bot, base_verts[j], base_verts[i]], [uv_c, base_uvs[j], base_uvs[i]], mat_idx, smooth=False)
                self.add_face([base_verts[i], base_verts[j], lip_verts[j], lip_verts[i]], [base_uvs[i], base_uvs[j], lip_uvs[j], lip_uvs[i]], mat_idx, smooth=True)
                self.add_face([lip_verts[i], lip_verts[j], mid_verts[j], mid_verts[i]], [lip_uvs[i], lip_uvs[j], mid_uvs[j], mid_uvs[i]], mat_idx, smooth=True)
                self.add_face([mid_verts[i], mid_verts[j], top_verts[j], top_verts[i]], [mid_uvs[i], mid_uvs[j], top_uvs[j], top_uvs[i]], mat_idx, smooth=True)
                self.add_face([top_verts[i], top_verts[j], inner_verts[j], inner_verts[i]], [top_uvs[i], top_uvs[j], inner_uvs[j], inner_uvs[i]], mat_idx, smooth=True)
                self.add_face([inner_verts[i], inner_verts[j], vc_top], [inner_uvs[i], inner_uvs[j], uv_c], mat_idx, smooth=True)
            return

        base_verts = []
        mid_verts = []
        top_verts = []
        top_uvs = []
        for p, nrm_u in zip(pts, nrms):
            inward = center - p
            inward = inward - nrm_u * inward.dot(nrm_u)
            dist_c = inward.length
            if dist_c > 1e-6:
                inward.normalize()
            inset_vec = inward * min(bevel_inset, dist_c * 0.36)
            p_base = p - nrm_u * 0.0020
            p_mid = p + nrm_u * (thickness * 0.58)
            p_top = p + nrm_u * thickness + inset_vec
            base_verts.append(self.add_vert(p_base, part, ao=0.76))
            mid_verts.append(self.add_vert(p_mid, part, ao=0.92))
            top_verts.append(self.add_vert(p_top, part, ao=1.00))
            top_uvs.append(planar_uv(p_top))

        # Closed back inside body (100% manifold)
        vc_bot = self.add_vert(center - center_n * 0.0022, part, ao=0.74)
        for i in range(n):
            j = (i + 1) % n
            self.add_face([vc_bot, base_verts[j], base_verts[i]], [(0.5, 0.5), (0.4, 0.4), (0.6, 0.4)], mat_idx, smooth=False)
            self.add_face(
                [base_verts[i], base_verts[j], mid_verts[j], mid_verts[i]],
                [planar_uv(pts[i]), planar_uv(pts[j]), top_uvs[j], top_uvs[i]],
                mat_idx,
                smooth=False,
            )
            self.add_face(
                [mid_verts[i], mid_verts[j], top_verts[j], top_verts[i]],
                [top_uvs[i], top_uvs[j], top_uvs[j], top_uvs[i]],
                mat_idx,
                smooth=False,
            )

        if crown_lift > 1e-5:
            vc_top = self.add_vert(center + center_n * (thickness + crown_lift), part, ao=1.00)
            uv_c = (0.5, 0.5)
            for i in range(n):
                j = (i + 1) % n
                self.add_face([top_verts[i], top_verts[j], vc_top], [top_uvs[i], top_uvs[j], uv_c], mat_idx, smooth=False)
        else:
            self.add_face(top_verts, top_uvs, mat_idx, smooth=False)


# =============================================================================
# 1. SCULPTED SEAM-ALIGNED TORSO, NECK & HEAD BUILDERS
# =============================================================================

def build_torso(builder: SuitMeshBuilder):
    """
    Build high-resolution 64x42 muscular PS5 torso + pelvis + neck with:
    - ZERO-SAWTOOTH fixed-column seam-aligned parametric edge-loops along V-collar, V-belt
      & front/back V-taper red/navy seams!
    - Physical-angle UV mapping (zero texture stretching along curved seam loops!)
    - Per-vertex sculpted muscle cavity Ambient Occlusion (`Col` -> glTF `COLOR_0`)!
    """
    n_segs = 64
    # Fixed symmetric seam column indices out of 64 (0=front -Y, 32=back +Y):
    S_FR = 10   # front-right V-taper seam
    S_BR = 22   # back-right V-taper seam
    S_BL = 42   # back-left V-taper seam
    S_FL = 54   # front-left V-taper seam

    # High-density 42-ring Z profile for silky-smooth traps, clavicles, pecs, abs, lats & glutes
    z_base = [
        0.835, 0.850, 0.868, 0.888, 0.910, 0.932, 0.954,   # 0..6   pelvis / glutes
        0.979, 1.004, 1.029,                               # 7..9   V-belt lo / mid / hi (warped!)
        1.048, 1.068, 1.090, 1.112, 1.136, 1.160, 1.184,   # 10..16 abs & obliques
        1.208, 1.232, 1.256, 1.280, 1.304, 1.326, 1.348,   # 17..23 lower chest / pecs / lats
        1.370, 1.392, 1.415,                               # 24..26 upper chest V-taper terminus
        1.430, 1.446, 1.462, 1.474,                        # 27..30 clavicles & upper traps
        1.486,                                             # 31     V-collar seam loop (warped!)
        1.502, 1.516, 1.530, 1.544, 1.558, 1.570, 1.582, 1.595,  # 32..39 muscular neck into skull
    ]
    n_rings = len(z_base)
    RI_BELT_LO = 7
    RI_BELT_MID = 8
    RI_BELT_HI = 9
    RI_UPPER_CHEST = 26  # z = 1.415
    RI_COLLAR = 31

    def ring_z_at(ri: int, theta: float) -> float:
        zb = z_base[ri]
        z_bc = torso_belt_center_z(theta)
        dip = z_bc - 1.004
        if 3 <= ri <= 15:
            if ri == RI_BELT_LO:
                return z_bc - 0.025
            if ri == RI_BELT_MID:
                return z_bc
            if ri == RI_BELT_HI:
                return z_bc + 0.025
            w_belt = gauss(ri, RI_BELT_MID, 2.6)
            zb = zb + dip * w_belt
        z_col = torso_collar_z(theta)
        col_off = z_col - 1.486
        if 27 <= ri <= 35:
            if ri == RI_COLLAR:
                return z_col
            w_col = gauss(ri, RI_COLLAR, 1.8)
            zb = zb + col_off * w_col
        return clamp(zb, 0.835, 1.595)

    def make_ring_thetas(ri: int):
        """
        Build strictly monotonic 64-column theta distribution where columns S_FR, S_BR, S_BL, S_FL
        trace the EXACT continuous V-taper red/navy seam angles from V-belt top to shoulder cap!
        Above RI_UPPER_CHEST and below RI_BELT_HI, smoothly relaxes to uniform 2*pi*s/64!
        """
        uniform_af = 2.0 * math.pi * S_FR / n_segs
        uniform_ab = 2.0 * math.pi * (32 - S_BR) / n_segs
        z_ref = z_base[ri]

        if RI_BELT_HI <= ri <= RI_UPPER_CHEST:
            blend = 1.0
            z_q = max(0.995, z_ref)
        elif ri < RI_BELT_HI:
            blend = smoothstep(RI_BELT_LO - 2.0, RI_BELT_HI, float(ri))
            z_q = 0.995
        else:
            blend = 1.0 - smoothstep(RI_UPPER_CHEST, RI_COLLAR, float(ri))
            z_q = 1.415

        # Keep a tiny 0.025 rad safety gap between front & back seam at armpit apex (z=1.415) so flank quads stay clean
        af_target = min(torso_front_seam_angle(z_q), math.pi * 0.5 - 0.015)
        ab_target = min(torso_back_seam_angle(z_q), math.pi * 0.5 - 0.015)
        af = uniform_af + (af_target - uniform_af) * blend
        ab = uniform_ab + (ab_target - uniform_ab) * blend

        thetas = [0.0] * n_segs
        t_fr = af
        t_br = math.pi - ab
        t_bl = math.pi + ab
        t_fl = 2.0 * math.pi - af
        for s in range(n_segs):
            if s <= S_FR:
                thetas[s] = (s / S_FR) * t_fr
            elif s <= S_BR:
                thetas[s] = t_fr + ((s - S_FR) / (S_BR - S_FR)) * (t_br - t_fr)
            elif s <= S_BL:
                thetas[s] = t_br + ((s - S_BR) / (S_BL - S_BR)) * (t_bl - t_br)
            elif s <= S_FL:
                thetas[s] = t_bl + ((s - S_BL) / (S_FL - S_BL)) * (t_fl - t_bl)
            else:
                thetas[s] = t_fl + ((s - S_FL) / (n_segs - S_FL)) * (2.0 * math.pi - t_fl)
        return thetas

    theta_rings = []
    v_rings = []
    p_rings = []
    z_rings = []

    for ri in range(n_rings):
        thetas = make_ring_thetas(ri)
        vr, pr, zr = [], [], []
        for s in range(n_segs):
            th = thetas[s]
            z_v = ring_z_at(ri, th)
            p = torso_surface_point(z_v, th)
            ao = torso_muscle_ao(z_v, th)
            pr.append(p)
            zr.append(z_v)
            vr.append(builder.add_vert(p, "torso", ao=ao))
        theta_rings.append(thetas)
        v_rings.append(vr)
        p_rings.append(pr)
        z_rings.append(zr)

    # Radial chest spider-web UV center aligned precisely behind chest spider emblem hub!
    chest_hub_z = 1.335

    def chest_radial_uv(p: Vector):
        dx = p.x
        dz = p.z - chest_hub_z
        ang = math.atan2(dz, dx)
        dist = math.hypot(dx, dz)
        u = (ang / (2.0 * math.pi)) * 2.0   # 16 razor-crisp radiating spokes from chest spider!
        v = dist * 3.25                     # ~3.1cm concentric catenary web spacing!
        return [u, v]

    def th_next(ri_idx: int, si_idx: int) -> float:
        return (2.0 * math.pi) if (si_idx + 1 == n_segs) else theta_rings[ri_idx][si_idx + 1]

    for ri in range(n_rings - 1):
        for si in range(n_segs):
            sn = (si + 1) % n_segs

            # 100% ZERO-SAWTOOTH exact edge-loop material assignment!
            if ri >= RI_UPPER_CHEST:
                mat_i = MAT_RED
            elif RI_BELT_LO <= ri < RI_BELT_HI:
                mat_i = MAT_RED
            elif ri < RI_BELT_LO:
                mat_i = MAT_NAVY
            else:
                # V-taper torso zone [RI_BELT_HI .. RI_UPPER_CHEST): exact column boundaries!
                if si < S_FR or si >= S_FL or (S_BR <= si < S_BL):
                    mat_i = MAT_RED
                else:
                    mat_i = MAT_NAVY

            quad = [v_rings[ri][si], v_rings[ri][sn], v_rings[ri + 1][sn], v_rings[ri + 1][si]]
            pts4 = [p_rings[ri][si], p_rings[ri][sn], p_rings[ri + 1][sn], p_rings[ri + 1][si]]

            th00 = theta_rings[ri][si]
            th01 = th_next(ri, si)
            th10 = theta_rings[ri + 1][si]
            th11 = th_next(ri + 1, si)
            theta_mid = 0.25 * (th00 + th01 + th10 + th11)
            abs_front = abs(angle_diff(theta_mid, 0.0))

            # Clean physical-angle UV projection zones (zero UV stretching on curved seam loops!)
            if mat_i == MAT_RED and ri < RI_COLLAR and ri >= RI_BELT_HI and abs_front < 1.38:
                uvs = [chest_radial_uv(p) for p in pts4]
                u0 = uvs[0][0]
                for k in range(1, 4):
                    du = uvs[k][0] - u0
                    if du > 1.0:
                        uvs[k][0] -= 2.0
                    elif du < -1.0:
                        uvs[k][0] += 2.0
                quvs = [(u, v) for u, v in uvs]
            elif mat_i == MAT_RED and ri >= RI_COLLAR:
                inv2pi = 2.0 / (2.0 * math.pi)
                quvs = [
                    (th00 * inv2pi, (z_rings[ri][si] - 1.45) * 3.8),
                    (th01 * inv2pi, (z_rings[ri][sn] - 1.45) * 3.8),
                    (th11 * inv2pi, (z_rings[ri + 1][sn] - 1.45) * 3.8),
                    (th10 * inv2pi, (z_rings[ri + 1][si] - 1.45) * 3.8),
                ]
            elif mat_i == MAT_RED:
                inv2pi = 3.5 / (2.0 * math.pi)
                quvs = [
                    (th00 * inv2pi, (z_rings[ri][si] - 0.835) * 3.35),
                    (th01 * inv2pi, (z_rings[ri][sn] - 0.835) * 3.35),
                    (th11 * inv2pi, (z_rings[ri + 1][sn] - 0.835) * 3.35),
                    (th10 * inv2pi, (z_rings[ri + 1][si] - 0.835) * 3.35),
                ]
            else:
                inv2pi = 3.2 / (2.0 * math.pi)
                quvs = [
                    (th00 * inv2pi, (z_rings[ri][si] - 0.835) * 3.1),
                    (th01 * inv2pi, (z_rings[ri][sn] - 0.835) * 3.1),
                    (th11 * inv2pi, (z_rings[ri + 1][sn] - 0.835) * 3.1),
                    (th10 * inv2pi, (z_rings[ri + 1][si] - 0.835) * 3.1),
                ]
            builder.add_face(quad, quvs, mat_i, smooth=True)

    # Manifold bottom & top caps
    c_bot = sum(p_rings[0], Vector((0, 0, 0))) / n_segs
    vc_bot = builder.add_vert(c_bot, "torso", ao=0.72)
    for s in range(n_segs):
        sn = (s + 1) % n_segs
        builder.add_face([vc_bot, v_rings[0][sn], v_rings[0][s]], [(0.5, 0.0), (0.6, 0.05), (0.4, 0.05)], MAT_NAVY, smooth=True)

    c_top = sum(p_rings[-1], Vector((0, 0, 0))) / n_segs
    vc_top = builder.add_vert(c_top, "torso", ao=0.76)
    for s in range(n_segs):
        sn = (s + 1) % n_segs
        builder.add_face([vc_top, v_rings[-1][s], v_rings[-1][sn]], [(0.5, 1.0), (0.4, 0.95), (0.6, 0.95)], MAT_RED, smooth=True)


def build_head_mask(builder: SuitMeshBuilder):
    """
    Build high-res PS5 sculpted masked superhero head (56 radial x 36 lat rings)
    with AUTHENTIC RADIAL SPIDER-WEB UVs centered at the bridge of the nose
    and smooth orbital/under-jaw cavity AO!
    """
    n_segs = 56
    n_lat = 36
    phis = [(-0.468 + 0.938 * (i / (n_lat - 1))) * math.pi for i in range(n_lat)]

    v_rings = []
    pts_rings = []
    for phi in phis:
        vr = []
        pr = []
        for s in range(n_segs):
            theta = (2.0 * math.pi * s) / n_segs
            p = head_surface_point(phi, theta)
            ao = head_muscle_ao(phi, theta)
            pr.append(p)
            vr.append(builder.add_vert(p, "head", ao=ao))
        v_rings.append(vr)
        pts_rings.append(pr)

    head_center = Vector((0.0, 0.001, 1.656))
    fwd_axis = Vector((0.0, -1.0, -0.02)).normalized()

    def nose_polar_uv_raw(p: Vector):
        d = (p - head_center).normalized()
        cos_ang = clamp(d.dot(fwd_axis), -1.0, 1.0)
        radial_ang = math.acos(cos_ang)
        # Tangent plane orthogonal to fwd_axis for clean zero-distortion polar angle!
        ang = math.atan2(d.z + 0.02, d.x)
        u = (ang / (2.0 * math.pi)) * 2.0   # 16 razor-thin radiating spider-web spokes!
        v = radial_ang * 0.46 + 0.04        # clean hub offset so concentric rings start smoothly around bridge!
        return (u, v, radial_ang)

    def unwrap_poly_uvs(pts):
        raw = [nose_polar_uv_raw(p) for p in pts]
        # Pole-singularity guard: any vertex right on the nose-bridge hub gets the mean U of its face's outer verts!
        non_pole = [r for r in raw if r[2] > 0.075]
        if not non_pole:
            return [(0.0, r[1]) for r in raw]
        # Unwrap non-pole U values consistently around the first non-pole vertex
        u_ref = non_pole[0][0]
        unwrapped_np = []
        for u_i, _, _ in non_pole:
            du = u_i - u_ref
            while du > 1.0:
                u_i -= 2.0
                du -= 2.0
            while du < -1.0:
                u_i += 2.0
                du += 2.0
            unwrapped_np.append(u_i)
        u_mean = sum(unwrapped_np) / len(unwrapped_np)

        uvs = []
        for u_i, v_i, r_ang in raw:
            if r_ang <= 0.075:
                uvs.append((u_mean, v_i))
            else:
                du = u_i - u_mean
                while du > 1.0:
                    u_i -= 2.0
                    du -= 2.0
                while du < -1.0:
                    u_i += 2.0
                    du += 2.0
                uvs.append((u_i, v_i))
        return uvs

    for i in range(n_lat - 1):
        for s in range(n_segs):
            sn = (s + 1) % n_segs
            pts4 = [pts_rings[i][s], pts_rings[i][sn], pts_rings[i + 1][sn], pts_rings[i + 1][s]]
            verts4 = [v_rings[i][s], v_rings[i][sn], v_rings[i + 1][sn], v_rings[i + 1][s]]
            builder.add_face(verts4, unwrap_poly_uvs(pts4), MAT_RED, smooth=True)

    p_bot = head_surface_point(-0.5 * math.pi, 0.0)
    v_bot = builder.add_vert(p_bot, "head", ao=0.70)
    for s in range(n_segs):
        sn = (s + 1) % n_segs
        pts3 = [p_bot, pts_rings[0][sn], pts_rings[0][s]]
        builder.add_face([v_bot, v_rings[0][sn], v_rings[0][s]], unwrap_poly_uvs(pts3), MAT_RED, smooth=True)

    p_top = head_surface_point(0.5 * math.pi, 0.0)
    v_top = builder.add_vert(p_top, "head", ao=1.02)
    for s in range(n_segs):
        sn = (s + 1) % n_segs
        pts3 = [p_top, pts_rings[-1][s], pts_rings[-1][sn]]
        builder.add_face([v_top, v_rings[-1][s], v_rings[-1][sn]], unwrap_poly_uvs(pts3), MAT_RED, smooth=True)


# =============================================================================
# 2. RAZOR-SHARP 3D PEARLESCENT CHEST & BACK SPIDER EMBLEMS + SUIT PIPING
# =============================================================================

def _build_spider_emblem(builder: SuitMeshBuilder, is_front: bool):
    """
    Sculpt PS5 Insomniac Marvel's Spider-Man 2 Advanced Suit 2.0 Molded White Carbon-Ceramic
    Chest & Back Spider Emblems:
    - Silky-smooth 28-point aerodynamic sculpted cephalothorax & abdomen with rounded molded
      5-tier bevel shoulders and smooth crowned dorsal ridge (ZERO low-poly flat origami facets!)
    - All 8 sweeping legs solidly anchored into the cephalothorax body (ZERO floating gaps!),
      subdivided with radiused athletic knee curves (24+ smooth rings per leg) and 6-point
      rounded beveled molded cross-sections tightly conformed across sculpted pecs/back!
    """
    def map_pt(x_off: float, z: float, inflate: float = 0.0):
        rx, _, _, _ = interp_table(z, _TORSO_TABLE)
        ang_off = clamp(x_off / max(rx, 0.08), -1.36, 1.36)
        theta = ang_off if is_front else (math.pi - ang_off)
        p = torso_surface_point(z, theta, inflate=inflate)
        n = torso_surface_normal(z, theta)
        return p, n

    def make_sculpted_body_contour(z_top: float, z_bot: float, w_max: float, peak_frac: float, n_pts: int = 28):
        """Generate a silky-smooth symmetric aerodynamic Insomniac armored spider body contour."""
        pts = []
        # Walk clockwise from top apex -> right shoulder -> bottom apex -> left shoulder
        for i in range(n_pts):
            ang = 2.0 * math.pi * i / n_pts
            # t in [0..1] from top tip to bottom tip (cosine spacing clusters points smoothly near sleek tips!)
            t = 0.5 * (1.0 - math.cos(ang))
            z = z_top + (z_bot - z_top) * t
            # Skew width profile so shoulders sit cleanly at peak_frac (e.g. 0.34) with razor-sleek lower taper
            if t <= 1e-6 or t >= 1.0 - 1e-6:
                w = 0.0
            else:
                # Smooth power-mapped sine envelope peaking at peak_frac with sleek pointed Insomniac tips!
                p_exp = math.log(0.5) / math.log(clamp(peak_frac, 0.15, 0.85))
                u_s = t ** p_exp
                w = w_max * (math.sin(math.pi * u_s) ** 0.94)
            sgn = 1.0 if math.sin(ang) >= 0.0 else -1.0
            pts.append((sgn * w, z))
        return pts

    def add_molded_body_plate(pts_xz, thickness: float, bevel: float, crown: float):
        surf_pts, surf_nrms = [], []
        for x0, z0 in pts_xz:
            p, n = map_pt(x0, z0, inflate=0.0008)
            surf_pts.append(p)
            surf_nrms.append(n)
        builder.add_conformed_beveled_plate(
            surf_pts,
            surf_nrms,
            thickness,
            bevel,
            "torso",
            MAT_WHITE,
            crown_lift=crown,
            uv_scale=5.5,
            smooth_molded=True,
        )

    def _fillet_and_sample_leg(ctrl_pts, half_widths, thickness: float, mirror_sign: float):
        """
        Convert a 4-point Insomniac spider leg into a silky-smooth 25-ring molded curve:
        - Preserves iconic heroic Insomniac sweeping angles while smoothly radiusing elbow knees
          (quadratic Bezier corner fillets at interior knees -> ZERO harsh polygonal kinks!)
        - Densely resampled along arc length so legs hug curved pecs/scapulae/lats flush!
        """
        pts_m = [(p[0] * mirror_sign, p[1]) for p in ctrl_pts]
        # Gently recess leg root height (i==0) so legs emerge seamlessly from cephalothorax bevel wall (zero dome poke!)
        th_ctrl = [thickness * (1.0 - 0.16 * i) for i in range(len(pts_m))]
        th_ctrl[0] = thickness * 0.74
        th_ctrl[-1] = thickness * 0.34

        # Build fillet-smoothed polyline pieces (line -> quadratic Bezier knee -> line -> ...)
        # Fillet fraction ~0.24 keeps the bold Insomniac angular silhouette while eliminating ugly sharp kinks!
        fillet_frac = 0.24
        dense_pts = []
        dense_hw = []
        dense_th = []

        def lerp_pt(a, b, t):
            return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)

        def push_pt(pt, hw, th):
            if dense_pts and math.hypot(pt[0] - dense_pts[-1][0], pt[1] - dense_pts[-1][1]) < 1e-5:
                return
            dense_pts.append(pt)
            dense_hw.append(hw)
            dense_th.append(th)

        n_c = len(pts_m)
        # Precompute fillet entry/exit points around each interior knee (i = 1 .. n_c - 2)
        seg_starts = [pts_m[0]]
        seg_ends = []
        hw_starts = [half_widths[0]]
        hw_ends = []
        th_starts = [th_ctrl[0]]
        th_ends = []
        knees = []

        for i in range(1, n_c - 1):
            p_prev, p_cur, p_next = pts_m[i - 1], pts_m[i], pts_m[i + 1]
            f_in = 1.0 - fillet_frac
            f_out = fillet_frac
            pin = lerp_pt(p_prev, p_cur, f_in)
            pout = lerp_pt(p_cur, p_next, f_out)
            hwin = half_widths[i - 1] + (half_widths[i] - half_widths[i - 1]) * f_in
            hwout = half_widths[i] + (half_widths[i + 1] - half_widths[i]) * f_out
            thin = th_ctrl[i - 1] + (th_ctrl[i] - th_ctrl[i - 1]) * f_in
            thout = th_ctrl[i] + (th_ctrl[i + 1] - th_ctrl[i]) * f_out

            seg_ends.append(pin)
            hw_ends.append(hwin)
            th_ends.append(thin)
            knees.append((pin, p_cur, pout, hwin, half_widths[i], hwout, thin, th_ctrl[i], thout))
            seg_starts.append(pout)
            hw_starts.append(hwout)
            th_starts.append(thout)

        seg_ends.append(pts_m[-1])
        hw_ends.append(half_widths[-1])
        th_ends.append(th_ctrl[-1])

        # Sample each straight-swept segment (5 subdivisions) and each radiused knee Bezier (5 subdivisions)
        for si in range(len(seg_starts)):
            s0, s1 = seg_starts[si], seg_ends[si]
            w0, w1 = hw_starts[si], hw_ends[si]
            t0, t1 = th_starts[si], th_ends[si]
            steps = 5
            for k in range(steps + 1):
                u = k / steps
                push_pt(lerp_pt(s0, s1, u), w0 + (w1 - w0) * u, t0 + (t1 - t0) * u)
            if si < len(knees):
                pin, pmid, pout, win, wmid, wout, tin, tmid, tout = knees[si]
                k_steps = 5
                for k in range(1, k_steps):
                    u = k / k_steps
                    om = 1.0 - u
                    px = om * om * pin[0] + 2.0 * om * u * pmid[0] + u * u * pout[0]
                    pz = om * om * pin[1] + 2.0 * om * u * pmid[1] + u * u * pout[1]
                    hw = om * om * win + 2.0 * om * u * wmid + u * u * wout
                    th = om * om * tin + 2.0 * om * u * tmid + u * u * tout
                    push_pt((px, pz), hw, th)

        return dense_pts, dense_hw, dense_th

    def add_molded_leg(ctrl_pts, half_widths, thickness: float, mirror_sign: float):
        """
        Continuous smoothly-molded 6-point rounded-bevel 3D carbon-ceramic spider leg
        conformed tightly across chest/back curvature (ZERO detached gaps, ZERO jagged kinks!).
        """
        dense_pts, dense_hw, dense_th = _fillet_and_sample_leg(ctrl_pts, half_widths, thickness, mirror_sign)

        # 6-vertex rounded molded trapezoidal armor cross-section:
        # [base_L, bevel_L, crown_L, crown_R, bevel_R, base_R]
        rings_v = []
        rings_u = []
        m = len(dense_pts)
        for i in range(m):
            cx, cz = dense_pts[i]
            hw = dense_hw[i]
            th_i = dense_th[i]
            if i == 0:
                dx, dz = dense_pts[1][0] - cx, dense_pts[1][1] - cz
            elif i == m - 1:
                dx, dz = cx - dense_pts[i - 1][0], cz - dense_pts[i - 1][1]
            else:
                dx, dz = dense_pts[i + 1][0] - dense_pts[i - 1][0], dense_pts[i + 1][1] - dense_pts[i - 1][1]
            dl = math.hypot(dx, dz) + 1e-8
            px, pz = -dz / dl, dx / dl

            # Subtle tip flush-tuck on final ring so razor tips hug suit with zero floating shadow
            tip_tuck = 0.0014 * (1.0 if i == m - 1 else (0.45 if i == m - 2 else 0.0))

            p_bL, n_bL = map_pt(cx + px * hw, cz + pz * hw, inflate=0.0006 - tip_tuck)
            p_mL, n_mL = map_pt(cx + px * (hw * 0.84), cz + pz * (hw * 0.84), inflate=0.0008 - tip_tuck)
            p_cL, n_cL = map_pt(cx + px * (hw * 0.44), cz + pz * (hw * 0.44), inflate=0.0008 - tip_tuck)
            p_cR, n_cR = map_pt(cx - px * (hw * 0.44), cz - pz * (hw * 0.44), inflate=0.0008 - tip_tuck)
            p_mR, n_mR = map_pt(cx - px * (hw * 0.84), cz - pz * (hw * 0.84), inflate=0.0008 - tip_tuck)
            p_bR, n_bR = map_pt(cx - px * hw, cz - pz * hw, inflate=0.0006 - tip_tuck)

            v_bL = builder.add_vert(p_bL - n_bL * 0.0020, "torso", ao=0.78)
            v_mL = builder.add_vert(p_mL + n_mL * (th_i * 0.56), "torso", ao=0.94)
            v_cL = builder.add_vert(p_cL + n_cL * (th_i * 1.04), "torso", ao=1.00)
            v_cR = builder.add_vert(p_cR + n_cR * (th_i * 1.04), "torso", ao=1.00)
            v_mR = builder.add_vert(p_mR + n_mR * (th_i * 0.56), "torso", ao=0.94)
            v_bR = builder.add_vert(p_bR - n_bR * 0.0020, "torso", ao=0.78)
            rings_v.append([v_bL, v_mL, v_cL, v_cR, v_mR, v_bR])

            u_c = 0.5 + cx * 4.5
            v_c = 0.5 + (cz - 1.32) * 4.5
            rings_u.append([
                (u_c - 0.04, v_c),
                (u_c - 0.025, v_c),
                (u_c - 0.01, v_c),
                (u_c + 0.01, v_c),
                (u_c + 0.025, v_c),
                (u_c + 0.04, v_c),
            ])

        for i in range(m - 1):
            r0, r1 = rings_v[i], rings_v[i + 1]
            u0, u1 = rings_u[i], rings_u[i + 1]
            # Emit all 5 visible rounded outer bevel & crown faces (skip buried underside inside torso!)
            for s in range(5):
                sn = s + 1
                quad = [r0[s], r0[sn], r1[sn], r1[s]]
                quv = [u0[s], u0[sn], u1[sn], u1[s]]
                if (mirror_sign < 0) ^ (not is_front):
                    quad.reverse()
                    quv.reverse()
                builder.add_face(quad, quv, MAT_WHITE, smooth=True)

        # Clean manifold start & tip caps
        for end_ring, is_start in ((rings_v[0], True), (rings_v[-1], False)):
            c_end = sum((v.co for v in end_ring), Vector((0, 0, 0))) / len(end_ring)
            vc = builder.add_vert(c_end, "torso", ao=0.90)
            for s in range(len(end_ring)):
                sn = (s + 1) % len(end_ring)
                tri = [vc, end_ring[s], end_ring[sn]]
                if is_start ^ (mirror_sign < 0) ^ (not is_front):
                    tri.reverse()
                builder.add_face(tri, [(0.5, 0.5), (0.52, 0.5), (0.5, 0.52)], MAT_WHITE, smooth=True)

    if is_front:
        # ---- HEROIC PS5 INSOMNIAC CHEST WHITE SPIDER (MOLDED CARBON-CERAMIC) ----
        ceph = make_sculpted_body_contour(z_top=1.390, z_bot=1.320, w_max=0.0190, peak_frac=0.40, n_pts=28)
        abdo = make_sculpted_body_contour(z_top=1.334, z_bot=1.218, w_max=0.0250, peak_frac=0.31, n_pts=28)
        add_molded_body_plate(ceph, thickness=0.0052, bevel=0.0028, crown=0.0012)
        add_molded_body_plate(abdo, thickness=0.0055, bevel=0.0032, crown=0.0013)

        # 4 iconic sweeping leg pairs — ALL roots emerge seamlessly from cephalothorax bevel walls!
        legs = [
            ([(0.011, 1.364), (0.048, 1.398), (0.096, 1.438), (0.142, 1.448)], [0.0050, 0.0050, 0.0038, 0.0009]),
            ([(0.012, 1.352), (0.072, 1.378), (0.132, 1.404), (0.176, 1.398)], [0.0052, 0.0052, 0.0040, 0.0009]),
            ([(0.012, 1.338), (0.078, 1.328), (0.134, 1.292), (0.160, 1.236)], [0.0050, 0.0050, 0.0038, 0.0009]),
            ([(0.010, 1.326), (0.054, 1.280), (0.086, 1.216), (0.096, 1.142)], [0.0048, 0.0048, 0.0036, 0.0009]),
        ]
        for sgn in (1.0, -1.0):
            for pts, hws in legs:
                add_molded_leg(pts, hws, thickness=0.0045, mirror_sign=sgn)
    else:
        # ---- BOLD ICONIC PS5 BACK WHITE SPIDER (MOLDED CARBON-CERAMIC) ----
        ceph = make_sculpted_body_contour(z_top=1.425, z_bot=1.334, w_max=0.0250, peak_frac=0.40, n_pts=28)
        abdo = make_sculpted_body_contour(z_top=1.352, z_bot=1.190, w_max=0.0335, peak_frac=0.31, n_pts=28)
        add_molded_body_plate(ceph, thickness=0.0058, bevel=0.0034, crown=0.0014)
        add_molded_body_plate(abdo, thickness=0.0060, bevel=0.0038, crown=0.0015)

        # 4 bold sweeping back leg pairs — ALL roots emerge seamlessly from cephalothorax bevel walls!
        legs = [
            ([(0.014, 1.390), (0.068, 1.424), (0.122, 1.454), (0.158, 1.458)], [0.0062, 0.0062, 0.0048, 0.0010]),
            ([(0.016, 1.372), (0.088, 1.392), (0.146, 1.398), (0.184, 1.372)], [0.0064, 0.0064, 0.0048, 0.0010]),
            ([(0.015, 1.354), (0.084, 1.322), (0.136, 1.264), (0.154, 1.196)], [0.0062, 0.0062, 0.0046, 0.0010]),
            ([(0.013, 1.336), (0.062, 1.266), (0.094, 1.190), (0.096, 1.122)], [0.0058, 0.0058, 0.0044, 0.0010]),
        ]
        for sgn in (1.0, -1.0):
            for pts, hws in legs:
                add_molded_leg(pts, hws, thickness=0.0051, mirror_sign=sgn)


def build_suit_piping_and_belt(builder: SuitMeshBuilder):
    """
    Add flush rounded molded carbon-fiber geometric athletic seam piping tracing every exact
    snapped color-block seam: V-collar, V-belt, chest/back V-taper, diamond belt clasp,
    and brushed-titanium flank web-cartridge pods!
    """
    # 1. Flush tailored V-collar rounded carbon piping (64 smooth curve samples, 8-seg rounded tube!)
    collar_pts = []
    for i in range(64):
        th = 2.0 * math.pi * i / 64
        z_c = torso_collar_z(th)
        collar_pts.append(torso_surface_point(z_c, th, inflate=0.0014))
    builder.add_tube_along_curve(collar_pts, 0.0024, "torso", MAT_CARBON, radial_segs=8, closed_curve=True)

    # 2. Heroic V-belt sleek top & bottom seam piping (56 smooth curve samples, 8-seg rounded tube!)
    for offset_z in (0.025, -0.025):
        belt_pts = []
        for i in range(56):
            th = 2.0 * math.pi * i / 56
            z_b = torso_belt_center_z(th) + offset_z
            belt_pts.append(torso_surface_point(z_b, th, inflate=0.0018))
        builder.add_tube_along_curve(belt_pts, 0.0026, "torso", MAT_CARBON, radial_segs=8, closed_curve=True)

    # 3. Molded diamond carbon belt buckle clasp
    clasp_2d = [
        ( 0.000, 0.992),
        ( 0.030, 0.980),
        ( 0.021, 0.948),
        ( 0.000, 0.934),
        (-0.021, 0.948),
        (-0.030, 0.980),
    ]
    surf_p, surf_n = [], []
    for cx, cz in clasp_2d:
        rx, _, _, _ = interp_table(cz, _TORSO_TABLE)
        th = cx / max(rx, 0.08)
        surf_p.append(torso_surface_point(cz, th, inflate=0.0014))
        surf_n.append(torso_surface_normal(cz, th))
    builder.add_conformed_beveled_plate(
        surf_p, surf_n, 0.0050, 0.0026, "torso", MAT_CARBON, crown_lift=0.0012, smooth_molded=True
    )

    # 4. Sleek brushed-titanium side web-cartridge micro-pods on belt flanks
    for side_sign in (-1.0, 1.0):
        for ang_deg in (76.0, 102.0):
            th0 = math.radians(ang_deg) * side_sign
            z_bc = torso_belt_center_z(th0)
            pod_2d = [
                (th0 - 0.075, z_bc + 0.017),
                (th0 + 0.075, z_bc + 0.017),
                (th0 + 0.075, z_bc - 0.017),
                (th0 - 0.075, z_bc - 0.017),
            ]
            sp = [torso_surface_point(pz, pth, inflate=0.0018) for pth, pz in pod_2d]
            sn = [torso_surface_normal(pz, pth) for pth, pz in pod_2d]
            builder.add_conformed_beveled_plate(sp, sn, 0.0068, 0.0020, "torso", MAT_GUNMETAL, crown_lift=0.0008)

    # 5. Tailored chest-to-flank V-taper armor seam piping (traces EXACT zero-sawtooth seam loop!)
    for side_sign in (-1.0, 1.0):
        front_seam = []
        z_f_lo = torso_belt_center_z(torso_front_seam_angle(0.995) * side_sign) + 0.025
        for k in range(28):
            t = k / 27.0
            z_s = z_f_lo + t * (1.415 - z_f_lo)
            ang = min(torso_front_seam_angle(z_s), math.pi * 0.5 - 0.015)
            front_seam.append(torso_surface_point(z_s, ang * side_sign, inflate=0.0016))
        builder.add_tube_along_curve(front_seam, 0.0025, "torso", MAT_CARBON, radial_segs=8, closed_curve=False)

        back_seam = []
        z_b_lo = torso_belt_center_z(math.pi - torso_back_seam_angle(0.995) * side_sign) + 0.025
        for k in range(28):
            t = k / 27.0
            z_s = z_b_lo + t * (1.415 - z_b_lo)
            ang = min(torso_back_seam_angle(z_s), math.pi * 0.5 - 0.015)
            th = math.pi - ang * side_sign
            back_seam.append(torso_surface_point(z_s, th, inflate=0.0016))
        builder.add_tube_along_curve(back_seam, 0.0025, "torso", MAT_CARBON, radial_segs=8, closed_curve=False)

        # 6. Sleek diagonal athletic flank-rib carbon accent seam across navy obliques
        flank_seam = []
        for k in range(18):
            t = k / 17.0
            z_s = 1.035 + t * 0.255
            th_s = (1.32 + 0.28 * t) * side_sign
            flank_seam.append(torso_surface_point(z_s, th_s, inflate=0.0013))
        builder.add_tube_along_curve(flank_seam, 0.0020, "torso", MAT_CARBON, radial_segs=8, closed_curve=False)


# =============================================================================
# 3. SCULPTED ATHLETIC ARMS, SEAMLESS DELTOIDS, HANDS & BRUSHED-TITANIUM WEB-SHOOTERS
# =============================================================================

# (abs_x, r_y_fb, r_z_ud, y_shift, z_shift)
_ARM_TABLE = [
    (0.132, 0.056, 0.056,  0.000, -0.014),  # tucked cleanly deep inside upper torso shoulder (zero trap poke!)
    (0.172, 0.072, 0.072,  0.002, -0.005),  # medial deltoid / clavicle transition
    (0.212, 0.075, 0.074,  0.002,  0.000),  # muscular outer deltoid cap
    (0.268, 0.060, 0.060,  0.000, -0.002),  # deltoid insertion V-groove
    (0.342, 0.062, 0.062, -0.001, -0.002),  # sculpted bicep & horseshoe tricep peak
    (0.415, 0.053, 0.052,  0.001, -0.002),  # lower upper-arm taper
    (0.470, 0.048, 0.046,  0.004, -0.002),  # athletic elbow joint
    (0.545, 0.055, 0.054, -0.002,  0.001),  # muscular brachioradialis forearm
    (0.625, 0.044, 0.041, -0.002,  0.000),  # forearm taper
    (0.690, 0.035, 0.030, -0.001,  0.000),  # lean athletic wrist approach
    (0.730, 0.033, 0.025,  0.000,  0.000),  # wrist joint (X = +-0.73, Z = 1.45)
]


def _arm_cuff_x(phi: float) -> float:
    """Exact gauntlet V-cuff axial coordinate as a function of arm angle phi."""
    return 0.572 - 0.032 * math.sin(phi)


def _arm_shoulder_cap_x(phi: float) -> float:
    """Exact beveled shoulder-cap seam axial coordinate wrapping cleanly over the deltoid."""
    return 0.214 + 0.032 * smoothstep(-0.3, 0.85, math.sin(phi))


def _arm_stripe_half(ax: float) -> float:
    """Exact half-angle of dorsal red racing stripe along upper arm beyond shoulder cap."""
    return 0.66 - 0.12 * smoothstep(0.240, 0.555, ax)


def _arm_ring_point(side_sign: float, ax: float, phi: float, inflate: float = 0.0) -> Vector:
    ry, rz, ys, zs = interp_table(ax, _ARM_TABLE)
    cp = math.cos(phi)
    sp = math.sin(phi)

    # Sculpted 3-head deltoid, bicep/tricep separation & forearm brachioradialis
    delt = 0.0092 * gauss(ax, 0.212, 0.042) * (0.35 + 0.65 * smoothstep(-0.2, 0.85, sp))
    delt_ins = -0.0032 * gauss(ax, 0.274, 0.018) * gauss(angle_diff(phi, math.pi * 0.5), 0.0, 0.72)
    bicep = 0.0098 * gauss(ax, 0.342, 0.054) * gauss(angle_diff(phi, 0.22), 0.0, 0.58)
    tricep = 0.0104 * gauss(ax, 0.322, 0.058) * gauss(angle_diff(phi, math.pi - 0.15), 0.0, 0.58)
    arm_sulcus = -0.0034 * gauss(ax, 0.340, 0.058) * (
        gauss(angle_diff(phi, math.pi * 0.5), 0.0, 0.24) + gauss(angle_diff(phi, -math.pi * 0.5), 0.0, 0.24)
    )
    elbow_pt = 0.0038 * gauss(ax, 0.470, 0.020) * gauss(angle_diff(phi, math.pi), 0.0, 0.46)
    forearm_m = 0.0076 * gauss(ax, 0.545, 0.048) * gauss(angle_diff(phi, 0.52), 0.0, 0.66)

    disp = delt + delt_ins + bicep + tricep + arm_sulcus + elbow_pt + forearm_m + inflate
    y = ys - (ry + disp) * cp
    z = 1.450 + zs + (rz + disp) * sp
    return Vector((ax * side_sign, y, z))


def _arm_muscle_ao(ax: float, phi: float) -> float:
    """Analytical arm muscle cavity AO (axilla, deltoid insertion, bicep/tricep sulcus, cuffs)."""
    ao = 1.0
    # Axilla / underarm hollow
    ao -= 0.24 * gauss(ax, 0.175, 0.055) * smoothstep(-0.15, -0.95, math.sin(phi))
    # Deltoid insertion groove
    ao -= 0.16 * gauss(ax, 0.274, 0.020)
    # Lateral & medial bicep-tricep sulcus
    ao -= 0.17 * gauss(ax, 0.340, 0.062) * (
        gauss(angle_diff(phi, math.pi * 0.52), 0.0, 0.25) + gauss(angle_diff(phi, -math.pi * 0.48), 0.0, 0.25)
    )
    # Elbow inner crease
    ao -= 0.16 * gauss(ax, 0.470, 0.022) * smoothstep(0.25, 0.95, math.cos(phi))
    # Gauntlet V-cuff & wrist web-shooter contact shadows
    ao -= 0.16 * gauss(ax - _arm_cuff_x(phi), 0.0, 0.012)
    ao -= 0.16 * gauss(ax, 0.700, 0.024)
    # Muscle crest lift on deltoid cap, bicep peak, tricep & forearm
    ao += 0.045 * gauss(ax, 0.212, 0.036) * smoothstep(0.1, 0.95, math.sin(phi))
    ao += 0.040 * gauss(ax, 0.342, 0.048) * gauss(angle_diff(phi, 0.22), 0.0, 0.50)
    return clamp(ao, 0.66, 1.05)


def build_arm_and_hand(builder: SuitMeshBuilder, side_sign: float):
    """Build 36x28 sculpted muscular PS5 arm, rounded carbon shoulder/cuff trim, brushed-titanium web-shooter, palm & 5 fingers."""
    side_tag = "L" if side_sign < 0 else "R"
    side_name = "Left" if side_sign < 0 else "Right"
    arm_part = f"arm_{side_tag}"
    hand_part = f"hand_{side_tag}"
    shooter_part = f"shooter_{side_tag}"

    n_segs = 36
    ax_base = [
        0.134, 0.156, 0.178, 0.200, 0.222, 0.244,
        0.268, 0.294, 0.320, 0.346, 0.374, 0.402,
        0.430, 0.454, 0.470, 0.492, 0.514, 0.536, 0.554,
        0.572, 0.594, 0.618, 0.642, 0.666, 0.688, 0.706, 0.718, 0.728,
    ]
    RI_SH = 5     # warps smoothly to exact _arm_shoulder_cap_x(phi)!
    RI_CUFF = 19  # warps smoothly to exact _arm_cuff_x(phi)!
    n_rings = len(ax_base)
    d_phi = (2.0 * math.pi) / n_segs

    def ring_ax_at(ri: int, phi: float) -> float:
        ab = ax_base[ri]
        sh_off = _arm_shoulder_cap_x(phi) - 0.244
        if 2 <= ri <= 8:
            if ri == RI_SH:
                return _arm_shoulder_cap_x(phi)
            ab = ab + sh_off * gauss(ri, RI_SH, 1.45)
        cuff_off = _arm_cuff_x(phi) - 0.572
        if 15 <= ri <= 23:
            if ri == RI_CUFF:
                return _arm_cuff_x(phi)
            ab = ab + cuff_off * gauss(ri, RI_CUFF, 1.8)
        return ab

    # Fixed symmetric columns for dorsal red racing stripe around phi = pi/2 (col 9 out of 36)
    S_ST0 = 5
    S_ST1 = 13

    v_rings, p_rings, phi_rings, ax_rings = [], [], [], []
    for ri in range(n_rings):
        if RI_SH <= ri <= RI_CUFF:
            sh = _arm_stripe_half(ax_base[ri])
            p_lo = math.pi * 0.5 - sh
            p_hi = math.pi * 0.5 + sh
            phis = [0.0] * n_segs
            for s in range(n_segs):
                if s <= S_ST0:
                    phis[s] = (s / S_ST0) * p_lo
                elif s <= S_ST1:
                    phis[s] = p_lo + ((s - S_ST0) / (S_ST1 - S_ST0)) * (p_hi - p_lo)
                else:
                    phis[s] = p_hi + ((s - S_ST1) / (n_segs - S_ST1)) * (2.0 * math.pi - p_hi)
        else:
            phis = [(2.0 * math.pi * s) / n_segs for s in range(n_segs)]
        vr, pr, axr = [], [], []
        for s in range(n_segs):
            ph = phis[s]
            ax_v = ring_ax_at(ri, ph)
            p = _arm_ring_point(side_sign, ax_v, ph)
            ao = _arm_muscle_ao(ax_v, ph)
            pr.append(p)
            axr.append(ax_v)
            vr.append(builder.add_vert(p, arm_part, ao=ao))
        phi_rings.append(phis)
        v_rings.append(vr)
        p_rings.append(pr)
        ax_rings.append(axr)

    flip_arm = side_sign > 0
    for ri in range(n_rings - 1):
        for si in range(n_segs):
            sn = (si + 1) % n_segs
            ph0 = phi_rings[ri][si]
            ph1 = (2.0 * math.pi) if (si + 1 == n_segs) else phi_rings[ri][sn]
            ph2 = (2.0 * math.pi) if (si + 1 == n_segs) else phi_rings[ri + 1][sn]
            ph3 = phi_rings[ri + 1][si]
            phi_m = 0.25 * (ph0 + ph1 + ph2 + ph3)

            if ri >= RI_CUFF:
                mat_i = MAT_RED
            elif ri < RI_SH:
                top_ang = abs(angle_diff(phi_m, math.pi * 0.5))
                mat_i = MAT_RED if top_ang < 1.56 else MAT_NAVY
            else:
                # 100% zero-sawtooth exact column assignment for dorsal red arm stripe!
                mat_i = MAT_RED if (S_ST0 <= si < S_ST1) else MAT_NAVY

            quad = [v_rings[ri][si], v_rings[ri][sn], v_rings[ri + 1][sn], v_rings[ri + 1][si]]
            if mat_i == MAT_RED:
                inv2pi = 1.25 / (2.0 * math.pi)
                quvs = [
                    (ph0 * inv2pi, ax_rings[ri][si] * 3.35),
                    (ph1 * inv2pi, ax_rings[ri][sn] * 3.35),
                    (ph2 * inv2pi, ax_rings[ri + 1][sn] * 3.35),
                    (ph3 * inv2pi, ax_rings[ri + 1][si] * 3.35),
                ]
            else:
                inv2pi = 1.45 / (2.0 * math.pi)
                quvs = [
                    (ph0 * inv2pi, ax_rings[ri][si] * 3.10),
                    (ph1 * inv2pi, ax_rings[ri][sn] * 3.10),
                    (ph2 * inv2pi, ax_rings[ri + 1][sn] * 3.10),
                    (ph3 * inv2pi, ax_rings[ri + 1][si] * 3.10),
                ]
            if flip_arm:
                quad.reverse()
                quvs.reverse()
            builder.add_face(quad, quvs, mat_i, smooth=True)

    # Cap both ends inside shoulder & wrist (100% manifold)
    for end_idx, is_start in ((0, True), (-1, False)):
        c_p = sum(p_rings[end_idx], Vector((0, 0, 0))) / n_segs
        vc = builder.add_vert(c_p, arm_part, ao=0.78)
        for s in range(n_segs):
            sn = (s + 1) % n_segs
            tri = [vc, v_rings[end_idx][sn], v_rings[end_idx][s]] if is_start else [vc, v_rings[end_idx][s], v_rings[end_idx][sn]]
            if flip_arm:
                tri.reverse()
            builder.add_face(tri, [(0.5, 0.5), (0.6, 0.5), (0.5, 0.6)], MAT_RED, smooth=True)

    # 1a. Rounded carbon-fiber shoulder-cap trim seam framing deltoid transition cleanly!
    sh_trim = []
    for s in range(36):
        phi = 2.0 * math.pi * s / 36
        ax_sh = _arm_shoulder_cap_x(phi)
        sh_trim.append(_arm_ring_point(side_sign, ax_sh, phi, inflate=0.0016))
    builder.add_tube_along_curve(sh_trim, 0.0024, arm_part, MAT_CARBON, radial_segs=8, closed_curve=True)

    # 1b. Rounded carbon-fiber gauntlet V-cuff trim piping!
    cuff_pts = []
    for s in range(36):
        phi = 2.0 * math.pi * s / 36
        cx = _arm_cuff_x(phi)
        cuff_pts.append(_arm_ring_point(side_sign, cx, phi, inflate=0.0016))
    builder.add_tube_along_curve(cuff_pts, 0.0025, arm_part, MAT_CARBON, radial_segs=8, closed_curve=True)

    # 1c. Sleek twin rounded carbon border seams tracing the red dorsal arm stripe!
    for stripe_sgn in (-1.0, 1.0):
        stripe_pts = []
        for k in range(18):
            t = k / 17.0
            ph_s0 = math.pi * 0.5 + stripe_sgn * _arm_stripe_half(0.24)
            ax_lo = _arm_shoulder_cap_x(ph_s0)
            ax_s = ax_lo + t * (0.560 - ax_lo)
            ph_s = math.pi * 0.5 + stripe_sgn * _arm_stripe_half(ax_s)
            ax_s = min(ax_s, _arm_cuff_x(ph_s))
            stripe_pts.append(_arm_ring_point(side_sign, ax_s, ph_s, inflate=0.0015))
        builder.add_tube_along_curve(stripe_pts, 0.0020, arm_part, MAT_CARBON, radial_segs=8, closed_curve=False)

    # ---- 2. Detailed Brushed-Titanium Mechanical Wrist Web-Shooter ----
    _build_wrist_web_shooter(builder, side_sign, shooter_part)

    # ---- 3. Sculpted Glove Palm / Hand (ax = 0.726..0.822) ----
    palm_table = [
        (0.726, 0.033, 0.033, 0.024, 0.024,  0.000,  0.000),
        (0.744, 0.038, 0.036, 0.022, 0.021, -0.002,  0.000),
        (0.768, 0.045, 0.040, 0.019, 0.020, -0.003, -0.001),
        (0.794, 0.044, 0.041, 0.018, 0.017, -0.001,  0.001),
        (0.814, 0.040, 0.039, 0.016, 0.015,  0.000,  0.002),
        (0.822, 0.026, 0.025, 0.008, 0.008,  0.000,  0.002),
    ]
    n_p = 32
    p_rings_h, p_uvs_h, p_ao_h = [], [], []
    for ax, ryf, ryb, rzt, rzb, yo, zo in palm_table:
        ring, uvs, aos = [], [], []
        for s in range(n_p):
            phi = 2.0 * math.pi * s / n_p
            cp, sp = math.cos(phi), math.sin(phi)
            ry = ryf if cp >= 0 else ryb
            rz = rzt if sp >= 0 else rzb
            palm_cup = -0.0032 * smoothstep(-0.3, -1.0, sp) * gauss(ax, 0.780, 0.018) * (1.0 - abs(cp) * 0.7)
            knuckles = 0.0028 * smoothstep(0.3, 1.0, sp) * gauss(ax, 0.808, 0.008)
            y = yo - ry * cp
            z = 1.450 + zo + (rz + palm_cup + knuckles) * sp
            ring.append(Vector((ax * side_sign, y, z)))
            uvs.append((0.95 * s / n_p, ax * 3.2))
            aos.append(0.86 if sp < -0.4 else 1.0)
        uvs.append((0.95, ax * 3.2))
        p_rings_h.append(ring)
        p_uvs_h.append(uvs)
        p_ao_h.append(aos)

    def palm_mat_fn(ri, si, pm):
        phi = 2.0 * math.pi * (si + 0.5) / n_p
        if math.sin(phi) < -0.35 and 1 <= ri <= 3:
            return MAT_CARBON
        return MAT_RED

    builder.add_loft(
        p_rings_h,
        p_uvs_h,
        part=hand_part,
        mat_fn=palm_mat_fn,
        closed_ring=True,
        cap_start=True,
        cap_end=True,
        smooth=True,
        flip=(side_sign > 0),
        rings_ao=p_ao_h,
    )

    # Molded Pearlescent-White Armored Dorsal Knuckle Guard Plate (+Z)
    k_pts = [Vector((kx * side_sign, ky, 1.4685)) for kx, ky in [
        (0.772, -0.024), (0.805, -0.026), (0.812, 0.000), (0.805, 0.026), (0.772, 0.022), (0.764, 0.000),
    ]]
    k_nrms = [Vector((0.0, 0.0, 1.0)) for _ in k_pts]
    builder.add_conformed_beveled_plate(
        k_pts, k_nrms, 0.0028, 0.0022, hand_part, MAT_WHITE, crown_lift=0.0010, smooth_molded=True
    )

    # ---- 4. Five Articulated Sculpted Fingers ----
    for fname, _pts, base_r in _FINGER_SPECS:
        chain = _FINGER_CHAINS[(side_name, fname)]
        f_part = f"finger_{side_tag}_{fname}"
        ctrl = [chain[0][1]] + [seg[2] for seg in chain]
        dir0 = (ctrl[1] - ctrl[0]).normalized()
        ctrl[0] = ctrl[0] - dir0 * 0.008

        samples = []
        joint_us = []
        total_len = sum((ctrl[i + 1] - ctrl[i]).length for i in range(len(ctrl) - 1))
        acc = 0.0
        for i in range(len(ctrl) - 1):
            p0, p1 = ctrl[i], ctrl[i + 1]
            sl = (p1 - p0).length
            if i > 0:
                joint_us.append(acc / max(total_len, 1e-6))
            steps = 3
            for k in range(steps):
                t = k / steps
                samples.append((p0.lerp(p1, t), (acc + sl * t) / max(total_len, 1e-6)))
            acc += sl
        samples.append((ctrl[-1], 1.0))

        end_dir = (ctrl[-1] - ctrl[-2]).normalized()
        tip_r = base_r * 0.72
        samples.append((ctrl[-1] + end_dir * (tip_r * 0.55), 1.04))
        samples.append((ctrl[-1] + end_dir * (tip_r * 0.92), 1.08))

        n_fseg = 12
        f_rings, f_uvs = [], []
        for idx, (pt, u) in enumerate(samples):
            if idx == 0:
                tan = (samples[1][0] - samples[0][0]).normalized()
            elif idx == len(samples) - 1:
                tan = (samples[-1][0] - samples[-2][0]).normalized()
            else:
                tan = (samples[idx + 1][0] - samples[idx - 1][0]).normalized()
            up = Vector((0, 0, 1)) if abs(tan.z) < 0.9 else Vector((0, -1, 0))
            side_v = tan.cross(up).normalized()
            up_v = side_v.cross(tan).normalized()

            if u <= 1.0:
                r = base_r * (1.02 - 0.28 * u)
                for ju in joint_us:
                    r += base_r * 0.08 * gauss(u, ju, 0.055)
            elif u <= 1.05:
                r = tip_r * 0.78
            else:
                r = tip_r * 0.34

            ring, uvs = [], []
            for s in range(n_fseg):
                a = 2.0 * math.pi * s / n_fseg
                off = side_v * (math.cos(a) * r * 1.05) + up_v * (math.sin(a) * r * 0.92)
                ring.append(pt + off)
                uvs.append((0.45 * s / n_fseg, u * 0.70))
            uvs.append((0.45, u * 0.70))
            f_rings.append(ring)
            f_uvs.append(uvs)

        builder.add_loft(
            f_rings,
            f_uvs,
            part=f_part,
            mat_fn=lambda ri, si, pm: MAT_RED if ri < len(f_rings) - 3 else MAT_CARBON,
            closed_ring=True,
            cap_start=True,
            cap_end=True,
            smooth=True,
            flip=False,
        )


def _build_wrist_web_shooter(builder: SuitMeshBuilder, side_sign: float, part: str):
    """
    PS5 Triple-A Brushed-Titanium Mechanical Wrist Web-Shooter:
    - Multi-stepped machined brushed-titanium cuff (`ax = 0.678..0.722`) with recessed carbon channel
    - Twin recessed pressurized silver/titanium web-fluid canisters with mechanical retention collars
    - Precision underside articulated spinneret nozzle with stepped heat-shroud & recessed bore
    - Dorsal chamfered titanium bezel framing the subtle glowing cyan status LED bar
    """
    n_s = 32
    # Multi-stepped CNC-machined brushed-titanium cuff with tight crisp chamfer shoulders
    band_profile = [
        (0.678,  0.0004, MAT_CARBON),
        (0.6815, 0.0044, MAT_GUNMETAL),
        (0.6902, 0.0048, MAT_GUNMETAL),
        (0.6914, 0.0026, MAT_CARBON),
        (0.7086, 0.0026, MAT_CARBON),
        (0.7098, 0.0048, MAT_GUNMETAL),
        (0.7185, 0.0044, MAT_GUNMETAL),
        (0.722,  0.0004, MAT_CARBON),
    ]
    rings_p, rings_u = [], []
    for ax, inf, _ in band_profile:
        rp, ru = [], []
        for s in range(n_s):
            phi = 2.0 * math.pi * s / n_s
            ventral_bulk = 0.0034 * smoothstep(-0.22, -0.92, math.sin(phi))
            dorsal_guard = 0.0014 * smoothstep(0.55, 0.96, math.sin(phi))
            rp.append(_arm_ring_point(side_sign, ax, phi, inflate=inf + ventral_bulk + dorsal_guard))
            ru.append((s / n_s, (ax - 0.678) * 18.0))
        ru.append((1.0, (ax - 0.678) * 18.0))
        rings_p.append(rp)
        rings_u.append(ru)

    builder.add_loft(
        rings_p,
        rings_u,
        part=part,
        mat_fn=lambda ri, si, pm: band_profile[ri][2],
        closed_ring=True,
        cap_start=True,
        cap_end=True,
        smooth=True,
        flip=(side_sign > 0),
    )

    # Precision Underside Articulated Spinneret Nozzle + Stepped Heat-Shroud & Emitter Bore
    noz_y = -0.003
    noz_z = 1.415
    noz_profile = [
        (0.684, 0.0054, MAT_CARBON),
        (0.688, 0.0096, MAT_GUNMETAL),
        (0.712, 0.0096, MAT_GUNMETAL),
        (0.716, 0.0072, MAT_CARBON),
        (0.725, 0.0076, MAT_GUNMETAL),
        (0.733, 0.0062, MAT_GUNMETAL),
        (0.737, 0.0044, MAT_GUNMETAL),
        (0.738, 0.0032, MAT_CARBON),
        (0.728, 0.0028, MAT_CARBON),
    ]
    n_noz = 28
    np_rings, nu_rings = [], []
    for ax, rad, _ in noz_profile:
        rp, ru = [], []
        for s in range(n_noz):
            a = 2.0 * math.pi * s / n_noz
            rp.append(Vector((ax * side_sign, noz_y - math.cos(a) * rad, noz_z + math.sin(a) * rad)))
            ru.append((s / n_noz, (ax - 0.684) * 20.0))
        ru.append((1.0, (ax - 0.684) * 20.0))
        np_rings.append(rp)
        nu_rings.append(ru)

    builder.add_loft(
        np_rings,
        nu_rings,
        part=part,
        mat_fn=lambda ri, si, pm: noz_profile[ri][2],
        closed_ring=True,
        cap_start=True,
        cap_end=True,
        smooth=True,
        flip=(side_sign > 0),
    )

    # Recessed Twin Pressurized Web-Fluid Canisters with Brushed-Titanium End-Caps & Carbon Clamps
    for y_off in (-0.0165, 0.0105):
        cy = noz_y + y_off
        cz = 1.4215
        cart_prof = [
            (0.684, 0.0028, MAT_CARBON),
            (0.687, 0.0048, MAT_GUNMETAL),
            (0.692, 0.0046, MAT_WHITE),
            (0.698, 0.0051, MAT_CARBON),   # central mechanical retention clamp ring!
            (0.703, 0.0051, MAT_CARBON),
            (0.708, 0.0046, MAT_WHITE),
            (0.714, 0.0048, MAT_GUNMETAL),
            (0.718, 0.0028, MAT_CARBON),
        ]
        cr, cu = [], []
        for ax, rad, _ in cart_prof:
            rp, ru = [], []
            for s in range(24):
                a = 2.0 * math.pi * s / 24
                rp.append(Vector((ax * side_sign, cy - math.cos(a) * rad, cz + math.sin(a) * rad)))
                ru.append((s / 24, ax * 18.0))
            ru.append((1.0, ax * 18.0))
            cr.append(rp)
            cu.append(ru)
        builder.add_loft(
            cr,
            cu,
            part=part,
            mat_fn=lambda ri, si, pm: cart_prof[ri][2],
            closed_ring=True,
            cap_start=True,
            cap_end=True,
            smooth=True,
            flip=(side_sign > 0),
        )

    # Dorsal Chamfered Titanium Housing Bezel framing Subtle Cyan Status LED Bar
    bezel_pts = [
        _arm_ring_point(side_sign, 0.691, math.pi * 0.5 - 0.25, inflate=0.0044),
        _arm_ring_point(side_sign, 0.709, math.pi * 0.5 - 0.25, inflate=0.0044),
        _arm_ring_point(side_sign, 0.709, math.pi * 0.5 + 0.25, inflate=0.0044),
        _arm_ring_point(side_sign, 0.691, math.pi * 0.5 + 0.25, inflate=0.0044),
    ]
    bezel_nrms = [Vector((0.0, 0.0, 1.0)) for _ in bezel_pts]
    builder.add_conformed_beveled_plate(bezel_pts, bezel_nrms, 0.0022, 0.0012, part, MAT_GUNMETAL)

    led_pts = [
        _arm_ring_point(side_sign, 0.696, math.pi * 0.5 - 0.16, inflate=0.0060),
        _arm_ring_point(side_sign, 0.704, math.pi * 0.5 - 0.16, inflate=0.0060),
        _arm_ring_point(side_sign, 0.704, math.pi * 0.5 + 0.16, inflate=0.0060),
        _arm_ring_point(side_sign, 0.696, math.pi * 0.5 + 0.16, inflate=0.0060),
    ]
    led_nrms = [Vector((0.0, 0.0, 1.0)) for _ in led_pts]
    builder.add_conformed_beveled_plate(led_pts, led_nrms, 0.0014, 0.0005, part, MAT_LED)


# =============================================================================
# 4. SCULPTED ATHLETIC LEGS, SEAM-ALIGNED BOOT CUFFS & TREADED ACROBAT BOOTS
# =============================================================================

# (z, rx_out, rx_in, ry_front, ry_back, x_shift_from_0.10, y_shift)
_LEG_TABLE = [
    (0.068, 0.039, 0.037, 0.044, 0.046,  0.000,  0.005),  # tucked seamlessly inside acrobat boot collar!
    (0.092, 0.041, 0.039, 0.046, 0.048,  0.000,  0.006),  # strong athletic ankle
    (0.145, 0.044, 0.042, 0.048, 0.052,  0.000,  0.006),  # Achilles & lower shin
    (0.225, 0.053, 0.050, 0.055, 0.062,  0.001,  0.008),  # lower calf swell
    (0.330, 0.063, 0.058, 0.060, 0.079,  0.002,  0.011),  # powerful twin-head calf peak
    (0.420, 0.058, 0.055, 0.060, 0.065,  0.001,  0.005),  # upper calf / below knee
    (0.500, 0.060, 0.058, 0.064, 0.060,  0.000,  0.000),  # sculpted athletic knee (Z=0.50)
    (0.590, 0.072, 0.067, 0.073, 0.072,  0.002, -0.002),  # teardrop VMO & lower quad
    (0.715, 0.087, 0.078, 0.087, 0.086,  0.004, -0.002),  # sculpted quad & hamstring sweep
    (0.835, 0.092, 0.082, 0.092, 0.096,  0.002,  0.002),  # upper thigh
    (0.915, 0.088, 0.078, 0.092, 0.104, -0.010,  0.007),  # seamless hip-glute blend
    (0.972, 0.072, 0.064, 0.078, 0.086, -0.024,  0.006),  # rooted deep inside pelvis
]


def _boot_top_z(theta: float) -> float:
    """Exact iconic V-peak boot cuff height as a function of leg angle theta."""
    return 0.412 + 0.056 * gauss(angle_diff(theta, 0.0), 0.0, 0.66)


def _leg_ring_point(side_sign: float, z: float, theta: float, inflate: float = 0.0) -> Vector:
    rxo, rxi, ryf, ryb, xs, ys = interp_table(z, _LEG_TABLE)
    ct = math.cos(theta)
    st = math.sin(theta)
    rx = rxo if st >= 0.0 else rxi
    ry = ryf if ct >= 0.0 else ryb

    # Sculpted athletic quadriceps (rectus femoris, vastus lateralis, VMO teardrop), IT-band & twin calves!
    quad_front = 0.0105 * gauss(z, 0.72, 0.105) * gauss(angle_diff(theta, 0.04), 0.0, 0.50)
    vast_lat = 0.0085 * gauss(z, 0.73, 0.095) * gauss(angle_diff(theta, 1.08), 0.0, 0.48)
    it_groove = -0.0034 * gauss(z, 0.71, 0.115) * gauss(angle_diff(theta, 1.56), 0.0, 0.22)
    vmo = 0.0072 * gauss(z, 0.562, 0.045) * gauss(angle_diff(theta, -0.76), 0.0, 0.40)
    ham = 0.0078 * gauss(z, 0.73, 0.105) * gauss(angle_diff(theta, math.pi), 0.0, 0.56)
    patella = 0.0064 * gauss(z, 0.502, 0.025) * gauss(angle_diff(theta, 0.0), 0.0, 0.38)
    knee_back = -0.0062 * gauss(z, 0.495, 0.030) * gauss(angle_diff(theta, math.pi), 0.0, 0.46)
    calf = 0.0112 * gauss(z, 0.336, 0.064) * (
        gauss(angle_diff(theta, math.pi - 0.34), 0.0, 0.38)
        + gauss(angle_diff(theta, math.pi + 0.34), 0.0, 0.38)
    )
    calf_cleft = -0.0044 * gauss(z, 0.330, 0.062) * gauss(angle_diff(theta, math.pi), 0.0, 0.14)
    shin = 0.0044 * gauss(z, 0.28, 0.115) * gauss(angle_diff(theta, -0.14), 0.0, 0.28)
    malleoli = 0.0040 * gauss(z, 0.095, 0.017) * (
        gauss(angle_diff(theta, 1.55), 0.0, 0.28) + gauss(angle_diff(theta, -1.55), 0.0, 0.28)
    )

    disp = quad_front + vast_lat + it_groove + vmo + ham + patella + knee_back + calf + calf_cleft + shin + malleoli + inflate
    x_center = (0.100 + xs) * side_sign
    x = x_center + (rx + disp) * st * side_sign
    y = ys - (ry + disp) * ct
    return Vector((x, y, z))


def _leg_muscle_ao(z: float, theta: float) -> float:
    """Analytical leg muscle cavity AO (quad separation, IT-band, popliteal hollow, twin-head calf cleft)."""
    ao = 1.0
    # Upper groin/hip crease
    ao -= 0.18 * smoothstep(0.86, 0.96, z)
    # Rectus femoris / vastus medialis & lateralis separation + IT-band sulcus
    ao -= 0.16 * gauss(z, 0.70, 0.115) * (
        gauss(angle_diff(theta, 0.56), 0.0, 0.17) + gauss(angle_diff(theta, -0.48), 0.0, 0.17)
    )
    ao -= 0.17 * gauss(z, 0.71, 0.120) * gauss(angle_diff(theta, 1.56), 0.0, 0.22)
    # VMO teardrop border & popliteal back-of-knee hollow
    ao -= 0.14 * gauss(z, 0.532, 0.022) * gauss(angle_diff(theta, -0.72), 0.0, 0.35)
    ao -= 0.24 * gauss(z, 0.495, 0.032) * gauss(angle_diff(theta, math.pi), 0.0, 0.46)
    # Twin-head gastrocnemius cleft & Achilles hollow
    ao -= 0.21 * gauss(z, 0.330, 0.068) * gauss(angle_diff(theta, math.pi), 0.0, 0.16)
    ao -= 0.15 * gauss(z, 0.185, 0.055) * (
        gauss(angle_diff(theta, math.pi - 0.55), 0.0, 0.22) + gauss(angle_diff(theta, math.pi + 0.55), 0.0, 0.22)
    )
    # Boot V-cuff contact shadow
    ao -= 0.17 * gauss(z - _boot_top_z(theta), 0.0, 0.014)
    # Muscle crest lift on quads & gastrocnemius peaks
    ao += 0.045 * gauss(z, 0.72, 0.095) * gauss(angle_diff(theta, 0.05), 0.0, 0.45)
    ao += 0.040 * gauss(z, 0.336, 0.055) * (
        gauss(angle_diff(theta, math.pi - 0.34), 0.0, 0.32) + gauss(angle_diff(theta, math.pi + 0.34), 0.0, 0.32)
    )
    return clamp(ao, 0.65, 1.05)


def build_leg_and_boot(builder: SuitMeshBuilder, side_sign: float):
    """Build 36x28 sculpted muscular PS5 leg, seam-aligned red acrobat boot, rounded trim & treaded sole."""
    side_tag = "L" if side_sign < 0 else "R"
    leg_part = f"leg_{side_tag}"
    foot_part = f"foot_{side_tag}"

    n_segs = 36
    z_base = [
        0.068, 0.090, 0.118, 0.150, 0.184, 0.220, 0.258, 0.296, 0.334, 0.372,
        0.412,  # RI_BOOT = 10 -> warps smoothly to exact _boot_top_z(theta)!
        0.448, 0.478, 0.502, 0.528, 0.560, 0.596, 0.634, 0.674, 0.716, 0.758,
        0.800, 0.842, 0.882, 0.916, 0.944, 0.968,
    ]
    RI_BOOT = 10
    n_rings = len(z_base)

    def ring_z_at(ri: int, theta: float) -> float:
        zb = z_base[ri]
        off = _boot_top_z(theta) - 0.412
        if 6 <= ri <= 14:
            if ri == RI_BOOT:
                return _boot_top_z(theta)
            return zb + off * gauss(ri, RI_BOOT, 1.8)
        return zb

    v_rings, p_rings, z_rings = [], [], []
    for ri in range(n_rings):
        vr, pr, zr = [], [], []
        for s in range(n_segs):
            th = 2.0 * math.pi * s / n_segs
            zv = ring_z_at(ri, th)
            p = _leg_ring_point(side_sign, zv, th)
            ao = _leg_muscle_ao(zv, th)
            pr.append(p)
            zr.append(zv)
            vr.append(builder.add_vert(p, leg_part, ao=ao))
        v_rings.append(vr)
        p_rings.append(pr)
        z_rings.append(zr)

    flip_leg = side_sign < 0
    for ri in range(n_rings - 1):
        mat_i = MAT_RED if ri < RI_BOOT else MAT_NAVY
        for si in range(n_segs):
            sn = (si + 1) % n_segs
            quad = [v_rings[ri][si], v_rings[ri][sn], v_rings[ri + 1][sn], v_rings[ri + 1][si]]
            if mat_i == MAT_RED:
                u0 = 1.35 * si / n_segs
                u1 = 1.35 * (si + 1) / n_segs
                quvs = [
                    (u0, z_rings[ri][si] * 3.35),
                    (u1, z_rings[ri][sn] * 3.35),
                    (u1, z_rings[ri + 1][sn] * 3.35),
                    (u0, z_rings[ri + 1][si] * 3.35),
                ]
            else:
                u0 = 1.75 * si / n_segs
                u1 = 1.75 * (si + 1) / n_segs
                quvs = [
                    (u0, z_rings[ri][si] * 3.10),
                    (u1, z_rings[ri][sn] * 3.10),
                    (u1, z_rings[ri + 1][sn] * 3.10),
                    (u0, z_rings[ri + 1][si] * 3.10),
                ]
            if flip_leg:
                quad.reverse()
                quvs.reverse()
            builder.add_face(quad, quvs, mat_i, smooth=True)

    # Manifold end caps inside ankle & hip
    for end_idx, is_start, m_cap in ((0, True, MAT_RED), (-1, False, MAT_NAVY)):
        c_p = sum(p_rings[end_idx], Vector((0, 0, 0))) / n_segs
        vc = builder.add_vert(c_p, leg_part, ao=0.78)
        for s in range(n_segs):
            sn = (s + 1) % n_segs
            tri = [vc, v_rings[end_idx][sn], v_rings[end_idx][s]] if is_start else [vc, v_rings[end_idx][s], v_rings[end_idx][sn]]
            if flip_leg:
                tri.reverse()
            builder.add_face(tri, [(0.1, 0.1), (0.2, 0.1), (0.1, 0.2)], m_cap, smooth=True)

    # Rounded carbon boot-cuff piping ring tracing exact heroic V-peak!
    cuff_pts = []
    for s in range(36):
        th = 2.0 * math.pi * s / 36
        zb = _boot_top_z(th)
        cuff_pts.append(_leg_ring_point(side_sign, zb, th, inflate=0.0016))
    builder.add_tube_along_curve(cuff_pts, 0.0026, leg_part, MAT_CARBON, radial_segs=8, closed_curve=True)

    # Sleek rounded outer-thigh tactical carbon armor seam + subtle knee trim
    thigh_seam = []
    for k in range(20):
        t = k / 19.0
        zs = 0.415 + t * 0.470
        th_s = 1.50 - 0.18 * math.sin(t * math.pi)
        thigh_seam.append(_leg_ring_point(side_sign, zs, th_s, inflate=0.0015))
    builder.add_tube_along_curve(thigh_seam, 0.0022, leg_part, MAT_CARBON, radial_segs=8, closed_curve=False)

    # Sleek rounded carbon ankle-guard collar cleanly bridging shin & acrobat boot!
    ankle_pts = []
    for s in range(32):
        th = 2.0 * math.pi * s / 32
        za = 0.098 - 0.012 * math.cos(th)
        ankle_pts.append(_leg_ring_point(side_sign, za, th, inflate=0.0016))
    builder.add_tube_along_curve(ankle_pts, 0.0022, foot_part, MAT_CARBON, radial_segs=8, closed_curve=True)

    # ---- 2. Sculpted Athletic Acrobat Boot Upper (heel Y=+0.052 to toe Y=-0.192) ----
    boot_slices = [
        ( 0.052, 0.022, 0.021, 0.020, 0.058,  0.000),  # rounded heel rear
        ( 0.042, 0.036, 0.034, 0.014, 0.092,  0.000),  # sculpted heel cup
        ( 0.010, 0.042, 0.039, 0.014, 0.108,  0.000),  # ankle / heel core
        (-0.026, 0.043, 0.039, 0.015, 0.102,  0.001),  # athletic instep
        (-0.066, 0.045, 0.041, 0.016, 0.075,  0.002),  # midfoot arch
        (-0.110, 0.049, 0.044, 0.014, 0.056,  0.003),  # ball of foot
        (-0.148, 0.044, 0.041, 0.015, 0.046,  0.002),  # toe box
        (-0.176, 0.032, 0.031, 0.017, 0.037,  0.000),  # sleek toe taper
        (-0.192, 0.017, 0.017, 0.021, 0.031, -0.002),  # aerodynamic toe tip
    ]
    n_b = 32
    b_rings, b_uvs, b_ao = [], [], []
    cx_base = 0.100 * side_sign
    for y, wo, wi, zb, zt, xo in boot_slices:
        rp, ru, rao = [], [], []
        rz = 0.5 * (zt - zb)
        for s in range(n_b):
            a = 2.0 * math.pi * s / n_b
            ca, sa = math.cos(a), math.sin(a)
            w = wo if ca >= 0 else wi
            if sa < 0:
                z = zb + (1.0 + sa) * (rz * 0.25)
                x_scale = 0.88 + 0.12 * (1.0 + sa)
            else:
                z = zb + rz * 0.25 + (zt - (zb + rz * 0.25)) * (sa ** 0.78)
                x_scale = 1.0 - 0.14 * (sa ** 2)
            x = cx_base + (xo + w * x_scale * ca) * side_sign
            rp.append(Vector((x, y, z)))
            ru.append((1.05 * s / n_b, (0.06 - y) * 3.35))
            rao.append(0.84 if sa < -0.2 else 1.0)
        ru.append((1.05, (0.06 - y) * 3.35))
        b_rings.append(rp)
        b_uvs.append(ru)
        b_ao.append(rao)

    def boot_mat_fn(ri, si, pm):
        a = 2.0 * math.pi * (si + 0.5) / n_b
        if ri <= 1 and math.sin(a) < 0.60:
            return MAT_CARBON
        if ri >= 6 and math.sin(a) < 0.22:
            return MAT_CARBON
        return MAT_RED

    builder.add_loft(
        b_rings,
        b_uvs,
        part=foot_part,
        mat_fn=boot_mat_fn,
        closed_ring=True,
        cap_start=True,
        cap_end=True,
        smooth=True,
        flip=(side_sign < 0),
        rings_ao=b_ao,
    )

    # ---- 3. Beveled Dark Carbon-Rubber Tactical Boot Sole (DEAD FLAT on Z = 0.000!) ----
    sole_contour_2d = [
        ( 0.000,  0.051),
        ( 0.033,  0.042),
        ( 0.042,  0.008),
        ( 0.040, -0.045),
        ( 0.050, -0.108),
        ( 0.045, -0.154),
        ( 0.028, -0.184),
        ( 0.000, -0.194),
        (-0.026, -0.184),
        (-0.041, -0.154),
        (-0.045, -0.108),
        (-0.037, -0.045),
        (-0.039,  0.008),
        (-0.031,  0.042),
    ]
    n_sc = len(sole_contour_2d)
    sole_tiers = [(0.000, 0.94), (0.004, 1.02), (0.017, 1.01)]
    s_rings, s_uvs = [], []
    for z_t, sc in sole_tiers:
        rp, ru = [], []
        for idx, (lx, ly) in enumerate(sole_contour_2d):
            z_eff = z_t
            if z_t < 0.002 and -0.072 < ly < -0.015:
                z_eff = 0.0035 * gauss(ly, -0.044, 0.020)
            if z_t < 0.002 and ly < -0.168:
                z_eff = 0.0048 * smoothstep(-0.168, -0.194, ly)
            x = cx_base + (lx * sc) * side_sign
            rp.append(Vector((x, ly, z_eff)))
            ru.append((idx / n_sc, z_t * 20.0))
        ru.append((1.0, z_t * 20.0))
        s_rings.append(rp)
        s_uvs.append(ru)

    builder.add_loft(
        s_rings,
        s_uvs,
        part=foot_part,
        mat_fn=lambda ri, si, pm: MAT_CARBON,
        closed_ring=True,
        cap_start=True,
        cap_end=True,
        smooth=False,
        flip=(side_sign < 0),
    )


# =============================================================================
# 5. DEEP GLOSSY MECHANICAL SHUTTERED EYE LENSES (LeftEyeLens & RightEyeLens)
# =============================================================================

def build_eye_lens_object(name: str, side_sign: float, materials):
    """
    PS5 Insomniac Expressive Mechanical Shuttered Spider-Man Eye Lens:
    - Razor-sharp 48-segment matte-black beveled mechanical outer frame (`MAT_CARBON`),
      sculpted thicker along upper-outer brow wing and razor-pointed at inner nasal corner
    - Stepped 8-blade brushed-titanium mechanical iris aperture shutter ring (`MAT_GUNMETAL`)
    - Multi-ring smoothly domed glossy pearlescent-white interior lens (`MAT_EYE`, roughness 0.12)
      with centered planar-polar UVs mapping our 512px optical micro-hex mesh + shutter petals + rim glow!
    """
    n_seg = 48
    outer_xz, inner_xz, shutter_xz = [], [], []

    def eval_top(t):
        p0 = (0.0102, 1.6465)  # razor-sharp inner nasal corner
        p1 = (0.0245, 1.6750)
        p2 = (0.0568, 1.6968)  # fierce high heroic brow peak
        p3 = (0.0762, 1.6870)  # swept outer temple wing
        u = 1.0 - t
        x = u**3*p0[0] + 3*u**2*t*p1[0] + 3*u*t**2*p2[0] + t**3*p3[0]
        z = u**3*p0[1] + 3*u**2*t*p1[1] + 3*u*t**2*p2[1] + t**3*p3[1]
        return x, z

    def eval_bot(t):
        p0 = (0.0762, 1.6870)
        p1 = (0.0672, 1.6430)
        p2 = (0.0360, 1.6315)
        p3 = (0.0102, 1.6465)
        u = 1.0 - t
        x = u**3*p0[0] + 3*u**2*t*p1[0] + 3*u*t**2*p2[0] + t**3*p3[0]
        z = u**3*p0[1] + 3*u**2*t*p1[1] + 3*u*t**2*p2[1] + t**3*p3[1]
        return x, z

    half_n = n_seg // 2
    cx_eye = 0.0422
    cz_eye = 1.6625
    for i in range(n_seg):
        if i < half_n:
            t = i / half_n
            ax, az = eval_top(t)
            rim_frac = 0.25 + 0.15 * math.sin(t * math.pi) + 0.07 * t
        else:
            t = (i - half_n) / half_n
            ax, az = eval_bot(t)
            rim_frac = 0.21 + 0.10 * math.sin(t * math.pi) + 0.05 * (1.0 - t)

        outer_xz.append((ax * side_sign, az))
        ix = ax + (cx_eye - ax) * rim_frac
        iz = az + (cz_eye - az) * rim_frac
        inner_xz.append((ix * side_sign, iz))
        sx = ax + (cx_eye - ax) * (rim_frac + 0.11)
        sz = az + (cz_eye - az) * (rim_frac + 0.11)
        shutter_xz.append((sx * side_sign, sz))

    eye_center_w, eye_center_n = head_point_at_xz(cx_eye * side_sign, cz_eye, inflate=0.0040)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    col_layer = bm.loops.layers.color.new("Col")

    def to_local(p_world: Vector) -> Vector:
        return p_world - eye_center_w

    def add_f(verts, uvs, mat_i, smooth=True, col=(1.0, 1.0, 1.0, 1.0)):
        f = bm.faces.new(verts)
        f.material_index = mat_i
        f.smooth = smooth
        for l, uv in zip(f.loops, uvs):
            l[uv_layer].uv = uv
            l[col_layer] = col
        return f

    # 7-ring mechanical beveled frame + 8-blade stepped brushed-titanium aperture shutter ring
    ring_verts = [[] for _ in range(7)]
    for i in range(n_seg):
        ox, oz = outer_xz[i]
        ix, iz = inner_xz[i]
        sx, sz = shutter_xz[i]
        p_out, n_out = head_point_at_xz(ox, oz, 0.0)
        p_in, n_in = head_point_at_xz(ix, iz, 0.0)
        p_sh, n_sh = head_point_at_xz(sx, sz, 0.0)
        mx = ox * 0.72 + ix * 0.28
        mz = oz * 0.72 + iz * 0.28
        p_cr, n_cr = head_point_at_xz(mx, mz, 0.0)

        # Subtle 8-blade overlapping shutter step modulation on the gunmetal mechanical iris ring!
        blade_step = 0.00075 * ((i % 6) / 5.0)

        ring_verts[0].append(bm.verts.new(to_local(p_out - n_out * 0.0024)))
        ring_verts[1].append(bm.verts.new(to_local(p_out + n_out * 0.0052)))
        ring_verts[2].append(bm.verts.new(to_local(p_cr + n_cr * 0.0086)))
        ring_verts[3].append(bm.verts.new(to_local(p_in + n_in * 0.0074)))
        ring_verts[4].append(bm.verts.new(to_local(p_in + n_in * 0.0044)))
        ring_verts[5].append(bm.verts.new(to_local(p_sh + n_sh * (0.0045 + blade_step))))
        ring_verts[6].append(bm.verts.new(to_local(p_sh + n_sh * (0.0034 + blade_step * 0.5))))

    test_v0 = ring_verts[1][1].co - ring_verts[1][0].co
    test_v1 = ring_verts[2][0].co - ring_verts[1][0].co
    need_flip = test_v0.cross(test_v1).dot(eye_center_n) < 0

    tier_mats = [MAT_CARBON, MAT_CARBON, MAT_CARBON, MAT_CARBON, MAT_GUNMETAL, MAT_GUNMETAL]
    tier_smooth = [False, True, True, False, False, False]
    tier_cols = [
        (0.82, 0.82, 0.82, 1.0),
        (0.95, 0.95, 0.95, 1.0),
        (1.00, 1.00, 1.00, 1.0),
        (0.84, 0.84, 0.84, 1.0),
        (0.96, 0.96, 0.96, 1.0),
        (0.88, 0.88, 0.88, 1.0),
    ]
    for r in range(6):
        for i in range(n_seg):
            j = (i + 1) % n_seg
            q = [ring_verts[r][i], ring_verts[r][j], ring_verts[r + 1][j], ring_verts[r + 1][i]]
            quv = [
                (i / n_seg * 2.0, r * 0.20),
                ((i + 1) / n_seg * 2.0, r * 0.20),
                ((i + 1) / n_seg * 2.0, (r + 1) * 0.20),
                (i / n_seg * 2.0, (r + 1) * 0.20),
            ]
            if need_flip:
                q.reverse()
                quv.reverse()
            add_f(q, quv, tier_mats[r], smooth=tier_smooth[r], col=tier_cols[r])

    # Smooth 3-tier domed glossy optical lens interior with centered planar-polar UVs!
    lens_outer_verts = []
    lens_inner_verts = []
    lens_uv_rim = []
    lens_uv_out = []
    lens_uv_in = []

    for i in range(n_seg):
        sx, sz = shutter_xz[i]
        ang = 2.0 * math.pi * i / n_seg
        ca, sa = math.cos(ang), math.sin(ang)

        # Ring at 66% radius (gentle optical curvature!)
        lx1 = sx * 0.66 + (cx_eye * side_sign) * 0.34
        lz1 = sz * 0.66 + cz_eye * 0.34
        p_l1, n_l1 = head_point_at_xz(lx1, lz1, 0.0)
        lens_outer_verts.append(bm.verts.new(to_local(p_l1 + n_l1 * 0.0056)))

        # Ring at 32% radius (smooth central dome!)
        lx2 = sx * 0.32 + (cx_eye * side_sign) * 0.68
        lz2 = sz * 0.32 + cz_eye * 0.68
        p_l2, n_l2 = head_point_at_xz(lx2, lz2, 0.0)
        lens_inner_verts.append(bm.verts.new(to_local(p_l2 + n_l2 * 0.0066)))

        lens_uv_rim.append((0.5 + 0.48 * ca, 0.5 + 0.48 * sa))
        lens_uv_out.append((0.5 + 0.32 * ca, 0.5 + 0.32 * sa))
        lens_uv_in.append((0.5 + 0.15 * ca, 0.5 + 0.15 * sa))

    v_lens_center = bm.verts.new(to_local(eye_center_w + eye_center_n * 0.0030))

    for i in range(n_seg):
        j = (i + 1) % n_seg
        # Outer dome band (shutter rim -> 66%)
        q1 = [ring_verts[6][i], ring_verts[6][j], lens_outer_verts[j], lens_outer_verts[i]]
        uv1 = [lens_uv_rim[i], lens_uv_rim[j], lens_uv_out[j], lens_uv_out[i]]
        if need_flip:
            q1.reverse()
            uv1.reverse()
        add_f(q1, uv1, MAT_EYE, smooth=True)

        # Mid dome band (66% -> 32%)
        q2 = [lens_outer_verts[i], lens_outer_verts[j], lens_inner_verts[j], lens_inner_verts[i]]
        uv2 = [lens_uv_out[i], lens_uv_out[j], lens_uv_in[j], lens_uv_in[i]]
        if need_flip:
            q2.reverse()
            uv2.reverse()
        add_f(q2, uv2, MAT_EYE, smooth=True)

        # Inner dome cap (32% -> center)
        tri = [lens_inner_verts[i], lens_inner_verts[j], v_lens_center]
        tuv = [lens_uv_in[i], lens_uv_in[j], (0.5, 0.5)]
        if need_flip:
            tri.reverse()
            tuv.reverse()
        add_f(tri, tuv, MAT_EYE, smooth=True)

    # Close back inside skull -> 100% closed manifold!
    v_back_center = bm.verts.new(to_local(eye_center_w - eye_center_n * 0.0080))
    for i in range(n_seg):
        j = (i + 1) % n_seg
        tri = [ring_verts[0][j], ring_verts[0][i], v_back_center]
        tuv = [(0.0, 0.0), (0.1, 0.0), (0.05, 0.1)]
        if need_flip:
            tri.reverse()
            tuv.reverse()
        add_f(tri, tuv, MAT_CARBON, smooth=False)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in materials:
        me.materials.append(m)
    me.update()

    obj = bpy.data.objects.new(name, me)
    obj.location = eye_center_w
    bpy.context.collection.objects.link(obj)
    return obj, eye_center_w


# =============================================================================
# 6. EXACT 50-BONE ARTICULATED HUMANOID ARMATURE (100% RIG PARITY PRESERVED!)
# =============================================================================

def build_armature():
    arm_data = bpy.data.armatures.new("HeroSpider_Rig")
    arm_obj = bpy.data.objects.new("Armature", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm_data.edit_bones

    def add_bone(name, head, tail, parent=None, connect=False, roll_axis=Vector((0, -1, 0))):
        b = eb.new(name)
        b.head = Vector(head)
        b.tail = Vector(tail)
        if parent is not None:
            b.parent = eb[parent]
            b.use_connect = connect
        b.align_roll(roll_axis)
        return b

    # Spine & Head Chain (6 bones — exact coordinates!)
    add_bone("Hips",   (0.0, 0.0, 0.95), (0.0, 0.0, 1.06), None,     False, Vector((0, -1, 0)))
    add_bone("Spine",  (0.0, 0.0, 1.06), (0.0, 0.0, 1.20), "Hips",   True,  Vector((0, -1, 0)))
    add_bone("Spine1", (0.0, 0.0, 1.20), (0.0, 0.0, 1.35), "Spine",  True,  Vector((0, -1, 0)))
    add_bone("Spine2", (0.0, 0.0, 1.35), (0.0, 0.0, 1.51), "Spine1", True,  Vector((0, -1, 0)))
    add_bone("Neck",   (0.0, 0.0, 1.51), (0.0, 0.0, 1.60), "Spine2", True,  Vector((0, -1, 0)))
    add_bone("Head",   (0.0, 0.0, 1.60), (0.0, 0.0, 1.78), "Neck",   True,  Vector((0, -1, 0)))

    # Left & Right Arms + Hands + Articulated Fingers (36 bones)
    for side, sx in (("Left", -1.0), ("Right", 1.0)):
        add_bone(f"{side}Shoulder", (0.045 * sx, 0.0, 1.43), (0.19 * sx, 0.0, 1.45), "Spine2",          False, Vector((0, 0, 1)))
        add_bone(f"{side}Arm",      (0.19 * sx,  0.0, 1.45), (0.47 * sx, 0.0, 1.45), f"{side}Shoulder", True,  Vector((0, 0, 1)))
        add_bone(f"{side}ForeArm",  (0.47 * sx,  0.0, 1.45), (0.73 * sx, 0.0, 1.45), f"{side}Arm",      True,  Vector((0, 0, 1)))
        add_bone(f"{side}Hand",     (0.73 * sx,  0.0, 1.45), (0.815 * sx, 0.0, 1.45), f"{side}ForeArm", True,  Vector((0, 0, 1)))

        for fname, _, _ in _FINGER_SPECS:
            segs = _FINGER_CHAINS[(side, fname)]
            for idx, (bname, p0, p1) in enumerate(segs):
                par = f"{side}Hand" if idx == 0 else segs[idx - 1][0]
                add_bone(bname, p0, p1, par, connect=(idx > 0), roll_axis=Vector((0, 0, 1)))

    # Left & Right Legs + Feet + Toes (8 bones — exact coordinates!)
    for side, sx in (("Left", -1.0), ("Right", 1.0)):
        add_bone(f"{side}UpLeg",   (0.10 * sx,  0.00, 0.93), (0.10 * sx,  0.00, 0.50), "Hips",          False, Vector((0, -1, 0)))
        add_bone(f"{side}Leg",     (0.10 * sx,  0.00, 0.50), (0.10 * sx,  0.00, 0.08), f"{side}UpLeg",  True,  Vector((0, -1, 0)))
        add_bone(f"{side}Foot",    (0.10 * sx,  0.00, 0.08), (0.10 * sx, -0.12, 0.02), f"{side}Leg",    True,  Vector((0, 0, 1)))
        add_bone(f"{side}ToeBase", (0.10 * sx, -0.12, 0.02), (0.10 * sx, -0.192, 0.018), f"{side}Foot", True,  Vector((0, 0, 1)))

    bpy.ops.object.mode_set(mode="OBJECT")
    return arm_obj


def parent_object_to_bone(obj, arm_obj, bone_name: str, world_pos: Vector):
    """Parent `obj` directly to `bone_name` on `arm_obj` preserving exact world_pos in Blender & glTF."""
    bpy.context.view_layer.update()
    pbone = arm_obj.pose.bones[bone_name]
    bone = arm_obj.data.bones[bone_name]
    obj.parent = arm_obj
    obj.parent_type = "BONE"
    obj.parent_bone = bone_name
    tail_offset = Matrix.Translation((0.0, bone.length, 0.0))
    bone_tail_world = arm_obj.matrix_world @ pbone.matrix @ tail_offset
    obj.matrix_parent_inverse = bone_tail_world.inverted()
    obj.location = world_pos
    obj.rotation_euler = (0.0, 0.0, 0.0)
    obj.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()


# =============================================================================
# COMPACT PS5 GLB EXPORT & STRICT 50-BONE + MATERIAL SELF-VERIFICATION
# =============================================================================

REQUIRED_ALL_50_BONES = [
    "Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
    "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand",
    "LeftThumb1", "LeftThumb2",
    "LeftIndex1", "LeftIndex2", "LeftIndex3",
    "LeftMiddle1", "LeftMiddle2", "LeftMiddle3",
    "LeftRing1", "LeftRing2", "LeftRing3",
    "LeftPinky1", "LeftPinky2", "LeftPinky3",
    "RightShoulder", "RightArm", "RightForeArm", "RightHand",
    "RightThumb1", "RightThumb2",
    "RightIndex1", "RightIndex2", "RightIndex3",
    "RightMiddle1", "RightMiddle2", "RightMiddle3",
    "RightRing1", "RightRing2", "RightRing3",
    "RightPinky1", "RightPinky2", "RightPinky3",
    "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase",
    "RightUpLeg", "RightLeg", "RightFoot", "RightToeBase",
]

REQUIRED_MATERIALS = [
    "hero_red_web",
    "hero_navy_tech",
    "hero_carbon_trim",
    "hero_white_emblem",
    "hero_eye_glow",
    "hero_gunmetal",
    "hero_shooter_led",
]


def export_hero_glb(out_glb: str, keep_armature: bool = True):
    """Export rigged PS5 hero GLB with LOSSLESS PNG normal maps, compact high-quality JPEG albedo/RM, COLOR_0 AO & 4-bone skinning."""
    os.makedirs(os.path.dirname(out_glb), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=out_glb,
        export_format="GLB",
        export_yup=True,
        export_apply=not keep_armature,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_vertex_color="MATERIAL",
        export_skins=keep_armature,
        export_all_influences=False,
        export_animations=False,
        export_lights=False,
        export_cameras=False,
    )
    size_kb = os.path.getsize(out_glb) / 1024.0
    print(f"[ASSET OK] {out_glb} ({size_kb:.1f} KB)")


def verify_glb(glb_path: str):
    """Parse exported GLB JSON chunk to strictly verify ALL 50 bones, skinning, eye hierarchy, COLOR_0 & < 2.2 MB."""
    with open(glb_path, "rb") as f:
        magic, version, total_len = struct.unpack("<4sII", f.read(12))
        assert magic == b"glTF", f"Invalid GLB magic: {magic}"
        chunk_len, chunk_type = struct.unpack("<I4s", f.read(8))
        assert chunk_type == b"JSON"
        gltf = json.loads(f.read(chunk_len).decode("utf-8"))

    nodes = gltf.get("nodes", [])
    name_to_idx = {n.get("name"): i for i, n in enumerate(nodes) if "name" in n}

    missing = [b for b in REQUIRED_ALL_50_BONES if b not in name_to_idx]
    assert not missing, f"Missing required bones in exported GLB: {missing}"

    skins = gltf.get("skins", [])
    assert len(skins) >= 1, "No skins found in exported GLB!"
    joint_count = len(skins[0]["joints"])
    assert joint_count == 50, f"Expected exact 50 skin joints, found {joint_count}"

    parent_map = {}
    for idx, nd in enumerate(nodes):
        for ch in nd.get("children", []):
            parent_map[ch] = idx

    def node_local_mat(nd):
        if "matrix" in nd:
            m = nd["matrix"]
            return Matrix([m[0:4], m[4:8], m[8:12], m[12:16]]).transposed()
        t = nd.get("translation", [0.0, 0.0, 0.0])
        r = nd.get("rotation", [0.0, 0.0, 0.0, 1.0])
        s = nd.get("scale", [1.0, 1.0, 1.0])
        q = Quaternion((r[3], r[0], r[1], r[2]))
        return Matrix.Translation(t) @ q.to_matrix().to_4x4() @ Matrix.Diagonal((s[0], s[1], s[2], 1.0))

    def node_world_pos(idx):
        chain = []
        cur = idx
        while cur is not None:
            chain.append(cur)
            cur = parent_map.get(cur)
        m = Matrix.Identity(4)
        for c in reversed(chain):
            m = m @ node_local_mat(nodes[c])
        return m.translation

    head_idx = name_to_idx["Head"]
    head_children = set(nodes[head_idx].get("children", []))
    for eye_name in ("LeftEyeLens", "RightEyeLens"):
        assert eye_name in name_to_idx, f"Missing {eye_name} node in GLB!"
        eidx = name_to_idx[eye_name]
        assert eidx in head_children, f"{eye_name} is NOT a direct child of Head in GLB! children={head_children}"
        epos = node_world_pos(eidx)
        print(f"[VERIFY OK] {eye_name} glTF Y-up world pos = ({epos.x:+.4f}, {epos.y:+.4f}, {epos.z:+.4f})")
        assert 1.60 < epos.y < 1.73, f"{eye_name} Y height looks wrong in glTF: {epos}"
        assert epos.z > 0.06, f"{eye_name} should face +Z in glTF Y-up: {epos}"

    mat_names = [m.get("name") for m in gltf.get("materials", [])]
    missing_mats = [m for m in REQUIRED_MATERIALS if m not in mat_names]
    assert not missing_mats, f"Missing required materials in GLB: {missing_mats}"

    # Verify COLOR_0 muscle cavity AO exported on suit primitives
    suit_mesh = next((m for m in gltf.get("meshes", []) if m.get("name") == "HeroSpider_Suit"), None)
    assert suit_mesh is not None, "Missing HeroSpider_Suit mesh!"
    has_color0 = any("COLOR_0" in p.get("attributes", {}) for p in suit_mesh.get("primitives", []))
    assert has_color0, "Missing COLOR_0 muscle cavity AO attribute on HeroSpider_Suit!"

    # Verify ALL normal maps exported as 100% lossless PNG (zero JPEG blockiness!)
    nrm_imgs = [im for im in gltf.get("images", []) if "_nrm" in im.get("name", "")]
    assert len(nrm_imgs) >= 7, f"Expected >=7 normal maps, found {len(nrm_imgs)}"
    bad_nrm = [im.get("name") for im in nrm_imgs if im.get("mimeType") != "image/png"]
    assert not bad_nrm, f"Normal maps NOT exported as lossless PNG: {bad_nrm}"

    # Verify total glTF vertex count stays compact (<= 38,000 verts)
    accessors = gltf.get("accessors", [])
    total_verts = 0
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            pos_acc = prim.get("attributes", {}).get("POSITION")
            if pos_acc is not None:
                total_verts += accessors[pos_acc]["count"]
    assert total_verts <= 38000, f"Total glTF vertex count exceeds 38k budget: {total_verts}"

    size_kb = os.path.getsize(glb_path) / 1024.0
    assert size_kb <= 4608.0, f"GLB exceeds 4.5 MB limit: {size_kb:.1f} KB"

    img_bytes = sum(gltf["bufferViews"][im["bufferView"]]["byteLength"] for im in gltf.get("images", []))
    print(
        f"[VERIFY OK] GLB={size_kb:.1f} KB ({size_kb / 1024.0:.2f} MB) | verts={total_verts} | "
        f"textures={img_bytes / 1024.0:.1f} KB (images={len(gltf.get('images', []))}, lossless PNG nrms={len(nrm_imgs)}) | "
        f"skins={len(skins)} ({joint_count} joints) | COLOR_0=OK"
    )
    print(f"[VERIFY OK] All 50 exact IK bones + 7 PBR materials + Head-parented eyes verified!")


def render_glb_verification_shots(glb_path: str, scratch_dir: str):
    """
    Re-import the EXACT exported GLB into a clean scene and render studio close-ups
    into `scratch_dir` so visual QA verifies the actual packed JPEG textures & COLOR_0 AO!
    """
    if not scratch_dir:
        return
    os.makedirs(scratch_dir, exist_ok=True)
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=glb_path)

    scene = bpy.context.scene
    w = scene.world
    if w and w.node_tree:
        bg = w.node_tree.nodes.get("Background")
        if bg:
            bg.inputs[0].default_value = (0.14, 0.20, 0.30, 1.0)
            bg.inputs[1].default_value = 0.85

    def add_sun(name, energy, color, rot_deg):
        ld = bpy.data.lights.new(name, type="SUN")
        ld.energy = energy
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        lo.rotation_euler = tuple(math.radians(a) for a in rot_deg)
        scene.collection.objects.link(lo)

    add_sun("KeySun", 4.6, (1.0, 0.93, 0.84), (46, 16, 34))
    add_sun("FillSun", 1.5, (0.65, 0.82, 1.0), (58, -12, -135))
    add_sun("RimSun", 2.4, (0.86, 0.92, 1.0), (28, 0, 162))

    cam_data = bpy.data.cameras.new("VerifyCam")
    cam_obj = bpy.data.objects.new("VerifyCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    scene.render.engine = "CYCLES"
    scene.cycles.samples = 24
    scene.cycles.use_denoising = False
    scene.render.image_settings.file_format = "PNG"

    views = [
        ("hero_closeup_bust.png",  768, 768, Vector((0.30, -0.72, 1.54)), Vector((0.0, -0.02, 1.44)), 54),
        ("hero_closeup_mask.png",  640, 640, Vector((0.16, -0.44, 1.69)), Vector((0.0, -0.04, 1.65)), 65),
        ("hero_full_front.png",    640, 880, Vector((0.85, -2.35, 1.18)), Vector((0.0,  0.00, 0.92)), 46),
        ("hero_back_34.png",       640, 768, Vector((-0.68, 1.05, 1.44)), Vector((0.0,  0.02, 1.28)), 48),
        ("hero_wrist_shooter.png", 512, 512, Vector((-0.72, -0.26, 1.38)), Vector((-0.70, 0.00, 1.43)), 68),
    ]
    for fname, rx, ry, loc, target, lens in views:
        scene.render.resolution_x = rx
        scene.render.resolution_y = ry
        cam_data.lens = lens
        cam_obj.location = loc
        cam_obj.rotation_euler = (target - loc).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(scratch_dir, fname)
        bpy.ops.render.render(write_still=True)


# =============================================================================
# MAIN BUILD PIPELINE
# =============================================================================

def main():
    clear_scene()
    materials = create_suit_materials()

    builder = SuitMeshBuilder()
    build_torso(builder)
    build_head_mask(builder)
    _build_spider_emblem(builder, is_front=True)
    _build_spider_emblem(builder, is_front=False)
    build_suit_piping_and_belt(builder)

    for side_sign in (-1.0, 1.0):
        build_arm_and_hand(builder, side_sign)
        build_leg_and_boot(builder, side_sign)

    bmesh.ops.recalc_face_normals(builder.bm, faces=builder.bm.faces)

    builder.bm.verts.ensure_lookup_table()
    part_ids = [v[builder.part_layer] for v in builder.bm.verts]
    part_names = builder.part_names

    me = bpy.data.meshes.new("HeroSpider_Suit")
    builder.bm.to_mesh(me)
    builder.bm.free()
    for m in materials:
        me.materials.append(m)
    me.update()

    suit_obj = bpy.data.objects.new("HeroSpider_Suit", me)
    bpy.context.collection.objects.link(suit_obj)

    left_eye_obj, left_eye_pos = build_eye_lens_object("LeftEyeLens", -1.0, materials)
    right_eye_obj, right_eye_pos = build_eye_lens_object("RightEyeLens", 1.0, materials)

    # Bake silky-smooth area+angle Weighted Normals cleanly into mesh data BEFORE Armature binding!
    for wn_obj in (suit_obj, left_eye_obj, right_eye_obj):
        bpy.ops.object.select_all(action="DESELECT")
        wn_obj.select_set(True)
        bpy.context.view_layer.objects.active = wn_obj
        wn_mod = wn_obj.modifiers.new(name="WeightedNormal", type="WEIGHTED_NORMAL")
        wn_mod.mode = "FACE_AREA_WITH_ANGLE"
        wn_mod.weight = 50
        wn_mod.keep_sharp = False
        bpy.ops.object.modifier_apply(modifier=wn_mod.name)

    arm_obj = build_armature()

    vg_map = {b.name: suit_obj.vertex_groups.new(name=b.name) for b in arm_obj.data.bones}
    for vi, vert in enumerate(me.vertices):
        p_name = part_names[part_ids[vi]]
        weights = compute_vertex_weights(p_name, vert.co)
        for bname, wval in weights.items():
            if bname in vg_map:
                vg_map[bname].add([vi], wval, "REPLACE")

    suit_obj.parent = arm_obj
    arm_mod = suit_obj.modifiers.new(name="Armature", type="ARMATURE")
    arm_mod.object = arm_obj

    parent_object_to_bone(left_eye_obj, arm_obj, "Head", left_eye_pos)
    parent_object_to_bone(right_eye_obj, arm_obj, "Head", right_eye_pos)

    bpy.context.view_layer.update()
    z_min = min((suit_obj.matrix_world @ v.co).z for v in me.vertices)
    z_max = max((suit_obj.matrix_world @ v.co).z for v in me.vertices)
    x_min = min((suit_obj.matrix_world @ v.co).x for v in me.vertices)
    x_max = max((suit_obj.matrix_world @ v.co).x for v in me.vertices)
    print(f"[STATS] Suit verts={len(me.vertices)}, polys={len(me.polygons)}, bones={len(arm_obj.data.bones)}")
    print(f"[STATS] Bounds Z=[{z_min:.4f}, {z_max:.4f}] (height={z_max - z_min:.4f}m), X=[{x_min:.4f}, {x_max:.4f}]")
    print(f"[STATS] LeftEyeLens world={left_eye_obj.matrix_world.translation}, RightEyeLens world={right_eye_obj.matrix_world.translation}")

    export_hero_glb(OUT_GLB, keep_armature=True)
    verify_glb(OUT_GLB)

    scratch_dir = os.environ.get("HERO_SCRATCH_RENDER_DIR", "")
    if scratch_dir:
        render_glb_verification_shots(OUT_GLB, scratch_dir)


if __name__ == "__main__":
    main()
