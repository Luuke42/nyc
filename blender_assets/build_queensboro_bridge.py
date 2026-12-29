"""
Film-Reference 1:1 Architectural Asset Builder:
Ed Koch Queensboro (59th Street) Bridge — New York (Gustav Lindenthal & Henry Hornbostel, 1909)
Super Hero New York — Blender 5.3 AAA Asset Builder

Exact 1:1 Meter Dimensions (Blender Z-up; glTF exporter converts to Three.js Y-up):
  - Total Span (X):        1,120.0 m  (X in [-560.00, +560.00])
  - Total Deck Width (Y):     30.0 m  (Y in [-15.00, +15.00])
  - Waterline Pier Base (Z):   0.0 m
  - Lower Roadway Deck (Z):   36.2 m  (full 30m width with cantilevered outer lanes/walkways)
  - Upper Roadway Deck (Z):   41.2 m  (19m inner expressway riding through the cantilever truss)
  - Four Cantilever Towers:  X = -360.0, -120.0, +120.0, +360.0 m
  - Exact Tower Finial Tip:  107.000 m

Architectural & Film-Reference Highlights:
  - FOUR monumental 107.0m silver-grey riveted steel cantilever towers resting on rusticated
    ashlar granite masonry river piers with pointed waterline cutwaters, 24-segment Romanesque
    masonry arches, corbeled stone cornices, and riveted steel bearing shoes.
  - Open 4-corner box-lattice steel tower legs with diagonal lacing & riveted gusset collars,
    bridged by lower & monumental upper 24-segment seamless lofted Beaux-Arts steel arch
    portals with domed cast-iron rosette medallions + authentic riveted mid-tower sway truss
    (clearing both decks for web-swinging straight through every tower!).
  - EIGHT unmistakable Henry Hornbostel spiked Gothic / Beaux-Arts decorative spire finials
    crowning every tower leg (cantilevered bracketed cornice, 4 Gothic corner turret pinnacles,
    fenestrated ribbed open-work belfry lantern with warm uplight glow, 24-segment fluted ogee
    cupola, razor-sharp tapered Gothic crocket spikes, 24-segment tapered ribbed spire needle,
    sculpted finial orb, and red FAA aviation beacon terminating at exact Z = 107.000m).
  - Sweeping double-cantilever arched steel through-truss upper chords (continuous seamless
    flanged box-girder loft!) arching gracefully over all 4 towers (Z=88.5m) and dipping
    smoothly across both East River channels (Z=57.5m), Roosevelt Island (Z=65.5m), and
    Manhattan/Queens anchor spans (Z=56.5m) with uniform 24m subdivided Pennsylvania/K-bracing,
    riveted gusset plates, overhead top-chord lateral wind bracing, underslung pier haunches,
    and twin Beaux-Arts granite anchor piers at X = +/-560.0m.
  - Double-deck asphalt roadways with baked double-yellow centerlines & dashed white lane
    markings, dark-steel under-deck soffit plating, concrete median & outer barriers,
    cantilevered outer walkways with riveted railings, NYC roadway streetlamps, and glowing
    Queensboro necklace lights.

Output GLB:  C:\\Users\\roese\\Documents\\Modding\\super-hero-new-york\\public\\assets\\landmarks\\queensboro_bridge.glb
Preview PNG: C:\\Users\\roese\\Documents\\Modding\\super-hero-new-york\\blender_assets\\renders\\queensboro_bridge.png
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
    join_by_material_or_export,
    _array_to_blender_image,
    _height_to_normal_rgba,
)


# ==============================================================================
# Exact 1:1 Architectural Constants (meters)
# ==============================================================================
OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\queensboro_bridge.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\queensboro_bridge.png"

HALF_SPAN_X = 560.0       # X in [-560.0, +560.0] -> exact 1120.0m total span
ANCHOR_PIN_X = 553.5      # Exact truss termination inside the Manhattan & Queens granite anchor piers
HALF_WIDTH_Y = 15.0       # Y in [-15.0, +15.0]   -> exact 30.0m total width
TOWER_HEIGHT = 107.0      # Exact Z max at spiked Gothic spire finial tips

TOWER_XS = (-360.0, -120.0, 120.0, 360.0)
TRUSS_Y = 11.4            # North & South primary truss / tower leg centerlines (Y = +/-11.4m)

Z_PIER_TOP = 33.8         # Granite masonry pier bearing deck top
Z_LOWER_CHORD = 35.4      # Primary lower truss chord centerline
Z_LOWER_DECK = 36.2       # Lower roadway surface elevation
Z_UPPER_DECK = 41.2       # Upper roadway surface elevation (matches ~41m brief & collider)
Z_CHORD_PEAK = 88.5       # Upper chord saddle elevation at each of the 4 towers
Z_CHORD_ANCHOR = 56.5     # Upper chord elevation at Manhattan (-553.5) & Queens (+553.5) anchor piers
Z_CHORD_CHAN_MIN = 57.5   # Sweeping dip at West (-240) & East (+240) East River channel centers
Z_CHORD_ISLAND_MIN = 65.5 # Slightly loftier sweeping dip over Roosevelt Island (X = 0)


# ==============================================================================
# Parametric Sweeping Double-Cantilever Upper-Chord Curve
# ==============================================================================
def upper_chord_z(x: float) -> float:
    """
    Exact sweeping concave double-cantilever upper-chord elevation Z(x) along X in [-553.5, +553.5].
    Peaks sharply at Z=88.5m over all 4 towers (-360, -120, +120, +360) and dips gracefully
    across both East River channels (57.5m), Roosevelt Island (65.5m), and anchor spans (56.5m).
    """
    ax = abs(x)
    if ax >= 360.0:
        u = max(0.0, min(1.0, (ANCHOR_PIN_X - ax) / (ANCHOR_PIN_X - 360.0)))
        return Z_CHORD_ANCHOR + (Z_CHORD_PEAK - Z_CHORD_ANCHOR) * (0.26 * u + 0.74 * (u ** 1.92))
    elif ax >= 120.0:
        t = min(1.0, abs(ax - 240.0) / 120.0)
        return Z_CHORD_CHAN_MIN + (Z_CHORD_PEAK - Z_CHORD_CHAN_MIN) * (0.16 * t + 0.84 * (t ** 1.85))
    else:
        t = min(1.0, ax / 120.0)
        return Z_CHORD_ISLAND_MIN + (Z_CHORD_PEAK - Z_CHORD_ISLAND_MIN) * (0.16 * t + 0.84 * (t ** 1.85))


def lower_haunch_z(x: float) -> float:
    """Arched underslung haunch lower flange curve near the 4 masonry piers."""
    nearest = min(abs(x - tx) for tx in TOWER_XS)
    if nearest >= 48.0:
        return Z_LOWER_CHORD
    u = max(0.0, (48.0 - nearest) / 48.0)
    return Z_LOWER_CHORD - 3.6 * (u ** 1.85)


def build_panel_xs():
    """
    Uniform 48m major Pennsylvania/K-truss panel stations across all 5 spans (subdivided
    at every midpoint -> uniform ~24.0m vertical post rhythm across the entire 1,120m bridge!),
    landing cleanly on all 4 towers (-360, -120, +120, +360) and both anchor piers (+/-553.5),
    with centered K-diamonds directly over mid-channel X=-240m, X=0m, and X=+240m!
    """
    spans = [
        (-ANCHOR_PIN_X, -360.0, 4),   # 48.38m major K-bays (sub-verticals every 24.2m)
        (-360.0, -120.0, 5),          # 48.00m major K-bays (sub-verticals every 24.0m)
        (-120.0, 120.0, 5),           # 48.00m major K-bays (sub-verticals every 24.0m)
        (120.0, 360.0, 5),            # 48.00m major K-bays (sub-verticals every 24.0m)
        (360.0, ANCHOR_PIN_X, 4),     # 48.38m major K-bays (sub-verticals every 24.2m)
    ]
    xs = [-ANCHOR_PIN_X]
    for a, b, n in spans:
        for k in range(1, n + 1):
            xs.append(a + (b - a) * (k / n))
    return xs


# ==============================================================================
# Custom Film-Reference Baked PBR Materials (Crisp & Ultra-Lean PNGs ~164 KB!)
# ==============================================================================
def _build_custom_pbr(name, alb, rough, height, metallic, emis=None, emis_strength=0.0, normal_strength=2.2, uv_scale=1.0):
    if name in bpy.data.materials:
        return bpy.data.materials[name]

    mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (250, 0)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    bsdf.inputs["Metallic"].default_value = metallic

    tex_coord = nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-700, 0)
    mapping = nodes.new("ShaderNodeMapping")
    mapping.location = (-500, 0)
    mapping.inputs["Scale"].default_value = (uv_scale, uv_scale, uv_scale)
    links.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])

    alb_img = _array_to_blender_image(f"{name}_alb", alb, "sRGB")
    alb_tex = nodes.new("ShaderNodeTexImage")
    alb_tex.image = alb_img
    alb_tex.location = (-220, 260)
    links.new(mapping.outputs["Vector"], alb_tex.inputs["Vector"])
    links.new(alb_tex.outputs["Color"], bsdf.inputs["Base Color"])

    rgh_img = _array_to_blender_image(f"{name}_rgh", rough, "Non-Color")
    rgh_tex = nodes.new("ShaderNodeTexImage")
    rgh_tex.image = rgh_img
    rgh_tex.location = (-220, 0)
    links.new(mapping.outputs["Vector"], rgh_tex.inputs["Vector"])
    links.new(rgh_tex.outputs["Color"], bsdf.inputs["Roughness"])

    norm_rgba = _height_to_normal_rgba(height, strength=normal_strength)
    nrm_img = _array_to_blender_image(f"{name}_nrm", norm_rgba, "Non-Color")
    nrm_tex = nodes.new("ShaderNodeTexImage")
    nrm_tex.image = nrm_img
    nrm_tex.location = (-220, -280)
    links.new(mapping.outputs["Vector"], nrm_tex.inputs["Vector"])
    nrm_node = nodes.new("ShaderNodeNormalMap")
    nrm_node.location = (40, -260)
    nrm_node.inputs["Strength"].default_value = 0.85
    links.new(nrm_tex.outputs["Color"], nrm_node.inputs["Color"])
    links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])

    if emis is not None and emis_strength > 0.001:
        emi_img = _array_to_blender_image(f"{name}_emi", emis, "sRGB")
        emi_tex = nodes.new("ShaderNodeTexImage")
        emi_tex.image = emi_img
        emi_tex.location = (-220, -540)
        links.new(mapping.outputs["Vector"], emi_tex.inputs["Vector"])
        if "Emission Color" in bsdf.inputs:
            links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = emis_strength
        elif "Emission" in bsdf.inputs:
            links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission"])

    return mat


def _value_noise_2d(u, v, seed, grid=16):
    rng = np.random.default_rng(seed)
    coarse = rng.random((grid, grid), dtype=np.float32)
    gy = (v * grid) % grid
    gx = (u * grid) % grid
    y0 = np.floor(gy).astype(np.int32) % grid
    x0 = np.floor(gx).astype(np.int32) % grid
    y1 = (y0 + 1) % grid
    x1 = (x0 + 1) % grid
    fy = gy - np.floor(gy)
    fx = gx - np.floor(gx)
    return (
        coarse[y0, x0] * (1.0 - fx) * (1.0 - fy)
        + coarse[y0, x1] * fx * (1.0 - fy)
        + coarse[y1, x0] * (1.0 - fx) * fy
        + coarse[y1, x1] * fx * fy
    )


def _quant(arr, steps=32.0):
    return np.round(np.clip(arr, 0.0, 1.0) * steps) / steps


def build_materials():
    S = 256
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    n_s = _value_noise_2d(u, v, 101, 12)

    # 1. Iconic Queensboro Silver-Grey Painted Riveted Structural Steel (256x256)
    pu = (u * 4.0) % 1.0
    pv = (v * 4.0) % 1.0
    seam = ((pu < 0.025) | (pv < 0.025)).astype(np.float32)
    r_u = ((u * 32.0) % 1.0) - 0.5
    r_v = ((v * 32.0) % 1.0) - 0.5
    r_dist = np.sqrt(r_u * r_u + r_v * r_v)
    in_border = (
        ((pu > 0.05) & (pu < 0.14))
        | ((pu > 0.86) & (pu < 0.95))
        | ((pv > 0.05) & (pv < 0.14))
        | ((pv > 0.86) & (pv < 0.95))
    )
    rivet = (in_border & (r_dist < 0.24)).astype(np.float32) * np.clip(1.0 - r_dist / 0.24, 0.0, 1.0)

    base_sil = (0.66, 0.70, 0.74)
    alb_sil = np.ones((S, S, 4), dtype=np.float32)
    shade_sil = _quant(0.90 + 0.12 * n_s - 0.24 * seam + 0.10 * rivet, 40.0)
    for c in range(3):
        alb_sil[..., c] = np.clip(base_sil[c] * shade_sil, 0.0, 1.0)
    rgh_sil = np.ones((S, S, 4), dtype=np.float32)
    rgh_sil[..., :3] = _quant(0.34 + 0.16 * seam - 0.08 * rivet + (n_s - 0.5) * 0.08, 24.0)[..., None]
    h_sil = _quant(0.50 * (1.0 - seam) + 0.44 * rivet, 32.0)
    mat_silver_steel = _build_custom_pbr(
        "QB_SilverSteel_Main", alb_sil, rgh_sil, h_sil, metallic=0.72, normal_strength=2.6
    )

    # 2. Dark Gunmetal Riveted Steel (gussets, bearings, floor beams, under-deck soffits, bracing)
    base_dk = (0.29, 0.32, 0.37)
    alb_dk = np.ones((S, S, 4), dtype=np.float32)
    shade_dk = _quant(0.86 + 0.16 * n_s - 0.25 * seam + 0.15 * rivet, 36.0)
    for c in range(3):
        alb_dk[..., c] = np.clip(base_dk[c] * shade_dk, 0.0, 1.0)
    rgh_dk = np.ones((S, S, 4), dtype=np.float32)
    rgh_dk[..., :3] = _quant(0.40 + 0.14 * seam - 0.10 * rivet + (n_s - 0.5) * 0.08, 24.0)[..., None]
    h_dk = _quant(0.48 * (1.0 - seam) + 0.46 * rivet, 32.0)
    mat_dark_steel = _build_custom_pbr(
        "QB_DarkSteel_Details", alb_dk, rgh_dk, h_dk, metallic=0.78, normal_strength=2.8
    )

    # 3. Ornamental Burnished Silver-Pewter Cast Iron (Gothic Spire Finials & Beaux-Arts Crests)
    flute = 0.5 + 0.5 * np.sin(u * 32.0 * math.pi)
    band = ((v * 8.0) % 1.0 < 0.06).astype(np.float32)
    base_orn = (0.58, 0.62, 0.66)
    alb_orn = np.ones((S, S, 4), dtype=np.float32)
    shade_orn = _quant(0.86 + 0.18 * flute - 0.22 * band, 32.0)
    for c in range(3):
        alb_orn[..., c] = np.clip(base_orn[c] * shade_orn, 0.0, 1.0)
    rgh_orn = np.ones((S, S, 4), dtype=np.float32)
    rgh_orn[..., :3] = _quant(0.26 + 0.14 * band + 0.06 * (1.0 - flute), 20.0)[..., None]
    h_orn = _quant(0.55 * flute * (1.0 - band), 24.0)
    mat_ornament_metal = _build_custom_pbr(
        "QB_GothicSpire_Steel", alb_orn, rgh_orn, h_orn, metallic=0.84, normal_strength=2.2
    )

    # 4. Monumental NYC Ashlar Granite Masonry (256x256)
    n_g = _value_noise_2d(u, v, 303, 12)
    row = np.floor(v * 10.0)
    cu = (u * 5.0 + 0.5 * (row % 2)) % 1.0
    cv = (v * 10.0) % 1.0
    mortar = ((cu < 0.04) | (cv < 0.055)).astype(np.float32)
    b_id = (np.floor(u * 5.0 + 0.5 * (row % 2)) * 17 + row * 43).astype(np.int32)
    b_var = 0.88 + 0.20 * (((b_id * 1103515245) & 0xFF) / 255.0)
    base_gr = (0.56, 0.53, 0.48)
    alb_gr = np.ones((S, S, 4), dtype=np.float32)
    shade_gr = _quant(b_var * (0.92 + 0.14 * n_g) * (1.0 - mortar) + 0.52 * mortar, 36.0)
    for c in range(3):
        alb_gr[..., c] = np.clip(base_gr[c] * shade_gr, 0.0, 1.0)
    rgh_gr = np.ones((S, S, 4), dtype=np.float32)
    rgh_gr[..., :3] = _quant(0.76 + 0.16 * mortar + (n_g - 0.5) * 0.08, 20.0)[..., None]
    h_gr = _quant((1.0 - mortar) * (0.72 + 0.18 * n_g), 28.0)
    mat_granite = _build_custom_pbr(
        "QB_Ashlar_Granite", alb_gr, rgh_gr, h_gr, metallic=0.04, normal_strength=2.5
    )

    # 5. Double-Deck Asphalt Roadway with Double-Yellow Centerlines & Dashed White Lanes (256x256)
    n_a = _value_noise_2d(u, v, 205, 16)
    alb_rd = np.ones((S, S, 4), dtype=np.float32)
    wear = (
        np.exp(-((v - 0.16) / 0.07) ** 2)
        + np.exp(-((v - 0.36) / 0.07) ** 2)
        + np.exp(-((v - 0.64) / 0.07) ** 2)
        + np.exp(-((v - 0.84) / 0.07) ** 2)
    )
    asph_luma = _quant(0.165 + 0.04 * n_a - 0.025 * wear, 28.0)
    alb_rd[..., 0] = asph_luma * 1.00
    alb_rd[..., 1] = asph_luma * 1.02
    alb_rd[..., 2] = asph_luma * 1.07

    yellow_mask = ((np.abs(v - 0.486) < 0.008) | (np.abs(v - 0.514) < 0.008)).astype(np.float32)
    edge_white = ((np.abs(v - 0.045) < 0.008) | (np.abs(v - 0.955) < 0.008)).astype(np.float32)
    dash_on = (((u * 4.0) % 1.0) < 0.42).astype(np.float32)
    dash_white = (((np.abs(v - 0.265) < 0.007) | (np.abs(v - 0.735) < 0.007)).astype(np.float32)) * dash_on
    white_mask = np.maximum(edge_white, dash_white)
    exp_joint = (u < 0.014).astype(np.float32)

    alb_rd[..., 0] = alb_rd[..., 0] * (1 - yellow_mask) * (1 - white_mask) + 0.92 * yellow_mask + 0.86 * white_mask
    alb_rd[..., 1] = alb_rd[..., 1] * (1 - yellow_mask) * (1 - white_mask) + 0.72 * yellow_mask + 0.86 * white_mask
    alb_rd[..., 2] = alb_rd[..., 2] * (1 - yellow_mask) * (1 - white_mask) + 0.14 * yellow_mask + 0.84 * white_mask
    alb_rd[..., :3] *= (1.0 - 0.35 * exp_joint)[..., None]

    rgh_rd = np.ones((S, S, 4), dtype=np.float32)
    rgh_rd[..., :3] = _quant(0.82 - 0.12 * wear - 0.18 * np.maximum(yellow_mask, white_mask), 20.0)[..., None]
    h_rd = _quant(0.55 * (1.0 - exp_joint) + 0.18 * n_a, 24.0)
    mat_asphalt = _build_custom_pbr(
        "QB_Asphalt_Roadway", alb_rd, rgh_rd, h_rd, metallic=0.04, normal_strength=1.8
    )

    # 6. Concrete Curbs, Walkways, Medians & Stone Coping (128x128)
    S_c = 128
    yy_c, xx_c = np.mgrid[0:S_c, 0:S_c].astype(np.float32)
    uc, vc = xx_c / S_c, yy_c / S_c
    n_c = _value_noise_2d(uc, vc, 404, 10)
    joint_c = (((vc * 8.0) % 1.0 < 0.04) | ((uc * 4.0) % 1.0 < 0.03)).astype(np.float32)
    alb_c = np.ones((S_c, S_c, 4), dtype=np.float32)
    shade_c = _quant(0.90 + 0.12 * n_c - 0.22 * joint_c, 28.0)
    for idx_c, base_v in enumerate((0.64, 0.62, 0.58)):
        alb_c[..., idx_c] = np.clip(base_v * shade_c, 0.0, 1.0)
    rgh_c = np.ones((S_c, S_c, 4), dtype=np.float32)
    rgh_c[..., :3] = _quant(0.78 + 0.14 * joint_c, 16.0)[..., None]
    h_c = _quant((1.0 - joint_c) * 0.72 + 0.14 * n_c, 20.0)
    mat_concrete = _build_custom_pbr(
        "QB_Concrete_Curbs", alb_c, rgh_c, h_c, metallic=0.02, normal_strength=2.0
    )

    # 7. Warm Amber-Golden Bridge Lights & Fenestrated Spire Lantern Glow (64x64)
    S_g = 64
    alb_g = np.ones((S_g, S_g, 4), dtype=np.float32)
    alb_g[..., 0], alb_g[..., 1], alb_g[..., 2] = 0.98, 0.82, 0.48
    rgh_g = np.full((S_g, S_g, 4), 0.24, dtype=np.float32)
    rgh_g[..., 3] = 1.0
    h_g = np.full((S_g, S_g), 0.5, dtype=np.float32)
    emi_g = alb_g.copy()
    mat_warm_glow = _build_custom_pbr(
        "QB_BridgeLantern_Glow", alb_g, rgh_g, h_g, metallic=0.10, emis=emi_g, emis_strength=2.4, normal_strength=0.5
    )

    # 8. Red FAA Aviation Obstruction Beacon (32x32, auto-pulsed by LandmarkManager!)
    S_b = 32
    alb_b = np.ones((S_b, S_b, 4), dtype=np.float32)
    alb_b[..., 0], alb_b[..., 1], alb_b[..., 2] = 0.96, 0.10, 0.06
    rgh_b = np.full((S_b, S_b, 4), 0.18, dtype=np.float32)
    rgh_b[..., 3] = 1.0
    h_b = np.full((S_b, S_b), 0.5, dtype=np.float32)
    emi_b = alb_b.copy()
    mat_beacon_red = _build_custom_pbr(
        "QB_Aviation_Beacon_Red", alb_b, rgh_b, h_b, metallic=0.08, emis=emi_b, emis_strength=4.2, normal_strength=0.5
    )

    return {
        "silver": mat_silver_steel,
        "dark": mat_dark_steel,
        "ornament": mat_ornament_metal,
        "granite": mat_granite,
        "asphalt": mat_asphalt,
        "concrete": mat_concrete,
        "glow": mat_warm_glow,
        "beacon": mat_beacon_red,
    }


# ==============================================================================
# Ultra-Lean High-Detail Structural BMesh Primitives (Batched per Material)
# ==============================================================================
def bm_add_box(bm, size, center, cap_bottom=True, cap_top=True, cap_x=True, cap_y=True):
    sx, sy, sz = size
    if sx <= 1e-4 or sy <= 1e-4 or sz <= 1e-4:
        return
    cx, cy, cz = center
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    v0 = bm.verts.new((cx - hx, cy - hy, cz - hz))
    v1 = bm.verts.new((cx + hx, cy - hy, cz - hz))
    v2 = bm.verts.new((cx + hx, cy + hy, cz - hz))
    v3 = bm.verts.new((cx - hx, cy + hy, cz - hz))
    v4 = bm.verts.new((cx - hx, cy - hy, cz + hz))
    v5 = bm.verts.new((cx + hx, cy - hy, cz + hz))
    v6 = bm.verts.new((cx + hx, cy + hy, cz + hz))
    v7 = bm.verts.new((cx - hx, cy + hy, cz + hz))
    if cap_bottom:
        bm.faces.new([v3, v2, v1, v0])
    if cap_top:
        bm.faces.new([v4, v5, v6, v7])
    if cap_y:
        bm.faces.new([v0, v1, v5, v4])
        bm.faces.new([v2, v3, v7, v6])
    if cap_x:
        bm.faces.new([v1, v2, v6, v5])
        bm.faces.new([v3, v0, v4, v7])


def bm_add_strut(bm, p0, p1, w_side, h_depth, cap_ends=False, up_hint=Vector((0, 0, 1))):
    v0 = Vector(p0)
    v1 = Vector(p1)
    d = v1 - v0
    length = d.length
    if length < 1e-3:
        return
    axis = d / length
    up = up_hint
    if abs(axis.dot(up)) > 0.95:
        up = Vector((0.0, 1.0, 0.0))
        if abs(axis.dot(up)) > 0.95:
            up = Vector((1.0, 0.0, 0.0))
    side = axis.cross(up).normalized()
    perp = side.cross(axis).normalized()

    hs = side * (w_side * 0.5)
    hp = perp * (h_depth * 0.5)

    r0 = [
        bm.verts.new(v0 - hs - hp),
        bm.verts.new(v0 + hs - hp),
        bm.verts.new(v0 + hs + hp),
        bm.verts.new(v0 - hs + hp),
    ]
    r1 = [
        bm.verts.new(v1 - hs - hp),
        bm.verts.new(v1 + hs - hp),
        bm.verts.new(v1 + hs + hp),
        bm.verts.new(v1 - hs + hp),
    ]
    for i in range(4):
        ni = (i + 1) % 4
        bm.faces.new([r0[i], r0[ni], r1[ni], r1[i]])
    if cap_ends:
        bm.faces.new([r0[3], r0[2], r0[1], r0[0]])
        bm.faces.new([r1[0], r1[1], r1[2], r1[3]])


def bm_add_outward_pilaster(bm, p_bot, p_top, radial_dir, width, depth):
    """3-sided outward-projecting vertical Gothic pilaster rib (omits buried back & end caps!)."""
    vb = Vector(p_bot)
    vt = Vector(p_top)
    rad = Vector((radial_dir[0], radial_dir[1], 0.0)).normalized()
    tan = Vector((-rad.y, rad.x, 0.0))
    hw = tan * (width * 0.5)
    hd = rad * depth

    b = [bm.verts.new(vb - hw), bm.verts.new(vb - hw + hd), bm.verts.new(vb + hw + hd), bm.verts.new(vb + hw)]
    t = [bm.verts.new(vt - hw), bm.verts.new(vt - hw + hd), bm.verts.new(vt + hw + hd), bm.verts.new(vt + hw)]
    for i in range(3):
        bm.faces.new([b[i], b[i + 1], t[i + 1], t[i]])


def bm_add_tapered_spike(bm, p0, p1, r_base):
    """Razor-sharp 4-sided Gothic crocket / fleur-de-lis tapered spike pyramid from base p0 to tip p1."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    d = v1 - v0
    if d.length < 1e-3:
        return
    axis = d.normalized()
    up = Vector((0.0, 0.0, 1.0)) if abs(axis.z) < 0.95 else Vector((1.0, 0.0, 0.0))
    side = axis.cross(up).normalized() * r_base
    perp = side.cross(axis).normalized() * r_base
    b = [
        bm.verts.new(v0 - side - perp),
        bm.verts.new(v0 + side - perp),
        bm.verts.new(v0 + side + perp),
        bm.verts.new(v0 - side + perp),
    ]
    tip = bm.verts.new(v1)
    for i in range(4):
        ni = (i + 1) % 4
        bm.faces.new([b[i], b[ni], tip])


def bm_add_domed_boss_axis(bm, center, axis_dir, radius, half_depth, segments=24):
    """
    Smooth 24-segment domed cast-iron rosette medallion / saddle pin-cap boss facing both
    +/- axis_dir directions. Uses smooth dome apexes (zero sharp rim-split bloat!).
    """
    segs = max(24, segments)
    c = Vector(center)
    ax = Vector(axis_dir).normalized()
    up = Vector((0.0, 0.0, 1.0)) if abs(ax.z) < 0.95 else Vector((1.0, 0.0, 0.0))
    side = ax.cross(up).normalized()
    perp = side.cross(ax).normalized()

    r0 = []
    r1 = []
    for s in range(segs):
        ang = (2.0 * math.pi * s) / segs
        off = (side * math.cos(ang) + perp * math.sin(ang)) * radius
        r0.append(bm.verts.new(c - ax * half_depth + off))
        r1.append(bm.verts.new(c + ax * half_depth + off))
    a0 = bm.verts.new(c - ax * (half_depth + radius * 0.24))
    a1 = bm.verts.new(c + ax * (half_depth + radius * 0.24))

    for s in range(segs):
        sn = (s + 1) % segs
        f_mid = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
        f_mid.smooth = True
        f_b = bm.faces.new([r0[sn], r0[s], a0])
        f_b.smooth = True
        f_t = bm.faces.new([r1[s], r1[sn], a1])
        f_t.smooth = True


def bm_add_swept_girder_xz(bm, pts_xz, y_center, profile_yz, smooth=False, cap_ends=False):
    n = len(pts_xz)
    rings = []
    for i, (px, pz) in enumerate(pts_xz):
        if i == 0:
            tx, tz = pts_xz[1][0] - px, pts_xz[1][1] - pz
        elif i == n - 1:
            tx, tz = px - pts_xz[-2][0], pz - pts_xz[-2][1]
        else:
            tx, tz = pts_xz[i + 1][0] - pts_xz[i - 1][0], pts_xz[i + 1][1] - pts_xz[i - 1][1]
        tlen = math.hypot(tx, tz) + 1e-8
        nx, nz = -tz / tlen, tx / tlen
        if nz < 0:
            nx, nz = -nx, -nz
        ring = [(px + nx * dz, y_center + dy, pz + nz * dz) for dy, dz in profile_yz]
        rings.append(ring)
    bm_add_loft(bm, rings, cap_start=cap_ends, cap_end=cap_ends, smooth=smooth)


def bm_add_swept_arch_yz(bm, pts_yz, x_center, profile_xz, smooth=True, cap_ends=False):
    n = len(pts_yz)
    rings = []
    for i, (py, pz) in enumerate(pts_yz):
        if i == 0:
            ty, tz = pts_yz[1][0] - py, pts_yz[1][1] - pz
        elif i == n - 1:
            ty, tz = py - pts_yz[-2][0], pz - pts_yz[-2][1]
        else:
            ty, tz = pts_yz[i + 1][0] - pts_yz[i - 1][0], pts_yz[i + 1][1] - pts_yz[i - 1][1]
        tlen = math.hypot(ty, tz) + 1e-8
        ny, nz = -tz / tlen, ty / tlen
        if nz < 0:
            ny, nz = -ny, -nz
        ring = [(x_center + dx, py + ny * dn, pz + nz * dn) for dx, dn in profile_xz]
        rings.append(ring)
    bm_add_loft(bm, rings, cap_start=cap_ends, cap_end=cap_ends, smooth=smooth)


def bm_add_gusset_diamond(bm, center, rx, rz, half_thick_y, cheeks_only=True):
    """Crisp 4-sided diamond riveted gusset cheek plates wrapping both Y-sides of a truss joint."""
    cx, cy, cz = center
    pts = [(cx, cz - rz), (cx + rx, cz), (cx, cz + rz), (cx - rx, cz)]
    y0, y1 = cy - half_thick_y, cy + half_thick_y
    vb = [bm.verts.new((px, y0, pz)) for px, pz in pts]
    vf = [bm.verts.new((px, y1, pz)) for px, pz in pts]
    bm.faces.new(vb)
    bm.faces.new(list(reversed(vf)))
    if not cheeks_only:
        for i in range(4):
            ni = (i + 1) % 4
            bm.faces.new([vb[i], vf[i], vf[ni], vb[ni]])


def bm_add_loft(bm, rings, cap_start=True, cap_end=True, smooth=True):
    bm_rings = [[bm.verts.new(Vector(p)) for p in ring] for ring in rings]
    n_seg = len(bm_rings[0])
    for r in range(len(bm_rings) - 1):
        r0 = bm_rings[r]
        r1 = bm_rings[r + 1]
        for s in range(n_seg):
            sn = (s + 1) % n_seg
            f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.smooth = smooth
    if cap_start:
        f = bm.faces.new(list(reversed(bm_rings[0])))
        f.smooth = False
    if cap_end:
        f = bm.faces.new(bm_rings[-1])
        f.smooth = False


def bm_add_revolved_profile(bm, cx, cy, z_r_pairs, segments=24, smooth=True, cap_bottom=False, cap_top=True):
    rings = []
    for z, r in z_r_pairs:
        ring = []
        for s in range(segments):
            ang = (2.0 * math.pi * s) / segments
            ring.append((cx + r * math.cos(ang), cy + r * math.sin(ang), z))
        rings.append(ring)
    bm_add_loft(bm, rings, cap_start=cap_bottom, cap_end=cap_top, smooth=smooth)


def bm_add_extruded_poly_z(bm, pts_2d, z0, z1, cap_bottom=True, cap_top=True, smooth=False):
    vb = [bm.verts.new((px, py, z0)) for px, py in pts_2d]
    vt = [bm.verts.new((px, py, z1)) for px, py in pts_2d]
    n = len(pts_2d)
    for i in range(n):
        ni = (i + 1) % n
        f = bm.faces.new([vb[i], vb[ni], vt[ni], vt[i]])
        f.smooth = smooth
    if cap_bottom:
        f = bm.faces.new(list(reversed(vb)))
        f.smooth = False
    if cap_top:
        f = bm.faces.new(vt)
        f.smooth = False


def bm_add_tapered_poly_z(bm, pts_bot, pts_top, z0, z1, cap_bottom=True, cap_top=True, smooth=False):
    vb = [bm.verts.new((px, py, z0)) for px, py in pts_bot]
    vt = [bm.verts.new((px, py, z1)) for px, py in pts_top]
    n = len(pts_bot)
    for i in range(n):
        ni = (i + 1) % n
        f = bm.faces.new([vb[i], vb[ni], vt[ni], vt[i]])
        f.smooth = smooth
    if cap_bottom:
        f = bm.faces.new(list(reversed(vb)))
        f.smooth = False
    if cap_top:
        f = bm.faces.new(vt)
        f.smooth = False


def bm_add_arch_wall_x(bm, x_center, thickness_x, y_span_half, z_spring, z_top, arch_r, segments=24):
    """Monumental masonry spandrel wall pierced by a smooth >=24-segment semicircular Romanesque arch."""
    segs = max(24, segments)
    x0 = x_center - thickness_x * 0.5
    x1 = x_center + thickness_x * 0.5
    arch_pts = []
    for k in range(segs + 1):
        th = math.pi * (1.0 - k / segs)
        arch_pts.append((arch_r * math.cos(th), z_spring + arch_r * math.sin(th)))

    row_arch_w = [bm.verts.new((x0, py, pz)) for py, pz in arch_pts]
    row_arch_e = [bm.verts.new((x1, py, pz)) for py, pz in arch_pts]
    row_top_w = [bm.verts.new((x0, py, z_top)) for py, _ in arch_pts]
    row_top_e = [bm.verts.new((x1, py, z_top)) for py, _ in arch_pts]

    for k in range(segs):
        bm.faces.new([row_arch_w[k], row_arch_w[k + 1], row_top_w[k + 1], row_top_w[k]])
        bm.faces.new([row_arch_e[k + 1], row_arch_e[k], row_top_e[k], row_top_e[k + 1]])
        fi = bm.faces.new([row_arch_w[k], row_arch_e[k], row_arch_e[k + 1], row_arch_w[k + 1]])
        fi.smooth = True

    ring_thick = 0.42
    ring_w = 0.72
    for side_x, x_in, x_out in ((-1, x0, x0 - ring_thick), (1, x1, x1 + ring_thick)):
        ri_out, ro_in, ro_out = [], [], []
        for k in range(segs + 1):
            th = math.pi * (1.0 - k / segs)
            cy_i, cz_i = arch_r * math.cos(th), z_spring + arch_r * math.sin(th)
            cy_o, cz_o = (arch_r + ring_w) * math.cos(th), z_spring + (arch_r + ring_w) * math.sin(th)
            ri_out.append(bm.verts.new((x_out, cy_i, cz_i)))
            ro_in.append(bm.verts.new((x_in, cy_o, cz_o)))
            ro_out.append(bm.verts.new((x_out, cy_o, cz_o)))
        for k in range(segs):
            if side_x < 0:
                f0 = bm.faces.new([ri_out[k], ri_out[k + 1], ro_out[k + 1], ro_out[k]])
                f2 = bm.faces.new([ro_out[k], ro_in[k], ro_in[k + 1], ro_out[k + 1]])
            else:
                f0 = bm.faces.new([ri_out[k + 1], ri_out[k], ro_out[k], ro_out[k + 1]])
                f2 = bm.faces.new([ro_in[k], ro_out[k], ro_out[k + 1], ro_in[k + 1]])
            f0.smooth = True
            f2.smooth = True

    bm_add_box(bm, (thickness_x + 1.15, 1.35, 1.95), (x_center, 0.0, z_spring + arch_r + 0.45))


# ==============================================================================
# Component 1: Four Monumental Rusticated Granite Arched River Piers
# ==============================================================================
def build_granite_river_piers(bms):
    bm_gran = bms["granite"]
    bm_dark = bms["dark"]
    bm_conc = bms["concrete"]

    for tx in TOWER_XS:
        def cutwater_oct(hx, hy_body, hy_tip):
            return [
                (tx - hx, -hy_body),
                (tx - hx * 0.42, -hy_tip),
                (tx + hx * 0.42, -hy_tip),
                (tx + hx, -hy_body),
                (tx + hx, hy_body),
                (tx + hx * 0.42, hy_tip),
                (tx - hx * 0.42, hy_tip),
                (tx - hx, hy_body),
            ]

        bm_add_extruded_poly_z(bm_gran, cutwater_oct(7.6, 12.6, 14.95), 0.0, 3.2, cap_bottom=True, cap_top=True)
        bm_add_extruded_poly_z(bm_dark, cutwater_oct(7.85, 12.75, 15.0), 0.45, 1.85, cap_bottom=False, cap_top=True)
        bm_add_tapered_poly_z(
            bm_gran,
            cutwater_oct(7.2, 12.2, 14.5),
            cutwater_oct(6.4, 11.8, 13.9),
            3.2, 7.2, cap_bottom=False, cap_top=True,
        )
        bm_add_extruded_poly_z(bm_conc, cutwater_oct(6.65, 12.0, 14.1), 7.2, 8.1, cap_bottom=False, cap_top=True)

        # Twin battered granite masonry pier shafts (North & South)
        for side in (-1.0, 1.0):
            yc = side * TRUSS_Y
            bot_pts = [(tx - 6.0, yc - 2.9), (tx + 6.0, yc - 2.9), (tx + 6.0, yc + 2.9), (tx - 6.0, yc + 2.9)]
            top_pts = [(tx - 4.9, yc - 2.45), (tx + 4.9, yc - 2.45), (tx + 4.9, yc + 2.45), (tx - 4.9, yc + 2.45)]
            bm_add_tapered_poly_z(bm_gran, bot_pts, top_pts, 8.1, 31.2, cap_bottom=False, cap_top=False)
            bm_add_box(bm_gran, (5.4, 1.25, 22.0), (tx, side * (TRUSS_Y + 2.75), 19.2), cap_bottom=False)
            bm_add_box(bm_conc, (11.8, 6.2, 0.85), (tx, yc, 15.0), cap_bottom=False)
            bm_add_box(bm_conc, (10.8, 5.7, 0.85), (tx, yc, 24.6), cap_bottom=False)

        # Grand 24-segment Romanesque Masonry Arch bridging twin shafts
        bm_add_arch_wall_x(
            bm_gran, x_center=tx, thickness_x=8.4, y_span_half=9.0,
            z_spring=15.4, z_top=31.2, arch_r=8.5, segments=24
        )

        # Monumental Corbeled Granite Cornice Cap & Bearing Pedestals
        bm_add_box(bm_gran, (10.2, 27.6, 1.1), (tx, 0.0, 31.75), cap_top=False)
        bm_add_box(bm_conc, (11.4, 28.8, 0.95), (tx, 0.0, 32.75))
        bm_add_box(bm_gran, (10.6, 28.0, 0.65), (tx, 0.0, 33.55), cap_bottom=False)

        # Stepped Riveted Gunmetal Steel Bearing Pedestal Shoe
        for side in (-1.0, 1.0):
            yc = side * TRUSS_Y
            bm_add_box(bm_conc, (6.8, 4.8, 0.65), (tx, yc, 34.15), cap_bottom=False)
            bm_add_box(bm_dark, (5.8, 4.0, 1.15), (tx, yc, 35.05), cap_bottom=False)


# ==============================================================================
# Component 2: Monumental Manhattan & Queens Granite Anchor Piers (X = +/-560.0m)
# ==============================================================================
def build_granite_anchor_piers(bms):
    bm_gran = bms["granite"]
    bm_conc = bms["concrete"]
    bm_dark = bms["dark"]
    bm_orn = bms["ornament"]

    for end_sign in (-1.0, 1.0):
        x_mid = end_sign * 553.5
        bm_add_box(bm_gran, (13.0, 29.8, 3.5), (x_mid, 0.0, 1.75))
        bm_add_box(bm_conc, (12.6, 29.2, 1.2), (x_mid, 0.0, 4.10), cap_bottom=False)

        for side in (-1.0, 1.0):
            yc = side * 11.4
            bm_add_box(bm_gran, (12.2, 6.8, 30.2), (x_mid, yc, 19.8), cap_bottom=False, cap_top=False)
            bm_add_box(bm_conc, (12.7, 7.2, 0.85), (x_mid, yc, 14.5), cap_bottom=False)
            bm_add_box(bm_conc, (12.7, 7.2, 0.85), (x_mid, yc, 25.5), cap_bottom=False)

        bm_add_arch_wall_x(
            bm_gran, x_center=x_mid, thickness_x=11.4, y_span_half=8.4,
            z_spring=15.0, z_top=35.0, arch_r=7.8, segments=24
        )
        bm_add_box(bm_conc, (13.0, 29.6, 1.15), (x_mid, 0.0, 35.0))

        for side in (-1.0, 1.0):
            yc = side * TRUSS_Y
            bot_p = [(x_mid - 5.2, yc - 2.6), (x_mid + 5.2, yc - 2.6), (x_mid + 5.2, yc + 2.6), (x_mid - 5.2, yc + 2.6)]
            top_p = [(x_mid - 4.2, yc - 2.2), (x_mid + 4.2, yc - 2.2), (x_mid + 4.2, yc + 2.2), (x_mid - 4.2, yc + 2.2)]
            bm_add_tapered_poly_z(bm_gran, bot_p, top_p, 35.5, 55.2, cap_bottom=False, cap_top=False)
            bm_add_box(bm_conc, (9.4, 5.2, 1.0), (x_mid, yc, 55.7))
            bm_add_box(bm_gran, (8.2, 4.4, 1.2), (x_mid, yc, 56.8), cap_bottom=False)
            bm_add_box(bm_dark, (3.4, 3.0, 2.5), (x_mid, yc, 56.2))
            bm_add_revolved_profile(
                bm_orn, x_mid, yc,
                [(57.4, 1.35), (59.2, 1.12), (62.4, 0.002)],
                segments=24, smooth=True, cap_bottom=False, cap_top=False
            )


# ==============================================================================
# Component 3: FOUR Iconic 107.0m Silver-Grey Steel Cantilever Towers +
#              EIGHT Unmistakable Spiked Gothic / Beaux-Arts Spire Finials
# ==============================================================================
def build_spiked_gothic_finial(bms, tx, yc):
    """
    Henry Hornbostel ornate spiked Gothic / Beaux-Arts decorative spire finial
    crowning a tower leg from Z = 88.50m to exact Z = 107.000m.
    """
    bm_sil = bms["silver"]
    bm_dark = bms["dark"]
    bm_orn = bms["ornament"]
    bm_glow = bms["glow"]
    bm_bcn = bms["beacon"]

    # 3A. Cantilevered Stepped Gothic Cornice & Diagonal Corbel Brackets (Z = 88.5 .. 91.2m)
    bm_add_box(bm_sil, (4.3, 3.6, 0.95), (tx, yc, 88.95), cap_bottom=False, cap_top=False)
    bm_add_box(bm_orn, (5.15, 4.35, 0.85), (tx, yc, 89.85))
    bm_add_box(bm_sil, (4.5, 3.8, 0.85), (tx, yc, 90.75), cap_bottom=False)

    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_add_strut(
                bm_dark,
                (tx + sx * 1.45, yc + sy * 1.20, 86.6),
                (tx + sx * 2.35, yc + sy * 1.95, 90.15),
                0.30, 0.34,
            )

    # 3B. FOUR Crisp Gothic Corner Turret Mini-Spires (Z = 90.6 .. 96.85m)
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            px = tx + sx * 2.02
            py = yc + sy * 1.70
            bm_add_box(bm_orn, (0.74, 0.74, 1.75), (px, py, 91.50), cap_bottom=False, cap_top=False)
            bm_add_tapered_spike(bm_orn, (px, py, 92.35), (px, py, 96.85), 0.44)

    # 3C. Fenestrated Open-Work Ribbed Gothic Belfry Lantern Drum (Z = 91.2 .. 97.0m)
    bm_add_revolved_profile(
        bm_dark, tx, yc, [(91.2, 1.30), (96.8, 1.12)],
        segments=24, smooth=True, cap_bottom=False, cap_top=False
    )
    bm_add_revolved_profile(
        bm_glow, tx, yc, [(92.0, 1.34), (95.7, 1.19)],
        segments=24, smooth=True, cap_bottom=False, cap_top=False
    )
    # Central horizontal Gothic tracery transom ring dividing the glowing belfry window
    bm_add_revolved_profile(
        bm_dark, tx, yc, [(93.80, 1.38), (94.15, 1.37)],
        segments=24, smooth=True, cap_bottom=False, cap_top=False
    )
    # 8 outward-projecting 3-sided Gothic buttress pilasters + 8 razor-sharp radiating crocket spikes
    for k in range(8):
        ang = (2.0 * math.pi * k) / 8.0
        ca, sa = math.cos(ang), math.sin(ang)
        bm_add_outward_pilaster(
            bm_orn,
            (tx + ca * 1.32, yc + sa * 1.32, 91.15),
            (tx + ca * 1.15, yc + sa * 1.15, 97.00),
            (ca, sa),
            width=0.30,
            depth=0.34,
        )
        bm_add_tapered_spike(
            bm_orn,
            (tx + ca * 1.28, yc + sa * 1.28, 96.45),
            (tx + ca * 2.15, yc + sa * 2.15, 98.55),
            0.16,
        )

    # 3D. Sculpted 24-Segment Fluted Ogee Cupola Dome & Crown Collar (Z = 96.65 .. 100.75m)
    bm_add_revolved_profile(
        bm_sil, tx, yc,
        [
            (96.65, 1.66),
            (97.35, 1.34),
            (98.75, 0.96),
            (100.38, 0.76),
            (100.75, 0.48),
        ],
        segments=24, smooth=True, cap_bottom=True, cap_top=False
    )
    # 4 cardinal sweeping cupola ribs + 4 bold angled Gothic crown spikes (alternating 45-deg rhythm!)
    for k in range(4):
        ang_c = (2.0 * math.pi * k) / 4.0
        cc, sc = math.cos(ang_c), math.sin(ang_c)
        bm_add_outward_pilaster(
            bm_orn,
            (tx + cc * 1.26, yc + sc * 1.26, 97.38),
            (tx + cc * 0.56, yc + sc * 0.56, 100.30),
            (cc, sc),
            width=0.18,
            depth=0.20,
        )
        bm_add_tapered_spike(
            bm_orn,
            (tx + cc * 0.56, yc + sc * 0.56, 100.32),
            (tx + cc * 1.42, yc + sc * 1.42, 101.95),
            0.15,
        )

    # 3E. Iconic 24-Segment Spiked Tapered Gothic Spire Needle, Orb & FAA Beacon (Z = 100.7 .. 107.000m)
    bm_add_revolved_profile(
        bm_orn, tx, yc,
        [
            (100.72, 0.48),
            (102.35, 0.38),
            (105.05, 0.14),
            (105.40, 0.32),  # Sculpted finial orb equator
            (105.75, 0.12),
            (TOWER_HEIGHT, 0.002),  # Exact Z = 107.000m razor spire tip!
        ],
        segments=24, smooth=True, cap_bottom=False, cap_top=False
    )
    # 4 razor-sharp protruding Gothic crocket spikes at mid-spire (45-deg offset to crown spikes!)
    for k in range(4):
        ang = math.radians(45.0 + 90.0 * k)
        ca, sa = math.cos(ang), math.sin(ang)
        bm_add_tapered_spike(bm_orn, (tx + ca * 0.30, yc + sa * 0.30, 102.25), (tx + ca * 1.15, yc + sa * 1.15, 103.35), 0.13)

    # Ruby-red FAA aviation obstruction beacon glass dome collar (Z = 105.98 .. 106.46m)
    bm_add_revolved_profile(
        bm_bcn, tx, yc,
        [(105.98, 0.08), (106.22, 0.25), (106.46, 0.002)],
        segments=24, smooth=True, cap_bottom=False, cap_top=False
    )


def build_steel_arch_portal(bm_sil, bm_dark, bm_orn, tx, y_half, z_bot_edge, z_arch_crown, z_top, x_thick=2.2, has_medallion=True):
    """
    Seamless lofted 24-segment Beaux-Arts open-lattice curved steel portal arch
    spanning Y in [-y_half, +y_half] between the North and South cantilever tower legs.
    """
    segs = 24
    arch_pts = []
    for k in range(segs + 1):
        u = -1.0 + 2.0 * (k / segs)
        py = u * y_half
        arch_lift = math.sqrt(max(0.0, 1.0 - 0.92 * u * u))
        norm = (arch_lift - math.sqrt(0.08)) / (1.0 - math.sqrt(0.08))
        pz = z_bot_edge + (z_arch_crown - z_bot_edge) * norm
        arch_pts.append((py, pz))

    bm_add_box(bm_sil, (x_thick, y_half * 2.0, 0.95), (tx, 0.0, z_top), cap_y=False)
    bm_add_box(bm_dark, (x_thick + 0.55, y_half * 2.0, 0.26), (tx, 0.0, z_top + 0.56), cap_y=False, cap_bottom=False)

    rib_prof = [(-x_thick * 0.50, -0.44), (x_thick * 0.50, -0.44), (x_thick * 0.50, 0.36), (-x_thick * 0.50, 0.36)]
    bm_add_swept_arch_yz(bm_sil, arch_pts, tx, rib_prof, smooth=True, cap_ends=False)

    step = 6
    for k in range(0, segs + 1, step):
        py, pz = arch_pts[k]
        if k not in (0, segs) and z_top - pz > 0.6:
            bm_add_strut(bm_sil, (tx, py, pz + 0.15), (tx, py, z_top - 0.15), x_thick * 0.72, 0.44)
        if k < segs:
            py2, pz2 = arch_pts[min(segs, k + step)]
            if k < segs // 2:
                bm_add_strut(bm_dark, (tx, py, pz + 0.2), (tx, py2, z_top - 0.2), x_thick * 0.60, 0.36)
            else:
                bm_add_strut(bm_dark, (tx, py, z_top - 0.2), (tx, py2, pz2 + 0.2), x_thick * 0.60, 0.36)

    # Sleek domed Beaux-Arts cast-iron rosette medallion flush with portal face!
    mid_z = 0.5 * (z_arch_crown + z_top)
    if has_medallion and z_top - z_arch_crown > 2.0:
        bm_add_domed_boss_axis(
            bm_orn,
            center=(tx, 0.0, mid_z),
            axis_dir=(1.0, 0.0, 0.0),
            radius=min(1.15, (z_top - z_arch_crown) * 0.34),
            half_depth=x_thick * 0.44,
            segments=24,
        )


def build_horizontal_sway_portal(bm_sil, bm_dark, tx, y_half, z_bot, z_top, x_thick=2.0):
    """Authentic riveted mid-tower horizontal X-braced steel sway portal truss."""
    bm_add_box(bm_sil, (x_thick, y_half * 2.0, 0.85), (tx, 0.0, z_top), cap_y=False)
    bm_add_box(bm_sil, (x_thick, y_half * 2.0, 0.85), (tx, 0.0, z_bot), cap_y=False)
    # 3 bold X-braced sway bays across portal width
    ys = [-y_half + (2.0 * y_half * k) / 3.0 for k in range(4)]
    for k in range(1, 3):
        bm_add_strut(bm_sil, (tx, ys[k], z_bot + 0.3), (tx, ys[k], z_top - 0.3), x_thick * 0.68, 0.44)
    for k in range(3):
        bm_add_strut(bm_dark, (tx, ys[k], z_bot + 0.3), (tx, ys[k + 1], z_top - 0.3), x_thick * 0.54, 0.34)
        bm_add_strut(bm_dark, (tx, ys[k], z_top - 0.3), (tx, ys[k + 1], z_bot + 0.3), x_thick * 0.54, 0.34)


def build_cantilever_towers(bms):
    bm_sil = bms["silver"]
    bm_dark = bms["dark"]
    bm_orn = bms["ornament"]

    for tx in TOWER_XS:
        z_levels = [35.2, 52.5, 70.5, Z_CHORD_PEAK]

        def leg_half_dims(z):
            t = max(0.0, min(1.0, (z - 35.2) / (Z_CHORD_PEAK - 35.2)))
            return (2.10 - 0.40 * t, 1.60 - 0.25 * t)

        for side in (-1.0, 1.0):
            yc = side * TRUSS_Y
            hx0, hy0 = leg_half_dims(35.2)
            hx1, hy1 = leg_half_dims(Z_CHORD_PEAK)
            for sx in (-1.0, 1.0):
                for sy in (-1.0, 1.0):
                    bm_add_strut(
                        bm_sil,
                        (tx + sx * hx0, yc + sy * hy0, 35.2),
                        (tx + sx * hx1, yc + sy * hy1, Z_CHORD_PEAK),
                        0.92, 0.92,
                    )

            for i in range(len(z_levels) - 1):
                za, zb = z_levels[i], z_levels[i + 1]
                hxa, hya = leg_half_dims(za)
                hxb, hyb = leg_half_dims(zb)
                c_a = [(tx - hxa, yc - hya, za), (tx + hxa, yc - hya, za), (tx + hxa, yc + hya, za), (tx - hxa, yc + hya, za)]
                c_b = [(tx - hxb, yc - hyb, zb), (tx + hxb, yc - hyb, zb), (tx + hxb, yc + hyb, zb), (tx - hxb, yc + hyb, zb)]
                for f_idx in range(4):
                    nf = (f_idx + 1) % 4
                    # Only emit exposed horizontal batten ring at Z=52.5m (Z=70.5m & Z=88.5m sit inside solid dark collar boxes!)
                    if i == 0:
                        bm_add_strut(bm_sil, c_b[f_idx], c_b[nf], 0.48, 0.62)
                    outer_broad = 0 if side < 0 else 2
                    inner_broad = 2 if side < 0 else 0
                    if f_idx == outer_broad:
                        # Prominent outward broadside elevation face: full dramatic X-bracing!
                        bm_add_strut(bm_dark, c_a[f_idx], c_b[nf], 0.34, 0.38)
                        bm_add_strut(bm_dark, c_a[nf], c_b[f_idx], 0.34, 0.38)
                    elif f_idx == inner_broad or (side < 0 and f_idx == 3) or (side > 0 and f_idx == 1):
                        # Crisp alternating Warren diagonal lacing on inner broadside & outer narrow face
                        if (i + f_idx) % 2 == 0:
                            bm_add_strut(bm_dark, c_a[f_idx], c_b[nf], 0.34, 0.38)
                        else:
                            bm_add_strut(bm_dark, c_a[nf], c_b[f_idx], 0.34, 0.38)

            for z_col, col_h in ((35.5, 1.35), (41.2, 1.25), (70.5, 1.15), (88.0, 1.95)):
                hxc, hyc = leg_half_dims(z_col)
                bm_add_box(bm_dark, (hxc * 2.0 + 1.15, hyc * 2.0 + 1.15, col_h), (tx, yc, z_col), cap_bottom=(z_col > 80.0))

            # Domed riveted steel saddle pin-cap bosses at Z=88.5m chord joint
            _, hys = leg_half_dims(Z_CHORD_PEAK)
            bm_add_domed_boss_axis(
                bm_orn,
                center=(tx, yc, Z_CHORD_PEAK - 0.4),
                axis_dir=(0.0, 1.0, 0.0),
                radius=1.08,
                half_depth=hys + 0.56,
                segments=24,
            )

            build_spiked_gothic_finial(bms, tx, yc)

        # Multi-Tier Steel Portals Bridging Twin Tower Legs:
        # 1) Lower Deck Floor Transom
        bm_add_box(bm_dark, (3.2, TRUSS_Y * 2.0 - 2.4, 2.0), (tx, 0.0, 34.75), cap_y=False)
        # 2) Upper-Roadway Sweeping 24-Segment Beaux-Arts Steel Arch Portal
        build_steel_arch_portal(
            bm_sil, bm_dark, bm_orn, tx=tx, y_half=9.85,
            z_bot_edge=48.0, z_arch_crown=52.2, z_top=55.2, x_thick=2.3, has_medallion=True
        )
        # 3) Authentic Mid-Tower Riveted Horizontal X-Braced Sway Truss Portal
        build_horizontal_sway_portal(
            bm_sil, bm_dark, tx=tx, y_half=9.95, z_bot=66.2, z_top=71.2, x_thick=2.1
        )
        # 4) Monumental Top Crown 24-Segment Beaux-Arts Steel Arch Portal + Cresting
        build_steel_arch_portal(
            bm_sil, bm_dark, bm_orn, tx=tx, y_half=10.05,
            z_bot_edge=79.0, z_arch_crown=83.8, z_top=88.2, x_thick=2.5, has_medallion=True
        )
        bm_add_box(bm_orn, (0.55, 19.2, 0.45), (tx, 0.0, 89.75), cap_y=False)
        for ky in (-6.5, 6.5):
            bm_add_box(bm_dark, (0.32, 0.24, 1.35), (tx, ky, 89.10), cap_bottom=False, cap_top=False)
        bm_add_revolved_profile(
            bm_orn, tx, 0.0,
            [(88.6, 1.05), (90.0, 0.78), (92.6, 0.002)],
            segments=24, smooth=True, cap_bottom=False, cap_top=False
        )


# ==============================================================================
# Component 4: Sweeping Double-Cantilever Arched Steel Through-Truss & Dense K-Bracing
# ==============================================================================
def build_cantilever_truss_and_bracing(bms):
    bm_sil = bms["silver"]
    bm_dark = bms["dark"]
    bm_glow = bms["glow"]

    panel_xs = build_panel_xs()
    tower_set = set(TOWER_XS)

    # 4A. Seamless Continuous Swept Upper & Lower Flanged Box-Girder Chords
    # Insert midpoints on steep tower-adjacent panels AND exact mid-channel/island dip panels for silky-smooth arches!
    refined_chord_xz = []
    for i in range(len(panel_xs) - 1):
        x0, x1 = panel_xs[i], panel_xs[i + 1]
        refined_chord_xz.append((x0, upper_chord_z(x0)))
        xm = 0.5 * (x0 + x1)
        near_tower = min(abs(xm - tx) for tx in TOWER_XS) < 55.0
        at_mid_dip = abs(xm) < 2.0 or abs(abs(xm) - 240.0) < 2.0
        if near_tower or at_mid_dip:
            refined_chord_xz.append((xm, upper_chord_z(xm)))
    refined_chord_xz.append((panel_xs[-1], upper_chord_z(panel_xs[-1])))

    coarse_chord_xz = [(x, upper_chord_z(x)) for x in panel_xs]

    web_prof = [(-0.60, -0.78), (0.60, -0.78), (0.60, 0.78), (-0.60, 0.78)]
    top_flange = [(-0.88, 0.68), (0.88, 0.68), (0.88, 0.96), (-0.88, 0.96)]

    for side in (-1.0, 1.0):
        yc = side * TRUSS_Y
        bm_add_swept_girder_xz(bm_sil, refined_chord_xz, yc, web_prof, smooth=False, cap_ends=False)
        bm_add_swept_girder_xz(bm_dark, coarse_chord_xz, yc, top_flange, smooth=False, cap_ends=False)

        bm_add_box(bm_sil, (ANCHOR_PIN_X * 2.0, 1.20, 1.52), (0.0, yc, Z_LOWER_CHORD), cap_x=False)
        bm_add_box(bm_dark, (ANCHOR_PIN_X * 2.0, 1.66, 0.28), (0.0, yc, Z_LOWER_CHORD + 0.80), cap_x=False, cap_bottom=False)
        bm_add_box(bm_dark, (ANCHOR_PIN_X * 2.0, 0.78, 0.88), (0.0, yc, Z_UPPER_DECK - 0.55), cap_x=False)

    # 4B. Dense Subdivided Pennsylvania / K-Bracing Webbing, Haunches & Wind Bracing (All 23 Uniform 48m K-Bays!)
    for p_idx in range(len(panel_xs) - 1):
        x0 = panel_xs[p_idx]
        x1 = panel_xs[p_idx + 1]
        xm = 0.5 * (x0 + x1)

        z_t0 = upper_chord_z(x0)
        z_tm = upper_chord_z(xm)
        z_t1 = upper_chord_z(x1)
        h_mid = z_tm - Z_LOWER_CHORD

        z_k0 = max(Z_UPPER_DECK + 5.0, Z_LOWER_CHORD + 0.48 * (z_t0 - Z_LOWER_CHORD))
        z_k1 = max(Z_UPPER_DECK + 5.0, Z_LOWER_CHORD + 0.48 * (z_t1 - Z_LOWER_CHORD))
        z_k_avg = 0.5 * (z_k0 + z_k1)
        is_deep_haunch = h_mid > 31.0

        for side in (-1.0, 1.0):
            yc = side * TRUSS_Y
            # Mid-panel sub-vertical post (extends seamlessly down to haunch chord when flanking a pier!)
            zh0, zhm, zh1 = lower_haunch_z(x0), lower_haunch_z(xm), lower_haunch_z(x1)
            bm_add_strut(bm_sil, (xm, yc, zhm), (xm, yc, z_tm), 0.68, 0.74)

            # Signature Queensboro bold K-bracing diagonals converging on (xm, z_k_avg)
            bm_add_strut(bm_sil, (x0, yc, Z_LOWER_CHORD), (xm, yc, z_k_avg), 0.76, 0.82)
            bm_add_strut(bm_sil, (x1, yc, Z_LOWER_CHORD), (xm, yc, z_k_avg), 0.76, 0.82)
            bm_add_strut(bm_sil, (x0, yc, z_t0), (xm, yc, z_k_avg), 0.78, 0.84)
            bm_add_strut(bm_sil, (x1, yc, z_t1), (xm, yc, z_k_avg), 0.78, 0.84)
            bm_add_strut(bm_dark, (x0, yc, z_k_avg), (x1, yc, z_k_avg), 0.50, 0.56)

            # Subdivided upper Pennsylvania sub-K diagonals in tall cantilever haunch bays near towers
            if is_deep_haunch:
                bm_add_strut(bm_dark, (x0, yc, z_k_avg), (xm, yc, z_tm), 0.48, 0.52)
                bm_add_strut(bm_dark, (x1, yc, z_k_avg), (xm, yc, z_tm), 0.48, 0.52)

            # Riveted dark-steel diamond gusset cheek plates at central K-intersection
            bm_add_gusset_diamond(bm_dark, (xm, yc, z_k_avg), 1.95, 1.80, 0.60, cheeks_only=True)

            # Underslung arched pier haunch chords flanking all 4 granite river piers
            if min(zh0, zhm, zh1) < Z_LOWER_CHORD - 0.15:
                bm_add_strut(bm_sil, (x0, yc, zh0), (xm, yc, zhm), 0.88, 0.96)
                bm_add_strut(bm_sil, (xm, yc, zhm), (x1, yc, zh1), 0.88, 0.96)

        # Overhead top-chord lateral Warren wind bracing + under-deck lateral wind bracing
        if p_idx % 2 == 0:
            bm_add_strut(bm_dark, (x0, -TRUSS_Y, z_t0), (x1, TRUSS_Y, z_t1), 0.46, 0.50)
            bm_add_strut(bm_dark, (x0, -TRUSS_Y, Z_LOWER_CHORD - 0.65), (x1, TRUSS_Y, Z_LOWER_CHORD - 0.65), 0.38, 0.42)
        else:
            bm_add_strut(bm_dark, (x0, TRUSS_Y, z_t0), (x1, -TRUSS_Y, z_t1), 0.46, 0.50)
            bm_add_strut(bm_dark, (x0, TRUSS_Y, Z_LOWER_CHORD - 0.65), (x1, -TRUSS_Y, Z_LOWER_CHORD - 0.65), 0.38, 0.42)

    # 4C. Main Vertical Truss Posts, Overhead Sway Portal Frames, Gussets & Queensboro Necklace Lights
    for x in panel_xs:
        is_end = abs(x) >= ANCHOR_PIN_X - 1.0
        is_tower = any(abs(x - tx) < 1.0 for tx in tower_set)
        zt = upper_chord_z(x)

        if not is_end and not is_tower:
            for side in (-1.0, 1.0):
                yc = side * TRUSS_Y
                bm_add_strut(bm_sil, (x, yc, Z_LOWER_CHORD), (x, yc, zt), 1.08, 1.16)
                bm_add_gusset_diamond(bm_dark, (x, yc, zt - 0.45), 2.05, 1.85, 0.74, cheeks_only=True)

            # Overhead transverse sway portal beam + bold diagonal corner knee-braces
            bm_add_strut(bm_sil, (x, -TRUSS_Y, zt), (x, TRUSS_Y, zt), 0.82, 0.96)
            knee_drop = min(5.4, max(2.8, (zt - Z_UPPER_DECK) * 0.28))
            for side in (-1.0, 1.0):
                bm_add_strut(bm_sil, (x, side * TRUSS_Y, zt - knee_drop), (x, side * (TRUSS_Y - 4.8), zt), 0.50, 0.54)

            # Iconic Queensboro golden "necklace light" fixture tracing the sweeping upper chord
            for side in (-1.0, 1.0):
                yc_lit = side * (TRUSS_Y + 0.98)
                bm_add_box(bm_glow, (0.64, 0.64, 0.66), (x, yc_lit, zt), cap_bottom=False, cap_top=False)


# ==============================================================================
# Component 5: Double-Deck Roadway, Cantilevered Outer Promenades, Railings & Streetlamps
# ==============================================================================
def build_double_deck_roadways(bms):
    bm_sil = bms["silver"]
    bm_dark = bms["dark"]
    bm_asph = bms["asphalt"]
    bm_conc = bms["concrete"]
    bm_glow = bms["glow"]

    panel_xs = build_panel_xs()

    # 5A. Transverse Floor Cross-Girders & Cantilevered Outer Deck Brackets at every major station!
    for idx, x in enumerate(panel_xs):
        if abs(x) > ANCHOR_PIN_X - 2.0:
            continue
        is_tower = any(abs(x - tx) < 1.0 for tx in TOWER_XS)
        for side in (-1.0, 1.0):
            bm_add_strut(bm_sil, (x, side * TRUSS_Y, 33.45), (x, side * 14.85, 35.75), 0.44, 0.50)
        if not is_tower:
            bm_add_strut(bm_dark, (x, -14.85, 35.35), (x, 14.85, 35.35), 0.68, 1.14)
        if idx % 2 == 0:
            bm_add_strut(bm_dark, (x, -TRUSS_Y + 0.2, 40.45), (x, TRUSS_Y - 0.2, 40.45), 0.62, 1.00)

    # 5B. Double-Deck Asphalt Roadway Top Surfaces (bm_asph) + Dark-Steel Underside Soffit Plating (bm_dark!)
    def add_road_surface_and_soffit(x0, x1, y_half, z_top, thickness):
        z_bot = z_top - thickness
        vt0 = bm_asph.verts.new((x0, -y_half, z_top))
        vt1 = bm_asph.verts.new((x1, -y_half, z_top))
        vt2 = bm_asph.verts.new((x1, y_half, z_top))
        vt3 = bm_asph.verts.new((x0, y_half, z_top))
        bm_asph.faces.new([vt0, vt1, vt2, vt3])
        vb0 = bm_dark.verts.new((x0, -y_half, z_bot))
        vb1 = bm_dark.verts.new((x1, -y_half, z_bot))
        vb2 = bm_dark.verts.new((x1, y_half, z_bot))
        vb3 = bm_dark.verts.new((x0, y_half, z_bot))
        bm_dark.faces.new([vb3, vb2, vb1, vb0])

    for i in range(4):
        x0 = -559.5 + i * (1119.0 / 4.0)
        x1 = -559.5 + (i + 1) * (1119.0 / 4.0)
        add_road_surface_and_soffit(x0, x1, 9.2, Z_LOWER_DECK, 0.45)
        add_road_surface_and_soffit(x0, x1, 9.0, Z_UPPER_DECK, 0.45)

    # 5C. Continuous Full-Span Concrete Curbs, Median Barriers, Cantilevered Promenades & Steel Railings
    span_dx = 1119.0
    bm_add_box(bm_conc, (span_dx, 0.85, 0.95), (0.0, 0.0, Z_UPPER_DECK + 0.47), cap_x=False, cap_bottom=False)
    bm_add_box(bm_conc, (span_dx, 0.75, 0.80), (0.0, 0.0, Z_LOWER_DECK + 0.40), cap_x=False, cap_bottom=False)

    for side in (-1.0, 1.0):
        bm_add_box(bm_conc, (span_dx, 0.65, 1.05), (0.0, side * 9.25, Z_UPPER_DECK + 0.48), cap_x=False, cap_bottom=False)
        bm_add_box(bm_dark, (span_dx, 0.24, 0.28), (0.0, side * 9.35, Z_UPPER_DECK + 1.38), cap_x=False)

        bm_add_box(bm_conc, (span_dx, 2.90, 0.52), (0.0, side * 13.55, Z_LOWER_DECK - 0.14), cap_x=False)
        bm_add_box(bm_sil, (span_dx, 0.34, 0.88), (0.0, side * 14.83, Z_LOWER_DECK - 0.22), cap_x=False)
        bm_add_box(bm_dark, (span_dx, 0.20, 0.22), (0.0, side * 14.89, Z_LOWER_DECK + 1.48), cap_x=False)
        bm_add_box(bm_dark, (span_dx, 0.16, 0.16), (0.0, side * 14.89, Z_LOWER_DECK + 0.85), cap_x=False)
        bm_add_box(bm_conc, (span_dx, 0.65, 0.60), (0.0, side * 9.45, Z_LOWER_DECK + 0.25), cap_x=False, cap_bottom=False)

    # Outer promenade railing vertical stanchions at panel stations (3-sided outward pilasters!)
    for x in panel_xs:
        if abs(x) > ANCHOR_PIN_X - 2.0:
            continue
        for side in (-1.0, 1.0):
            bm_add_outward_pilaster(
                bm_dark,
                (x, side * 14.78, Z_LOWER_DECK),
                (x, side * 14.78, Z_LOWER_DECK + 1.55),
                (0.0, side),
                width=0.22,
                depth=0.20,
            )

    # 5D. Vintage NYC Bridge Roadway Streetlamps (8 balanced stations across the spans!)
    lamp_xs = (-460.0, -300.0, -180.0, -60.0, 60.0, 180.0, 300.0, 460.0)
    for x in lamp_xs:
        bm_add_strut(bm_dark, (x, 0.0, Z_UPPER_DECK + 0.9), (x, 0.0, Z_UPPER_DECK + 7.4), 0.24, 0.24)
        for side in (-1.0, 1.0):
            bm_add_strut(bm_dark, (x, 0.0, Z_UPPER_DECK + 7.1), (x, side * 2.15, Z_UPPER_DECK + 7.7), 0.14, 0.14)
            bm_add_box(bm_glow, (0.50, 0.88, 0.22), (x, side * 2.20, Z_UPPER_DECK + 7.55), cap_top=False, cap_x=False)

            bm_add_strut(bm_dark, (x, side * 14.75, Z_LOWER_DECK + 0.2), (x, side * 14.75, Z_LOWER_DECK + 5.6), 0.18, 0.18)
            bm_add_strut(bm_dark, (x, side * 14.75, Z_LOWER_DECK + 5.4), (x, side * 13.55, Z_LOWER_DECK + 5.85), 0.12, 0.12)
            bm_add_box(bm_glow, (0.42, 0.68, 0.20), (x, side * 13.50, Z_LOWER_DECK + 5.70), cap_top=False, cap_x=False)


# ==============================================================================
# Mesh Finalization, Seamless Smooth-Curve UVs & Sharp-Edge Normal Splitting
# ==============================================================================
def create_mesh_object(name, bm, mat, uv_scale=0.10, split_sharp_deg=60.0, custom_uv_fn=None, smooth_uv_mode="planar"):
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
            if poly.use_smooth and smooth_uv_mode == "uniform":
                for li in poly.loop_indices:
                    uv_data[li].uv = (0.5, 0.5)
            elif poly.use_smooth and smooth_uv_mode == "continuous":
                for li in poly.loop_indices:
                    co = verts[me.loops[li].vertex_index].co
                    uv_data[li].uv = ((co.x + co.y) * uv_scale, co.z * uv_scale)
            else:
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


def _roadway_uv(me, uv_data, verts):
    for poly in me.polygons:
        for li in poly.loop_indices:
            co = verts[me.loops[li].vertex_index].co
            u = co.x / 24.0
            v = (co.y + 9.2) / 18.4
            uv_data[li].uv = (u, v)


# ==============================================================================
# Optional Close-Up Diagnostic Verification Renders (Triggered via Env Var)
# ==============================================================================
def _render_diagnostic_views(out_dir: str):
    os.makedirs(out_dir, exist_ok=True)
    scene = bpy.context.scene
    cam_obj = scene.camera
    if cam_obj is None:
        return
    cam_data = cam_obj.data
    scene.render.resolution_x = 800
    scene.render.resolution_y = 600

    views = [
        ("diag_tower_finial.png", (-62.0, -72.0, 90.0), (-120.0, 0.0, 74.0), 38.0),
        ("diag_spire_closeup.png", (-96.0, -34.0, 101.0), (-120.0, -11.4, 96.5), 45.0),
        ("diag_deck_portal.png", (-172.0, -16.0, 48.0), (-120.0, 0.0, 48.0), 32.0),
        ("diag_pier_arch.png", (-162.0, -56.0, 26.0), (-120.0, 0.0, 22.0), 38.0),
        ("diag_elevation.png", (0.0, -680.0, 110.0), (0.0, 0.0, 52.0), 36.0),
    ]
    for fname, loc, tgt, lens in views:
        cam_data.lens = lens
        cam_obj.location = Vector(loc)
        direction = Vector(tgt) - cam_obj.location
        cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(out_dir, fname)
        bpy.ops.render.render(write_still=True)


# ==============================================================================
# Main Build & Verification Pipeline
# ==============================================================================
def build_queensboro_bridge():
    clear_scene()
    mats = build_materials()

    bms = {k: bmesh.new() for k in mats.keys()}

    build_granite_river_piers(bms)
    build_granite_anchor_piers(bms)
    build_cantilever_towers(bms)
    build_cantilever_truss_and_bracing(bms)
    build_double_deck_roadways(bms)

    create_mesh_object("Queensboro_SilverSteel", bms["silver"], mats["silver"], uv_scale=0.14, split_sharp_deg=60.0, smooth_uv_mode="continuous")
    create_mesh_object("Queensboro_DarkSteel", bms["dark"], mats["dark"], uv_scale=0.18, split_sharp_deg=60.0, smooth_uv_mode="continuous")
    create_mesh_object("Queensboro_GothicFinials", bms["ornament"], mats["ornament"], uv_scale=0.22, split_sharp_deg=72.0, smooth_uv_mode="continuous")
    create_mesh_object("Queensboro_GranitePiers", bms["granite"], mats["granite"], uv_scale=0.08, split_sharp_deg=55.0, smooth_uv_mode="continuous")
    create_mesh_object("Queensboro_AsphaltDecks", bms["asphalt"], mats["asphalt"], uv_scale=1.0, split_sharp_deg=None, custom_uv_fn=_roadway_uv)
    create_mesh_object("Queensboro_ConcreteCurbs", bms["concrete"], mats["concrete"], uv_scale=0.12, split_sharp_deg=None)
    create_mesh_object("Queensboro_BridgeLights", bms["glow"], mats["glow"], uv_scale=0.25, split_sharp_deg=70.0, smooth_uv_mode="uniform")
    create_mesh_object("Queensboro_AviationBeacons", bms["beacon"], mats["beacon"], uv_scale=0.35, split_sharp_deg=70.0, smooth_uv_mode="uniform")

    min_x = min_y = min_z = 1e9
    max_x = max_y = max_z = -1e9
    total_verts = 0
    total_polys = 0
    total_tris = 0

    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        me = obj.data
        nv = len(me.vertices)
        np_ = len(me.polygons)
        nt = sum(max(1, len(p.vertices) - 2) for p in me.polygons)
        total_verts += nv
        total_polys += np_
        total_tris += nt
        print(f"  [MESH] {obj.name:28s}: verts={nv:6d}  polys={np_:6d}  tris={nt:6d}")
        for v in me.vertices:
            wc = obj.matrix_world @ v.co
            min_x = min(min_x, wc.x)
            max_x = max(max_x, wc.x)
            min_y = min(min_y, wc.y)
            max_y = max(max_y, wc.y)
            min_z = min(min_z, wc.z)
            max_z = max(max_z, wc.z)

    print(
        f"[QUEENSBORO BOUNDS] X=[{min_x:.2f}, {max_x:.2f}] ({max_x - min_x:.2f}m) | "
        f"Y=[{min_y:.2f}, {max_y:.2f}] ({max_y - min_y:.2f}m) | "
        f"Z=[{min_z:.3f}, {max_z:.3f}] (H={max_z - min_z:.3f}m)"
    )
    print(f"[QUEENSBORO STATS] Total Verts={total_verts}, Polys={total_polys}, Tris={total_tris}")

    assert abs(min_x - (-HALF_SPAN_X)) < 0.05, f"Expected min X={-HALF_SPAN_X}, got {min_x}"
    assert abs(max_x - HALF_SPAN_X) < 0.05, f"Expected max X={HALF_SPAN_X}, got {max_x}"
    assert abs(min_y - (-HALF_WIDTH_Y)) < 0.05, f"Expected min Y={-HALF_WIDTH_Y}, got {min_y}"
    assert abs(max_y - HALF_WIDTH_Y) < 0.05, f"Expected max Y={HALF_WIDTH_Y}, got {max_y}"
    assert abs(min_z - 0.0) < 0.02, f"Expected min Z=0.0, got {min_z}"
    assert abs(max_z - TOWER_HEIGHT) < 0.02, f"Expected exact height {TOWER_HEIGHT}m, got {max_z}"

    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)

    debug_dir = os.environ.get("QB_DEBUG_RENDER_DIR")
    if debug_dir:
        _render_diagnostic_views(debug_dir)


if __name__ == "__main__":
    build_queensboro_bridge()
